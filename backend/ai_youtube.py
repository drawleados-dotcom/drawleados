"""
My AI Agents: the YouTube channel, its content calendar, and publishing to YouTube.

Apart from Instagram on purpose: nothing here is called while Instagram posts,
so a problem with YouTube never stops a reel. Approved Instagram reels are
copied into this calendar (copy_reels); the YouTube video is another file,
because it says where the link is instead of asking for a comment.

A Short is kept in our own storage and goes to YouTube a few hours before its
time. A long video is too big for that: it passes straight through to YouTube
while the person uploads it, and stays private there until it is approved.

Every video is uploaded private. Approval gives it a publishAt time and YouTube
makes it public itself. What must still be told to YouTube is kept on the post:
  need_sync   title, time and the rest have to be sent
  synced      YouTube has a time for it, so it goes public by itself
  hide_ids    videos that must not go public any more
  extras_todo thumbnail and playlist

Collections: youtube_channels, youtube_oauth_states, youtube_posts.
"""
import asyncio
import base64
import hashlib
import json
import logging
import os
import re
import secrets
import uuid
from datetime import datetime, timedelta
from typing import Any, List, Literal, Optional
from urllib.parse import urlencode, urlparse

import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

import ai_agents_routes as agents
import ai_instagram as insta

logger = logging.getLogger(__name__)
ai_youtube_router = APIRouter(tags=["My AI Agents"])

CLIENT_ID = os.environ.get("YOUTUBE_CLIENT_ID", "").strip()
CLIENT_SECRET = os.environ.get("YOUTUBE_CLIENT_SECRET", "").strip()
REDIRECT_URI = os.environ.get("YOUTUBE_REDIRECT_URI") or f"{insta.SITE}/api/oauth/youtube/callback"
SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl"  # upload, and change the time later
API = "https://www.googleapis.com/youtube/v3"
UPLOAD = "https://www.googleapis.com/upload/youtube/v3"
STATE_TTL = timedelta(minutes=15)

LEAD = timedelta(hours=3)      # a Short goes up this long before its time
GRACE = timedelta(minutes=15)  # later than this needs a new yes
BUSY = timedelta(minutes=10)
TITLE_MAX, TEXT_MAX, TAGS_MAX = 100, 5000, 500  # YouTube counts the description in bytes
THUMB_MAX = 10 * 1024 * 1024
LONG_MAX = 50 * 1024 ** 3
CATEGORIES = {"28": "Science and technology", "27": "Education", "26": "How-to and style", "22": "People and blogs", "24": "Entertainment", "25": "News and politics"}
DEFAULTS = {
    "live_posting": False, "ig_id": "", "post_times": ["18:00"], "default_link": "https://drawlead.com/book", "category": "28", "about": "", "content_plan": "",
    # Links in a Short's description can't be clicked; the ones on the channel's profile can.
    "short_line": "The link is in our channel bio. You can also type it: {link}",
    "long_line": "Get it here: {link}",
}
EDITABLE = ["draft", "scheduled", "failed", "tested"]

transport: Optional[httpx.AsyncBaseTransport] = None  # tests put a fake YouTube here
_tokens: dict = {}


async def ensure_indexes():
    db = agents.db
    await db.youtube_channels.create_index([("user_id", 1), ("channel_id", 1)], unique=True)
    await db.youtube_posts.create_index("yt_id", unique=True)
    await db.youtube_posts.create_index([("status", 1), ("planned_at", 1)])
    # One copy per reel, also when two servers copy at once.
    await db.youtube_posts.create_index([("channel_id", 1), ("source_id", 1)], unique=True)


# ============================ YouTube calls ============================

class YtError(Exception):
    def __init__(self, reason: str, message: str = "", again: bool = False):
        super().__init__(reason)
        self.reason, self.message, self.again = reason, message or reason, again


SAY = {
    "uploadLimitExceeded": "YouTube takes no more uploads on this channel today. Choose a new date.",
    "youtubeSignupRequired": "This Google account has no YouTube channel.",
    "forbidden": "YouTube does not allow this for the channel.",
}
WAIT_HOUR = {"quotaExceeded", "dailyLimitExceeded"}
WAIT = {"rateLimitExceeded", "userRateLimitExceeded", "uploadRateLimitExceeded", "backendError", "internalError"}


def _box() -> Fernet:
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(f"youtube:{CLIENT_SECRET}".encode()).digest()))


def seal(text: str) -> str:
    return _box().encrypt(text.encode()).decode()


def unseal(text: str) -> str:
    try:
        return _box().decrypt(text.encode()).decode()
    except InvalidToken:  # the app's secret was changed
        raise YtError("reconnect", "Connect YouTube again")


async def _http(method: str, url: str, **kw) -> httpx.Response:
    try:
        async with httpx.AsyncClient(transport=transport, timeout=httpx.Timeout(120, connect=20)) as c:
            return await c.request(method, url, **kw)
    except httpx.HTTPError as e:  # its text can hold a secret address
        raise YtError("unreachable", f"YouTube did not answer ({type(e).__name__})", again=True)


def _problem(r: httpx.Response) -> YtError:
    try:
        error = r.json().get("error") or {}
    except (ValueError, AttributeError):
        error = {}
    error = error if isinstance(error, dict) else {}
    first = (error.get("errors") or [{}])[0]
    reason = str(first.get("reason") or f"http{r.status_code}")
    message = SAY.get(reason) or f"YouTube said no: {re.sub('<[^>]*>', '', str(error.get('message') or reason))[:300]}"
    return YtError(reason, message, again=r.status_code >= 500 or r.status_code == 429 or reason in WAIT | WAIT_HOUR)


async def _token(ch: dict, fresh: bool = False) -> str:
    sealed = ch.get("refresh_token") or ""
    if not sealed or ch.get("status") != "connected":
        raise YtError("reconnect", "Connect YouTube again (YouTube Agent, Account)", again=True)
    known = _tokens.get(sealed)
    if known and not fresh and known[1] > agents._now():
        return known[0]
    r = await _http("POST", "https://oauth2.googleapis.com/token", data={
        "client_id": CLIENT_ID, "client_secret": CLIENT_SECRET, "refresh_token": unseal(sealed), "grant_type": "refresh_token"})
    body = r.json() if r.headers.get("content-type", "").startswith("application/json") else {}
    if r.status_code != 200:
        if body.get("error") != "invalid_grant":
            raise YtError("sign_in", "Google did not renew the sign-in", again=True)
        done = await agents.db.youtube_channels.update_one({"refresh_token": sealed, "status": "connected"}, {"$set": {"status": "reconnect"}})
        if done.modified_count:
            await agents._alert(ch["user_id"], "Reconnect YouTube", f"The YouTube sign-in of {ch['title']} has ended. Reconnect it in My AI Agents, YouTube Agent, Account. Until then no new video goes up.")
        raise YtError("reconnect", "Connect YouTube again (YouTube Agent, Account)", again=True)
    _tokens[sealed] = (body["access_token"], agents._now() + timedelta(seconds=int(body.get("expires_in") or 3600) - 120))
    return body["access_token"]


async def _ask(ch: dict, method: str, url: str, headers: Optional[dict] = None, **kw) -> httpx.Response:
    r = None
    for fresh in (False, True):
        r = await _http(method, url, headers={**(headers or {}), "Authorization": f"Bearer {await _token(ch, fresh)}"}, **kw)
        if r.status_code != 401:
            break
    return r


async def _call(ch: dict, method: str, url: str, **kw) -> dict:
    r = await _ask(ch, method, url, **kw)
    if r.status_code not in (200, 204):
        raise _problem(r)
    return r.json() if r.content else {}


async def _video(ch: dict, video_id: str) -> Optional[dict]:
    items = (await _call(ch, "GET", f"{API}/videos", params={"part": "status,processingDetails", "id": video_id})).get("items") or []
    return items[0] if items else None


# ---- sending a file in pieces. YouTube knows how much has arrived, so a piece is never sent twice.

async def _start(ch: dict, post: dict, name: str, size: int) -> str:
    """Reserve an upload. The video is private and has no time."""
    r = await _ask(ch, "POST", f"{UPLOAD}/videos", params={"uploadType": "resumable", "part": "snippet,status"},
                   headers={"X-Upload-Content-Length": str(size), "X-Upload-Content-Type": _mime(name)},
                   json={"snippet": _snippet(ch, post), "status": _flags(post)})
    url = r.headers.get("location") or ""
    if r.status_code != 200:
        raise _problem(r)
    if urlparse(url).scheme != "https" or not (urlparse(url).hostname or "").endswith(".googleapis.com"):
        raise YtError("no_session", "YouTube did not start the upload", again=True)
    return url


def _mime(name: str) -> str:
    return "video/quicktime" if name.lower().endswith(".mov") else "video/mp4"


async def _put(ch: dict, session: str, size: int, at: Optional[int] = None, data: bytes = b"") -> tuple:
    """(how much YouTube has, video id once it has all). Without `at` it only asks."""
    span = f"bytes */{size}" if at is None else f"bytes {at}-{at + len(data) - 1}/{size}"
    r = await _ask(ch, "PUT", session, headers={"Content-Range": span}, content=data)
    if r.status_code == 308:
        got = re.search(r"(\d+)$", r.headers.get("range") or "")
        return (int(got.group(1)) + 1 if got else 0), ""
    if r.status_code in (200, 201):
        return size, str(r.json()["id"])
    if r.status_code in (404, 410):
        raise YtError("session_gone", "The upload has to start again", again=True)
    raise _problem(r)


# ============================ what a video says ============================

def _link(post: dict, ch: dict) -> str:
    return post.get("link") or ch.get("default_link") or ""


def _text(post: dict, ch: dict) -> str:
    return post["description"].replace("{link}", _link(post, ch))


def _snippet(ch: dict, post: dict) -> dict:
    return {"title": post["title"], "description": _text(post, ch), "tags": post["tags"], "categoryId": post["category"]}


def _flags(post: dict) -> dict:
    return {"privacyStatus": "private", "selfDeclaredMadeForKids": post["for_kids"], "containsSyntheticMedia": post["ai_content"]}


def _clean(d: dict, ch: dict) -> dict:
    """Check the words against YouTube's limits before anybody approves them."""
    out = {}
    if "title" in d:
        out["title"] = str(d["title"] or "").strip()
        if not 1 <= len(out["title"]) <= TITLE_MAX:
            raise HTTPException(status_code=400, detail=f"The title must have 1-{TITLE_MAX} characters (this one has {len(out['title'])})")
    if "link" in d:
        out["link"] = str(d["link"] or "").strip()
        if out["link"] and not (out["link"].startswith("https://") and agents.http_url(out["link"])):
            raise HTTPException(status_code=400, detail="The link must start with https://")
    if "description" in d:
        out["description"] = str(d["description"] or "").strip()
        size = len(_text({"description": out["description"], "link": out.get("link") or "x" * 200}, ch).encode())
        if size > TEXT_MAX:
            raise HTTPException(status_code=400, detail="The description is too long. YouTube allows 5000 characters, and Tamil letters count three times.")
    for k in ("title", "description"):
        if re.search("[<>]", out.get(k, "")):
            raise HTTPException(status_code=400, detail=f"YouTube does not allow < or > in the {k}")
    if "tags" in d:
        tags = [re.sub(r"[<>,\"#]", "", str(t)).strip() for t in d["tags"] or []]
        out["tags"] = list(dict.fromkeys(t for t in tags if t))
        if sum(len(t) + (2 if " " in t else 0) + 1 for t in out["tags"]) > TAGS_MAX:
            raise HTTPException(status_code=400, detail="The tags are too long. All tags together can have 500 characters.")
    if "category" in d:
        if d["category"] not in CATEGORIES:
            raise HTTPException(status_code=400, detail="Choose a category from the list")
        out["category"] = d["category"]
    for k in ("for_kids", "ai_content"):
        if k in d:
            out[k] = bool(d[k])
    if "notes" in d:
        out["notes"] = agents._text(d["notes"], 10000)
    if "playlist_id" in d:
        out["playlist_id"] = agents._text(d["playlist_id"], 100)
    return out


# "Comment RICE and follow us" belongs to Instagram.
INSTA_ONLY = re.compile(r"\b(comment|comments|dm|follow)\b|கமெண்ட்|கமென்ட்|ஃபாலோ|பாலோ", re.I)


def from_caption(post: dict, ch: dict) -> dict:
    """The first draft for YouTube of an Instagram reel. The owner checks it before anything goes out."""
    lines = []
    for line in str(post.get("body") or "").replace("<", "").replace(">", "").splitlines():
        kept = [x for x in re.split(r"(?<=[.!?])\s+", line) if not INSTA_ONLY.search(x)]
        if kept or not line.strip():
            lines.append(" ".join(kept))
    text = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
    title = re.sub("[<>]", "", post.get("topic") or "").strip() or text.split("\n")[0]
    tags = [t for t in re.findall(r"#(\w+)", post.get("body") or "")][:15]
    text = f"{ch['short_line']}\n\n{text}".encode()[:TEXT_MAX - 300].decode(errors="ignore").strip()
    return {"title": title[:TITLE_MAX] or "Short", "description": text, "tags": tags, "link": post.get("link") or ""}


# ============================ channels ============================

async def channels(user_id: str) -> List[dict]:
    rows = await agents.db.youtube_channels.find({"user_id": user_id, "is_active": True, **({"channel_id": {"$in": agents.scope()["yt_ids"]}} if agents.scope() else {})}, {"_id": 0}).to_list(50)
    rows.sort(key=lambda c: str(c["added_at"]))
    return [{**DEFAULTS, **c} for c in rows]


async def pick(user_id: str, wanted: Any = None) -> dict:
    mine, wanted = await channels(user_id), str(wanted or "").strip().lower()
    found = next((c for c in mine if not wanted or wanted in (c["channel_id"].lower(), c["title"].lower())), None)
    if not found:
        raise HTTPException(status_code=404 if wanted else 409, detail="Connect YouTube first (YouTube Agent, Account)")
    return found


def is_test(ch: dict) -> bool:
    return agents._dry_run() or not ch.get("live_posting")


async def _own(yt_id: str, user: dict) -> tuple:
    post = await agents.db.youtube_posts.find_one({"yt_id": yt_id, "status": {"$ne": "deleted"}}, {"_id": 0})
    if not post:
        raise HTTPException(status_code=404, detail="Video not found")
    return post, await pick(user["user_id"], post["channel_id"])


def _public_channel(ch: dict) -> dict:
    return {**{k: ch[k] for k in DEFAULTS}, "channel_id": ch["channel_id"], "title": ch["title"], "connected": ch["status"] == "connected", "test_mode": is_test(ch)}


@ai_youtube_router.get("/oauth/youtube/connect")
async def connect(request: Request):
    user = await agents._member(request, admin=True)
    if not CLIENT_ID or not CLIENT_SECRET:
        raise HTTPException(status_code=409, detail="The Google app for YouTube is not set up on the server yet")
    state = secrets.token_urlsafe(32)
    await agents.db.youtube_oauth_states.insert_one({"state": state, "user_id": user["user_id"], "project_id": (agents.scope() or {}).get("project_id"), "created_at": agents._now()})
    return {"authorization_url": "https://accounts.google.com/o/oauth2/v2/auth?" + urlencode({
        "client_id": CLIENT_ID, "redirect_uri": REDIRECT_URI, "response_type": "code", "scope": SCOPE,
        "access_type": "offline", "prompt": "consent select_account", "state": state})}


@ai_youtube_router.get("/oauth/youtube/callback")
async def callback(code: str = "", state: str = "", error: str = ""):
    from ai_projects import add_new, back_to
    db = agents.db
    pending = await db.youtube_oauth_states.find_one_and_delete({"state": state}) if state else None
    back = insta.FRONTEND_URL + back_to(pending)
    if error:
        return RedirectResponse(f"{back}youtube_error=denied")
    if not code or not pending or agents._aware(pending["created_at"]) < agents._now() - STATE_TTL:
        return RedirectResponse(f"{back}youtube_error=invalid_state")
    try:
        r = await _http("POST", "https://oauth2.googleapis.com/token", data={
            "client_id": CLIENT_ID, "client_secret": CLIENT_SECRET, "code": code, "redirect_uri": REDIRECT_URI, "grant_type": "authorization_code"})
        body = r.json()
        if r.status_code != 200 or not body.get("refresh_token"):
            raise YtError("no_token", str(body.get("error") or ""))
        if SCOPE not in str(body.get("scope") or "").split():
            return RedirectResponse(f"{back}youtube_error=no_permission")
        r = await _http("GET", f"{API}/channels", params={"part": "snippet", "mine": "true"}, headers={"Authorization": f"Bearer {body['access_token']}"})
        if r.status_code != 200:
            raise _problem(r)
        found = r.json().get("items") or []
    except (YtError, ValueError) as e:
        logger.error(f"YouTube sign-in failed: {getattr(e, 'reason', type(e).__name__)}")
        return RedirectResponse(f"{back}youtube_error=failed")
    if not found:
        return RedirectResponse(f"{back}youtube_error=no_channel")
    owner, now = pending["user_id"], agents._now()
    accounts = await agents.ig_accounts(owner)
    project = await db.social_projects.find_one({"project_id": pending.get("project_id")}) if pending.get("project_id") else None
    if project:  # a new channel copies the reels of its own project
        accounts = [a for a in accounts if a["ig_id"] in project["ig_ids"]]
    channel_id = str(found[0]["id"])
    await db.youtube_channels.update_one({"user_id": owner, "channel_id": channel_id}, {
        "$set": {"title": agents._text(found[0]["snippet"].get("title"), 100) or channel_id, "refresh_token": seal(body["refresh_token"]), "status": "connected", "is_active": True, "connected_at": now},
        # A new channel starts in test mode. With one Instagram account there is nothing to choose.
        "$setOnInsert": {**DEFAULTS, "ig_id": accounts[0]["ig_id"] if len(accounts) == 1 else "", "added_at": now}}, upsert=True)
    await add_new(pending, "yt_ids", [channel_id])
    return RedirectResponse(f"{back}youtube_connected=true&channel={channel_id}")


@ai_youtube_router.post("/oauth/youtube/disconnect")
async def disconnect(request: Request, channel: str):
    user = await agents._member(request, admin=True)
    ch = await pick(user["user_id"], channel)
    left = await agents.db.youtube_posts.count_documents({"channel_id": ch["channel_id"], "owner_id": user["user_id"], "$or": [{"status": "scheduled", "synced": True}, {"hide_ids.0": {"$exists": True}}]})
    if left and ch["status"] == "connected":
        raise HTTPException(status_code=409, detail=f"{left} videos already have a date on YouTube and would still go public. Turn Live posting off, wait a minute, then disconnect.")
    await agents.db.youtube_channels.update_one({"user_id": user["user_id"], "channel_id": ch["channel_id"]}, {"$set": {"is_active": False, "refresh_token": "", "status": "off", "live_posting": False}})
    return {"connected": False}


class ChannelIn(BaseModel):
    live_posting: Optional[bool] = None
    ig_id: Optional[str] = None  # "" = copy nothing
    post_times: Optional[List[str]] = None
    default_link: Optional[str] = None
    category: Optional[str] = None
    about: Optional[str] = None
    content_plan: Optional[str] = None
    short_line: Optional[str] = None
    long_line: Optional[str] = None


@ai_youtube_router.get("/ai-agents/youtube")
async def overview(request: Request):
    user = await agents._member(request)
    return {"set_up": bool(CLIENT_ID and CLIENT_SECRET), "redirect_uri": REDIRECT_URI, "categories": CATEGORIES, "month": datetime.now(agents.IST).strftime("%Y-%m"),
            "channels": [_public_channel(c) for c in await channels(user["user_id"])],
            "instagram_accounts": [{"ig_id": a["ig_id"], "name": a["username"]} for a in await agents.ig_accounts(user["user_id"])]}


@ai_youtube_router.put("/ai-agents/youtube/channels/{channel_id}")
async def save_channel(channel_id: str, payload: ChannelIn, request: Request):
    user = await agents._member(request, admin=True)
    ch, d = await pick(user["user_id"], channel_id), payload.model_dump(exclude_none=True)
    if d.get("ig_id"):
        await agents.ig_pick(user["user_id"], d["ig_id"])
    if "post_times" in d:
        d["post_times"] = agents._times(d["post_times"])
    if d.get("default_link") and not (d["default_link"].startswith("https://") and agents.http_url(d["default_link"])):
        raise HTTPException(status_code=400, detail="The link must start with https://")
    if d.get("category", "28") not in CATEGORIES:
        raise HTTPException(status_code=400, detail="Choose a category from the list")
    for k, most in (("about", 5000), ("content_plan", 5000), ("short_line", 300), ("long_line", 300)):
        if k in d:
            d[k] = agents._text(d[k], most)
            if k.endswith("_line") and re.search("[<>]", d[k]):
                raise HTTPException(status_code=400, detail="YouTube does not allow < or >")
    if d:
        await agents.db.youtube_channels.update_one({"user_id": user["user_id"], "channel_id": channel_id}, {"$set": d})
    mine = {"channel_id": channel_id, "owner_id": user["user_id"], "status": "scheduled", "video_id": {"$ne": ""}}
    if d.get("live_posting") is False:  # what YouTube already has a time for must not go public
        async for p in agents.db.youtube_posts.find({**mine, "synced": True, "planned_at": {"$gt": agents._now()}}):
            await _change(p, ["scheduled"], {"need_sync": True}, off=True)
    elif d.get("live_posting") or ("default_link" in d and d["default_link"] != ch["default_link"]):
        await agents.db.youtube_posts.update_many({**mine, "planned_at": {"$gt": agents._now()}}, {"$set": {"need_sync": True, "next_try": None}})
    return _public_channel(await pick(user["user_id"], channel_id))


@ai_youtube_router.get("/ai-agents/youtube/channels/{channel_id}/playlists")
async def playlists(channel_id: str, request: Request):
    user = await agents._member(request)
    ch = await pick(user["user_id"], channel_id)
    try:
        found = (await _call(ch, "GET", f"{API}/playlists", params={"part": "snippet", "mine": "true", "maxResults": 50})).get("items") or []
    except YtError as e:
        raise HTTPException(status_code=502, detail=e.message)
    return [{"playlist_id": x["id"], "title": x["snippet"]["title"]} for x in found]


# ============================ the calendar ============================

async def add(ch: dict, kind: str, words: dict, planned_at: Optional[datetime], by: str, **extra) -> dict:
    now, yt_id = agents._now(), f"yt_{uuid.uuid4().hex[:12]}"
    doc = {
        "yt_id": yt_id, "channel_id": ch["channel_id"], "kind": kind, "status": "draft", "error": "", "warning": "",
        "title": "", "description": "", "link": "", "tags": [], "category": ch["category"], "for_kids": False, "ai_content": False, "notes": "", "playlist_id": "",
        **words, "video": None, "thumb": None, "direct": None, "video_id": "", "planned_at": planned_at, "owner_id": None, "approved_by": None,
        "need_sync": False, "synced": False, "hide_ids": [], "extras_todo": False, "busy_until": None, "next_try": None, "tries": 0,
        "source_id": yt_id, "source_at": None, "created_by": by, "created_at": now, "updated_at": now, "published_at": None, **extra}
    await agents.db.youtube_posts.insert_one(dict(doc))
    return doc


async def _change(post: dict, statuses: List[str], fields: dict, off: bool = False) -> dict:
    """One careful write: refused when the post changed meanwhile. `off` = YouTube must not publish it."""
    update: dict = {"$set": {**fields, "updated_at": agents._now()}}
    if off:
        update["$set"].update(synced=False, next_try=None, tries=0)
        if post["synced"] and post["video_id"]:
            update["$addToSet"] = {"hide_ids": post["video_id"]}
    doc = await agents.db.youtube_posts.find_one_and_update(
        {"yt_id": post["yt_id"], "status": {"$in": statuses}, "updated_at": post["updated_at"], "synced": post["synced"], "video_id": post["video_id"]},
        update, return_document=ReturnDocument.AFTER)
    if not doc:
        raise HTTPException(status_code=409, detail="The video has changed. Refresh the page and try again.")
    return doc


def _not_going_out(post: dict):
    if post["status"] == "scheduled" and post["synced"] and agents._aware(post["planned_at"]) <= agents._now():
        raise HTTPException(status_code=409, detail="YouTube is making this video public now. Wait a few minutes.")


UNAPPROVED = {"status": "draft", "owner_id": None, "approved_by": None, "need_sync": False, "error": "", "warning": ""}
SEEN = ("title", "description", "link", "tags", "category", "for_kids", "ai_content", "playlist_id")


def _iso(value: Optional[datetime]) -> str:
    return agents._aware(value).isoformat(timespec="seconds") if value else ""


def _rev(post: dict, ch: dict) -> str:
    seen = [*(post[k] for k in SEEN), _link(post, ch), _iso(post["planned_at"]), (post["video"] or {}).get("media_id") or post["video_id"], (post["thumb"] or {}).get("media_id")]
    return hashlib.sha256(json.dumps(seen).encode()).hexdigest()[:16]


def has_video(post: dict) -> bool:
    return bool(post["video_id"]) or (post["video"] or {}).get("status") == "ready"


def _show(post: dict, ch: dict) -> dict:
    local = agents._aware(post["planned_at"]).astimezone(agents.IST) if post["planned_at"] else None
    video, direct, live = post["video"] or {}, post["direct"] or {}, post["status"] == "published"
    return agents._out({
        **{k: post[k] for k in ("yt_id", "channel_id", "kind", "status", "error", "warning", "notes", "video_id", "planned_at", "approved_by", "published_at", "synced", *SEEN)},
        "date": local.strftime("%Y-%m-%d") if local else None, "time": local.strftime("%H:%M") if local else None,
        "text": _text(post, ch), "used_link": _link(post, ch), "rev": _rev(post, ch), "from_instagram": post["source_id"] != post["yt_id"],
        "video": {k: video[k] for k in ("status", "name", "size") if k in video} or None, "thumb": {k: post["thumb"][k] for k in ("name", "size", "media_id")} if post["thumb"] else None,
        "unfinished": {"name": direct["name"], "size": direct["size"]} if direct else None, "has_video": has_video(post),
        "url": (f"https://www.youtube.com/{'shorts/' if post['kind'] == 'short' else 'watch?v='}{post['video_id']}" if live else f"https://studio.youtube.com/video/{post['video_id']}/edit") if post["video_id"] else ""})


async def copy_reels(ch: dict):
    """Approved Instagram reels, as plans for YouTube at the same date and time."""
    db = agents.db
    if not ch.get("ig_id") or not ch.get("is_active"):
        return
    wanted = {"channel": "instagram", "format": "reel", "ig_id": ch["ig_id"], "planned_at": {"$gt": agents._now()},
              "$or": [{"plan": "ok"}, {"status": {"$in": ["making", "scheduled"]}}]}
    async for reel in db.ai_posts.find(wanted, {"_id": 0}).sort("planned_at", 1).limit(500):
        have = await db.youtube_posts.find_one({"channel_id": ch["channel_id"], "source_id": reel["post_id"]})
        if not have:
            try:
                await add(ch, "short", from_caption(reel, ch), reel["planned_at"], "Instagram", source_id=reel["post_id"], source_at=reel["planned_at"], notes=reel.get("video_script") or "")
            except DuplicateKeyError:  # the other server was first
                pass
            continue
        fields: dict = {}
        if have["source_at"] != reel["planned_at"]:  # a date the owner chose here stays
            fields = {"source_at": reel["planned_at"], **({"planned_at": reel["planned_at"]} if have["planned_at"] == have["source_at"] else {})}
        if reel.get("link") and not have["link"]:
            fields["link"] = reel["link"]
        if fields:
            await db.youtube_posts.update_one({"yt_id": have["yt_id"], "status": "draft", "updated_at": have["updated_at"]}, {"$set": {**fields, "updated_at": agents._now()}})


@ai_youtube_router.get("/ai-agents/youtube/posts")
async def list_posts(request: Request, month: str, channel: str = ""):
    user = await agents._member(request)
    start, end = agents._month_range(month)
    ch = await pick(user["user_id"], channel)
    await copy_reels(ch)
    rows = await agents.db.youtube_posts.find({"channel_id": ch["channel_id"], "status": {"$ne": "deleted"}, "$or": [{"planned_at": {"$gte": start, "$lt": end}}, {"planned_at": None}]}, {"_id": 0}).sort("planned_at", 1).to_list(1000)
    return [_show(p, ch) for p in rows]


class PostIn(BaseModel):
    kind: Literal["short", "long"] = "short"  # fixed once it exists
    channel: str = ""
    title: str = ""
    description: str = ""
    link: str = ""
    tags: List[str] = []
    category: str = "28"
    for_kids: bool = False
    ai_content: bool = False
    playlist_id: str = ""
    notes: str = ""
    planned_at: Optional[datetime] = None
    media_id: Optional[str] = None   # a finished upload of a Short; "" takes it away
    thumb_id: Optional[str] = None


async def _files(d: PostIn, post: dict) -> dict:
    out: dict = {}
    if d.media_id is not None and d.media_id != (post["video"] or {}).get("media_id"):
        if post["kind"] == "long" and d.media_id:
            raise HTTPException(status_code=400, detail="A long video is uploaded straight to YouTube")
        out.update(video=await insta.ready_video(d.media_id) if d.media_id else None, video_id="", direct=None)  # the old one stays private on YouTube
    if d.thumb_id is not None and d.thumb_id != (post["thumb"] or {}).get("media_id"):
        m = await agents.db.ai_media.find_one({"media_id": d.thumb_id, "status": "ready", "kind": "thumbnail"}) if d.thumb_id else None
        if d.thumb_id and not m:
            raise HTTPException(status_code=400, detail="The thumbnail is not uploaded yet")
        out["thumb"] = {k: m[k] for k in ("media_id", "name", "size")} if m else None
    return out


@ai_youtube_router.post("/ai-agents/youtube/posts")
async def create(payload: PostIn, request: Request):
    user = await agents._member(request)
    ch = await pick(user["user_id"], payload.channel)
    words = _clean({"category": ch["category"], **payload.model_dump(exclude_unset=True), "title": payload.title}, ch)
    when = agents._future(payload.planned_at) if payload.planned_at else None
    files = await _files(payload, {"kind": payload.kind, "video": None, "thumb": None})
    return _show(await add(ch, payload.kind, words, when, user.get("name", ""), **files), ch)


@ai_youtube_router.get("/ai-agents/youtube/posts/{yt_id}")
async def read(yt_id: str, request: Request):
    return _show(*await _own(yt_id, await agents._member(request)))


@ai_youtube_router.put("/ai-agents/youtube/posts/{yt_id}")
async def edit(yt_id: str, payload: PostIn, request: Request):
    """Saving takes the approval away; only a new date or time keeps it."""
    user = await agents._member(request)
    post, ch = await _own(yt_id, user)
    _not_going_out(post)
    fields = {**_clean(payload.model_dump(exclude_unset=True), ch), **await _files(payload, post)}
    if "planned_at" in payload.model_fields_set:
        same = payload.planned_at and post["planned_at"] and _iso(payload.planned_at.astimezone(agents.timezone.utc)) == _iso(post["planned_at"])
        fields["planned_at"] = post["planned_at"] if same else agents._future(payload.planned_at) if payload.planned_at else None
    new = {**post, **fields}
    when = new["planned_at"]
    if post["status"] == "scheduled" and when and _rev({**new, "planned_at": None}, ch) == _rev({**post, "planned_at": None}, ch):
        return _show(await _change(post, ["scheduled"], {**fields, "need_sync": True, "next_try": None}), ch)
    return _show(await _change(post, EDITABLE, {**fields, **UNAPPROVED}, off=True), ch)


class Item(BaseModel):
    yt_id: str
    rev: str


class ApproveIn(BaseModel):
    items: List[Item]


@ai_youtube_router.post("/ai-agents/youtube/approve")
async def approve(payload: ApproveIn, request: Request):
    """Approve exactly the versions the person saw, each for its own date and time."""
    user = await agents._member(request)
    done, skipped = 0, []
    for item in payload.items[:200]:
        try:
            post, ch = await _own(item.yt_id, user)
            if _rev(post, ch) != item.rev or post["status"] not in ("draft", "failed", "tested"):
                raise HTTPException(status_code=409, detail="The video has changed. Refresh the page and try again.")
            if not has_video(post):
                raise HTTPException(status_code=400, detail="Add the video first")
            if ch["status"] != "connected":
                raise HTTPException(status_code=400, detail="Connect YouTube again (YouTube Agent, Account)")
            agents._future(agents._aware(post["planned_at"]))
            await _change(post, ["draft", "failed", "tested"], {
                "status": "scheduled", "owner_id": user["user_id"], "approved_by": user.get("name", ""), "error": "", "warning": "", "need_sync": True,
                "extras_todo": bool(post["thumb"] or post["playlist_id"]), "next_try": None, "tries": 0})
            done += 1
        except HTTPException as e:
            skipped.append({"yt_id": item.yt_id, "reason": e.detail})
    return {"approved": done, "skipped": skipped}


@ai_youtube_router.post("/ai-agents/youtube/posts/{yt_id}/unschedule")
async def unschedule(yt_id: str, request: Request):
    post, ch = await _own(yt_id, await agents._member(request))
    _not_going_out(post)
    return _show(await _change(post, ["scheduled"], dict(UNAPPROVED), off=True), ch)


class ResolveIn(BaseModel):
    is_live: bool


@ai_youtube_router.post("/ai-agents/youtube/posts/{yt_id}/resolve")
async def resolve(yt_id: str, payload: ResolveIn, request: Request):
    post, ch = await _own(yt_id, await agents._member(request))
    if payload.is_live:
        return _show(await _change(post, ["check"], {"status": "published", "published_at": post["planned_at"], "error": ""}), ch)
    return _show(await _change(post, ["check"], dict(UNAPPROVED), off=True), ch)


@ai_youtube_router.delete("/ai-agents/youtube/posts/{yt_id}")
async def delete(yt_id: str, request: Request):
    """Kept as deleted, so a copied reel does not come back. A video on YouTube stays there, private."""
    post, _ = await _own(yt_id, await agents._member(request))
    _not_going_out(post)
    await _change(post, EDITABLE, {"status": "deleted", "video": None, "thumb": None, "direct": None, "need_sync": False}, off=True)
    return {"deleted": True}


@ai_youtube_router.post("/ai-agents/youtube/posts/{yt_id}/video-link")
async def video_link(yt_id: str, request: Request):
    post, _ = await _own(yt_id, await agents._member(request))
    if (post["video"] or {}).get("status") != "ready":
        raise HTTPException(status_code=404, detail="This video is not kept here")
    return {"path": urlparse(await insta._public_link({"post_id": yt_id, "video": post["video"]}, "video")).path}


async def _bytes(media_id: str) -> bytes:
    pieces = await agents.db.ai_media_chunks.find({"media_id": media_id}).sort("n", 1).to_list(100)
    return b"".join(bytes(p["data"]) for p in pieces)


@ai_youtube_router.get("/ai-agents/youtube/posts/{yt_id}/thumbnail")
async def thumbnail(yt_id: str, request: Request):
    post, _ = await _own(yt_id, await agents._member(request))
    data = await _bytes(post["thumb"]["media_id"]) if post["thumb"] else b""
    if not data:
        raise HTTPException(status_code=404, detail="No thumbnail")
    return Response(data, media_type=insta.image_type(data), headers={"Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff"})


# ============================ a long video: straight through to YouTube ============================

class DirectIn(BaseModel):
    name: str
    size: int


async def _direct(yt_id: str, request: Request) -> tuple:
    post, ch = await _own(yt_id, await agents._member(request))
    if post["kind"] != "long":
        raise HTTPException(status_code=400, detail="Only a long video is uploaded this way")
    if post["status"] not in ("draft", "failed", "tested"):
        raise HTTPException(status_code=409, detail="Remove the approval first, then change the video")
    return post, ch


@ai_youtube_router.post("/ai-agents/youtube/posts/{yt_id}/direct")
async def direct_start(yt_id: str, payload: DirectIn, request: Request):
    """Start, or go on with the same file after the page was closed. `next` = the first byte still missing."""
    post, ch = await _direct(yt_id, request)
    if not 1 <= payload.size <= LONG_MAX:
        raise HTTPException(status_code=400, detail="The video can have at most 50 GB")
    old, name = post["direct"], agents._text(payload.name, 150) or "video.mp4"
    try:
        if old and (old["name"], old["size"]) == (name, payload.size):
            try:
                at, video_id = await _put(ch, unseal(old["session"]), payload.size)
                return await _direct_state(post, at, video_id)
            except YtError as e:
                if e.reason != "session_gone":
                    raise
        session = await _start(ch, post, name, payload.size)
    except YtError as e:
        raise HTTPException(status_code=502, detail=e.message)
    await _change(post, ["draft", "failed", "tested"], {"direct": {"session": seal(session), "name": name, "size": payload.size}})
    return {"next": 0, "chunk": insta.CHUNK, "done": False}


async def _direct_state(post: dict, at: int, video_id: str) -> dict:
    if video_id:
        d = post["direct"]
        done = await agents.db.youtube_posts.update_one({"yt_id": post["yt_id"], "direct.session": d["session"]}, {"$set": {
            "video": {"status": "on_youtube", "name": d["name"], "size": d["size"]}, "video_id": video_id, "synced": False, "direct": None, "error": "", "updated_at": agents._now()}})
        if not done.modified_count:
            raise HTTPException(status_code=409, detail="Another upload was started for this video")
    return {"next": at, "chunk": insta.CHUNK, "done": bool(video_id)}


@ai_youtube_router.put("/ai-agents/youtube/posts/{yt_id}/direct/{at}")
async def direct_piece(yt_id: str, at: int, request: Request):
    post, ch = await _direct(yt_id, request)
    d = post["direct"]
    if not d or not 0 <= at < d["size"]:
        raise HTTPException(status_code=404, detail="Upload not found. Choose the file again.")
    data = bytearray()
    async for part in request.stream():
        data += part
        if len(data) > insta.CHUNK:
            break
    if len(data) != min(insta.CHUNK, d["size"] - at):
        raise HTTPException(status_code=400, detail="This part of the video is incomplete")
    if at == 0 and not insta._is_video(bytes(data[:12])):
        raise HTTPException(status_code=400, detail="Only MP4 and MOV videos work")
    try:
        got, video_id = await _put(ch, unseal(d["session"]), d["size"], at, bytes(data))
    except YtError as e:
        # 503: the page asks where YouTube stopped and goes on from there
        raise HTTPException(status_code=503 if e.again and e.reason != "session_gone" else 502, detail=e.message)
    return await _direct_state(post, got, video_id)


# ============================ background work ============================

async def _claim(which: dict, again: str = "next_try") -> Optional[dict]:
    """Production runs two server processes; only one gets a post."""
    now = agents._now()
    return await agents.db.youtube_posts.find_one_and_update(
        {"$and": [which, {"$or": [{"busy_until": None}, {"busy_until": {"$lt": now}}]}, {"$or": [{again: None}, {again: {"$lt": now}}]}]},
        {"$set": {"busy_until": now + BUSY}}, sort=[("planned_at", 1)], return_document=ReturnDocument.AFTER)


async def _set(post: dict, fields: dict, **only) -> bool:
    return bool((await agents.db.youtube_posts.update_one({"yt_id": post["yt_id"], **only}, {"$set": fields})).modified_count)


async def _fail(post: dict, message: str, status: str = "failed"):
    now = await agents.db.youtube_posts.find_one({"yt_id": post["yt_id"]}, {"_id": 0})
    if not now or now["status"] != "scheduled":
        return
    try:
        await _change(now, ["scheduled"], {"status": status, "error": message, "need_sync": False}, off=status == "failed")
    except HTTPException:  # the owner changed it this moment
        return
    await agents._alert(now["owner_id"], "A YouTube video needs attention", f"{now['title']}: {message}")


async def _try(post: dict, work):
    """Run one step. Trouble that passes is tried again: after 1, 2, 4, 8, then every 16 minutes."""
    free = {"busy_until": None}
    try:
        await work(post)
        await _set(post, {**free, "tries": 0, "next_try": None})
    except YtError as e:
        if not e.again:
            await _set(post, free)
            return await _fail(post, e.message)
        n = post["tries"]
        wait = timedelta(hours=1) if e.reason in WAIT_HOUR else timedelta(minutes=2 ** min(n, 4))
        await _set(post, {**free, "tries": n + 1, "next_try": agents._now() + wait})
        await _set(post, {"error": f"{e.message}. Trying again."}, status="scheduled")
    except Exception as e:
        logger.error(f"YouTube step failed for {post['yt_id']}: {type(e).__name__}")
        await _set(post, {**free, "tries": post["tries"] + 1, "next_try": agents._now() + timedelta(minutes=2 ** min(post["tries"], 4))})


async def _connected() -> List[dict]:
    out = []
    for c in await agents.db.youtube_channels.find({"is_active": True, "status": "connected"}, {"_id": 0}).to_list(200):
        user = await agents.db.users.find_one({"user_id": c["user_id"]}, {"_id": 0, "role": 1, "is_active": 1}) or {}
        if agents.is_super_admin(user) and user.get("is_active") is not False:
            out.append({**DEFAULTS, **c})
    return out


def _of(ch: dict) -> dict:
    return {"channel_id": ch["channel_id"], "owner_id": ch["user_id"]}


async def upload_due():
    """Shorts go up private, some hours before their time."""
    for ch in await _connected():
        async def send(post: dict, ch=ch):
            v, db = post["video"], agents.db
            session, at, video_id = v.get("session"), 0, ""
            if session:  # an earlier try stopped: ask how far it came
                try:
                    session = unseal(session)
                    at, video_id = await _put(ch, session, v["size"])
                except YtError as e:
                    if e.reason != "session_gone":
                        raise
                    session = None
            if not session:
                session = await _start(ch, post, v["name"], v["size"])
                if not await _set(post, {"video.session": seal(session)}, **{"video.media_id": v["media_id"]}):
                    return
                at = 0
            while not video_id:
                n = at // insta.CHUNK
                piece = await db.ai_media_chunks.find_one({"media_id": v["media_id"], "n": n})
                if not piece:
                    raise YtError("no_file", "The video file is gone. Upload it again.")
                before = at
                at, video_id = await _put(ch, session, v["size"], at, bytes(piece["data"])[at - n * insta.CHUNK:])
                if not video_id and at <= before:
                    raise YtError("stuck", "YouTube did not take the video", again=True)
                await _set(post, {"busy_until": agents._now() + BUSY})
            await _set(post, {"video_id": video_id, "synced": False, "error": ""}, **{"video.media_id": v["media_id"]})

        while not is_test(ch):
            post = await _claim({**_of(ch), "status": "scheduled", "video.status": "ready", "video_id": "", "planned_at": {"$lte": agents._now() + LEAD}})
            if not post:
                break
            await _try(post, send)


async def sync():
    """Tell YouTube what changed: first what must stay private, then the new date and words."""
    db = agents.db
    for ch in await _connected():
        async def hide(post: dict, ch=ch):
            for video_id in post["hide_ids"]:
                try:
                    await _call(ch, "PUT", f"{API}/videos", params={"part": "status"}, json={"id": video_id, "status": _flags(post)})
                except YtError as e:
                    if e.reason != "videoNotFound":
                        raise
                await db.youtube_posts.update_one({"yt_id": post["yt_id"]}, {"$pull": {"hide_ids": video_id}})

        async def send(post: dict, ch=ch):
            now = agents._now()
            if agents._aware(post["planned_at"]) < now - GRACE:
                raise YtError("late", LATE)
            # Marked before the call: if the approval is taken away while it runs, the video is hidden afterwards.
            post = await db.youtube_posts.find_one_and_update({"yt_id": post["yt_id"], "status": "scheduled", "need_sync": True, "updated_at": post["updated_at"], "hide_ids": []},
                                                              {"$set": {"synced": True}}, return_document=ReturnDocument.AFTER)
            if not post:
                return
            when = agents._aware(post["planned_at"])
            timing = {"publishAt": when.strftime("%Y-%m-%dT%H:%M:%SZ")} if when > now + timedelta(seconds=30) else {"privacyStatus": "public"}
            await _call(ch, "PUT", f"{API}/videos", params={"part": "snippet,status"}, json={"id": post["video_id"], "snippet": _snippet(ch, post), "status": {**_flags(post), **timing}})
            await _set(post, {"need_sync": False, "error": ""}, status="scheduled", updated_at=post["updated_at"])

        for which, work in (({"channel_id": ch["channel_id"], "hide_ids.0": {"$exists": True}}, hide),
                            ({**_of(ch), "status": "scheduled", "need_sync": True, "video_id": {"$ne": ""}, "hide_ids": []}, send)):
            while work is hide or not is_test(ch):
                post = await _claim(which)
                if not post:
                    break
                await _try(post, work)


async def extras():
    """Thumbnail and playlist. A problem here never stops the video itself."""
    for ch in await _connected():
        if is_test(ch):
            continue
        while True:
            post = await _claim({**_of(ch), "status": {"$in": ["scheduled", "published"]}, "synced": True, "need_sync": False, "extras_todo": True}, "extras_next")
            if not post:
                break
            fields: dict = {"extras_todo": False}
            try:
                if post["thumb"] and post.get("thumb_on") != [post["video_id"], post["thumb"]["media_id"]]:
                    v = await _video(ch, post["video_id"]) or {}
                    if (v.get("processingDetails") or {}).get("processingStatus") == "processing":
                        raise YtError("processing", again=True)
                    data = await _bytes(post["thumb"]["media_id"])
                    await _call(ch, "POST", f"{UPLOAD}/thumbnails/set", params={"videoId": post["video_id"], "uploadType": "media"}, headers={"Content-Type": insta.image_type(data)}, content=data)
                    await _set(post, {"thumb_on": [post["video_id"], post["thumb"]["media_id"]]})
                if post["playlist_id"] and post.get("listed") != [post["video_id"], post["playlist_id"]]:
                    await _call(ch, "POST", f"{API}/playlistItems", params={"part": "snippet"}, json={"snippet": {"playlistId": post["playlist_id"], "resourceId": {"kind": "youtube#video", "videoId": post["video_id"]}}})
                    fields["listed"] = [post["video_id"], post["playlist_id"]]
            except YtError as e:
                late = agents._aware(post["planned_at"]) < agents._now() - timedelta(hours=6)
                if e.again and not late:
                    fields = {"extras_next": agents._now() + timedelta(minutes=2)}
                else:
                    fields["warning"] = f"The thumbnail or playlist could not be set. {e.message if e.reason != 'processing' else 'YouTube is still working on the video.'} You can set it in YouTube Studio."
                    await agents._alert(post["owner_id"], "A YouTube thumbnail or playlist was not set", f"{post['title']}: {fields['warning']}")
            except Exception as e:
                logger.error(f"YouTube extras failed for {post['yt_id']}: {type(e).__name__}")
                fields = {"extras_next": agents._now() + timedelta(minutes=16)}
            await _set(post, {**fields, "busy_until": None})


LATE = "The video was not on YouTube in time. Choose a new date and approve it."
WRONG = {"rejected": "YouTube refused the video. Open YouTube Studio to see why.", "failed": "YouTube could not read the video. Upload it again."}


async def confirm():
    """After the time: is it really public?"""
    db, now = agents.db, agents._now()
    for ch in await _connected():
        async def look(post: dict, ch=ch):
            v = await _video(ch, post["video_id"])
            state = (v or {}).get("status") or {}
            if state.get("privacyStatus") == "public" and state.get("uploadStatus") not in WRONG:
                await _set(post, {"status": "published", "published_at": post["planned_at"], "error": ""}, status="scheduled")
            elif not v or state.get("uploadStatus") in WRONG:
                raise YtError("gone", WRONG.get(state.get("uploadStatus"), "The video is not on YouTube any more."))
            elif agents._aware(post["planned_at"]) < now - timedelta(minutes=30):
                await _fail(post, "The video is not public yet. Check YouTube Studio.", "check")
            else:
                raise YtError("not_yet", "YouTube has not made it public yet", again=True)

        while not is_test(ch):
            post = await _claim({**_of(ch), "status": "scheduled", "synced": True, "need_sync": False, "planned_at": {"$lte": now - timedelta(minutes=2)}})
            if not post:
                break
            await _try(post, look)

    # Whatever did not go out must not wait unseen.
    due = {"status": "scheduled", "planned_at": {"$lte": now}, "$or": [{"busy_until": None}, {"busy_until": {"$lt": now}}]}
    async for post in db.youtube_posts.find(due, {"_id": 0}).limit(200):
        ch = await db.youtube_channels.find_one({"user_id": post["owner_id"], "channel_id": post["channel_id"]}) or {}
        when = agents._aware(post["planned_at"])
        if ch.get("is_active") and is_test(ch) and not post["synced"]:
            await _set(post, {"status": "tested", "error": "", "need_sync": False, "updated_at": now}, status="scheduled", synced=False)
        elif not post["synced"] and when < now - GRACE:
            await _fail(post, LATE)
        elif post["synced"] and when < now - timedelta(hours=1):
            await _fail(post, "Could not see whether the video is public. Check YouTube Studio.", "check")


async def copy_all():
    for ch in await agents.db.youtube_channels.find({"is_active": True, "ig_id": {"$nin": ["", None]}}, {"_id": 0}).to_list(200):
        await copy_reels({**DEFAULTS, **ch})


async def clean_up():
    db, now = agents.db, agents._now()
    await db.youtube_oauth_states.delete_many({"created_at": {"$lt": now - STATE_TTL}})
    await db.youtube_posts.update_many({"video.status": "ready", "status": "published", "published_at": {"$lt": now - insta.KEEP_AFTER_POST}}, {"$set": {"video": {"status": "on_youtube"}}})


async def youtube_loop():
    """Long uploads have a loop of their own, so they never delay a date that has to be sent."""
    try:
        await ensure_indexes()
    except Exception as e:
        logger.error(f"YouTube indexes not created: {type(e).__name__}")
    await asyncio.gather(insta._every(30, sync, confirm, extras), insta._every(30, upload_due), insta._every(60, copy_all), insta._every(3600, clean_up))


# ============================ MCP tools (used by Claude) ============================
# Claude reads the calendar, writes words and gives a Short its video. It can't approve or publish.

async def _tool_calendar(args: dict) -> dict:
    async def work():
        me = args["_actor"].get("user_id")
        mine = await channels(me)
        if len(mine) > 1 and not args.get("channel"):
            raise HTTPException(status_code=400, detail=f"Several YouTube channels are connected: {', '.join(c['title'] for c in mine)}. Pass channel. If the user did not say which one, ask.")
        ch, month = await pick(me, args.get("channel")), str(args.get("month") or "")
        start, end = agents._month_range(month)
        await copy_reels(ch)
        s = await agents.get_settings()
        find = agents.db.youtube_posts.find
        rows = [_show(p, ch) for p in await find({"channel_id": ch["channel_id"], "status": {"$ne": "deleted"}, "planned_at": {"$gte": start, "$lt": end}}, {"_id": 0}).sort("planned_at", 1).to_list(500)]
        older = await find({"channel_id": ch["channel_id"], "planned_at": {"$lt": start}}, {"_id": 0, "title": 1}).sort("planned_at", -1).to_list(60)
        return {
            "channel": ch["title"], "month": month, "today": datetime.now(agents.IST).strftime("%Y-%m-%d"), "times_are": "India time", "usual_times": ch["post_times"],
            "videos": [{**{k: p[k] for k in ("yt_id", "kind", "date", "time", "status", "title", "description", "tags", "link", "notes", "has_video")}, "copied_from_instagram": p["from_instagram"]} for p in rows],
            "titles_used_before": [p["title"] for p in older],
            "about_this_channel": ch["about"] or "Not set. Ask the user who speaks here.", "content_plan": ch["content_plan"] or "Not set. Ask the user.",
            "business": s["business_info"], "services": s["services"], "voice": s["voice"], "client_results": s["proof_points"] or "None given. Do not claim any results or clients.",
            "link_when_none_is_given": ch["default_link"], "line_for_shorts": ch["short_line"], "line_for_long_videos": ch["long_line"],
            "how_to_work": [
                "Instagram reels the user approved are already here as Shorts. For each draft write a YouTube title (under 70 characters reads best, 100 at most), a description, 5-10 tags, and save them with ai_agents_save_youtube and its yt_id.",
                "YouTube is not Instagram: never ask people to comment a word or to follow to get the link. Say where the link is. In a Short's description a link can't be clicked, so say it is in the channel bio (line_for_shorts). In a long video the description link works (line_for_long_videos). Write {link} where the address belongs; the app fills it in.",
                "For long videos plan the topics with the user first (date, title), and after a yes save them with kind long: the full description, tags, and in notes the outline or script with chapters. The user records and uploads long videos.",
                "A Short needs its own video: the Instagram one asks for a comment. Change its ending so it says the link is in the channel bio. Upload it with ai_agents_youtube_upload when the user asks you to make it.",
                "You only save drafts. The user approves every video in My AI Agents, YouTube Agent. Never invent facts, client names, results or prices. " + agents.UNTRUSTED,
            ],
        }
    return await agents._agent_call(args, work)


async def _tool_save(args: dict) -> dict:
    async def work():
        me, videos = args["_actor"], args.get("videos")
        if not isinstance(videos, list) or not 1 <= len(videos) <= 15:
            raise HTTPException(status_code=400, detail="Send 1-15 videos at a time")
        mine = await channels(me.get("user_id"))
        saved, failed = [], []
        for raw in videos:
            raw = raw if isinstance(raw, dict) else {}
            try:
                words = {k: raw[k] for k in ("title", "description", "tags", "link", "notes") if k in raw}
                if not isinstance(words.get("tags", []), list):
                    raise HTTPException(status_code=400, detail="tags must be a list")
                if raw.get("yt_id"):
                    post, ch = await _own(str(raw["yt_id"]), me)
                    if post["status"] != "draft":
                        raise HTTPException(status_code=409, detail=f"This video is {post['status']}. Only videos waiting for approval can be changed.")
                    fields = _clean(words, ch)
                    if raw.get("date") or raw.get("time"):
                        now = _show(post, ch)
                        fields["planned_at"] = agents._slot(raw.get("date") or now["date"], raw.get("time") or now["time"])
                    if not fields:
                        raise HTTPException(status_code=400, detail="Nothing to change")
                    post = await _change(post, ["draft"], fields)
                else:
                    if len(mine) > 1 and not args.get("channel"):
                        raise HTTPException(status_code=400, detail="Several YouTube channels are connected. Pass channel.")
                    ch = await pick(me.get("user_id"), args.get("channel"))
                    if raw.get("kind") not in ("short", "long"):
                        raise HTTPException(status_code=400, detail="kind must be short or long")
                    when = agents._slot(raw.get("date"), raw.get("time") or ch["post_times"][0])
                    if await agents.db.youtube_posts.find_one({"channel_id": ch["channel_id"], "planned_at": when, "status": {"$ne": "deleted"}}):
                        raise HTTPException(status_code=409, detail="There is already a video at this date and time")  # so repeating a call is safe
                    post = await add(ch, raw["kind"], _clean({"title": "", **words}, ch), when, "Claude")
                saved.append({"yt_id": post["yt_id"], "title": post["title"]})
            except HTTPException as e:
                failed.append({"yt_id": raw.get("yt_id"), "title": raw.get("title"), "reason": e.detail})
        return {"saved": saved, "not_saved": failed, "status": "waiting for the user to approve in YouTube Agent"}
    return await agents._agent_call(args, work)


async def _tool_upload(args: dict) -> dict:
    async def work():
        from ai_series import upload_address
        post, _ = await _own(str(args.get("yt_id") or ""), args["_actor"])
        if post["status"] != "draft" or post["kind"] != "short":
            raise HTTPException(status_code=409, detail="Only a Short that waits for approval can get a video this way. The user uploads long videos in YouTube Agent.")
        return await upload_address(args.get("name"), int(args.get("size_bytes") or 0), yt_id=post["yt_id"])
    return await agents._agent_call(args, work)


async def video_from_claude(yt_id: str, video: dict):
    post = await agents.db.youtube_posts.find_one({"yt_id": yt_id, "status": "draft"}, {"_id": 0})
    if not post:
        raise HTTPException(status_code=409, detail="This Short is not waiting for a video any more")
    await _change(post, ["draft"], {"video": video, "video_id": ""}, off=True)


_S = {"type": "string"}
_CH = {"type": "string", "description": "Name of the YouTube channel. Needed when several are connected."}
YOUTUBE_TOOLS: List[dict] = [
    {
        "name": "ai_agents_youtube",
        "description": "Start here for YouTube: Shorts and long videos of one month. Returns the videos (approved Instagram reels are already copied in), what is still missing, the business info and how to write for YouTube.",
        "input_schema": {"type": "object", "required": ["month"], "properties": {"month": {"type": "string", "description": "2027-01"}, "channel": _CH}},
        "handler": _tool_calendar,
    },
    {
        "name": "ai_agents_save_youtube",
        "description": "Save 1-15 YouTube videos: with yt_id it changes a draft (send only what changes), without it adds a new one. Drafts only: the user approves them.",
        "input_schema": {"type": "object", "required": ["videos"], "properties": {"channel": _CH, "videos": {"type": "array", "items": {"type": "object", "properties": {
            "yt_id": _S, "kind": {"type": "string", "enum": ["short", "long"], "description": "New videos only"}, "date": {"type": "string", "description": "2027-01-15"}, "time": {"type": "string", "description": "18:00, India time"},
            "title": {"type": "string", "description": "At most 100 characters, no < or >"}, "description": {"type": "string", "description": "At most 5000 characters. {link} becomes the link."},
            "tags": {"type": "array", "items": _S}, "link": {"type": "string", "description": "https link for this video. Leave out if it is not online yet; never guess."},
            "notes": {"type": "string", "description": "Script or outline, only the user sees it"}}}}}},
        "handler": _tool_save,
    },
    {
        "name": "ai_agents_youtube_upload",
        "description": "Get a private address to upload the finished video file (MP4 or MOV, at most 300 MB) of one Short. It then waits for the user's approval.",
        "input_schema": {"type": "object", "required": ["yt_id", "size_bytes"], "properties": {"yt_id": _S, "name": {"type": "string", "description": "File name, ending in .mp4 or .mov"}, "size_bytes": {"type": "integer"}}},
        "handler": _tool_upload,
    },
]

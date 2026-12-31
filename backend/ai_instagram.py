"""
My AI Agents: the Instagram account, videos for Reels, and posting to Instagram.

Uses Meta's official "Instagram API with Unified Login" for the owner's own
professional account. The calendar, approval and scheduling are the same ones
LinkedIn uses (ai_agents_routes, posts with channel "instagram").

Instagram takes no uploads for pictures: it fetches them from an address of
ours. That address is a random link made for one post and valid for a few hours.

Videos are stored in MongoDB in pieces, because the container has no lasting
disk. They are removed a week after posting; Instagram keeps its own copy.

Collections: instagram_accounts, instagram_oauth_states, ai_media,
ai_media_chunks, ai_public_links.
"""
import asyncio
import ipaddress
import logging
import os
import re
import secrets
import socket
import tempfile
import time
from datetime import datetime, timedelta, timezone
from typing import Any, List, Literal, Optional
from urllib.parse import urlencode, urljoin, urlparse

import requests
from bson import Binary
from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import RedirectResponse, StreamingResponse
from pydantic import BaseModel
from pymongo import ReturnDocument

import ai_agents_routes as agents
import post_cards

logger = logging.getLogger(__name__)
ai_instagram_router = APIRouter(tags=["My AI Agents"])

APP_ID = os.environ.get("INSTAGRAM_APP_ID", "")
APP_SECRET = os.environ.get("INSTAGRAM_APP_SECRET", "")


def _config_id(value: str) -> str:
    """The number itself, also when Meta's whole Login URL was pasted."""
    found = re.search(r"config_id=(\d+)", value) or re.fullmatch(r"\s*(\d+)\s*", value)
    return found.group(1) if found else ""


CONFIG_ID = _config_id(os.environ.get("INSTAGRAM_CONFIG_ID", ""))  # the list of permissions, made in the Meta app
REDIRECT_URI = os.environ.get("INSTAGRAM_REDIRECT_URI") or "https://os.drawlead.com/api/oauth/instagram/callback"
SITE = "/".join(REDIRECT_URI.split("/")[:3])  # Instagram fetches pictures and videos from here
FRONTEND_URL = (os.environ.get("FRONTEND_URL") or SITE).rstrip("/")
API_VERSION = os.environ.get("INSTAGRAM_API_VERSION") or "v27.0"
GRAPH = f"https://graph.facebook.com/{API_VERSION}"
REPLY_SCOPES = ["instagram_manage_comments", "instagram_manage_messages"]
NEVER = timedelta(days=3650)  # stored for a sign-in without an end date
STATE_TTL = timedelta(minutes=15)

VIDEO_MAX = 300 * 1024 * 1024  # Instagram's own limit for a Reel
KIT_MAX = 50 * 1024 * 1024
THUMB_MAX = 10 * 1024 * 1024
CHUNK = 4 * 1024 * 1024
LINK_TTL = timedelta(hours=3)
PREPARE_MAX = 7 * 60  # seconds; must stay below agents.STUCK_AFTER
POLL = 5
KEEP_AFTER_POST = timedelta(days=7)
WATCH = timedelta(days=30)  # how long comments of a post are read
NO_ID = {"instagram_media_id": {"$in": [None, ""]}}  # comments of such a post can't be read
KEEP_UNUSED = timedelta(days=2)
TICK_SECONDS = 20


class InstagramUnclear(Exception):
    """No clear answer (timeout, 5xx)."""


class InstagramGone(HTTPException):
    """Instagram says this post, or other object, does not exist (deleted or archived)."""


class InstagramUncertainError(HTTPException):
    """The post MAY be live. Never repeated automatically."""


async def ensure_indexes():
    db = agents.db
    if "user_id_1" in await db.instagram_accounts.index_information():
        await db.instagram_accounts.drop_index("user_id_1")  # from when a person had one account
    await db.instagram_accounts.create_index([("user_id", 1), ("ig_id", 1)], unique=True)
    await db.ai_media.create_index("media_id", unique=True)
    await db.ai_media_chunks.create_index([("media_id", 1), ("n", 1)], unique=True)
    await db.ai_public_links.create_index("token", unique=True)


async def migrate():
    """From one account with shared settings to several, each with its own. Runs once per old account."""
    db = agents.db
    old = await db.ai_agent_settings.find_one({"key": "default"}) or {}
    async for a in db.instagram_accounts.find({"added_at": {"$exists": False}}):
        mine = {"owner_id": a["user_id"], "ig_id": {"$exists": False}}
        await db.ai_posts.update_many({**mine, "channel": "instagram"}, {"$set": {"ig_id": a["ig_id"]}})
        # Drafts have no owner yet.
        await db.ai_posts.update_many({"owner_id": None, "ig_id": {"$exists": False}, "channel": "instagram"}, {"$set": {"ig_id": a["ig_id"]}})
        await db.ai_auto_replies.update_many(mine, {"$set": {"ig_id": a["ig_id"]}})
        ids = await db.ai_posts.distinct("post_id", {"channel": "instagram", "ig_id": a["ig_id"]})
        await db.ai_instagram_comments.update_many({"post_id": {"$in": ids}, "ig_id": {"$exists": False}}, {"$set": {"ig_id": a["ig_id"]}})
        await db.instagram_accounts.update_one({"_id": a["_id"], "added_at": {"$exists": False}}, {"$set": {
            "live_posting": bool(old.get("instagram_live_posting")), "post_times": old.get("instagram_post_times") or ["18:00"],
            "content_plan": old.get("instagram_content_plan") or "", "added_at": a.get("connected_at") or agents._now()}})


# ============================ Instagram calls ============================

def _request(method: str, url: str, token: str = "", raw: bool = False, **kw) -> dict:
    try:
        r = requests.request(method, url, timeout=30, headers={"Authorization": f"Bearer {token}"} if token else None, **kw)
    except requests.RequestException as e:  # its text can hold the address with a secret in it
        raise InstagramUnclear(type(e).__name__)
    try:
        body = r.json()
    except ValueError:
        body = {}
    body = body if isinstance(body, dict) else {}
    error = body.get("error") if isinstance(body.get("error"), dict) else {}
    if r.status_code >= 500 or error.get("is_transient"):
        raise InstagramUnclear(f"HTTP {r.status_code}")
    if r.status_code != 200 or error:
        reason = error.get("error_user_msg") or error.get("message") or body.get("error_message") or f"HTTP {r.status_code}"
        # Meta's code for "Object with ID ... does not exist".
        gone = error.get("code") == 100 and (error.get("error_subcode") == 33 or re.search(r"Object with ID .* does not exist", str(error.get("message"))))
        raise (InstagramGone if gone else HTTPException)(status_code=502, detail=f"Instagram said no: {str(reason)[:300]}")
    # Some single answers come wrapped as {"data": [{...}]}. Lists are read with raw=True.
    data = body.get("data")
    return data[0] if not raw and isinstance(data, list) and len(data) == 1 else body


async def _call(method: str, path: str, token: str, **kw) -> dict:
    return await asyncio.to_thread(_request, method, f"{GRAPH}/{path}", token, **kw)


async def account(user_id: Optional[str], ig_id: Optional[str]) -> Optional[dict]:
    a = await agents.db.instagram_accounts.find_one({"user_id": user_id, "ig_id": ig_id, "is_active": True}, {"_id": 0}) if ig_id else None
    return a if a and agents._aware(a["token_expiry"]) > agents._now() else None


async def _public_link(post: dict, kind: str, index: int = 0) -> str:
    token = secrets.token_urlsafe(32)
    await agents.db.ai_public_links.insert_one({
        "token": token, "post_id": post["post_id"], "kind": kind, "index": index,
        "media_id": (post.get("video") or {}).get("media_id"), "expires_at": agents._now() + LINK_TTL})
    return f"{SITE}/api/ai-agents/public/{token}"


async def publish_instagram_post(user_id: str, post: dict) -> dict:
    """Post one image, carousel or Reel. HTTPException = nothing was posted;
    InstagramUncertainError = it may be live."""
    acct = await account(user_id, post.get("ig_id"))
    if not acct:
        raise HTTPException(status_code=400, detail="Instagram is not connected, or needs connecting again")
    token, ig, stop = acct["access_token"], acct["ig_id"], time.monotonic() + PREPARE_MAX

    async def container(**fields) -> str:
        if time.monotonic() > stop:
            raise HTTPException(status_code=504, detail="Instagram took too long to prepare the post. Nothing was posted.")
        made = str((await _call("POST", f"{ig}/media", token, json=fields)).get("id") or "")
        if not made:
            raise HTTPException(status_code=502, detail="Instagram gave no answer to work with. Nothing was posted.")
        while True:
            try:
                state = await _call("GET", made, token, params={"fields": "status_code,status"})
            except InstagramUnclear:
                state = {}
            if state.get("status_code") == "FINISHED":
                return made
            if state.get("status_code") in ("ERROR", "EXPIRED"):
                raise HTTPException(status_code=502, detail=f"Instagram could not use this file: {str(state.get('status') or 'no reason given')[:300]}")
            if time.monotonic() > stop:
                raise HTTPException(status_code=504, detail="Instagram took too long to prepare the post. Nothing was posted.")
            await asyncio.sleep(POLL)

    try:
        try:
            if post["format"] == "reel":
                ready = await container(media_type="REELS", video_url=await _public_link(post, "video"), caption=post["body"])
            elif post["format"] == "carousel":
                items = [await container(image_url=await _public_link(post, "slide", i), is_carousel_item=True) for i in range(len(post["slides"]))]
                ready = await container(media_type="CAROUSEL", children=",".join(items), caption=post["body"])
            else:
                ready = await container(image_url=await _public_link(post, "slide"), caption=post["body"])
        except InstagramUnclear as e:  # only prepared so far, so this is a plain failure
            raise HTTPException(status_code=502, detail=f"Instagram did not answer ({e}). Nothing was posted.")
        media_id = ""
        try:
            media_id = str((await _call("POST", f"{ig}/media_publish", token, json={"creation_id": ready})).get("id") or "")
        except InstagramUnclear:
            # The prepared post itself knows whether it went out.
            await asyncio.sleep(POLL)
            try:
                live = (await _call("GET", ready, token, params={"fields": "status_code"})).get("status_code") == "PUBLISHED"
            except (InstagramUnclear, HTTPException):
                live = False
            if not live:
                raise InstagramUncertainError(status_code=504, detail="Instagram did not answer. Look at your profile before posting again.")
        return await _live_post(acct, media_id, post["body"])
    finally:
        await agents.db.ai_public_links.delete_many({"post_id": post["post_id"]})


async def _live_post(acct: dict, media_id: str, caption: str) -> dict:
    """The live post's id and address, "" where unknown (tried again later)."""
    url = ""
    try:
        if media_id:
            url = (await _call("GET", media_id, acct["access_token"], params={"fields": "permalink"})).get("permalink")
        else:
            found = await _call("GET", f"{acct['ig_id']}/media", acct["access_token"], raw=True, params={"fields": "id,caption,permalink", "limit": 5})
            row = next((r for r in found.get("data") or [] if (r.get("caption") or "").strip() == caption.strip()), {})
            media_id, url = str(row.get("id") or ""), row.get("permalink")
    except (InstagramUnclear, HTTPException):
        pass
    host = urlparse(str(url or "")).hostname or ""
    safe = host == "instagram.com" or host.endswith(".instagram.com")
    return {"instagram_media_id": media_id, "permalink": url if safe else ""}


# ============================ connect ============================

@ai_instagram_router.get("/oauth/instagram/connect")
async def connect(request: Request):
    user = await agents._member(request, admin=True)
    if not APP_ID or not APP_SECRET or not CONFIG_ID:
        raise HTTPException(status_code=409, detail="The Instagram app is not set up on the server yet")
    state = secrets.token_urlsafe(32)
    await agents.db.instagram_oauth_states.insert_one({"state": state, "user_id": user["user_id"], "project_id": (agents.scope() or {}).get("project_id"), "created_at": agents._now()})
    return {"authorization_url": "https://www.facebook.com/dialog/oauth?" + urlencode({
        "client_id": APP_ID, "config_id": CONFIG_ID, "redirect_uri": REDIRECT_URI, "response_type": "code",
        "display": "popup", "prompt": "login", "state": state})}


class SignInProblem(Exception):
    """The person can fix this; the text is a code the page knows."""


def _inspect(token: str) -> dict:
    """What Meta knows about a token: is_valid, scopes, expires_at (0 = never)."""
    info = _request("GET", f"{GRAPH}/debug_token", params={"input_token": token, "access_token": f"{APP_ID}|{APP_SECRET}"}).get("data")
    return info if isinstance(info, dict) else {}


def _expiry(info: dict):
    at = int(info.get("expires_at") or 0)
    return datetime.fromtimestamp(at, timezone.utc) if at else agents._now() + NEVER


def _sign_in(code: str) -> dict:
    """Trade the code for a token and read which Instagram accounts were shared."""
    ask = {"client_id": APP_ID, "client_secret": APP_SECRET, "code": code}
    try:
        token = _request("GET", f"{GRAPH}/oauth/access_token", params=ask)["access_token"]
    except HTTPException:  # Meta's guide leaves the address out; its older sign-in insists on it
        token = _request("GET", f"{GRAPH}/oauth/access_token", params={**ask, "redirect_uri": REDIRECT_URI})["access_token"]
    shared = _request("GET", f"{GRAPH}/me/assigned_instagram_accounts", token, raw=True, params={"fields": "id,username"}).get("data") or []
    if not shared:
        raise SignInProblem("no_account")
    info = _inspect(token)
    return {"accounts": [{"ig_id": str(x["id"]), "username": str(x.get("username") or "")} for x in shared],
            "permissions": [str(x) for x in info.get("scopes") or []], "access_token": token, "token_expiry": _expiry(info)}


@ai_instagram_router.get("/oauth/instagram/callback")
async def callback(code: str = "", state: str = "", error: str = ""):
    from ai_projects import add_new, back_to
    pending = await agents.db.instagram_oauth_states.find_one_and_delete({"state": state}) if state else None
    back = FRONTEND_URL + back_to(pending)
    if error:
        return RedirectResponse(f"{back}instagram_error=denied")
    if not code or not pending or agents._aware(pending["created_at"]) < agents._now() - STATE_TTL:
        return RedirectResponse(f"{back}instagram_error=invalid_state")
    try:
        found = await asyncio.to_thread(_sign_in, code.split("#")[0])
    except SignInProblem as e:
        return RedirectResponse(f"{back}instagram_error={e}")
    except (InstagramUnclear, HTTPException, KeyError, ValueError) as e:
        logger.error(f"Instagram sign-in failed: {getattr(e, 'detail', None) or type(e).__name__}")
        return RedirectResponse(f"{back}instagram_error=failed")
    now, owner, shared = agents._now(), pending["user_id"], found.pop("accounts")
    before = {a["ig_id"] for a in await agents.ig_accounts(owner)}
    for n, a in enumerate(shared):  # a new one starts in test mode
        await agents.db.instagram_accounts.update_one({"user_id": owner, "ig_id": a["ig_id"]}, {
            "$set": {**found, "username": a["username"], "is_active": True, "connected_at": now, "tried_at": now, "expiry_warned": False},
            "$setOnInsert": {**agents.IG_DEFAULTS, "added_at": now + timedelta(milliseconds=n)}}, upsert=True)
    if not before:  # posts written before anything was connected
        await agents.db.ai_posts.update_many({"channel": "instagram", "ig_id": {"$in": [None, ""]}}, {"$set": {"ig_id": (await agents.ig_pick(owner))["ig_id"]}})
    await add_new(pending, "ig_ids", [a["ig_id"] for a in shared if a["ig_id"] not in before])
    new = next((a["ig_id"] for a in shared if a["ig_id"] not in before), shared[0]["ig_id"])
    return RedirectResponse(f"{back}instagram_connected=true&account={new}")


@ai_instagram_router.post("/oauth/instagram/disconnect")
async def disconnect(request: Request, account: str = ""):
    user = await agents._member(request, admin=True)
    acct = await agents.ig_pick(user["user_id"], account)
    if acct:
        await agents.db.instagram_accounts.update_one({"user_id": user["user_id"], "ig_id": acct["ig_id"]}, {"$set": {"is_active": False, "access_token": ""}})
    return {"connected": False}


# ============================ videos ============================

class UploadIn(BaseModel):
    name: str
    size: int
    kind: Literal["video", "kit", "thumbnail"] = "video"  # kit: the zip Claude needs to make reels; thumbnail: for YouTube


def image_type(first: bytes) -> str:
    return "image/jpeg" if first[:3] == b"\xff\xd8\xff" else "image/png" if first[:8] == b"\x89PNG\r\n\x1a\n" else ""


def _is_video(first: bytes) -> bool:
    return first[4:8] == b"ftyp"  # MP4 and MOV


async def _new_media(name: Any, size: int, by: str, **extra) -> str:
    media_id = f"aimedia_{secrets.token_hex(12)}"
    await agents.db.ai_media.insert_one({
        "media_id": media_id, "name": agents._text(name, 150) or "video.mp4", "size": size, "status": "uploading",
        "created_by": by, "created_at": agents._now(), **extra})
    return media_id


async def ready_video(media_id: Any) -> dict:
    """The video part of a post, for a finished upload."""
    m = await agents.db.ai_media.find_one({"media_id": str(media_id), "status": "ready", "kind": {"$nin": ["kit", "thumbnail"]}})
    if not m:
        raise HTTPException(status_code=400, detail="The video is not uploaded yet")
    return {"status": "ready", "media_id": m["media_id"], "name": m["name"], "size": m["size"]}


def linked_video(url: Any) -> dict:
    """A video still to be fetched from a link Claude gave."""
    if not str(url or "").startswith("https://") or not agents.http_url(url):
        raise HTTPException(status_code=400, detail="video_url must be a direct https:// link to an MP4 or MOV file")
    return {"status": "fetching", "source_url": str(url)[:2000], "claimed_at": None}


@ai_instagram_router.post("/ai-agents/media")
async def start_upload(payload: UploadIn, request: Request):
    user = await agents._member(request)
    most, name = {"kit": (KIT_MAX, "kit"), "thumbnail": (THUMB_MAX, "thumbnail")}.get(payload.kind, (VIDEO_MAX, "video"))
    if not 1 <= payload.size <= most:
        raise HTTPException(status_code=400, detail=f"The {name} can have at most {most // 1048576} MB")
    return {"media_id": await _new_media(payload.name, payload.size, user.get("name", ""), kind=payload.kind), "chunk": CHUNK}


@ai_instagram_router.put("/ai-agents/media/{media_id}/{n}")
async def upload_piece(media_id: str, n: int, request: Request):
    await agents._member(request)
    return await save_piece(media_id, n, request)


async def save_piece(media_id: str, n: int, request: Request) -> dict:
    return await _store_piece({"media_id": media_id}, n, request)


async def _store_piece(which: dict, n: int, request: Request) -> dict:
    m = await agents.db.ai_media.find_one({**which, "status": "uploading"})
    if not m or not 0 <= n * CHUNK < m["size"]:
        raise HTTPException(status_code=404, detail="Upload not found")
    data = bytearray()
    async for part in request.stream():
        data += part
        if len(data) > CHUNK:
            break
    if len(data) != min(CHUNK, m["size"] - n * CHUNK):
        raise HTTPException(status_code=400, detail="This part of the video is incomplete")
    if n == 0 and m.get("kind") == "kit" and data[:4] != b"PK\x03\x04":
        raise HTTPException(status_code=400, detail="The kit must be a zip file")
    if n == 0 and m.get("kind") == "thumbnail" and not image_type(bytes(data[:12])):
        raise HTTPException(status_code=400, detail="The thumbnail must be a JPG or PNG picture")
    if n == 0 and m.get("kind") not in ("kit", "thumbnail") and not _is_video(bytes(data[:12])):
        raise HTTPException(status_code=400, detail="Only MP4 and MOV videos work")
    await agents.db.ai_media_chunks.update_one({"media_id": m["media_id"], "n": n}, {"$set": {"data": Binary(bytes(data))}}, upsert=True)
    return {"ok": True}


async def _finish(media_id: str) -> dict:
    m = await agents.db.ai_media.find_one({"media_id": media_id})
    if not m or await agents.db.ai_media_chunks.count_documents({"media_id": media_id}) != -(-m["size"] // CHUNK):
        raise HTTPException(status_code=400, detail="The upload is not complete")
    await agents.db.ai_media.update_one({"media_id": media_id}, {"$set": {"status": "ready"}})
    return {"status": "ready", "media_id": media_id, "name": m["name"], "size": m["size"]}


@ai_instagram_router.post("/ai-agents/media/{media_id}/finish")
async def finish_upload(media_id: str, request: Request):
    await agents._member(request)
    return await _finish(media_id)


# ---- a reel Claude made on its own computer. No login: the random token is the key.
# It belongs to one approved reel and stops working when the reel is done, taken by
# another chat, changed or no longer approved.

UPLOAD_CODE = """import sys, os, json, time, urllib.request as r
B, f = "%s", sys.argv[1]
def call(method, path, data=b""):
    for again in (1, 1, 0):
        try:
            q = r.Request(B + path, data=data, method=method, headers={"Content-Type": "application/octet-stream", "User-Agent": "drawlead-reel"})
            return json.load(r.urlopen(q, timeout=120))
        except r.HTTPError as e:
            if e.code < 500 or not again: sys.exit("Refused: " + e.read().decode()[:300])
        except OSError as e:
            if not again: sys.exit("Not reached: %%s" %% e)
        time.sleep(3)
s = call("POST", "/start?size=%%d" %% os.path.getsize(f))
with open(f, "rb") as h:
    for n, part in enumerate(iter(lambda: h.read(s["chunk"]), b"")): call("PUT", "/%%s/%%d" %% (s["media_id"], n), part)
print(call("POST", "/%%s/finish" %% s["media_id"])["message"])
"""


def upload_code(token: str) -> str:
    return UPLOAD_CODE % f"{SITE}/api/ai-agents/reel-upload/{token}"


async def _reel_for(token: str) -> dict:
    post = await agents.db.ai_posts.find_one({"upload_token": token, "status": "making"}) if len(token) > 30 else None
    if not post:
        raise HTTPException(status_code=404, detail="This upload address no longer works. Call ai_agents_next_reel again.")
    return post


@ai_instagram_router.post("/ai-agents/reel-upload/{token}/start")
async def reel_start(token: str, size: int):
    post = await _reel_for(token)
    if not 1 <= size <= VIDEO_MAX:
        raise HTTPException(status_code=400, detail="The video can have at most 300 MB")
    return {"media_id": await _new_media(f"reel-{post.get('reel_no') or 0}.mp4", size, "Claude", token=token), "chunk": CHUNK}


@ai_instagram_router.put("/ai-agents/reel-upload/{token}/{media_id}/{n}")
async def reel_piece(token: str, media_id: str, n: int, request: Request):
    await _reel_for(token)
    return await _store_piece({"media_id": media_id, "token": token}, n, request)


@ai_instagram_router.post("/ai-agents/reel-upload/{token}/{media_id}/finish")
async def reel_finish(token: str, media_id: str):
    post = await _reel_for(token)
    if not await agents.db.ai_media.find_one({"media_id": media_id, "token": token}):
        raise HTTPException(status_code=404, detail="Upload not found")
    video, fields = await _finish(media_id), agents.reel_ready(post)
    done = await agents.db.ai_posts.update_one({"post_id": post["post_id"], "upload_token": token, "status": "making"},
                                               {"$set": {"video": video, **fields, "updated_at": agents._now()}})
    if not done.modified_count:
        raise HTTPException(status_code=409, detail="The reel changed meanwhile. Call ai_agents_next_reel again.")
    if fields["status"] == "draft":
        await _late(post)
        return {"message": agents.LATE}
    return {"message": f"Reel {post.get('reel_no')} is saved and on the schedule."}


async def _late(post: dict):
    await agents._alert(post.get("owner_id"), "A reel was not ready in time", f"Reel {post.get('reel_no')}, {post.get('topic')}: {agents.LATE}")


async def kit_link(media_id: str) -> str:
    if not media_id or not await agents.db.ai_media.find_one({"media_id": media_id, "status": "ready"}):
        return ""
    token = secrets.token_urlsafe(32)
    await agents.db.ai_public_links.insert_one({"token": token, "post_id": "", "kind": "kit", "index": 0, "media_id": media_id, "expires_at": agents._now() + LINK_TTL})
    return f"{SITE}/api/ai-agents/public/{token}"


@ai_instagram_router.post("/ai-agents/posts/{post_id}/video-link")
async def video_link(post_id: str, request: Request):
    """A short-lived address for the player: a <video> can't send our login."""
    await agents._member(request)
    post = await agents._post(post_id)
    if (post.get("video") or {}).get("status") != "ready":
        raise HTTPException(status_code=404, detail="This post has no video")
    return {"path": urlparse(await _public_link(post, "video")).path}


@ai_instagram_router.api_route("/ai-agents/public/{token}", methods=["GET", "HEAD"])
async def public_file(token: str, request: Request):
    """No login: the random token is the key. Instagram fetches from here."""
    link = await agents.db.ai_public_links.find_one({"token": token})
    if not link or agents._aware(link["expires_at"]) < agents._now():
        raise HTTPException(status_code=404, detail="Not found")
    if link["kind"] == "slide":
        post = await agents._post(link["post_id"])
        if not 0 <= link["index"] < len(post.get("slides") or []):
            raise HTTPException(status_code=404, detail="Not found")
        jpeg = await asyncio.to_thread(post_cards.slide_jpeg, post["slides"], link["index"], post.get("theme"), await agents.picture_handle(post, None))
        return Response(jpeg, media_type="image/jpeg")
    m = await agents.db.ai_media.find_one({"media_id": link["media_id"], "status": "ready"})
    if not m:
        raise HTTPException(status_code=404, detail="Not found")
    size, first, last, code = m["size"], 0, m["size"] - 1, 200
    asked = re.fullmatch(r"bytes=(\d*)-(\d*)", request.headers.get("range") or "")
    if asked and any(asked.groups()):
        a, b = asked.groups()
        first = int(a) if a else max(0, size - int(b))
        last = min(int(b), size - 1) if a and b else size - 1
        if first > last:
            return Response(status_code=416, headers={"Content-Range": f"bytes */{size}"})
        code = 206
    headers = {"Accept-Ranges": "bytes", "Content-Length": str(last - first + 1), "X-Content-Type-Options": "nosniff"}
    if code == 206:
        headers["Content-Range"] = f"bytes {first}-{last}/{size}"
    kind = "application/zip" if m.get("kind") == "kit" else "video/quicktime" if m["name"].lower().endswith(".mov") else "video/mp4"
    if request.method == "HEAD":
        return Response(status_code=code, headers=headers, media_type=kind)

    async def pieces():
        for n in range(first // CHUNK, last // CHUNK + 1):
            piece = await agents.db.ai_media_chunks.find_one({"media_id": m["media_id"], "n": n})
            if not piece:
                return
            yield bytes(piece["data"])[max(0, first - n * CHUNK):last - n * CHUNK + 1]
    return StreamingResponse(pieces(), status_code=code, headers=headers, media_type=kind)


# ---- fetching a video from a link

def _addresses(host: str) -> List[str]:
    """Where the host is, only if every address is on the open internet."""
    try:
        found = list(dict.fromkeys(i[4][0] for i in socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)))
    except OSError:
        found = []
    if not found or not all(ipaddress.ip_address(a).is_global for a in found):
        raise HTTPException(status_code=400, detail="The video link does not lead to a public website")
    return found


def _download(url: str, out) -> int:
    """The link came through Claude, so it is not trusted: https only, public
    addresses only, and the checked address is the one we connect to."""
    import certifi
    import urllib3

    stop = time.monotonic() + 600
    for _ in range(5):
        u = urlparse(url)
        if u.scheme != "https" or not u.hostname or u.port not in (None, 443):
            raise HTTPException(status_code=400, detail="The video link must be a normal https:// link")
        with urllib3.HTTPSConnectionPool(
                _addresses(u.hostname)[0], 443, server_hostname=u.hostname, assert_hostname=u.hostname, cert_reqs="CERT_REQUIRED",
                ca_certs=certifi.where(), timeout=urllib3.Timeout(connect=15, read=60), retries=False) as pool:
            r = pool.request("GET", (u.path or "/") + (f"?{u.query}" if u.query else ""), headers={"Host": u.hostname, "User-Agent": "video-fetch"},
                             preload_content=False, redirect=False)
            if r.status in (301, 302, 303, 307, 308) and r.headers.get("location"):
                url = urljoin(url, r.headers["location"])
                continue
            if r.status != 200:
                raise HTTPException(status_code=400, detail=f"The video link answered with an error ({r.status})")
            size = 0
            for part in r.stream(1024 * 1024):
                if size == 0 and not _is_video(part[:12]):
                    raise HTTPException(status_code=400, detail="The link is a page, not an MP4 or MOV file")
                size += len(part)
                if size > VIDEO_MAX or time.monotonic() > stop:
                    raise HTTPException(status_code=400, detail="The video is larger than 300 MB or too slow to fetch")
                out.write(part)
            if not size:
                raise HTTPException(status_code=400, detail="The video link is empty")
            return size
    raise HTTPException(status_code=400, detail="The video link redirects too often")


async def fetch_videos():
    db = agents.db
    while True:
        now = agents._now()
        post = await db.ai_posts.find_one_and_update(
            {"video.status": "fetching", "$or": [{"video.claimed_at": None}, {"video.claimed_at": {"$lt": now - timedelta(minutes=20)}}]},
            {"$set": {"video.claimed_at": now}}, return_document=ReturnDocument.AFTER)
        if not post:
            return
        url, media_id = post["video"]["source_url"], ""
        try:
            with tempfile.TemporaryFile() as f:
                size = await asyncio.to_thread(_download, url, f)
                f.seek(0)
                media_id = await _new_media(os.path.basename(urlparse(url).path), size, "Claude")
                for n in range(-(-size // CHUNK)):
                    data = await asyncio.to_thread(f.read, CHUNK)
                    await db.ai_media_chunks.insert_one({"media_id": media_id, "n": n, "data": Binary(data)})
            video = await _finish(media_id)
        except Exception as e:
            reason = e.detail if isinstance(e, HTTPException) else "The video could not be fetched from the link"
            logger.warning(f"Video for {post['post_id']} not fetched: {type(e).__name__}")
            video = {"status": "failed", "error": reason}
        await _video_arrived(post["post_id"], url, video)


async def _video_arrived(post_id: str, url: str, video: dict):
    """Only if the post still wants this link. An approved plan goes on the schedule."""
    db, wanted = agents.db, {"post_id": post_id, "video.source_url": url, "video.status": "fetching"}
    plan = await db.ai_posts.find_one({**wanted, "status": "making"})
    if plan:
        fields = agents.reel_ready(plan) if video["status"] == "ready" else {"making_at": None}  # failed: free to be made again
        done = await db.ai_posts.update_one({**wanted, "status": "making", "planned_at": plan["planned_at"]}, {"$set": {"video": video, **fields, "updated_at": agents._now()}})
        if done.modified_count:
            if fields.get("status") == "draft":
                await _late(plan)
            return
    await db.ai_posts.update_one({**wanted, "status": {"$ne": "making"}}, {"$set": {"video": video, "updated_at": agents._now()}})


# ============================ background work ============================

async def check_tokens():
    """The sign-in normally never ends, but it stops when the app is removed or the account moves."""
    db = agents.db
    while True:
        now = agents._now()
        a = await db.instagram_accounts.find_one_and_update(
            {"is_active": True, "token_expiry": {"$gt": now}, "tried_at": {"$not": {"$gt": now - timedelta(hours=12)}}},
            {"$set": {"tried_at": now}}, return_document=ReturnDocument.AFTER)
        if not a:
            return
        try:
            info = await asyncio.to_thread(_inspect, a["access_token"])
            ends = now if info.get("is_valid") is False else _expiry(info)
        except (InstagramUnclear, HTTPException, ValueError) as e:
            logger.warning(f"Instagram token not checked: {type(e).__name__}")
            continue
        soon = ends < now + agents.TOKEN_WARN
        scopes = [str(x) for x in info.get("scopes") or []] or a.get("permissions") or []
        await db.instagram_accounts.update_one({"user_id": a["user_id"], "ig_id": a["ig_id"], "access_token": a["access_token"]},
                                               {"$set": {"token_expiry": ends, "expiry_warned": soon, "permissions": scopes}})
        lost = [p for p in REPLY_SCOPES if p in (a.get("permissions") or []) and p not in scopes]
        if lost and not soon:
            await agents._alert(a["user_id"], "Reconnect Instagram", f"Instagram took back a permission of {a['username']}: {', '.join(lost)}. Automatic replies stop until you reconnect it in Instagram Agent, Account.")
        if soon and not a.get("expiry_warned"):
            await agents._alert(a["user_id"], "Reconnect Instagram", f"The Instagram sign-in of {a['username']} has ended or ends within 7 days. Reconnect it in My AI Agents, Instagram Agent, Account.")


def _same(text: Any) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip()


async def link_post(acct: dict, post: dict, url: str = "") -> str:
    """Find our post on the profile and remember its id, without which its comments are never read.
    By the address the owner gave, else by its caption, and then only if exactly one post fits:
    a wrong guess would send people the wrong link. Returns the problem, "" = linked."""
    code = re.search(r"/(?:p|reel|reels|tv)/([\w-]+)", url)
    taken = set(await agents.db.ai_posts.distinct("instagram_media_id", {"ig_id": acct["ig_id"], "post_id": {"$ne": post["post_id"]}}))
    problem = "Instagram did not answer. The app tries again."
    try:
        found = await _call("GET", f"{acct['ig_id']}/media", acct["access_token"], raw=True, params={"fields": "id,caption,permalink", "limit": 50})
        rows = [r for r in found.get("data") or [] if r.get("id") and str(r["id"]) not in taken]
        rows = [r for r in rows if (f"/{code.group(1)}/" in f"{r.get('permalink') or ''}/" if code else _same(r.get("caption")) == _same(post["body"]))]
        if len(rows) == 1:
            live = await _live_post(acct, str(rows[0]["id"]), post["body"])
            await agents.db.ai_posts.update_one({"post_id": post["post_id"]}, {"$set": {**live, "link_error": ""}, "$unset": {"comments_count": "", "comments_checked_at": ""}})
            return ""
        problem = "Several posts on Instagram have this caption." if rows else "It was not found on the Instagram profile."
    except HTTPException as e:
        problem = str(e.detail)
    except InstagramUnclear:
        pass
    await agents.db.ai_posts.update_one({"post_id": post["post_id"]}, {"$set": {"link_error": problem}})
    return problem


async def fill_links():
    """After every publish: the id and address of the live post must be known."""
    db, now = agents.db, agents._now()
    live = {"channel": "instagram", "status": "published", "gone_at": None}
    async for p in db.ai_posts.find({**live, **NO_ID, "published_at": {"$gt": now - WATCH}}).sort("published_at", -1).limit(10):
        acct = await account(p.get("owner_id"), p.get("ig_id"))
        problem = await link_post(acct, p) if acct else "Instagram is not connected."
        if problem and not p.get("link_warned"):
            await db.ai_posts.update_one({"post_id": p["post_id"]}, {"$set": {"link_warned": True}})
            await agents._alert(p.get("owner_id"), "Comments on a post are not read", f"{p.get('topic') or 'A post'}: {problem} Open it in Instagram Agent, Auto Reply, and paste its address.")
    async for p in db.ai_posts.find({**live, "instagram_media_id": {"$nin": [None, ""]}, "permalink": {"$in": [None, ""]}, "published_at": {"$gt": now - timedelta(days=2)}}).limit(10):
        acct = await account(p.get("owner_id"), p.get("ig_id"))
        found = await _live_post(acct, p["instagram_media_id"], p["body"]) if acct else {}
        if found.get("permalink"):
            await db.ai_posts.update_one({"post_id": p["post_id"]}, {"$set": found})


async def problems(a: dict) -> List[dict]:
    """Everything that stops automatic replies of this account, for the red warning."""
    db, now, out = agents.db, agents._now(), []
    lost = [p for p in REPLY_SCOPES if a.get("permissions") and p not in a["permissions"]]
    read_at = agents._aware(a.get("comments_read_at"))
    if agents._aware(a["token_expiry"]) <= now:
        out.append({"text": "The Instagram sign-in has ended. Press Reconnect in Account."})
    elif read_at and read_at < now - timedelta(minutes=15):
        out.append({"text": "Comments have not been checked for more than 15 minutes."})
    if lost:
        out.append({"text": f"Instagram does not allow the app: {', '.join(lost)}. Press Reconnect in Account and allow everything."})
    if a.get("comments_error"):
        out.append({"text": f"Comments could not be read: {a['comments_error']}"})
    if a.get("inbox_error"):
        out.append({"text": f"Messages could not be read, so an answer such as DONE gets no link: {a['inbox_error']}"})
    async for p in db.ai_posts.find({"channel": "instagram", "status": "published", "ig_id": a["ig_id"], "owner_id": a["user_id"], "gone_at": None, "published_at": {"$gt": now - WATCH},
                                     "$or": [NO_ID, {"comments_error": {"$nin": [None, ""]}}]}).limit(20):
        why = p.get("comments_error") if p.get("instagram_media_id") else f"The app does not know this post on Instagram, so nobody gets a reply. {p.get('link_error') or 'It is being looked for.'}"
        out.append({"text": f"{p.get('topic') or 'Post'}: {why}", "post_id": p["post_id"]})
    mine = {"ig_id": a["ig_id"], "status": "waiting", "at": {"$gt": now - timedelta(days=7)}}
    for states, text in ((["missed"], "found late, waiting for your OK"), (["failed", "unclear"], "with a failed automatic reply")):
        n = await db.ai_instagram_comments.count_documents({**mine, "auto": {"$in": states}})
        if n:
            out.append({"text": f"{n} comment{'' if n == 1 else 's'} {text}. See Comments.", "view": "comments"})
    return out


async def clean_up():
    db, now = agents.db, agents._now()
    await db.ai_public_links.delete_many({"expires_at": {"$lt": now}})
    await db.instagram_oauth_states.delete_many({"created_at": {"$lt": now - STATE_TTL}})
    async for p in db.ai_posts.find({"video.status": "ready", "status": "published", "published_at": {"$lt": now - KEEP_AFTER_POST}}).limit(50):
        await db.ai_posts.update_one({"post_id": p["post_id"]}, {"$set": {"video": {"status": "removed", "name": p["video"]["name"]}}})
    async for m in db.ai_media.find({"created_at": {"$lt": now - KEEP_UNUSED}}):
        if not await db.ai_posts.find_one({"video.media_id": m["media_id"]}) and not await db.ai_series.find_one({"reel_kit": m["media_id"]}) \
                and not await db.youtube_posts.find_one({"$or": [{"video.media_id": m["media_id"]}, {"thumb.media_id": m["media_id"]}]}):
            await db.ai_media_chunks.delete_many({"media_id": m["media_id"]})
            await db.ai_media.delete_one({"media_id": m["media_id"]})


async def _every(seconds: int, *jobs):
    while True:
        for job in jobs:
            try:
                await job()
            except Exception as e:
                logger.warning(f"Instagram {job.__name__} failed: {type(e).__name__}")
        await asyncio.sleep(seconds)


async def publish_instagram_due():
    await agents.publish_due_posts("instagram")


async def instagram_loop():
    """Apart from the LinkedIn loop: preparing a Reel can take minutes."""
    try:
        await ensure_indexes()
    except Exception as e:
        logger.error(f"Instagram indexes not created: {e}")
    try:
        await migrate()
    except Exception as e:  # accounts without settings of their own stay in test mode
        logger.error(f"Instagram accounts not migrated: {type(e).__name__}")
    await asyncio.gather(_every(TICK_SECONDS, publish_instagram_due), _every(TICK_SECONDS, fetch_videos), _every(300, check_tokens, fill_links, clean_up, agents.drop_late_reels))

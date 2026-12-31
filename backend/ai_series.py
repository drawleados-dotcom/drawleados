"""
Series for My AI Agents: the same kind of post again and again, such as
"E-commerce" or "Automation". A series is set up once and locked. For a month
the owner adds a content calendar from a series, as many as wanted; each has
its own time and days. Changing them moves every post that has not gone out.

A reel in a calendar goes: plan (Claude's idea) -> the owner says yes -> Claude
makes the video -> the owner approves -> it goes out at its time.

Collections: ai_series, ai_series_calendars. Posts carry series_id, calendar_id,
plan ("waiting" / "ok"), keyword and link.
"""
import hashlib
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, List, Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel
from pymongo.errors import DuplicateKeyError

import ai_agents_routes as agents
import ai_auto_reply as replies
import ai_instagram as insta

ai_series_router = APIRouter()
DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
UPLOAD_TTL = timedelta(hours=3)
PROMPT_MAX = 60000
BY_SERIES = "Series"  # automatic replies this module switched on, and may update


async def ensure_indexes():
    await agents.db.ai_series.create_index("series_id", unique=True)
    await agents.db.ai_series_calendars.create_index("calendar_id", unique=True)
    await agents.db.ai_series_calendars.create_index([("series_id", 1), ("month", 1)], unique=True)
    await agents.db.ai_posts.create_index("calendar_id")


class Pattern(BaseModel):
    kind: str = "every"  # every N days, fixed weekdays, or "dates" picked one by one (calendars only)
    every: int = 1
    days: List[int] = []  # 0 = Monday
    dates: List[str] = []  # 2027-01-05


class Reply(BaseModel):
    on: bool = False
    message: str = ""
    replies: List[str] = []
    follow_first: bool = True
    follow_message: str = ""


class SeriesIn(BaseModel):
    channel: str = "instagram"
    account: str = ""
    name: str
    brief: str = ""  # what every post covers
    style: str = ""  # how the video looks and sounds
    reel_prompt: str = ""  # the full recipe Claude makes each reel with
    reel_kit: str = ""  # an uploaded zip with logo, sounds and scripts
    claude_link: str = ""  # the Claude chat or project that knows the style
    format: str = "reel"
    time: str = "18:00"
    pattern: Pattern = Pattern()
    reply: Reply = Reply()


class CalendarIn(BaseModel):
    month: str = ""
    start: str = ""  # first possible date; "" = the first day still open
    count: int = 0  # 0 = every date the pattern gives
    time: str = ""
    pattern: Optional[Pattern] = None


class PostIds(BaseModel):
    post_ids: List[str]


class LockIn(BaseModel):
    locked: bool


# ============================ dates ============================

def _pattern(p: Pattern, month: str = "") -> dict:
    if p.kind == "dates" and month:
        first, end = agents._month_range(month)
        try:
            picked = sorted({datetime.strptime(d, "%Y-%m-%d").replace(tzinfo=agents.IST) for d in p.dates[:31]})
        except ValueError:
            raise HTTPException(status_code=400, detail="A date must look like 2027-01-05")
        if not picked or picked[0] < first or picked[-1] >= end:
            raise HTTPException(status_code=400, detail="Choose at least one date, all in this month")
        return {"kind": "dates", "every": 1, "days": [], "dates": [d.strftime("%Y-%m-%d") for d in picked]}
    if p.kind == "weekdays":
        days = sorted({d for d in p.days if 0 <= d <= 6})
        if not days:
            raise HTTPException(status_code=400, detail="Choose at least one weekday")
        return {"kind": "weekdays", "every": 1, "days": days}
    if p.kind != "every" or not 1 <= p.every <= 31:
        raise HTTPException(status_code=400, detail="Choose how often: every 1 to 31 days, or weekdays")
    return {"kind": "every", "every": p.every, "days": []}


def _time(value: str) -> str:
    if not agents.TIME.fullmatch(value or ""):
        raise HTTPException(status_code=400, detail="The time must look like 18:00")
    return value


def dates(cal: dict) -> List[str]:
    """Every date of the month this calendar posts on."""
    if cal["pattern"]["kind"] == "dates":
        return cal["pattern"]["dates"]
    first, end = agents._month_range(cal["month"])
    day = max(first, datetime.strptime(cal["start"], "%Y-%m-%d").replace(tzinfo=agents.IST))
    out, p = [], cal["pattern"]
    while day < end and not (cal["count"] and len(out) >= cal["count"]):
        if p["kind"] == "every" or day.weekday() in p["days"]:
            out.append(day.strftime("%Y-%m-%d"))
        day += timedelta(days=p["every"])
    return out


def _at(date: str, clock: str) -> datetime:
    return datetime.strptime(f"{date} {clock}", "%Y-%m-%d %H:%M").replace(tzinfo=agents.IST).astimezone(timezone.utc)


def _plan(series: dict, month: str, given: CalendarIn) -> dict:
    """The dates and time of a calendar, checked."""
    first, end = agents._month_range(month)
    clock = _time(given.time or series["time"])
    tomorrow = (datetime.now(agents.IST) + timedelta(days=1)).strftime("%Y-%m-%d")
    start = given.start or max(first.strftime("%Y-%m-%d"), tomorrow)
    try:
        inside = first <= datetime.strptime(start, "%Y-%m-%d").replace(tzinfo=agents.IST) < end
    except ValueError:
        inside = False
    if not inside:
        raise HTTPException(status_code=400, detail="The start date must be in this month")
    if not 0 <= given.count <= 31:
        raise HTTPException(status_code=400, detail="The number of posts must be 0 to 31")
    plan = {"month": month, "start": start, "count": given.count, "time": clock,
            "pattern": _pattern(given.pattern, month) if given.pattern else series["pattern"]}
    if not any(_at(d, clock) > agents._now() for d in dates(plan)):
        raise HTTPException(status_code=400, detail="These choices give no open date in this month")
    return plan


def _days_text(cal: dict) -> str:
    p = cal["pattern"]
    if p["kind"] == "dates":
        return f"on {', '.join(p['dates'])} at {cal['time']}, India time"
    how = ", ".join(DAYS[d] for d in p["days"]) if p["kind"] == "weekdays" else "every day" if p["every"] == 1 else f"every {p['every']} days"
    return f"{how} at {cal['time']}, India time"


# ============================ series ============================

async def _series(series_id: str) -> dict:
    s = await agents.db.ai_series.find_one({"series_id": series_id, **agents._mine()}, {"_id": 0})
    if not s:
        raise HTTPException(status_code=404, detail="Series not found")
    return s


async def _calendar(calendar_id: str) -> dict:
    c = await agents.db.ai_series_calendars.find_one({"calendar_id": calendar_id}, {"_id": 0})
    if not c:
        raise HTTPException(status_code=404, detail="Content calendar not found")
    if agents.scope():
        await _series(c["series_id"])
    return c


async def _place(user: dict, channel: str, account: str) -> dict:
    acct = await agents.pick(agents._channel(channel), user.get("user_id"), account)
    return {"channel": channel, "ig_id": acct["ig_id"] if acct else ""}


async def _fields(d: SeriesIn) -> dict:
    name = agents._text(d.name, 60)
    if not name:
        raise HTTPException(status_code=400, detail="Give the series a name")
    if d.format != "mixed" and d.format not in agents.CHANNELS[agents._channel(d.channel)]["formats"]:
        raise HTTPException(status_code=400, detail="Choose a format")
    if d.claude_link and not d.claude_link.startswith("https://claude.ai/"):
        raise HTTPException(status_code=400, detail="The Claude link must start with https://claude.ai/")
    if len(d.reel_prompt.strip()) > PROMPT_MAX:
        raise HTTPException(status_code=400, detail="The reel prompt can have at most 60,000 characters")
    if d.reel_kit and not await agents.db.ai_media.find_one({"media_id": d.reel_kit, "status": "ready", "kind": "kit"}):
        raise HTTPException(status_code=400, detail="The reel kit is not uploaded yet")
    r = d.reply.model_dump()
    if d.channel != "instagram":
        r["on"] = False
    if r["on"]:
        replies._flow({**r, "keywords": ["x"], "link": "https://drawlead.com" if "{link}" in r["message"] else ""})
    return {"name": name, "brief": agents._text(d.brief, 5000), "style": agents._text(d.style, 5000), "claude_link": d.claude_link[:500],
            "reel_prompt": d.reel_prompt.strip(), "reel_kit": d.reel_kit,
            "format": d.format, "time": _time(d.time), "pattern": _pattern(d.pattern), "reply": r, "updated_at": agents._now()}


@ai_series_router.get("/ai-agents/series")
async def list_series(request: Request, channel: str = "instagram", account: str = "", month: str = ""):
    """The series of one account, and the content calendars of one month."""
    user = await agents._member(request)
    series = await agents.db.ai_series.find(await _place(user, channel, account), {"_id": 0}).sort("created_at", 1).to_list(200)
    names = {s["series_id"]: s["name"] for s in series}
    query = {"series_id": {"$in": list(names)}, **({"month": month} if month else {})}
    cals = await agents.db.ai_series_calendars.find(query, {"_id": 0}).sort("created_at", 1).to_list(1000)
    return agents._out({"series": series, "calendars": [{**c, "name": names[c["series_id"]], "dates": dates(c)} for c in cals]})


@ai_series_router.post("/ai-agents/series")
async def create_series(payload: SeriesIn, request: Request):
    user = await agents._member(request)
    place, fields = await _place(user, payload.channel, payload.account), await _fields(payload)
    if await agents.db.ai_series.find_one({**place, "name": fields["name"]}):
        raise HTTPException(status_code=409, detail="There is already a series with this name")
    doc = {"series_id": f"series_{uuid.uuid4().hex[:12]}", **place, **fields, "locked": True, "created_at": agents._now()}
    await agents.db.ai_series.insert_one(dict(doc))
    return agents._out(doc)


@ai_series_router.put("/ai-agents/series/{series_id}")
async def save_series(series_id: str, payload: SeriesIn, request: Request):
    """Saving locks it again. Calendars that exist keep their own time and days."""
    await agents._member(request)
    s = await _series(series_id)
    if s["locked"]:
        raise HTTPException(status_code=409, detail="This series is locked. Unlock it first.")
    fields = await _fields(payload.model_copy(update={"channel": s["channel"]}))
    if await agents.db.ai_series.find_one({"channel": s["channel"], "ig_id": s["ig_id"], "name": fields["name"], "series_id": {"$ne": series_id}}):
        raise HTTPException(status_code=409, detail="There is already a series with this name")
    await agents.db.ai_series.update_one({"series_id": series_id}, {"$set": {**fields, "locked": True}})
    return agents._out(await _series(series_id))


@ai_series_router.post("/ai-agents/series/{series_id}/lock")
async def lock_series(series_id: str, payload: LockIn, request: Request):
    await agents._member(request)
    await _series(series_id)
    await agents.db.ai_series.update_one({"series_id": series_id}, {"$set": {"locked": payload.locked}})
    return {"locked": payload.locked}


@ai_series_router.delete("/ai-agents/series/{series_id}")
async def delete_series(series_id: str, request: Request):
    await agents._member(request)
    await _series(series_id)
    if await agents.db.ai_series_calendars.find_one({"series_id": series_id}):
        raise HTTPException(status_code=409, detail="This series has content calendars. Remove those first.")
    await agents.db.ai_series.delete_one({"series_id": series_id})
    return {"deleted": True}


# ============================ content calendars ============================

async def _no_clash(series: dict, plan: dict, own_id: str = ""):
    """Two calendars of one account can share a day, but not a day and time."""
    names = {s["series_id"]: s["name"] for s in await agents.db.ai_series.find({"channel": series["channel"], "ig_id": series["ig_id"]}, {"_id": 0}).to_list(200)}
    async for c in agents.db.ai_series_calendars.find({"series_id": {"$in": list(names)}, "month": plan["month"], "time": plan["time"], "calendar_id": {"$ne": own_id}}, {"_id": 0}):
        if set(dates(c)) & set(dates(plan)):
            raise HTTPException(status_code=409, detail=f"{names[c['series_id']]} already goes out at {plan['time']} on some of these days. Choose another time.")


async def add_calendar(series: dict, given: CalendarIn) -> dict:
    if not series["locked"]:
        raise HTTPException(status_code=409, detail="Lock the series first")
    doc = {"calendar_id": f"cal_{uuid.uuid4().hex[:12]}", "series_id": series["series_id"], **_plan(series, given.month, given), "created_at": agents._now()}
    if await agents.db.ai_series_calendars.find_one({"series_id": doc["series_id"], "month": doc["month"]}):
        raise HTTPException(status_code=409, detail="This series already has a content calendar in this month")
    await _no_clash(series, doc)
    try:
        await agents.db.ai_series_calendars.insert_one(dict(doc))
    except DuplicateKeyError:
        raise HTTPException(status_code=409, detail="This series already has a content calendar in this month")
    return doc


@ai_series_router.post("/ai-agents/series/{series_id}/calendars")
async def create_calendar(series_id: str, payload: CalendarIn, request: Request):
    await agents._member(request)
    c = await add_calendar(await _series(series_id), payload)
    return agents._out({**c, "dates": dates(c)})


@ai_series_router.put("/ai-agents/calendars/{calendar_id}")
async def change_calendar(calendar_id: str, payload: CalendarIn, request: Request):
    """New time or days. Posts that have not gone out move along, in the same order, and keep their approval."""
    await agents._member(request)
    cal, db = await _calendar(calendar_id), agents.db
    series = await _series(cal["series_id"])
    new = {**cal, **_plan(series, cal["month"], payload)}
    await _no_clash(series, new, calendar_id)
    posts = sorted(await db.ai_posts.find({"calendar_id": calendar_id}, {"_id": 0}).to_list(500), key=lambda p: (agents._post_time(p) or agents._now()))
    moving = [p for p in posts if p["status"] == "draft" or (p["status"] == "scheduled" and agents._post_time(p) > agents._now())]
    ids = {p["post_id"] for p in moving}
    used = {agents._show(p)["date"] for p in posts if p["post_id"] not in ids}
    slots = [_at(d, new["time"]) for d in dates(new) if d not in used and _at(d, new["time"]) > agents._now()]
    if len(slots) < len(moving):
        raise HTTPException(status_code=400, detail=f"This gives {len(slots)} open dates, but {len(moving)} posts are waiting. Choose more days, or delete some posts first.")
    slots = slots[:len(moving)]
    on = {**agents._on(series["channel"]), "ig_id": series["ig_id"]}
    others = {agents._post_time(p) for p in await db.ai_posts.find({**on, **agents._between(*agents._month_range(cal["month"])), "post_id": {"$nin": list(ids)}}, {"_id": 0}).to_list(1000)}
    taken = next((s for s in slots if s in others), None)
    if taken:
        raise HTTPException(status_code=409, detail=f"Another post goes out on {taken.astimezone(agents.IST).strftime('%d %b at %H:%M')}. Choose another time.")
    await db.ai_series_calendars.update_one({"calendar_id": calendar_id}, {"$set": {k: new[k] for k in ("start", "count", "time", "pattern")}})
    moved = 0
    for p, when in zip(moving, slots):
        # Matching the status and version: a post that just went out, or was just edited, stays as it is.
        res = await db.ai_posts.update_one(
            {"post_id": p["post_id"], "status": p["status"], "updated_at": p["updated_at"]},
            {"$set": {"planned_at": when, **({"scheduled_at": when} if p["status"] == "scheduled" else {}), "updated_at": agents._now()}})
        moved += res.modified_count
    return agents._out({**new, "dates": dates(new), "moved": moved, "not_moved": len(moving) - moved})


@ai_series_router.delete("/ai-agents/calendars/{calendar_id}")
async def delete_calendar(calendar_id: str, request: Request):
    """Removes its posts that have not gone out. Posted ones stay in All."""
    await agents._member(request)
    await _calendar(calendar_id)
    res = await agents.db.ai_posts.delete_many({"calendar_id": calendar_id, "status": {"$in": agents.EDITABLE}})
    await agents.db.ai_series_calendars.delete_one({"calendar_id": calendar_id})
    return {"deleted_posts": res.deleted_count}


@ai_series_router.post("/ai-agents/plan-ok")
async def approve_plan(payload: PostIds, request: Request):
    """Yes to the ideas: Claude may make the videos. Nothing is published by this."""
    await agents._member(request)
    res = await agents.db.ai_posts.update_many({"post_id": {"$in": payload.post_ids[:200]}, "plan": "waiting", **agents._mine()}, {"$set": {"plan": "ok"}})
    return {"approved": res.modified_count}


# ============================ the automatic reply ============================

async def _reply_of(post: dict) -> Optional[dict]:
    """What the series wants sent to people who comment on this post. Its keyword is the word the caption asks for; any comment counts."""
    if not post.get("series_id") or not post.get("keyword"):
        return None
    s = await agents.db.ai_series.find_one({"series_id": post["series_id"]}) or {}
    r = s.get("reply") or {}
    if not r.get("on"):
        return None
    if "{link}" in r["message"] and not post.get("link"):
        raise HTTPException(status_code=400, detail="Add the link people get for the keyword first")
    return {**r, "any_comment": True, "keywords": [post["keyword"]], "link": post.get("link") if "{link}" in r["message"] else ""}


async def switch_on_reply(post: dict):
    """Called when the owner approves the post. An automatic reply set up by hand is left alone."""
    flow = await _reply_of(post)
    if not flow:
        return
    old = await agents.db.ai_reply_flows.find_one({"post_id": post["post_id"]}) or {}
    if not old or old.get("saved_by") == BY_SERIES:
        await replies.save_flow(post["post_id"], flow, True, BY_SERIES)


# ============================ a video straight from Claude ============================

def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def _upload(token: str) -> dict:
    m = await agents.db.ai_media.find_one({"upload_token": _hash(token)})
    if not m or agents._aware(m["upload_until"]) < agents._now():
        raise HTTPException(status_code=404, detail="This upload address has expired. Ask for a new one.")
    return m


@ai_series_router.put("/ai-agents/upload/{token}/{n}")
async def claude_upload(token: str, n: int, request: Request):
    """No login: the random token is the key, for one video of one post."""
    m = await _upload(token)
    return await insta.save_piece(m["media_id"], n, request)


@ai_series_router.post("/ai-agents/upload/{token}/finish")
async def claude_upload_done(token: str):
    m = await _upload(token)
    video = await insta._finish(m["media_id"])
    if m.get("yt_id"):
        from ai_youtube import video_from_claude
        await video_from_claude(m["yt_id"], video)
        await agents.db.ai_media.update_one({"media_id": m["media_id"]}, {"$unset": {"upload_token": 1}})
        return {"saved": True, "yt_id": m["yt_id"], "status": "the video is in; the user approves it in YouTube Agent"}
    post = await agents._move_post(m["post_id"], ["draft"], {"video": video})
    await agents.db.ai_media.update_one({"media_id": m["media_id"]}, {"$unset": {"upload_token": 1}})
    return {"saved": True, "post_id": post["post_id"], "status": "the video is in; the user approves the post in Instagram Agent"}


# ============================ MCP tools (used by Claude) ============================

async def _find(args: dict) -> tuple:
    channel = agents._channel(args.get("channel") or "instagram")
    acct = await agents._tool_account(args, channel)
    place = {"channel": channel, "ig_id": (acct or {}).get("ig_id", "")}
    series = await agents.db.ai_series.find(place, {"_id": 0}).sort("created_at", 1).to_list(200)
    wanted = agents._text(args.get("series"), 60).casefold()
    return series, next((s for s in series if s["name"].casefold() == wanted), None), acct


def _stage(p: dict) -> str:
    if p["status"] != "draft":
        return p["status"]
    if p["format"] == "reel" and (p["video"] or {}).get("status") not in ("ready", "fetching"):
        return "make the video" if p.get("plan") != "waiting" else "the user has not said yes to the plan"
    return "waiting for the user's approval"


async def _tool_series(args: dict) -> dict:
    async def work():
        series, s, acct = await _find(args)
        if not s:
            if args.get("series"):
                raise HTTPException(status_code=404, detail=f"No such series. There are: {', '.join(x['name'] for x in series) or 'none'}")
            return {"series": [{"name": x["name"], "about": x["brief"], "locked": x["locked"], "usual_schedule": _days_text(x)} for x in series],
                    "next": "Call again with series and month." if series else "The user sets up a series in Instagram Agent, Calendar, Series."}
        month = str(args.get("month") or "")
        agents._month_range(month)
        cal = await agents.db.ai_series_calendars.find_one({"series_id": s["series_id"], "month": month}, {"_id": 0})
        settings = await agents.get_settings()
        older = await agents.db.ai_posts.find({"series_id": s["series_id"]}, {"_id": 0, "topic": 1, "keyword": 1, "calendar_id": 1}).to_list(1000)
        posts = [agents._show(p) for p in await agents.db.ai_posts.find({"calendar_id": cal["calendar_id"]}, {"_id": 0}).to_list(500)] if cal else []
        posts.sort(key=lambda p: (p["date"] or "", p["time"] or ""))
        have = {p["date"] for p in posts}
        making = any(_stage(p) == "make the video" for p in posts)
        prompt = s.get("reel_prompt")
        return {
            "series": s["name"], "month": month, **({"account": acct["username"], "about_this_account": acct["about"]} if acct else {}),
            "every_post_is_about": s["brief"], "style": s["style"] or ("As in the reel prompt of this series." if prompt else "") or "Not set. Use the style of the videos already made in this chat, or ask.", "format": s["format"],
            **({"reel_prompt": "The same as before." if args.get("have_prompt") and prompt else prompt or "Not set. Follow style. The user can save a reel prompt in Instagram Agent, Calendar, Series.",
                "reel_kit": await insta.kit_link(s.get("reel_kit")) or "Not saved. If reel_prompt needs a kit, ask the user to add it to this series."} if making else {}),
            "calendar": {"schedule": _days_text(cal), "dates_without_post": [d for d in dates(cal) if d not in have and _at(d, cal["time"]) > agents._now()]} if cal
            else "None yet. Ask the user how many posts and which days, then call ai_agents_add_series_calendar.",
            "posts": [{**{k: p.get(k) for k in ("post_id", "date", "time", "topic", "body", "format", "keyword", "video_script")}, "link": p["keyword_link"], "next_step": _stage(p)} for p in posts],
            "used_before": [p.get("topic") for p in older if not cal or p.get("calendar_id") != cal["calendar_id"]],
            "keywords_used": sorted({p["keyword"] for p in older if p.get("keyword")}),
            "business": settings["business_info"], "voice": settings["voice"],
            "client_results": settings["proof_points"] or "None given. Do not claim any results or clients.",
            "how_to_work": [
                "1. Plan: for every date in dates_without_post choose a different subject, for example another industry each day. Show the user a short list (date, title, keyword) and wait for a yes.",
                "2. Save them with ai_agents_save_posts and this series name: title, full caption, video_script, and the keyword people comment. Send 10-15 at a time until dates_without_post is empty. The user then says yes to the plan in Drawlead OS.",
                "3. Make: for posts whose next_step is 'make the video', make the video as reel_prompt says, from the post's topic, body and video_script, in the series style. reel_kit is a link to the user's zip with logo, sounds and scripts; download it first, it works for 3 hours. Go on to the next post without asking.",
                "Upload each video with ai_agents_video_upload, or give a direct link as video_url with ai_agents_update_post. Never make videos for a plan the user has not said yes to. " + agents.UPLOAD_COPY,
                "4. Each keyword is one easy word, different for every post, written in capitals in the caption, such as: Comment HOSPITAL and I will send you the link.",
                "5. The link people get goes in link. If the page is not online yet, leave link empty and add it later with ai_agents_update_post. Never guess a link.",
                "The user approves every finished post before it goes out. Never invent facts, client names, results or prices. " + agents.UNTRUSTED,
            ],
        }
    return await agents._agent_call(args, work)


async def _tool_add_calendar(args: dict) -> dict:
    async def work():
        _, s, _ = await _find(args)
        if not s:
            raise HTTPException(status_code=404, detail="No such series. Call ai_agents_series first.")
        days = args.get("weekdays")
        bad = [d for d in days or [] if d not in DAYS]
        if bad:
            raise HTTPException(status_code=400, detail=f"weekdays must be from {', '.join(DAYS)}")
        pattern = Pattern(kind="dates", dates=[str(d) for d in args["dates"]]) if args.get("dates") else Pattern(kind="weekdays", days=[DAYS.index(d) for d in days]) if days else Pattern(every=int(args["every"])) if args.get("every") else None
        c = await add_calendar(s, CalendarIn(month=str(args.get("month") or ""), start=str(args.get("start") or ""), count=int(args.get("count") or 0),
                                             time=str(args.get("time") or ""), pattern=pattern))
        return {"added": True, "schedule": _days_text(c), "dates": dates(c), "next": "Plan a post for each date, show the user, then save them with ai_agents_save_posts."}
    return await agents._agent_call(args, work)


async def for_saving(args: dict, channel: str, acct: Optional[dict], months: set) -> dict:
    """ai_agents_save_posts with a series: month -> its calendar."""
    _, s, _ = await _find({**args, "channel": channel})
    if not s:
        raise HTTPException(status_code=404, detail="No such series. Call ai_agents_series first.")
    cals = await agents.db.ai_series_calendars.find({"series_id": s["series_id"], "month": {"$in": sorted(months)}}, {"_id": 0}).to_list(24)
    return {c["month"]: c for c in cals}


def slot_in(cals: dict, raw: dict) -> dict:
    """Put one of Claude's posts on a date of its calendar, at the calendar's time."""
    cal = cals.get(str(raw.get("date") or "")[:7])
    if not cal:
        raise HTTPException(status_code=400, detail="This series has no content calendar in that month")
    if raw["date"] not in dates(cal):
        raise HTTPException(status_code=400, detail="That date is not in this content calendar")
    return {"series_id": cal["series_id"], "calendar_id": cal["calendar_id"], "time": cal["time"]}


async def _tool_upload(args: dict) -> dict:
    async def work():
        post, size = await agents._post(str(args.get("post_id") or "")), int(args.get("size_bytes") or 0)
        if post["status"] != "draft" or post.get("format") != "reel":
            raise HTTPException(status_code=409, detail="Only a reel that waits for approval can get a video")
        if post.get("plan") == "waiting":
            raise HTTPException(status_code=409, detail="The user has not said yes to this plan yet")
        return await upload_address(args.get("name"), size, post_id=post["post_id"])
    return await agents._agent_call(args, work)


async def upload_address(name: Any, size: int, **whose) -> dict:
    if not 1 <= size <= insta.VIDEO_MAX:
        raise HTTPException(status_code=400, detail="size_bytes must be the exact file size, at most 300 MB")
    token = secrets.token_urlsafe(32)
    media_id = await insta._new_media(name or "video.mp4", size, "Claude")
    await agents.db.ai_media.update_one({"media_id": media_id}, {"$set": {"upload_token": _hash(token), "upload_until": agents._now() + UPLOAD_TTL, **whose}})
    url = f"{insta.SITE}/api/ai-agents/upload/{token}"
    return {
        "upload_url": url, "piece_bytes": insta.CHUNK, "works_for_hours": 3,
        "how": f"Set FILE to the video. Run: split -b {insta.CHUNK} -a 4 \"$FILE\" piece_ && n=0 && for p in piece_*; do curl -fsS -X PUT --data-binary @\"$p\" -H 'Content-Type: application/octet-stream' {url}/$n || break; n=$((n+1)); done && curl -fsS -X POST {url}/finish",
        "if_it_fails": "If this computer cannot reach the address, tell the user: allow os.drawlead.com in Claude's network settings, or upload the video by hand in Drawlead OS (open the post, Edit).",
    }


_S = {"type": "string"}
_WHERE = {"series": {"type": "string", "description": "Name of the series, such as E-commerce"}, "month": {"type": "string", "description": "2027-01"},
          "channel": {"type": "string", "enum": list(agents.CHANNELS), "description": "Default instagram"}, "account": agents._ACCOUNT}
SERIES_TOOLS: List[dict] = [
    {
        "name": "ai_agents_series",
        "description": "Start here when the user names a series, e.g. 'schedule the e-commerce series for January' or 'make the videos for the OS series'. Without series it lists them. With series and month it returns the style, the dates still open, every post and its next step, and the reel prompt and kit when videos are to be made.",
        "input_schema": {"type": "object", "properties": {**_WHERE, "have_prompt": {"type": "boolean", "description": "true when this chat already got the reel_prompt of this series"}}},
        "handler": _tool_series,
    },
    {
        "name": "ai_agents_add_series_calendar",
        "description": "Add a content calendar for one series and month, on the days the user asked for. Without days, time or count the usual ones of the series are used.",
        "input_schema": {"type": "object", "required": ["series", "month"], "properties": {
            **_WHERE, "start": {"type": "string", "description": "First date, 2027-01-05"}, "count": {"type": "integer", "description": "How many posts; leave out for the whole month"},
            "time": {"type": "string", "description": "09:30, India time"}, "every": {"type": "integer", "description": "1 = every day, 2 = every second day"},
            "dates": {"type": "array", "items": _S, "description": "Exact dates instead of a pattern, e.g. 2027-01-01, 2027-01-03"},
            "weekdays": {"type": "array", "items": {"type": "string", "enum": DAYS}, "description": "Instead of every, e.g. Saturday and Sunday"}}},
        "handler": _tool_add_calendar,
    },
    {
        "name": "ai_agents_video_upload",
        "description": "Get a private address to upload the finished video file (MP4 or MOV) of one reel. The post then waits for the user's approval.",
        "input_schema": {"type": "object", "required": ["post_id", "size_bytes"], "properties": {
            "post_id": _S, "name": {"type": "string", "description": "File name, ending in .mp4 or .mov"}, "size_bytes": {"type": "integer"}}},
        "handler": _tool_upload,
    },
]

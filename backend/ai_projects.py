"""
Social Media Agent: projects.

A project is one company: its Instagram, YouTube and LinkedIn accounts, and the
people of our team who may work on them. The posts are the same ones as in My AI
Agents; nothing is copied. Every agent route takes the header X-Social-Project,
and then agents._member lets the team in and agents.scope() keeps them inside
the project's own accounts.

Only a Super Admin makes projects, chooses the team, connects accounts and
switches live posting. An account is in one project at most.

Collection: social_projects.
"""
import re
import uuid
from datetime import datetime, timedelta
from typing import List, Literal, Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field
from pymongo.errors import DuplicateKeyError

import ai_agents_routes as agents

ai_projects_router = APIRouter(prefix="/ai-agents/social", tags=["Social Media Agent"])
KINDS = {"instagram": "ig_ids", "youtube": "yt_ids", "linkedin": "li_ids"}
COUNTS = ("total", "to_create", "pending", "scheduled", "published", "problem", "not_written", "undated")


async def start():
    """Indexes, and once: a project for each Instagram account that was connected before projects existed."""
    db = agents.db
    await db.social_projects.create_index("project_id", unique=True)
    try:  # two server processes start together; one of them does this
        await db.ai_counters.insert_one({"key": "social_projects_started", "n": 1})
    except DuplicateKeyError:
        return
    async for a in db.instagram_accounts.find({"is_active": True}).sort("added_at", 1):
        channels = await db.youtube_channels.distinct("channel_id", {"user_id": a["user_id"], "is_active": True, "ig_id": a["ig_id"]})
        await _insert(re.sub(r"[._]+", " ", a["username"]).strip().title() or "Project", a["user_id"], ig_ids=[a["ig_id"]], yt_ids=channels)


async def _insert(name: str, owner_id: str, **more) -> dict:
    doc = {"project_id": f"social_{uuid.uuid4().hex[:12]}", "name": name, "owner_id": owner_id, "members": [], "ig_ids": [], "yt_ids": [], "li_ids": [], "created_at": agents._now(), **more}
    await agents.db.social_projects.insert_one(dict(doc))
    return doc


# ============================ who may do what ============================

async def _user(request: Request, admin: bool = False) -> dict:
    from leads_v2_routes import get_current_user_from_request
    user = await get_current_user_from_request(request)
    if user.get("is_active") is False or (admin and not agents.is_super_admin(user)):
        raise HTTPException(status_code=403, detail="Only a Super Admin can do this")
    return user


def _visible(user: dict) -> dict:
    return {} if agents.is_super_admin(user) else {"members": user["user_id"]}


async def project_for(user: dict, project_id: str) -> dict:
    """The project, if this person may work in it. Others can't tell whether it exists."""
    p = None if user.get("is_active") is False else await agents.db.social_projects.find_one({"project_id": str(project_id), **_visible(user)}, {"_id": 0})
    if not p:
        raise HTTPException(status_code=404, detail="Project not found")
    return p


# ============================ back from a sign-in ============================

def back_to(pending: Optional[dict]) -> str:
    project_id = (pending or {}).get("project_id")
    return f"/our-tasks?social_agent=1&social_project={project_id}&tab=accounts&" if project_id else "/my-ai-agents?"


async def add_new(pending: dict, field: str, ids: List[str]):
    """Accounts connected from inside a project belong to it, unless another project has them."""
    if not pending.get("project_id"):
        return
    taken = set(await agents.db.social_projects.distinct(field, {"owner_id": pending["user_id"]}))
    fresh = [i for i in ids if i not in taken]
    if fresh:
        await agents.db.social_projects.update_one({"project_id": pending["project_id"]}, {"$addToSet": {field: {"$each": fresh}}})


# ============================ summary ============================

def _count(rows: List[str]) -> dict:
    out = {k: 0 for k in COUNTS}
    for kind in rows:
        out[kind] += 1
    out["total"] = len(rows)
    return out


def _post_kind(p: dict) -> str:
    """Every post counts once, so the cards add up to the total."""
    if p["status"] == "published":
        return "published"
    if p["status"] in ("failed", "check"):
        return "problem"
    if p["status"] in ("scheduled", "publishing"):
        return "scheduled"
    return "to_create" if p["status"] == "making" or (p.get("format") == "reel" and not agents.has_video(p)) else "pending"


def _youtube_kind(p: dict) -> str:
    from ai_youtube import has_video
    if p["status"] in ("published", "scheduled"):
        return p["status"]
    if p["status"] in ("failed", "check"):
        return "problem"
    return "pending" if has_video(p) else "to_create"


async def _not_written(channel: str, ids: List[str], month: str) -> int:
    """Open dates in the content calendars of the series that have no post yet."""
    from ai_series import _at, dates
    db, n = agents.db, 0
    series = await db.ai_series.distinct("series_id", {"channel": channel, "ig_id": {"$in": ids}})
    async for cal in db.ai_series_calendars.find({"series_id": {"$in": series}, "month": month}, {"_id": 0}):
        used = {agents._show(p)["date"] async for p in db.ai_posts.find({"calendar_id": cal["calendar_id"]}, {"_id": 0})}
        n += sum(d not in used and _at(d, cal["time"]) > agents._now() for d in dates(cal))
    return n


async def summary(project: dict, month: str) -> dict:
    db, span = agents.db, agents._month_range(month)
    out = {}
    for channel in ("instagram", "linkedin"):
        ids = project[KINDS[channel]]
        if not ids:
            continue
        mine = {"channel": channel if channel == "instagram" else {"$ne": "instagram"}, "ig_id": {"$in": ids}}
        rows = await db.ai_posts.find({**mine, **agents._between(*span)}, {"_id": 0, "status": 1, "format": 1, "video.status": 1}).to_list(2000)
        c = _count([_post_kind(p) for p in rows])
        c["not_written"] = await _not_written(channel, ids, month)
        c["to_create"] += c["not_written"]
        c["total"] += c["not_written"]
        c["undated"] = await db.ai_posts.count_documents({**mine, "planned_at": None, "scheduled_at": None})
        out[channel] = c
    if project["yt_ids"]:
        mine = {"channel_id": {"$in": project["yt_ids"]}, "status": {"$ne": "deleted"}}
        rows = await db.youtube_posts.find({**mine, "planned_at": {"$gte": span[0], "$lt": span[1]}}, {"_id": 0, "status": 1, "video_id": 1, "video": 1}).to_list(2000)
        c = _count([_youtube_kind(p) for p in rows])
        c["undated"] = await db.youtube_posts.count_documents({**mine, "planned_at": None})
        out["youtube"] = c
    return {"all": {k: sum(c[k] for c in out.values()) for k in COUNTS}, "platforms": {k: out[k] for k in KINDS if k in out}}


# ============================ what went out: Dashboard, Marketing ============================

PLATFORM_ORDER = ("linkedin", "youtube", "instagram")
TARGETS = {"key": "social_targets"}  # in ai_agent_settings: posts a week per account


def _weeks(month: str) -> List[datetime]:
    """The Fridays of a month. A week runs Friday to Thursday and belongs to the month of its Friday."""
    first = agents._month_range(month)[0]
    day, out = first + timedelta(days=(4 - first.weekday()) % 7), []
    while day.month == first.month:
        out.append(day)
        day += timedelta(days=7)
    return out


async def _accounts(query: dict) -> List[dict]:
    """Instagram, YouTube and LinkedIn accounts in one shape."""
    db = agents.db
    out = [{"kind": "linkedin", "id": a.get("li_id"), "name": a.get("linkedin_name") or "LinkedIn", "on": bool(a.get("is_active"))} async for a in db.linkedin_oauth_tokens.find(query, {"_id": 0})]
    out += [{"kind": "youtube", "id": a["channel_id"], "name": a.get("title") or "YouTube", "on": bool(a.get("is_active"))} async for a in db.youtube_channels.find(query, {"_id": 0})]
    return out + [{"kind": "instagram", "id": a["ig_id"], "name": f"@{a.get('username') or ''}", "on": bool(a.get("is_active"))} async for a in db.instagram_accounts.find(query, {"_id": 0})]


@ai_projects_router.get("/posted")
async def posted(request: Request, month: str = ""):
    """How many posts went out on each day, per account. Counts itself: nobody types anything in."""
    user, db = await _user(request), agents.db
    now = datetime.now(agents.IST)
    friday = now - timedelta(days=(now.weekday() - 4) % 7)
    month = month or friday.strftime("%Y-%m")
    weeks = _weeks(month)
    span = {"$gte": weeks[0], "$lt": weeks[-1] + timedelta(days=7)}
    counts: dict = {}

    def add(kind, account, when):
        days = counts.setdefault((kind, account), {})
        date = agents._aware(when).astimezone(agents.IST).strftime("%Y-%m-%d")
        days[date] = days.get(date, 0) + 1
    async for p in db.ai_posts.find({"status": "published", "published_at": span}, {"_id": 0, "channel": 1, "ig_id": 1, "published_at": 1}):
        add("instagram" if p.get("channel") == "instagram" else "linkedin", p.get("ig_id"), p["published_at"])
    async for p in db.youtube_posts.find({"status": "published", "published_at": span}, {"_id": 0, "channel_id": 1, "published_at": 1}):
        add("youtube", p["channel_id"], p["published_at"])

    boss, known = agents.is_super_admin(user), {}
    for a in await _accounts({}):  # the same account can be connected by two people
        old = known.get((a["kind"], a["id"]))
        if not old or a["on"]:
            known[(a["kind"], a["id"])] = a

    def column(a: dict) -> dict:
        return {"kind": a["kind"], "id": a["id"], "name": a["name"], "connected": a["on"], "days": counts.get((a["kind"], a["id"]), {})}

    def columns(keys) -> List[dict]:
        # A disconnected account stays only while it has posts to show.
        found = [column(known[k]) for k in keys if k in known]
        return [c for c in found if c["connected"] or c["days"]]
    projects = await db.social_projects.find(_visible(user), {"_id": 0}).sort("created_at", 1).to_list(200)
    groups, used = [], set()
    for p in projects:
        keys = [(kind, i) for kind in PLATFORM_ORDER for i in p[KINDS[kind]]]
        used.update(keys)
        groups.append({"id": p["project_id"], "name": p["name"], "accounts": columns(keys)})
    if boss:
        mine = [(a["kind"], a["id"]) for a in await _accounts({"user_id": user["user_id"], "is_active": True})]
        groups.append({"id": "other", "name": "Not in a project", "accounts": columns(k for k in mine if k not in used)})
    groups = [g for g in groups if g["accounts"]]
    shown = {a["id"] for g in groups for a in g["accounts"]}
    saved = (await db.ai_agent_settings.find_one(TARGETS) or {}).get("targets") or []
    return {"month": month, "today": now.strftime("%Y-%m-%d"), "can_manage": boss, "groups": groups,
            "targets": {t["account_id"]: t["posts"] for t in saved if t["account_id"] in shown},
            "weeks": [[(w + timedelta(days=n)).strftime("%Y-%m-%d") for n in range(7)] for w in weeks]}


class TargetIn(BaseModel):
    account_id: str
    posts: int = Field(ge=0, le=999)


class TargetsIn(BaseModel):
    targets: List[TargetIn]


@ai_projects_router.put("/targets")
async def save_targets(payload: TargetsIn, request: Request):
    """Posts a week each account should have."""
    await _user(request, admin=True)
    old = (await agents.db.ai_agent_settings.find_one(TARGETS) or {}).get("targets") or []
    new = {**{t["account_id"]: t["posts"] for t in old}, **{t.account_id: t.posts for t in payload.targets}}
    await agents.db.ai_agent_settings.update_one(TARGETS, {"$set": {"targets": [{"account_id": k, "posts": v} for k, v in new.items()]}}, upsert=True)
    return {"saved": True}


# ============================ projects ============================

class ProjectIn(BaseModel):
    name: Optional[str] = None
    members: Optional[List[str]] = None


class AccountIn(BaseModel):
    kind: Literal["instagram", "youtube", "linkedin"]
    account_id: str
    inside: bool


def _name(value: Optional[str]) -> str:
    name = agents._text(value, 80)
    if not name:
        raise HTTPException(status_code=400, detail="Give the project a name")
    return name


def _month(value: str) -> str:
    return value or datetime.now(agents.IST).strftime("%Y-%m")


@ai_projects_router.get("/access")
async def access(request: Request):
    """Whether to show the Social Media Agent tab at all."""
    user = await _user(request)
    return {"can_manage": agents.is_super_admin(user), "projects": await agents.db.social_projects.count_documents(_visible(user))}


@ai_projects_router.get("/projects")
async def list_projects(request: Request, month: str = ""):
    user, month = await _user(request), _month(month)
    rows = await agents.db.social_projects.find(_visible(user), {"_id": 0}).sort("created_at", 1).to_list(200)
    return {"month": month, "can_manage": agents.is_super_admin(user), "projects": [
        {"project_id": p["project_id"], "name": p["name"], "people": len(p["members"]), **await summary(p, month)} for p in rows]}


@ai_projects_router.post("/projects")
async def create_project(payload: ProjectIn, request: Request):
    user, name = await _user(request, admin=True), _name(payload.name)
    if await agents.db.social_projects.find_one({"name": {"$regex": f"^{re.escape(name)}$", "$options": "i"}}):
        raise HTTPException(status_code=409, detail="There is already a project with this name")
    return {"project_id": (await _insert(name, user["user_id"]))["project_id"]}


@ai_projects_router.get("/projects/{project_id}")
async def read_project(project_id: str, request: Request, month: str = ""):
    """The summary, and what the Instagram and LinkedIn screens need to open."""
    user, month = await _user(request), _month(month)
    p = await project_for(user, project_id)
    manage = agents.is_super_admin(user)
    agents._scope.set(p)
    insta, linkedin = await agents.instagram_overview(p["owner_id"]), await agents.linkedin_overview(p["owner_id"])
    return agents._out({
        "project_id": p["project_id"], "name": p["name"], "can_manage": manage, **({"members": p["members"]} if manage else {}),
        "month": month, **await summary(p, month), "has": {k: bool(p[f]) for k, f in KINDS.items()},
        "agents_enabled": (await agents.get_settings())["agents_enabled"],
        "channels": {"instagram": insta["calendar"], "linkedin": linkedin["calendar"]}, "instagram_accounts": insta["accounts"], "instagram": insta["all"],
        "linkedin_accounts": linkedin["accounts"], "linkedin": linkedin["all"]})


@ai_projects_router.put("/projects/{project_id}")
async def save_project(project_id: str, payload: ProjectIn, request: Request):
    user = await _user(request, admin=True)
    await project_for(user, project_id)
    new: dict = {}
    if payload.name is not None:
        new["name"] = _name(payload.name)
        if await agents.db.social_projects.find_one({"project_id": {"$ne": project_id}, "name": {"$regex": f"^{re.escape(new['name'])}$", "$options": "i"}}):
            raise HTTPException(status_code=409, detail="There is already a project with this name")
    if payload.members is not None:
        known = {p["user_id"] for p in await _people()}
        new["members"] = [m for m in dict.fromkeys(payload.members) if m in known]
    if new:
        await agents.db.social_projects.update_one({"project_id": project_id}, {"$set": new})
    return {"saved": True}


@ai_projects_router.delete("/projects/{project_id}")
async def delete_project(project_id: str, request: Request):
    """Only the folder and its team list. Accounts and posts stay in My AI Agents, and approved posts still go out."""
    await project_for(await _user(request, admin=True), project_id)
    await agents.db.social_projects.delete_one({"project_id": project_id})
    return {"deleted": True}


async def _people() -> List[dict]:
    rows = await agents.db.users.find({"is_active": {"$ne": False}}, {"_id": 0, "user_id": 1, "name": 1, "designation": 1, "role": 1}).to_list(1000)
    # A Super Admin is in every project already; a client login must never get in.
    rows = [r for r in rows if r.get("user_id") and str(r.get("role") or "").lower() not in ("super_admin", "client")]
    return [{"user_id": r["user_id"], "name": r.get("name") or "", "designation": str(r.get("designation") or "")} for r in sorted(rows, key=lambda r: str(r.get("name") or "").lower())]


@ai_projects_router.get("/people")
async def people(request: Request):
    await _user(request, admin=True)
    return await _people()


@ai_projects_router.get("/projects/{project_id}/accounts")
async def list_accounts(project_id: str, request: Request):
    """Every connected account of the project's owner, and which project it is in."""
    p = await project_for(await _user(request, admin=True), project_id)
    where = {}
    async for q in agents.db.social_projects.find({"owner_id": p["owner_id"]}, {"_id": 0}):
        for f in KINDS.values():
            where.update({(f, i): {"project_id": q["project_id"], "name": q["name"]} for i in q[f]})
    from ai_youtube import channels
    found = [("instagram", a["ig_id"], f"@{a['username']}") for a in await agents.ig_accounts(p["owner_id"])]
    found += [("youtube", c["channel_id"], c["title"]) for c in await channels(p["owner_id"])]
    found += [("linkedin", a["ig_id"], a["username"]) for a in await agents.accounts_of("linkedin", p["owner_id"])]
    return [{"kind": k, "account_id": i, "name": n, "project": where.get((KINDS[k], i))} for k, i, n in found]


@ai_projects_router.put("/projects/{project_id}/accounts")
async def move_account(project_id: str, payload: AccountIn, request: Request):
    p = await project_for(await _user(request, admin=True), project_id)
    field, one = KINDS[payload.kind], {"project_id": project_id}
    if not payload.inside:
        await agents.db.social_projects.update_one(one, {"$pull": {field: payload.account_id}})
        return {"saved": True}
    rows, key = (agents.db.youtube_channels, "channel_id") if payload.kind == "youtube" else agents._store(payload.kind)
    if not await rows.find_one({"user_id": p["owner_id"], key: payload.account_id, "is_active": True}):
        raise HTTPException(status_code=404, detail="This account is not connected")
    other = await agents.db.social_projects.find_one({**{"project_id": {"$ne": project_id}}, "owner_id": p["owner_id"], field: payload.account_id})
    if other:
        raise HTTPException(status_code=409, detail=f"This account is in {other['name']}. Take it out there first.")
    await agents.db.social_projects.update_one(one, {"$addToSet": {field: payload.account_id}})
    return {"saved": True}

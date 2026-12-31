"""
Git Info — API. Every route is under /api/git-info.

Who sees what: an employee sees their own GitHub accounts, the repositories
those accounts can read, and their own imported tasks. Admin / Super Admin and
Operations manage the feature and see every account, set-up repository and imported task. Credentials are never returned.
"""
import base64
import hashlib
import hmac
import json
import re
import secrets
import time
from datetime import timedelta
from typing import List, Literal, Optional
from urllib.parse import urlencode

import httpx
import jwt
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field, field_validator
from pymongo.errors import DuplicateKeyError

import git_info_core as core
from access import has_module, is_admin
from git_info_core import (
    AuthExpired, FULL_NAME_RE, GitHubClient, GitHubError, RateLimited, account_token, audit, config, decrypt,
    enqueue, get_settings, ist_iso, iso, missing_config, new_id, now, oauth_token, revoke_token, token_fields,
)
from git_info_time import fill_times
from git_info_sync import DEPLOY_WORD_RE, NON_PRODUCTION_RE

git_info_router = APIRouter(prefix="/git-info", tags=["Git Info"])

OIDC_ISSUER = "https://token.actions.githubusercontent.com"
OIDC_AUDIENCE = "drawlead-os"
MAX_EVENT_BYTES = 5 * 1024 * 1024
DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


# ------------------------------------------------------------------ helpers
GIT_ADMIN = "git_info_admin"  # added to the signed-in user for this request only, never saved


async def _is_operations(db, user) -> bool:
    """Operations by designation title (the rule _task_scope uses) or by role.
    Not the `operations` module: ordinary employees have that for My Tasks."""
    if user.role in ("operations_admin", "operations_manager"):
        return True
    doc = await db.users.find_one({"user_id": user.user_id}, {"_id": 0, "designation": 1}) or {}
    return "operation" in (doc.get("designation") or "").lower()


def is_git_admin(user) -> bool:
    """Admin / Super Admin, and Operations — inside Git Info only."""
    return is_admin(user) or has_module(user, GIT_ADMIN)


async def _ctx(request: Request, *, admin: bool = False, enabled: bool = False):
    from server import db, get_current_user
    user = await get_current_user(request)
    if not is_admin(user) and await _is_operations(db, user):
        user = user.model_copy(update={"module_access": [*user.module_access, GIT_ADMIN]})
    if admin and not is_git_admin(user):
        raise HTTPException(status_code=403, detail="Admin or Operations access required")
    if enabled and not (await get_settings(db))["enabled"]:
        raise HTTPException(status_code=409, detail="Git Info is switched off. An admin or Operations can turn it on in Git Info → Settings.")
    return db, user


def _github_http_error(e: GitHubError) -> HTTPException:
    if isinstance(e, RateLimited):
        return HTTPException(status_code=429, detail="GitHub's rate limit is reached — try again later")
    # Never 401: the app would read that as "your Drawlead session ended".
    return HTTPException(status_code=409 if isinstance(e, AuthExpired) else 502, detail=core.redact(str(e)))


async def _own_account(db, user, account_id: str, allow_admin: bool = False) -> dict:
    a = await db.git_accounts.find_one({"account_id": account_id}, {"_id": 0})
    if not a or (a["user_id"] != user.user_id and not (allow_admin and is_git_admin(user))):
        raise HTTPException(status_code=404, detail="GitHub account not found")
    return a


async def _my_account_ids(db, user) -> list:
    return await db.git_accounts.distinct("account_id", {"user_id": user.user_id, "connected": True})


async def _repo_scope(db, user) -> dict:
    """An admin doesn't see what else is on an employee's personal GitHub:
    only repositories someone has set up here, and the admin's own."""
    mine = {"linked_account_ids": {"$in": await _my_account_ids(db, user)}}
    return {"$or": [{"configured_by": {"$ne": None}}, mine]} if is_git_admin(user) else mine


async def _repo(db, user, repo_id: str, manage: bool = False) -> dict:
    repo = await db.git_repositories.find_one({"repo_id": repo_id, **await _repo_scope(db, user)}, {"_id": 0})
    if not repo:
        raise HTTPException(status_code=404, detail="Repository not found")
    if manage and not _can_manage(repo, user):
        raise HTTPException(status_code=403, detail="This repository was set up by another employee. Ask them, an admin or Operations to change it.")
    return repo


def _can_manage(repo: dict, user) -> bool:
    return is_git_admin(user) or repo.get("configured_by") in (None, user.user_id)


async def _names(db, ids) -> dict:
    ids = [i for i in set(ids) if i]
    if not ids:
        return {}
    return {u["user_id"]: u.get("name") or "Unknown" async for u in db.users.find(
        {"user_id": {"$in": ids}}, {"_id": 0, "user_id": 1, "name": 1})}


async def _deployment_scope(db, user) -> dict:
    """Deployments of repositories I can read, plus any that hold my own work
    (so history stays visible after I disconnect an account)."""
    if is_git_admin(user):
        return {}
    repos = await db.git_repositories.distinct("repo_id", await _repo_scope(db, user))
    mine = await db.git_tasks.distinct("git.deployment_id", {"assigned_to": user.user_id})
    return {"$or": [{"repo_id": {"$in": repos}}, {"deployment_id": {"$in": mine}}]}


def _days(date_from: Optional[str], date_to: Optional[str]) -> dict:
    out = {}
    for op, v in (("$gte", date_from), ("$lte", date_to)):
        if v:
            if not DAY_RE.match(v):
                raise HTTPException(status_code=400, detail="Dates must be YYYY-MM-DD")
            out[op] = v
    return out


# ------------------------------------------------------- status and settings
@git_info_router.get("/status")
async def status(request: Request):
    db, user = await _ctx(request)
    admin, settings, slug = is_git_admin(user), await get_settings(db), config()["slug"]
    return {
        "enabled": settings["enabled"], "configured": not missing_config(), "is_admin": admin,
        "missing_config": missing_config() if admin else [],
        "install_url": f"https://github.com/apps/{slug}/installations/new" if slug else None,
    }


class SettingsUpdate(BaseModel):
    enabled: Optional[bool] = None
    ai_enabled: Optional[bool] = None
    ai_include_diffs: Optional[bool] = None
    poll_minutes: Optional[int] = Field(default=None, ge=5, le=1440)


@git_info_router.get("/settings")
async def read_settings(request: Request):
    db, _ = await _ctx(request, admin=True)
    c = config()
    return {**await get_settings(db), "missing_config": missing_config(),
            "webhook_url": f"{c['public_url']}/api/git-info/webhook" if c["public_url"] else None,
            "callback_url": f"{c['public_url']}/git-info/callback" if c["public_url"] else None}


@git_info_router.put("/settings")
async def write_settings(payload: SettingsUpdate, request: Request):
    db, user = await _ctx(request, admin=True)
    changes = payload.model_dump(exclude_none=True)
    if changes.get("enabled") and missing_config():
        raise HTTPException(status_code=400, detail=f"Set these on the server first: {', '.join(missing_config())}")
    if changes:
        before = await get_settings(db)
        if changes.get("enabled") and not before["enabled"]:
            # Work deployed while the module was off is not imported on its own.
            await db.git_repositories.update_many({"enabled": True}, {"$set": {"auto_since": iso(), "next_poll_at": iso()}})
        await db.git_settings.update_one(
            {"_id": "global"}, {"$set": {**changes, "updated_by": user.user_id, "updated_at": iso()}}, upsert=True)
        await audit(db, "settings_changed", user.user_id, **changes)
    return await read_settings(request)


@git_info_router.get("/overview")
async def overview(request: Request):
    db, user = await _ctx(request)
    scope = await _repo_scope(db, user)
    deps, repo_q = await _deployment_scope(db, user), {**scope, "enabled": True}
    own = {} if is_git_admin(user) else {"user_id": user.user_id}
    last = await db.git_repositories.find(
        {**scope, "last_success_at": {"$ne": None}}, {"last_success_at": 1}).sort("last_success_at", -1).to_list(1)
    return {
        "accounts": await db.git_accounts.count_documents({**own, "connected": True}),
        "repositories": await db.git_repositories.count_documents(repo_q),
        "successful_deployments": await db.git_deployments.count_documents({**deps, "status": "success"}),
        "failed_deployments": await db.git_deployments.count_documents({**deps, "status": {"$in": ["failed", "cancelled"]}}),
        "auto_completed_tasks": await db.git_tasks.count_documents({} if is_git_admin(user) else {"assigned_to": user.user_id}),
        "last_sync_at": last[0]["last_success_at"] if last else None,
        "scope": "everyone" if is_git_admin(user) else "mine",
    }


@git_info_router.get("/audit")
async def audit_log(request: Request, page: int = 1):
    db, _ = await _ctx(request, admin=True)
    rows = await db.git_audit_logs.find({}, {"_id": 0}).sort("at", -1).skip((max(1, page) - 1) * 50).to_list(50)
    names = await _names(db, [r["actor"] for r in rows])
    for r in rows:
        r["actor_name"] = names.get(r["actor"], "System" if r["actor"] == "system" else r["actor"])
    return {"items": rows, "total": await db.git_audit_logs.count_documents({})}


# ----------------------------------------------------------------- accounts
AccountType = Literal["personal", "company", "client"]


class ConnectRequest(BaseModel):
    account_type: AccountType = "personal"


class CallbackRequest(BaseModel):
    code: str = Field(min_length=1, max_length=200)
    state: str = Field(min_length=20, max_length=200)


class AccountUpdate(BaseModel):
    account_type: Optional[AccountType] = None
    enabled: Optional[bool] = None
    auto_complete: Optional[bool] = None


@git_info_router.get("/accounts")
async def list_accounts(request: Request):
    db, user = await _ctx(request)
    q = {} if is_git_admin(user) else {"user_id": user.user_id}
    rows = await db.git_accounts.find(q, {"_id": 0}).sort([("connected", -1), ("created_at", 1)]).to_list(1000)
    names = await _names(db, [r["user_id"] for r in rows])
    for r in rows:
        r["user_name"] = names.get(r["user_id"], "Unknown")
        r["is_mine"] = r["user_id"] == user.user_id
        r["repositories"] = await db.git_repositories.count_documents({"linked_account_ids": r["account_id"]})
        r["enabled_repositories"] = await db.git_repositories.count_documents(
            {"linked_account_ids": r["account_id"], "enabled": True})
    return rows


@git_info_router.post("/accounts/connect")
async def connect_account(payload: ConnectRequest, request: Request):
    """Start GitHub's own sign-in. Ownership is proven there; a typed-in
    username is never accepted."""
    db, user = await _ctx(request, enabled=True)
    if missing_config():
        raise HTTPException(status_code=409, detail="GitHub isn't set up on the server yet — ask an admin")
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(48)
    await db.git_oauth_states.insert_one({
        "state_hash": hashlib.sha256(state.encode()).hexdigest(), "user_id": user.user_id,
        "account_type": payload.account_type, "verifier_enc": core.encrypt(verifier),
        "expires_at": now() + timedelta(minutes=10),
    })
    challenge = hashlib.sha256(verifier.encode()).digest()
    c = config()
    return {"url": f"{core.GITHUB_WEB}/login/oauth/authorize?" + urlencode({
        "client_id": c["client_id"], "redirect_uri": f"{c['public_url']}/git-info/callback", "state": state,
        "prompt": "select_account", "code_challenge_method": "S256",
        "code_challenge": base64.urlsafe_b64encode(challenge).decode().rstrip("="),
    })}


@git_info_router.post("/accounts/callback")
async def finish_connect(payload: CallbackRequest, request: Request):
    db, user = await _ctx(request, enabled=True)
    # Single use, and only for the employee who started it: otherwise a
    # crafted link could attach one person's GitHub to another's account.
    st = await db.git_oauth_states.find_one_and_delete(
        {"state_hash": hashlib.sha256(payload.state.encode()).hexdigest()})
    if not st or st["user_id"] != user.user_id or core.parse_dt(st["expires_at"]) < now():
        raise HTTPException(status_code=400, detail="This GitHub sign-in link has expired — start again")
    try:
        data = await oauth_token(
            code=payload.code, code_verifier=decrypt(st["verifier_enc"]),
            redirect_uri=f"{config()['public_url']}/git-info/callback")
        async with GitHubClient(data["access_token"]) as gh:
            me = await gh.get("/user")
    except GitHubError as e:
        raise _github_http_error(e)

    taken = await db.git_accounts.find_one({"github_user_id": me["id"], "connected": True}, {"_id": 0})
    if taken and taken["user_id"] != user.user_id:
        await audit(db, "account_conflict", user.user_id, me["login"])
        await revoke_token(data["access_token"])
        raise HTTPException(status_code=409, detail=f"GitHub account @{me['login']} is already connected by another employee")
    existing = taken or await db.git_accounts.find_one({"github_user_id": me["id"], "user_id": user.user_id}, {"_id": 0})
    account_id = existing["account_id"] if existing else new_id("gacc")
    fields = {
        "user_id": user.user_id, "github_user_id": me["id"], "login": me["login"], "display_name": me.get("name"),
        "avatar_url": me.get("avatar_url"), "account_type": st["account_type"], "connected": True,
        "status": "connected", "enabled": True, "connected_at": iso(), "updated_at": iso(), "disconnected_at": None,
    }
    try:
        await db.git_accounts.update_one(
            {"account_id": account_id},
            {"$set": fields, "$setOnInsert": {"created_at": iso(), "auto_complete": True}}, upsert=True)
    except DuplicateKeyError:
        raise HTTPException(status_code=409, detail=f"GitHub account @{me['login']} is already connected by another employee")
    await db.git_account_tokens.update_one(
        {"account_id": account_id}, {"$set": {**token_fields(data), "lock_until": None}}, upsert=True)
    await audit(db, "account_connected", user.user_id, me["login"], account_type=st["account_type"])
    found, warning = 0, None
    try:
        found = await _refresh_repositories(db, account_id)
    except GitHubError as e:
        warning = _github_http_error(e).detail
    return {"account_id": account_id, "login": me["login"], "repositories": found, "warning": warning}


@git_info_router.patch("/accounts/{account_id}")
async def update_account(account_id: str, payload: AccountUpdate, request: Request):
    db, user = await _ctx(request)
    a = await _own_account(db, user, account_id, allow_admin=True)
    if not a["connected"]:
        raise HTTPException(status_code=409, detail="This account is disconnected")
    changes = payload.model_dump(exclude_none=True)
    if changes:
        await db.git_accounts.update_one({"account_id": account_id}, {"$set": {**changes, "updated_at": iso()}})
        await audit(db, "account_updated", user.user_id, a["login"], **changes)
    return await db.git_accounts.find_one({"account_id": account_id}, {"_id": 0})


async def _disconnect(db, account: dict, actor: Optional[str], reason: str) -> None:
    aid = account["account_id"]
    token = await db.git_account_tokens.find_one_and_delete({"account_id": aid})
    await db.git_accounts.update_one({"account_id": aid}, {"$set": {
        "connected": False, "enabled": False, "status": "disconnected", "disconnected_at": iso(), "updated_at": iso()}})
    await db.git_repositories.update_many({"linked_account_ids": aid}, {"$pull": {"linked_account_ids": aid}})
    # Nobody left who can read it: stop syncing. Its tasks and history stay.
    await db.git_repositories.update_many({"linked_account_ids": [], "enabled": True}, {"$set": {"enabled": False}})
    await audit(db, "account_disconnected", actor, account["login"], reason=reason)
    if token and reason == "requested":
        try:
            await revoke_token(decrypt(token["access_enc"]))
        except Exception:
            pass


@git_info_router.delete("/accounts/{account_id}")
async def disconnect_account(account_id: str, request: Request):
    db, user = await _ctx(request)
    a = await _own_account(db, user, account_id, allow_admin=True)
    if a["connected"]:
        await _disconnect(db, a, user.user_id, "requested")
    return {"message": "Disconnected. Tasks that were already imported are kept."}


@git_info_router.post("/accounts/{account_id}/refresh")
async def refresh_account(account_id: str, request: Request):
    db, user = await _ctx(request, enabled=True)
    a = await _own_account(db, user, account_id)
    if not a["connected"]:
        raise HTTPException(status_code=409, detail="This account is disconnected")
    try:
        return {"repositories": await _refresh_repositories(db, account_id)}
    except GitHubError as e:
        raise _github_http_error(e)


async def _link_repository(db, account_id: str, r: dict, public_link: bool = False) -> str:
    repo_id = f"grepo_{r['id']}"
    update = {
        "$set": {
            "github_repo_id": r["id"], "full_name": r["full_name"], "name": r["name"], "owner": r["owner"]["login"],
            "private": bool(r.get("private")), "html_url": r["html_url"], "default_branch": r.get("default_branch") or "main",
            "archived": bool(r.get("archived")), "updated_at": iso(),
        },
        "$addToSet": {"linked_account_ids": account_id, **({"public_link_ids": account_id} if public_link else {})},
        "$setOnInsert": {"enabled": False, "project_id": None, "evidence": None, "configured_by": None, "created_at": iso()},
    }
    await db.git_repositories.update_one({"repo_id": repo_id}, update, upsert=True)
    return repo_id


async def _refresh_repositories(db, account_id: str) -> int:
    """Repositories where the GitHub App is installed AND this employee has access."""
    seen = []
    async with GitHubClient(await account_token(db, account_id)) as gh:
        installs = [i async for _, items in gh.pages("/user/installations", key="installations", max_pages=10) for i in items]
        for inst in installs:
            if inst.get("suspended_at"):
                continue
            async for _, repos in gh.pages(f"/user/installations/{inst['id']}/repositories", key="repositories", max_pages=50):
                for r in repos:
                    seen.append(await _link_repository(db, account_id, r))
    # Access that was removed on GitHub is removed here too.
    await db.git_repositories.update_many(
        {"linked_account_ids": account_id, "repo_id": {"$nin": seen}, "public_link_ids": {"$ne": account_id}},
        {"$pull": {"linked_account_ids": account_id}})
    await db.git_accounts.update_one(
        {"account_id": account_id}, {"$set": {"repositories_refreshed_at": iso(), "status": "connected"}})
    return len(seen)


# ------------------------------------------------------------- repositories
class PublicRepository(BaseModel):
    account_id: str
    full_name: str


class Evidence(BaseModel):
    method: Literal["workflow", "environment"]
    workflow_id: Optional[int] = None
    workflow_name: Optional[str] = Field(default=None, max_length=200)
    branch: Optional[str] = Field(default=None, max_length=200)
    job_names: List[str] = Field(default=[], max_length=10)
    environment: Optional[str] = Field(default=None, max_length=200)

    @field_validator("job_names")
    @classmethod
    def _clean(cls, v):
        return [x.strip()[:200] for x in v if x and x.strip()]


class RepositoryConfig(BaseModel):
    project_id: str
    department: Optional[str] = Field(default=None, max_length=100)
    category: Optional[str] = Field(default=None, max_length=100)
    evidence: Evidence
    confirmed_production: bool = False
    enabled: bool = True


@git_info_router.get("/repositories")
async def list_repositories(request: Request):
    db, user = await _ctx(request)
    rows = await db.git_repositories.find(
        await _repo_scope(db, user), {"_id": 0, "lock_owner": 0, "lock_until": 0}).sort([("enabled", -1), ("full_name", 1)]).to_list(5000)
    names = await _names(db, [r.get("configured_by") for r in rows])
    projects = {p["project_id"]: p.get("name") async for p in db.projects.find(
        {"project_id": {"$in": [r["project_id"] for r in rows if r.get("project_id")]}}, {"_id": 0, "project_id": 1, "name": 1})}
    logins = {a["account_id"]: a["login"] async for a in db.git_accounts.find(
        {"connected": True}, {"_id": 0, "account_id": 1, "login": 1, "user_id": 1})
        if is_git_admin(user) or a["user_id"] == user.user_id}
    for r in rows:
        linked = r.pop("linked_account_ids", [])
        r.pop("public_link_ids", None)
        r["accounts"] = [{"account_id": i, "login": logins[i]} for i in linked if i in logins]
        r["project_name"] = projects.get(r.get("project_id"))
        r["project_missing"] = bool(r.get("project_id")) and r["project_id"] not in projects
        r["configured_by_name"] = names.get(r.get("configured_by"))
        r["can_manage"] = _can_manage(r, user)
    return rows


@git_info_router.post("/repositories/public")
async def add_public_repository(payload: PublicRepository, request: Request):
    """A public repository the GitHub App isn't installed on. It has no
    webhook, so it syncs on the regular check instead."""
    db, user = await _ctx(request, enabled=True)
    a = await _own_account(db, user, payload.account_id)
    name = payload.full_name.strip().removeprefix("https://github.com/").removesuffix(".git").strip("/")
    if not FULL_NAME_RE.match(name):
        raise HTTPException(status_code=400, detail="Enter the repository as owner/name")
    try:
        async with GitHubClient(await account_token(db, a["account_id"])) as gh:
            r = await gh.get(f"/repos/{name}")
    except GitHubError as e:
        if e.status == 404:
            raise HTTPException(status_code=404, detail="No public repository with that name")
        raise _github_http_error(e)
    if r.get("private"):
        raise HTTPException(status_code=400, detail="That repository is private — install the GitHub App on it instead")
    repo_id = await _link_repository(db, a["account_id"], r, public_link=True)
    await audit(db, "repository_added", user.user_id, r["full_name"])
    return {"repo_id": repo_id, "full_name": r["full_name"]}


async def _user_client(db, user, repo: dict) -> GitHubClient:
    q = {"account_id": {"$in": repo.get("linked_account_ids") or []}, "connected": True, "status": "connected"}
    if not is_git_admin(user):
        q["user_id"] = user.user_id
    a = await db.git_accounts.find_one(q, {"_id": 0})
    if not a:
        raise HTTPException(status_code=409, detail="Reconnect a GitHub account that can read this repository")
    return GitHubClient(await account_token(db, a["account_id"]))


@git_info_router.get("/repositories/{repo_id}/evidence-options")
async def evidence_options(repo_id: str, request: Request, workflow_id: Optional[int] = None, branch: Optional[str] = None):
    """What GitHub knows about how this repository deploys. With workflow_id:
    the job names seen in its newest and oldest runs."""
    db, user = await _ctx(request, enabled=True)
    repo = await _repo(db, user, repo_id, manage=True)
    base = f"/repos/{repo['full_name']}"
    try:
        async with await _user_client(db, user, repo) as gh:
            if workflow_id:
                b = branch or repo["default_branch"]
                first = await gh.get(f"{base}/actions/workflows/{workflow_id}/runs", branch=b, status="success", per_page=5)
                runs = list(first.get("workflow_runs") or [])
                last_page = min(-(-first.get("total_count", 0) // 5), 200)
                if last_page > 1:
                    old = await gh.get(f"{base}/actions/workflows/{workflow_id}/runs", branch=b, status="success",
                                       per_page=5, page=last_page)
                    runs += old.get("workflow_runs") or []
                names = {}
                for r in [*runs[:2], *runs[-2:]]:
                    for j in (await gh.get(f"{base}/actions/runs/{r['id']}/jobs", per_page=100)).get("jobs") or []:
                        names.setdefault(j["name"], bool(DEPLOY_WORD_RE.search(j["name"])) and not NON_PRODUCTION_RE.search(j["name"]))
                return {"jobs": [{"name": n, "suggested": s} for n, s in names.items()], "runs": first.get("total_count", 0)}
            flows = (await gh.get(f"{base}/actions/workflows", per_page=100)).get("workflows") or []
            try:
                envs = (await gh.get(f"{base}/environments", per_page=100)).get("environments") or []
            except GitHubError as e:
                if e.status not in (403, 404):
                    raise
                envs = []
            return {
                "default_branch": repo["default_branch"],
                "workflows": [{"id": w["id"], "name": w["name"], "path": w["path"]} for w in flows if w["path"].startswith(".github/")],
                "environments": [{"name": e["name"], "production": not NON_PRODUCTION_RE.search(e["name"])} for e in envs],
            }
    except GitHubError as e:
        raise _github_http_error(e)


def _check_evidence(ev: Evidence, repo: dict, confirmed: bool) -> dict:
    if ev.method == "environment":
        if not (ev.environment or "").strip():
            raise HTTPException(status_code=400, detail="Choose the production environment")
        names, out = [ev.environment], {"method": "environment", "environment": ev.environment.strip()}
    else:
        if not ev.workflow_id or not ev.job_names:
            raise HTTPException(status_code=400, detail="Choose the workflow and the job that deploys to production")
        names = ev.job_names
        out = {"method": "workflow", "workflow_id": ev.workflow_id, "workflow_name": ev.workflow_name,
               "branch": (ev.branch or "").strip() or repo["default_branch"], "job_names": ev.job_names}
    if not confirmed:
        for n in names:
            if NON_PRODUCTION_RE.search(n):
                raise HTTPException(status_code=422, detail=f"“{n}” looks like a staging or test target. Confirm that it is production to use it.")
            if ev.method == "workflow" and not DEPLOY_WORD_RE.search(n):
                raise HTTPException(status_code=422, detail=f"“{n}” doesn't look like a deployment job, and a successful build is not proof of a deployment. Confirm that it deploys to production to use it.")
    return out


@git_info_router.put("/repositories/{repo_id}/config")
async def configure_repository(repo_id: str, payload: RepositoryConfig, request: Request):
    db, user = await _ctx(request, enabled=True)
    from projects_routes import _visible_projects_query
    repo = await _repo(db, user, repo_id, manage=True)
    project = await db.projects.find_one(
        {"$and": [{"project_id": payload.project_id}, await _visible_projects_query(user, db)]}, {"_id": 0, "project_id": 1, "name": 1})
    if not project:
        raise HTTPException(status_code=400, detail="Choose a project you have access to")
    evidence = _check_evidence(payload.evidence, repo, payload.confirmed_production)
    linked = await db.git_accounts.find_one(
        {"account_id": {"$in": repo.get("linked_account_ids") or []}, "connected": True, "user_id": user.user_id}, {"account_id": 1})
    fields = {
        "project_id": project["project_id"], "department": payload.department or None, "category": payload.category or None,
        "evidence": evidence, "enabled": payload.enabled, "updated_at": iso(),
        "configured_by": repo.get("configured_by") or user.user_id,
        "config_account_id": repo.get("config_account_id") or (linked or {}).get("account_id"),
    }
    if evidence != repo.get("evidence"):
        fields["evidence_version"] = new_id("gev")
        fields["history_scanned_at"] = None
    # Two people saving at once: the first one owns the setup.
    res = await db.git_repositories.update_one(
        {"repo_id": repo_id, "configured_by": repo.get("configured_by")}, {"$set": fields})
    if not res.matched_count:
        raise HTTPException(status_code=409, detail="Someone else just set up this repository — refresh the page")
    if "evidence_version" in fields:
        await db.git_deployments.update_many(
            {"repo_id": repo_id, "import_state": {"$in": ["pending", "not_imported", "unmapped", "failed", "none", "unverified"]}},
            {"$set": {"status": "superseded", "import_state": "none", "plan": None}})
        await db.git_review_items.update_many(
            {"repo_id": repo_id, "kind": "unverified_deployment", "status": "open"}, {"$set": {"status": "resolved", "updated_at": iso()}})
    if payload.enabled and (not repo.get("enabled") or "evidence_version" in fields):
        await _switch_on(db, repo_id)
    await audit(db, "repository_configured", user.user_id, repo["full_name"], project_id=project["project_id"], enabled=payload.enabled)
    return {"repo_id": repo_id, "enabled": payload.enabled, "history_scanned": bool(repo.get("history_scanned_at")) and "evidence_version" not in fields}


async def _switch_on(db, repo_id: str):
    await db.git_repositories.update_one(
        {"repo_id": repo_id}, {"$set": {"enabled": True, "auto_since": iso(), "next_poll_at": iso()}})


class Toggle(BaseModel):
    enabled: bool


@git_info_router.patch("/repositories/{repo_id}")
async def toggle_repository(repo_id: str, payload: Toggle, request: Request):
    db, user = await _ctx(request, enabled=payload.enabled)  # switching off always works
    repo = await _repo(db, user, repo_id, manage=True)
    if payload.enabled:
        if not repo.get("project_id") or not repo.get("evidence"):
            raise HTTPException(status_code=400, detail="Map this repository to a project first")
        if not repo.get("enabled"):
            await _switch_on(db, repo_id)
    else:
        await db.git_repositories.update_one({"repo_id": repo_id}, {"$set": {"enabled": False, "updated_at": iso()}})
    await audit(db, "repository_enabled" if payload.enabled else "repository_disabled", user.user_id, repo["full_name"])
    return {"repo_id": repo_id, "enabled": payload.enabled}


@git_info_router.post("/repositories/{repo_id}/scan")
async def scan_repository(repo_id: str, request: Request):
    """The full history scan the first time, a rescan after that."""
    db, user = await _ctx(request, enabled=True)
    repo = await _repo(db, user, repo_id)
    if not repo.get("enabled"):
        raise HTTPException(status_code=409, detail="Switch this repository on first")
    busy = await db.git_sync_jobs.find_one(
        {"repo_id": repo_id, "type": {"$ne": "auto"}, "status": {"$in": ["queued", "running"]}}, {"_id": 0})
    if busy:
        return busy
    kind = "rescan" if repo.get("history_scanned_at") else "initial"
    job = await enqueue(db, repo_id, kind, requested_by=user.user_id)
    await audit(db, f"{kind}_requested", user.user_id, repo["full_name"])
    return job


# -------------------------------------------------- deployments, jobs, review
@git_info_router.get("/deployments")
async def list_deployments(request: Request, repo_id: str = "", project_id: str = "", status: str = "",
                           developer: str = "", date_from: str = "", date_to: str = "", page: int = 1, page_size: int = 25):
    db, user = await _ctx(request)
    page, page_size = max(1, page), min(max(1, page_size), 100)
    scope = await _deployment_scope(db, user)
    parts = [scope, {"status": status} if status else {"status": {"$ne": "superseded"}}]
    # Colleagues' names are hidden from employees (_decorate), so only those who
    # see everyone can filter by someone else.
    everyone = is_git_admin(user)
    if developer:
        if not everyone and developer != user.user_id:
            raise HTTPException(status_code=403, detail="You can only see your own work")
        parts.append({"developers.user_id": developer})
    if repo_id:
        parts.append({"repo_id": repo_id})
    if project_id:
        parts.append({"repo_id": {"$in": await db.git_repositories.distinct("repo_id", {"project_id": project_id})}})
    days = _days(date_from, date_to)
    if days:
        parts.append({"deployed_day": days})
    q = {"$and": [p for p in parts if p]}
    rows = await db.git_deployments.find(q, {"_id": 0, "plan": 0}).sort("deployed_at", -1).skip((page - 1) * page_size).to_list(page_size)
    await _decorate(db, user, rows)
    out = {"items": rows, "total": await db.git_deployments.count_documents(q), "page": page, "page_size": page_size}
    if everyone:
        names = await _names(db, await db.git_deployments.distinct("developers.user_id", scope))
        out["developers"] = sorted(({"user_id": k, "name": v} for k, v in names.items()), key=lambda d: d["name"].lower())
    return out


async def _decorate(db, user, rows: list):
    repos = {r["repo_id"]: r async for r in db.git_repositories.find(
        {"repo_id": {"$in": list({r["repo_id"] for r in rows})}}, {"_id": 0, "repo_id": 1, "full_name": 1, "html_url": 1, "project_id": 1})}
    projects = {p["project_id"]: p.get("name") async for p in db.projects.find(
        {"project_id": {"$in": [p for r in rows for p in (r.get("project_id"), (repos.get(r["repo_id"]) or {}).get("project_id")) if p]}},
        {"_id": 0, "project_id": 1, "name": 1})}
    mine = {}
    if not is_git_admin(user):
        async for t in db.git_tasks.aggregate([
            {"$match": {"assigned_to": user.user_id, "git.deployment_id": {"$in": [r["deployment_id"] for r in rows]}}},
            {"$sort": {"task_id": 1}},
            {"$group": {"_id": "$git.deployment_id", "n": {"$sum": 1}, "names": {"$push": "$task_name"}}},
        ]):
            mine[t["_id"]] = t
    for r in rows:
        repo = repos.get(r["repo_id"]) or {}
        r["repository"] = repo.get("full_name")
        r["commit_url"] = f"{repo['html_url']}/commit/{r['sha']}" if repo else None
        r["project_name"] = projects.get(r.get("project_id")) or r.get("project_name") or projects.get(repo.get("project_id"))
        r["deployed_at_ist"] = ist_iso(r["deployed_at"])
        if not is_git_admin(user):  # other people's work in a shared repository stays private
            own = mine.get(r["deployment_id"])
            r["task_count"] = own["n"] if own else 0
            r["developers"] = [d for d in r.get("developers") or [] if d["user_id"] == user.user_id]
            if r["status"] == "success":
                r["summary"] = "; ".join(own["names"][:5]) if own else None


@git_info_router.get("/deployments/{deployment_id}")
async def get_deployment(deployment_id: str, request: Request):
    db, user = await _ctx(request)
    d = await db.git_deployments.find_one(
        {"$and": [{"deployment_id": deployment_id}, await _deployment_scope(db, user) or {}]}, {"_id": 0, "plan": 0})
    if not d:
        raise HTTPException(status_code=404, detail="Deployment not found")
    await _decorate(db, user, [d])
    q = {"git.deployment_id": deployment_id, **({} if is_git_admin(user) else {"assigned_to": user.user_id})}
    d["tasks"] = await _tasks_out(db, await db.git_tasks.find(q, {"_id": 0}).to_list(500))
    return d


@git_info_router.get("/sync-jobs")
async def list_jobs(request: Request, repo_id: str = "", type: str = "", page: int = 1, page_size: int = 25):
    db, user = await _ctx(request)
    page, page_size = max(1, page), min(max(1, page_size), 100)
    ids = await db.git_repositories.distinct("repo_id", await _repo_scope(db, user))
    q = {"repo_id": {"$in": [i for i in ids if not repo_id or i == repo_id]}, **({"type": type} if type else {})}
    rows = await db.git_sync_jobs.find(q, {"_id": 0}).sort("created_at", -1).skip((page - 1) * page_size).to_list(page_size)
    repos = {r["repo_id"]: r async for r in db.git_repositories.find(
        {"repo_id": {"$in": [r["repo_id"] for r in rows]}}, {"_id": 0})}
    names = await _names(db, [r.get("requested_by") for r in rows])
    for r in rows:
        repo = repos.get(r["repo_id"]) or {}
        r["repository"], r["last_success_at"] = repo.get("full_name"), repo.get("last_success_at")
        r["requested_by_name"] = names.get(r.get("requested_by"))
        r["can_manage"] = _can_manage(repo, user) or r.get("requested_by") == user.user_id
    return {"items": rows, "total": await db.git_sync_jobs.count_documents(q), "page": page, "page_size": page_size}


async def _job(db, user, job_id: str) -> dict:
    job = await db.git_sync_jobs.find_one({"job_id": job_id}, {"_id": 0})
    if not job:
        raise HTTPException(status_code=404, detail="Sync not found")
    repo = await _repo(db, user, job["repo_id"])
    if not _can_manage(repo, user) and job.get("requested_by") != user.user_id:
        raise HTTPException(status_code=403, detail="Only the person who set up this repository, an admin or Operations can do that")
    return job


@git_info_router.post("/sync-jobs/{job_id}/retry")
async def retry_job(job_id: str, request: Request):
    db, user = await _ctx(request, enabled=True)
    job = await _job(db, user, job_id)
    if job["status"] not in ("failed", "cancelled"):
        raise HTTPException(status_code=409, detail="Only a failed or cancelled sync can be retried")
    # Continues where it stopped; everything already saved is kept.
    return await enqueue(db, job["repo_id"], job["type"], requested_by=user.user_id)


@git_info_router.post("/sync-jobs/{job_id}/cancel")
async def cancel_job(job_id: str, request: Request):
    db, user = await _ctx(request)
    await _job(db, user, job_id)
    res = await db.git_sync_jobs.update_one(
        {"job_id": job_id, "status": {"$in": ["queued", "running"]}},
        {"$set": {"status": "cancelled", "error": "Cancelled", "finished_at": iso(), "updated_at": iso()}})
    if not res.modified_count:
        raise HTTPException(status_code=409, detail="This sync has already finished")
    return {"message": "Cancelled"}


@git_info_router.get("/reviews")
async def list_reviews(request: Request, page: int = 1):
    db, user = await _ctx(request)
    ids = await db.git_repositories.distinct("repo_id", await _repo_scope(db, user))
    q = {"repo_id": {"$in": ids}, "status": "open"}
    rows = await db.git_review_items.find(q, {"_id": 0}).sort("updated_at", -1).skip((max(1, page) - 1) * 50).to_list(50)
    repos = {r["repo_id"]: r async for r in db.git_repositories.find({"repo_id": {"$in": ids}}, {"_id": 0})}
    deps = {d["deployment_id"]: d async for d in db.git_deployments.find(
        {"deployment_id": {"$in": [r["deployment_id"] for r in rows]}}, {"_id": 0, "deployment_id": 1, "deployed_at": 1, "html_url": 1})}
    ready = set(await db.git_accounts.distinct("github_user_id", {"connected": True, "enabled": True, "auto_complete": True}))
    for r in rows:
        d = deps.get(r["deployment_id"]) or {}
        r.update(repository=repos[r["repo_id"]]["full_name"], deployed_at=d.get("deployed_at"), html_url=d.get("html_url"),
                 can_manage=_can_manage(repos[r["repo_id"]], user),
                 can_retry=(r["kind"] == "unmapped_repository" and bool(repos[r["repo_id"]].get("project_id")))
                 or (r["kind"] == "unidentified_developer" and r.get("github_user_id") in ready))
    return {"items": rows, "total": await db.git_review_items.count_documents(q)}


async def _review_item(db, user, review_id: str) -> tuple:
    r = await db.git_review_items.find_one({"review_id": review_id}, {"_id": 0})
    if not r:
        raise HTTPException(status_code=404, detail="Item not found")
    return r, await _repo(db, user, r["repo_id"])


@git_info_router.post("/reviews/{review_id}/retry")
async def retry_review(review_id: str, request: Request):
    """Import again now that the developer has connected (or the project is
    mapped). Work that is already imported is recognised and skipped."""
    db, user = await _ctx(request, enabled=True)
    r, repo = await _review_item(db, user, review_id)
    if not repo.get("enabled"):
        raise HTTPException(status_code=409, detail="Switch this repository on first")
    same = {"repo_id": r["repo_id"], "kind": r["kind"], "status": "open"}
    if r["kind"] == "unidentified_developer":
        same["github_user_id"] = r.get("github_user_id")
    ids = await db.git_review_items.distinct("deployment_id", same)
    await db.git_deployments.update_many(
        {"deployment_id": {"$in": ids}, "status": "success"}, {"$set": {"import_state": "pending", "plan": None}})
    return await enqueue(db, r["repo_id"], "auto", requested_by=user.user_id)


@git_info_router.post("/reviews/{review_id}/dismiss")
async def dismiss_review(review_id: str, request: Request):
    db, user = await _ctx(request)
    r, repo = await _review_item(db, user, review_id)
    if not _can_manage(repo, user):
        raise HTTPException(status_code=403, detail="Only the person who set up this repository, an admin or Operations can do that")
    await db.git_review_items.update_one({"review_id": review_id}, {"$set": {"status": "dismissed", "updated_at": iso()}})
    await audit(db, "review_dismissed", user.user_id, repo["full_name"], kind=r["kind"])
    return {"message": "Dismissed"}


# --------------------------------------------------------------- My Tasks
async def _tasks_out(db, rows: list) -> list:
    await fill_times(db, rows)
    names = await _names(db, [t["assigned_to"] for t in rows])
    projects = {p["project_id"]: p.get("name") async for p in db.projects.find(
        {"project_id": {"$in": list({t["project_id"] for t in rows if t.get("project_id")})}}, {"_id": 0, "project_id": 1, "name": 1})}
    for t in rows:
        t["assigned_to_name"] = names.get(t["assigned_to"], "Unknown")
        t["created_by_name"] = t["assigned_by_name"] = "GitHub"
        t["project_name"] = projects.get(t.get("project_id")) or t.get("project_name")
        # My Tasks files a task without a due date under its created date, so
        # that carries the deployment's date, in the company's time zone.
        t["created_at"] = t["updated_at"] = ist_iso(t["completed_at"])
    return rows


async def _task_scope(db, user) -> dict:
    """The same people the Assign to Team tab shows: everyone for admins and
    the operation head, otherwise me plus the departments I look after."""
    if is_admin(user):
        return {}
    doc = await db.users.find_one({"user_id": user.user_id}, {"_id": 0, "designation": 1}) or {}
    title = (doc.get("designation") or "").strip()
    own = {"assigned_to": user.user_id}
    if "operation" in title.lower():
        return {"$or": [own, {"department": {"$ne": "management"}}]}
    desg = await db.designations.find_one(
        {"title": {"$regex": f"^\\s*{re.escape(title)}\\s*$", "$options": "i"}},
        {"_id": 0, "operations_departments": 1, "operations_assign_to_team": 1}) if title else None
    if not desg or not desg.get("operations_assign_to_team"):
        return own
    depts = [d for d in desg.get("operations_departments") or [] if d != "management"]
    return {"$or": [own, {"department": {"$in": depts}}]} if depts else own


@git_info_router.get("/my-tasks")
async def my_tasks(request: Request, date_from: str = "", date_to: str = "", page: int = 1):
    """Imported tasks for the Operations page, read from the database only.
    Off = nothing is returned and My Tasks is exactly as it was before."""
    db, user = await _ctx(request)
    if not (await get_settings(db))["enabled"]:
        return {"enabled": False, "items": [], "has_more": False, "accounts": [], "repositories": []}
    size, page = 1000, max(1, page)
    scope = await _task_scope(db, user)
    days = _days(date_from, date_to)
    q = {**scope, **({"completed_day": days} if days else {})}
    rows = await db.git_tasks.find(q, {"_id": 0}).sort([("completed_at", -1), ("task_id", 1)]).skip((page - 1) * size).to_list(size + 1)
    out = {"enabled": True, "has_more": len(rows) > size, "items": await _tasks_out(db, rows[:size])}
    if page == 1:
        out["accounts"] = sorted(x for x in await db.git_tasks.distinct("git.account_login", scope) if x)
        out["repositories"] = sorted(x for x in await db.git_tasks.distinct("git.repository", scope) if x)
    return out


# -------------------------------------------------------------- approvals
class SendForApproval(BaseModel):
    task_ids: List[str] = Field(min_length=1, max_length=200)
    note: str = Field(default="", max_length=1000)


@git_info_router.post("/tasks/request-approval")
async def request_approval(payload: SendForApproval, request: Request):
    """Sends my imported tasks to Operations, with the times they have now."""
    db, user = await _ctx(request, enabled=True)
    rows = await db.git_tasks.find({
        "task_id": {"$in": payload.task_ids}, "assigned_to": user.user_id,
        "approval_request.status": {"$nin": ["pending", "approved"]}}, {"_id": 0}).to_list(200)
    if not rows:
        raise HTTPException(status_code=409, detail="These tasks are already sent for approval, or aren't yours")
    await fill_times(db, rows)
    at, sent = iso(), 0
    for t in rows:
        # Only if still unsent: a double click must not send or re-time it twice.
        res = await db.git_tasks.update_one(
            {"task_id": t["task_id"], "approval_request.status": {"$nin": ["pending", "approved"]}},
            {"$set": {
                "time_tracking": t["time_tracking"], "time_saved_at": t.get("time_saved_at") or at,
                "approval_request": {
                    "approver_role": "operations", "approver_user_id": None, "department": t.get("department"),
                    "note": payload.note.strip() or None, "work_link": t.get("work_link"), "status": "pending",
                    "requested_by": user.user_id, "requested_by_name": user.name, "requested_at": at,
                    "decided_by": None, "decided_at": None, "decision_remarks": None}}})
        sent += res.modified_count
    return {"sent": sent}


async def _approves_git_tasks(db, user) -> bool:
    if is_admin(user) or await _is_operations(db, user):
        return True
    doc = await db.users.find_one({"user_id": user.user_id}, {"_id": 0, "designation": 1}) or {}
    title = (doc.get("designation") or "").strip().lower()
    return title == "ceo" or "chief executive" in title


async def pending_git_approvals(db, user, approver_role: Optional[str] = None, department: Optional[str] = None) -> list:
    """Imported tasks waiting for a decision, for the Approvals page."""
    if not (await get_settings(db))["enabled"] or not await _approves_git_tasks(db, user):
        return []
    q = {"approval_request.status": "pending"}
    if approver_role:
        q["approval_request.approver_role"] = approver_role
    if department:
        q["approval_request.department"] = department
    return await _tasks_out(db, await db.git_tasks.find(q, {"_id": 0}).sort("approval_request.requested_at", -1).to_list(500))


async def git_task_to_decide(db, user, task_id: str) -> Optional[dict]:
    """The imported task behind an approval decision, if it is one."""
    task = await db.git_tasks.find_one({"task_id": task_id})
    if not task:
        return None
    if not await _approves_git_tasks(db, user):
        raise HTTPException(status_code=403, detail="Only Operations or an admin can decide on this task")
    if (task.get("approval_request") or {}).get("status") != "pending":
        raise HTTPException(status_code=409, detail="This task isn't waiting for approval any more")
    return task


# ------------------------------------------------------------------ events
async def _body(request: Request) -> bytes:
    chunks, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_EVENT_BYTES:
            raise HTTPException(status_code=413, detail="Too large")
        chunks.append(chunk)
    return b"".join(chunks)


async def _first_time(db, key: str) -> bool:
    try:
        await db.git_events.insert_one({"event_key": key, "received_at": now()})
        return True
    except DuplicateKeyError:
        return False


async def _sync_soon(db, github_repo_id) -> bool:
    repo = await db.git_repositories.find_one({"github_repo_id": github_repo_id, "enabled": True}, {"repo_id": 1})
    if repo:
        await enqueue(db, repo["repo_id"], "auto")
    return bool(repo)


@git_info_router.post("/webhook", status_code=202)
async def github_webhook(request: Request):
    """GitHub App webhook. The payload is only a hint to look: what happened
    is always read back from GitHub before any task is created."""
    from server import db
    secret = config()["webhook_secret"]
    if not secret:
        raise HTTPException(status_code=503, detail="Not configured")
    body = await _body(request)
    expected = "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected.encode(), request.headers.get("X-Hub-Signature-256", "").encode()):
        raise HTTPException(status_code=401, detail="Invalid signature")
    if not (await get_settings(db))["enabled"]:
        return {"status": "ignored"}
    delivery = request.headers.get("X-GitHub-Delivery", "")
    # The delivery id isn't covered by the signature, so the body counts too.
    if not delivery or not await _first_time(db, f"gh:{hashlib.sha256(body).hexdigest()}"):
        return {"status": "duplicate"}
    try:
        data = json.loads(body)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid JSON")
    event, repo_id = request.headers.get("X-GitHub-Event", ""), (data.get("repository") or {}).get("id")
    if event == "github_app_authorization" and data.get("action") == "revoked":
        a = await db.git_accounts.find_one({"github_user_id": (data.get("sender") or {}).get("id"), "connected": True}, {"_id": 0})
        if a:
            await _disconnect(db, a, None, "revoked on GitHub")
        return {"status": "accepted"}
    relevant = (event == "workflow_run" and data.get("action") == "completed") or event == "deployment_status"
    return {"status": "accepted" if relevant and await _sync_soon(db, repo_id) else "ignored"}


_jwks = {"at": 0.0, "keys": {}}


async def _signing_key(kid: str):
    if kid not in _jwks["keys"] and time.monotonic() - _jwks["at"] > 60 or not _jwks["keys"]:
        try:
            async with httpx.AsyncClient(transport=core.transport, timeout=10) as http:
                r = await http.get(f"{OIDC_ISSUER}/.well-known/jwks")
                r.raise_for_status()
        except httpx.HTTPError:
            raise HTTPException(status_code=503, detail="Could not reach GitHub to check the event")
        _jwks.update(at=time.monotonic(), keys={k["kid"]: jwt.PyJWK(k).key for k in r.json()["keys"] if k.get("kty") == "RSA"})
    return _jwks["keys"].get(kid)


@git_info_router.post("/events/deployment", status_code=202)
async def deployment_event(request: Request):
    """Called by .github/workflows/drawlead-os-sync.yml in a project's own
    pipeline. GitHub signs a short-lived identity for that exact run, so no
    secret has to be shared with the repository."""
    from server import db
    token = (request.headers.get("Authorization") or "").removeprefix("Bearer ").strip()
    try:
        key = await _signing_key(jwt.get_unverified_header(token).get("kid") or "")
        if key is None:
            raise jwt.InvalidTokenError("unknown key")
        claims = jwt.decode(token, key, algorithms=["RS256"], audience=OIDC_AUDIENCE, issuer=OIDC_ISSUER,
                            options={"require": ["exp", "iat", "jti", "repository_id", "run_id"]})
    except jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="Invalid GitHub identity")
    if not (await get_settings(db))["enabled"]:
        return {"status": "ignored"}
    if not await _first_time(db, f"oidc:{claims['jti']}"):
        return {"status": "duplicate"}
    return {"status": "accepted" if await _sync_soon(db, int(claims["repository_id"])) else "ignored"}

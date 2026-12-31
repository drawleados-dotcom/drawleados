"""
Git Info — configuration, token encryption, redaction and the GitHub client.

Everything the module stores lives in its own `git_*` collections; nothing here
(or in the other git_info_* files) writes to an existing collection.

Environment (deploy/.env). With any of these missing the module still loads and
the page explains what to set; nobody can connect an account until then:
  GITHUB_APP_CLIENT_ID / GITHUB_APP_CLIENT_SECRET   the GitHub App's OAuth pair
  GITHUB_APP_SLUG                                   used for the "Install app" link
  GITHUB_WEBHOOK_SECRET                             signs GitHub's webhook calls
  GIT_TOKEN_ENC_KEY                                 Fernet key; encrypts stored tokens
  GIT_PUBLIC_URL                                    e.g. https://os.drawlead.com
"""
import asyncio
import hashlib
import logging
import os
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, AsyncIterator, Optional

import httpx
from cryptography.fernet import Fernet, InvalidToken
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

logger = logging.getLogger("git_info")

IST = timezone(timedelta(hours=5, minutes=30))  # the company's day boundary (see hr_routes)
GITHUB_API = "https://api.github.com"
GITHUB_WEB = "https://github.com"
FULL_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}$")

# Tests replace this with an httpx.MockTransport.
transport: Optional[httpx.AsyncBaseTransport] = None


# ------------------------------------------------------------------ helpers
def now() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: Optional[datetime] = None) -> str:
    """UTC, fixed width — so stored values also sort correctly as strings."""
    return (dt or now()).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S+00:00")


def parse_dt(value: Any) -> Optional[datetime]:
    if not value:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    try:
        d = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def ist_iso(value: Any) -> Optional[str]:
    d = parse_dt(value)
    return d.astimezone(IST).isoformat(timespec="seconds") if d else None


def ist_day(value: Any) -> Optional[str]:
    d = parse_dt(value)
    return d.astimezone(IST).strftime("%Y-%m-%d") if d else None


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:12]}"


def stable_id(prefix: str, *parts: Any) -> str:
    raw = "|".join(str(p) for p in parts)
    return f"{prefix}_{hashlib.sha256(raw.encode()).hexdigest()[:20]}"


def config() -> dict:
    e = os.environ.get
    return {
        "client_id": e("GITHUB_APP_CLIENT_ID", "").strip(),
        "client_secret": e("GITHUB_APP_CLIENT_SECRET", "").strip(),
        "slug": e("GITHUB_APP_SLUG", "").strip(),
        "webhook_secret": e("GITHUB_WEBHOOK_SECRET", "").strip(),
        "enc_key": e("GIT_TOKEN_ENC_KEY", "").strip(),
        "public_url": e("GIT_PUBLIC_URL", "").strip().rstrip("/"),
    }


def missing_config() -> list:
    names = {
        "client_id": "GITHUB_APP_CLIENT_ID", "client_secret": "GITHUB_APP_CLIENT_SECRET",
        "slug": "GITHUB_APP_SLUG", "webhook_secret": "GITHUB_WEBHOOK_SECRET",
        "enc_key": "GIT_TOKEN_ENC_KEY", "public_url": "GIT_PUBLIC_URL",
    }
    c = config()
    return [env for key, env in names.items() if not c[key]]


DEFAULT_SETTINGS = {
    "enabled": False,           # the whole module; off until an admin turns it on
    "ai_enabled": True,         # off = summaries are built from commit messages only
    "ai_include_diffs": False,  # off = no source code ever leaves the server
    "poll_minutes": 30,         # safety net for missed webhooks
}


async def get_settings(db) -> dict:
    doc = await db.git_settings.find_one({"_id": "global"}) or {}
    return {k: doc.get(k, v) for k, v in DEFAULT_SETTINGS.items()}


async def audit(db, action: str, actor: Optional[str], target: str = "", **details) -> None:
    """Who did what. Never put a token, code or secret in `details`."""
    try:
        await db.git_audit_logs.insert_one({
            "audit_id": new_id("gaud"), "action": action, "actor": actor or "system",
            "target": target, "details": details, "at": iso(),
        })
    except Exception:
        logger.exception("Git Info audit log write failed")


async def ensure_indexes(db) -> None:
    connected = {"partialFilterExpression": {"connected": True}, "unique": True}
    queued = {"partialFilterExpression": {"status": "queued"}, "unique": True}
    wanted = [
        ("git_accounts", [("account_id", 1)], {"unique": True}),
        # One GitHub identity belongs to one employee at a time.
        ("git_accounts", [("github_user_id", 1)], connected),
        ("git_accounts", [("user_id", 1)], {}),
        ("git_account_tokens", [("account_id", 1)], {"unique": True}),
        ("git_repositories", [("repo_id", 1)], {"unique": True}),
        ("git_repositories", [("linked_account_ids", 1)], {}),
        ("git_repositories", [("enabled", 1), ("next_poll_at", 1)], {}),
        ("git_deployments", [("deployment_id", 1)], {"unique": True}),
        ("git_deployments", [("repo_id", 1), ("deployed_at", -1)], {}),
        ("git_deployments", [("repo_id", 1), ("import_state", 1), ("deployed_at", 1)], {}),
        # A commit becomes a task once, however often it is redeployed or rescanned.
        ("git_commits", [("repo_id", 1), ("sha", 1)], {"unique": True}),
        ("git_tasks", [("task_id", 1)], {"unique": True}),
        ("git_tasks", [("assigned_to", 1), ("completed_day", -1)], {}),
        ("git_tasks", [("completed_day", -1)], {}),
        ("git_tasks", [("git.deployment_id", 1)], {}),
        ("git_tasks", [("approval_request.status", 1)], {}),
        ("git_review_items", [("review_id", 1)], {"unique": True}),
        ("git_review_items", [("repo_id", 1), ("status", 1)], {}),
        ("git_sync_jobs", [("job_id", 1)], {"unique": True}),
        ("git_sync_jobs", [("status", 1), ("next_run_at", 1)], {}),
        ("git_sync_jobs", [("repo_id", 1), ("type", 1)], queued),
        # Replay protection. Kept well past the life of any signed event.
        ("git_events", [("event_key", 1)], {"unique": True}),
        ("git_events", [("received_at", 1)], {"expireAfterSeconds": 90 * 86400}),
        ("git_oauth_states", [("state_hash", 1)], {"unique": True}),
        ("git_oauth_states", [("expires_at", 1)], {"expireAfterSeconds": 0}),
        ("git_audit_logs", [("at", -1)], {}),
    ]
    for coll, keys, opts in wanted:
        try:
            await db[coll].create_index(keys, **opts)
        except Exception as e:
            logger.warning(f"Git Info index skipped on {coll} {keys}: {e}")


# ---------------------------------------------------------------- redaction
_REDACTIONS = [
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?(-----END [A-Z ]*PRIVATE KEY-----|\Z)", re.S), "[redacted key]"),
    (re.compile(r"\b(gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})"), "[redacted token]"),
    (re.compile(r"\b(sk|pk|rk)[-_](live|test|ant|proj|emergent)?[-_]?[A-Za-z0-9_-]{16,}"), "[redacted token]"),
    (re.compile(r"\b(AKIA|ASIA)[A-Z0-9]{16}\b"), "[redacted token]"),
    (re.compile(r"\bAIza[A-Za-z0-9_-]{30,}"), "[redacted token]"),
    (re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}"), "[redacted token]"),
    (re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*"), "[redacted token]"),
    (re.compile(r"\b([a-z][a-z0-9+.-]*://)[^\s/@:]*:[^\s/@]+@", re.I), r"\1[redacted]@"),
    (re.compile(r"\bBearer\s+[A-Za-z0-9._~+/=-]{12,}", re.I), "Bearer [redacted]"),
    (re.compile(r"""\b([A-Z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|private[_-]?key|access[_-]?key)[A-Z0-9_]*)["']?\s*[:=]\s*["']?[^\s"',;]{4,}""", re.I), r"\1=[redacted]"),
    (re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"), "[email]"),
]


def redact(text: Any) -> str:
    out = str(text or "")
    for pattern, repl in _REDACTIONS:
        out = pattern.sub(repl, out)
    return out


SENSITIVE_FILE_RE = re.compile(
    r"(^|/)(\.env[^/]*|[^/]*\.(pem|key|p12|pfx|jks|keystore|crt|cer|sqlite|db|dump|sql|bson)|id_[a-z0-9]+|"
    r"[^/]*(secret|credential|password)[^/]*|\.npmrc|\.netrc|\.pypirc)$", re.I)
NOISE_FILE_RE = re.compile(
    r"(^|/)(node_modules|dist|build|vendor|\.next|coverage|__pycache__)/|"
    r"(^|/)(yarn\.lock|package-lock\.json|pnpm-lock\.yaml|poetry\.lock|composer\.lock|Gemfile\.lock)$|"
    r"\.(min\.js|min\.css|map|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|pdf|zip)$", re.I)


# --------------------------------------------------------------- encryption
def _fernet() -> Fernet:
    key = config()["enc_key"]
    if not key:
        raise RuntimeError("GIT_TOKEN_ENC_KEY is not set")
    return Fernet(key.encode())


def encrypt(value: str) -> str:
    return _fernet().encrypt(value.encode()).decode()


def decrypt(value: str) -> str:
    return _fernet().decrypt(value.encode()).decode()


# ------------------------------------------------------------ GitHub client
class GitHubError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(f"GitHub {status}: {message}" if status else message)
        self.status = status


class RateLimited(GitHubError):
    def __init__(self, reset_at: datetime):
        super().__init__(429, "rate limit reached")
        self.reset_at = reset_at


class AuthExpired(GitHubError):
    def __init__(self, message: str = "GitHub access expired — reconnect the account"):
        super().__init__(401, message)


RETRY_DELAYS = (1, 3, 8)
RATE_FLOOR = 50  # leave the employee some of their own hourly quota


class GitHubClient:
    """Read-only REST client for one user token."""

    def __init__(self, token: str, on_request=None):
        self._on_request = on_request
        self._reserve_until: Optional[datetime] = None
        self._http = httpx.AsyncClient(
            base_url=GITHUB_API, transport=transport, timeout=30, follow_redirects=True,
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
                "User-Agent": "deployment-sync",
            },
        )

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        await self._http.aclose()

    async def get(self, path: str, **params) -> Any:
        for attempt in range(len(RETRY_DELAYS) + 1):
            if self._reserve_until and self._reserve_until > now():
                raise RateLimited(self._reserve_until)
            if self._on_request:
                await self._on_request()
            last = attempt == len(RETRY_DELAYS)
            try:
                r = await self._http.get(path, params=params or None)
            except httpx.TransportError as e:
                if last:
                    raise GitHubError(0, f"Could not reach GitHub ({type(e).__name__})") from None
                await asyncio.sleep(RETRY_DELAYS[attempt])
                continue
            self._note_rate(r)
            if r.status_code < 300:
                return r.json()
            if r.status_code == 401:
                raise AuthExpired()
            if r.status_code in (403, 429):
                wait = self._limit_reset(r)
                if wait:
                    raise RateLimited(wait)
            if r.status_code >= 500 and not last:
                await asyncio.sleep(RETRY_DELAYS[attempt])
                continue
            try:
                message = str(r.json().get("message", ""))[:200]
            except Exception:
                message = "unexpected response"
            raise GitHubError(r.status_code, message)

    async def pages(self, path: str, key: Optional[str] = None, max_pages: int = 100, start: int = 1,
                    **params) -> AsyncIterator[tuple]:
        """Yields (page_number, items) until a short page."""
        for page in range(start, start + max_pages):
            data = await self.get(path, per_page=100, page=page, **params)
            items = (data.get(key) if key else data) or []
            if items:
                yield page, items
            if len(items) < 100:
                return

    def _note_rate(self, r: httpx.Response) -> None:
        try:
            remaining = int(r.headers["x-ratelimit-remaining"])
            reset = datetime.fromtimestamp(int(r.headers["x-ratelimit-reset"]), timezone.utc)
        except (KeyError, ValueError):
            return
        self._reserve_until = reset if remaining < RATE_FLOOR else None

    @staticmethod
    def _limit_reset(r: httpx.Response) -> Optional[datetime]:
        if r.headers.get("retry-after", "").isdigit():
            return now() + timedelta(seconds=int(r.headers["retry-after"]) + 1)
        if r.headers.get("x-ratelimit-remaining") == "0":
            try:
                return datetime.fromtimestamp(int(r.headers["x-ratelimit-reset"]) + 1, timezone.utc)
            except (KeyError, ValueError):
                pass
        if r.status_code == 429 or "rate limit" in r.text.lower():
            return now() + timedelta(minutes=1)
        return None


# ---------------------------------------------------------- OAuth and tokens
async def oauth_token(**form) -> dict:
    """Code exchange / refresh. GitHub reports failures as 200 + `error`."""
    c = config()
    async with httpx.AsyncClient(transport=transport, timeout=20) as http:
        try:
            r = await http.post(
                f"{GITHUB_WEB}/login/oauth/access_token",
                data={"client_id": c["client_id"], "client_secret": c["client_secret"], **form},
                headers={"Accept": "application/json"},
            )
        except httpx.TransportError:
            raise GitHubError(0, "Could not reach GitHub") from None
    if r.status_code >= 500:
        raise GitHubError(r.status_code, "GitHub is unavailable")
    try:
        data = r.json()
    except ValueError:
        raise GitHubError(r.status_code, "unexpected response") from None
    if not data.get("access_token"):
        raise AuthExpired(f"GitHub refused the sign-in ({data.get('error') or 'unknown error'})")
    return data


def token_fields(data: dict) -> dict:
    def until(seconds):
        return iso(now() + timedelta(seconds=int(seconds))) if seconds else None
    return {
        "access_enc": encrypt(data["access_token"]),
        "refresh_enc": encrypt(data["refresh_token"]) if data.get("refresh_token") else None,
        "expires_at": until(data.get("expires_in")),
        "updated_at": iso(),
    }


async def revoke_token(token: str) -> None:
    c = config()
    try:
        async with httpx.AsyncClient(transport=transport, timeout=10) as http:
            await http.request(
                "DELETE", f"{GITHUB_API}/applications/{c['client_id']}/token",
                auth=(c["client_id"], c["client_secret"]), json={"access_token": token},
                headers={"Accept": "application/vnd.github+json"},
            )
    except Exception:
        logger.warning("Could not revoke a GitHub token; it has been deleted here anyway")


async def account_token(db, account_id: str) -> str:
    """A usable access token, refreshed when it is about to expire. Refresh
    tokens work once, so a short lock keeps the two backend workers from
    spending the same one."""
    for _ in range(20):
        doc = await db.git_account_tokens.find_one({"account_id": account_id})
        if not doc:
            raise AuthExpired()
        expires = parse_dt(doc.get("expires_at"))
        if not expires or expires > now() + timedelta(minutes=5):
            try:
                return decrypt(doc["access_enc"])
            except InvalidToken:
                raise AuthExpired("Stored GitHub access can't be read — reconnect the account") from None
        if not doc.get("refresh_enc"):
            await mark_reauth(db, account_id)
            raise AuthExpired()
        locked = await db.git_account_tokens.find_one_and_update(
            {"account_id": account_id, "updated_at": doc["updated_at"],
             "$or": [{"lock_until": None}, {"lock_until": {"$lt": iso()}}]},
            {"$set": {"lock_until": iso(now() + timedelta(seconds=45))}},
            return_document=ReturnDocument.AFTER,
        )
        if not locked:
            await asyncio.sleep(1)
            continue
        try:
            data = await oauth_token(grant_type="refresh_token", refresh_token=decrypt(doc["refresh_enc"]))
        except (GitHubError, InvalidToken) as e:
            await db.git_account_tokens.update_one({"account_id": account_id}, {"$set": {"lock_until": None}})
            if isinstance(e, (AuthExpired, InvalidToken)):
                await mark_reauth(db, account_id)
                raise AuthExpired() from None
            raise
        await db.git_account_tokens.update_one(
            {"account_id": account_id}, {"$set": {**token_fields(data), "lock_until": None}})
        return data["access_token"]
    raise GitHubError(0, "GitHub access is being refreshed — try again")


async def mark_reauth(db, account_id: str) -> None:
    await db.git_accounts.update_one(
        {"account_id": account_id, "connected": True}, {"$set": {"status": "reauth_required", "updated_at": iso()}})


async def enqueue(db, repo_id: str, job_type: str, requested_by: Optional[str] = None, **extra) -> Optional[dict]:
    """Queue a sync. A repository has at most one waiting job of each type, so
    a burst of webhooks collapses into one."""
    job = {
        "job_id": new_id("gjob"), "repo_id": repo_id, "type": job_type, "status": "queued",
        "phase": "waiting", "requested_by": requested_by, "created_at": iso(), "next_run_at": iso(),
        "started_at": None, "finished_at": None, "attempts": 0, "error": None, "cursor": 1, "listed": False,
        "counts": {k: 0 for k in COUNT_KEYS}, "total": 0, "processed": 0, **extra,
    }
    try:
        await db.git_sync_jobs.insert_one(dict(job))
        return job
    except DuplicateKeyError:
        return await db.git_sync_jobs.find_one(
            {"repo_id": repo_id, "type": job_type, "status": "queued"}, {"_id": 0})


COUNT_KEYS = ("deployments", "imported", "skipped", "duplicates", "unverified", "failed", "failed_deployments")

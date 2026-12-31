"""
LinkedIn Integration Routes: personal-profile OAuth connect + a manual
"Publish Now" call. Scheduled posting lives in backend/ai_agents_routes.py
(My AI Agents), which publishes through publish_linkedin_post below.

Tokens are kept in `linkedin_oauth_tokens`, NOT `linkedin_connections`: that
collection is the LinkedIn page's contact list, which any signed-in user can
list and "delete all". A Super Admin can connect several accounts for the
agents, one document each. Exactly one of them is `main`: the one the Content
Calendar in Operations ("Publish Now") posts to, as before.

Mirrors backend/google_calendar_routes.py's OAuth shape. Key difference:
LinkedIn's standard 3-legged access tokens (~60 days) do NOT come with a
refresh token unless the app has the separate, approval-gated
"Programmatic Refresh Tokens" product — so there is no refresh_access_token
here. Once a token expires, the user just reconnects.
"""
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel
from typing import Optional
from datetime import datetime, timezone, timedelta
import asyncio
import os
import re
import secrets
import requests
import logging

logger = logging.getLogger(__name__)

linkedin_router = APIRouter(prefix="/oauth/linkedin", tags=["LinkedIn"])

db = None


def init_linkedin_db(database):
    global db
    db = database

LINKEDIN_CLIENT_ID = os.environ.get("LINKEDIN_CLIENT_ID", "")
LINKEDIN_CLIENT_SECRET = os.environ.get("LINKEDIN_CLIENT_SECRET", "")
LINKEDIN_REDIRECT_URI = os.environ.get(
    "LINKEDIN_REDIRECT_URI", "https://os.drawlead.com/api/oauth/linkedin/callback"
)
# Where the browser returns after LinkedIn. The app and its API share one address,
# so use the callback's own. (Not CORS_ORIGINS: its first entry on the live
# server is localhost.) Local dev with a separate frontend port: set FRONTEND_URL.
FRONTEND_URL = (os.environ.get("FRONTEND_URL") or "/".join(LINKEDIN_REDIRECT_URI.split("/")[:3])).rstrip("/")

# "Share on LinkedIn" (w_member_social) + OpenID Connect (to resolve the
# member's URN via /v2/userinfo) — both self-serve products.
SCOPES = ["openid", "profile", "w_member_social"]

# LinkedIn-Version header, YYYYMM. LinkedIn switches each version off about a
# year after release (202611: Nov 2027), so this needs a yearly bump. Override
# with the env var without a code change.
LINKEDIN_API_VERSION = os.environ.get("LINKEDIN_API_VERSION") or "202611"

MEDIA_WAIT = 8  # seconds between uploading a picture and posting it

OAUTH_STATE_TTL = timedelta(minutes=15)
# Pages the OAuth callback may return to (never a caller-supplied URL).
RETURN_PATHS = {"dashboard": "/dashboard", "my-ai-agents": "/my-ai-agents"}


class LinkedInUncertainError(HTTPException):
    """LinkedIn didn't answer clearly (timeout / 5xx): the post MAY be live.
    Never retry on this automatically — it could post twice."""


# LinkedIn's "little text" format: unescaped reserved characters are rejected or
# cut the post short. '#' is left alone so hashtags keep working.
_RESERVED = re.compile(r"([\\|{}@\[\]()<>*_~])")


def escape_commentary(text: str) -> str:
    return _RESERVED.sub(r"\\\1", text or "")


class LinkedInPublishRequest(BaseModel):
    text: str
    link: Optional[str] = None


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


async def get_linkedin_connection(user_id: str, account: Optional[str] = None):
    """One account of this person by its id (see linkedin_id); without it their main one."""
    which = {"li_id": account} if account else {"main": {"$ne": False}}
    return await db.linkedin_oauth_tokens.find_one(
        {"user_id": user_id, "is_active": True, **which}, {"_id": 0}
    )


async def get_valid_linkedin_credentials(user_id: str, account: Optional[str] = None):
    """No refresh path (see module docstring) — returns None past expiry,
    forcing the caller to prompt reconnect rather than silently failing."""
    connection = await get_linkedin_connection(user_id, account)
    if not connection:
        return None
    expiry = connection.get("token_expiry")
    if expiry:
        if isinstance(expiry, str):
            expiry = datetime.fromisoformat(expiry.replace("Z", "+00:00"))
        if expiry.tzinfo is None:
            expiry = expiry.replace(tzinfo=timezone.utc)
        if datetime.now(timezone.utc) >= expiry:
            return None
    return connection


def _api_headers(connection: dict) -> dict:
    return {
        "Authorization": f"Bearer {connection['access_token']}",
        "LinkedIn-Version": LINKEDIN_API_VERSION,
        "X-Restli-Protocol-Version": "2.0.0",
        "Content-Type": "application/json",
    }


async def _upload_media(connection: dict, media: dict) -> str:
    """Upload one image or PDF and return its URN. Nothing is visible on
    LinkedIn yet, so every failure here is a plain, safe-to-repeat one."""
    kind, field = ("documents", "document") if media["kind"] == "carousel" else ("images", "image")
    try:
        start = await asyncio.to_thread(
            requests.post, f"https://api.linkedin.com/rest/{kind}?action=initializeUpload",
            headers=_api_headers(connection), timeout=20,
            json={"initializeUploadRequest": {"owner": connection["linkedin_member_urn"]}})
        if start.status_code not in (200, 201):
            raise HTTPException(status_code=502, detail=f"LinkedIn refused the {field}: {start.text[:300]}")
        value = start.json()["value"]
        sent = await asyncio.to_thread(
            requests.put, value["uploadUrl"], data=media["data"], timeout=60,
            headers={"Authorization": f"Bearer {connection['access_token']}"})
        if sent.status_code not in (200, 201):
            raise HTTPException(status_code=502, detail=f"The {field} upload to LinkedIn failed ({sent.status_code})")
        return value[field]
    except (requests.RequestException, KeyError, ValueError) as e:
        logger.error(f"LinkedIn {field} upload failed: {type(e).__name__}")
        raise HTTPException(status_code=502, detail=f"The {field} upload to LinkedIn failed. Nothing was posted.")


async def publish_linkedin_post(user_id: str, text: str, link: Optional[str] = None, media: Optional[dict] = None, account: Optional[str] = None) -> str:
    """Publish a post to one of the user's personal LinkedIn profiles, with an optional
    link or media ({"kind": "image"|"carousel", "data": bytes, "title": str}).
    Raises HTTPException on any failure — callers decide how to surface that
    (e.g. store publish_error on a Content Calendar entry)."""
    connection = await get_valid_linkedin_credentials(user_id, account)
    if not connection:
        raise HTTPException(status_code=400, detail="LinkedIn account not connected or needs reconnecting")

    author_urn = connection["linkedin_member_urn"]
    body = {
        "author": author_urn,
        "commentary": escape_commentary(text),
        "visibility": "PUBLIC",
        "distribution": {"feedDistribution": "MAIN_FEED", "targetEntities": [], "thirdPartyDistributionChannels": []},
        "lifecycleState": "PUBLISHED",
        "isReshareDisabledByAuthor": False,
    }
    if link:
        body["content"] = {"article": {"source": link}}
    if media:
        title = (media.get("title") or "Post")[:200]
        urn = await _upload_media(connection, media)
        body["content"] = {"media": {"id": urn, **({"title": title} if media["kind"] == "carousel" else {"altText": title})}}
        await asyncio.sleep(MEDIA_WAIT)

    try:
        # LinkedIn needs a moment to process an upload, and our permission can't
        # read its progress. A 400/422 means nothing was posted, so ask again.
        for attempt in range(3 if media else 1):
            if attempt:
                await asyncio.sleep(MEDIA_WAIT * 2)
            # requests is blocking: keep it off the event loop.
            resp = await asyncio.to_thread(
                requests.post, "https://api.linkedin.com/rest/posts",
                headers=_api_headers(connection), json=body, timeout=20)
            if resp.status_code not in (400, 422):
                break
    except requests.RequestException as e:
        logger.error(f"LinkedIn publish: no answer for user {user_id}: {type(e).__name__}")
        raise LinkedInUncertainError(status_code=504, detail="LinkedIn did not answer. Check your profile before posting again.")
    if resp.status_code >= 500:
        logger.error(f"LinkedIn publish: {resp.status_code} for user {user_id}: {resp.text[:300]}")
        raise LinkedInUncertainError(status_code=504, detail=f"LinkedIn had an error ({resp.status_code}). Check your profile before posting again.")
    if resp.status_code not in (200, 201):
        logger.error(f"LinkedIn publish failed for user {user_id}: {resp.status_code} {resp.text}")
        raise HTTPException(status_code=502, detail=f"LinkedIn publish failed: {resp.text[:300]}")

    # LinkedIn returns the new post's URN in the x-restli-id / x-linkedin-id header.
    return resp.headers.get("x-restli-id") or resp.headers.get("x-linkedin-id") or ""


# ============== OAUTH ROUTES ==============

@linkedin_router.get("/connect")
async def start_oauth(request: Request, return_to: str = "dashboard"):
    import ai_agents_routes as agents
    project = request.headers.get("x-social-project")
    if project or return_to == "my-ai-agents":
        user_id = (await agents._member(request, admin=True))["user_id"]
    else:
        from server import get_current_user
        user_id = (await get_current_user(request)).user_id

    if not LINKEDIN_CLIENT_ID or not LINKEDIN_CLIENT_SECRET:
        raise HTTPException(status_code=500, detail="LinkedIn is not configured")

    # One-time random state: ties the callback to the person who started it, so
    # nobody can attach their LinkedIn to someone else's account.
    state = secrets.token_urlsafe(32)
    await db.linkedin_oauth_states.insert_one({
        "state": state,
        "user_id": user_id,
        "project_id": project or None,
        "return_to": return_to if return_to in RETURN_PATHS else "dashboard",
        "created_at": datetime.now(timezone.utc),
    })

    auth_url = (
        "https://www.linkedin.com/oauth/v2/authorization"
        f"?client_id={LINKEDIN_CLIENT_ID}"
        f"&redirect_uri={LINKEDIN_REDIRECT_URI}"
        f"&response_type=code"
        f"&scope={'%20'.join(SCOPES)}"
        f"&state={state}"
    )
    return {"authorization_url": auth_url}


@linkedin_router.get("/callback")
async def oauth_callback(code: str = None, state: str = None, error: str = None):
    from ai_projects import back_to
    pending = await db.linkedin_oauth_states.find_one_and_delete({"state": state}) if state else None
    in_project = bool((pending or {}).get("project_id"))
    back = FRONTEND_URL + (back_to(pending) if in_project else RETURN_PATHS.get((pending or {}).get("return_to"), "/dashboard") + "?")
    if error:
        logger.error(f"LinkedIn OAuth error: {error[:100]}")
        return RedirectResponse(f"{back}linkedin_error=denied")
    if not code:
        return RedirectResponse(f"{back}linkedin_error=no_code")
    if not pending or _aware(pending["created_at"]) < datetime.now(timezone.utc) - OAUTH_STATE_TTL:
        return RedirectResponse(f"{back}linkedin_error=invalid_state")
    user_id = pending["user_id"]

    try:
        token_resp = requests.post(
            "https://www.linkedin.com/oauth/v2/accessToken",
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": LINKEDIN_REDIRECT_URI,
                "client_id": LINKEDIN_CLIENT_ID,
                "client_secret": LINKEDIN_CLIENT_SECRET,
            },
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            timeout=20,
        )
        if token_resp.status_code != 200:
            logger.error(f"LinkedIn token exchange failed: {token_resp.text}")
            return RedirectResponse(f"{back}linkedin_error=token_exchange_failed")

        tokens = token_resp.json()
        access_token = tokens.get("access_token")
        expires_in = tokens.get("expires_in", 60 * 24 * 3600)

        userinfo_resp = requests.get(
            "https://api.linkedin.com/v2/userinfo",
            headers={"Authorization": f"Bearer {access_token}"},
            timeout=20,
        )
        member_urn, linkedin_name = None, "LinkedIn User"
        if userinfo_resp.status_code == 200:
            info = userinfo_resp.json()
            member_urn = f"urn:li:person:{info['sub']}" if info.get("sub") else None
            linkedin_name = info.get("name") or linkedin_name

        if not member_urn:
            logger.error(f"LinkedIn userinfo lookup failed: {userinfo_resp.text}")
            return RedirectResponse(f"{back}linkedin_error=userinfo_failed")

        connection_doc = {
            "linkedin_name": linkedin_name,
            "access_token": access_token,
            "token_expiry": datetime.now(timezone.utc) + timedelta(seconds=expires_in),
            "connected_at": datetime.now(timezone.utc),
            "is_active": True,
            "expiry_warned": False,
        }
        account = await _store_account(pending, member_urn, connection_doc)
        logger.info(f"LinkedIn connected for user {user_id} ({linkedin_name})")
        return RedirectResponse(f"{back}linkedin_connected=true&account={account}")
    except Exception as e:
        logger.error(f"LinkedIn OAuth callback error: {e}")
        return RedirectResponse(f"{back}linkedin_error=callback_failed")


async def _store_account(pending: dict, urn: str, doc: dict) -> str:
    """Save the sign-in and return the account's id. Other accounts of a Super Admin stay connected."""
    import ai_agents_routes as agents
    from ai_projects import add_new
    tokens, user_id, li_id = db.linkedin_oauth_tokens, pending["user_id"], agents.linkedin_id(urn)
    boss = agents.is_super_admin(await db.users.find_one({"user_id": user_id}) or {})
    for_agents = bool(pending.get("project_id")) or pending.get("return_to") == "my-ai-agents"
    others = {"user_id": user_id, "linkedin_member_urn": {"$ne": urn}}
    first = not await tokens.find_one({"user_id": user_id, "is_active": True})
    # An account connected for a client must never become the one Operations posts to.
    main = not for_agents or (not pending.get("project_id") and not await tokens.find_one({**others, "is_active": True, "main": {"$ne": False}}))
    start = {**agents.DEFAULTS["linkedin"], "added_at": datetime.now(timezone.utc)}  # a new one starts in test mode
    if boss and first and not pending.get("project_id"):  # what was set up before anything was connected
        old = await agents.get_settings()
        start.update({k: old[k] for k in ("post_times", "content_plan") if old.get(k)})
    if main:
        await tokens.update_many(others, {"$set": {"main": False} if boss else {"main": False, "is_active": False, "access_token": ""}})
    await tokens.update_one({"user_id": user_id, "linkedin_member_urn": urn}, {
        "$set": {**doc, "li_id": li_id, **({"main": True} if main else {})},
        "$setOnInsert": {**start, **({} if main else {"main": False})}}, upsert=True)
    if boss and first and not pending.get("project_id"):
        await agents.claim_linkedin(li_id)
    await add_new(pending, "li_ids", [li_id])
    return li_id


@linkedin_router.get("/status")
async def get_connection_status(request: Request):
    from server import get_current_user
    user = await get_current_user(request)
    connection = await get_linkedin_connection(user.user_id)
    if connection:
        return {
            "connected": True,
            "linkedin_name": connection.get("linkedin_name"),
            "connected_at": connection.get("connected_at"),
            "token_expiry": connection.get("token_expiry"),
        }
    return {"connected": False}


@linkedin_router.post("/disconnect")
async def disconnect_linkedin(request: Request, account: str = ""):
    """One account of the agents, or without `account` the person's own main one."""
    if account or request.headers.get("x-social-project"):
        import ai_agents_routes as agents
        user_id = (await agents._member(request, admin=True))["user_id"]
        which = {"li_id": (await agents.pick("linkedin", user_id, account))["ig_id"]}
    else:
        from server import get_current_user
        user_id, which = (await get_current_user(request)).user_id, {"main": {"$ne": False}}
    await db.linkedin_oauth_tokens.update_one(
        {"user_id": user_id, **which}, {"$set": {"is_active": False, "access_token": ""}}
    )
    return {"message": "LinkedIn disconnected"}


@linkedin_router.post("/publish")
async def publish_now(payload: LinkedInPublishRequest, request: Request):
    """Manual "Publish Now" — posts as the CURRENT user's connected LinkedIn
    account. First slice: no scheduler, this is a synchronous call."""
    from server import get_current_user
    user = await get_current_user(request)
    post_urn = await publish_linkedin_post(user.user_id, payload.text, payload.link)
    return {"published": True, "linkedin_post_urn": post_urn}

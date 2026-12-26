"""
LinkedIn Integration Routes: personal-profile OAuth connect + a manual
"Publish Now" call. Scheduled posting lives in backend/ai_agents_routes.py
(My AI Agents), which publishes through publish_linkedin_post below.

Tokens are kept in `linkedin_oauth_tokens`, NOT `linkedin_connections`: that
collection is the LinkedIn page's contact list, which any signed-in user can
list and "delete all".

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


async def get_linkedin_connection(user_id: str):
    return await db.linkedin_oauth_tokens.find_one(
        {"user_id": user_id, "is_active": True}, {"_id": 0}
    )


async def get_valid_linkedin_credentials(user_id: str):
    """No refresh path (see module docstring) — returns None past expiry,
    forcing the caller to prompt reconnect rather than silently failing."""
    connection = await get_linkedin_connection(user_id)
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


async def publish_linkedin_post(user_id: str, text: str, link: Optional[str] = None, media: Optional[dict] = None) -> str:
    """Publish a post to the user's personal LinkedIn profile, with an optional
    link or media ({"kind": "image"|"carousel", "data": bytes, "title": str}).
    Raises HTTPException on any failure — callers decide how to surface that
    (e.g. store publish_error on a Content Calendar entry)."""
    connection = await get_valid_linkedin_credentials(user_id)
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
    from server import get_current_user
    user = await get_current_user(request)

    if not LINKEDIN_CLIENT_ID or not LINKEDIN_CLIENT_SECRET:
        raise HTTPException(status_code=500, detail="LinkedIn is not configured")

    # One-time random state: ties the callback to the person who started it, so
    # nobody can attach their LinkedIn to someone else's account.
    state = secrets.token_urlsafe(32)
    await db.linkedin_oauth_states.insert_one({
        "state": state,
        "user_id": user.user_id,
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
    pending = await db.linkedin_oauth_states.find_one_and_delete({"state": state}) if state else None
    back = FRONTEND_URL + RETURN_PATHS.get((pending or {}).get("return_to"), "/dashboard")
    if error:
        logger.error(f"LinkedIn OAuth error: {error[:100]}")
        return RedirectResponse(f"{back}?linkedin_error=denied")
    if not code:
        return RedirectResponse(f"{back}?linkedin_error=no_code")
    if not pending or _aware(pending["created_at"]) < datetime.now(timezone.utc) - OAUTH_STATE_TTL:
        return RedirectResponse(f"{back}?linkedin_error=invalid_state")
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
            return RedirectResponse(f"{back}?linkedin_error=token_exchange_failed")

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
            member_urn = f"urn:li:person:{info.get('sub')}"
            linkedin_name = info.get("name") or linkedin_name

        if not member_urn:
            logger.error(f"LinkedIn userinfo lookup failed: {userinfo_resp.text}")
            return RedirectResponse(f"{back}?linkedin_error=userinfo_failed")

        connection_doc = {
            "user_id": user_id,
            "linkedin_member_urn": member_urn,
            "linkedin_name": linkedin_name,
            "access_token": access_token,
            "token_expiry": datetime.now(timezone.utc) + timedelta(seconds=expires_in),
            "connected_at": datetime.now(timezone.utc),
            "is_active": True,
        }
        await db.linkedin_oauth_tokens.update_one(
            {"user_id": user_id}, {"$set": connection_doc}, upsert=True
        )
        logger.info(f"LinkedIn connected for user {user_id} ({linkedin_name})")
        return RedirectResponse(f"{back}?linkedin_connected=true")
    except Exception as e:
        logger.error(f"LinkedIn OAuth callback error: {e}")
        return RedirectResponse(f"{back}?linkedin_error=callback_failed")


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
async def disconnect_linkedin(request: Request):
    from server import get_current_user
    user = await get_current_user(request)
    await db.linkedin_oauth_tokens.update_one(
        {"user_id": user.user_id}, {"$set": {"is_active": False}}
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

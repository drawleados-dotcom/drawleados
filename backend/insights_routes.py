"""
Settings -> Integrations -> Website Insights.

Connects the OS to the Insights API of drawlead.com (articles and demo pages).
A super admin pastes the API key made in the website's Admin -> API keys; it is
checked with the website first and saved in db.system_settings, so nobody has to
edit .env. DRAWLEAD_INSIGHTS_KEY in the environment is used when none is saved.
The key never goes back to the browser, only its last characters.

Other modules call the API with `await insights_api("GET", "/insights")`.
"""
import os
import re
from datetime import datetime, timezone
from typing import Any, Optional

import httpx
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

insights_router = APIRouter(prefix="/website-insights", tags=["website-insights"])
db = None

SETTINGS_KEY = "website_insights"


def init_insights_db(database):
    global db
    db = database


def _api_base() -> str:
    # Set by the server only, never by a request: the key is sent to this address.
    return (os.environ.get("DRAWLEAD_INSIGHTS_API") or "https://drawlead.com/api/v1").rstrip("/")


async def _require_super_admin(request: Request) -> dict:
    session_token = request.cookies.get("session_token") or (
        (request.headers.get("Authorization") or "").replace("Bearer ", "").strip() or None
    )
    if not session_token:
        raise HTTPException(status_code=401, detail="Not authenticated")
    session = await db.user_sessions.find_one({"session_token": session_token}, {"_id": 0})
    if not session:
        raise HTTPException(status_code=401, detail="Invalid session")
    expires = session.get("expires_at")
    if isinstance(expires, str):
        expires = datetime.fromisoformat(expires.replace("Z", "+00:00"))
    if expires is not None:
        if expires.tzinfo is None:
            expires = expires.replace(tzinfo=timezone.utc)
        if expires < datetime.now(timezone.utc):
            raise HTTPException(status_code=401, detail="Session expired")
    user = await db.users.find_one({"user_id": session["user_id"]}, {"_id": 0, "password_hash": 0})
    if not user:
        raise HTTPException(status_code=401, detail="User not found")
    if user.get("role") != "super_admin":
        raise HTTPException(status_code=403, detail="Super Admin access required")
    return user


async def _saved() -> dict:
    return await db.system_settings.find_one({"key": SETTINGS_KEY}, {"_id": 0}) or {}


async def _current_key() -> tuple[str, str]:
    """(key, where it comes from: app / env / none)."""
    key = (await _saved()).get("api_key") or ""
    if key:
        return key, "app"
    key = (os.environ.get("DRAWLEAD_INSIGHTS_KEY") or "").strip()
    return key, "env" if key else "none"


async def _call(key: str, method: str, path: str, **kwargs) -> Any:
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            res = await client.request(method, _api_base() + path, headers={"Authorization": f"Bearer {key}"}, **kwargs)
    except httpx.HTTPError:
        raise HTTPException(status_code=502, detail="Could not reach drawlead.com. Try again in a minute.")
    try:
        data = res.json()
    except ValueError:
        data = None
    if res.is_success and data is not None:
        return data
    error = data.get("error") if isinstance(data, dict) else None
    message = error.get("message") if isinstance(error, dict) else None
    # The website's 401 means its key is wrong, not that this user is logged out:
    # passing it on as 401 would sign them out of the OS.
    status = res.status_code if res.status_code in (400, 403, 404, 409, 413, 415, 422, 429) else 502
    if res.status_code == 401:
        status = 400
    raise HTTPException(status_code=status, detail=message or f"drawlead.com answered with an error ({res.status_code}).")


async def insights_api(method: str, path: str, **kwargs) -> Any:
    """Call the website's Insights API with the connected key."""
    key, _ = await _current_key()
    if not key:
        raise HTTPException(status_code=400, detail="Connect Website Insights in Settings → Integrations first.")
    return await _call(key, method, path, **kwargs)


class ConnectPayload(BaseModel):
    api_key: str = Field(max_length=300)


async def _status(ping: Optional[dict] = None) -> dict:
    key, source = await _current_key()
    saved = await _saved() if source == "app" else {}
    ping = ping or {}
    return {
        "connected": bool(key),
        "source": source,
        "key_hint": f"dl_live_…{key[-4:]}" if key else "",
        "key_name": ping.get("key_name") or saved.get("key_name") or "",
        "scopes": ping.get("scopes") or saved.get("scopes") or [],
        "updated_at": saved.get("updated_at"),
    }


@insights_router.get("/connection")
async def get_connection(request: Request):
    await _require_super_admin(request)
    return await _status()


@insights_router.put("/connection")
async def connect(payload: ConnectPayload, request: Request):
    """Checks the key with the website, then saves it. A key that fails is not saved."""
    user = await _require_super_admin(request)
    key = payload.api_key.strip()
    if not re.fullmatch(r"dl_live_[0-9a-f]{48}", key):
        raise HTTPException(status_code=400, detail="This is not a complete Insights API key. It starts with dl_live_ and is 56 characters long.")
    ping = await _call(key, "GET", "/ping")
    await db.system_settings.update_one(
        {"key": SETTINGS_KEY},
        {"$set": {
            "api_key": key, "key_name": ping.get("key_name", ""), "scopes": ping.get("scopes", []),
            "updated_at": datetime.now(timezone.utc).isoformat(), "updated_by": user["user_id"],
        }},
        upsert=True,
    )
    return await _status(ping)


@insights_router.post("/connection/test")
async def test_connection(request: Request):
    await _require_super_admin(request)
    return await _status(await insights_api("GET", "/ping"))


@insights_router.delete("/connection")
async def disconnect(request: Request):
    """Forgets the saved key. It still works elsewhere until it is revoked on the website."""
    await _require_super_admin(request)
    await db.system_settings.delete_one({"key": SETTINGS_KEY})
    return await _status()

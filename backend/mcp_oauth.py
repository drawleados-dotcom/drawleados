"""
OAuth 2.1 authorization server for the Drawlead MCP endpoint.

MCP clients that only speak OAuth (e.g. ChatGPT custom connectors) need the
server to BE an OAuth authorization server: discovery metadata, dynamic client
registration, an authorization endpoint (where the user logs into Drawlead), a
token endpoint (authorization_code + PKCE, and refresh_token), and bearer access
tokens the MCP endpoint can validate. This module adds all of that to the
existing FastAPI app. Access tokens are signed JWTs (HS256) carrying the user_id,
so the MCP endpoint validates them statelessly and then scopes tools by the
user's portal role (same as the per-user token path).

Spec: MCP 2025-06-18 authorization (OAuth 2.1, RFC 8414 / RFC 9728 / RFC 7591,
PKCE S256, RFC 8707 resource indicators).

Discovery lives at the site root (…/.well-known/…), which nginx must proxy to the
backend; the interactive + token endpoints live under /api/mcp/oauth/.
"""
from fastapi import APIRouter, Request, Form, HTTPException
from fastapi.responses import JSONResponse, RedirectResponse, HTMLResponse
from datetime import datetime, timezone, timedelta
from urllib.parse import urlencode
import secrets
import hashlib
import base64
import json
import time

import jwt
import bcrypt

ISSUER = "https://os.drawlead.com"
RESOURCE = "https://os.drawlead.com/api/mcp"      # canonical MCP resource URI (RFC 8707)
AUTH_PATH = "/api/mcp/oauth/authorize"
TOKEN_PATH = "/api/mcp/oauth/token"
REGISTER_PATH = "/api/mcp/oauth/register"
ACCESS_TTL = 3600                                  # 1 hour access tokens
REFRESH_TTL = 30 * 24 * 3600                       # 30 day refresh tokens
CODE_TTL = 300                                     # 5 min auth codes
SETTINGS_KEY = "mcp_oauth"

db = None
_secret = None


async def _jwt_secret() -> str:
    """A stable HS256 signing secret, generated once and kept in db.settings."""
    global _secret
    if _secret:
        return _secret
    doc = await db.settings.find_one({"key": SETTINGS_KEY}, {"_id": 0})
    if doc and doc.get("jwt_secret"):
        _secret = doc["jwt_secret"]
        return _secret
    _secret = secrets.token_urlsafe(48)
    await db.settings.update_one(
        {"key": SETTINGS_KEY}, {"$set": {"key": SETTINGS_KEY, "jwt_secret": _secret,
                                         "created_at": datetime.now(timezone.utc)}}, upsert=True)
    return _secret


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _pkce_ok(verifier: str, challenge: str, method: str) -> bool:
    if (method or "plain") == "S256":
        digest = hashlib.sha256(verifier.encode()).digest()
        return secrets.compare_digest(_b64url(digest), challenge)
    return secrets.compare_digest(verifier, challenge)


# --------------------------------------------------------------------- token mint/verify
async def mint_access_token(user_id: str) -> str:
    now = int(time.time())
    payload = {
        "iss": ISSUER, "sub": user_id, "aud": RESOURCE,
        "iat": now, "exp": now + ACCESS_TTL, "scope": "mcp",
    }
    return jwt.encode(payload, await _jwt_secret(), algorithm="HS256")


async def verify_access_token(token: str) -> str | None:
    """Return the user_id if the JWT is a valid, unexpired access token for us."""
    try:
        payload = jwt.decode(token, await _jwt_secret(), algorithms=["HS256"],
                             audience=RESOURCE, issuer=ISSUER)
        return payload.get("sub")
    except Exception:
        return None


def init_mcp_oauth(database):
    global db
    db = database


# --------------------------------------------------------------------- routes
def register_oauth_routes(app, api_router):
    """app: the root FastAPI app (for /.well-known/*). api_router: the /api router."""

    # ---- discovery (served at the site root; nginx proxies /.well-known/ to backend)
    @app.get("/.well-known/oauth-protected-resource")
    @app.get("/.well-known/oauth-protected-resource/api/mcp")
    async def protected_resource_metadata():
        return JSONResponse({
            "resource": RESOURCE,
            "authorization_servers": [ISSUER],
            "bearer_methods_supported": ["header"],
            "scopes_supported": ["mcp"],
        })

    @app.get("/.well-known/oauth-authorization-server")
    @app.get("/.well-known/oauth-authorization-server/api/mcp")
    async def authorization_server_metadata():
        return JSONResponse({
            "issuer": ISSUER,
            "authorization_endpoint": ISSUER + AUTH_PATH,
            "token_endpoint": ISSUER + TOKEN_PATH,
            "registration_endpoint": ISSUER + REGISTER_PATH,
            "response_types_supported": ["code"],
            "grant_types_supported": ["authorization_code", "refresh_token"],
            "code_challenge_methods_supported": ["S256"],
            "token_endpoint_auth_methods_supported": ["none"],
            "scopes_supported": ["mcp"],
        })

    # ---- dynamic client registration (RFC 7591)
    @api_router.post("/mcp/oauth/register")
    async def register_client(request: Request):
        try:
            body = await request.json()
        except Exception:
            body = {}
        redirect_uris = body.get("redirect_uris") or []
        if not isinstance(redirect_uris, list) or not redirect_uris:
            raise HTTPException(status_code=400, detail="redirect_uris required")
        client_id = "dlc_" + secrets.token_urlsafe(16)
        doc = {
            "client_id": client_id,
            "redirect_uris": redirect_uris,
            "client_name": body.get("client_name"),
            "token_endpoint_auth_method": "none",
            "created_at": datetime.now(timezone.utc),
        }
        await db.mcp_oauth_clients.insert_one(dict(doc))
        return JSONResponse({
            "client_id": client_id,
            "redirect_uris": redirect_uris,
            "token_endpoint_auth_method": "none",
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
        }, status_code=201)

    # ---- authorization endpoint: show a Drawlead login, then issue a code
    @api_router.get("/mcp/oauth/authorize")
    async def authorize_form(request: Request):
        p = request.query_params
        client_id = p.get("client_id", "")
        redirect_uri = p.get("redirect_uri", "")
        state = p.get("state", "")
        code_challenge = p.get("code_challenge", "")
        code_challenge_method = p.get("code_challenge_method", "S256")
        resource = p.get("resource", RESOURCE)

        client = await db.mcp_oauth_clients.find_one({"client_id": client_id}, {"_id": 0})
        if not client or redirect_uri not in client.get("redirect_uris", []):
            return HTMLResponse("<h3>Invalid client or redirect_uri</h3>", status_code=400)

        return HTMLResponse(_login_page(client_id, redirect_uri, state,
                                        code_challenge, code_challenge_method, resource, error=""))

    @api_router.post("/mcp/oauth/authorize")
    async def authorize_submit(
        request: Request,
        email: str = Form(...), password: str = Form(...),
        client_id: str = Form(...), redirect_uri: str = Form(...), state: str = Form(""),
        code_challenge: str = Form(""), code_challenge_method: str = Form("S256"),
        resource: str = Form(RESOURCE),
    ):
        client = await db.mcp_oauth_clients.find_one({"client_id": client_id}, {"_id": 0})
        if not client or redirect_uri not in client.get("redirect_uris", []):
            return HTMLResponse("<h3>Invalid client or redirect_uri</h3>", status_code=400)

        user = await db.users.find_one(
            {"email": {"$regex": f"^{email}$", "$options": "i"}}, {"_id": 0})
        ok = bool(user and user.get("password_hash") and
                  bcrypt.checkpw(password.encode(), user["password_hash"].encode()))
        if ok and (user.get("is_active") is False or user.get("status") == "inactive"):
            ok = False
        if not ok:
            return HTMLResponse(_login_page(client_id, redirect_uri, state, code_challenge,
                                            code_challenge_method, resource,
                                            error="Invalid email or password"), status_code=401)

        code = "dlac_" + secrets.token_urlsafe(24)
        await db.mcp_oauth_codes.insert_one({
            "code": code,
            "user_id": user["user_id"],
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "code_challenge": code_challenge,
            "code_challenge_method": code_challenge_method,
            "resource": resource,
            "expires_at": datetime.now(timezone.utc) + timedelta(seconds=CODE_TTL),
            "created_at": datetime.now(timezone.utc),
        })
        qs = urlencode({"code": code, "state": state})
        sep = "&" if "?" in redirect_uri else "?"
        return RedirectResponse(f"{redirect_uri}{sep}{qs}", status_code=302)

    # ---- token endpoint: authorization_code + PKCE, and refresh_token
    @api_router.post("/mcp/oauth/token")
    async def token_endpoint(
        grant_type: str = Form(...),
        code: str = Form(""), redirect_uri: str = Form(""),
        client_id: str = Form(""), code_verifier: str = Form(""),
        refresh_token: str = Form(""), resource: str = Form(RESOURCE),
    ):
        if grant_type == "authorization_code":
            rec = await db.mcp_oauth_codes.find_one({"code": code}, {"_id": 0})
            if not rec:
                return _token_error("invalid_grant", "Unknown or used code")
            await db.mcp_oauth_codes.delete_one({"code": code})  # single use
            if rec["expires_at"].replace(tzinfo=timezone.utc) < datetime.now(timezone.utc):
                return _token_error("invalid_grant", "Code expired")
            if rec["redirect_uri"] != redirect_uri or (client_id and rec["client_id"] != client_id):
                return _token_error("invalid_grant", "redirect_uri / client mismatch")
            if rec.get("code_challenge"):
                if not _pkce_ok(code_verifier, rec["code_challenge"], rec.get("code_challenge_method", "S256")):
                    return _token_error("invalid_grant", "PKCE verification failed")
            user_id = rec["user_id"]

        elif grant_type == "refresh_token":
            rt = await db.mcp_oauth_refresh.find_one({"token": refresh_token}, {"_id": 0})
            if not rt or rt["expires_at"].replace(tzinfo=timezone.utc) < datetime.now(timezone.utc):
                return _token_error("invalid_grant", "Invalid or expired refresh token")
            await db.mcp_oauth_refresh.delete_one({"token": refresh_token})  # rotate
            user_id = rt["user_id"]
        else:
            return _token_error("unsupported_grant_type", grant_type)

        access = await mint_access_token(user_id)
        new_refresh = "dlrt_" + secrets.token_urlsafe(32)
        await db.mcp_oauth_refresh.insert_one({
            "token": new_refresh, "user_id": user_id,
            "expires_at": datetime.now(timezone.utc) + timedelta(seconds=REFRESH_TTL),
            "created_at": datetime.now(timezone.utc),
        })
        return JSONResponse({
            "access_token": access,
            "token_type": "Bearer",
            "expires_in": ACCESS_TTL,
            "refresh_token": new_refresh,
            "scope": "mcp",
        })


def _token_error(code: str, desc: str):
    return JSONResponse({"error": code, "error_description": desc}, status_code=400)


def _login_page(client_id, redirect_uri, state, challenge, method, resource, error):
    import html
    err_html = f'<p class="err">{html.escape(error)}</p>' if error else ""
    return f"""<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect to Drawlead OS</title>
<style>
  body {{ font-family: -apple-system, Segoe UI, Roboto, sans-serif; background:#09090b; color:#fafafa;
         display:flex; min-height:100vh; align-items:center; justify-content:center; margin:0; }}
  .card {{ background:#18181b; border:1px solid #27272a; border-radius:16px; padding:32px; width:360px; }}
  h1 {{ font-size:20px; margin:0 0 4px; }}
  p.sub {{ color:#a1a1aa; font-size:14px; margin:0 0 20px; }}
  label {{ display:block; font-size:12px; color:#a1a1aa; margin:14px 0 6px; }}
  input {{ width:100%; box-sizing:border-box; padding:10px 12px; border-radius:10px;
           border:1px solid #27272a; background:#09090b; color:#fafafa; font-size:14px; }}
  button {{ width:100%; margin-top:20px; padding:11px; border:0; border-radius:10px;
            background:#6366f1; color:#fff; font-size:15px; font-weight:600; cursor:pointer; }}
  .err {{ color:#ef4444; font-size:13px; margin:12px 0 0; }}
  .foot {{ color:#52525b; font-size:11px; margin-top:16px; text-align:center; }}
</style></head><body>
  <form class="card" method="post" action="{AUTH_PATH}">
    <h1>Connect to Drawlead OS</h1>
    <p class="sub">Sign in to let this app access what your role allows.</p>
    {err_html}
    <label>Email</label>
    <input name="email" type="email" autocomplete="username" required autofocus>
    <label>Password</label>
    <input name="password" type="password" autocomplete="current-password" required>
    <input type="hidden" name="client_id" value="{html.escape(client_id)}">
    <input type="hidden" name="redirect_uri" value="{html.escape(redirect_uri)}">
    <input type="hidden" name="state" value="{html.escape(state)}">
    <input type="hidden" name="code_challenge" value="{html.escape(challenge)}">
    <input type="hidden" name="code_challenge_method" value="{html.escape(method)}">
    <input type="hidden" name="resource" value="{html.escape(resource)}">
    <button type="submit">Sign in &amp; allow</button>
    <p class="foot">You only grant the access your Drawlead role already has.</p>
  </form>
</body></html>"""

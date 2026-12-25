"""
Drawlead MCP server — connect Drawlead OS to Claude Desktop, ChatGPT, or any MCP
client over HTTP, using your own Claude/ChatGPT subscription (no per-token API
billing). This server exposes Drawlead's data and actions as MCP tools.

PER-USER & ROLE-SCOPED. Every user (any role) generates their OWN token from
Profile → MCP. A request is identified by its token → the user → and the tools
it may call are limited to that user's portal access (access.py predicates):
a salesperson sees leads tools, finance sees finance tools, an admin sees all.
Writes are attributed to that user. So the MCP connection can never do more than
the person could do in the portal itself.

Transport: MCP "streamable HTTP" — one POST endpoint speaking JSON-RPC 2.0
(initialize / tools/list / tools/call). Auth: the per-user bearer token.

Connect (Claude Desktop → Settings → Connectors → Add custom connector, or the
equivalent in ChatGPT):
  URL:  https://os.drawlead.com/api/mcp
  Header: Authorization: Bearer <your token from Profile → MCP>
"""
from fastapi import APIRouter, Request, HTTPException
from fastapi.responses import JSONResponse
from datetime import datetime, timezone
import secrets
import json
import logging

import ai_engine
import mcp_oauth

mcp_router = APIRouter(prefix="/mcp", tags=["MCP"])
db = None

# 401s on the MCP endpoint point OAuth clients at the resource metadata (RFC 9728).
_WWW_AUTH = (
    'Bearer resource_metadata='
    '"https://os.drawlead.com/.well-known/oauth-protected-resource"'
)

PROTOCOL_VERSION = "2025-06-18"
SERVER_NAME = "drawlead-os"
SERVER_VERSION = "2.0.0"
PUBLIC_URL = "https://os.drawlead.com/api/mcp"


def init_mcp(database):
    global db
    db = database


# --------------------------------------------------------------------------- auth
async def _current_user(request: Request):
    """Portal session auth (cookie or Bearer session token) — for the token-admin
    endpoints the Profile tab calls."""
    from ai_routes import get_current_user
    return await get_current_user(request)


def _unauthorized(detail: str):
    # Include WWW-Authenticate so OAuth clients (ChatGPT) can discover how to sign in.
    return HTTPException(status_code=401, detail=detail, headers={"WWW-Authenticate": _WWW_AUTH})


async def _user_from_mcp_token(request: Request) -> dict:
    """Identify the connecting MCP client and return the user's full doc
    (role + module_access) so tools can be scoped. Accepts EITHER an OAuth 2.1
    access token (JWT, used by ChatGPT) OR a legacy per-user token (used by
    Claude Desktop's API-key connector)."""
    auth = request.headers.get("Authorization", "")
    presented = auth[7:].strip() if auth.startswith("Bearer ") else ""
    if not presented:
        raise _unauthorized("Missing MCP token")

    user_id = None
    # 1) OAuth access token (JWT)
    if presented.count(".") == 2:
        user_id = await mcp_oauth.verify_access_token(presented)
    # 2) legacy per-user token
    if not user_id:
        rec = await db.mcp_tokens.find_one({"token": presented, "enabled": {"$ne": False}}, {"_id": 0})
        if rec:
            user_id = rec["user_id"]
            await db.mcp_tokens.update_one(
                {"token": presented}, {"$set": {"last_used_at": datetime.now(timezone.utc)}})
    if not user_id:
        raise _unauthorized("Invalid MCP token")

    user = await db.users.find_one({"user_id": user_id}, {"_id": 0, "password_hash": 0})
    if not user or user.get("is_active") is False:
        raise _unauthorized("User is inactive")
    return user


# --------------------------------------------------------------------------- token admin (per-user)
@mcp_router.get("/token")
async def get_my_token(request: Request):
    """The current user's own MCP token + which tools their role unlocks."""
    user = await _current_user(request)
    rec = await db.mcp_tokens.find_one({"user_id": user["user_id"]}, {"_id": 0})
    schemas, _ = ai_engine.tools_for_user(user)
    return {
        "has_token": bool(rec and rec.get("token")),
        "token": rec.get("token") if rec else None,
        "enabled": (rec.get("enabled", True) if rec else False),
        "url": PUBLIC_URL,
        "allowed_tools": [s["name"] for s in schemas],
        "role": user.get("role"),
    }


@mcp_router.post("/token")
async def create_my_token(request: Request):
    """Generate (or regenerate) the current user's MCP token. Any role may create
    their own; it is scoped to their portal access."""
    user = await _current_user(request)
    token = "dlmcp_" + secrets.token_urlsafe(32)
    await db.mcp_tokens.update_one(
        {"user_id": user["user_id"]},
        {"$set": {
            "user_id": user["user_id"],
            "user_name": user.get("name"),
            "token": token,
            "enabled": True,
            "updated_at": datetime.now(timezone.utc),
        }},
        upsert=True,
    )
    schemas, _ = ai_engine.tools_for_user(user)
    return {"token": token, "url": PUBLIC_URL, "enabled": True,
            "allowed_tools": [s["name"] for s in schemas]}


@mcp_router.delete("/token")
async def revoke_my_token(request: Request):
    """Disable the current user's MCP token (connections refused until regenerated)."""
    user = await _current_user(request)
    await db.mcp_tokens.update_one(
        {"user_id": user["user_id"]}, {"$set": {"enabled": False, "updated_at": datetime.now(timezone.utc)}})
    return {"enabled": False}


# --------------------------------------------------------------------------- JSON-RPC
def _rpc_result(req_id, result):
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def _rpc_error(req_id, code, message):
    return {"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}}


async def _handle_rpc(method: str, params: dict, req_id, user: dict):
    schemas, handlers = ai_engine.tools_for_user(user)

    if method == "initialize":
        return _rpc_result(req_id, {
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": {"tools": {}},
            "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
            "instructions": (
                f"Drawlead OS — agency operating system. You are connected as {user.get('name')} "
                f"(role: {user.get('role')}); you can only see and change what this person can in the "
                "portal. Read tools answer questions; write tools change data and must be called once to "
                "preview, then again with confirm=true to apply — always show the preview and get a yes first."
            ),
        })

    if method in ("notifications/initialized", "notifications/cancelled", "ping"):
        return None

    if method == "tools/list":
        return _rpc_result(req_id, {"tools": schemas})

    if method == "tools/call":
        tool_name = params.get("name")
        tool_args = dict(params.get("arguments") or {})
        handler = handlers.get(tool_name)
        if not handler:
            # Either unknown, or not permitted for this user's role.
            if tool_name in ai_engine.MCP_TOOL_HANDLERS:
                return _rpc_result(req_id, {
                    "content": [{"type": "text", "text": json.dumps(
                        {"error": "Your role does not have access to this tool."})}],
                    "isError": True,
                })
            return _rpc_error(req_id, -32602, f"Unknown tool: {tool_name}")
        tool_args["_actor_id"] = user.get("user_id")
        tool_args["_actor_name"] = user.get("name")
        tool_args["_actor"] = user   # full user doc (role, designation, module_access) for scoping
        try:
            result = await handler(tool_args)
        except Exception as e:
            import traceback
            logging.getLogger("mcp").error("tool %s failed: %s\n%s", tool_name, e, traceback.format_exc())
            return _rpc_result(req_id, {
                "content": [{"type": "text", "text": json.dumps(
                    {"error": f"{type(e).__name__}: {e}"})}],
                "isError": True,
            })
        is_error = isinstance(result, dict) and "error" in result
        return _rpc_result(req_id, {
            "content": [{"type": "text", "text": json.dumps(result, default=str)}],
            "isError": is_error,
        })

    return _rpc_error(req_id, -32601, f"Method not found: {method}")


@mcp_router.post("")
@mcp_router.post("/")
async def mcp_endpoint(request: Request):
    """The MCP streamable-HTTP entrypoint. One JSON-RPC request (or a batch) per POST."""
    user = await _user_from_mcp_token(request)
    try:
        body = await request.json()
    except Exception:
        return JSONResponse(_rpc_error(None, -32700, "Parse error"), status_code=400)

    if isinstance(body, list):
        responses = []
        for msg in body:
            r = await _handle_rpc(msg.get("method"), msg.get("params") or {}, msg.get("id"), user)
            if r is not None:
                responses.append(r)
        return JSONResponse(responses or [])

    resp = await _handle_rpc(body.get("method"), body.get("params") or {}, body.get("id"), user)
    if resp is None:
        return JSONResponse({}, status_code=202)
    return JSONResponse(resp)

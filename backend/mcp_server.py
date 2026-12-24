"""
Drawlead MCP server — lets you connect Drawlead OS to Claude Desktop (or any MCP
client) over HTTP and ask it to read AND update your CRM using your own Claude
subscription. No per-token API billing: the model is Claude Desktop's, this
server just exposes Drawlead's data and actions as MCP tools.

Transport: MCP "streamable HTTP" — a single POST endpoint speaking JSON-RPC 2.0
(initialize / tools/list / tools/call). Auth: a bearer token stored in
db.settings; only a client that sends it may call tools. Read tools come from
ai_engine.TOOLS; write tools (ai_engine.WRITE_TOOLS) change data and each needs
a confirm=true second call, so nothing changes without an explicit go-ahead.

Connect in Claude Desktop → Settings → Connectors → Add custom connector:
  URL:  https://os.drawlead.com/api/mcp
  with the Authorization header "Bearer <token>" (token from /api/mcp/admin/token).
"""
from fastapi import APIRouter, Request, HTTPException
from fastapi.responses import JSONResponse
from datetime import datetime, timezone
import secrets
import json

import ai_engine

mcp_router = APIRouter(prefix="/mcp", tags=["MCP"])
db = None

MCP_SETTINGS_KEY = "mcp_server"      # db.settings doc: { token, enabled, created_at }
PROTOCOL_VERSION = "2025-06-18"
SERVER_NAME = "drawlead-os"
SERVER_VERSION = "1.0.0"


def init_mcp(database):
    global db
    db = database


# --------------------------------------------------------------------------- auth
async def _get_mcp_settings() -> dict:
    return await db.settings.find_one({"key": MCP_SETTINGS_KEY}, {"_id": 0}) or {}


async def _require_token(request: Request):
    """The MCP client must present the stored bearer token."""
    cfg = await _get_mcp_settings()
    token = (cfg.get("token") or "").strip()
    if not token or not cfg.get("enabled", True):
        raise HTTPException(status_code=503, detail="MCP server is not enabled")
    auth = request.headers.get("Authorization", "")
    presented = auth[7:].strip() if auth.startswith("Bearer ") else ""
    if not presented or not secrets.compare_digest(presented, token):
        raise HTTPException(status_code=401, detail="Invalid MCP token")
    # The actor whose name/id stamps any writes this session makes.
    return {
        "_actor_id": cfg.get("actor_user_id"),
        "_actor_name": cfg.get("actor_user_name") or "Claude (MCP)",
    }


# --------------------------------------------------------------------------- admin
async def _require_admin(request: Request):
    # Reuse the AI routes' session auth so this is gated the same way as the app.
    from ai_routes import get_current_user
    user = await get_current_user(request)
    if user.get("role") not in ("super_admin", "admin"):
        raise HTTPException(status_code=403, detail="Admin access required")
    return user


@mcp_router.get("/admin/token")
async def get_mcp_token(request: Request):
    """Admin: view the current MCP connection token and status (full token, so
    it can be pasted into Claude Desktop)."""
    user = await _require_admin(request)
    cfg = await _get_mcp_settings()
    return {
        "enabled": cfg.get("enabled", bool(cfg.get("token"))),
        "token": cfg.get("token"),
        "has_token": bool(cfg.get("token")),
        "url": "https://os.drawlead.com/api/mcp",
        "actor_user_name": cfg.get("actor_user_name") or user.get("name"),
    }


@mcp_router.post("/admin/token")
async def rotate_mcp_token(request: Request):
    """Admin: generate (or regenerate) the MCP token and enable the server.
    Writes made through MCP are attributed to the admin who generates it."""
    user = await _require_admin(request)
    token = "dlmcp_" + secrets.token_urlsafe(32)
    await db.settings.update_one(
        {"key": MCP_SETTINGS_KEY},
        {"$set": {
            "key": MCP_SETTINGS_KEY,
            "token": token,
            "enabled": True,
            "actor_user_id": user.get("user_id"),
            "actor_user_name": user.get("name"),
            "updated_at": datetime.now(timezone.utc),
        }},
        upsert=True,
    )
    return {"token": token, "url": "https://os.drawlead.com/api/mcp", "enabled": True}


@mcp_router.post("/admin/disable")
async def disable_mcp(request: Request):
    """Admin: turn the MCP server off (token kept, but all calls refused)."""
    await _require_admin(request)
    await db.settings.update_one(
        {"key": MCP_SETTINGS_KEY}, {"$set": {"enabled": False, "updated_at": datetime.now(timezone.utc)}}, upsert=True)
    return {"enabled": False}


# --------------------------------------------------------------------------- JSON-RPC
def _rpc_result(req_id, result):
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def _rpc_error(req_id, code, message):
    return {"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}}


async def _handle_rpc(method: str, params: dict, req_id, actor: dict):
    if method == "initialize":
        return _rpc_result(req_id, {
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": {"tools": {}},
            "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
            "instructions": (
                "Drawlead OS — agency operating system. Read tools cover leads/sales, projects & tasks, "
                "finance (invoices, expenses, summary), HR (attendance, leave, employees), clients and BNI. "
                "Write tools (update_lead_stage, add_lead_remark, create_lead, update_task_status, "
                "add_task_comment) change data: call once to preview, then again with confirm=true to apply. "
                "Always show the preview to the user and get a yes before confirming."
            ),
        })

    if method in ("notifications/initialized", "notifications/cancelled", "ping"):
        return None  # notifications / ping: no response body needed

    if method == "tools/list":
        return _rpc_result(req_id, {"tools": ai_engine.MCP_TOOL_SCHEMAS})

    if method == "tools/call":
        tool_name = params.get("name")
        tool_args = dict(params.get("arguments") or {})
        handler = ai_engine.MCP_TOOL_HANDLERS.get(tool_name)
        if not handler:
            return _rpc_error(req_id, -32602, f"Unknown tool: {tool_name}")
        # Stamp writes with the connecting admin's identity (not model-supplied).
        tool_args["_actor_id"] = actor.get("_actor_id")
        tool_args["_actor_name"] = actor.get("_actor_name")
        try:
            result = await handler(tool_args)
        except Exception as e:
            return _rpc_result(req_id, {
                "content": [{"type": "text", "text": json.dumps({"error": str(e)})}],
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
    actor = await _require_token(request)
    try:
        body = await request.json()
    except Exception:
        return JSONResponse(_rpc_error(None, -32700, "Parse error"), status_code=400)

    # Support a JSON-RPC batch (array) as well as a single object.
    if isinstance(body, list):
        responses = []
        for msg in body:
            r = await _handle_rpc(msg.get("method"), msg.get("params") or {}, msg.get("id"), actor)
            if r is not None:
                responses.append(r)
        return JSONResponse(responses or [])

    resp = await _handle_rpc(body.get("method"), body.get("params") or {}, body.get("id"), actor)
    if resp is None:
        return JSONResponse({}, status_code=202)  # notification: accepted, no body
    return JSONResponse(resp)

"""
Drawlead AI engine — our own chatbot on the official Anthropic SDK (replaces the
Emergent LLM wrapper). Resolves the API key (DB override → env), runs an agentic
tool-use loop against Claude, and exposes Drawlead's own data as read-only
"MCP-style" tools (leads/sales, projects/operations, finance) the model can call
during a chat.

The tools query the live collections (leads_v2 / lead_stages, projects, finance)
directly, so answers reflect current app data.
"""
import os
import json
import uuid
from datetime import datetime, timezone, timedelta

from anthropic import AsyncAnthropic

# Set by init_ai_engine() from server.py (shared Motor database handle).
_db = None

DEFAULT_MODEL = "claude-sonnet-5-5"
SETTINGS_KEY = "ai_assistant"          # doc in db.settings holding key/model overrides
MAX_TOOL_ROUNDS = 6                    # safety cap on the agent loop


def init_ai_engine(database):
    global _db
    _db = database


# --------------------------------------------------------------------------- key/model
async def _get_ai_settings() -> dict:
    """AI settings doc: { anthropic_api_key?, model? }. Stored in db.settings
    under key 'ai_assistant'. Admin can override the env key from the UI."""
    if _db is None:
        return {}
    doc = await _db.settings.find_one({"key": SETTINGS_KEY}, {"_id": 0}) or {}
    return doc


async def resolve_api_key() -> str | None:
    s = await _get_ai_settings()
    return (s.get("anthropic_api_key") or "").strip() or os.environ.get("ANTHROPIC_API_KEY")


async def resolve_model() -> str:
    s = await _get_ai_settings()
    return (s.get("model") or "").strip() or DEFAULT_MODEL


# --------------------------------------------------------------------------- tools
# Each tool: an Anthropic tool schema + an async handler(input_dict) -> JSON-able.
IST = timezone(timedelta(hours=5, minutes=30))


def _clean(doc: dict, keys: list[str]) -> dict:
    return {k: doc.get(k) for k in keys if doc.get(k) is not None}


async def _tool_search_leads(args: dict) -> dict:
    q = (args.get("query") or "").strip()
    stage = (args.get("stage") or "").strip()
    limit = min(int(args.get("limit") or 10), 25)
    mongo = {"is_deleted": {"$ne": True}}
    if q:
        mongo["$or"] = [
            {"name": {"$regex": q, "$options": "i"}},
            {"phone": {"$regex": q, "$options": "i"}},
            {"source": {"$regex": q, "$options": "i"}},
            {"industry": {"$regex": q, "$options": "i"}},
            {"location": {"$regex": q, "$options": "i"}},
        ]
    if stage:
        st = await _db.lead_stages.find_one({"name": {"$regex": f"^{stage}$", "$options": "i"}}, {"_id": 0})
        if st:
            mongo["stage_id"] = st["stage_id"]
    leads = await _db.leads_v2.find(mongo, {"_id": 0}).sort("created_at", -1).limit(limit).to_list(limit)
    stages = {s["stage_id"]: s["name"] for s in await _db.lead_stages.find({}, {"_id": 0}).to_list(200)}
    out = []
    for l in leads:
        row = _clean(l, ["name", "phone", "source", "industry", "location", "service", "lead_owner_name"])
        row["stage"] = stages.get(l.get("stage_id"), "Unknown")
        if l.get("deal_project_amount"):
            row["deal_amount"] = l.get("deal_project_amount")
        out.append(row)
    return {"count": len(out), "leads": out}


async def _tool_leads_pipeline_stats(args: dict) -> dict:
    stages = await _db.lead_stages.find({"is_deleted": {"$ne": True}}, {"_id": 0}).to_list(200)
    total = await _db.leads_v2.count_documents({"is_deleted": {"$ne": True}})
    breakdown = {}
    for s in stages:
        c = await _db.leads_v2.count_documents({"is_deleted": {"$ne": True}, "stage_id": s["stage_id"]})
        if c:
            breakdown[s["name"]] = c
    return {"total_leads": total, "by_stage": breakdown}


async def _tool_get_lead(args: dict) -> dict:
    name = (args.get("name") or "").strip()
    if not name:
        return {"error": "name is required"}
    lead = await _db.leads_v2.find_one(
        {"is_deleted": {"$ne": True}, "name": {"$regex": name, "$options": "i"}}, {"_id": 0})
    if not lead:
        return {"error": f"No lead found matching '{name}'"}
    stages = {s["stage_id"]: s["name"] for s in await _db.lead_stages.find({}, {"_id": 0}).to_list(200)}
    out = _clean(lead, ["name", "phone", "email", "source", "industry", "location", "service",
                        "lead_owner_name", "date_of_lead", "appointment_at", "followup_at",
                        "deal_project_amount", "deal_advance_amount", "deal_payment_date", "remarks"])
    out["stage"] = stages.get(lead.get("stage_id"), "Unknown")
    return out


async def _tool_list_projects(args: dict) -> dict:
    limit = min(int(args.get("limit") or 20), 50)
    projs = await _db.projects.find({"is_deleted": {"$ne": True}}, {"_id": 0}).sort("created_at", -1).limit(limit).to_list(limit)
    if not projs:  # fall back to the legacy collection name if present
        projs = await _db.notion_projects.find({}, {"_id": 0}).limit(limit).to_list(limit)
    out = [_clean(p, ["name", "status", "client", "client_name", "start_date", "end_date", "owner_name"]) for p in projs]
    return {"count": len(out), "projects": out}


async def _tool_finance_summary(args: dict) -> dict:
    # Invoice totals from the invoices collection (status + total_amount/paid_amount).
    base = {"is_deleted": {"$ne": True}}
    total = await _db.invoices.count_documents(base)
    pipeline = [
        {"$match": base},
        {"$group": {
            "_id": "$status",
            "count": {"$sum": 1},
            "billed": {"$sum": {"$ifNull": ["$total_amount", 0]}},
            "collected": {"$sum": {"$ifNull": ["$paid_amount", 0]}},
        }},
    ]
    by_status = {}
    total_billed = 0.0
    total_collected = 0.0
    async for r in _db.invoices.aggregate(pipeline):
        by_status[r["_id"] or "unknown"] = {
            "count": r["count"], "billed": round(r["billed"], 2), "collected": round(r["collected"], 2),
        }
        total_billed += r["billed"]
        total_collected += r["collected"]
    return {
        "invoices": total,
        "total_billed": round(total_billed, 2),
        "total_collected": round(total_collected, 2),
        "outstanding": round(total_billed - total_collected, 2),
        "by_status": by_status,
    }


# --------------------------------------------------------------------------- write tools
# These change data. They are exposed only to the MCP server (Claude Desktop),
# never to the in-app chat, and each requires confirm=true to actually commit —
# so a first call returns a preview the human approves before anything changes.
async def _resolve_lead(name: str) -> dict | None:
    name = (name or "").strip()
    if not name:
        return None
    return await _db.leads_v2.find_one(
        {"is_deleted": {"$ne": True}, "name": {"$regex": name, "$options": "i"}}, {"_id": 0})


async def _resolve_stage_id(stage_name: str) -> str | None:
    st = await _db.lead_stages.find_one(
        {"name": {"$regex": f"^{(stage_name or '').strip()}$", "$options": "i"}}, {"_id": 0})
    return st["stage_id"] if st else None


async def _tool_update_lead_stage(args: dict) -> dict:
    lead = await _resolve_lead(args.get("name"))
    if not lead:
        return {"error": f"No lead found matching '{args.get('name')}'"}
    stage_name = (args.get("stage") or "").strip()
    stage_id = await _resolve_stage_id(stage_name)
    if not stage_id:
        stages = [s["name"] for s in await _db.lead_stages.find({}, {"_id": 0, "name": 1}).to_list(200)]
        return {"error": f"No stage named '{stage_name}'", "available_stages": stages}
    stages_map = {s["stage_id"]: s["name"] for s in await _db.lead_stages.find({}, {"_id": 0}).to_list(200)}
    current = stages_map.get(lead.get("stage_id"), "Unknown")
    if not args.get("confirm"):
        return {"confirm_required": True,
                "action": f"Move lead '{lead['name']}' from '{current}' to '{stage_name}'",
                "note": "Call again with confirm=true to apply."}
    await _db.leads_v2.update_one(
        {"lead_id": lead["lead_id"]},
        {"$set": {"stage_id": stage_id, "updated_at": datetime.now(timezone.utc)}})
    return {"ok": True, "lead": lead["name"], "from": current, "to": stage_name}


async def _tool_add_lead_remark(args: dict) -> dict:
    lead = await _resolve_lead(args.get("name"))
    if not lead:
        return {"error": f"No lead found matching '{args.get('name')}'"}
    content = (args.get("content") or "").strip()
    if not content:
        return {"error": "content is required"}
    if not args.get("confirm"):
        return {"confirm_required": True,
                "action": f"Add remark to '{lead['name']}': {content[:120]}",
                "note": "Call again with confirm=true to apply."}
    await _db.lead_remarks.insert_one({
        "remark_id": f"rem_{uuid.uuid4().hex[:12]}",
        "lead_id": lead["lead_id"],
        "user_id": args.get("_actor_id"),
        "user_name": args.get("_actor_name") or "Claude (MCP)",
        "content": content,
        "created_at": datetime.now(timezone.utc),
    })
    return {"ok": True, "lead": lead["name"], "remark_added": content}


async def _tool_create_lead(args: dict) -> dict:
    name = (args.get("name") or "").strip()
    if not name:
        return {"error": "name is required"}
    phone = (args.get("phone") or "").strip()
    if not args.get("confirm"):
        return {"confirm_required": True,
                "action": f"Create new lead '{name}'" + (f" ({phone})" if phone else ""),
                "note": "Call again with confirm=true to apply."}
    stage_id = None
    if args.get("stage"):
        stage_id = await _resolve_stage_id(args["stage"])
    if not stage_id:  # default to the first stage by order
        first = await _db.lead_stages.find({"is_deleted": {"$ne": True}}, {"_id": 0}).sort("order", 1).to_list(1)
        stage_id = first[0]["stage_id"] if first else None
    lead_id = f"lead_{uuid.uuid4().hex[:12]}"
    await _db.leads_v2.insert_one({
        "lead_id": lead_id,
        "name": name,
        "phone": phone,
        "source": (args.get("source") or "").strip(),
        "industry": (args.get("industry") or "").strip(),
        "location": (args.get("location") or "").strip(),
        "service": (args.get("service") or "").strip(),
        "stage_id": stage_id,
        "lead_owner": args.get("_actor_id"),
        "created_by": args.get("_actor_id"),
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc),
        "is_deleted": False,
    })
    return {"ok": True, "created_lead": name, "lead_id": lead_id}


TOOLS = [
    {
        "name": "search_leads",
        "description": "Search the CRM leads by name, phone, source, industry or location, optionally filtered to a stage. Returns up to 25 matching leads with their stage.",
        "input_schema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Free-text to match name/phone/source/industry/location"},
                "stage": {"type": "string", "description": "Optional exact stage name to filter by, e.g. 'Appointment', 'Lost', 'Deal Closed'"},
                "limit": {"type": "integer", "description": "Max results (default 10, cap 25)"},
            },
        },
        "handler": _tool_search_leads,
    },
    {
        "name": "get_lead",
        "description": "Get the full details of a single lead by (partial) name: stage, owner, dates, deal amounts, remarks.",
        "input_schema": {
            "type": "object",
            "properties": {"name": {"type": "string", "description": "Lead name or part of it"}},
            "required": ["name"],
        },
        "handler": _tool_get_lead,
    },
    {
        "name": "leads_pipeline_stats",
        "description": "Get the total lead count and the breakdown of how many leads sit at each pipeline stage.",
        "input_schema": {"type": "object", "properties": {}},
        "handler": _tool_leads_pipeline_stats,
    },
    {
        "name": "list_projects",
        "description": "List operations projects with their status, client and dates.",
        "input_schema": {
            "type": "object",
            "properties": {"limit": {"type": "integer", "description": "Max projects (default 20, cap 50)"}},
        },
        "handler": _tool_list_projects,
    },
    {
        "name": "finance_summary",
        "description": "Get a finance summary: number of sales/invoice records, how many are pending vs paid, and amount totals by status.",
        "input_schema": {"type": "object", "properties": {}},
        "handler": _tool_finance_summary,
    },
]

# Write tools — only the MCP server (Claude Desktop) gets these. Each requires
# confirm=true on a second call before it changes anything.
WRITE_TOOLS = [
    {
        "name": "update_lead_stage",
        "description": "Move a lead to a different pipeline stage (e.g. 'Appointment', 'Lost', 'Deal Closed'). Call once to preview, then again with confirm=true to apply.",
        "input_schema": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "Lead name or part of it"},
                "stage": {"type": "string", "description": "Target stage name"},
                "confirm": {"type": "boolean", "description": "Set true to actually apply the change"},
            },
            "required": ["name", "stage"],
        },
        "handler": _tool_update_lead_stage,
    },
    {
        "name": "add_lead_remark",
        "description": "Add a note/remark to a lead. Call once to preview, then again with confirm=true to apply.",
        "input_schema": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "Lead name or part of it"},
                "content": {"type": "string", "description": "The remark text"},
                "confirm": {"type": "boolean", "description": "Set true to actually add it"},
            },
            "required": ["name", "content"],
        },
        "handler": _tool_add_lead_remark,
    },
    {
        "name": "create_lead",
        "description": "Create a new CRM lead. Call once to preview, then again with confirm=true to apply.",
        "input_schema": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "Lead / contact name"},
                "phone": {"type": "string"},
                "source": {"type": "string"},
                "industry": {"type": "string"},
                "location": {"type": "string"},
                "service": {"type": "string"},
                "stage": {"type": "string", "description": "Starting stage (defaults to the first stage)"},
                "confirm": {"type": "boolean", "description": "Set true to actually create it"},
            },
            "required": ["name"],
        },
        "handler": _tool_create_lead,
    },
]

# In-app chat: read-only tools only.
_TOOL_SCHEMAS = [{k: t[k] for k in ("name", "description", "input_schema")} for t in TOOLS]
_TOOL_HANDLERS = {t["name"]: t["handler"] for t in TOOLS}

# MCP (Claude Desktop): read + write tools.
ALL_TOOLS = TOOLS + WRITE_TOOLS
MCP_TOOL_SCHEMAS = [{k: t[k] for k in ("name", "description", "input_schema")} for t in ALL_TOOLS]
MCP_TOOL_HANDLERS = {t["name"]: t["handler"] for t in ALL_TOOLS}


# --------------------------------------------------------------------------- system prompt
def build_system_prompt(user: dict) -> str:
    now = datetime.now(IST).strftime("%d %b %Y, %I:%M %p IST")
    return f"""You are Drawlead AI, the built-in assistant for Drawlead OS — an agency/CRM operating system.

You are talking to {user.get('name', 'a user')} ({user.get('role', 'user')}). The current time is {now}.

You can call tools to read live data from Drawlead OS (leads/sales, projects, finance). ALWAYS use a tool to look up real figures or records rather than guessing — never invent lead names, counts or amounts. If a tool returns nothing, say so plainly.

Be concise, professional and action-oriented. Use ₹ for money. Format with short paragraphs or bullet points. When you reference specific leads/projects, use the real names the tools return. All tools are read-only; you cannot change data, so if asked to create/edit something, explain what the user should do in the app instead."""


# --------------------------------------------------------------------------- agent loop
async def run_chat(user: dict, history: list[dict], user_text: str) -> str:
    """Run one assistant turn with tool use. `history` is prior messages
    [{role, content}]; returns the assistant's final text."""
    api_key = await resolve_api_key()
    if not api_key:
        raise RuntimeError("AI is not configured — set an Anthropic API key in AI settings.")
    model = await resolve_model()
    client = AsyncAnthropic(api_key=api_key)

    # Anthropic messages: prior turns (text only) + the new user message.
    messages = []
    for m in history[-10:]:
        role = "assistant" if m.get("role") == "assistant" else "user"
        content = m.get("content") or ""
        if content:
            messages.append({"role": role, "content": content})
    messages.append({"role": "user", "content": user_text})

    system = build_system_prompt(user)

    for _ in range(MAX_TOOL_ROUNDS):
        resp = await client.messages.create(
            model=model,
            max_tokens=1500,
            system=system,
            tools=_TOOL_SCHEMAS,
            messages=messages,
        )
        if resp.stop_reason == "tool_use":
            # Append the assistant's tool-use turn, then run each tool and feed results back.
            messages.append({"role": "assistant", "content": resp.content})
            tool_results = []
            for block in resp.content:
                if block.type == "tool_use":
                    handler = _TOOL_HANDLERS.get(block.name)
                    try:
                        result = await handler(block.input or {}) if handler else {"error": "unknown tool"}
                    except Exception as e:  # tool failure shouldn't crash the chat
                        result = {"error": str(e)}
                    tool_results.append({
                        "type": "tool_result",
                        "tool_use_id": block.id,
                        "content": json.dumps(result, default=str),
                    })
            messages.append({"role": "user", "content": tool_results})
            continue
        # Final answer — collect text blocks.
        return "".join(b.text for b in resp.content if getattr(b, "type", None) == "text").strip() \
            or "I don't have a response for that."

    return "I wasn't able to finish that request — please try rephrasing."

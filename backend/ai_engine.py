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
import re
import json
import uuid
from datetime import datetime, timezone, timedelta

from anthropic import AsyncAnthropic

from ai_agents_routes import AGENT_TOOLS, is_super_admin
from ai_analytics import ANALYTICS_TOOLS
from ai_auto_reply import AUTO_REPLY_TOOLS
from ai_series import SERIES_TOOLS
from ai_comments import COMMENT_TOOLS
from ai_email import EMAIL_TOOLS
from ai_youtube import YOUTUBE_TOOLS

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
    q = await _project_scope_query(args.get("_actor") or {})
    projs = await _db.projects.find(q, {"_id": 0}).sort("created_at", -1).limit(limit).to_list(limit)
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


# --------------------------------------------------------------------------- more read tools
# These widen the model's read access to the rest of Drawlead OS: HR/attendance,
# tasks/projects, finance detail, clients and BNI. They clean the documents to
# readable fields and join user names where helpful.
async def _user_names() -> dict:
    return {u["user_id"]: u.get("name", "") for u in
            await _db.users.find({}, {"_id": 0, "user_id": 1, "name": 1}).to_list(1000)}


def _ymd(v):
    """A date/datetime/str rendered as YYYY-MM-DD for output."""
    if isinstance(v, datetime):
        return v.date().isoformat()
    return str(v) if v else None


async def _visible_tasks_query(user: dict) -> dict:
    """Tasks this user can see in the portal's My Tasks / Assign to Team tabs
    (mirrors `taskPasses` in OurTasksPage.js)."""
    uid = user.get("user_id")
    role = str(user.get("role") or "").lower().strip()
    desg_title = (user.get("designation") or "").strip()
    own = [{"assigned_to": uid}, {"created_by": uid}]
    if role == "super_admin":
        return {}
    if role == "admin" or "operation" in desg_title.lower():
        # Management tasks stay private to super admin + the people on them.
        return {"$or": own + [{"department": {"$ne": "management"}}]}
    depts = []
    if desg_title:
        desg = await _db.designations.find_one(
            {"title": {"$regex": f"^\\s*{re.escape(desg_title)}\\s*$", "$options": "i"}},
            {"_id": 0, "operations_departments": 1})
        depts = [d for d in ((desg or {}).get("operations_departments") or []) if d != "management"]
        if desg:
            own.append({"department": {"$in": depts + ["all"]}})
    return {"$or": own}


async def _tool_list_tasks(args: dict) -> dict:
    user = args.get("_actor") or {}
    limit = min(int(args.get("limit") or 20), 50)
    status = (args.get("status") or "").strip().lower()
    assignee = (args.get("assignee") or "").strip()
    query = (args.get("query") or "").strip()
    due = (args.get("due_date") or "").strip()
    names = await _user_names()

    conds = [{"is_deleted": {"$ne": True}}, await _visible_tasks_query(user)]
    if status in ("open", "todo", "incomplete"):
        conds.append({"status": {"$ne": "completed"}})
    elif status:
        conds.append({"status": _STATUS_MAP.get(status, status)})
    if assignee:
        if assignee.lower() in ("me", "myself", "mine"):
            ids = [user.get("user_id")]
        else:
            ids = [uid for uid, n in names.items() if assignee.lower() in (n or "").lower()] + [assignee]
        conds.append({"assigned_to": {"$in": ids}})
    if query:
        conds.append({"task_name": {"$regex": re.escape(query), "$options": "i"}})
    if due:
        conds.append({"due_date": due})

    tasks = await _db.our_tasks.find({"$and": conds}, {"_id": 0}).sort("created_at", -1).limit(limit).to_list(limit)
    out = []
    for t in tasks:
        row = _clean(t, ["task_id", "task_name", "type", "category", "project_name", "status",
                         "priority", "due_date", "due_time"])
        row["assigned_to"] = names.get(t.get("assigned_to"))
        row["created_by"] = names.get(t.get("created_by"))
        tt = t.get("time_tracking") or {}
        row["timer"] = tt.get("status") or "not_started"
        row["worked_minutes"] = int(tt.get("total_seconds") or 0) // 60
        if (t.get("approval_request") or {}).get("status"):
            row["approval"] = t["approval_request"]["status"]
        out.append(row)
    return {"count": len(out), "tasks": out}


async def _tool_attendance_report(args: dict) -> dict:
    """Attendance for a given day (default today, IST). Returns who was present,
    their clock-in/out and hours."""
    day = (args.get("date") or "").strip()
    if day:
        try:
            d0 = datetime.fromisoformat(day)
        except ValueError:
            return {"error": "date must be YYYY-MM-DD"}
    else:
        now = datetime.now(IST)
        d0 = datetime(now.year, now.month, now.day)
    d0 = d0.replace(tzinfo=timezone.utc)
    d1 = d0 + timedelta(days=1)
    names = await _user_names()
    recs = await _db.attendance.find(
        {"date": {"$gte": d0, "$lt": d1}}, {"_id": 0}).limit(500).to_list(500)
    present = []
    for r in recs:
        present.append({
            "name": r.get("user_name") or names.get(r.get("user_id"), r.get("user_id")),
            "clock_in": _ymd_time(r.get("clock_in")),
            "clock_out": _ymd_time(r.get("clock_out")),
            "hours": r.get("grand_total_hours") or r.get("hours"),
            "status": r.get("status") or r.get("approval_status"),
        })
    total_users = await _db.users.count_documents({"is_active": {"$ne": False}})
    return {"date": _ymd(d0), "present_count": len(present),
            "total_active_users": total_users, "records": present}


def _ymd_time(v):
    """A stored datetime (or ISO string) as 'YYYY-MM-DD HH:MM' IST. Mongo hands
    back naive datetimes that are UTC."""
    if isinstance(v, str) and len(v) >= 16:
        try:
            v = datetime.fromisoformat(v.replace("Z", "+00:00"))
        except ValueError:
            return v
    if isinstance(v, datetime):
        if v.tzinfo is None:
            v = v.replace(tzinfo=timezone.utc)
        return v.astimezone(IST).strftime("%Y-%m-%d %H:%M")
    return str(v) if v else None


async def _tool_list_leave_requests(args: dict) -> dict:
    limit = min(int(args.get("limit") or 20), 50)
    status = (args.get("status") or "").strip().lower()
    mongo = {}
    if status:
        mongo["approval_status"] = {"$regex": f"^{status}$", "$options": "i"}
    names = await _user_names()
    reqs = await _db.leave_requests.find(mongo, {"_id": 0}).sort("created_at", -1).limit(limit).to_list(limit)
    out = []
    for r in reqs:
        out.append({
            "name": r.get("user_name") or names.get(r.get("user_id"), r.get("user_id")),
            "type": r.get("leave_type") or r.get("type"),
            "from": _ymd(r.get("start_date") or r.get("from_date")),
            "to": _ymd(r.get("end_date") or r.get("to_date")),
            "days": r.get("days"),
            "reason": r.get("reason"),
            "status": r.get("approval_status") or r.get("status"),
        })
    return {"count": len(out), "leave_requests": out}


async def _tool_list_invoices(args: dict) -> dict:
    limit = min(int(args.get("limit") or 20), 50)
    status = (args.get("status") or "").strip().lower()
    client = (args.get("client") or "").strip()
    mongo = {"is_deleted": {"$ne": True}}
    if status:
        mongo["status"] = {"$regex": f"^{status}$", "$options": "i"}
    if client:
        mongo["$or"] = [
            {"client_name": {"$regex": client, "$options": "i"}},
            {"client": {"$regex": client, "$options": "i"}},
        ]
    invs = await _db.invoices.find(mongo, {"_id": 0}).sort("created_at", -1).limit(limit).to_list(limit)
    out = []
    for i in invs:
        out.append({
            "invoice_no": i.get("invoice_number") or i.get("invoice_no"),
            "client": i.get("client_name") or i.get("client"),
            "total": i.get("total_amount"),
            "paid": i.get("paid_amount"),
            "status": i.get("status"),
            "due": _ymd(i.get("due_date")),
        })
    return {"count": len(out), "invoices": out}


async def _tool_list_expenses(args: dict) -> dict:
    limit = min(int(args.get("limit") or 20), 50)
    exps = await _db.expense_entries.find({"is_deleted": {"$ne": True}}, {"_id": 0}).sort("created_at", -1).limit(limit).to_list(limit)
    out = [{
        "title": e.get("title") or e.get("description") or e.get("name"),
        "category": e.get("category") or e.get("category_name"),
        "amount": e.get("amount") or e.get("total_amount"),
        "date": _ymd(e.get("date") or e.get("expense_date")),
        "status": e.get("status") or e.get("payment_status"),
    } for e in exps]
    total = sum(float(e.get("amount") or 0) for e in out if isinstance(e.get("amount"), (int, float)))
    return {"count": len(out), "total_amount": round(total, 2), "expenses": out}


async def _tool_list_clients(args: dict) -> dict:
    limit = min(int(args.get("limit") or 25), 50)
    q = (args.get("query") or "").strip()
    mongo = {"is_deleted": {"$ne": True}}
    if q:
        mongo["name"] = {"$regex": q, "$options": "i"}
    clients = await _db.client_master.find(mongo, {"_id": 0}).sort("created_at", -1).limit(limit).to_list(limit)
    out = [_clean(c, ["name", "total_amount", "recurring", "active", "onboarding_date",
                      "onboarding_month", "onboarding_year"]) for c in clients]
    return {"count": len(out), "clients": out}


async def _tool_bni_summary(args: dict) -> dict:
    members = await _db.bni_members.count_documents({"is_deleted": {"$ne": True}})
    meetings = await _db.bni_weekly_meetings.find({}, {"_id": 0}).sort("created_at", -1).limit(5).to_list(5)
    recent = [{"date": _ymd(m.get("date") or m.get("meeting_date")),
               "present": m.get("present_count") or m.get("attendance")} for m in meetings]
    gives = await _db.bni_give_asks.count_documents({})
    return {"members": members, "give_asks": gives, "recent_meetings": recent}


async def _tool_list_employees(args: dict) -> dict:
    limit = min(int(args.get("limit") or 50), 100)
    q = (args.get("query") or "").strip()
    mongo = {"is_active": {"$ne": False}}
    if q:
        mongo["$or"] = [
            {"name": {"$regex": q, "$options": "i"}},
            {"email": {"$regex": q, "$options": "i"}},
            {"role": {"$regex": q, "$options": "i"}},
        ]
    users = await _db.users.find(mongo, {"_id": 0, "password_hash": 0}).limit(limit).to_list(limit)
    out = [_clean(u, ["user_id", "name", "email", "role", "designation", "department", "joining_date"]) for u in users]
    return {"count": len(out), "employees": out}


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


# Normalise whatever status word the model sends to the OS status strings.
_STATUS_MAP = {
    "done": "completed", "complete": "completed", "completed": "completed",
    "finish": "completed", "finished": "completed", "close": "completed", "closed": "completed",
    "true": "completed", "yes": "completed",
    "open": "pending", "pending": "pending", "todo": "pending", "to_do": "pending",
    "not started": "pending", "reopen": "pending",
    "in progress": "in_progress", "in_progress": "in_progress", "progress": "in_progress",
    "working": "in_progress", "start": "in_progress", "started": "in_progress",
    "hold": "on_hold", "on hold": "on_hold", "on_hold": "on_hold", "paused": "on_hold",
}


def _is_admin(user: dict) -> bool:
    return str((user or {}).get("role") or "").lower() in ("super_admin", "admin")


async def _resolve_task_for_user(ref: str, user: dict) -> tuple[dict | None, list[dict]]:
    """Find the task the user means (task_id or name), restricted to tasks they
    may act on: assigned to them, created by them, or any task for admins (the
    portal's own rule). Returns (task, candidates)."""
    ref = (ref or "").strip()
    if not ref:
        return None, []
    scope = {"is_deleted": {"$ne": True}}
    if not _is_admin(user):
        uid = user.get("user_id")
        scope["$or"] = [{"assigned_to": uid}, {"created_by": uid}]
    by_id = await _db.our_tasks.find_one({**scope, "task_id": ref}, {"_id": 0})
    if by_id:
        return by_id, [by_id]
    cands = await _db.our_tasks.find(
        {**scope, "task_name": {"$regex": re.escape(ref), "$options": "i"}},
        {"_id": 0}).sort("created_at", -1).limit(10).to_list(10)
    if len(cands) == 1:
        return cands[0], cands
    # Several hits: an exact name wins, then the only one still open.
    exact = [c for c in cands if (c.get("task_name") or "").strip().lower() == ref.lower()]
    for group in (exact, [c for c in (exact or cands) if c.get("status") != "completed"]):
        if len(group) == 1:
            return group[0], cands
    return None, cands


def _task_not_found(ref: str, cands: list[dict], user: dict) -> dict:
    if not cands:
        return {"error": f"No task matches '{ref}' among the tasks you can change "
                         "(assigned to you or created by you)."}
    return {"error": f"'{ref}' matches {len(cands)} tasks. Ask which one, then call again with its task_id.",
            "candidates": [_clean(c, ["task_id", "task_name", "status", "due_date", "project_name"])
                           for c in cands]}


def _preview(action: str) -> dict:
    return {"confirm_required": True, "action": action,
            "note": "Nothing changed yet. Show this to the user; after they agree, call again with confirm=true."}


async def _portal(fn, *a, user: dict) -> dict:
    """Run one of the portal's endpoint functions as this user. Its own rules,
    audit log, notifications and meeting sync all apply; a refusal comes back
    as a readable error."""
    from fastapi import HTTPException
    from internal_request import InternalRequest
    try:
        return {"result": await fn(*a, InternalRequest(user.get("user_id")))}
    except HTTPException as e:
        return {"error": str(e.detail)}


def _locked_reason(task: dict) -> str | None:
    st = (task.get("approval_request") or {}).get("status")
    if st == "pending":
        return "This task is waiting for approval, so it can't be changed until it is reviewed."
    if st == "approved":
        return "This task is already approved, so it can't be changed."
    return None


def _needs_panel(task: dict) -> str | None:
    if task.get("ad_field") or task.get("content_calendar_field"):
        return ("This is a Meta Ads / Content Calendar task. It is completed by submitting it "
                "from its own panel in the portal, not from here.")
    return None


async def _tool_update_task_status(args: dict) -> dict:
    import our_tasks_routes as R
    user = args.get("_actor") or {}
    task, cands = await _resolve_task_for_user(args.get("task"), user)
    if not task:
        return _task_not_found(args.get("task"), cands, user)
    new_status = _STATUS_MAP.get(str(args.get("status") or "").strip().lower())
    if not new_status:
        return {"error": f"Unknown status '{args.get('status')}'. Use completed, in_progress, pending or on_hold."}
    if _locked_reason(task):
        return {"error": _locked_reason(task)}
    if new_status == "completed":
        if _needs_panel(task):
            return {"error": _needs_panel(task)}
        # Same as the portal's Complete button: only a super admin completes
        # directly, everyone else's work goes to an approver.
        if str(user.get("role") or "").lower() != "super_admin":
            return {"error": "Your finished tasks go through approval. Use send_task_for_approval "
                             "with an approver (pm, operations, marketing_head or hr) and a work link."}
    label = new_status.replace("_", " ")
    if not args.get("confirm"):
        return _preview(f"Mark task '{task.get('task_name')}' as {label}")
    r = await _portal(R.update_task_status, task["task_id"], R.StatusUpdate(status=new_status), user=user)
    return r if "error" in r else {"ok": True, "task": task.get("task_name"), "status": label}


_APPROVERS = {"pm": "pm", "project manager": "pm", "operations": "operations", "operation": "operations",
              "ops": "operations", "marketing_head": "marketing_head", "marketing head": "marketing_head",
              "marketing": "marketing_head", "hr": "hr"}


async def _tool_send_task_for_approval(args: dict) -> dict:
    import our_tasks_routes as R
    user = args.get("_actor") or {}
    task, cands = await _resolve_task_for_user(args.get("task"), user)
    if not task:
        return _task_not_found(args.get("task"), cands, user)
    if task.get("status") == "completed":
        return {"error": "This task is already completed."}
    if _locked_reason(task) or _needs_panel(task):
        return {"error": _locked_reason(task) or _needs_panel(task)}
    approver = _APPROVERS.get(str(args.get("approver") or "").strip().lower())
    if not approver:
        return {"error": "Choose an approver: pm, operations, marketing_head or hr."}
    link = (args.get("work_link") or task.get("work_link") or "").strip()
    if not link:
        return {"error": "A work link is required to send for approval. Ask the user for it."}
    if not args.get("confirm"):
        return _preview(f"Send '{task.get('task_name')}' to {approver.replace('_', ' ')} for approval, work link {link}")
    r = await _portal(R.request_task_approval, task["task_id"], R.ApprovalRequestPayload(
        approver_role=approver, work_link=link, note=(args.get("note") or "").strip() or None), user=user)
    return r if "error" in r else {"ok": True, "task": task.get("task_name"), "sent_to": approver}


async def _tool_task_timer(args: dict) -> dict:
    import our_tasks_routes as R
    user = args.get("_actor") or {}
    task, cands = await _resolve_task_for_user(args.get("task"), user)
    if not task:
        return _task_not_found(args.get("task"), cands, user)
    action = str(args.get("action") or "").strip().lower()
    action = {"stop": "finish", "end": "finish", "begin": "start", "continue": "resume"}.get(action, action)
    if action not in ("start", "pause", "resume", "finish"):
        return {"error": "action must be start, pause, resume or finish"}
    if _locked_reason(task):
        return {"error": _locked_reason(task)}
    state = (task.get("time_tracking") or {}).get("status") or "not_started"
    allowed = {"start": ("not_started",), "pause": ("running",), "resume": ("paused",),
               "finish": ("running", "paused")}[action]
    if state not in allowed:
        return {"error": f"Can't {action} the timer: it is currently {state.replace('_', ' ')}."}
    if not args.get("confirm"):
        return _preview(f"{action.capitalize()} the timer on '{task.get('task_name')}'")
    r = await _portal(R.time_tracking_action, task["task_id"], R.TimeTrackingAction(action=action), user=user)
    if "error" in r:
        return r
    tt = (r["result"] or {}).get("time_tracking") or {}
    return {"ok": True, "task": task.get("task_name"), "timer": tt.get("status"),
            "worked_minutes": int(tt.get("total_seconds") or 0) // 60}


async def _tool_set_task_time(args: dict) -> dict:
    """Record worked time: a start plus an end or a duration, in IST."""
    import our_tasks_routes as R
    user = args.get("_actor") or {}
    task, cands = await _resolve_task_for_user(args.get("task"), user)
    if not task:
        return _task_not_found(args.get("task"), cands, user)
    if _locked_reason(task):
        return {"error": _locked_reason(task)}
    if len((task.get("time_tracking") or {}).get("sessions") or []) > 1:
        return {"error": "This task has several timer sessions. Edit its time in the portal so none are overwritten."}
    now = datetime.now(IST)
    day = (args.get("date") or "").strip() or now.date().isoformat()
    try:
        start = datetime.strptime(f"{day} {str(args.get('start_time') or '').strip()}", "%Y-%m-%d %H:%M").replace(tzinfo=IST)
        if args.get("end_time"):
            end = datetime.strptime(f"{day} {str(args['end_time']).strip()}", "%Y-%m-%d %H:%M").replace(tzinfo=IST)
        else:
            end = start + timedelta(minutes=int(args.get("duration_minutes") or 0))
    except (ValueError, TypeError):
        return {"error": "Give date as YYYY-MM-DD, start_time/end_time as 24h HH:MM, duration_minutes as a number."}
    if end <= start:
        return {"error": "Give an end_time after start_time, or a duration_minutes above 0."}
    if end > now + timedelta(minutes=1):
        return {"error": "Worked time can't end in the future. To plan a task, set due_date/due_time with edit_task."}
    mins = int((end - start).total_seconds() // 60)
    if not args.get("confirm"):
        return _preview(f"Set worked time on '{task.get('task_name')}' to {day} {start:%H:%M}-{end:%H:%M} ({mins} min)")
    r = await _portal(R.edit_time_tracking, task["task_id"], R.TimeEditPayload(
        start_time=start.astimezone(timezone.utc).isoformat(),
        end_time=end.astimezone(timezone.utc).isoformat(), date=day), user=user)
    return r if "error" in r else {"ok": True, "task": task.get("task_name"), "worked_minutes": mins}


def _bad_due(due_date: str, due_time: str) -> dict | None:
    try:
        if due_date:
            datetime.strptime(due_date, "%Y-%m-%d")
        if due_time:
            datetime.strptime(due_time, "%H:%M")
    except ValueError:
        return {"error": "due_date must be YYYY-MM-DD and due_time must be 24h HH:MM."}
    return None


def _edit_refusal(task: dict, user: dict) -> dict | None:
    """Portal pencil-edit rule: creator or admin, and not while in approval."""
    if not (_is_admin(user) or task.get("created_by") == user.get("user_id")):
        return {"error": "Only the person who created this task (or an admin) can edit or reassign it."}
    if _locked_reason(task):
        return {"error": _locked_reason(task)}
    return None


async def _tool_edit_task(args: dict) -> dict:
    import our_tasks_routes as R
    user = args.get("_actor") or {}
    task, cands = await _resolve_task_for_user(args.get("task"), user)
    if not task:
        return _task_not_found(args.get("task"), cands, user)
    refusal = _edit_refusal(task, user)
    if refusal:
        return refusal
    changes = {}
    for arg, field in (("new_name", "task_name"), ("description", "description"),
                       ("due_date", "due_date"), ("due_time", "due_time"),
                       ("category", "category"), ("work_link", "work_link")):
        v = str(args.get(arg) or "").strip()
        if v:
            changes[field] = v
    if args.get("priority"):
        p = _PRIORITY_WORDS.get(str(args["priority"]).strip().lower())
        if not p:
            return {"error": "priority must be low, medium or high"}
        changes["priority"] = p
    if not changes:
        return {"error": "Nothing to change. Give at least one field to update."}
    bad = _bad_due(changes.get("due_date", ""), changes.get("due_time", ""))
    if bad:
        return bad
    shown = ", ".join(f"{k.replace('_', ' ')}: {v}" for k, v in changes.items())
    if not args.get("confirm"):
        return _preview(f"Edit task '{task.get('task_name')}': {shown}")
    if changes.get("due_time"):
        changes["all_day"] = False
    r = await _portal(R.update_task, task["task_id"], R.TaskUpdate(**changes), user=user)
    return r if "error" in r else {"ok": True, "task": task.get("task_name"), "changed": changes}


async def _tool_add_task_comment(args: dict) -> dict:
    import our_tasks_routes as R
    user = args.get("_actor") or {}
    task, cands = await _resolve_task_for_user(args.get("task"), user)
    if not task:
        return _task_not_found(args.get("task"), cands, user)
    content = (args.get("content") or "").strip()
    if not content:
        return {"error": "content is required"}
    tname = task.get("task_name")
    if not args.get("confirm"):
        return _preview(f"Add comment to task '{tname}': {content[:120]}")
    now_iso = datetime.now(timezone.utc).isoformat()
    await _db.our_tasks.update_one(
        {"task_id": task["task_id"]},
        {"$push": {"comments": {
            "comment_id": f"cmt_{uuid.uuid4().hex[:12]}",
            "by": user.get("user_id"), "by_name": user.get("name"),
            "content": content, "at": now_iso}},
         "$set": {"updated_at": now_iso}})
    # Our Tasks has no comment list; the timeline is where this can be read.
    from types import SimpleNamespace
    await R._log_task_event(task["task_id"], "commented",
                            SimpleNamespace(user_id=user.get("user_id"), name=user.get("name")),
                            f"Comment: {content}")
    return {"ok": True, "task": tname, "comment_added": content}


# -------------------------------------------------- project scoping (mirror portal)
# Replicates projects_routes._is_operation_head_or_admin and _visible_projects_query
# against the MCP user dict, so an MCP user can only create/edit tasks in projects
# they can actually open in the portal — never anyone else's.
async def _mcp_is_ops_admin(user: dict) -> bool:
    role = str((user or {}).get("role") or "").lower()
    if role in ("super_admin", "admin"):
        return True
    desg_title = (user.get("designation") or "").strip()
    if not desg_title:
        return False
    desg = await _db.designations.find_one(
        {"title": {"$regex": f"^\\s*{re.escape(desg_title)}\\s*$", "$options": "i"}},
        {"_id": 0, "operations_projects": 1})
    return bool(desg and (desg.get("operations_projects") or "none") == "edit")


async def _project_scope_query(user: dict) -> dict:
    """Projects this user may see: all for ops-admins, else member/creator."""
    q = {"is_deleted": {"$ne": True}}
    if not await _mcp_is_ops_admin(user):
        uid = user.get("user_id")
        q["$or"] = [{"members": uid}, {"created_by": uid}]
    return q


async def _accessible_projects(user: dict) -> list:
    return await _db.projects.find(
        await _project_scope_query(user),
        {"_id": 0, "project_id": 1, "name": 1, "members": 1, "created_by": 1}).to_list(300)


async def _tool_my_projects(args: dict) -> dict:
    user = args.get("_actor") or {}
    projs = await _accessible_projects(user)
    return {"count": len(projs),
            "projects": [{"project_id": p.get("project_id"), "name": p.get("name")} for p in projs]}


_HONORIFICS = {"mr", "mrs", "ms", "miss", "dr", "sir", "madam", "mam"}


def _name_words(text: str) -> list[str]:
    return [w for w in re.findall(r"\w+", (text or "").lower()) if w not in _HONORIFICS]


async def _resolve_user(ref: str, me: dict | None = None) -> tuple[dict | None, list[dict]]:
    """Resolve a person by user_id, email or name to an active user. Names may
    carry a title or a nickname: "Mr. Anbarasan (Anbu)".

    Returns (user, candidates). Only a unique match is returned as user; near
    misses come back as candidates so the caller can ask, never guess."""
    ref = (ref or "").strip()
    if not ref:
        return None, []
    if me and ref.lower() in ("me", "myself", "self"):
        return me, [me]
    people = await _db.users.find(
        {"is_active": {"$ne": False}, "status": {"$ne": "inactive"}},
        {"_id": 0, "user_id": 1, "name": 1, "email": 1}).to_list(1000)

    for p in people:
        if p.get("user_id") == ref or (p.get("email") or "").lower() == ref.lower():
            return p, [p]

    nick = _name_words(" ".join(re.findall(r"\(([^)]*)\)", ref)))
    main = _name_words(re.sub(r"\([^)]*\)", " ", ref))
    for words in (main, nick):
        if not words:
            continue
        exact = [p for p in people if _name_words(p.get("name")) == words]
        if len(exact) == 1:
            return exact[0], exact
        # Every word given starts one of the person's name words.
        hits = exact or [p for p in people
                         if all(any(n.startswith(w) for n in _name_words(p.get("name"))) for w in words)]
        if len(hits) == 1:
            return hits[0], hits
        if hits:
            return None, hits[:10]
    near = [p for p in people
            if any(len(w) >= 3 and n.startswith(w[:3]) for w in main + nick for n in _name_words(p.get("name")))]
    return None, near[:10]


def _person_not_found(ref: str, cands: list[dict]) -> dict:
    if not cands:
        return {"error": f"No active teammate matches '{ref}'. Ask the user for the full name or email."}
    return {"error": f"Not sure who '{ref}' is. Ask the user which of these people they mean, then call again with that user_id.",
            "candidates": [_clean(c, ["user_id", "name"]) for c in cands]}


_PRIORITY_WORDS = {"high": "high", "urgent": "high", "medium": "medium", "normal": "medium",
                   "low": "low"}
_TYPE_WORDS = {"general": "general", "task": "general", "meeting": "meeting",
               "follow_up": "follow_up", "follow up": "follow_up", "followup": "follow_up",
               "proposal": "proposal", "call": "call"}


async def _tool_create_task(args: dict) -> dict:
    user = args.get("_actor") or {}
    name = (args.get("task_name") or args.get("title") or "").strip()
    if not name:
        return {"error": "task_name is required"}

    # Resolve the target project (by id or name) and enforce access.
    proj_ref = (args.get("project") or args.get("project_id") or args.get("project_name") or "").strip()
    project = None
    if proj_ref:
        accessible = await _accessible_projects(user)
        for p in accessible:
            if p.get("project_id") == proj_ref or (p.get("name") or "").lower() == proj_ref.lower():
                project = p
                break
        if not project:
            # Part of a name is enough when it points to one accessible project.
            part = [p for p in accessible if proj_ref.lower() in (p.get("name") or "").lower()]
            if len(part) == 1:
                project = part[0]
            elif part:
                return {"error": f"'{proj_ref}' matches several of your projects. Ask which one.",
                        "candidates": [_clean(p, ["project_id", "name"]) for p in part[:10]]}
        if not project:
            # Does the project exist at all? Distinguish "no access" from "not found".
            exists = await _db.projects.find_one(
                {"$or": [{"project_id": proj_ref}, {"name": {"$regex": f"^{re.escape(proj_ref)}$", "$options": "i"}}]},
                {"_id": 0, "name": 1})
            if exists:
                return {"error": f"You don't have access to the project '{proj_ref}'."}
            names = [p.get("name") for p in accessible]
            return {"error": f"No accessible project matching '{proj_ref}'.", "your_projects": names}

    # Assignee: default to self; a name/id can hand the task to a teammate.
    assignee_ref = (args.get("assigned_to") or args.get("assignee") or "").strip()
    assignee = None
    if assignee_ref:
        assignee, acands = await _resolve_user(assignee_ref, user)
        if not assignee:
            return _person_not_found(assignee_ref, acands)
    assigned_to = assignee.get("user_id") if assignee else user.get("user_id")
    assignee_name = assignee.get("name") if assignee else "you"

    category = (args.get("category") or "").strip()
    due_date = (args.get("due_date") or "").strip()
    due_time = (args.get("due_time") or "").strip()
    bad = _bad_due(due_date, due_time)
    if bad:
        return bad
    priority = _PRIORITY_WORDS.get((args.get("priority") or "medium").strip().lower(), "medium")
    ttype = _TYPE_WORDS.get((args.get("type") or "general").strip().lower(), "general")

    if not args.get("confirm"):
        where = f" in project '{project.get('name')}'" if project else ""
        when = (f", due {due_date}" if due_date else "") + (f" at {due_time}" if due_time else "")
        return _preview(f"Create task '{name}'{where}{when}, assigned to {assignee_name}")

    import our_tasks_routes as R
    r = await _portal(R.create_task, R.TaskCreate(
        task_name=name, description=(args.get("description") or "").strip(),
        priority=priority, type=ttype, assigned_to=assigned_to,
        due_date=due_date or None, due_time=due_time or None, all_day=not due_time,
        project_id=project.get("project_id") if project else None,
        project_name=project.get("name") if project else None,
        category=category or None), user=user)
    if "error" in r:
        return r
    return {"ok": True, "created_task": name,
            "project": project.get("name") if project else None,
            "assigned_to": assignee_name, "task_id": r["result"].get("task_id")}


async def _tool_assign_task(args: dict) -> dict:
    """Hand a task to a teammate (confirm-gated)."""
    import our_tasks_routes as R
    user = args.get("_actor") or {}
    task, cands = await _resolve_task_for_user(args.get("task"), user)
    if not task:
        return _task_not_found(args.get("task"), cands, user)
    refusal = _edit_refusal(task, user)
    if refusal:
        return refusal
    ref = args.get("assignee") or args.get("assigned_to")
    assignee, acands = await _resolve_user(ref, user)
    if not assignee:
        return _person_not_found(ref, acands)
    if not args.get("confirm"):
        return _preview(f"Reassign task '{task.get('task_name')}' to {assignee.get('name')}")
    r = await _portal(R.update_task, task["task_id"], R.TaskUpdate(assigned_to=assignee["user_id"]), user=user)
    return r if "error" in r else {"ok": True, "task": task.get("task_name"), "assigned_to": assignee.get("name")}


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
    {
        "name": "my_projects",
        "description": "List the projects you have access to (member of or created; all for ops/admin). Use this to get a valid project before creating a task.",
        "input_schema": {"type": "object", "properties": {}},
        "handler": _tool_my_projects,
    },
    {
        "name": "list_tasks",
        "description": "List the Our Tasks tasks the user can see, with task_id, assignee, status, due date/time, timer and approval state.",
        "input_schema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Words in the task name"},
                "status": {"type": "string", "description": "open, completed, pending, in_progress or on_hold"},
                "due_date": {"type": "string", "description": "Only tasks due on YYYY-MM-DD"},
                "assignee": {"type": "string", "description": "Assignee name, or 'me'"},
                "limit": {"type": "integer", "description": "Max tasks (default 20, cap 50)"},
            },
        },
        "handler": _tool_list_tasks,
    },
    {
        "name": "attendance_report",
        "description": "Attendance for a given day (default today): who was present, clock-in/out times, hours. Use for 'who is in today / late / present'.",
        "input_schema": {
            "type": "object",
            "properties": {"date": {"type": "string", "description": "Day as YYYY-MM-DD (default today, IST)"}},
        },
        "handler": _tool_attendance_report,
    },
    {
        "name": "list_leave_requests",
        "description": "List staff leave requests with type, dates, days, reason and approval status.",
        "input_schema": {
            "type": "object",
            "properties": {
                "status": {"type": "string", "description": "Filter by status e.g. 'pending', 'approved', 'rejected'"},
                "limit": {"type": "integer"},
            },
        },
        "handler": _tool_list_leave_requests,
    },
    {
        "name": "list_invoices",
        "description": "List invoices with number, client, total, paid amount, status and due date. Optionally filter by status or client.",
        "input_schema": {
            "type": "object",
            "properties": {
                "status": {"type": "string", "description": "e.g. 'paid', 'pending', 'overdue'"},
                "client": {"type": "string", "description": "Filter by client name"},
                "limit": {"type": "integer"},
            },
        },
        "handler": _tool_list_invoices,
    },
    {
        "name": "list_expenses",
        "description": "List expense entries with title, category, amount, date and status, plus the total.",
        "input_schema": {
            "type": "object",
            "properties": {"limit": {"type": "integer"}},
        },
        "handler": _tool_list_expenses,
    },
    {
        "name": "list_clients",
        "description": "List clients from the client master with amount, recurring/active flags and onboarding date.",
        "input_schema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Filter by client name"},
                "limit": {"type": "integer"},
            },
        },
        "handler": _tool_list_clients,
    },
    {
        "name": "bni_summary",
        "description": "BNI overview: member count, number of give/asks, and recent weekly meeting attendance.",
        "input_schema": {"type": "object", "properties": {}},
        "handler": _tool_bni_summary,
    },
    {
        "name": "list_employees",
        "description": "List team members/employees with role, designation, department and joining date. Optionally filter by name/email/role.",
        "input_schema": {
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "limit": {"type": "integer"},
            },
        },
        "handler": _tool_list_employees,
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
    {
        "name": "update_task_status",
        "description": "Change a task's status (tasks assigned to or created by the user; admins: any). Only a super admin can mark a task completed directly; for everyone else use send_task_for_approval. Call once to preview, then again with confirm=true to apply.",
        "input_schema": {
            "type": "object",
            "properties": {
                "task": {"type": "string", "description": "Task name, part of it, or its task_id"},
                "status": {"type": "string", "description": "New status: completed, in_progress, pending, or on_hold (words like done/open/start also work)."},
                "confirm": {"type": "boolean"},
            },
            "required": ["task", "status"],
        },
        "handler": _tool_update_task_status,
    },
    {
        "name": "add_task_comment",
        "description": "Add a comment to a task's timeline (tasks assigned to or created by the user; admins: any). Call once to preview, then again with confirm=true to apply.",
        "input_schema": {
            "type": "object",
            "properties": {
                "task": {"type": "string", "description": "Task name, part of it, or its task_id"},
                "content": {"type": "string", "description": "The comment text"},
                "confirm": {"type": "boolean"},
            },
            "required": ["task", "content"],
        },
        "handler": _tool_add_task_comment,
    },
    {
        "name": "create_task",
        "description": "Create a new task, optionally in one of your projects (give the project name or id — only projects you can access are allowed). Call my_projects first to see valid projects. You can assign it to a teammate by name and set a due date/time. Call once to preview, then again with confirm=true to apply.",
        "input_schema": {
            "type": "object",
            "properties": {
                "task_name": {"type": "string", "description": "The task title"},
                "project": {"type": "string", "description": "Project name or id (must be one you can access)"},
                "category": {"type": "string", "description": "Task category (e.g. Marketing, Meeting)"},
                "assigned_to": {"type": "string", "description": "Teammate's name, email or user_id. Defaults to you."},
                "due_date": {"type": "string", "description": "Due date YYYY-MM-DD"},
                "due_time": {"type": "string", "description": "Due time of day HH:MM (24h). Omit for an all-day task."},
                "priority": {"type": "string", "description": "low / medium / high (urgent = high)"},
                "type": {"type": "string", "description": "general / meeting / follow_up / proposal / call"},
                "description": {"type": "string"},
                "confirm": {"type": "boolean"},
            },
            "required": ["task_name"],
        },
        "handler": _tool_create_task,
    },
    {
        "name": "assign_task",
        "description": "Assign a task to a teammate by name (only the task's creator or an admin can). Call once to preview, then again with confirm=true to apply.",
        "input_schema": {
            "type": "object",
            "properties": {
                "task": {"type": "string", "description": "Task name, part of it, or its task_id"},
                "assignee": {"type": "string", "description": "Teammate's name, email or user_id."},
                "confirm": {"type": "boolean"},
            },
            "required": ["task", "assignee"],
        },
        "handler": _tool_assign_task,
    },
    {
        "name": "edit_task",
        "description": "Edit a task's name, description, due date/time, priority, category or work link (only its creator or an admin can). Call once to preview, then again with confirm=true to apply.",
        "input_schema": {
            "type": "object",
            "properties": {
                "task": {"type": "string", "description": "Task name, part of it, or its task_id"},
                "new_name": {"type": "string", "description": "New task name"},
                "description": {"type": "string", "description": "New description"},
                "due_date": {"type": "string", "description": "YYYY-MM-DD"},
                "due_time": {"type": "string", "description": "24h HH:MM, IST"},
                "priority": {"type": "string", "description": "low / medium / high"},
                "category": {"type": "string", "description": "Task category"},
                "work_link": {"type": "string", "description": "Link to the work"},
                "confirm": {"type": "boolean"},
            },
            "required": ["task"],
        },
        "handler": _tool_edit_task,
    },
    {
        "name": "task_timer",
        "description": "Start, pause, resume or finish a task's live timer. Finishing the timer does not complete the task. Call once to preview, then again with confirm=true to apply.",
        "input_schema": {
            "type": "object",
            "properties": {
                "task": {"type": "string", "description": "Task name, part of it, or its task_id"},
                "action": {"type": "string", "description": "start, pause, resume or finish"},
                "confirm": {"type": "boolean"},
            },
            "required": ["task", "action"],
        },
        "handler": _tool_task_timer,
    },
    {
        "name": "set_task_time",
        "description": "Record time already worked on a task: a start time plus an end time or a duration, in IST. Call once to preview, then again with confirm=true to apply.",
        "input_schema": {
            "type": "object",
            "properties": {
                "task": {"type": "string", "description": "Task name, part of it, or its task_id"},
                "date": {"type": "string", "description": "YYYY-MM-DD, default today"},
                "start_time": {"type": "string", "description": "24h HH:MM"},
                "end_time": {"type": "string", "description": "24h HH:MM"},
                "duration_minutes": {"type": "integer", "description": "Use instead of end_time"},
                "confirm": {"type": "boolean"},
            },
            "required": ["task", "start_time"],
        },
        "handler": _tool_set_task_time,
    },
    {
        "name": "send_task_for_approval",
        "description": "Finish a task by sending it to an approver, like the portal's Complete button. Call once to preview, then again with confirm=true to apply.",
        "input_schema": {
            "type": "object",
            "properties": {
                "task": {"type": "string", "description": "Task name, part of it, or its task_id"},
                "approver": {"type": "string", "description": "pm, operations, marketing_head or hr"},
                "work_link": {"type": "string", "description": "Link to the finished work (required unless the task already has one)"},
                "note": {"type": "string", "description": "Optional note for the approver"},
                "confirm": {"type": "boolean"},
            },
            "required": ["task", "approver"],
        },
        "handler": _tool_send_task_for_approval,
    },
]

# In-app chat: read-only tools only.
_TOOL_SCHEMAS = [{k: t[k] for k in ("name", "description", "input_schema")} for t in TOOLS]
_TOOL_HANDLERS = {t["name"]: t["handler"] for t in TOOLS}

# MCP (Claude Desktop / ChatGPT): read + write tools.
# NOTE: the MCP spec names the schema field "inputSchema" (camelCase). Our tool
# defs use Anthropic's "input_schema" (snake_case) for the in-app chat, so for
# MCP we translate. Strict MCP clients (ChatGPT) ignore tools without
# "inputSchema", which is why they saw zero tools before this.
def _mcp_schema(t: dict) -> dict:
    return {"name": t["name"], "description": t["description"], "inputSchema": t["input_schema"]}


# ------------------------------------------------------------------ self-service tools
# Every signed-in user may read THEIR OWN attendance, leave and permission
# records (the portal's My Profile page shows the same to everyone). The user
# comes only from the authenticated MCP token (_actor_id); there is no
# argument to name anyone else. MCP-only: the in-app chat doesn't pass _actor.

def _to_date(v):
    """A stored date (datetime or 'YYYY-MM-DD...' string) as a date, or None."""
    if isinstance(v, datetime):
        return v.date()
    if isinstance(v, str) and len(v) >= 10:
        try:
            return datetime.fromisoformat(v[:10]).date()
        except ValueError:
            return None
    return None


def _parse_range(args: dict, max_days: int = 62):
    """(start, end) dates from start_date/end_date (YYYY-MM-DD) or month/year;
    default: this month up to today (IST)."""
    today = datetime.now(IST).date()
    sd, ed = (args.get("start_date") or "").strip(), (args.get("end_date") or "").strip()
    try:
        if sd or ed:
            start = datetime.fromisoformat(sd).date() if sd else today.replace(day=1)
            end = datetime.fromisoformat(ed).date() if ed else today
        elif args.get("month"):
            m = int(args["month"])
            y = int(args.get("year") or today.year)
            start = datetime(y, m, 1).date()
            nxt = datetime(y + (m == 12), m % 12 + 1, 1).date()
            end = nxt - timedelta(days=1)
        else:
            start, end = today.replace(day=1), today
    except (ValueError, TypeError):
        raise ValueError("Use dates as YYYY-MM-DD (or month 1-12 with year)")
    if end < start:
        start, end = end, start
    if (end - start).days > max_days:
        raise ValueError(f"Ask for at most {max_days} days at a time")
    return start, min(end, today)


async def _tool_my_attendance(args: dict) -> dict:
    uid = args.get("_actor_id")
    if not uid:
        return {"error": "Not signed in"}
    try:
        start, end = _parse_range(args)
    except ValueError as e:
        return {"error": str(e)}
    if end < start:
        return {"from": start.isoformat(), "to": end.isoformat(), "days": [], "note": "That range is in the future."}
    d0 = datetime(start.year, start.month, start.day, tzinfo=timezone.utc)
    d1 = datetime(end.year, end.month, end.day, tzinfo=timezone.utc) + timedelta(days=1)
    recs = await _db.attendance.find(
        {"user_id": uid, "$or": [{"date": {"$gte": d0, "$lt": d1}},
                                 {"date": {"$gte": start.isoformat(), "$lt": (end + timedelta(days=1)).isoformat()}}]},
        {"_id": 0},
    ).to_list(200)
    by_day = {}
    for r in recs:
        k = _to_date(r.get("date"))
        if k:
            by_day[k] = r
    leaves = await _db.leave_requests.find(
        {"user_id": uid, "status": "approved"}, {"_id": 0, "leave_type": 1, "start_date": 1, "end_date": 1}
    ).to_list(300)
    leave_days = {}
    for lv in leaves:
        ls, le = _to_date(lv.get("start_date")), _to_date(lv.get("end_date"))
        if not ls:
            continue
        d = ls
        while d <= (le or ls):
            leave_days[d] = lv.get("leave_type") or "leave"
            d += timedelta(days=1)

    days, summary = [], {"present": 0, "absent": 0, "on_leave": 0, "week_off": 0, "total_hours": 0.0}
    d = start
    while d <= end:
        r = by_day.get(d)
        row = {"date": d.isoformat(), "day": d.strftime("%a")}
        if r and (r.get("clock_in") or r.get("sessions")):
            sessions = r.get("sessions") or []
            ins = [s.get("clock_in") for s in sessions if s.get("clock_in")] or [r.get("clock_in")]
            outs = [s.get("clock_out") for s in sessions if s.get("clock_out")] or [r.get("clock_out")]
            ins = [x for x in ins if x]
            outs = [x for x in outs if x]
            hours = r.get("grand_total_hours") or r.get("total_hours")
            row.update({
                "status": "present",
                "clock_in": min(_ymd_time(x) for x in ins) if ins else None,
                "clock_out": max(_ymd_time(x) for x in outs) if outs else None,
                "hours": round(float(hours), 2) if hours else None,
                "lunch": f"{_ymd_time(r.get('lunch_start'))} - {_ymd_time(r.get('lunch_end'))}" if r.get("lunch_start") else None,
                "work_mode": "WFH" if r.get("work_location") == "home" or r.get("work_mode") == "wfh" else "Office",
            })
            if r.get("approval_status") and r["approval_status"] not in ("auto", "approved"):
                row["approval"] = r["approval_status"]
            if r.get("late_login_reason"):
                row["late_reason"] = r["late_login_reason"]
            summary["present"] += 1
            summary["total_hours"] += float(hours or 0)
        elif d.weekday() >= 5:
            row["status"] = "week off"
            summary["week_off"] += 1
        else:
            # Working day with no clock-in = Absent, even on an approved leave.
            row["status"] = "absent"
            summary["absent"] += 1
            if d in leave_days:
                row["leave"] = f"{leave_days[d]} leave (approved)"
                summary["on_leave"] += 1
        days.append(row)
        d += timedelta(days=1)
    summary["total_hours"] = round(summary["total_hours"], 2)
    return {"employee": args.get("_actor_name"), "from": start.isoformat(), "to": end.isoformat(),
            "summary": summary, "days": days}


async def _tool_my_leave_requests(args: dict) -> dict:
    uid = args.get("_actor_id")
    if not uid:
        return {"error": "Not signed in"}
    limit = min(int(args.get("limit") or 20), 50)
    reqs = await _db.leave_requests.find({"user_id": uid}, {"_id": 0}).sort("created_at", -1).limit(limit).to_list(limit)
    return {"count": len(reqs), "leave_requests": [{
        "type": r.get("leave_type") or r.get("type"),
        "from": _ymd(r.get("start_date") or r.get("from_date")),
        "to": _ymd(r.get("end_date") or r.get("to_date")),
        "days": r.get("days"),
        "reason": r.get("reason"),
        "status": r.get("status") or r.get("approval_status"),
    } for r in reqs]}


async def _tool_my_permission_requests(args: dict) -> dict:
    uid = args.get("_actor_id")
    if not uid:
        return {"error": "Not signed in"}
    limit = min(int(args.get("limit") or 20), 50)
    reqs = await _db.permission_requests.find({"user_id": uid}, {"_id": 0}).sort("created_at", -1).limit(limit).to_list(limit)
    return {"count": len(reqs), "permission_requests": [{
        "date": _ymd(r.get("date")),
        "from_time": r.get("from_time"),
        "to_time": r.get("to_time"),
        "hours": r.get("hours"),
        "reason": r.get("reason"),
        "status": r.get("status"),
    } for r in reqs]}


_RANGE_PROPS = {
    "start_date": {"type": "string", "description": "First day, YYYY-MM-DD"},
    "end_date": {"type": "string", "description": "Last day, YYYY-MM-DD (default today)"},
    "month": {"type": "integer", "description": "Alternative to dates: month 1-12"},
    "year": {"type": "integer", "description": "Year for month (default this year)"},
}

SELF_TOOLS = [
    {
        "name": "my_attendance",
        "description": "Your own attendance, day by day: clock-in/out, hours, lunch, work mode, and absent / on leave / week off days, with a summary. Default: this month up to today. Max 62 days per call. Use for 'my attendance last week', 'my hours this month'.",
        "input_schema": {"type": "object", "properties": dict(_RANGE_PROPS)},
        "handler": _tool_my_attendance,
    },
    {
        "name": "my_leave_requests",
        "description": "Your own leave requests: type, dates, days, reason and status.",
        "input_schema": {"type": "object", "properties": {"limit": {"type": "integer", "description": "Max results (default 20, cap 50)"}}},
        "handler": _tool_my_leave_requests,
    },
    {
        "name": "my_permission_requests",
        "description": "Your own permission (short leave) requests: date, time range, hours, reason and status.",
        "input_schema": {"type": "object", "properties": {"limit": {"type": "integer", "description": "Max results (default 20, cap 50)"}}},
        "handler": _tool_my_permission_requests,
    },
]
SELF_TOOL_NAMES = {t["name"] for t in SELF_TOOLS}

# My AI Agents tools are MCP-only and Super Admin-only (see user_can_use_tool).
AGENT_TOOL_NAMES = {t["name"] for t in AGENT_TOOLS + COMMENT_TOOLS + ANALYTICS_TOOLS + AUTO_REPLY_TOOLS + SERIES_TOOLS + YOUTUBE_TOOLS + EMAIL_TOOLS}
ALL_TOOLS = TOOLS + WRITE_TOOLS + SELF_TOOLS + AGENT_TOOLS + COMMENT_TOOLS + ANALYTICS_TOOLS + AUTO_REPLY_TOOLS + SERIES_TOOLS + YOUTUBE_TOOLS + EMAIL_TOOLS
MCP_TOOL_SCHEMAS = [_mcp_schema(t) for t in ALL_TOOLS]
MCP_TOOL_HANDLERS = {t["name"]: t["handler"] for t in ALL_TOOLS}

# ------------------------------------------------------------------ per-user access
# A connecting user may ONLY use the tools whose portal module they can open — the
# exact rule the frontend's ProtectedRoute/userHasModule applies, ported here so
# MCP access can never exceed portal access.
#
# Each tool maps to the SAME module name the app's <ProtectedRoute module="…">
# uses (see frontend App.js), so e.g. BNI needs the "bni" module and Clients the
# "client_master" module — having "leads" does NOT grant either.
TOOL_MODULE = {
    # leads / sales
    "search_leads": "leads", "get_lead": "leads", "leads_pipeline_stats": "leads",
    "create_lead": "leads", "update_lead_stage": "leads", "add_lead_remark": "leads",
    # operations / tasks / projects
    "list_projects": "operations", "list_tasks": "operations", "my_projects": "operations",
    "update_task_status": "operations", "add_task_comment": "operations",
    "create_task": "operations", "assign_task": "operations",
    "edit_task": "operations", "task_timer": "operations", "set_task_time": "operations",
    "send_task_for_approval": "operations",
    # finance
    "finance_summary": "finance", "list_invoices": "finance", "list_expenses": "finance",
    # hr (managing others' attendance/leave/employees = the hr_admin module)
    "attendance_report": "hr_admin", "list_leave_requests": "hr_admin",
    "list_employees": "hr_admin",
    # clients / BNI — each its own module, NOT covered by leads/operations
    "list_clients": "client_master",
    "bni_summary": "bni",
}

# Same aliases the frontend uses (ProtectedRoute.MODULE_ALIASES).
_MODULE_ALIASES = {
    "operations": ["operations", "our_tasks"],
    "our_tasks": ["our_tasks", "operations"],
    "hr_admin": ["hr_admin", "hr_manager"],
}

# Modules the frontend makes super_admin-only regardless of a curated list.
_SUPER_ADMIN_ONLY_MODULES = {"client_master", "service_packages", "bni", "bni_outreach", "linkedin"}


def _role(user: dict) -> str:
    return str(user.get("role") or "").lower()


def user_has_module(user: dict, module: str) -> bool:
    """Faithful port of the frontend's userHasModule: a non-empty module_access
    restricts the user to exactly those modules (for EVERY role); an empty list
    lets admins see everything and others nothing. Special super_admin-only
    modules are granted to super_admin up-front."""
    role = _role(user)
    is_admin = role in ("super_admin", "admin")

    module_access = user.get("module_access") or []
    # A non-empty module_access restricts EVERYONE (super_admin included) to
    # exactly those modules — the designation self-restriction rule. This takes
    # priority even over the super_admin-only modules, so a restricted account
    # cannot reach data its designation does not list.
    if isinstance(module_access, list) and len(module_access) > 0:
        allowed = {str(m).lower() for m in module_access}
        aliases = _MODULE_ALIASES.get(module, [module])
        return any(a.lower() in allowed for a in aliases)

    # No module_access set: super_admin-only additions open to super_admin.
    if module in _SUPER_ADMIN_ONLY_MODULES and role == "super_admin":
        return True

    # No designation/module_access set → admins see everything, others nothing.
    if role == "super_admin" or is_admin:
        return True
    return False


def user_can_use_tool(user: dict, tool_name: str) -> bool:
    if tool_name in SELF_TOOL_NAMES:
        # Own records only — open to every active account, like My Profile.
        return user.get("is_active", True) is not False
    if tool_name in AGENT_TOOL_NAMES:
        return is_super_admin(user)
    module = TOOL_MODULE.get(tool_name)
    if module is None:
        return False
    return user_has_module(user, module)


def tools_for_user(user: dict):
    """(MCP schemas, handlers) limited to what this user's portal role allows."""
    allowed = [t for t in ALL_TOOLS if user_can_use_tool(user, t["name"])]
    schemas = [_mcp_schema(t) for t in allowed]
    handlers = {t["name"]: t["handler"] for t in allowed}
    return schemas, handlers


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
                        result = await handler({**(block.input or {}), "_actor": user}) if handler else {"error": "unknown tool"}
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

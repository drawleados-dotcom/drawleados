from fastapi import APIRouter, HTTPException, Request, BackgroundTasks
from pydantic import BaseModel, field_validator
from typing import List, Optional, Dict, Any, Tuple
from datetime import datetime, timezone, timedelta
import uuid
import httpx
import asyncio
import hashlib
import re
import secrets
import logging

from access import is_admin

IST = timezone(timedelta(hours=5, minutes=30))

# Import notification service
from notification_service import (
    notify_lead_assigned, notify_lead_closed, notify_lead_remark,
    get_user_email_by_id
)

leads_v2_router = APIRouter(prefix="/leads-v2")
db = None

def init_leads_v2_db(database):
    global db
    db = database

# ============== MODELS ==============

class StageReorderItem(BaseModel):
    stage_id: str
    order: int

class StageReorderRequest(BaseModel):
    stages: List[StageReorderItem]

class StageCreate(BaseModel):
    name: str
    color: str = '#71717a'
    order: int = 0
    pipeline: str = 'pre_sales'  # 'pre_sales' or 'sales'

class StageUpdate(BaseModel):
    name: Optional[str] = None
    color: Optional[str] = None
    order: Optional[int] = None

class CustomFieldCreate(BaseModel):
    name: str
    field_type: str  # 'text', 'number', 'select', 'date', 'email', 'phone', 'url', 'textarea'
    options: List[str] = []  # For select type
    required: bool = False
    order: int = 0

class GoogleSheetConfig(BaseModel):
    sheet_id: str
    sheet_name: str = 'Sheet1'
    header_row: int = 1
    column_mapping: Dict[str, str] = {}  # {field_name: column_letter}
    auto_sync: bool = True
    sync_interval: int = 5  # minutes

class LeadCreate(BaseModel):
    # Basic Details
    name: str
    email: str = ''
    phone: str = ''
    location: str = ''
    website: str = ''
    social_media: str = ''
    company_name: str = ''
    what_do_you_do: str = ''
    # Lead Details
    source: str = ''
    lead_owner: str = ''  # user_id of team member
    service: str = ''
    priority: str = 'Medium'  # High, Medium, Low
    lead_type: str = ''  # Inbound, Outbound
    date_of_lead: str = ''  # Auto but editable
    industry: str = ''
    estimation: float = 0  # Amount
    quotation_link: str = ''  # URL
    proposal_link: str = ''  # URL
    notes: str = ''
    stage_id: str = ''
    custom_fields: Dict[str, Any] = {}
    pipeline: str = 'pre_sales'  # 'pre_sales' or 'sales'

    # The Basic Details tab can be submitted before Lead Details is ever
    # touched, leaving the Estimation input at its default empty string —
    # coerce that (and None) to 0 instead of failing validation.
    @field_validator('estimation', mode='before')
    @classmethod
    def _coerce_estimation(cls, v):
        if v is None or v == '':
            return 0
        return v

class LeadUpdate(BaseModel):
    # Basic Details
    name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    location: Optional[str] = None
    website: Optional[str] = None
    social_media: Optional[str] = None
    company_name: Optional[str] = None
    what_do_you_do: Optional[str] = None
    # Lead Details
    source: Optional[str] = None
    lead_owner: Optional[str] = None
    service: Optional[str] = None
    priority: Optional[str] = None
    lead_type: Optional[str] = None
    date_of_lead: Optional[str] = None
    industry: Optional[str] = None
    estimation: Optional[float] = None
    quotation_link: Optional[str] = None
    proposal_link: Optional[str] = None
    notes: Optional[str] = None
    stage_id: Optional[str] = None
    custom_fields: Optional[Dict[str, Any]] = None

# ============== AUTH HELPER ==============

async def get_current_user_from_request(request: Request) -> dict:
    session_token = None
    if "session_token" in request.cookies:
        session_token = request.cookies.get("session_token")
    if not session_token:
        auth_header = request.headers.get("Authorization")
        if auth_header and auth_header.startswith("Bearer "):
            session_token = auth_header.split(" ")[1]
    if not session_token:
        raise HTTPException(status_code=401, detail="Not authenticated")
    
    session_doc = await db.user_sessions.find_one({"session_token": session_token}, {"_id": 0})
    if not session_doc:
        raise HTTPException(status_code=401, detail="Invalid session")
    
    expires_at = session_doc["expires_at"]
    if isinstance(expires_at, str):
        expires_at = datetime.fromisoformat(expires_at)
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    if expires_at < datetime.now(timezone.utc):
        raise HTTPException(status_code=401, detail="Session expired")
    
    user_doc = await db.users.find_one({"user_id": session_doc["user_id"]}, {"_id": 0})
    if not user_doc:
        raise HTTPException(status_code=401, detail="User not found")
    return user_doc

# ============== STAGES ROUTES ==============

def _pipeline_match(pipeline: str) -> Dict[str, Any]:
    """Mongo filter matching documents in `pipeline`. Docs created before this
    field existed have no `pipeline` key at all — they're treated as
    'pre_sales' since that was the only pipeline before the Sales split.
    'all' matches every lead regardless of pipeline (used by the Overview
    tab, which spans both)."""
    if pipeline == "all":
        return {}
    if pipeline == "pre_sales":
        return {"$or": [{"pipeline": "pre_sales"}, {"pipeline": {"$exists": False}}]}
    return {"pipeline": pipeline}

# Invoice Raise now lives exclusively in the Sales pipeline — a Pre-sales
# lead books/manages its appointment, then Sales owns everything from
# Appointment through Quotation (a lead here auto-opens the quotation PDF
# flow, LeadQuotationModal — trigger is name-based, any stage matching
# /quot/i) to the only two outcomes: Lost or Invoice Raise. Quotation isn't
# fixed/protected like the terminal two — it's just seeded by default.
#
# Discovery Call sits right after Appointment in Sales, and is mirrored
# read-only into Pre-sales the same way Appointment is (see
# _pre_sales_promoted_discovery_stages / get_leads) — Pre-sales can see a
# lead land there but can never move one there itself (see update_lead_stage).
PIPELINE_STAGE_BACKFILL = {
    "pre_sales": [
        {"name": "Discovery Call", "color": "#06b6d4", "is_fixed": False},
    ],
    "sales": [
        {"name": "Discovery Call", "color": "#06b6d4", "is_fixed": False},
        {"name": "Proposal Req", "color": "#f59e0b", "is_fixed": False},
        {"name": "Proposal Sent", "color": "#f59e0b", "is_fixed": False},
        {"name": "Quotation", "color": "#f59e0b", "is_fixed": False},
        {"name": "Invoice Req", "color": "#a855f7", "is_fixed": False},
        {"name": "Lost", "color": "#ef4444", "is_fixed": True},
        {"name": "Invoice Raise", "color": "#a855f7", "is_fixed": True},
        # Deal Closed is the terminal "won" stage: a green final button that
        # opens the payment-capture popup and is the real sale signal for LAPS
        # and the Sales Master view (bucketed by its payment/collection date).
        {"name": "Deal Closed", "color": "#22c55e", "is_fixed": True},
    ],
}

async def _migrate_legacy_presales_invoice_raise():
    """One-time self-healing migration: Invoice Raise used to be seeded into
    Pre-sales too. Any stage doc named "Invoice Raise" with no `pipeline` tag
    (i.e. resolved as pre_sales) is folded into the Sales pipeline, and any
    lead still sitting on it is moved to "Deal Closed" in Pre-sales so it
    isn't left pointing at a stage that no longer appears there."""
    legacy = await db.lead_stages.find_one({
        "name": {"$regex": "^invoice raise$", "$options": "i"},
        "pipeline": {"$exists": False},
        "is_deleted": {"$ne": True},
    }, {"_id": 0})
    if not legacy:
        return

    # Move any leads sitting on the legacy stage to Deal Closed so Pre-sales
    # never shows a lead pointing at a stage no longer in its stage list.
    deal_closed = await db.lead_stages.find_one({
        "name": {"$regex": "^deal closed$", "$options": "i"},
        "$and": [_pipeline_match("pre_sales")],
        "is_deleted": {"$ne": True},
    }, {"_id": 0})
    if deal_closed:
        await db.leads_v2.update_many(
            {"stage_id": legacy["stage_id"], "is_deleted": {"$ne": True}},
            {"$set": {"stage_id": deal_closed["stage_id"], "updated_at": datetime.now(timezone.utc)}},
        )

    # If Sales already seeded its own "Invoice Raise" (e.g. someone opened the
    # Sales tab before this migration ran), reuse that one and retire the
    # legacy doc instead of creating a duplicate stage.
    existing_sales_invoice_raise = await db.lead_stages.find_one({
        "name": {"$regex": "^invoice raise$", "$options": "i"},
        "pipeline": "sales",
        "is_deleted": {"$ne": True},
        "stage_id": {"$ne": legacy["stage_id"]},
    }, {"_id": 0})
    if existing_sales_invoice_raise:
        await db.lead_stages.update_one(
            {"stage_id": legacy["stage_id"]},
            {"$set": {"is_deleted": True, "deleted_at": datetime.now(timezone.utc)}},
        )
    else:
        await db.lead_stages.update_one(
            {"stage_id": legacy["stage_id"]},
            {"$set": {"pipeline": "sales"}},
        )

@leads_v2_router.get("/stages")
async def get_stages(request: Request, pipeline: str = "pre_sales"):
    """Get all lead stages for a pipeline ('pre_sales' or 'sales'). Auto-seeds
    defaults on first call per-pipeline and idempotently backfills each
    pipeline's default stages (see PIPELINE_STAGE_BACKFILL) if missing."""
    await get_current_user_from_request(request)
    await _migrate_legacy_presales_invoice_raise()
    base_query = {"is_deleted": {"$ne": True}, "$and": [_pipeline_match(pipeline)]}
    stages = await db.lead_stages.find(
        base_query,
        {"_id": 0}
    ).sort("order", 1).to_list(100)

    # Create default stages if none exist
    if not stages:
        if pipeline == "sales":
            default_stages = [
                {"stage_id": f"stage_{uuid.uuid4().hex[:8]}", "name": "Appointment", "color": "#3b82f6", "order": 0},
                {"stage_id": f"stage_{uuid.uuid4().hex[:8]}", "name": "Quotation", "color": "#f59e0b", "order": 1},
                {"stage_id": f"stage_{uuid.uuid4().hex[:8]}", "name": "Lost", "color": "#ef4444", "order": 2, "is_fixed": True},
                {"stage_id": f"stage_{uuid.uuid4().hex[:8]}", "name": "Invoice Raise", "color": "#a855f7", "order": 3, "is_fixed": True},
                {"stage_id": f"stage_{uuid.uuid4().hex[:8]}", "name": "Deal Closed", "color": "#22c55e", "order": 4, "is_fixed": True},
            ]
        else:
            default_stages = [
                {"stage_id": f"stage_{uuid.uuid4().hex[:8]}", "name": "Prospect", "color": "#6366f1", "order": 0},
                {"stage_id": f"stage_{uuid.uuid4().hex[:8]}", "name": "Lead", "color": "#3b82f6", "order": 1},
                {"stage_id": f"stage_{uuid.uuid4().hex[:8]}", "name": "Qualified", "color": "#8b5cf6", "order": 2},
                {"stage_id": f"stage_{uuid.uuid4().hex[:8]}", "name": "Proposal", "color": "#f59e0b", "order": 3},
                {"stage_id": f"stage_{uuid.uuid4().hex[:8]}", "name": "Negotiation", "color": "#ec4899", "order": 4},
                {"stage_id": f"stage_{uuid.uuid4().hex[:8]}", "name": "Followup", "color": "#14b8a6", "order": 5},
                {"stage_id": f"stage_{uuid.uuid4().hex[:8]}", "name": "Payment Stage", "color": "#f97316", "order": 6},
                {"stage_id": f"stage_{uuid.uuid4().hex[:8]}", "name": "Deal Closed", "color": "#22c55e", "order": 7},
            ]
        for stage in default_stages:
            stage["pipeline"] = pipeline
            stage["created_at"] = datetime.now(timezone.utc)
            stage["is_deleted"] = False
            await db.lead_stages.insert_one(stage)
        stages = default_stages

    # Idempotent backfill: ensure this pipeline's default stages exist (e.g.
    # Sales must always have Quotation and end in Lost / Invoice Raise). Each
    # missing one is inserted right before whichever OTHER backfill-list
    # stage already exists with the lowest order (so Quotation lands ahead
    # of Lost/Invoice Raise even on an already-seeded Sales pipeline),
    # otherwise appended at the end, in PIPELINE_STAGE_BACKFILL order.
    backfill_list = PIPELINE_STAGE_BACKFILL.get(pipeline, [])
    backfill_names_lower = {b["name"].lower() for b in backfill_list}
    for entry in backfill_list:
        has_it = any((s.get("name") or "").strip().lower() == entry["name"].lower() for s in stages)
        if has_it:
            continue
        other_orders = [s.get("order", 0) for s in stages
                        if (s.get("name") or "").strip().lower() in backfill_names_lower
                        and (s.get("name") or "").strip().lower() != entry["name"].lower()]
        insert_order = (min(other_orders) if other_orders else (max((s.get("order", 0) for s in stages), default=-1) + 1))
        if other_orders:
            await db.lead_stages.update_many(
                {**base_query, "order": {"$gte": insert_order}},
                {"$inc": {"order": 1}},
            )
        new_stage = {
            "stage_id": f"stage_{uuid.uuid4().hex[:8]}",
            "name": entry["name"],
            "color": entry["color"],
            "order": insert_order,
            "is_fixed": entry["is_fixed"],
            "pipeline": pipeline,
            "created_at": datetime.now(timezone.utc),
            "is_deleted": False,
        }
        await db.lead_stages.insert_one(new_stage)
        stages = await db.lead_stages.find(
            base_query,
            {"_id": 0}
        ).sort("order", 1).to_list(100)

    return stages

@leads_v2_router.post("/stages")
async def create_stage(stage_data: StageCreate, request: Request):
    """Create a new stage"""
    user = await get_current_user_from_request(request)

    # Get next order (scoped to this stage's pipeline)
    max_order = await db.lead_stages.find_one(
        {"is_deleted": {"$ne": True}, "$and": [_pipeline_match(stage_data.pipeline)]},
        sort=[("order", -1)]
    )
    next_order = (max_order.get("order", -1) + 1) if max_order else 0

    stage_id = f"stage_{uuid.uuid4().hex[:8]}"
    stage_doc = {
        "stage_id": stage_id,
        "name": stage_data.name,
        "color": stage_data.color,
        "order": stage_data.order if stage_data.order > 0 else next_order,
        "pipeline": stage_data.pipeline,
        "created_by": user["user_id"],
        "created_at": datetime.now(timezone.utc),
        "is_deleted": False
    }

    await db.lead_stages.insert_one(stage_doc)
    return await db.lead_stages.find_one({"stage_id": stage_id}, {"_id": 0})

# IMPORTANT: Static routes must come BEFORE dynamic routes with path parameters
@leads_v2_router.put("/stages/reorder")
async def reorder_stages(reorder_data: StageReorderRequest, request: Request):
    """Reorder stages"""
    import logging
    logging.info(f"Reorder stages called with: {reorder_data}")
    await get_current_user_from_request(request)
    
    for item in reorder_data.stages:
        logging.info(f"Updating stage {item.stage_id} to order {item.order}")
        result = await db.lead_stages.update_one(
            {"stage_id": item.stage_id},
            {"$set": {"order": item.order}}
        )
        logging.info(f"Update result: modified={result.modified_count}")
    
    return {"message": "Stages reordered"}

@leads_v2_router.put("/stages/{stage_id}")
async def update_stage(stage_id: str, update_data: StageUpdate, request: Request):
    """Update a stage"""
    await get_current_user_from_request(request)
    
    update_dict = update_data.model_dump(exclude_unset=True)
    update_dict["updated_at"] = datetime.now(timezone.utc)
    
    await db.lead_stages.update_one(
        {"stage_id": stage_id},
        {"$set": update_dict}
    )
    
    return await db.lead_stages.find_one({"stage_id": stage_id}, {"_id": 0})

@leads_v2_router.delete("/stages/{stage_id}")
async def delete_stage(stage_id: str, request: Request):
    """Delete a stage"""
    await get_current_user_from_request(request)

    # Fixed stages (e.g. "Invoice Raise") cannot be deleted — they back built-in flows.
    existing = await db.lead_stages.find_one({"stage_id": stage_id}, {"_id": 0})
    if existing and existing.get("is_fixed"):
        raise HTTPException(status_code=400, detail=f"'{existing.get('name')}' is a fixed stage and cannot be deleted.")

    # Check if any leads are using this stage
    lead_count = await db.leads_v2.count_documents({"stage_id": stage_id, "is_deleted": {"$ne": True}})
    if lead_count > 0:
        raise HTTPException(status_code=400, detail=f"Cannot delete stage with {lead_count} leads. Move leads first.")
    
    await db.lead_stages.update_one(
        {"stage_id": stage_id},
        {"$set": {"is_deleted": True, "deleted_at": datetime.now(timezone.utc)}}
    )
    
    return {"message": "Stage deleted"}

# ============== CUSTOM FIELDS ROUTES ==============

@leads_v2_router.get("/custom-fields")
async def get_custom_fields(request: Request):
    """Get all custom fields"""
    await get_current_user_from_request(request)
    fields = await db.lead_custom_fields.find(
        {"is_deleted": {"$ne": True}},
        {"_id": 0}
    ).sort("order", 1).to_list(100)
    return fields

@leads_v2_router.post("/custom-fields")
async def create_custom_field(field_data: CustomFieldCreate, request: Request):
    """Create a new custom field"""
    user = await get_current_user_from_request(request)
    
    max_order = await db.lead_custom_fields.find_one(
        {"is_deleted": {"$ne": True}},
        sort=[("order", -1)]
    )
    next_order = (max_order.get("order", -1) + 1) if max_order else 0
    
    field_id = f"field_{uuid.uuid4().hex[:8]}"
    field_doc = {
        "field_id": field_id,
        **field_data.model_dump(),
        "order": field_data.order if field_data.order > 0 else next_order,
        "created_by": user["user_id"],
        "created_at": datetime.now(timezone.utc),
        "is_deleted": False
    }
    
    await db.lead_custom_fields.insert_one(field_doc)
    return await db.lead_custom_fields.find_one({"field_id": field_id}, {"_id": 0})

@leads_v2_router.put("/custom-fields/{field_id}")
async def update_custom_field(field_id: str, update_data: Dict[str, Any], request: Request):
    """Update a custom field"""
    await get_current_user_from_request(request)
    
    update_data["updated_at"] = datetime.now(timezone.utc)
    
    await db.lead_custom_fields.update_one(
        {"field_id": field_id},
        {"$set": update_data}
    )
    
    return await db.lead_custom_fields.find_one({"field_id": field_id}, {"_id": 0})

@leads_v2_router.delete("/custom-fields/{field_id}")
async def delete_custom_field(field_id: str, request: Request):
    """Delete a custom field"""
    await get_current_user_from_request(request)
    
    await db.lead_custom_fields.update_one(
        {"field_id": field_id},
        {"$set": {"is_deleted": True, "deleted_at": datetime.now(timezone.utc)}}
    )
    
    return {"message": "Custom field deleted"}

# ============== LEADS ROUTES ==============

def _search_clause(search: Optional[str]) -> List[Dict[str, Any]]:
    if not search:
        return []
    return [{"$or": [
        {"name": {"$regex": search, "$options": "i"}},
        {"email": {"$regex": search, "$options": "i"}},
        {"phone": {"$regex": search, "$options": "i"}},
    ]}]


def _leads_sort_key(lead: Dict[str, Any]):
    created_at = lead.get("created_at")
    created_key = created_at.isoformat() if hasattr(created_at, "isoformat") else str(created_at or "")
    return (created_key, lead.get("sheet_row_index") or 0)


@leads_v2_router.get("/leads")
async def get_leads(
    request: Request,
    stage_id: Optional[str] = None,
    search: Optional[str] = None,
    lead_owner: Optional[str] = None,
    pipeline: str = "pre_sales",
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
):
    """Get all leads with optional filters. `date_from`/`date_to` (ISO,
    filtering on created_at) back the Overview tab's lead-rows table —
    combine with pipeline=all to see leads from either pipeline."""
    await get_current_user_from_request(request)

    query = {"is_deleted": {"$ne": True}}
    and_clauses = [_pipeline_match(pipeline)] + _search_clause(search)

    if stage_id:
        query["stage_id"] = stage_id

    if lead_owner:
        query["lead_owner"] = lead_owner

    if date_from or date_to:
        created_filter = {}
        if date_from:
            created_filter["$gte"] = _parse_iso(date_from)
        if date_to:
            created_filter["$lte"] = _parse_iso(date_to)
        # Also match date_of_lead (user-editable, backdatable "when this
        # lead came in" date, plain "YYYY-MM-DD" string in IST) — see the
        # matching comment in get_overview above for why.
        date_of_lead_filter = {}
        if date_from:
            date_of_lead_filter["$gte"] = _parse_iso(date_from).astimezone(IST).strftime("%Y-%m-%d")
        if date_to:
            date_of_lead_filter["$lte"] = _parse_iso(date_to).astimezone(IST).strftime("%Y-%m-%d")
        and_clauses.append({"$or": [{"created_at": created_filter}, {"date_of_lead": date_of_lead_filter}]})

    query["$and"] = and_clauses

    # Newest first. Secondary key handles sheet-sync batches that share one
    # `created_at` (every row synced in the same run) — falls back to the
    # sheet's own row order (bottom of sheet = added more recently) instead
    # of an undefined tie order.
    leads = await db.leads_v2.find(query, {"_id": 0}).sort(
        [("created_at", -1), ("sheet_row_index", -1)]
    ).to_list(10000)

    # Pre-sales keeps visibility on a lead even after booking its appointment
    # auto-promotes it into the Sales pipeline (see update_lead_stage) — as
    # long as Sales hasn't moved it past that first Appointment step yet, it's
    # merged back into the Pre-sales list here (read-only: its stage_id is
    # remapped to Pre-sales' own Appointment stage so it slots into that
    # bucket/card count instead of vanishing from Pre-sales entirely). Same
    # mirroring applies once Sales moves the lead on to Discovery Call.
    if pipeline == "pre_sales":
        for get_mirrored_pair in (_pre_sales_promoted_appointment_stages, _pre_sales_promoted_discovery_stages):
            pre_sales_stage, sales_stage = await get_mirrored_pair(request)
            if pre_sales_stage and sales_stage and (not stage_id or stage_id == pre_sales_stage["stage_id"]):
                promo_query = {"is_deleted": {"$ne": True}, "stage_id": sales_stage["stage_id"]}
                if lead_owner:
                    promo_query["lead_owner"] = lead_owner
                promo_query["$and"] = [{"pipeline": "sales"}] + _search_clause(search)
                promoted = await db.leads_v2.find(promo_query, {"_id": 0}).to_list(10000)
                if promoted:
                    for p in promoted:
                        p["stage_id"] = pre_sales_stage["stage_id"]
                        p["promoted_to_sales"] = True
                    leads = sorted(leads + promoted, key=_leads_sort_key, reverse=True)

    # Enrich leads with lead_owner_name
    user_ids = list(set([lead.get("lead_owner") for lead in leads if lead.get("lead_owner")]))
    users_map = {}
    if user_ids:
        users = await db.users.find({"user_id": {"$in": user_ids}}, {"_id": 0, "user_id": 1, "name": 1}).to_list(100)
        users_map = {u["user_id"]: u["name"] for u in users}
    
    for lead in leads:
        lead["lead_owner_name"] = users_map.get(lead.get("lead_owner"), "")
    
    return leads

@leads_v2_router.post("/leads")
async def create_lead(lead_data: LeadCreate, request: Request):
    """Create a new lead - auto-assigns current user as lead_owner if not specified"""
    user = await get_current_user_from_request(request)
    
    lead_id = f"lead_{uuid.uuid4().hex[:12]}"
    lead_dict = lead_data.model_dump()
    
    # Auto-assign lead_owner to current user if not specified
    if not lead_dict.get("lead_owner"):
        lead_dict["lead_owner"] = user["user_id"]
    
    lead_doc = {
        "lead_id": lead_id,
        **lead_dict,
        "created_by": user["user_id"],
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc),
        "is_deleted": False
    }
    
    await db.leads_v2.insert_one(lead_doc)
    
    # Return lead with lead_owner_name
    lead = await db.leads_v2.find_one({"lead_id": lead_id}, {"_id": 0})
    if lead.get("lead_owner"):
        owner = await db.users.find_one({"user_id": lead["lead_owner"]}, {"_id": 0, "name": 1})
        lead["lead_owner_name"] = owner.get("name", "") if owner else ""
    
    return lead

@leads_v2_router.put("/leads/{lead_id}")
async def update_lead(lead_id: str, update_data: Dict[str, Any], request: Request):
    """Update a lead"""
    current_user = await get_current_user_from_request(request)
    
    # Get current lead data for comparison
    old_lead = await db.leads_v2.find_one({"lead_id": lead_id}, {"_id": 0})

    # Only the lead's creator (or an admin) may reassign the Lead Owner —
    # everyone else can still edit every other field on the lead.
    if (
        old_lead
        and "lead_owner" in update_data
        and update_data["lead_owner"] != old_lead.get("lead_owner")
    ):
        role = (current_user.get("role") or "").lower()
        if current_user.get("user_id") != old_lead.get("created_by") and role not in ("super_admin", "admin"):
            raise HTTPException(status_code=403, detail="Only the lead's creator can change the Lead Owner")

    # This generic edit form can also carry a stage_id change (e.g. the Stage
    # dropdown) — apply the same Discovery Call restriction as
    # update_lead_stage instead of leaving it reachable through this endpoint.
    if update_data.get("stage_id"):
        target_stage = await db.lead_stages.find_one({"stage_id": update_data["stage_id"]}, {"_id": 0})
        if target_stage and target_stage.get("pipeline") == "pre_sales" and "discovery" in (target_stage.get("name") or "").lower():
            raise HTTPException(status_code=400, detail="Discovery Call can only be set from the Sales tab.")

    update_data["updated_at"] = datetime.now(timezone.utc)
    
    await db.leads_v2.update_one(
        {"lead_id": lead_id},
        {"$set": update_data}
    )
    
    updated_lead = await db.leads_v2.find_one({"lead_id": lead_id}, {"_id": 0})
    
    # Check if lead owner changed
    if old_lead and update_data.get("lead_owner_id") and update_data.get("lead_owner_id") != old_lead.get("lead_owner_id"):
        new_owner_email = await get_user_email_by_id(db, update_data["lead_owner_id"])
        new_owner = await db.users.find_one({"user_id": update_data["lead_owner_id"]}, {"_id": 0})
        if new_owner_email:
            asyncio.create_task(notify_lead_assigned(
                assignee_email=new_owner_email,
                assignee_name=new_owner.get("name", "Owner"),
                lead_name=updated_lead.get("name", "Unknown"),
                company=updated_lead.get("location", ""),
                assigned_by=current_user.get("name", "Someone"),
                lead_id=lead_id
            ))
    
    return updated_lead

async def lead_permissions_for(user) -> Dict[str, bool]:
    """Lead delete rights. Admin / Super Admin always have both; anyone else
    gets them from their designation's Leads sub-options in HR Admin ›
    Designation › Module Access (matched by title, like the BNI module)."""
    role = ((user.get("role") if isinstance(user, dict) else getattr(user, "role", "")) or "").lower()
    if role in ("super_admin", "admin"):
        return {"can_delete": True, "can_cleanup_dummy": True}
    title = ((user.get("designation") if isinstance(user, dict) else getattr(user, "designation", "")) or "").strip()
    desg = None
    if title:
        desg = await db.designations.find_one(
            {"title": {"$regex": f"^\\s*{re.escape(title)}\\s*$", "$options": "i"}},
            {"_id": 0, "leads_delete": 1, "leads_dummy_delete": 1},
        )
    desg = desg or {}
    return {"can_delete": bool(desg.get("leads_delete")), "can_cleanup_dummy": bool(desg.get("leads_dummy_delete"))}


@leads_v2_router.get("/lead-permissions")
async def get_lead_permissions(request: Request):
    """What the current user may delete on the Leads page."""
    user = await get_current_user_from_request(request)
    return await lead_permissions_for(user)


async def _refuse_boss2026_delete(lead_id: str):
    """Boss2026 leads (BOSS event registrations) are never deleted from Pre-sales."""
    if await db.leads_v2.find_one({"lead_id": lead_id, "is_boss2026": True}, {"_id": 1}):
        raise HTTPException(status_code=403, detail="Boss2026 leads can't be deleted")


@leads_v2_router.delete("/leads/{lead_id}")
async def delete_lead(lead_id: str, request: Request):
    """Soft-delete a lead"""
    user = await get_current_user_from_request(request)
    if not (await lead_permissions_for(user))["can_delete"]:
        raise HTTPException(status_code=403, detail="You don't have permission to delete leads — ask HR Admin to enable Lead Delete on your designation.")
    await _refuse_boss2026_delete(lead_id)

    await db.leads_v2.update_one(
        {"lead_id": lead_id},
        {"$set": {"is_deleted": True, "deleted_at": datetime.now(timezone.utc)}}
    )
    
    return {"message": "Lead deleted"}


@leads_v2_router.post("/leads/cleanup-dummy-sheet-leads")
async def cleanup_dummy_sheet_leads(request: Request):
    """One-off cleanup for blank-row leads created by the sheet-sync bug
    (fixed in sheets_routes.py): every row Google Sheets reported as blank
    was previously inserted as a real lead with name defaulted to "—" and
    empty phone/email. Soft-deletes only leads that came from a sheet sync
    AND have no name/phone/email at all — never touches a lead with any
    real data in it."""
    user = await get_current_user_from_request(request)
    if not (await lead_permissions_for(user))["can_cleanup_dummy"]:
        raise HTTPException(status_code=403, detail="You don't have permission to clean up dummy leads — ask HR Admin to enable Dummy Lead on your designation.")

    query = {
        "is_deleted": {"$ne": True},
        "imported_from_sheet": {"$in": ["lead", "prospect"]},
        "$or": [{"name": "—"}, {"name": ""}, {"name": {"$exists": False}}],
        "$and": [
            {"$or": [{"phone": ""}, {"phone": {"$exists": False}}]},
            {"$or": [{"email": ""}, {"email": {"$exists": False}}]},
        ],
    }
    result = await db.leads_v2.update_many(
        query,
        {"$set": {"is_deleted": True, "deleted_at": datetime.now(timezone.utc), "deleted_reason": "dummy_sheet_row_cleanup"}},
    )
    return {"removed": result.modified_count}


@leads_v2_router.delete("/leads/{lead_id}/permanent")
async def permanent_delete_lead(lead_id: str, request: Request):
    """Permanently remove a lead from the database (irreversible)."""
    user = await get_current_user_from_request(request)
    role = (user.get("role") if isinstance(user, dict) else getattr(user, "role", "")) or ""
    if role.lower() not in ("super_admin", "admin"):
        raise HTTPException(status_code=403, detail="Only Super Admin / Admin can permanently delete")
    await _refuse_boss2026_delete(lead_id)
    result = await db.leads_v2.delete_one({"lead_id": lead_id})
    if result.deleted_count == 0:
        raise HTTPException(status_code=404, detail="Lead not found")
    # Also remove any sheet-row link
    await db.leads_sheet_rows.delete_many({"row_id": lead_id})
    return {"message": "Lead permanently deleted", "lead_id": lead_id}

def _lead_pipeline(lead: Dict[str, Any]) -> str:
    return lead.get("pipeline") or "pre_sales"

async def _get_sales_appointment_stage(request: Request) -> Optional[Dict[str, Any]]:
    """Return the Sales pipeline's Appointment-named stage, seeding Sales
    pipeline defaults first if it doesn't exist yet."""
    stage = await db.lead_stages.find_one(
        {"is_deleted": {"$ne": True}, "pipeline": "sales", "name": {"$regex": "appoin", "$options": "i"}},
        {"_id": 0},
        sort=[("order", 1)],
    )
    if stage:
        return stage
    await get_stages(request, pipeline="sales")
    return await db.lead_stages.find_one(
        {"is_deleted": {"$ne": True}, "pipeline": "sales", "name": {"$regex": "appoin", "$options": "i"}},
        {"_id": 0},
        sort=[("order", 1)],
    )

async def _pre_sales_promoted_appointment_stages(request: Request):
    """The two ends of the Pre-sales -> Sales appointment-booking promotion:
    (pre_sales_appointment_stage, sales_appointment_stage). Either can be
    None if that pipeline's stages haven't been seeded yet."""
    pre_sales_appt_stage = await db.lead_stages.find_one(
        {"is_deleted": {"$ne": True}, "$and": [_pipeline_match("pre_sales")], "name": {"$regex": "appoin", "$options": "i"}},
        {"_id": 0},
    )
    sales_appt_stage = await _get_sales_appointment_stage(request)
    return pre_sales_appt_stage, sales_appt_stage

async def _pre_sales_promoted_discovery_stages(request: Request):
    """Same read-only mirroring as _pre_sales_promoted_appointment_stages,
    but for Discovery Call: a lead Sales has moved into its Discovery Call
    stage is shown back in Pre-sales under Pre-sales' own Discovery Call
    stage (see get_leads / get_lead_stats), without ever really holding it —
    Pre-sales can't move a lead there directly (see update_lead_stage)."""
    pre_sales_stage = await db.lead_stages.find_one(
        {"is_deleted": {"$ne": True}, "$and": [_pipeline_match("pre_sales")], "name": {"$regex": "discovery", "$options": "i"}},
        {"_id": 0},
    )
    sales_stage = await db.lead_stages.find_one(
        {"is_deleted": {"$ne": True}, "pipeline": "sales", "name": {"$regex": "discovery", "$options": "i"}},
        {"_id": 0},
        sort=[("order", 1)],
    )
    if not sales_stage:
        await get_stages(request, pipeline="sales")
        sales_stage = await db.lead_stages.find_one(
            {"is_deleted": {"$ne": True}, "pipeline": "sales", "name": {"$regex": "discovery", "$options": "i"}},
            {"_id": 0},
            sort=[("order", 1)],
        )
    return pre_sales_stage, sales_stage

async def _sync_calendar_and_log_appointment(
    lead: Dict[str, Any], appointment_at: str, reason: str, current_user: Dict[str, Any], update_doc: Dict[str, Any]
) -> Dict[str, Any]:
    """Push the appointment to Google Calendar (best-effort) and build the
    appointment_history entry to $push alongside `update_doc`'s $set."""
    from google_calendar_routes import upsert_appointment_event
    calendar_event_id = await upsert_appointment_event(
        user_id=current_user["user_id"],
        summary=f"New Lead Appointment - {lead.get('name', 'Lead')}" if lead else "New Lead Appointment",
        start_iso=appointment_at,
        description=(
            f"Lead: {lead.get('name', '')}\nPhone: {lead.get('phone', '')}\nEmail: {lead.get('email', '')}\nReason: {reason}"
            if lead else f"Reason: {reason}"
        ),
        existing_event_id=lead.get("google_calendar_event_id") if lead else None,
    )
    if calendar_event_id:
        update_doc["google_calendar_event_id"] = calendar_event_id
    return {
        "appointment_at": appointment_at,
        "reason": reason,
        "changed_at": datetime.now(timezone.utc),
        "changed_by": current_user["user_id"],
        "changed_by_name": current_user.get("name", ""),
    }

@leads_v2_router.put("/leads/{lead_id}/stage")
async def update_lead_stage(lead_id: str, stage_data: Dict[str, Any], request: Request):
    """Update lead stage (for drag-drop). Optional `appointment_at` (ISO) is
    stored when moving into an Appointment / Appointment Reschedule stage and
    `followup_at` for Followup / Prospect Followup stages — both drive the new
    columns in the leads table and the date filter.

    Booking an appointment from Pre-sales auto-promotes the lead into the
    Sales pipeline's own Appointment stage — Sales owns everything from
    there through to the only two outcomes: Lost or Invoice Raise."""
    current_user = await get_current_user_from_request(request)

    lead = await db.leads_v2.find_one({"lead_id": lead_id}, {"_id": 0})

    update_doc = {
        "stage_id": stage_data["stage_id"],
        "updated_at": datetime.now(timezone.utc),
    }
    if stage_data.get("followup_at"):
        update_doc["followup_at"] = stage_data["followup_at"]

    # Lost reason — captured by the popup Pre-sales sees when moving a lead
    # to the Lost stage. lost_reason_type is either one of the accreting
    # /lost-reasons list or a fresh "Other" value the caller already POSTed
    # there before this call.
    if stage_data.get("lost_reason_type"):
        update_doc["lost_reason_type"] = stage_data["lost_reason_type"]
        update_doc["lost_summary"] = stage_data.get("lost_summary") or ""
        update_doc["lost_at"] = datetime.now(timezone.utc)

    # Deal Closed — captured by the payment popup shown when moving a lead to
    # the terminal green "Deal Closed" stage. These drive the LAPS tracker and
    # the Sales Master Sales tab: the deal is counted on deal_payment_date (the
    # collection date), its value is deal_project_amount, and deal_advance_amount
    # is the cash collected so far. Sent as a nested `deal_closed` object.
    deal = stage_data.get("deal_closed")
    if isinstance(deal, dict):
        def _num(v):
            try:
                return float(v)
            except (TypeError, ValueError):
                return 0.0
        update_doc["deal_project_amount"] = _num(deal.get("project_amount"))
        update_doc["deal_advance_amount"] = _num(deal.get("advance_amount"))
        # Dates are user-entered IST 'YYYY-MM-DD' strings (kept as-is, like
        # date_of_lead). deal_payment_date is the one the LAPS/Sales filter buckets on.
        update_doc["deal_payment_date"] = (deal.get("payment_date") or "").strip()
        update_doc["deal_first_payment_date"] = (deal.get("first_payment_date") or "").strip()
        update_doc["deal_payer_name"] = (deal.get("payer_name") or "").strip()
        update_doc["deal_record"] = (deal.get("record") or "").strip()
        update_doc["deal_closed_at"] = datetime.now(timezone.utc)

    # RNR (Ring No Response): each click logs an entry — when it was clicked
    # and the retry date/time the caller entered in the popup — so the RNR
    # button's count badge and the lead's timeline both reflect every attempt,
    # not just the latest one.
    rnr_history_entry = None
    if stage_data.get("rnr_at"):
        update_doc["rnr_at"] = stage_data["rnr_at"]
        rnr_history_entry = {
            "entered_at": stage_data["rnr_at"],
            "clicked_at": datetime.now(timezone.utc).isoformat(),
            "by_user_id": current_user.get("user_id"),
            "by_user_name": current_user.get("name"),
        }

    # Apt./Proposal/Invoice Followup & RNR: quick actions available while a
    # lead sits on Appointment / Proposal Sent / Invoice Req — click to log
    # an attempt (who, when, and the retry date/time entered), same pattern
    # as RNR above, but the lead's stage_id never changes, so these are
    # purely history/badges rather than real stage moves.
    def _click_log_entry(at_value):
        return {
            "entered_at": at_value,
            "clicked_at": datetime.now(timezone.utc).isoformat(),
            "by_user_id": current_user.get("user_id"),
            "by_user_name": current_user.get("name"),
        }

    apt_followup_entry = None
    if stage_data.get("apt_followup_at"):
        update_doc["apt_followup_at"] = stage_data["apt_followup_at"]
        apt_followup_entry = _click_log_entry(stage_data["apt_followup_at"])
    apt_rnr_entry = None
    if stage_data.get("apt_rnr_at"):
        update_doc["apt_rnr_at"] = stage_data["apt_rnr_at"]
        apt_rnr_entry = _click_log_entry(stage_data["apt_rnr_at"])

    proposal_followup_entry = None
    if stage_data.get("proposal_followup_at"):
        update_doc["proposal_followup_at"] = stage_data["proposal_followup_at"]
        proposal_followup_entry = _click_log_entry(stage_data["proposal_followup_at"])
    proposal_rnr_entry = None
    if stage_data.get("proposal_rnr_at"):
        update_doc["proposal_rnr_at"] = stage_data["proposal_rnr_at"]
        proposal_rnr_entry = _click_log_entry(stage_data["proposal_rnr_at"])

    invoice_followup_entry = None
    if stage_data.get("invoice_followup_at"):
        update_doc["invoice_followup_at"] = stage_data["invoice_followup_at"]
        invoice_followup_entry = _click_log_entry(stage_data["invoice_followup_at"])
    invoice_rnr_entry = None
    if stage_data.get("invoice_rnr_at"):
        update_doc["invoice_rnr_at"] = stage_data["invoice_rnr_at"]
        invoice_rnr_entry = _click_log_entry(stage_data["invoice_rnr_at"])

    new_stage = await db.lead_stages.find_one({"stage_id": stage_data["stage_id"]}, {"_id": 0})
    new_stage_name = (new_stage.get("name") or "").strip().lower() if new_stage else ""
    is_appointment_stage = "appoin" in new_stage_name
    new_stage_pipeline = new_stage.get("pipeline") if new_stage else None

    # Discovery Call is Sales-owned — Pre-sales only ever sees it read-only,
    # merged back in get_leads() the same way Appointment is. Block any
    # direct move into Pre-sales' own mirror of that stage.
    if new_stage_pipeline == "pre_sales" and "discovery" in new_stage_name:
        raise HTTPException(status_code=400, detail="Discovery Call can only be set from the Sales tab.")

    # Once a lead is actually promoted into Sales, it's shown back in
    # Pre-sales read-only (see get_leads) — block any attempt to move it into
    # a stage from the other pipeline instead of silently corrupting it with
    # a stage_id that belongs to a pipeline it's no longer in. The one
    # legitimate cross-pipeline move is the promotion itself, handled below.
    lead_pipeline = _lead_pipeline(lead) if lead else None
    is_promotion_transition = is_appointment_stage and lead_pipeline == "pre_sales" and bool(stage_data.get("appointment_at"))
    if new_stage_pipeline and lead_pipeline and new_stage_pipeline != lead_pipeline and not is_promotion_transition:
        raise HTTPException(
            status_code=400,
            detail="This lead now belongs to the Sales pipeline — change its stage from the Sales tab.",
        )

    history_entry = None
    if stage_data.get("appointment_at"):
        appointment_at = stage_data["appointment_at"]
        update_doc["appointment_at"] = appointment_at

        # Booking an appointment from Pre-sales auto-promotes into Sales.
        if is_appointment_stage and lead and _lead_pipeline(lead) == "pre_sales":
            sales_stage = await _get_sales_appointment_stage(request)
            if sales_stage:
                update_doc["pipeline"] = "sales"
                update_doc["stage_id"] = sales_stage["stage_id"]

        if is_appointment_stage:
            reason = stage_data.get("reason") or ("Rescheduled" if lead and lead.get("appointment_at") else "Initial appointment booked")
            history_entry = await _sync_calendar_and_log_appointment(lead, appointment_at, reason, current_user, update_doc)

    # Full lifecycle timeline: log every actual stage move (Prospect ->
    # Lead -> ... -> Invoice Raise), who did it and when — separate from
    # rnr_history/apt_followups/apt_rnr_history above, which log clicks that
    # don't necessarily change stage_id. Skipped when the stage doesn't
    # actually change (e.g. an RNR re-click while already on RNR).
    old_stage_id = lead.get("stage_id") if lead else None
    final_stage_id = update_doc.get("stage_id")
    stage_change_entry = None
    if final_stage_id and final_stage_id != old_stage_id:
        final_stage = (
            new_stage if (new_stage and new_stage.get("stage_id") == final_stage_id)
            else await db.lead_stages.find_one({"stage_id": final_stage_id}, {"_id": 0})
        )
        stage_change_entry = {
            "stage_id": final_stage_id,
            "stage_name": final_stage.get("name") if final_stage else "",
            "stage_color": final_stage.get("color") if final_stage else None,
            "changed_at": datetime.now(timezone.utc).isoformat(),
            "by_user_id": current_user.get("user_id"),
            "by_user_name": current_user.get("name"),
        }

    mongo_update = {"$set": update_doc}
    push_doc = {}
    if history_entry:
        push_doc["appointment_history"] = history_entry
    if rnr_history_entry:
        push_doc["rnr_history"] = rnr_history_entry
    if apt_followup_entry:
        push_doc["apt_followups"] = apt_followup_entry
    if apt_rnr_entry:
        push_doc["apt_rnr_history"] = apt_rnr_entry
    if proposal_followup_entry:
        push_doc["proposal_followups"] = proposal_followup_entry
    if proposal_rnr_entry:
        push_doc["proposal_rnr_history"] = proposal_rnr_entry
    if invoice_followup_entry:
        push_doc["invoice_followups"] = invoice_followup_entry
    if invoice_rnr_entry:
        push_doc["invoice_rnr_history"] = invoice_rnr_entry
    if stage_change_entry:
        push_doc["stage_history"] = stage_change_entry
    if push_doc:
        mongo_update["$push"] = push_doc

    await db.leads_v2.update_one(
        {"lead_id": lead_id},
        mongo_update,
    )

    # Check if moved to "Deal Closed" or "Won" stage
    if new_stage and new_stage.get("name", "").lower() in ["deal closed", "won", "closed won"]:
        # Get lead owner and admin emails
        recipient_emails = []
        if lead.get("lead_owner_id"):
            owner_email = await get_user_email_by_id(db, lead["lead_owner_id"])
            if owner_email:
                recipient_emails.append(owner_email)
        
        # Add admins
        admins = await db.users.find(
            {"role": {"$in": ["super_admin", "admin"]}},
            {"_id": 0, "email": 1}
        ).to_list(10)
        recipient_emails.extend([a["email"] for a in admins if a.get("email")])
        
        if recipient_emails:
            # current_user is a dict here (see get_current_user_from_request) —
            # use .get(), not attribute access. The deal value prefers the
            # captured project amount, falling back to the lead's estimation.
            _deal_val = update_doc.get("deal_project_amount") or lead.get("estimation") or 0
            asyncio.create_task(notify_lead_closed(
                recipient_emails=list(set(recipient_emails)),
                lead_name=lead.get("name", "Unknown"),
                company=lead.get("location", ""),
                closed_by=current_user.get("name", "Someone"),
                deal_value=f"₹{float(_deal_val):,.0f}" if _deal_val else "Not specified",
                lead_id=lead_id
            ))
    
    return await db.leads_v2.find_one({"lead_id": lead_id}, {"_id": 0})

@leads_v2_router.post("/leads/{lead_id}/appointments/reschedule")
async def reschedule_appointment(lead_id: str, payload: Dict[str, Any], request: Request):
    """Reschedule a lead's appointment with a reason. Logs to
    appointment_history and updates (or creates) the Google Calendar event.
    Works regardless of which pipeline (Pre-sales or Sales) currently holds
    the lead — the Appointments tab in the lead popup calls this directly."""
    current_user = await get_current_user_from_request(request)
    lead = await db.leads_v2.find_one({"lead_id": lead_id}, {"_id": 0})
    if not lead:
        raise HTTPException(status_code=404, detail="Lead not found")

    appointment_at = payload.get("appointment_at")
    if not appointment_at:
        raise HTTPException(status_code=400, detail="appointment_at is required")
    reason = (payload.get("reason") or "").strip() or "Rescheduled"

    update_doc = {"updated_at": datetime.now(timezone.utc)}
    history_entry = await _sync_calendar_and_log_appointment(lead, appointment_at, reason, current_user, update_doc)
    update_doc["appointment_at"] = appointment_at

    await db.leads_v2.update_one(
        {"lead_id": lead_id},
        {"$set": update_doc, "$push": {"appointment_history": history_entry}},
    )
    return await db.leads_v2.find_one({"lead_id": lead_id}, {"_id": 0})

# ============== LEAD REMARKS/NOTES ==============

@leads_v2_router.post("/leads/{lead_id}/remarks")
async def add_lead_remark(lead_id: str, remark_data: Dict[str, str], request: Request):
    """Add a remark/note to a lead"""
    current_user = await get_current_user_from_request(request)
    
    lead = await db.leads_v2.find_one({"lead_id": lead_id}, {"_id": 0})
    if not lead:
        raise HTTPException(status_code=404, detail="Lead not found")
    
    remark = {
        "remark_id": f"rem_{uuid.uuid4().hex[:12]}",
        "lead_id": lead_id,
        "user_id": current_user.get("user_id"),
        "user_name": current_user.get("name"),
        "content": remark_data.get("content", ""),
        "created_at": datetime.now(timezone.utc)
    }

    await db.lead_remarks.insert_one(remark)

    # Notify lead owner
    if lead.get("lead_owner_id") and lead.get("lead_owner_id") != current_user.get("user_id"):
        owner_email = await get_user_email_by_id(db, lead["lead_owner_id"])
        if owner_email:
            asyncio.create_task(notify_lead_remark(
                recipient_emails=[owner_email],
                lead_name=lead.get("name", "Unknown"),
                remark_by=current_user.get("name", "Someone"),
                remark=remark_data.get("content", "")[:200],  # Truncate for email
                lead_id=lead_id
            ))
    
    return {"message": "Remark added", "remark_id": remark["remark_id"]}

@leads_v2_router.get("/leads/{lead_id}/remarks")
async def get_lead_remarks(lead_id: str, request: Request):
    """Get all remarks for a lead"""
    await get_current_user_from_request(request)
    
    remarks = await db.lead_remarks.find(
        {"lead_id": lead_id},
        {"_id": 0}
    ).sort("created_at", -1).to_list(100)
    
    return remarks

# ============== GOOGLE SHEETS ROUTES ==============

@leads_v2_router.get("/google-sheets/config")
async def get_sheets_config(request: Request):
    """Get Google Sheets configuration"""
    await get_current_user_from_request(request)
    
    config = await db.leads_google_sheets_config.find_one(
        {"is_active": True},
        {"_id": 0}
    )
    
    return config or {}

@leads_v2_router.post("/google-sheets/config")
async def save_sheets_config(config_data: GoogleSheetConfig, request: Request):
    """Save Google Sheets configuration"""
    user = await get_current_user_from_request(request)
    
    # Deactivate existing config
    await db.leads_google_sheets_config.update_many(
        {},
        {"$set": {"is_active": False}}
    )
    
    config_id = f"config_{uuid.uuid4().hex[:8]}"
    config_doc = {
        "config_id": config_id,
        **config_data.model_dump(),
        "is_active": True,
        "created_by": user["user_id"],
        "created_at": datetime.now(timezone.utc),
        "last_sync": None
    }
    
    await db.leads_google_sheets_config.insert_one(config_doc)
    return await db.leads_google_sheets_config.find_one({"config_id": config_id}, {"_id": 0})

@leads_v2_router.post("/google-sheets/sync")
async def sync_google_sheets(request: Request, background_tasks: BackgroundTasks):
    """Trigger manual sync from Google Sheets"""
    await get_current_user_from_request(request)
    
    config = await db.leads_google_sheets_config.find_one({"is_active": True})
    if not config:
        raise HTTPException(status_code=400, detail="No Google Sheets configuration found")
    
    # For now, return a message that sync would happen
    # In production, this would trigger actual Google Sheets API call
    return {
        "message": "Sync initiated",
        "sheet_id": config.get("sheet_id"),
        "note": "Google Sheets API integration requires OAuth setup. Connect your Google account to enable auto-sync."
    }

@leads_v2_router.delete("/google-sheets/config")
async def disconnect_sheets(request: Request):
    """Disconnect Google Sheets"""
    await get_current_user_from_request(request)
    
    await db.leads_google_sheets_config.update_many(
        {},
        {"$set": {"is_active": False}}
    )
    
    return {"message": "Google Sheets disconnected"}

# ============== STATS ROUTES ==============

@leads_v2_router.get("/stats")
async def get_lead_stats(request: Request, pipeline: str = "pre_sales"):
    """Get lead statistics for a pipeline"""
    await get_current_user_from_request(request)

    stages = await db.lead_stages.find(
        {"is_deleted": {"$ne": True}, "$and": [_pipeline_match(pipeline)]},
        {"_id": 0}
    ).sort("order", 1).to_list(100)

    total_leads = await db.leads_v2.count_documents(
        {"is_deleted": {"$ne": True}, "$and": [_pipeline_match(pipeline)]}
    )

    # Keep this in sync with the promoted-lead merge in get_leads() so the
    # header total matches the number of rows Pre-sales actually sees.
    if pipeline == "pre_sales":
        for get_mirrored_pair in (_pre_sales_promoted_appointment_stages, _pre_sales_promoted_discovery_stages):
            pre_sales_stage, sales_stage = await get_mirrored_pair(request)
            if pre_sales_stage and sales_stage:
                total_leads += await db.leads_v2.count_documents(
                    {"is_deleted": {"$ne": True}, "pipeline": "sales", "stage_id": sales_stage["stage_id"]}
                )

    stats = {
        "total": total_leads,
        "by_stage": {}
    }
    
    for stage in stages:
        count = await db.leads_v2.count_documents({
            "stage_id": stage["stage_id"],
            "is_deleted": {"$ne": True}
        })
        stats["by_stage"][stage["stage_id"]] = {
            "name": stage["name"],
            "color": stage["color"],
            "count": count
        }
    
    return stats


def _parse_iso(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


@leads_v2_router.get("/overview")
async def get_overview(request: Request, date_from: Optional[str] = None, date_to: Optional[str] = None):
    """LAPS funnel snapshot for the Overview tab: of the leads created in the
    given window (across both pipelines), how many went on to book an
    Appointment, get a Proposal (Quotation) shared, and close as a Sale
    (Invoice Raise) — using each lead's current state rather than a stage-
    change log, so a lead is counted the moment it has an appointment_at /
    quotation_id / is sitting at Invoice Raise, regardless of which pipeline
    it lives in now. Each step's percentage is of the step before it."""
    await get_current_user_from_request(request)

    query = {"is_deleted": {"$ne": True}}
    created_filter = {}
    if date_from:
        created_filter["$gte"] = _parse_iso(date_from)
    if date_to:
        created_filter["$lte"] = _parse_iso(date_to)
    if created_filter:
        # Also match on date_of_lead — the user-editable "when this lead
        # actually came in" date (defaults to today, but is backdatable on
        # import/manual entry). Without this, a backdated lead's real
        # created_at (DB insert time) never lines up with the date the
        # business considers it created, so it silently drops out of the
        # funnel for that window. date_of_lead is a plain "YYYY-MM-DD"
        # string in IST, so the datetime bounds are converted to match.
        date_of_lead_filter = {}
        if date_from:
            date_of_lead_filter["$gte"] = _parse_iso(date_from).astimezone(IST).strftime("%Y-%m-%d")
        if date_to:
            date_of_lead_filter["$lte"] = _parse_iso(date_to).astimezone(IST).strftime("%Y-%m-%d")
        query["$or"] = [{"created_at": created_filter}, {"date_of_lead": date_of_lead_filter}]

    leads = await db.leads_v2.find(
        query, {"_id": 0, "appointment_at": 1, "quotation_id": 1, "stage_id": 1, "estimation": 1,
                "deal_project_amount": 1, "deal_advance_amount": 1}
    ).to_list(200000)

    invoice_stage = await db.lead_stages.find_one(
        {"is_deleted": {"$ne": True}, "pipeline": "sales", "name": {"$regex": "invoice.?rais", "$options": "i"}},
        {"_id": 0},
    )
    invoice_stage_id = invoice_stage["stage_id"] if invoice_stage else None

    # Deal Closed is the terminal "won" signal. A deal counts as a sale once the
    # lead sits on it; Invoice Raise is kept as a sale signal too for leads that
    # closed under the old flow (before Deal Closed existed).
    deal_closed_stage = await db.lead_stages.find_one(
        {"is_deleted": {"$ne": True}, "pipeline": "sales", "name": {"$regex": "^deal closed$", "$options": "i"}},
        {"_id": 0},
    )
    deal_closed_stage_id = deal_closed_stage["stage_id"] if deal_closed_stage else None

    # "Proposal Sent" is its own stage, one step before "Quotation" — a lead
    # sitting there hasn't triggered the quotation_id auto-set (that only
    # fires on the "Quotation" stage's /quot/i name match), so it was being
    # missed entirely. A proposal is "shared" the moment either signal fires.
    proposal_sent_stage = await db.lead_stages.find_one(
        {"is_deleted": {"$ne": True}, "pipeline": "sales", "name": {"$regex": "proposal.?sent", "$options": "i"}},
        {"_id": 0},
    )
    proposal_sent_stage_id = proposal_sent_stage["stage_id"] if proposal_sent_stage else None

    total = len(leads)
    appointment_leads = [l for l in leads if l.get("appointment_at")]
    proposal_leads = [
        l for l in leads
        if l.get("quotation_id") or (proposal_sent_stage_id and l.get("stage_id") == proposal_sent_stage_id)
    ]
    def _is_sale(l):
        sid = l.get("stage_id")
        return bool((deal_closed_stage_id and sid == deal_closed_stage_id)
                    or (invoice_stage_id and sid == invoice_stage_id))

    def _deal_value(l):
        # Prefer the deal's captured project amount; fall back to estimation for
        # legacy Invoice Raise sales that never went through the Deal Closed popup.
        v = float(l.get("deal_project_amount") or 0)
        return v if v else float(l.get("estimation") or 0)

    sales_leads = [l for l in leads if _is_sale(l)]

    def pct(part: int, whole: int) -> float:
        return round((part / whole) * 100, 2) if whole else 0

    return {
        "leads": total,
        "appointment": {"count": len(appointment_leads), "pct": pct(len(appointment_leads), total)},
        "proposal_shared": {"count": len(proposal_leads), "pct": pct(len(proposal_leads), len(appointment_leads))},
        "sales": {
            "count": len(sales_leads),
            "value": sum(_deal_value(l) for l in sales_leads),
            "advance_value": sum(float(l.get("deal_advance_amount") or 0) for l in sales_leads),
            "pct": pct(len(sales_leads), len(proposal_leads)),
        },
    }


@leads_v2_router.get("/overview-series")
async def get_overview_series(request: Request, date_from: Optional[str] = None, date_to: Optional[str] = None):
    """Per-day LAPS breakdown (Lead -> Appointment -> Proposal -> Sales) for the
    Sales Master tracker. Returns one row per calendar day in [date_from,
    date_to] (IST), each with lead / appointment / proposal / sales counts and
    the sales value, plus the grand totals — all in a single call so the grid
    can be filled without a request per day.

    A lead is bucketed by the day it "came in": its date_of_lead (the
    user-editable IST 'YYYY-MM-DD' that defaults to today but is backdatable on
    import), falling back to created_at's IST date. The same funnel signals as
    /overview decide each step: appointment_at set, a shared proposal
    (quotation_id or the Proposal Sent stage), and a sale (Invoice Raise
    stage)."""
    await get_current_user_from_request(request)

    if not date_from or not date_to:
        return {"days": [], "totals": {"leads": 0, "appointment": 0, "proposal_shared": 0, "sales": 0, "sales_value": 0}}

    start_date = _parse_iso(date_from).astimezone(IST).date()
    end_date = _parse_iso(date_to).astimezone(IST).date()
    if end_date < start_date:
        start_date, end_date = end_date, start_date
    # Guard against an unbounded range (max ~400 days).
    if (end_date - start_date).days > 400:
        end_date = start_date + timedelta(days=400)

    from_str = start_date.strftime("%Y-%m-%d")
    to_str = end_date.strftime("%Y-%m-%d")
    created_lo = datetime(start_date.year, start_date.month, start_date.day, tzinfo=IST)
    created_hi = datetime(end_date.year, end_date.month, end_date.day, 23, 59, 59, tzinfo=IST)

    query = {
        "is_deleted": {"$ne": True},
        "$or": [
            {"created_at": {"$gte": created_lo, "$lte": created_hi}},
            {"date_of_lead": {"$gte": from_str, "$lte": to_str}},
        ],
    }
    # Deal Closed can bucket its sale on a payment date OUTSIDE the leads' own
    # date range, so sales leads are fetched separately below without the
    # date_of_lead/created_at window — they're placed by deal_payment_date.
    leads = await db.leads_v2.find(
        query,
        {"_id": 0, "appointment_at": 1, "quotation_id": 1, "stage_id": 1, "estimation": 1,
         "date_of_lead": 1, "created_at": 1},
    ).to_list(200000)

    invoice_stage = await db.lead_stages.find_one(
        {"is_deleted": {"$ne": True}, "pipeline": "sales", "name": {"$regex": "invoice.?rais", "$options": "i"}},
        {"_id": 0},
    )
    invoice_stage_id = invoice_stage["stage_id"] if invoice_stage else None
    proposal_sent_stage = await db.lead_stages.find_one(
        {"is_deleted": {"$ne": True}, "pipeline": "sales", "name": {"$regex": "proposal.?sent", "$options": "i"}},
        {"_id": 0},
    )
    proposal_sent_stage_id = proposal_sent_stage["stage_id"] if proposal_sent_stage else None
    deal_closed_stage = await db.lead_stages.find_one(
        {"is_deleted": {"$ne": True}, "pipeline": "sales", "name": {"$regex": "^deal closed$", "$options": "i"}},
        {"_id": 0},
    )
    deal_closed_stage_id = deal_closed_stage["stage_id"] if deal_closed_stage else None

    # Sales are bucketed by their payment/collection date, which may fall
    # outside the lead-intake window above, so fetch won deals independently.
    sale_stage_ids = [sid for sid in (deal_closed_stage_id, invoice_stage_id) if sid]
    sale_leads = []
    if sale_stage_ids:
        sale_leads = await db.leads_v2.find(
            {"is_deleted": {"$ne": True}, "stage_id": {"$in": sale_stage_ids}},
            {"_id": 0, "stage_id": 1, "estimation": 1, "date_of_lead": 1, "created_at": 1,
             "deal_project_amount": 1, "deal_advance_amount": 1, "deal_payment_date": 1},
        ).to_list(200000)

    # Pre-seed every day in the range so gaps show as zero rows, in order.
    buckets = {}
    cur = start_date
    while cur <= end_date:
        key = cur.strftime("%Y-%m-%d")
        buckets[key] = {"date": key, "leads": 0, "appointment": 0, "proposal_shared": 0,
                        "sales": 0, "sales_value": 0.0, "advance_value": 0.0}
        cur += timedelta(days=1)

    def lead_day(l):
        d = (l.get("date_of_lead") or "").strip()
        if d:
            return d[:10]
        ca = l.get("created_at")
        if isinstance(ca, datetime):
            return ca.astimezone(IST).strftime("%Y-%m-%d")
        return None

    for l in leads:
        key = lead_day(l)
        b = buckets.get(key)
        if b is None:
            continue
        b["leads"] += 1
        if l.get("appointment_at"):
            b["appointment"] += 1
        if l.get("quotation_id") or (proposal_sent_stage_id and l.get("stage_id") == proposal_sent_stage_id):
            b["proposal_shared"] += 1

    # Sales land on their payment/collection date. A Deal Closed lead uses
    # deal_payment_date; legacy Invoice Raise (or a Deal Closed with no payment
    # date) falls back to its lead day so it still counts somewhere in range.
    for l in sale_leads:
        pay = (l.get("deal_payment_date") or "").strip()[:10] or lead_day(l)
        b = buckets.get(pay)
        if b is None:
            continue
        b["sales"] += 1
        val = float(l.get("deal_project_amount") or 0) or float(l.get("estimation") or 0)
        b["sales_value"] += val
        b["advance_value"] += float(l.get("deal_advance_amount") or 0)

    days = [buckets[k] for k in sorted(buckets.keys())]
    totals = {
        "leads": sum(d["leads"] for d in days),
        "appointment": sum(d["appointment"] for d in days),
        "proposal_shared": sum(d["proposal_shared"] for d in days),
        "sales": sum(d["sales"] for d in days),
        "sales_value": sum(d["sales_value"] for d in days),
        "advance_value": sum(d["advance_value"] for d in days),
    }
    return {"days": days, "totals": totals}


# ============== SERVICES ROUTES ==============

@leads_v2_router.get("/services")
async def get_services(request: Request):
    """Get all services for dropdown"""
    await get_current_user_from_request(request)
    services = await db.lead_services.find(
        {"is_deleted": {"$ne": True}},
        {"_id": 0}
    ).sort("name", 1).to_list(100)
    
    # Create default services if none exist
    if not services:
        default_services = [
            {"service_id": f"svc_{uuid.uuid4().hex[:8]}", "name": "Website Development"},
            {"service_id": f"svc_{uuid.uuid4().hex[:8]}", "name": "SEO"},
            {"service_id": f"svc_{uuid.uuid4().hex[:8]}", "name": "Social Media Marketing"},
            {"service_id": f"svc_{uuid.uuid4().hex[:8]}", "name": "Meta Ads"},
            {"service_id": f"svc_{uuid.uuid4().hex[:8]}", "name": "Google Ads"},
            {"service_id": f"svc_{uuid.uuid4().hex[:8]}", "name": "Content Marketing"},
            {"service_id": f"svc_{uuid.uuid4().hex[:8]}", "name": "Branding"},
        ]
        for svc in default_services:
            svc["created_at"] = datetime.now(timezone.utc)
            svc["is_deleted"] = False
            await db.lead_services.insert_one(svc)
        services = default_services
    
    return services

@leads_v2_router.post("/services")
async def create_service(request: Request):
    """Create a new service"""
    user = await get_current_user_from_request(request)
    body = await request.json()
    name = body.get("name", "").strip()
    
    if not name:
        raise HTTPException(status_code=400, detail="Service name is required")
    
    # Check if service already exists
    existing = await db.lead_services.find_one({"name": {"$regex": f"^{name}$", "$options": "i"}, "is_deleted": {"$ne": True}})
    if existing:
        raise HTTPException(status_code=400, detail="Service already exists")
    
    service_id = f"svc_{uuid.uuid4().hex[:8]}"
    service_doc = {
        "service_id": service_id,
        "name": name,
        "created_by": user["user_id"],
        "created_at": datetime.now(timezone.utc),
        "is_deleted": False
    }
    
    await db.lead_services.insert_one(service_doc)
    return await db.lead_services.find_one({"service_id": service_id}, {"_id": 0})

# ============== INDUSTRIES ROUTES ==============

@leads_v2_router.get("/industries")
async def get_industries(request: Request):
    """Get all industries for dropdown"""
    await get_current_user_from_request(request)
    industries = await db.lead_industries.find(
        {"is_deleted": {"$ne": True}},
        {"_id": 0}
    ).sort("name", 1).to_list(100)
    
    # Create default industries if none exist
    if not industries:
        default_industries = [
            {"industry_id": f"ind_{uuid.uuid4().hex[:8]}", "name": "Healthcare"},
            {"industry_id": f"ind_{uuid.uuid4().hex[:8]}", "name": "Construction"},
            {"industry_id": f"ind_{uuid.uuid4().hex[:8]}", "name": "Real Estate"},
            {"industry_id": f"ind_{uuid.uuid4().hex[:8]}", "name": "Education"},
            {"industry_id": f"ind_{uuid.uuid4().hex[:8]}", "name": "E-commerce"},
            {"industry_id": f"ind_{uuid.uuid4().hex[:8]}", "name": "Finance"},
            {"industry_id": f"ind_{uuid.uuid4().hex[:8]}", "name": "Technology"},
            {"industry_id": f"ind_{uuid.uuid4().hex[:8]}", "name": "Manufacturing"},
            {"industry_id": f"ind_{uuid.uuid4().hex[:8]}", "name": "Hospitality"},
            {"industry_id": f"ind_{uuid.uuid4().hex[:8]}", "name": "Retail"},
        ]
        for ind in default_industries:
            ind["created_at"] = datetime.now(timezone.utc)
            ind["is_deleted"] = False
            await db.lead_industries.insert_one(ind)
        industries = default_industries
    
    return industries

@leads_v2_router.post("/industries")
async def create_industry(request: Request):
    """Create a new industry"""
    user = await get_current_user_from_request(request)
    body = await request.json()
    name = body.get("name", "").strip()
    
    if not name:
        raise HTTPException(status_code=400, detail="Industry name is required")
    
    # Check if industry already exists
    existing = await db.lead_industries.find_one({"name": {"$regex": f"^{name}$", "$options": "i"}, "is_deleted": {"$ne": True}})
    if existing:
        raise HTTPException(status_code=400, detail="Industry already exists")
    
    industry_id = f"ind_{uuid.uuid4().hex[:8]}"
    industry_doc = {
        "industry_id": industry_id,
        "name": name,
        "created_by": user["user_id"],
        "created_at": datetime.now(timezone.utc),
        "is_deleted": False
    }
    
    await db.lead_industries.insert_one(industry_doc)
    return await db.lead_industries.find_one({"industry_id": industry_id}, {"_id": 0})

# ============== LEAD SOURCES ROUTES ==============

@leads_v2_router.get("/sources")
async def get_sources(request: Request):
    """Get all lead sources for dropdown"""
    await get_current_user_from_request(request)
    sources = await db.lead_sources.find(
        {"is_deleted": {"$ne": True}},
        {"_id": 0}
    ).sort("name", 1).to_list(100)

    # Create default sources if none exist
    if not sources:
        default_sources = [
            {"source_id": f"src_{uuid.uuid4().hex[:8]}", "name": "Website"},
            {"source_id": f"src_{uuid.uuid4().hex[:8]}", "name": "Referral"},
            {"source_id": f"src_{uuid.uuid4().hex[:8]}", "name": "Meta"},
            {"source_id": f"src_{uuid.uuid4().hex[:8]}", "name": "Google"},
            {"source_id": f"src_{uuid.uuid4().hex[:8]}", "name": "Instagram"},
            {"source_id": f"src_{uuid.uuid4().hex[:8]}", "name": "WhatsApp"},
            {"source_id": f"src_{uuid.uuid4().hex[:8]}", "name": "Walk-in"},
            {"source_id": f"src_{uuid.uuid4().hex[:8]}", "name": "Cold Call"},
        ]
        for src in default_sources:
            src["created_at"] = datetime.now(timezone.utc)
            src["is_deleted"] = False
            await db.lead_sources.insert_one(src)
        sources = default_sources

    return sources

@leads_v2_router.post("/sources")
async def create_source(request: Request):
    """Create a new lead source"""
    user = await get_current_user_from_request(request)
    body = await request.json()
    name = body.get("name", "").strip()

    if not name:
        raise HTTPException(status_code=400, detail="Source name is required")

    existing = await db.lead_sources.find_one({"name": {"$regex": f"^{name}$", "$options": "i"}, "is_deleted": {"$ne": True}})
    if existing:
        raise HTTPException(status_code=400, detail="Source already exists")

    source_id = f"src_{uuid.uuid4().hex[:8]}"
    source_doc = {
        "source_id": source_id,
        "name": name,
        "created_by": user["user_id"],
        "created_at": datetime.now(timezone.utc),
        "is_deleted": False
    }

    await db.lead_sources.insert_one(source_doc)
    return await db.lead_sources.find_one({"source_id": source_id}, {"_id": 0})

@leads_v2_router.delete("/sources/{source_id}")
async def delete_source(source_id: str, request: Request):
    """Delete a lead source"""
    await get_current_user_from_request(request)
    await db.lead_sources.update_one(
        {"source_id": source_id},
        {"$set": {"is_deleted": True, "deleted_at": datetime.now(timezone.utc)}}
    )
    # A deleted source's API keys stop working too (see LEAD SOURCE API KEYS).
    await db.lead_api_keys.update_many(
        {"source_id": source_id, "revoked": {"$ne": True}},
        {"$set": {"revoked": True, "revoked_at": datetime.now(timezone.utc)}},
    )
    return {"message": "Source deleted"}

# ============== LOST REASONS ROUTES ==============
# The reason-type list behind the "why was this lead lost" popup (Pre-sales'
# Move to Stage -> Lost). Same accreting-list pattern as Sources/Industries:
# a fixed default set, plus whatever custom "Other" text a user has typed in
# before — each one becomes selectable for the next person too.

@leads_v2_router.get("/lost-reasons")
async def get_lost_reasons(request: Request):
    """Get all lost-reason types for the Lost-stage popup dropdown"""
    await get_current_user_from_request(request)
    reasons = await db.lead_lost_reasons.find(
        {"is_deleted": {"$ne": True}},
        {"_id": 0}
    ).sort("name", 1).to_list(100)

    if not reasons:
        default_reasons = [
            {"reason_id": f"lr_{uuid.uuid4().hex[:8]}", "name": "Language Buffer"},
            {"reason_id": f"lr_{uuid.uuid4().hex[:8]}", "name": "Not Interested"},
            {"reason_id": f"lr_{uuid.uuid4().hex[:8]}", "name": "Hindi"},
            {"reason_id": f"lr_{uuid.uuid4().hex[:8]}", "name": "Low Budget"},
        ]
        for r in default_reasons:
            r["created_at"] = datetime.now(timezone.utc)
            r["is_deleted"] = False
            await db.lead_lost_reasons.insert_one(r)
        reasons = default_reasons

    return reasons

@leads_v2_router.post("/lost-reasons")
async def create_lost_reason(request: Request):
    """Add a new lost-reason type (the "Other" -> custom text flow)"""
    user = await get_current_user_from_request(request)
    body = await request.json()
    name = (body.get("name") or "").strip()

    if not name:
        raise HTTPException(status_code=400, detail="Reason name is required")

    existing = await db.lead_lost_reasons.find_one({"name": {"$regex": f"^{name}$", "$options": "i"}, "is_deleted": {"$ne": True}})
    if existing:
        return existing

    reason_id = f"lr_{uuid.uuid4().hex[:8]}"
    reason_doc = {
        "reason_id": reason_id,
        "name": name,
        "created_by": user["user_id"],
        "created_at": datetime.now(timezone.utc),
        "is_deleted": False,
    }
    await db.lead_lost_reasons.insert_one(reason_doc)
    return await db.lead_lost_reasons.find_one({"reason_id": reason_id}, {"_id": 0})

# ============== TEAM MEMBERS ROUTES ==============

@leads_v2_router.get("/team-members")
async def get_team_members(request: Request):
    """Get team members for Lead Owner dropdown.
    Only returns users who actually have access to the Leads module:
      - super_admin / admin role  → always included
      - any user whose module_access contains 'leads'
    """
    await get_current_user_from_request(request)

    cursor = db.users.find(
        {
            "is_active": True,
            "status": {"$ne": "inactive"},
            "$or": [
                {"role": {"$in": ["super_admin", "admin"]}},
                {"module_access": "leads"},
            ],
        },
        {"_id": 0, "user_id": 1, "name": 1, "email": 1, "role": 1}
    )
    members = await cursor.to_list(200)
    return members

# ============== FOLLOW-UP ROUTES ==============

@leads_v2_router.post("/leads/{lead_id}/followups")
async def add_followup(lead_id: str, request: Request):
    """Add a follow-up to a lead"""
    user = await get_current_user_from_request(request)
    body = await request.json()
    
    remarks = body.get("remarks", "").strip()
    if not remarks:
        raise HTTPException(status_code=400, detail="Remarks are required")
    
    followup = {
        "followup_id": f"fu_{uuid.uuid4().hex[:8]}",
        "remarks": remarks,
        "date": datetime.now(timezone.utc).isoformat(),
        "created_by": user["user_id"],
        "created_by_name": user.get("name", "Unknown")
    }
    
    await db.leads_v2.update_one(
        {"lead_id": lead_id},
        {
            "$push": {"followups": followup},
            "$set": {"updated_at": datetime.now(timezone.utc)}
        }
    )
    
    return await db.leads_v2.find_one({"lead_id": lead_id}, {"_id": 0})

@leads_v2_router.get("/leads/{lead_id}/followups")
async def get_followups(lead_id: str, request: Request):
    """Get all follow-ups for a lead"""
    await get_current_user_from_request(request)
    
    lead = await db.leads_v2.find_one({"lead_id": lead_id}, {"_id": 0, "followups": 1})
    if not lead:
        raise HTTPException(status_code=404, detail="Lead not found")
    
    return lead.get("followups", [])


# ============== IMPORT/EXPORT ROUTES ==============

@leads_v2_router.get("/export")
async def export_leads(request: Request):
    """Export all leads as CSV data"""
    await get_current_user_from_request(request)
    
    leads = await db.leads_v2.find(
        {"is_deleted": {"$ne": True}},
        {"_id": 0}
    ).to_list(10000)
    
    # Get stages for mapping
    stages = await db.lead_stages.find(
        {"is_deleted": {"$ne": True}},
        {"_id": 0}
    ).to_list(100)
    stage_map = {s["stage_id"]: s["name"] for s in stages}
    
    # Get users for lead_owner mapping
    user_ids = list(set([lead.get("lead_owner") for lead in leads if lead.get("lead_owner")]))
    users_map = {}
    if user_ids:
        users = await db.users.find({"user_id": {"$in": user_ids}}, {"_id": 0, "user_id": 1, "name": 1}).to_list(100)
        users_map = {u["user_id"]: u["name"] for u in users}
    
    # Format leads for export
    export_data = []
    for lead in leads:
        export_data.append({
            "name": lead.get("name", ""),
            "email": lead.get("email", ""),
            "phone": lead.get("phone", ""),
            "location": lead.get("location", ""),
            "website": lead.get("website", ""),
            "social_media": lead.get("social_media", ""),
            "source": lead.get("source", ""),
            "lead_owner": users_map.get(lead.get("lead_owner"), ""),
            "service": lead.get("service", ""),
            "priority": lead.get("priority", "Medium"),
            "lead_type": lead.get("lead_type", ""),
            "date_of_lead": lead.get("date_of_lead", ""),
            "industry": lead.get("industry", ""),
            "estimation": lead.get("estimation", ""),
            "quotation_link": lead.get("quotation_link", ""),
            "proposal_link": lead.get("proposal_link", ""),
            "notes": lead.get("notes", ""),
            "stage": stage_map.get(lead.get("stage_id"), ""),
            "created_at": lead.get("created_at", "").isoformat() if lead.get("created_at") else "",
        })
    
    return export_data

@leads_v2_router.get("/template")
async def get_import_template(request: Request):
    """Get CSV template fields for import"""
    await get_current_user_from_request(request)
    
    # Get stages for dropdown options
    stages = await db.lead_stages.find(
        {"is_deleted": {"$ne": True}},
        {"_id": 0, "name": 1}
    ).sort("order", 1).to_list(100)
    stage_names = [s["name"] for s in stages]
    
    # Get services
    services = await db.lead_services.find(
        {"is_deleted": {"$ne": True}},
        {"_id": 0, "name": 1}
    ).to_list(100)
    service_names = [s["name"] for s in services]
    
    # Get industries
    industries = await db.lead_industries.find(
        {"is_deleted": {"$ne": True}},
        {"_id": 0, "name": 1}
    ).to_list(100)
    industry_names = [i["name"] for i in industries]
    
    # Get team members
    users = await db.users.find(
        {"is_active": True},
        {"_id": 0, "name": 1}
    ).to_list(100)
    user_names = [u["name"] for u in users]
    
    template = {
        "columns": [
            {"field": "name", "label": "Name", "required": True, "type": "text"},
            {"field": "email", "label": "Email", "required": False, "type": "email"},
            {"field": "phone", "label": "Phone", "required": False, "type": "text"},
            {"field": "location", "label": "Location", "required": False, "type": "text"},
            {"field": "website", "label": "Website", "required": False, "type": "url"},
            {"field": "social_media", "label": "Social Media", "required": False, "type": "text"},
            {"field": "source", "label": "Source", "required": False, "type": "text"},
            {"field": "lead_owner", "label": "Lead Owner", "required": False, "type": "dropdown", "options": user_names},
            {"field": "service", "label": "Service", "required": False, "type": "dropdown", "options": service_names},
            {"field": "priority", "label": "Priority", "required": False, "type": "dropdown", "options": ["High", "Medium", "Low"]},
            {"field": "lead_type", "label": "Lead Type", "required": False, "type": "dropdown", "options": ["Inbound", "Outbound"]},
            {"field": "date_of_lead", "label": "Date of Lead", "required": False, "type": "date"},
            {"field": "industry", "label": "Industry", "required": False, "type": "dropdown", "options": industry_names},
            {"field": "estimation", "label": "Estimation (Amount)", "required": False, "type": "number"},
            {"field": "quotation_link", "label": "Quotation Link", "required": False, "type": "url"},
            {"field": "proposal_link", "label": "Proposal Link", "required": False, "type": "url"},
            {"field": "notes", "label": "Notes", "required": False, "type": "textarea"},
            {"field": "stage", "label": "Stage", "required": False, "type": "dropdown", "options": stage_names},
        ],
        "sample_row": {
            "name": "John Doe",
            "email": "john@example.com",
            "phone": "+91 98765 43210",
            "location": "Mumbai",
            "website": "https://example.com",
            "social_media": "@johndoe",
            "source": "Website",
            "lead_owner": user_names[0] if user_names else "",
            "service": service_names[0] if service_names else "",
            "priority": "Medium",
            "lead_type": "Inbound",
            "date_of_lead": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
            "industry": industry_names[0] if industry_names else "",
            "estimation": "50000",
            "quotation_link": "",
            "proposal_link": "",
            "notes": "Sample lead",
            "stage": stage_names[0] if stage_names else "",
        }
    }
    
    return template

@leads_v2_router.post("/import")
async def import_leads(request: Request):
    """Import leads from CSV data"""
    user = await get_current_user_from_request(request)
    body = await request.json()
    
    leads_data = body.get("leads", [])
    if not leads_data:
        raise HTTPException(status_code=400, detail="No leads data provided")
    
    # Get stages for mapping
    stages = await db.lead_stages.find(
        {"is_deleted": {"$ne": True}},
        {"_id": 0}
    ).to_list(100)
    stage_map = {s["name"].lower(): s["stage_id"] for s in stages}
    default_stage = stages[0]["stage_id"] if stages else None
    
    # Get users for lead_owner mapping
    users = await db.users.find(
        {"is_active": True},
        {"_id": 0, "user_id": 1, "name": 1}
    ).to_list(100)
    users_map = {u["name"].lower(): u["user_id"] for u in users}
    
    imported_count = 0
    errors = []
    
    for idx, lead_data in enumerate(leads_data):
        try:
            # Skip empty rows
            if not lead_data.get("name"):
                continue
            
            # Map stage name to stage_id
            stage_name = lead_data.get("stage", "").lower().strip()
            stage_id = stage_map.get(stage_name, default_stage)
            
            # Map lead_owner name to user_id
            owner_name = lead_data.get("lead_owner", "").lower().strip()
            lead_owner = users_map.get(owner_name, user["user_id"])
            
            lead_id = f"lead_{uuid.uuid4().hex[:12]}"
            lead_doc = {
                "lead_id": lead_id,
                "name": lead_data.get("name", ""),
                "email": lead_data.get("email", ""),
                "phone": lead_data.get("phone", ""),
                "location": lead_data.get("location", ""),
                "website": lead_data.get("website", ""),
                "social_media": lead_data.get("social_media", ""),
                "source": lead_data.get("source", ""),
                "lead_owner": lead_owner,
                "service": lead_data.get("service", ""),
                "priority": lead_data.get("priority", "Medium"),
                "lead_type": lead_data.get("lead_type", ""),
                "date_of_lead": lead_data.get("date_of_lead", ""),
                "industry": lead_data.get("industry", ""),
                "estimation": float(lead_data.get("estimation", 0)) if lead_data.get("estimation") else 0,
                "quotation_link": lead_data.get("quotation_link", ""),
                "proposal_link": lead_data.get("proposal_link", ""),
                "notes": lead_data.get("notes", ""),
                "stage_id": stage_id,
                "custom_fields": {},
                "followups": [],
                "created_by": user["user_id"],
                "created_at": datetime.now(timezone.utc),
                "updated_at": datetime.now(timezone.utc),
                "is_deleted": False,
            }
            
            await db.leads_v2.insert_one(lead_doc)
            imported_count += 1
            
        except Exception as e:
            errors.append(f"Row {idx + 1}: {str(e)}")
    
    return {
        "imported": imported_count,
        "total": len(leads_data),
        "errors": errors
    }



# ============== ONE-TIME BACKFILL — promote custom_fields → first-class fields ==============
# Safe to re-run; only updates fields that are still empty so manual edits are never overwritten.

@leads_v2_router.post("/leads/backfill-from-custom-fields")
async def backfill_from_custom_fields(request: Request):
    """
    Promote sheet-imported custom_fields (company_name, what_do_you_want_to_do?, phone_number,
    city, website, ...) into the corresponding first-class fields on each lead. Idempotent:
    only fills fields that are still empty, so manual edits made in the UI are preserved.
    """
    from server import get_current_user
    user = await get_current_user(request)
    if not is_admin(user):
        raise HTTPException(status_code=403, detail="Admin only")

    cursor = db.leads_v2.find(
        {"is_deleted": {"$ne": True}},
        {"_id": 0, "lead_id": 1, "custom_fields": 1, "company_name": 1,
         "what_do_you_do": 1, "phone": 1, "location": 1, "website": 1, "email": 1, "name": 1},
    )
    updated = 0
    total = 0

    def _pick(cf: dict, *keys: str) -> str:
        for k in keys:
            v = cf.get(k)
            if v:
                return str(v).strip()
        return ""

    async for ld in cursor:
        total += 1
        cf = ld.get("custom_fields") or {}
        # Normalize cf keys lower-case once for matching
        cf_lower = {str(k).lower(): v for k, v in cf.items()}
        updates: dict = {}
        if not ld.get("company_name"):
            v = _pick(cf_lower, "company_name", "company name", "company", "organization", "business_name")
            if v:
                updates["company_name"] = v
        if not ld.get("what_do_you_do"):
            v = _pick(cf_lower, "what_do_you_want_to_do?", "what_do_you_want_to_do", "what do you do", "what_do_you_do")
            if v:
                updates["what_do_you_do"] = v
        if not ld.get("phone"):
            v = _pick(cf_lower, "phone_number", "phone number", "mobile", "contact")
            if v:
                updates["phone"] = v
        if not ld.get("location"):
            v = _pick(cf_lower, "city", "location", "city/town")
            if v:
                updates["location"] = v
        if not ld.get("website"):
            v = _pick(cf_lower, "website", "site", "url")
            if v:
                updates["website"] = v
        if updates:
            await db.leads_v2.update_one({"lead_id": ld["lead_id"]}, {"$set": updates})
            updated += 1
    return {"scanned": total, "updated": updated, "message": f"Backfill complete — {updated}/{total} leads updated."}


# ============== LEAD SOURCE API KEYS ==============
# Sales Department > Website tab > "Generate API key". The key is pasted into
# an outside system (the company website's Admin > Lead Source page), which
# then POSTs each new enquiry to /public/leads below; the lead lands in
# Pre-sales > Lead tagged with that key's source ("Website"). Only a SHA-256
# of the key is stored: the full key is returned once, when generated.

LEAD_API_KEY_PREFIX = "dlk_"
LEAD_API_CREATOR = "lead_api"  # created_by on every lead that came in through a key


class LeadApiKeyCreate(BaseModel):
    source_id: str = ''
    # Used instead of source_id by Sales Department > Website: the source with
    # this name (any letter case) — created if it doesn't exist yet.
    source_name: str = ''
    label: str = ''


def _hash_api_key(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


def _iso_utc(value: Any) -> Any:
    """Mongo hands back naive UTC datetimes; tag them so the browser shows local time."""
    if isinstance(value, datetime):
        return (value if value.tzinfo else value.replace(tzinfo=timezone.utc)).isoformat()
    return value


def _api_key_out(doc: Dict[str, Any]) -> Dict[str, Any]:
    return {k: _iso_utc(v) for k, v in doc.items() if k not in ("_id", "key_hash")}


async def _require_lead_admin(request: Request) -> dict:
    user = await get_current_user_from_request(request)
    if not is_admin(user):
        raise HTTPException(status_code=403, detail="Only admins can manage API keys")
    return user


async def _find_key_source(source_id: str, source_name: str) -> Optional[dict]:
    """The lead source a key belongs to, by id or (case-insensitive) name."""
    if source_id:
        query: Dict[str, Any] = {"source_id": source_id}
    elif source_name.strip():
        query = {"name": {"$regex": f"^{re.escape(source_name.strip())}$", "$options": "i"}}
    else:
        return None
    return await db.lead_sources.find_one({**query, "is_deleted": {"$ne": True}}, {"_id": 0})


@leads_v2_router.get("/api-keys")
async def list_lead_api_keys(request: Request, source_id: Optional[str] = None, source_name: Optional[str] = None):
    """Active API keys (never the keys themselves — only a short preview)."""
    await _require_lead_admin(request)
    query: Dict[str, Any] = {"revoked": {"$ne": True}}
    if source_id or source_name:
        source = await _find_key_source(source_id or "", source_name or "")
        if not source:
            return []
        query["source_id"] = source["source_id"]
    keys = await db.lead_api_keys.find(query, {"_id": 0, "key_hash": 0}).sort("created_at", -1).to_list(200)
    return [_api_key_out(k) for k in keys]


@leads_v2_router.post("/api-keys")
async def create_lead_api_key(data: LeadApiKeyCreate, request: Request):
    """Generate a key for a lead source. The response is the only time the full key is shown."""
    user = await _require_lead_admin(request)
    source = await _find_key_source(data.source_id, data.source_name)
    if not source and not data.source_id and data.source_name.strip():
        source = {
            "source_id": f"src_{uuid.uuid4().hex[:8]}",
            "name": data.source_name.strip(),
            "created_by": user["user_id"],
            "created_at": datetime.now(timezone.utc),
            "is_deleted": False,
        }
        await db.lead_sources.insert_one(dict(source))
    if not source:
        raise HTTPException(status_code=404, detail="Lead source not found")

    api_key = LEAD_API_KEY_PREFIX + secrets.token_urlsafe(32)
    key_doc = {
        "key_id": f"key_{uuid.uuid4().hex[:12]}",
        "source_id": source["source_id"],
        "source_name": source["name"],
        "label": data.label.strip() or source["name"],
        "key_preview": api_key[:12],
        "key_hash": _hash_api_key(api_key),
        "created_by": user["user_id"],
        "created_by_name": user.get("name", ""),
        "created_at": datetime.now(timezone.utc),
        "last_used_at": None,
        "leads_received": 0,
        "revoked": False,
    }
    await db.lead_api_keys.insert_one(dict(key_doc))
    return {**_api_key_out(key_doc), "api_key": api_key}


@leads_v2_router.delete("/api-keys/{key_id}")
async def revoke_lead_api_key(key_id: str, request: Request):
    """Revoke a key: the outside system's next request with it is rejected."""
    user = await _require_lead_admin(request)
    result = await db.lead_api_keys.update_one(
        {"key_id": key_id, "revoked": {"$ne": True}},
        {"$set": {"revoked": True, "revoked_at": datetime.now(timezone.utc), "revoked_by": user["user_id"]}},
    )
    if result.matched_count == 0:
        raise HTTPException(status_code=404, detail="API key not found")
    return {"message": "API key revoked"}


# ============== PUBLIC LEAD INTAKE (API KEY) ==============
# Called server-to-server by the outside system holding the key — never from
# browser JS, where the key would be visible to every visitor.

LEAD_API_DEDUP_WINDOW = timedelta(hours=24)

# Lead field -> payload keys it may arrive under (first non-empty wins). Every
# other key sent is kept in custom_fields, so nothing the visitor typed is lost.
LEAD_API_FIELD_KEYS = {
    "name": ("name", "full_name", "fullname"),
    "phone": ("phone", "mobile", "phone_number", "contact", "whatsapp"),
    "email": ("email", "email_address"),
    "company_name": ("company_name", "company", "business_name"),
    "location": ("location", "city"),
    "website": ("website", "site", "url"),
    "service": ("service", "services"),
    "what_do_you_do": ("what_do_you_do",),
    "notes": ("notes", "message", "comments", "requirement"),
    "source": ("source", "lead_source"),
    # Which of the sender's forms the lead came through; shown after the
    # source, e.g. "Website/Popup", "Website/Calendar", "Website/WhatsApp".
    "sub_source": ("sub_source",),
}
# The sender's own id for the lead (e.g. its admin-panel row id). Optional,
# but when sent, retries are safe: the same id never creates a second lead.
LEAD_API_ID_KEYS = ("external_id", "website_lead_id")


def _lead_api_value(value: Any) -> str:
    """Form checkboxes (services[]) arrive as lists; everything else as scalars."""
    if isinstance(value, (list, tuple)):
        return ", ".join(str(v).strip() for v in value if str(v).strip())
    return "" if value is None else str(value).strip()


def _phone_key(phone: str) -> str:
    """Last 10 digits, so '+91 98765 43210' and '9876543210' match."""
    digits = "".join(ch for ch in phone if ch.isdigit())
    return digits[-10:]


def _api_key_from_request(request: Request) -> str:
    key = request.headers.get("x-api-key", "").strip()
    if not key:
        auth = request.headers.get("authorization", "")
        if auth.lower().startswith("bearer "):
            key = auth[7:].strip()
    return key


async def _read_lead_api_payload(request: Request) -> Dict[str, str]:
    """Accept JSON (PHP json_encode) or a plain form post (http_build_query)."""
    if "application/json" in request.headers.get("content-type", ""):
        try:
            raw = await request.json()
        except ValueError:
            raise HTTPException(status_code=400, detail="Body is not valid JSON")
        if not isinstance(raw, dict):
            raise HTTPException(status_code=400, detail="Body must be a JSON object")
    else:
        form = await request.form()
        raw = {}
        for key in form.keys():
            values = form.getlist(key)
            raw[key[:-2] if key.endswith("[]") else key] = values if len(values) > 1 else values[0]
    return {str(k).strip().lower(): _lead_api_value(v) for k, v in raw.items()}


async def _match_existing_name(collection, name: str) -> Optional[str]:
    """The stored spelling of `name` in a name-keyed list (sources, services), if present."""
    if not name:
        return None
    existing = await collection.find_one(
        {"name": {"$regex": f"^{re.escape(name)}$", "$options": "i"}, "is_deleted": {"$ne": True}},
        {"_id": 0, "name": 1},
    )
    return existing["name"] if existing else None


async def _api_key_doc(request: Request) -> Dict[str, Any]:
    """The active key the request carries (and mark it used), or 401."""
    api_key = _api_key_from_request(request)
    if not api_key:
        raise HTTPException(status_code=401, detail="Missing API key (send it in the X-API-Key header)")
    key_doc = await db.lead_api_keys.find_one(
        {"key_hash": _hash_api_key(api_key), "revoked": {"$ne": True}}, {"_id": 0}
    )
    if not key_doc:
        raise HTTPException(status_code=401, detail="Invalid or revoked API key")
    await db.lead_api_keys.update_one(
        {"key_id": key_doc["key_id"]}, {"$set": {"last_used_at": datetime.now(timezone.utc)}}
    )
    return key_doc


async def _key_source_name(key_doc: Dict[str, Any]) -> str:
    source = await db.lead_sources.find_one({"source_id": key_doc["source_id"]}, {"_id": 0, "name": 1})
    return source["name"] if source else key_doc["source_name"]


async def _api_lead_source(key_doc: Dict[str, Any], fields: Dict[str, str], now: datetime) -> Tuple[str, str]:
    """(the lead's source, the base it is built on). The base is the key's
    source unless the sender names its own; a sub_source is added after a
    slash ("Website" + "Popup" -> "Website/Popup"). A source the Sources list
    doesn't have yet is added to it, so the Source filter offers it."""
    base = fields["source"] or await _key_source_name(key_doc)
    sub = fields["sub_source"].strip(" /")
    wanted = f"{base}/{sub}" if sub else base
    if not fields["source"] and not sub:
        return base, base  # the key's own source, already in the list
    source = await _match_existing_name(db.lead_sources, wanted)
    if not source:
        source = wanted
        await db.lead_sources.update_one(
            {"name": source, "is_deleted": {"$ne": True}},
            {"$setOnInsert": {
                "source_id": f"src_{uuid.uuid4().hex[:8]}",
                "created_by": LEAD_API_CREATOR,
                "created_at": now,
                "is_deleted": False,
            }},
            upsert=True,
        )
    return source, base


def _lead_api_date(value: str, today: str) -> str:
    """A sender-given YYYY-MM-DD date the lead first came in (e.g. older leads sent later); today otherwise."""
    try:
        parsed = datetime.strptime(value, "%Y-%m-%d").strftime("%Y-%m-%d")
    except ValueError:
        return today
    return parsed if "2000-01-01" <= parsed <= today else today


@leads_v2_router.get("/public/leads")
async def test_api_lead_connection(request: Request):
    """Connection test for the sender: checks the key without creating a lead."""
    key_doc = await _api_key_doc(request)
    source = await _key_source_name(key_doc)
    return {
        "success": True,
        "source": source,
        "message": f"Connected. Leads sent with this key arrive in Pre-sales > Lead with source \"{source}\".",
    }


@leads_v2_router.post("/public/leads")
async def receive_api_lead(request: Request):
    """Create a Pre-sales lead in the 'Lead' stage from an outside system holding an API key."""
    key_doc = await _api_key_doc(request)
    now = datetime.now(timezone.utc)

    payload = await _read_lead_api_payload(request)
    fields: Dict[str, str] = {}
    used_keys = set(LEAD_API_ID_KEYS) | {"date_of_lead"}
    for field, keys in LEAD_API_FIELD_KEYS.items():
        fields[field] = next((payload[k] for k in keys if payload.get(k)), "")
        used_keys.update(keys)
    external_id = next((payload[k] for k in LEAD_API_ID_KEYS if payload.get(k)), "")

    if not (fields["name"] or fields["phone"] or fields["email"]):
        raise HTTPException(status_code=400, detail="Send at least a name, phone or email")

    source, base_source = await _api_lead_source(key_doc, fields, now)

    # --- Duplicate guard: sender retries / double-clicked submit buttons ---
    if external_id:
        # Scoped to the key's source, so regenerating a key keeps the guard.
        existing = await db.leads_v2.find_one(
            {"external_lead_id": external_id, "api_source_id": key_doc["source_id"], "is_deleted": {"$ne": True}},
            {"_id": 0, "lead_id": 1, "source": 1},
        )
        if existing:
            # A lead added before the sender sent a sub_source still says just
            # "Website": sending it again fills in "Website/Popup" etc. A source
            # someone changed by hand is left alone.
            if source != existing.get("source") and (existing.get("source") or "").lower() == base_source.lower():
                await db.leads_v2.update_one(
                    {"lead_id": existing["lead_id"]}, {"$set": {"source": source, "updated_at": now}}
                )
            return {"success": True, "duplicate": True, "lead_id": existing["lead_id"]}
    else:
        email_key = fields["email"].lower()
        phone_key = _phone_key(fields["phone"])
        recent = await db.leads_v2.find(
            {
                "created_by": LEAD_API_CREATOR,
                "created_at": {"$gte": now - LEAD_API_DEDUP_WINDOW},
                "is_deleted": {"$ne": True},
            },
            {"_id": 0, "lead_id": 1, "email": 1, "phone": 1},
        ).to_list(1000)
        for lead in recent:
            if (email_key and (lead.get("email") or "").lower() == email_key) or (
                phone_key and _phone_key(lead.get("phone") or "") == phone_key
            ):
                return {"success": True, "duplicate": True, "lead_id": lead["lead_id"]}

    # --- Stage: Pre-sales "Lead" (the stage the Lead Sheet sync fills) ---
    pre_sales = {"is_deleted": {"$ne": True}, "$and": [_pipeline_match("pre_sales")]}
    stage = await db.lead_stages.find_one(
        {**pre_sales, "name": {"$regex": "^lead$", "$options": "i"}}, {"_id": 0, "stage_id": 1}
    ) or await db.lead_stages.find_one(pre_sales, {"_id": 0, "stage_id": 1}, sort=[("order", 1)])

    # Use the ERP's own spelling of the service so the Services filter matches it.
    service = await _match_existing_name(db.lead_services, fields["service"]) or fields["service"]

    lead_doc = {
        "lead_id": f"lead_{uuid.uuid4().hex[:12]}",
        "name": fields["name"] or fields["phone"] or fields["email"],
        "email": fields["email"],
        "phone": fields["phone"],
        "location": fields["location"],
        "website": fields["website"],
        "social_media": "",
        "company_name": fields["company_name"],
        "what_do_you_do": fields["what_do_you_do"],
        "source": source,
        "lead_owner": "",
        "service": service,
        "priority": "Medium",
        "lead_type": "Inbound",
        "date_of_lead": _lead_api_date(payload.get("date_of_lead", ""), now.astimezone(IST).strftime("%Y-%m-%d")),
        "industry": "",
        "estimation": 0,
        "quotation_link": "",
        "proposal_link": "",
        "notes": fields["notes"],
        "stage_id": stage["stage_id"] if stage else "",
        "custom_fields": {k: v for k, v in payload.items() if k not in used_keys and v},
        "pipeline": "pre_sales",
        "external_lead_id": external_id,
        "api_key_id": key_doc["key_id"],
        "api_source_id": key_doc["source_id"],
        "created_by": LEAD_API_CREATOR,
        "created_at": now,
        "updated_at": now,
        "is_deleted": False,
    }
    await db.leads_v2.insert_one(dict(lead_doc))
    await db.lead_api_keys.update_one({"key_id": key_doc["key_id"]}, {"$inc": {"leads_received": 1}})
    return {"success": True, "duplicate": False, "lead_id": lead_doc["lead_id"]}


# ============== BOSS2026 LEADS -> PRE-SALES ==============
# Boss2026 leads (Marketing > BNI Outreach > Campaigns > Boss2026, pushed in by
# the BOSS event registration site) also land in Pre-sales, in the "Boss 2026"
# stage, flagged is_boss2026 so the leads table shows a red Boss2026 tag beside
# the name wherever the lead moves next. One Pre-sales lead per Boss2026 lead
# (boss2026_lead_id); a phone Pre-sales already has is tagged, not duplicated.

BOSS2026_CREATOR = "boss2026"
BOSS2026_SOURCE = "Boss2026"
BOSS2026_STAGE_NAME = "Boss 2026"
BOSS2026_STAGE_RX = r"^boss\s*2026$"


async def _boss2026_stage_id() -> str:
    """The Pre-sales "Boss 2026" stage (any spacing / letter case); created right after "Lead" if missing."""
    pre_sales = {"is_deleted": {"$ne": True}, "$and": [_pipeline_match("pre_sales")]}
    stage = await db.lead_stages.find_one(
        {**pre_sales, "name": {"$regex": BOSS2026_STAGE_RX, "$options": "i"}}, {"_id": 0, "stage_id": 1}
    )
    if stage:
        return stage["stage_id"]
    lead_stage = await db.lead_stages.find_one(
        {**pre_sales, "name": {"$regex": "^lead$", "$options": "i"}}, {"_id": 0, "order": 1}
    )
    if lead_stage:
        order = lead_stage.get("order", 0) + 1
        await db.lead_stages.update_many({**pre_sales, "order": {"$gte": order}}, {"$inc": {"order": 1}})
    else:
        last = await db.lead_stages.find_one(pre_sales, {"_id": 0, "order": 1}, sort=[("order", -1)])
        order = (last.get("order", 0) + 1) if last else 0
    stage_id = f"stage_{uuid.uuid4().hex[:8]}"
    await db.lead_stages.insert_one({
        "stage_id": stage_id, "name": BOSS2026_STAGE_NAME, "color": "#ef4444", "order": order,
        "pipeline": "pre_sales", "created_at": datetime.now(timezone.utc), "is_deleted": False,
    })
    return stage_id


def _boss2026_time(value: Any) -> datetime:
    """When the Boss2026 lead came in (an ISO string), so backfilled leads keep their real date."""
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    except ValueError:
        return datetime.now(timezone.utc)


def _boss2026_host(boss: Dict[str, Any]) -> Dict[str, str]:
    """The app.drawlead.com host who registered the visitor, as stored on the Pre-sales lead."""
    return {
        "registered_host": (boss.get("registered_host") or "").strip(),
        "registered_host_no": str(boss.get("host_no") or "").strip(),
    }


async def _lead_with_phone(phone: str) -> Optional[Dict[str, Any]]:
    """An active lead whose phone has the same last 10 digits, whatever its formatting."""
    key = _phone_key(phone)
    if len(key) < 10:
        return None
    pattern = r"\D*".join(key) + r"\D*$"
    async for lead in db.leads_v2.find(
        {"is_deleted": {"$ne": True}, "phone": {"$regex": pattern}}, {"_id": 0, "lead_id": 1, "phone": 1}
    ):
        if _phone_key(lead.get("phone") or "") == key:
            return lead
    return None


async def sync_boss2026_presales_lead(boss: Dict[str, Any]) -> Optional[str]:
    """Make sure this Boss2026 lead is in Pre-sales; returns the Pre-sales lead_id.
    A Pre-sales lead already made for it is left as it is (the team may have
    edited or moved it, or deleted it on purpose)."""
    boss_id = boss.get("lead_id")
    if not boss_id:
        return None
    host = _boss2026_host(boss)
    existing = await db.leads_v2.find_one(
        {"boss2026_lead_id": boss_id}, {"_id": 0, "lead_id": 1, "registered_host": 1, "registered_host_no": 1}
    )
    if existing:
        # The registered host is the one detail kept in step: it arrives later
        # for leads sent before the registration site sent it.
        if host["registered_host"] and any(existing.get(k, "") != v for k, v in host.items()):
            await db.leads_v2.update_one({"lead_id": existing["lead_id"]}, {"$set": host})
        return existing["lead_id"]

    phone = f"+{boss['wa_phone']}" if boss.get("wa_phone") else (boss.get("phone") or "")
    same_phone = await _lead_with_phone(phone)
    if same_phone:
        await db.leads_v2.update_one(
            {"lead_id": same_phone["lead_id"]},
            {"$set": {"is_boss2026": True, "boss2026_lead_id": boss_id, "updated_at": datetime.now(timezone.utc),
                      **(host if host["registered_host"] else {})}},
        )
        return same_phone["lead_id"]

    came_in = _boss2026_time(boss.get("created_at"))
    source = await _match_existing_name(db.lead_sources, BOSS2026_SOURCE)
    if not source:
        source = BOSS2026_SOURCE
        await db.lead_sources.update_one(
            {"name": source, "is_deleted": {"$ne": True}},
            {"$setOnInsert": {"source_id": f"src_{uuid.uuid4().hex[:8]}", "created_by": BOSS2026_CREATOR,
                              "created_at": datetime.now(timezone.utc), "is_deleted": False}},
            upsert=True,
        )
    category = boss.get("category") or ""
    lead_doc = {
        "lead_id": f"lead_{uuid.uuid4().hex[:12]}",
        "name": boss.get("name") or phone,
        "email": "",
        "phone": phone,
        "location": "",
        "website": "",
        "social_media": "",
        "company_name": boss.get("industry_name") or "",
        "what_do_you_do": "",
        "source": source,
        "lead_owner": await _next_boss2026_owner(),
        "service": "",
        "priority": "Medium",
        "lead_type": "Inbound",
        "date_of_lead": came_in.astimezone(IST).strftime("%Y-%m-%d"),
        "industry": await _match_existing_name(db.lead_industries, category) or category,
        "estimation": 0,
        "quotation_link": "",
        "proposal_link": "",
        "notes": "",
        "stage_id": await _boss2026_stage_id(),
        "custom_fields": {"preview_link": boss["preview_link"]} if boss.get("preview_link") else {},
        "pipeline": "pre_sales",
        "is_boss2026": True,
        **host,
        "created_by": BOSS2026_CREATOR,
        "created_at": came_in,
        "updated_at": datetime.now(timezone.utc),
        "is_deleted": False,
    }
    # Upsert on boss2026_lead_id so two pushes of the same lead at once still make one.
    await db.leads_v2.update_one({"boss2026_lead_id": boss_id}, {"$setOnInsert": lead_doc}, upsert=True)
    return lead_doc["lead_id"]


async def sync_boss2026_presales_leads(boss_leads: List[Dict[str, Any]]) -> int:
    """sync_boss2026_presales_lead for each; one failure doesn't stop the rest. Returns how many succeeded."""
    done = 0
    for boss in boss_leads:
        try:
            if await sync_boss2026_presales_lead(boss):
                done += 1
        except Exception as e:  # noqa: BLE001 — a Pre-sales copy must never break the Boss2026 import
            logging.warning(f"Boss2026 -> Pre-sales sync failed for {boss.get('lead_id')}: {e}")
    return done


async def backfill_boss2026_presales() -> int:
    """Startup: bring every Boss2026 lead not yet in Pre-sales over (idempotent)."""
    linked = set(await db.leads_v2.distinct("boss2026_lead_id", {"boss2026_lead_id": {"$exists": True}}))
    missing = [b async for b in db.boss2026_leads.find({}, {"_id": 0}) if b.get("lead_id") not in linked]
    return await sync_boss2026_presales_leads(missing) if missing else 0


# ---- Round robin: new Boss2026 leads are given to the chosen owners in turn ----
# Settings live in lead_settings {key: "boss2026_round_robin"}: owner_ids (in
# turn order), enabled, and counter (how many leads it has handed out).

BOSS2026_RR_KEY = "boss2026_round_robin"


async def _next_boss2026_owner() -> str:
    """The next owner in turn, or "" when round robin is off or has nobody."""
    doc = await db.lead_settings.find_one_and_update(
        {"key": BOSS2026_RR_KEY, "enabled": True, "owner_ids.0": {"$exists": True}},
        {"$inc": {"counter": 1}},
        projection={"_id": 0, "owner_ids": 1, "counter": 1},
    )  # returns the document before the $inc: counter is this lead's turn
    if not doc:
        return ""
    owners = doc["owner_ids"]
    return owners[(doc.get("counter") or 0) % len(owners)]


async def _boss2026_unassigned_query() -> Dict[str, Any]:
    return {
        "is_boss2026": True,
        "is_deleted": {"$ne": True},
        "$or": [{"lead_owner": ""}, {"lead_owner": None}, {"lead_owner": {"$exists": False}}],
    }


class Boss2026RoundRobin(BaseModel):
    enabled: bool = False
    owner_ids: List[str] = []


@leads_v2_router.get("/boss2026/round-robin")
async def get_boss2026_round_robin(request: Request):
    await get_current_user_from_request(request)
    doc = await db.lead_settings.find_one({"key": BOSS2026_RR_KEY}, {"_id": 0}) or {}
    return {
        "enabled": bool(doc.get("enabled")),
        "owner_ids": doc.get("owner_ids", []),
        "unassigned": await db.leads_v2.count_documents(await _boss2026_unassigned_query()),
    }


@leads_v2_router.put("/boss2026/round-robin")
async def save_boss2026_round_robin(data: Boss2026RoundRobin, request: Request):
    user = await get_current_user_from_request(request)
    if not is_admin(user):
        raise HTTPException(status_code=403, detail="Only admins can change round robin")
    ids = list(dict.fromkeys(i for i in data.owner_ids if i))
    known = set(await db.users.distinct("user_id", {"user_id": {"$in": ids}, "is_active": True})) if ids else set()
    owner_ids = [i for i in ids if i in known]
    if data.enabled and not owner_ids:
        raise HTTPException(status_code=400, detail="Choose at least one lead owner")
    await db.lead_settings.update_one(
        {"key": BOSS2026_RR_KEY},
        {"$set": {"enabled": data.enabled, "owner_ids": owner_ids, "updated_by": user["user_id"],
                  "updated_at": datetime.now(timezone.utc)},
         "$setOnInsert": {"counter": 0}},
        upsert=True,
    )
    return await get_boss2026_round_robin(request)


@leads_v2_router.post("/boss2026/round-robin/assign-unassigned")
async def assign_unassigned_boss2026(request: Request):
    """Give every Boss2026 lead without an owner to the round robin owners in turn, oldest first."""
    user = await get_current_user_from_request(request)
    if not is_admin(user):
        raise HTTPException(status_code=403, detail="Only admins can assign leads")
    doc = await db.lead_settings.find_one({"key": BOSS2026_RR_KEY}, {"_id": 0}) or {}
    owners = doc.get("owner_ids") or []
    if not owners:
        raise HTTPException(status_code=400, detail="Choose the lead owners and save first")
    leads = await db.leads_v2.find(
        await _boss2026_unassigned_query(), {"_id": 0, "lead_id": 1}
    ).sort("created_at", 1).to_list(20000)
    start = doc.get("counter") or 0
    now = datetime.now(timezone.utc)
    per_owner = {o: 0 for o in owners}
    for i, lead in enumerate(leads):
        owner = owners[(start + i) % len(owners)]
        # Only if still unassigned: someone may have picked an owner meanwhile.
        res = await db.leads_v2.update_one(
            {"lead_id": lead["lead_id"], **(await _boss2026_unassigned_query())},
            {"$set": {"lead_owner": owner, "updated_at": now}},
        )
        per_owner[owner] += res.modified_count
    await db.lead_settings.update_one({"key": BOSS2026_RR_KEY}, {"$inc": {"counter": len(leads)}})
    return {"assigned": sum(per_owner.values()), "per_owner": per_owner}

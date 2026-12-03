"""
WhatsApp Billing & Payments
(Marketing → BNI Outreach → Campaigns → Setup → Billing & Payments)

ADDITIVE AND SAFE. This module never touches the existing WhatsApp Cloud API
integration. It reads the existing collections read-only and adds its own:

  Reads (never written here):
    wa_settings        Cloud API credentials (waba_id / phone_number_id only)
    bni_wa_messages    message log — usage tracking aggregates this
    bni_campaigns      to resolve a message's template + campaign name
    bni_wa_templates   to resolve a template's category

  New collections (owned by this module):
    wa_pricing            country × category price list (configurable ESTIMATES)
    wa_budgets            one doc: monthly / daily / campaign budgets + alerts
    wa_invoices           manually uploaded invoices (base64 file + metadata)
    wa_reconciliations    estimated-vs-invoice reconciliation records
    wa_billing_settings   one doc: billing period, Meta reference, tax %, sync

All costs shown are ESTIMATES derived from the configurable price list. Actual
Meta charges are managed in Meta WhatsApp Manager and are shown only when
verified billing data is supplied. No card numbers / CVV are collected or
stored, and no payment is processed here. Budget controls run in
monitor-and-alert mode only — they never block the existing message sending.
"""
import base64
import re
import uuid
from datetime import datetime, timezone
from typing import List, Optional

from fastapi import APIRouter, HTTPException, Request, Query
from pydantic import BaseModel

# Reuse (read-only) helpers from the existing WhatsApp module. Importing them
# does not modify anything there.
from bni_campaign_routes import _get_settings, _now, _iso

wa_billing_router = APIRouter(prefix="/bni/campaigns/billing", tags=["bni"])

CATEGORIES = ["marketing", "utility", "authentication", "service"]

# Indicative default price list, in the billing currency (default INR). These
# are editable estimates — real Meta prices vary by country/category and change
# over time, so Super Admin / Admin tune them in the Pricing tab.
DEFAULT_PRICING = [
    {"country_code": "*",  "country_name": "Default",        "marketing": 0.80, "utility": 0.35, "authentication": 0.35, "service": 0.0},
    {"country_code": "IN", "country_name": "India",          "marketing": 0.78, "utility": 0.12, "authentication": 0.12, "service": 0.0},
    {"country_code": "US", "country_name": "United States",  "marketing": 2.10, "utility": 0.33, "authentication": 1.12, "service": 0.0},
    {"country_code": "GB", "country_name": "United Kingdom", "marketing": 3.80, "utility": 0.30, "authentication": 0.30, "service": 0.0},
    {"country_code": "AE", "country_name": "UAE",            "marketing": 2.80, "utility": 0.25, "authentication": 0.25, "service": 0.0},
    {"country_code": "SG", "country_name": "Singapore",      "marketing": 3.20, "utility": 0.30, "authentication": 0.30, "service": 0.0},
]

DEFAULT_THRESHOLDS = [50, 75, 90, 100]
DEFAULT_CURRENCY = "INR"
DEFAULT_TAX_PERCENT = 18.0  # e.g. India GST on agency billing; configurable

# Calling-code prefix -> (ISO, name). Longest-prefix match wins. Covers the
# common BNI outreach destinations; unknown prefixes fall back to "Default".
COUNTRY_BY_PREFIX = {
    "1": ("US", "United States"), "7": ("RU", "Russia"), "20": ("EG", "Egypt"),
    "27": ("ZA", "South Africa"), "31": ("NL", "Netherlands"), "33": ("FR", "France"),
    "34": ("ES", "Spain"), "39": ("IT", "Italy"), "44": ("GB", "United Kingdom"),
    "49": ("DE", "Germany"), "55": ("BR", "Brazil"), "60": ("MY", "Malaysia"),
    "61": ("AU", "Australia"), "62": ("ID", "Indonesia"), "63": ("PH", "Philippines"),
    "64": ("NZ", "New Zealand"), "65": ("SG", "Singapore"), "66": ("TH", "Thailand"),
    "81": ("JP", "Japan"), "82": ("KR", "South Korea"), "84": ("VN", "Vietnam"),
    "86": ("CN", "China"), "90": ("TR", "Turkey"), "91": ("IN", "India"),
    "92": ("PK", "Pakistan"), "94": ("LK", "Sri Lanka"), "212": ("MA", "Morocco"),
    "234": ("NG", "Nigeria"), "254": ("KE", "Kenya"), "880": ("BD", "Bangladesh"),
    "965": ("KW", "Kuwait"), "966": ("SA", "Saudi Arabia"), "968": ("OM", "Oman"),
    "971": ("AE", "UAE"), "973": ("BH", "Bahrain"), "974": ("QA", "Qatar"),
}


def _country_from_phone(wa_phone: Optional[str]):
    digits = re.sub(r"\D", "", wa_phone or "")
    for n in (3, 2, 1):
        pref = digits[:n]
        if pref in COUNTRY_BY_PREFIX:
            return COUNTRY_BY_PREFIX[pref]
    return ("*", "Default")


def _norm_category(cat: Optional[str]) -> str:
    c = (cat or "").strip().lower()
    return c if c in CATEGORIES else "marketing"


# ---------------------------------------------------------------- permissions
def _require_admin(user):
    if getattr(user, "role", None) not in ("super_admin", "admin"):
        raise HTTPException(status_code=403, detail="Admin access required")


def _require_super(user):
    if getattr(user, "role", None) != "super_admin":
        raise HTTPException(status_code=403, detail="Super Admin access required")


# ---------------------------------------------------------------- date ranges
def _month_bounds(dt=None):
    dt = dt or _now()
    start = dt.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    nxt = start.replace(year=start.year + 1, month=1) if start.month == 12 \
        else start.replace(month=start.month + 1)
    return start, nxt


def _parse_range(start: Optional[str], end: Optional[str]):
    """Return (start_iso, end_iso) in the same ISO form message timestamps use.
    Defaults to the current calendar month (UTC)."""
    def _to_dt(v, default):
        if not v:
            return default
        try:
            s = v.strip()
            if len(s) == 10:  # YYYY-MM-DD
                return datetime.strptime(s, "%Y-%m-%d").replace(tzinfo=timezone.utc)
            return datetime.fromisoformat(s.replace("Z", "+00:00"))
        except Exception:
            return default
    ms, me = _month_bounds()
    return _iso(_to_dt(start, ms)), _iso(_to_dt(end, me))


# ---------------------------------------------------------------- pricing load
async def _pricing_map(db) -> dict:
    rows = await db.wa_pricing.find({}, {"_id": 0}).to_list(1000)
    if not rows:
        rows = DEFAULT_PRICING
    m = {}
    for r in rows:
        m[r.get("country_code", "*")] = r
    if "*" not in m:
        m["*"] = DEFAULT_PRICING[0]
    return m


def _rate(pricing: dict, country_code: str, category: str) -> float:
    row = pricing.get(country_code) or pricing.get("*") or {}
    try:
        return float(row.get(category, 0.0) or 0.0)
    except Exception:
        return 0.0


async def _billing_settings(db) -> dict:
    doc = await db.wa_billing_settings.find_one({"key": "default"}, {"_id": 0}) or {}
    return {
        "billing_period": doc.get("billing_period", "monthly"),
        "currency": doc.get("currency", DEFAULT_CURRENCY),
        "tax_percent": float(doc.get("tax_percent", DEFAULT_TAX_PERCENT)),
        "meta_billing_reference": doc.get("meta_billing_reference", ""),
        "last_sync_at": doc.get("last_sync_at"),
        "notes": doc.get("notes", ""),
    }


async def _budgets(db) -> dict:
    doc = await db.wa_budgets.find_one({"key": "default"}, {"_id": 0}) or {}
    return {
        "monthly": float(doc.get("monthly", 0) or 0),
        "daily": float(doc.get("daily", 0) or 0),
        "campaign": float(doc.get("campaign", 0) or 0),
        "thresholds": doc.get("thresholds") or DEFAULT_THRESHOLDS,
        "restrict_sending": bool(doc.get("restrict_sending", False)),
        "updated_at": doc.get("updated_at"),
    }


async def _lookup_maps(db):
    """campaign_id -> {name, template_name}; template_name -> category."""
    camps = await db.bni_campaigns.find(
        {}, {"_id": 0, "campaign_id": 1, "name": 1, "template_name": 1}
    ).to_list(5000)
    cmap = {c["campaign_id"]: c for c in camps if c.get("campaign_id")}
    tpls = await db.bni_wa_templates.find({}, {"_id": 0, "name": 1, "category": 1}).to_list(2000)
    tmap = {t["name"]: _norm_category(t.get("category")) for t in tpls if t.get("name")}
    return cmap, tmap


def _enrich(msg: dict, cmap: dict, tmap: dict, pricing: dict):
    camp = cmap.get(msg.get("campaign_id")) or {}
    template_name = camp.get("template_name") or ""
    category = tmap.get(template_name, "marketing")
    iso, cname = _country_from_phone(msg.get("wa_phone"))
    est = _rate(pricing, iso, category)
    return {
        "message_id": msg.get("message_id"),
        "recipient": msg.get("wa_phone"),
        "template_name": template_name,
        "template_category": category,
        "campaign_id": msg.get("campaign_id"),
        "campaign_name": camp.get("name", ""),
        "country_code": iso,
        "country_name": cname,
        "sent_at": msg.get("timestamp"),
        "delivery_status": msg.get("status", "sent"),
        "estimated_cost": round(est, 4),
        "actual_cost": None,  # only when verified Meta billing data is supplied
    }


# ================================================================== STATUS
@wa_billing_router.get("/status")
async def billing_status(request: Request):
    """Connection + billing status. Meta billing/payment method state is NOT
    exposed by the Cloud API, so those are reported as 'managed in Meta' rather
    than invented."""
    from server import get_current_user, db
    await get_current_user(request)
    s = await _get_settings(db)
    bs = await _billing_settings(db)
    configured = bool(s.get("access_token") and s.get("phone_number_id"))
    return {
        "configured": configured,
        "whatsapp_business_account_id": s.get("waba_id", ""),
        "phone_number_id": s.get("phone_number_id", ""),
        "meta_billing_status": "managed_in_meta",       # not verifiable via Cloud API
        "payment_method_status": "managed_in_meta",     # not verifiable via Cloud API
        "billing_period": bs["billing_period"],
        "currency": bs["currency"],
        "meta_billing_reference": bs["meta_billing_reference"],
        "outstanding_balance": None,                    # only from a verified source
        "last_sync_at": bs["last_sync_at"],
        "meta_billing_settings_url": "https://business.facebook.com/billing_hub/accounts",
        "whatsapp_manager_url": "https://business.facebook.com/wa/manage/home/",
        "note": "Estimated costs are computed from your configurable price list. "
                "Actual charges and payment methods are managed in Meta WhatsApp Manager.",
    }


@wa_billing_router.put("/settings")
async def update_billing_settings(request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)
    _require_admin(user)
    data = await request.json()
    allowed = {k: data[k] for k in ("billing_period", "currency", "tax_percent",
                                    "meta_billing_reference", "notes") if k in data}
    if "tax_percent" in allowed:
        allowed["tax_percent"] = max(0.0, float(allowed["tax_percent"]))
    allowed["updated_at"] = _iso()
    await db.wa_billing_settings.update_one({"key": "default"}, {"$set": allowed}, upsert=True)
    return await _billing_settings(db)


@wa_billing_router.post("/sync")
async def mark_synced(request: Request):
    """Records a 'last synchronised' timestamp for the dashboard. Does not call
    Meta billing APIs (none are available for message pricing)."""
    from server import get_current_user, db
    await get_current_user(request)
    now = _iso()
    await db.wa_billing_settings.update_one({"key": "default"}, {"$set": {"last_sync_at": now}}, upsert=True)
    return {"last_sync_at": now}


# ================================================================== PRICING
class PricingRow(BaseModel):
    country_code: str
    country_name: Optional[str] = ""
    marketing: float = 0.0
    utility: float = 0.0
    authentication: float = 0.0
    service: float = 0.0


class PricingUpdate(BaseModel):
    rows: List[PricingRow]


@wa_billing_router.get("/pricing")
async def get_pricing(request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    rows = await db.wa_pricing.find({}, {"_id": 0}).to_list(1000)
    if not rows:
        rows = DEFAULT_PRICING
    bs = await _billing_settings(db)
    rows = sorted(rows, key=lambda r: (r.get("country_code") != "*", r.get("country_code", "")))
    return {"currency": bs["currency"], "categories": CATEGORIES, "rows": rows}


@wa_billing_router.put("/pricing")
async def put_pricing(payload: PricingUpdate, request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)
    _require_admin(user)
    rows = [r.dict() for r in payload.rows]
    if not any(r["country_code"] == "*" for r in rows):
        rows.insert(0, DEFAULT_PRICING[0])
    await db.wa_pricing.delete_many({})
    if rows:
        for r in rows:
            r["updated_at"] = _iso()
        await db.wa_pricing.insert_many(rows)
    return await get_pricing(request)


# ================================================================== USAGE
@wa_billing_router.get("/usage")
async def usage(
    request: Request,
    start: Optional[str] = Query(None),
    end: Optional[str] = Query(None),
    campaign_id: Optional[str] = Query(None),
    category: Optional[str] = Query(None),
    country: Optional[str] = Query(None),
    limit: int = Query(500, le=5000),
):
    """Read-only per-message usage from the existing message log."""
    from server import get_current_user, db
    await get_current_user(request)
    s_iso, e_iso = _parse_range(start, end)
    q = {"direction": "out", "timestamp": {"$gte": s_iso, "$lt": e_iso}}
    if campaign_id:
        q["campaign_id"] = campaign_id
    cmap, tmap = await _lookup_maps(db)
    pricing = await _pricing_map(db)
    rows = []
    cursor = db.bni_wa_messages.find(q, {"_id": 0}).sort("timestamp", -1)
    async for m in cursor:
        r = _enrich(m, cmap, tmap, pricing)
        if category and r["template_category"] != _norm_category(category):
            continue
        if country and r["country_code"] != country:
            continue
        rows.append(r)
        if len(rows) >= limit:
            break
    return {"start": s_iso, "end": e_iso, "count": len(rows), "items": rows}


# ================================================================== COSTS
@wa_billing_router.get("/costs")
async def costs(
    request: Request,
    start: Optional[str] = Query(None),
    end: Optional[str] = Query(None),
):
    """Estimated cost dashboard aggregated over the period (current month by
    default). All figures are ESTIMATES from the price list."""
    from server import get_current_user, db
    await get_current_user(request)
    s_iso, e_iso = _parse_range(start, end)
    cmap, tmap = await _lookup_maps(db)
    pricing = await _pricing_map(db)
    bs = await _billing_settings(db)

    total_messages = 0
    total_cost = 0.0
    by_category = {c: {"messages": 0, "cost": 0.0} for c in CATEGORIES}
    by_country = {}
    by_campaign = {}
    by_day = {}
    by_status = {}

    q = {"direction": "out", "timestamp": {"$gte": s_iso, "$lt": e_iso}}
    cursor = db.bni_wa_messages.find(
        q, {"_id": 0, "wa_phone": 1, "campaign_id": 1, "timestamp": 1, "status": 1}
    ).limit(50000)
    async for m in cursor:
        r = _enrich(m, cmap, tmap, pricing)
        cost = r["estimated_cost"]
        total_messages += 1
        total_cost += cost
        cat = r["template_category"]
        by_category[cat]["messages"] += 1
        by_category[cat]["cost"] += cost
        cc = r["country_code"]
        by_country.setdefault(cc, {"country_code": cc, "country_name": r["country_name"], "messages": 0, "cost": 0.0})
        by_country[cc]["messages"] += 1
        by_country[cc]["cost"] += cost
        cid = r["campaign_id"] or "—"
        by_campaign.setdefault(cid, {"campaign_id": cid, "campaign_name": r["campaign_name"] or "Direct / inbox", "messages": 0, "cost": 0.0})
        by_campaign[cid]["messages"] += 1
        by_campaign[cid]["cost"] += cost
        day = (r["sent_at"] or "")[:10]
        by_day.setdefault(day, 0.0)
        by_day[day] += cost
        st = r["delivery_status"]
        by_status[st] = by_status.get(st, 0) + 1

    tax = round(total_cost * bs["tax_percent"] / 100.0, 2)

    def _round_list(d):
        out = list(d.values())
        for x in out:
            x["cost"] = round(x["cost"], 2)
        return out

    for c in by_category.values():
        c["cost"] = round(c["cost"], 2)

    return {
        "start": s_iso, "end": e_iso,
        "currency": bs["currency"],
        "tax_percent": bs["tax_percent"],
        "estimated": True,
        "total_messages": total_messages,
        "estimated_cost": round(total_cost, 2),
        "estimated_tax": tax,
        "estimated_total_with_tax": round(total_cost + tax, 2),
        "by_category": [{"category": k, **v} for k, v in by_category.items()],
        "by_country": sorted(_round_list(by_country), key=lambda x: -x["cost"]),
        "by_campaign": sorted(_round_list(by_campaign), key=lambda x: -x["cost"]),
        "by_day": [{"date": k, "cost": round(v, 2)} for k, v in sorted(by_day.items())],
        "by_status": by_status,
    }


# ================================================================== BUDGETS
class BudgetUpdate(BaseModel):
    monthly: Optional[float] = None
    daily: Optional[float] = None
    campaign: Optional[float] = None
    thresholds: Optional[List[int]] = None
    restrict_sending: Optional[bool] = None


async def _month_estimated_spend(db) -> float:
    s_iso, e_iso = [_iso(x) for x in _month_bounds()]
    cmap, tmap = await _lookup_maps(db)
    pricing = await _pricing_map(db)
    total = 0.0
    cursor = db.bni_wa_messages.find(
        {"direction": "out", "timestamp": {"$gte": s_iso, "$lt": e_iso}},
        {"_id": 0, "wa_phone": 1, "campaign_id": 1},
    ).limit(50000)
    async for m in cursor:
        total += _enrich(m, cmap, tmap, pricing)["estimated_cost"]
    return round(total, 2)


@wa_billing_router.get("/budgets")
async def get_budgets(request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    b = await _budgets(db)
    bs = await _billing_settings(db)
    spent = await _month_estimated_spend(db)
    pct = round(spent / b["monthly"] * 100, 1) if b["monthly"] else 0.0
    return {
        **b,
        "currency": bs["currency"],
        "month_estimated_spend": spent,
        "month_used_percent": pct,
        "mode": "monitor_and_alert",
        "note": "Monitoring and alerts only — sending is never blocked by this module.",
    }


@wa_billing_router.put("/budgets")
async def put_budgets(payload: BudgetUpdate, request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)
    _require_admin(user)
    data = {k: v for k, v in payload.dict().items() if v is not None}
    # The optional send-restriction flag may only be toggled by Super Admin.
    if "restrict_sending" in data and getattr(user, "role", None) != "super_admin":
        data.pop("restrict_sending")
    data["updated_at"] = _iso()
    await db.wa_budgets.update_one({"key": "default"}, {"$set": data}, upsert=True)
    return await get_budgets(request)


@wa_billing_router.get("/alerts")
async def alerts(request: Request):
    """Computed spending alerts for the current month (monitoring only)."""
    from server import get_current_user, db
    await get_current_user(request)
    b = await _budgets(db)
    spent = await _month_estimated_spend(db)
    monthly = b["monthly"]
    pct = round(spent / monthly * 100, 1) if monthly else 0.0
    crossed = [t for t in sorted(b["thresholds"]) if monthly and pct >= t]
    level = crossed[-1] if crossed else 0
    return {
        "monthly_budget": monthly,
        "month_estimated_spend": spent,
        "used_percent": pct,
        "thresholds": sorted(b["thresholds"]),
        "crossed": crossed,
        "current_level": level,
        "status": "over_budget" if monthly and pct >= 100 else ("warning" if level else "ok"),
        "mode": "monitor_and_alert",
    }


# ================================================================== INVOICES
@wa_billing_router.get("/invoices")
async def list_invoices(request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    return await db.wa_invoices.find({}, {"_id": 0, "file_b64": 0}).sort("uploaded_at", -1).to_list(500)


@wa_billing_router.get("/invoices/{invoice_id}/file")
async def get_invoice_file(invoice_id: str, request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    inv = await db.wa_invoices.find_one({"invoice_id": invoice_id}, {"_id": 0})
    if not inv or not inv.get("file_b64"):
        raise HTTPException(status_code=404, detail="No file for this invoice")
    return {"file_name": inv.get("file_name"), "content_type": inv.get("content_type"), "file_b64": inv["file_b64"]}


class InvoiceCreate(BaseModel):
    number: Optional[str] = ""
    vendor: Optional[str] = "Meta Platforms"
    period_start: Optional[str] = ""
    period_end: Optional[str] = ""
    amount: float = 0.0
    currency: Optional[str] = DEFAULT_CURRENCY
    status: Optional[str] = "received"
    notes: Optional[str] = ""
    file_name: Optional[str] = None
    content_type: Optional[str] = None
    # Base64 of the uploaded file (the frontend reads it with FileReader). Using
    # JSON+base64 keeps the app's existing storage pattern and adds no new
    # server dependency (no python-multipart).
    file_b64: Optional[str] = None


@wa_billing_router.post("/invoices")
async def upload_invoice(payload: InvoiceCreate, request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)
    _require_admin(user)
    file_b64 = payload.file_b64 or None
    if file_b64:
        # base64 is ~1.33x the raw size; cap at ~8MB raw.
        if len(file_b64) > 11 * 1024 * 1024:
            raise HTTPException(status_code=400, detail="Invoice file must be 8MB or smaller")
        try:
            base64.b64decode(file_b64.split(",")[-1], validate=True)
        except Exception:
            raise HTTPException(status_code=400, detail="Invoice file is not valid base64")
    doc = {
        "invoice_id": uuid.uuid4().hex,
        "number": payload.number or "", "vendor": payload.vendor or "",
        "period_start": payload.period_start or "", "period_end": payload.period_end or "",
        "amount": float(payload.amount or 0), "currency": payload.currency or DEFAULT_CURRENCY,
        "status": payload.status or "received",
        "notes": payload.notes or "",
        "file_name": payload.file_name, "content_type": payload.content_type, "file_b64": file_b64,
        "uploaded_by": getattr(user, "email", None),
        "uploaded_at": _iso(),
    }
    await db.wa_invoices.insert_one(doc)
    doc.pop("file_b64", None)
    return doc


@wa_billing_router.delete("/invoices/{invoice_id}")
async def delete_invoice(invoice_id: str, request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)
    _require_admin(user)
    await db.wa_invoices.delete_one({"invoice_id": invoice_id})
    return {"success": True}


# ================================================================== RECONCILIATION
class ReconciliationCreate(BaseModel):
    period_start: Optional[str] = None
    period_end: Optional[str] = None
    invoice_id: Optional[str] = None
    invoice_total: float = 0.0
    notes: Optional[str] = ""


@wa_billing_router.get("/reconciliation")
async def list_reconciliation(request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    return await db.wa_reconciliations.find({}, {"_id": 0}).sort("created_at", -1).to_list(500)


@wa_billing_router.post("/reconciliation")
async def create_reconciliation(payload: ReconciliationCreate, request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)
    _require_admin(user)
    s_iso, e_iso = _parse_range(payload.period_start, payload.period_end)
    # Estimated spend for the period.
    cmap, tmap = await _lookup_maps(db)
    pricing = await _pricing_map(db)
    est = 0.0
    cursor = db.bni_wa_messages.find(
        {"direction": "out", "timestamp": {"$gte": s_iso, "$lt": e_iso}},
        {"_id": 0, "wa_phone": 1, "campaign_id": 1},
    ).limit(50000)
    async for m in cursor:
        est += _enrich(m, cmap, tmap, pricing)["estimated_cost"]
    est = round(est, 2)
    diff = round(float(payload.invoice_total or 0) - est, 2)
    doc = {
        "recon_id": uuid.uuid4().hex,
        "period_start": s_iso, "period_end": e_iso,
        "invoice_id": payload.invoice_id,
        "estimated_total": est,
        "invoice_total": round(float(payload.invoice_total or 0), 2),
        "difference": diff,
        "status": "matched" if abs(diff) < 0.01 else "mismatch",
        "notes": payload.notes or "",
        "created_by": getattr(user, "email", None),
        "created_at": _iso(),
    }
    await db.wa_reconciliations.insert_one(doc)
    doc.pop("_id", None)
    return doc


@wa_billing_router.delete("/reconciliation/{recon_id}")
async def delete_reconciliation(recon_id: str, request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)
    _require_admin(user)
    await db.wa_reconciliations.delete_one({"recon_id": recon_id})
    return {"success": True}

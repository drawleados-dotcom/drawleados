"""
BNI Outreach — WhatsApp Campaigns (Meta WhatsApp Cloud API)

Sends approved WhatsApp template messages to BNI Outreach members picked by
business category, tracks delivery/read receipts and replies through Meta's
webhook, and reports response + one-to-one conversion per campaign and per
category.

Meta only lets a business START a conversation with a pre-approved template;
free-text messages are allowed only within 24 hours of the member's last
message. So campaigns always send a template (with {{1}}, {{2}}… filled from
each member's record), and the Inbox reply box only works inside that window.

Collections:
  wa_settings              one doc {"key": "default"} — Cloud API credentials
  bni_wa_templates         synced copy of the WABA's message templates
  bni_campaigns            a campaign: template + variable mapping + audience
  bni_campaign_recipients  one row per (campaign, outreach member)
  bni_wa_messages          every inbound/outbound WhatsApp message (inbox)

Credentials can also come from env vars (WHATSAPP_ACCESS_TOKEN,
WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_WABA_ID, WHATSAPP_VERIFY_TOKEN,
WHATSAPP_APP_SECRET); a value saved from the Setup screen wins.
"""
import asyncio
import hashlib
import hmac
import json
import io
import logging
import os
import re
import secrets
import uuid
from datetime import datetime, timezone, timedelta
from typing import Dict, List, Optional
from zoneinfo import ZoneInfo
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import PlainTextResponse, Response
from pydantic import BaseModel

from bni_outreach_routes import _guess_location_type, _sync_cross_chapter_oto
from leads_v2_routes import sync_boss2026_presales_leads

logger = logging.getLogger(__name__)

bni_campaign_router = APIRouter(prefix="/bni/campaigns", tags=["bni"])

DEFAULT_API_VERSION = "v21.0"
SEND_INTERVAL_SECONDS = 1.0       # gap between sends — gentle on number quality
RUNNER_LEASE_SECONDS = 60         # a runner whose heartbeat is older is presumed dead
SCHEDULER_TICK_SECONDS = 30       # how often scheduled campaigns are checked
DEFAULT_TIMEZONE = "Asia/Kolkata"

# Calling-code prefix -> time zone, for "send at 11 AM in each member's own
# country". Countries spanning several zones get their main business zone
# (US/Canada -> New York, Australia -> Sydney, Russia -> Moscow…). Unknown
# prefixes fall back to the default time zone in Setup.
PHONE_TIMEZONES = {
    "1": "America/New_York", "7": "Europe/Moscow", "20": "Africa/Cairo", "27": "Africa/Johannesburg",
    "30": "Europe/Athens", "31": "Europe/Amsterdam", "32": "Europe/Brussels", "33": "Europe/Paris",
    "34": "Europe/Madrid", "39": "Europe/Rome", "40": "Europe/Bucharest", "41": "Europe/Zurich",
    "43": "Europe/Vienna", "44": "Europe/London", "45": "Europe/Copenhagen", "46": "Europe/Stockholm",
    "47": "Europe/Oslo", "48": "Europe/Warsaw", "49": "Europe/Berlin", "52": "America/Mexico_City",
    "55": "America/Sao_Paulo", "60": "Asia/Kuala_Lumpur", "61": "Australia/Sydney", "62": "Asia/Jakarta",
    "63": "Asia/Manila", "64": "Pacific/Auckland", "65": "Asia/Singapore", "66": "Asia/Bangkok",
    "81": "Asia/Tokyo", "82": "Asia/Seoul", "84": "Asia/Ho_Chi_Minh", "86": "Asia/Shanghai",
    "90": "Europe/Istanbul", "91": "Asia/Kolkata", "92": "Asia/Karachi", "93": "Asia/Kabul",
    "94": "Asia/Colombo", "95": "Asia/Yangon", "98": "Asia/Tehran",
    "212": "Africa/Casablanca", "233": "Africa/Accra", "234": "Africa/Lagos", "254": "Africa/Nairobi",
    "255": "Africa/Dar_es_Salaam", "256": "Africa/Kampala", "351": "Europe/Lisbon", "353": "Europe/Dublin",
    "852": "Asia/Hong_Kong", "853": "Asia/Macau", "855": "Asia/Phnom_Penh", "880": "Asia/Dhaka",
    "886": "Asia/Taipei", "960": "Indian/Maldives", "961": "Asia/Beirut", "962": "Asia/Amman",
    "964": "Asia/Baghdad", "965": "Asia/Kuwait", "966": "Asia/Riyadh", "968": "Asia/Muscat",
    "971": "Asia/Dubai", "972": "Asia/Jerusalem", "973": "Asia/Bahrain", "974": "Asia/Qatar",
    "975": "Asia/Thimphu", "977": "Asia/Kathmandu",
}
REPLY_WINDOW_HOURS = 24

# Values a template variable can be filled from — keys of a bni_outreach row,
# plus "custom" (same fixed text for everyone).
VARIABLE_SOURCES = ["name", "phone", "preview_link", "brand_name", "category_name", "chapter_name", "location", "custom"]
# Friendly tokens accepted when writing a new template in the OS.
TOKEN_SOURCES = {
    "name": "name", "member": "name", "member_name": "name",
    "company": "brand_name", "brand": "brand_name", "brand_name": "brand_name",
    "category": "category_name", "chapter": "chapter_name", "location": "location",
    "phone": "phone", "phone_number": "phone", "industry_name": "brand_name", "preview_link": "preview_link",
}
SAMPLE_VALUES = {
    "name": "Hitesh", "brand_name": "Hitesh Electrical", "category_name": "Electrical Contractor",
    "chapter_name": "Gazelles", "location": "Dubai", "custom": "sample",
    "phone": "+919876543210", "preview_link": "https://example.com/preview/kumar",
}

# Strong references to running sender tasks (asyncio only keeps weak ones).
_TASKS = set()

RESPONSE_STATUSES = ["Pending", "Replied", "Interested", "Not Interested", "Scheduled One to One", "One to One Completed"]
_RESPONSE_RANK = {"Pending": 0, "Replied": 1, "Interested": 2, "Not Interested": 2, "Scheduled One to One": 3, "One to One Completed": 4}
_SEND_RANK = {"queued": 0, "sending": 0, "failed": 0, "sent": 1, "delivered": 2, "read": 3}
OPT_OUT_WORDS = {"stop", "unsubscribe", "stop messages", "remove me"}

# Meta error codes worth explaining in plain words.
_META_ERRORS = {
    131026: "Not deliverable — the number may not be on WhatsApp.",
    131047: "More than 24 hours since the member's last message — send a template instead.",
    131049: "Meta held this marketing message back (per-user marketing limit). Try again in a few days.",
    132001: "Template not found for this language — sync templates and check it's approved.",
    132000: "Template variable count doesn't match.",
    131056: "Too many messages to this number in a short time.",
    190: "Access token expired or invalid — update it in Setup.",
    100: "Invalid parameter — check Phone Number ID / WABA ID in Setup.",
}


# ============================ pure helpers (unit-tested) ============================

def normalize_phone(raw: str, country_code: str = "") -> str:
    """Turn a free-text phone into WhatsApp's digits-only international form.
    A leading + or 00 means the number already carries its country code; a
    leading 0 or a short (<=10 digit) number gets `country_code` prepended.
    Returns "" when the result can't be a real number."""
    raw = (raw or "").strip()
    digits = re.sub(r"\D", "", raw)
    if not digits:
        return ""
    cc = re.sub(r"\D", "", country_code or "")
    if raw.startswith("+"):
        pass
    elif digits.startswith("00"):
        digits = digits[2:]
    elif digits.startswith("0"):
        digits = cc + digits.lstrip("0") if cc else ""
    elif len(digits) <= 10:
        digits = cc + digits if cc else ""
    return digits if 8 <= len(digits) <= 15 else ""


def convert_tokens(body: str):
    """Rewrite friendly {{name}}/{{company}}/… tokens into Meta's positional
    {{1}}, {{2}}… (in order of first appearance). Returns (text, variable_map)
    where variable_map[i] is the outreach field that fills {{i+1}}. Raises
    ValueError on an unknown token."""
    var_map: List[str] = []

    def repl(m):
        token = m.group(1).strip().lower().replace(" ", "_")
        if token.isdigit():
            raise ValueError("Use named tokens like {{name}} instead of {{1}}")
        source = TOKEN_SOURCES.get(token)
        if not source:
            raise ValueError(f"Unknown token {{{{{m.group(1)}}}}} — use {{{{name}}}}, {{{{company}}}}, {{{{category}}}}, {{{{chapter}}}} or {{{{location}}}}")
        if source not in var_map:
            var_map.append(source)
        return "{{" + str(var_map.index(source) + 1) + "}}"

    return re.sub(r"\{\{\s*([^}]+?)\s*\}\}", repl, body or ""), var_map


def count_variables(text: str) -> int:
    nums = [int(n) for n in re.findall(r"\{\{\s*(\d+)\s*\}\}", text or "")]
    return max(nums) if nums else 0


def variable_values(entry: dict, variables: list) -> List[str]:
    """The text for each template variable for one member. Meta rejects empty
    parameters, so blanks fall back to the variable's fallback (or "there")."""
    out = []
    for v in variables:
        src = v.get("source") or "custom"
        val = (v.get("value") or "") if src == "custom" else (entry.get(src) or "")
        val = " ".join(str(val).split())
        out.append(val or (v.get("fallback") or "").strip() or "there")
    return out


def render_body(body: str, values: List[str]) -> str:
    def repl(m):
        i = int(m.group(1)) - 1
        return values[i] if 0 <= i < len(values) else m.group(0)
    return re.sub(r"\{\{\s*(\d+)\s*\}\}", repl, body or "")


def effective_response(recipient_status: str, outreach_status: str) -> str:
    """A recipient's response status, advanced by what's since happened on the
    outreach row itself (someone may mark the one-to-one in the Outreach tab
    or the BNI module instead of here)."""
    current = recipient_status or "Pending"
    mapped = {
        "Scheduled One to One": "Scheduled One to One",
        "One to One Completed": "One to One Completed",
        "Not Interested": "Not Interested",
    }.get(outreach_status or "")
    if not mapped:
        return current
    if mapped == "Not Interested":
        return mapped if current in ("Pending", "Replied", "Interested") else current
    return mapped if _RESPONSE_RANK[mapped] > _RESPONSE_RANK.get(current, 0) else current


def inbound_text(msg: dict) -> str:
    """Readable text for any inbound webhook message type."""
    t = msg.get("type")
    if t == "text":
        return (msg.get("text") or {}).get("body", "")
    if t == "button":
        return (msg.get("button") or {}).get("text", "")
    if t == "interactive":
        inter = msg.get("interactive") or {}
        return (inter.get("button_reply") or inter.get("list_reply") or {}).get("title", "")
    if t in ("image", "video", "document", "audio", "sticker"):
        caption = (msg.get(t) or {}).get("caption", "")
        return f"[{t}] {caption}".strip()
    if t == "location":
        return "[location]"
    if t == "reaction":
        return f"[reaction {(msg.get('reaction') or {}).get('emoji', '')}]".strip()
    return f"[{t or 'message'}]"


def classify_reply(text: str, is_button: bool) -> Optional[str]:
    """Response status implied by a reply. Quick-reply buttons are explicit;
    free text only maps opt-outs — everything else is just "Replied" and is
    left for a human to judge."""
    t = " ".join((text or "").lower().split())
    if t in OPT_OUT_WORDS:
        return "Not Interested"
    if is_button:
        if re.search(r"\b(not|no|later|busy)\b", t):
            return "Not Interested"
        if re.search(r"\b(interested|yes|sure|meet|call|ok)\b", t):
            return "Interested"
    return None


def valid_timezone(tz: str) -> bool:
    try:
        ZoneInfo(tz)
        return bool(tz)
    except Exception:
        return False


def timezone_for_phone(wa_phone: str, default_tz: str = DEFAULT_TIMEZONE) -> str:
    """Member's time zone from the calling code of their (normalized) number —
    longest matching prefix wins, so 971 beats 9."""
    digits = re.sub(r"\D", "", wa_phone or "")
    for n in (3, 2, 1):
        tz = PHONE_TIMEZONES.get(digits[:n])
        if tz:
            return tz
    return default_tz if valid_timezone(default_tz) else DEFAULT_TIMEZONE


def local_to_utc(date_str: str, time_str: str, tz: str) -> datetime:
    """Wall-clock date + HH:MM in `tz` -> aware UTC datetime. Raises ValueError
    on a malformed date/time or unknown zone."""
    d = datetime.strptime(f"{date_str} {time_str}", "%Y-%m-%d %H:%M")
    return d.replace(tzinfo=ZoneInfo(tz)).astimezone(timezone.utc)


def verify_signature(app_secret: str, body: bytes, header: str) -> bool:
    if not app_secret:
        return True
    expected = "sha256=" + hmac.new(app_secret.encode(), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header or "")


def _meta_error(resp_json: dict) -> str:
    err = (resp_json or {}).get("error") or {}
    code = err.get("code")
    friendly = _META_ERRORS.get(code)
    # Meta's own explanation names the bad field (e.g. which parameter is
    # invalid), so it's always shown — the friendly hint alone hides it.
    meta_reason = (
        err.get("error_user_msg")
        or (err.get("error_data") or {}).get("details")
        or err.get("message")
        or ""
    )
    base = friendly or meta_reason or "Unknown error from Meta"
    reason = f" Meta says: {meta_reason}" if friendly and meta_reason else ""
    # Subcode + fbtrace_id are what Meta support / the error-code docs need.
    ids = ", ".join(
        f"{label} {err[key]}" for key, label in (("error_subcode", "subcode"), ("fbtrace_id", "fbtrace_id")) if err.get(key)
    )
    return f"{base} (code {code}{', ' + ids if ids else ''}){reason}" if code else base


async def _debug_token(client, s: dict) -> dict:
    try:
        r = await client.get(_graph(s, "debug_token"), params={"input_token": _clean_token(s["access_token"])}, headers=_auth(s))
        return (r.json() if r.content else {}).get("data") or {}
    except Exception:
        return {}


def _granted_targets(d: dict) -> Dict[str, List[str]]:
    """scope -> asset IDs the token is limited to (WABA IDs for the two
    WhatsApp scopes). A scope missing here applies to every assigned asset."""
    return {g["scope"]: g.get("target_ids") or [] for g in d.get("granular_scopes") or [] if g.get("scope")}


async def _token_diagnosis(client, s: dict) -> str:
    """Ask Meta what the saved token can do — whether it carries
    whatsapp_business_management (needed to read/create templates; sending
    only needs whatsapp_business_messaging) and which WABAs each scope covers.
    Best effort: returns "" if Meta won't say."""
    d = await _debug_token(client, s)
    if not d:
        return ""
    scopes = d.get("scopes") or []
    has_mgmt = "whatsapp_business_management" in scopes
    parts = [
        f"Token: {d.get('type') or 'unknown type'}, {'valid' if d.get('is_valid') else 'NOT valid'}",
        f"whatsapp_business_management permission: {'yes' if has_mgmt else 'NO — template sync/create needs it'}",
    ]
    targets = _granted_targets(d)
    if "business_management" not in scopes:
        parts.append("business_management permission: no (portfolio WABA listing may come back empty)")
    for scope, label in (("whatsapp_business_messaging", "can message for"), ("whatsapp_business_management", "can manage templates for")):
        ids = targets.get(scope)
        if ids:
            note = "" if s.get("waba_id") in ids else f" — saved WABA {s.get('waba_id')} is NOT one of them"
            parts.append(f"WABAs this token {label}: {', '.join(ids)}{note}")
    return " Token check → " + "; ".join(parts) + "."


def _now():
    return datetime.now(timezone.utc)


def _iso(dt=None):
    # Fixed microsecond precision so these strings sort correctly against
    # Meta's whole-second webhook timestamps (see _ts).
    return (dt or _now()).isoformat(timespec="microseconds")


# ============================ settings ============================

async def _get_settings(db) -> dict:
    doc = await db.wa_settings.find_one({"key": "default"}, {"_id": 0}) or {}
    env = {
        "access_token": os.environ.get("WHATSAPP_ACCESS_TOKEN", ""),
        "phone_number_id": os.environ.get("WHATSAPP_PHONE_NUMBER_ID", ""),
        "waba_id": os.environ.get("WHATSAPP_WABA_ID", ""),
        "verify_token": os.environ.get("WHATSAPP_VERIFY_TOKEN", ""),
        "app_secret": os.environ.get("WHATSAPP_APP_SECRET", ""),
        "app_id": os.environ.get("WHATSAPP_APP_ID", ""),
    }
    s = {k: doc.get(k) or v for k, v in env.items()}
    s["api_version"] = doc.get("api_version") or DEFAULT_API_VERSION
    s["local_country_code"] = doc.get("local_country_code") or "91"
    s["international_country_code"] = doc.get("international_country_code") or "971"
    s["daily_send_cap"] = int(doc.get("daily_send_cap") or 250)
    s["default_timezone"] = doc.get("default_timezone") or DEFAULT_TIMEZONE
    return s


def _require_configured(s: dict, need_waba: bool = False):
    missing = [k for k in (["access_token", "phone_number_id"] + (["waba_id"] if need_waba else [])) if not s.get(k)]
    if missing:
        raise HTTPException(status_code=400, detail="WhatsApp isn't connected yet — fill " + ", ".join(missing) + " in Campaigns → Setup.")


def _graph(s: dict, path: str) -> str:
    return f"https://graph.facebook.com/{s['api_version']}/{path.lstrip('/')}"


def _clean_token(raw: str) -> str:
    """Tokens pasted from Meta can carry a newline/space or a "Bearer " prefix;
    either one silently breaks the Authorization header."""
    tok = re.sub(r"\s+", "", raw or "")
    return re.sub(r"^(bearer)+", "", tok, flags=re.IGNORECASE)


def _auth(s: dict) -> dict:
    return {"Authorization": f"Bearer {_clean_token(s['access_token'])}"}


def _mask(token: str) -> str:
    return f"{token[:6]}…{token[-4:]}" if len(token or "") > 12 else ("set" if token else "")


def _phone_for(entry: dict, s: dict) -> str:
    loc_type = entry.get("location_type") or _guess_location_type(entry.get("location", ""))
    cc = s["international_country_code"] if loc_type == "international" else s["local_country_code"]
    for field in ("phone", "phone2"):
        p = normalize_phone(entry.get(field, ""), cc)
        if p:
            return p
    return ""


class SettingsUpdate(BaseModel):
    app_id: Optional[str] = None
    access_token: Optional[str] = None   # blank / omitted = keep the saved one
    phone_number_id: Optional[str] = None
    waba_id: Optional[str] = None
    verify_token: Optional[str] = None
    app_secret: Optional[str] = None     # blank / omitted = keep the saved one
    api_version: Optional[str] = None
    local_country_code: Optional[str] = None
    international_country_code: Optional[str] = None
    daily_send_cap: Optional[int] = None
    default_timezone: Optional[str] = None  # used for unknown country codes + as the default "one time zone"


def _public_settings(s: dict) -> dict:
    return {
        "configured": bool(s.get("access_token") and s.get("phone_number_id")),
        "phone_number_id": s.get("phone_number_id", ""),
        "waba_id": s.get("waba_id", ""),
        "app_id": s.get("app_id", ""),
        "access_token_masked": _mask(s.get("access_token", "")),
        "verify_token": s.get("verify_token", ""),
        "app_secret_set": bool(s.get("app_secret")),
        "api_version": s["api_version"],
        "local_country_code": s["local_country_code"],
        "international_country_code": s["international_country_code"],
        "daily_send_cap": s["daily_send_cap"],
        "default_timezone": s["default_timezone"],
        "webhook_path": "/api/bni/campaigns/webhook",
    }


@bni_campaign_router.get("/settings")
async def get_settings(request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    return _public_settings(await _get_settings(db))


@bni_campaign_router.put("/settings")
async def update_settings(payload: SettingsUpdate, request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    data = {}
    for k, v in payload.dict().items():
        if v is None:
            continue
        if isinstance(v, str):
            v = _clean_token(v) if k == "access_token" else v.strip()
            if k in ("access_token", "app_secret") and not v:
                continue
        data[k] = v
    if "default_timezone" in data and not valid_timezone(data["default_timezone"]):
        raise HTTPException(status_code=400, detail=f"Unknown time zone: {data['default_timezone']}")
    if "daily_send_cap" in data and data["daily_send_cap"] < 1:
        raise HTTPException(status_code=400, detail="Daily send cap must be at least 1")
    if not data:
        raise HTTPException(status_code=400, detail="Nothing to update")
    data["updated_at"] = _iso()
    await db.wa_settings.update_one({"key": "default"}, {"$set": data}, upsert=True)
    return _public_settings(await _get_settings(db))


@bni_campaign_router.post("/settings/test")
async def test_settings(request: Request):
    """Ask Meta about the configured number — proves the token + Phone Number
    ID work and shows the number's quality rating and messaging tier. When a
    WABA ID is set, also checks it is a WhatsApp Business Account the token can
    read and that the phone number belongs to it — templates are created on the
    WABA, so a wrong WABA ID only shows up as a vague error at submit time."""
    from server import get_current_user, db
    await get_current_user(request)
    s = await _get_settings(db)
    _require_configured(s)
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.get(
            _graph(s, s["phone_number_id"]),
            params={"fields": "display_phone_number,verified_name,quality_rating,messaging_limit_tier,code_verification_status"},
            headers=_auth(s),
        )
        data = resp.json() if resp.content else {}
        if resp.status_code != 200:
            raise HTTPException(status_code=400, detail=_meta_error(data))

        waba_id = s.get("waba_id")
        if waba_id:
            wrong_id_hint = (
                "Use the WhatsApp Business Account ID shown in Meta → WhatsApp → API Setup "
                "(not the App ID, Business portfolio ID or Phone Number ID)."
            )
            if waba_id == s["phone_number_id"]:
                raise HTTPException(status_code=400, detail=f"WABA ID is the same as the Phone Number ID. {wrong_id_hint}")
            # Same request Sync templates makes, so a pass here means Sync works.
            tresp = await client.get(
                _graph(s, f"{waba_id}/message_templates"),
                params={"fields": "name,status", "limit": 1},
                headers=_auth(s),
            )
            tdata = tresp.json() if tresp.content else {}
            if tresp.status_code != 200:
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"Phone number works, but GET {s['api_version']}/{waba_id}/message_templates failed: "
                        f"{_meta_error(tdata)}{await _token_diagnosis(client, s)}"
                    ),
                )
            wresp = await client.get(
                _graph(s, f"{waba_id}/phone_numbers"),
                params={"fields": "id,display_phone_number"},
                headers=_auth(s),
            )
            wdata = wresp.json() if wresp.content else {}
            if wresp.status_code != 200:
                raise HTTPException(
                    status_code=400,
                    detail=f"Phone number works, but WABA ID {waba_id} can't be used: {_meta_error(wdata)} {wrong_id_hint}",
                )
            numbers = wdata.get("data") or []
            if s["phone_number_id"] not in {n.get("id") for n in numbers}:
                listed = ", ".join(f"{n.get('display_phone_number')} (ID {n.get('id')})" for n in numbers) or "none"
                raise HTTPException(
                    status_code=400,
                    detail=f"Phone Number ID {s['phone_number_id']} isn't in WABA {waba_id}. Numbers in that WABA: {listed}.",
                )
            data["waba_ok"] = True
    return data


class WabaDiscover(BaseModel):
    business_id: str


def _meta_err_fields(resp_json: dict) -> dict:
    err = (resp_json or {}).get("error") or {}
    return {
        "code": err.get("code"),
        "subcode": err.get("error_subcode"),
        "type": err.get("type"),
        "fbtrace_id": err.get("fbtrace_id"),
        "message": err.get("error_user_msg") or err.get("message") or "Unknown error from Meta",
    }


@bni_campaign_router.post("/settings/discover-waba")
async def discover_waba(payload: WabaDiscover, request: Request):
    """Read-only: with the saved token, list the WABAs of a Business portfolio,
    find which one holds the saved Phone Number ID, and test /message_templates
    on it. Every Graph call is reported with Meta's code, subcode and
    fbtrace_id so a mismatch between the saved WABA ID and the real one shows."""
    from server import get_current_user, db
    await get_current_user(request)
    s = await _get_settings(db)
    _require_configured(s)
    business_id = re.sub(r"\D", "", payload.business_id or "")
    if not business_id:
        raise HTTPException(status_code=400, detail="Enter the Business portfolio ID (digits only)")

    steps = []

    async def call(client, path, params):
        resp = await client.get(_graph(s, path), params=params, headers=_auth(s))
        data = resp.json() if resp.content else {}
        ok = resp.status_code == 200
        steps.append({
            "call": f"GET {s['api_version']}/{path}",
            "ok": ok,
            "count": len(data.get("data") or []) if ok else None,
            "error": None if ok else _meta_err_fields(data),
        })
        return data if ok else None

    wabas = {}
    async with httpx.AsyncClient(timeout=30.0) as client:
        for edge, source in (("owned_whatsapp_business_accounts", "owned"), ("client_whatsapp_business_accounts", "shared with you")):
            data = await call(client, f"{business_id}/{edge}", {"fields": "id,name", "limit": 100})
            for w in (data or {}).get("data") or []:
                wabas.setdefault(w["id"], {"id": w["id"], "name": w.get("name", ""), "source": source})
        # The token's own grants name the WABAs it was given — this finds the
        # production WABA even when the portfolio listing comes back empty.
        token_targets = _granted_targets(await _debug_token(client, s))
        for scope, label in (("whatsapp_business_messaging", "token: messaging access"), ("whatsapp_business_management", "token: template access")):
            for wid in token_targets.get(scope, []):
                wabas.setdefault(wid, {"id": wid, "name": "", "source": label})
        if s.get("waba_id") and s["waba_id"] not in wabas:
            wabas[s["waba_id"]] = {"id": s["waba_id"], "name": "", "source": "saved in Setup (not returned by the portfolio or token)"}

        for w in wabas.values():
            data = await call(client, f"{w['id']}/phone_numbers", {"fields": "id,display_phone_number,verified_name"})
            numbers = (data or {}).get("data") or []
            w["phone_numbers"] = [
                {"id": n.get("id"), "display": n.get("display_phone_number"), "name": n.get("verified_name")} for n in numbers
            ]
            w["has_saved_phone"] = s["phone_number_id"] in {n.get("id") for n in numbers}
            w["is_saved_waba"] = w["id"] == s.get("waba_id")
            if w["has_saved_phone"] or w["is_saved_waba"]:
                data = await call(client, f"{w['id']}/message_templates", {"fields": "name,status,language", "limit": 5})
                w["templates_ok"] = data is not None
                w["templates"] = [
                    {"name": t.get("name"), "status": t.get("status"), "language": t.get("language")}
                    for t in (data or {}).get("data") or []
                ]
                w["templates_error"] = None if data is not None else steps[-1]["error"]
        token_check = (await _token_diagnosis(client, s)).replace(" Token check → ", "").strip()

    match = next((w["id"] for w in wabas.values() if w.get("has_saved_phone")), None)
    return {
        "business_id": business_id,
        "api_version": s["api_version"],
        "phone_number_id": s["phone_number_id"],
        "saved_waba_id": s.get("waba_id", ""),
        "matching_waba_id": match,
        "wabas": list(wabas.values()),
        "steps": steps,
        "token_check": token_check,
    }


@bni_campaign_router.post("/settings/token-check")
async def token_check(request: Request):
    """Run GET /v27.0/{waba}/message_templates from the server with the exact
    saved token, and report — without revealing the token — whether it had
    stray whitespace or a pasted "Bearer" prefix, the Authorization header's
    shape, and which app/system user the token belongs to (to compare with
    the token used in Graph API Explorer)."""
    from server import get_current_user, db
    await get_current_user(request)
    s = await _get_settings(db)
    _require_configured(s, need_waba=True)
    doc = await db.wa_settings.find_one({"key": "default"}, {"_id": 0, "access_token": 1}) or {}
    raw = s["access_token"]
    clean = _clean_token(raw)
    header = _auth(s)["Authorization"]
    token_report = {
        "source": "saved in Setup" if doc.get("access_token") else "WHATSAPP_ACCESS_TOKEN env var",
        "length_saved": len(raw),
        "length_used": len(clean),
        "leading_or_trailing_whitespace": raw != raw.strip(),
        "inner_whitespace_or_newlines": bool(re.search(r"\s", raw.strip())),
        "had_bearer_prefix": bool(re.match(r"\s*bearer", raw, re.IGNORECASE)),
        "authorization_header": f"Bearer {_mask(clean)}",
        "bearer_prefix_count": len(re.findall(r"bearer", header, re.IGNORECASE)),
    }
    v27 = {**s, "api_version": "v27.0"}
    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.get(
            _graph(v27, f"{s['waba_id']}/message_templates"),
            params={"fields": "name,status,language", "limit": 10},
            headers=_auth(s),
        )
        data = resp.json() if resp.content else {}
        dbg = await _debug_token(client, v27)
    ok = resp.status_code == 200
    return {
        "call": f"GET v27.0/{s['waba_id']}/message_templates",
        "ok": ok,
        "http_status": resp.status_code,
        "templates": [
            {"name": t.get("name"), "status": t.get("status"), "language": t.get("language")} for t in data.get("data") or []
        ] if ok else [],
        "error": None if ok else _meta_err_fields(data),
        "token": token_report,
        "token_owner": {
            "type": dbg.get("type"),
            "app_id": dbg.get("app_id"),
            "app_name": dbg.get("application"),
            "user_id": dbg.get("user_id"),
            "is_valid": dbg.get("is_valid"),
            "scopes": dbg.get("scopes") or [],
            "granted_waba_ids": _granted_targets(dbg),
        },
    }


# ============================ templates ============================

def _https_url(value: str) -> bool:
    try:
        parts = urlsplit(value)
        return bool(parts.scheme == "https" and parts.hostname and not parts.username and not parts.password
                    and not any(ch.isspace() for ch in value) and "{{" not in value and len(value) <= 2000)
    except ValueError:
        return False


@bni_campaign_router.post("/template-images")
async def upload_template_image(request: Request):
    """Persist a small image and obtain Meta's template approval sample handle."""
    from server import get_current_user, db
    user = await get_current_user(request)
    s = await _get_settings(db)
    _require_configured(s, need_waba=True)
    content = bytearray()
    async for chunk in request.stream():
        content.extend(chunk)
        if len(content) > 5 * 1024 * 1024:
            raise HTTPException(status_code=400, detail="Choose a JPEG or PNG image under 5 MB")
    content = bytes(content)
    mime = "image/png" if content.startswith(b"\x89PNG\r\n\x1a\n") else "image/jpeg" if content.startswith(b"\xff\xd8\xff") else ""
    if not mime:
        raise HTTPException(status_code=400, detail="Choose a JPEG or PNG image")
    from PIL import Image, UnidentifiedImageError
    try:
        with Image.open(io.BytesIO(content)) as decoded:
            if decoded.format not in ("PNG", "JPEG"):
                raise ValueError("Unsupported image")
            decoded.verify()
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        raise HTTPException(status_code=400, detail="The image is damaged or too large to decode. Choose another JPEG or PNG.")
    async with httpx.AsyncClient(timeout=30.0) as client:
        app_id = s.get("app_id")
        if not app_id:
            debug = await client.get(_graph(s, "debug_token"), params={"input_token": _clean_token(s["access_token"])}, headers=_auth(s))
            app_id = (debug.json().get("data") or {}).get("app_id") if debug.status_code == 200 else None
        if not app_id:
            raise HTTPException(status_code=400, detail="Add your Meta App ID in Campaigns > Setup to upload template images")
        session = await client.post(_graph(s, f"{app_id}/uploads"),
                                    params={"file_name": "template.png" if mime == "image/png" else "template.jpg",
                                            "file_length": len(content), "file_type": mime}, headers=_auth(s))
        data = session.json()
        if session.status_code not in (200, 201) or not data.get("id"):
            raise HTTPException(status_code=400, detail=_meta_error(data))
        uploaded = await client.post(_graph(s, data["id"]), content=content,
                                     headers={"Authorization": f"OAuth {_clean_token(s['access_token'])}", "file_offset": "0", "Content-Type": mime})
        data = uploaded.json()
        if uploaded.status_code not in (200, 201) or not data.get("h"):
            raise HTTPException(status_code=400, detail=_meta_error(data))
    image_id = uuid.uuid4().hex
    await db.bni_template_images.insert_one({"image_id": image_id, "content": content, "mime": mime,
                                            "handle": data["h"], "created_by": user.user_id, "created_at": _iso()})
    return {"image_id": image_id, "url": _image_url(request, image_id)}


def _image_url(request: Request, image_id: str) -> str:
    url = str(request.url_for("get_template_image", image_id=image_id))
    if request.headers.get("x-forwarded-proto", "").split(",")[0].strip() == "https":
        url = url.replace("http://", "https://", 1)
    return url


@bni_campaign_router.get("/template-images/{image_id}", name="get_template_image")
async def get_template_image(image_id: str):
    # Unguessable public asset URL: Meta must fetch the header when sending.
    from server import db
    image = await db.bni_template_images.find_one({"image_id": image_id})
    if not image:
        raise HTTPException(status_code=404, detail="Image not found")
    return Response(content=bytes(image["content"]), media_type=image["mime"],
                    headers={"Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff"})


def _parse_template(t: dict) -> dict:
    body, header, footer, buttons = "", None, "", []
    supported, reason = True, ""
    for c in t.get("components") or []:
        ctype = (c.get("type") or "").upper()
        if ctype == "BODY":
            body = c.get("text", "")
        elif ctype == "HEADER":
            header = {"format": c.get("format"), "text": c.get("text", "")}
            if c.get("format") not in ("TEXT", "IMAGE"):
                supported, reason = False, f"{c.get('format', '').lower()} headers aren't supported for campaigns yet"
            elif count_variables(c.get("text", "")):
                supported, reason = False, "header variables aren't supported for campaigns yet"
        elif ctype == "FOOTER":
            footer = c.get("text", "")
        elif ctype == "BUTTONS":
            for b in c.get("buttons") or []:
                buttons.append({"type": b.get("type"), "text": b.get("text", ""), "url": b.get("url", "")})
                if b.get("type") == "URL" and "{{" in (b.get("url") or ""):
                    supported, reason = False, "dynamic URL buttons aren't supported for campaigns yet"
    return {
        "meta_template_id": t.get("id", ""),
        "name": t.get("name", ""),
        "language": t.get("language", ""),
        "status": t.get("status", ""),
        "category": t.get("category", ""),
        "body": body,
        "header": header,
        "footer": footer,
        "buttons": buttons,
        "variable_count": count_variables(body),
        "supported": supported,
        "unsupported_reason": reason,
        "rejected_reason": t.get("rejected_reason", ""),
    }


@bni_campaign_router.get("/templates")
async def list_templates(request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    return await db.bni_wa_templates.find({}, {"_id": 0}).sort("name", 1).to_list(1000)


@bni_campaign_router.post("/templates/sync")
async def sync_templates(request: Request):
    """Pull every template (and its approval status) from the WABA. Keeps the
    OS-side variable mapping of templates that were written here."""
    from server import get_current_user, db
    await get_current_user(request)
    s = await _get_settings(db)
    _require_configured(s, need_waba=True)
    fetched = []
    url = _graph(s, f"{s['waba_id']}/message_templates")
    params = {"fields": "id,name,language,status,category,components,rejected_reason", "limit": 100}
    async with httpx.AsyncClient(timeout=30.0) as client:
        while url:
            resp = await client.get(url, params=params, headers=_auth(s))
            data = resp.json() if resp.content else {}
            if resp.status_code != 200:
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"GET {s['api_version']}/{s['waba_id']}/message_templates failed: "
                        f"{_meta_error(data)}{await _token_diagnosis(client, s)}"
                    ),
                )
            fetched.extend(data.get("data") or [])
            url = (data.get("paging") or {}).get("next")
            params = None  # the `next` URL already carries them
    existing = {(t["name"], t["language"]): t for t in await db.bni_wa_templates.find({}, {"_id": 0}).to_list(1000)}
    now = _iso()
    keep = []
    for raw in fetched:
        parsed = _parse_template(raw)
        key = (parsed["name"], parsed["language"])
        old = existing.get(key) or {}
        var_map = old.get("variable_map") or (["name"] + ["custom"] * (parsed["variable_count"] - 1) if parsed["variable_count"] else [])
        parsed.update({
            "template_id": old.get("template_id") or f"watpl_{uuid.uuid4().hex[:10]}",
            "variable_map": var_map[:parsed["variable_count"]] + ["custom"] * max(0, parsed["variable_count"] - len(var_map)),
            "created_in_os": old.get("created_in_os", False),
            "synced_at": now,
        })
        await db.bni_wa_templates.update_one({"name": key[0], "language": key[1]}, {"$set": parsed}, upsert=True)
        keep.append(key)
    # Templates deleted in Meta disappear here too.
    for key in set(existing) - set(keep):
        await db.bni_wa_templates.delete_one({"name": key[0], "language": key[1]})
    approved = sum(1 for t in fetched if t.get("status") == "APPROVED")
    return {"total": len(fetched), "approved": approved}


class TemplateCreate(BaseModel):
    name: str
    language: str = "en"
    category: str = "MARKETING"   # MARKETING | UTILITY
    body: str                     # with {{name}}, {{company}}, {{category}}, {{chapter}}, {{location}}
    footer: str = ""
    quick_replies: List[str] = []  # e.g. ["Interested", "Not now"]
    image_id: str = ""
    booking_url: str = ""
    booking_button_text: str = "Book a free consultation"
    source: str = "outreach"


async def _template_components(db, payload, text_header=None):
    """Validate a template written in the OS and build Meta's components.
    Returns (components, body, var_map, buttons, image)."""
    try:
        body, var_map = convert_tokens(payload.body.strip())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not body:
        raise HTTPException(status_code=400, detail="Message body is required")
    if re.match(r"^\s*\{\{", body) or re.search(r"\}\}\s*[.!?]?\s*$", body):
        raise HTTPException(status_code=400, detail="Meta rejects a message that starts or ends with a variable — add some words before/after it.")
    replies = [r.strip()[:25] for r in payload.quick_replies if r.strip()][:3]
    booking_url = payload.booking_url.strip()
    if booking_url and not _https_url(booking_url):
        raise HTTPException(status_code=400, detail="Booking URL must be a complete HTTPS URL without variables")
    if booking_url and not 1 <= len(payload.booking_button_text.strip()) <= 25:
        raise HTTPException(status_code=400, detail="Button text must be between 1 and 25 characters")
    if len(body) > 1024:
        raise HTTPException(status_code=400, detail="Message body must be at most 1024 characters")
    image = None
    if payload.image_id:
        image = await db.bni_template_images.find_one({"image_id": payload.image_id})
        if not image:
            raise HTTPException(status_code=400, detail="Upload the template image again")

    body_component = {"type": "BODY", "text": body}
    if var_map:
        body_component["example"] = {"body_text": [[SAMPLE_VALUES[v] for v in var_map]]}
    components = [body_component]
    if image:
        components.insert(0, {"type": "HEADER", "format": "IMAGE", "example": {"header_handle": [image["handle"]]}})
    elif text_header:
        components.insert(0, {"type": "HEADER", "format": "TEXT", "text": text_header})
    if payload.footer.strip():
        components.append({"type": "FOOTER", "text": payload.footer.strip()[:60]})
    buttons = ([{"type": "URL", "text": payload.booking_button_text.strip(), "url": booking_url}] if booking_url else [])
    buttons.extend({"type": "QUICK_REPLY", "text": r} for r in replies)
    if buttons:
        components.append({"type": "BUTTONS", "buttons": buttons})
    return components, body, var_map, buttons, image


@bni_campaign_router.post("/templates")
async def create_template(payload: TemplateCreate, request: Request):
    """Write a message in the OS and submit it to Meta for approval."""
    from server import get_current_user, db
    user = await get_current_user(request)
    s = await _get_settings(db)
    _require_configured(s, need_waba=True)
    name = payload.name.strip().lower().replace(" ", "_")
    if not re.fullmatch(r"[a-z0-9_]{1,512}", name):
        raise HTTPException(status_code=400, detail="Template name: lowercase letters, numbers and underscores only")
    if payload.category not in ("MARKETING", "UTILITY"):
        raise HTTPException(status_code=400, detail="Category must be MARKETING or UTILITY")
    components, body, var_map, buttons, image = await _template_components(db, payload)

    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.post(
            _graph(s, f"{s['waba_id']}/message_templates"),
            json={"name": name, "language": payload.language, "category": payload.category, "components": components},
            headers=_auth(s),
        )
    data = resp.json() if resp.content else {}
    if resp.status_code not in (200, 201):
        raise HTTPException(status_code=400, detail=_meta_error(data))

    doc = {
        "template_id": f"watpl_{uuid.uuid4().hex[:10]}",
        "meta_template_id": data.get("id", ""),
        "name": name,
        "language": payload.language,
        "status": data.get("status") or "PENDING",
        "category": data.get("category") or payload.category,
        "body": body,
        "header": {"format": "IMAGE"} if image else None,
        "image_id": payload.image_id,
        "image_url": _image_url(request, payload.image_id) if image else "",
        "source": payload.source,
        "footer": payload.footer.strip(),
        "buttons": buttons,
        "variable_count": len(var_map),
        "variable_map": var_map,
        "supported": True,
        "unsupported_reason": "",
        "rejected_reason": "",
        "created_in_os": True,
        "created_by": user.user_id,
        "synced_at": _iso(),
    }
    await db.bni_wa_templates.update_one({"name": name, "language": payload.language}, {"$set": doc}, upsert=True)
    return doc


@bni_campaign_router.put("/templates/{template_id}")
async def edit_template(template_id: str, payload: TemplateCreate, request: Request):
    """Edit an existing template in Meta (name and language can't change).
    Meta re-reviews the edit; an approved template can be edited once a day,
    up to 10 times a month, and its category can't change."""
    from server import get_current_user, db
    user = await get_current_user(request)
    s = await _get_settings(db)
    _require_configured(s, need_waba=True)
    tpl = await db.bni_wa_templates.find_one({"template_id": template_id}, {"_id": 0})
    if not tpl:
        raise HTTPException(status_code=404, detail="Template not found — sync templates first")
    if not tpl.get("meta_template_id"):
        raise HTTPException(status_code=400, detail="This template has no Meta ID yet — sync templates, then edit it")
    header = tpl.get("header") or {}
    text_header = header.get("text") if header.get("format") == "TEXT" and not count_variables(header.get("text", "")) else None
    components, body, var_map, buttons, image = await _template_components(db, payload, text_header=text_header)
    edit = {"components": components}
    category_changed = payload.category in ("MARKETING", "UTILITY") and payload.category != tpl.get("category")
    if category_changed:
        if tpl.get("status") == "APPROVED":
            raise HTTPException(status_code=400, detail="Meta doesn't allow changing the category of an approved template")
        edit["category"] = payload.category

    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.post(_graph(s, tpl["meta_template_id"]), json=edit, headers=_auth(s))
    data = resp.json() if resp.content else {}
    if resp.status_code not in (200, 201) or data.get("success") is False:
        raise HTTPException(status_code=400, detail=_meta_error(data))

    update = {
        "status": "PENDING",
        "category": payload.category if category_changed else tpl.get("category"),
        "body": body,
        "header": {"format": "IMAGE"} if image else ({"format": "TEXT", "text": text_header} if text_header else None),
        "image_id": payload.image_id if image else "",
        "image_url": _image_url(request, payload.image_id) if image else "",
        "footer": payload.footer.strip(),
        "buttons": buttons,
        "variable_count": len(var_map),
        "variable_map": var_map,
        "supported": True,
        "unsupported_reason": "",
        "rejected_reason": "",
        "edited_by": user.user_id,
        "edited_at": _iso(),
        "synced_at": _iso(),
    }
    await db.bni_wa_templates.update_one({"template_id": template_id}, {"$set": update})
    return {**tpl, **update}


# ============================ audience ============================

class AudienceFilter(BaseModel):
    source: str = "outreach"             # outreach = BNI Outreach rows | boss2026 = Boss2026 API leads
    category_names: List[str] = []       # empty = every category
    location_type: str = "all"           # all | local | international (outreach only)
    statuses: List[str] = []             # outreach statuses; empty = any (outreach only)
    skip_previously_messaged: bool = True
    exclude_outreach_ids: List[str] = []
    include_outreach_ids: Optional[List[str]] = None  # None = all; [] = nobody


def _boss_lead_as_member(lead: dict) -> dict:
    """A Boss2026 lead shaped like an outreach row, so the whole campaign
    pipeline (variables, recipients, stats, inbox) works unchanged. Its
    lead_id ("boss_…") stands in for outreach_id; updates aimed at
    bni_outreach by that id simply match nothing."""
    return {
        "outreach_id": lead["lead_id"],
        "name": lead.get("name", ""),
        "brand_name": lead.get("industry_name", ""),
        "category_name": lead.get("category", ""),
        "chapter_name": "",
        "location": "",
        "location_type": "local",
        "status": "",
        # Keep the number resolved at import time even if Setup's default
        # country code changes before this lead is added to a campaign.
        "phone": f"+{lead['wa_phone']}" if lead.get("wa_phone") else lead.get("phone", ""),
        "wa_opt_out": lead.get("wa_opt_out", False),
        "preview_link": lead.get("preview_link", ""),
    }


async def _resolve_audience(db, f: AudienceFilter, s: dict):
    """Outreach rows (or Boss2026 leads) matching the filter, split into
    sendable members and the reasons the rest are skipped."""
    if f.source not in ("outreach", "boss2026"):
        raise HTTPException(status_code=400, detail="Audience source must be 'outreach' or 'boss2026'")
    if f.source == "boss2026":
        query = {"category": {"$in": f.category_names}} if f.category_names else {}
        if f.include_outreach_ids is not None:
            query["lead_id"] = {"$in": f.include_outreach_ids}
        rows = [_boss_lead_as_member(x) for x in await db.boss2026_leads.find(query, {"_id": 0}).to_list(20000)]
    else:
        query = {}
        if f.category_names:
            query["category_name"] = {"$in": f.category_names}
        if f.statuses:
            query["status"] = {"$in": f.statuses}
        if f.include_outreach_ids is not None:
            query["outreach_id"] = {"$in": f.include_outreach_ids}
        rows = await db.bni_outreach.find(query, {"_id": 0}).to_list(20000)
    messaged = set()
    if f.skip_previously_messaged:
        messaged = set(await db.bni_campaign_recipients.distinct(
            "outreach_id", {"send_status": {"$in": ["sent", "delivered", "read", "queued", "sending"]}}
        ))
    exclude = set(f.exclude_outreach_ids)
    eligible, skipped = [], {"no_phone": 0, "opted_out": 0, "already_messaged": 0, "duplicate_phone": 0, "excluded": 0}
    seen_phones = set()
    for r in rows:
        loc_type = r.get("location_type") or _guess_location_type(r.get("location", ""))
        if f.source == "outreach" and f.location_type in ("local", "international") and loc_type != f.location_type:
            continue
        if r["outreach_id"] in exclude:
            skipped["excluded"] += 1
            continue
        if r.get("wa_opt_out"):
            skipped["opted_out"] += 1
            continue
        if r["outreach_id"] in messaged:
            skipped["already_messaged"] += 1
            continue
        phone = _phone_for({**r, "location_type": loc_type}, s)
        if not phone:
            skipped["no_phone"] += 1
            continue
        if phone in seen_phones:
            skipped["duplicate_phone"] += 1
            continue
        seen_phones.add(phone)
        eligible.append({**r, "wa_phone": phone})
    return eligible, skipped


class CampaignSchedule(BaseModel):
    date: str                # YYYY-MM-DD
    time: str = "11:00"      # HH:MM, wall clock
    mode: str = "local"      # local = that time in each member's own country | fixed = in `timezone`
    timezone: str = ""       # used when mode == "fixed" (blank = default time zone)


def _schedule_plan(schedule: CampaignSchedule, members: list, s: dict) -> dict:
    """outreach_id -> (time zone, UTC send time) for every member. Raises
    HTTPException on a bad date/time/zone."""
    if schedule.mode not in ("local", "fixed"):
        raise HTTPException(status_code=400, detail="Schedule mode must be 'local' or 'fixed'")
    fixed_tz = schedule.timezone or s["default_timezone"]
    if schedule.mode == "fixed" and not valid_timezone(fixed_tz):
        raise HTTPException(status_code=400, detail=f"Unknown time zone: {fixed_tz}")
    plan, cache = {}, {}
    for m in members:
        tz = fixed_tz if schedule.mode == "fixed" else timezone_for_phone(m["wa_phone"], s["default_timezone"])
        if tz not in cache:
            try:
                cache[tz] = local_to_utc(schedule.date, schedule.time, tz)
            except ValueError:
                raise HTTPException(status_code=400, detail="Pick a valid date and time")
        plan[m["outreach_id"]] = (tz, cache[tz])
    return plan


def _schedule_breakdown(plan: dict) -> list:
    now = _now()
    groups = {}
    for tz, at in plan.values():
        g = groups.setdefault(tz, {"timezone": tz, "count": 0, "send_at": _iso(at), "past": at <= now})
        g["count"] += 1
    return sorted(groups.values(), key=lambda g: g["send_at"])


class PreviewRequest(AudienceFilter):
    schedule: Optional[CampaignSchedule] = None


@bni_campaign_router.post("/audience/preview")
async def preview_audience(payload: PreviewRequest, request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    s = await _get_settings(db)
    eligible, skipped = await _resolve_audience(db, payload, s)
    breakdown = _schedule_breakdown(_schedule_plan(payload.schedule, eligible, s)) if payload.schedule else []
    by_category = {}
    for e in eligible:
        k = e.get("category_name") or "Uncategorised"
        by_category[k] = by_category.get(k, 0) + 1
    return {
        "eligible": len(eligible),
        "skipped": skipped,
        "by_category": sorted([{"category_name": k, "count": v} for k, v in by_category.items()], key=lambda x: -x["count"]),
        "members": [
            {k: e.get(k, "") for k in ("outreach_id", "name", "phone", "preview_link", "brand_name", "category_name", "chapter_name", "location", "status", "wa_phone")}
            for e in eligible[:500]
        ],
        "daily_send_cap": s["daily_send_cap"],
        "schedule_breakdown": breakdown,
    }


# ============================ Boss2026 leads ============================
# Leads pushed in by an external system through a public, API-key protected
# endpoint, listed in the Boss2026 tab, and usable as a campaign audience
# (AudienceFilter.source == "boss2026").

_BOSS_FIELDS = {
    "name": ("name", "full_name", "contact_name", "lead_name"),
    "phone": ("phone", "phone_number", "mobile", "mobile_number", "whatsapp", "whatsapp_number", "contact_number"),
    "industry_name": ("industry_name", "industry", "company", "company_name", "business_name", "brand_name"),
    "category": ("category", "category_name", "business_category"),
    "preview_link": ("preview_link", "preview_url", "website_url", "website", "demo_url"),
    # Who registered the visitor at the BOSS event (app.drawlead.com hosts, "5 - Harish").
    "registered_host": ("registered_host", "host", "host_name"),
    "host_no": ("host_no", "registered_host_no"),
}


def _boss_pick(item: dict, field: str) -> str:
    lowered = {str(k).strip().lower().replace(" ", "_"): v for k, v in item.items()}
    for key in _BOSS_FIELDS[field]:
        v = lowered.get(key)
        if v not in (None, ""):
            return " ".join(str(v).split())
    return ""


def _boss_parse(item: dict, s: dict):
    """(lead fields, normalised WhatsApp phone, rejection reason or "") for
    one incoming lead — shared by the API import and manual Add lead."""
    lead = {f: _boss_pick(item, f) for f in _BOSS_FIELDS}
    if lead["preview_link"] and not _https_url(lead["preview_link"]):
        return lead, "", "preview_link must be a complete HTTPS URL"
    wa_phone = normalize_phone(lead["phone"], s["local_country_code"])
    if not wa_phone:
        return lead, "", "missing or invalid phone"
    return lead, wa_phone, ""


async def _boss_api_key(db, regenerate: bool = False) -> str:
    doc = await db.wa_settings.find_one({"key": "boss2026"}, {"_id": 0}) or {}
    if doc.get("api_key") and not regenerate:
        return doc["api_key"]
    key = f"boss_{secrets.token_urlsafe(32)}"
    await db.wa_settings.update_one(
        {"key": "boss2026"}, {"$set": {"api_key": key, "api_key_created_at": _iso()}}, upsert=True,
    )
    return key


_background_tasks: set = set()


async def _copy_boss_to_presales(db, wa_phones: List[str]):
    try:
        leads = await db.boss2026_leads.find({"wa_phone": {"$in": wa_phones}}, {"_id": 0}).to_list(len(wa_phones) + 10)
        await sync_boss2026_presales_leads(leads)
    except Exception as e:
        logger.warning(f"Boss2026 -> Pre-sales copy failed: {e}")


@bni_campaign_router.post("/boss2026/ingest")
async def boss2026_ingest(request: Request):
    """Public — called by the lead source. Auth: header `X-API-Key: <key>`.
    Body: one lead object, a list of them, or {"leads": [...]}. Each lead
    needs a phone; name, industry_name and category are optional. A lead
    whose phone is already saved is updated instead of duplicated."""
    from server import db
    doc = await db.wa_settings.find_one({"key": "boss2026"}, {"_id": 0}) or {}
    given = request.headers.get("x-api-key") or ""
    if not doc.get("api_key") or not hmac.compare_digest(given.encode(), doc["api_key"].encode()):
        raise HTTPException(status_code=401, detail="Invalid or missing X-API-Key")
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Body must be JSON")
    items = body.get("leads") if isinstance(body, dict) and "leads" in body else body
    if isinstance(items, dict):
        items = [items]
    if not isinstance(items, list) or not items:
        raise HTTPException(status_code=400, detail="Send a lead object, a list of leads, or {\"leads\": [...]}")
    if len(items) > 1000:
        raise HTTPException(status_code=400, detail="At most 1000 leads per request")

    s = await _get_settings(db)
    now = _iso()
    created, updated, rejected = 0, 0, []
    phones = []
    for i, item in enumerate(items):
        if not isinstance(item, dict):
            rejected.append({"index": i, "reason": "not an object"})
            continue
        lead, wa_phone, reason = _boss_parse(item, s)
        if reason:
            rejected.append({"index": i, "reason": reason, **({"phone": lead["phone"]} if "phone" in reason else {})})
            continue
        res = await db.boss2026_leads.update_one(
            {"wa_phone": wa_phone},
            {
                "$set": {**{k: v for k, v in lead.items() if v}, "wa_phone": wa_phone, "updated_at": now},
                "$setOnInsert": {
                    "lead_id": f"boss_{uuid.uuid4().hex[:12]}", "source": "api", "created_at": now, "wa_opt_out": False,
                    **{k: "" for k, v in lead.items() if not v},
                },
            },
            upsert=True,
        )
        if res.upserted_id is not None:
            created += 1
        else:
            updated += 1
        phones.append(wa_phone)
    # Every Boss2026 lead is also worked in Sales > Pre-sales ("Boss 2026" stage).
    # In the background: a 500-lead batch must not outlast the sender's timeout.
    if phones:
        task = asyncio.create_task(_copy_boss_to_presales(db, phones))
        _background_tasks.add(task)
        task.add_done_callback(_background_tasks.discard)
    return {"created": created, "updated": updated, "rejected": rejected}


@bni_campaign_router.get("/boss2026/leads")
async def boss2026_list(request: Request, search: Optional[str] = None):
    from server import get_current_user, db
    await get_current_user(request)
    query = {}
    if search and search.strip():
        rx = {"$regex": re.escape(search.strip()), "$options": "i"}
        query = {"$or": [{"name": rx}, {"phone": rx}, {"wa_phone": rx}, {"industry_name": rx}, {"category": rx}]}
    leads = await db.boss2026_leads.find(query, {"_id": 0}).sort("created_at", -1).to_list(20000)
    messaged = set(await db.bni_campaign_recipients.distinct(
        "outreach_id", {"outreach_id": {"$in": [l["lead_id"] for l in leads]}, "send_status": {"$in": ["sent", "delivered", "read"]}},
    )) if leads else set()
    for l in leads:
        l["messaged"] = l["lead_id"] in messaged
    return leads


class BossLeadCreate(BaseModel):
    name: str = ""
    phone: str = ""
    industry_name: str = ""
    category: str = ""
    preview_link: str = ""


@bni_campaign_router.post("/boss2026/leads")
async def boss2026_add(payload: BossLeadCreate, request: Request):
    """Add one lead by hand from the Boss2026 tab. Same validation as the API
    import, but an existing phone is refused instead of overwritten."""
    from server import get_current_user, db
    user = await get_current_user(request)
    s = await _get_settings(db)
    lead, wa_phone, reason = _boss_parse(payload.dict(), s)
    if reason:
        detail = "Enter a valid phone number" if "phone" in reason else "Preview link must be a complete https:// URL"
        raise HTTPException(status_code=400, detail=detail)
    existing = await db.boss2026_leads.find_one({"wa_phone": wa_phone}, {"_id": 0, "name": 1})
    if existing:
        who = f" ({existing['name']})" if existing.get("name") else ""
        raise HTTPException(status_code=409, detail=f"A lead with this phone number already exists{who}")
    now = _iso()
    doc = {
        "lead_id": f"boss_{uuid.uuid4().hex[:12]}", **lead, "wa_phone": wa_phone, "source": "manual",
        "created_by": user.user_id, "created_at": now, "updated_at": now, "wa_opt_out": False,
    }
    await db.boss2026_leads.insert_one(doc)
    doc.pop("_id", None)
    await sync_boss2026_presales_leads([doc])
    return {**doc, "messaged": False}


@bni_campaign_router.get("/boss2026/categories")
async def boss2026_categories(request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    cats = await db.boss2026_leads.distinct("category")
    return sorted(c for c in cats if c)


@bni_campaign_router.delete("/boss2026/leads/{lead_id}")
async def boss2026_delete(lead_id: str, request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    res = await db.boss2026_leads.delete_one({"lead_id": lead_id})
    if res.deleted_count == 0:
        raise HTTPException(status_code=404, detail="Lead not found")
    return {"success": True}


@bni_campaign_router.get("/boss2026/api-key")
async def boss2026_get_key(request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    return {"api_key": await _boss_api_key(db)}


@bni_campaign_router.post("/boss2026/api-key/regenerate")
async def boss2026_regenerate_key(request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    return {"api_key": await _boss_api_key(db, regenerate=True)}


# ============================ campaigns ============================

class CampaignVariable(BaseModel):
    source: str = "name"
    value: str = ""      # used when source == "custom"
    fallback: str = ""


class CampaignCreate(BaseModel):
    name: str
    template_id: str
    variables: List[CampaignVariable] = []
    audience: AudienceFilter
    send_now: bool = False
    schedule: Optional[CampaignSchedule] = None  # set = send later (send_now is ignored)


async def _campaign_stats(db, campaign_ids: List[str]) -> dict:
    recips = await db.bni_campaign_recipients.find(
        {"campaign_id": {"$in": campaign_ids}},
        {"_id": 0, "campaign_id": 1, "send_status": 1, "replied_at": 1, "response_status": 1, "outreach_id": 1, "send_after": 1},
    ).to_list(100000)
    outreach_status = await _outreach_status_map(db, {r["outreach_id"] for r in recips})
    stats = {cid: _empty_stats() for cid in campaign_ids}
    for r in recips:
        st = stats[r["campaign_id"]]
        _add_to_stats(st, r, outreach_status.get(r["outreach_id"], ""))
        if r.get("send_status") == "queued" and r.get("send_after"):
            st["next_send_at"] = min(st.get("next_send_at") or r["send_after"], r["send_after"])
    for st in stats.values():
        _finish_stats(st)
    return stats


async def _outreach_status_map(db, ids) -> dict:
    if not ids:
        return {}
    rows = await db.bni_outreach.find({"outreach_id": {"$in": list(ids)}}, {"_id": 0, "outreach_id": 1, "status": 1}).to_list(len(ids) + 10)
    return {r["outreach_id"]: r.get("status", "") for r in rows}


def _empty_stats():
    return {"total": 0, "queued": 0, "failed": 0, "contacted": 0, "delivered": 0, "read": 0, "replied": 0,
            "not_replied": 0, "interested": 0, "not_interested": 0, "scheduled": 0, "completed": 0}


def _add_to_stats(st: dict, r: dict, outreach_status: str):
    st["total"] += 1
    send = r.get("send_status")
    if send in ("queued", "sending"):
        st["queued"] += 1
        return
    if send == "failed":
        st["failed"] += 1
        return
    st["contacted"] += 1
    if send in ("delivered", "read"):
        st["delivered"] += 1
    if send == "read":
        st["read"] += 1
    resp = effective_response(r.get("response_status"), outreach_status)
    if r.get("replied_at"):
        st["replied"] += 1
    if resp in ("Interested", "Scheduled One to One", "One to One Completed"):
        st["interested"] += 1
    if resp == "Not Interested":
        st["not_interested"] += 1
    # Scheduled is cumulative — a completed meeting was scheduled first.
    if resp in ("Scheduled One to One", "One to One Completed"):
        st["scheduled"] += 1
    if resp == "One to One Completed":
        st["completed"] += 1


def _finish_stats(st: dict):
    st["not_replied"] = st["contacted"] - st["replied"]
    c = st["contacted"] or 0
    st["reply_rate"] = round(st["replied"] * 100 / c, 1) if c else 0
    st["meeting_rate"] = round(st["scheduled"] * 100 / c, 1) if c else 0
    st["delivery_rate"] = round(st["delivered"] * 100 / c, 1) if c else 0


def _is_running(c: dict) -> bool:
    hb = c.get("runner_heartbeat")
    if not hb:
        return False
    try:
        return (_now() - datetime.fromisoformat(hb)).total_seconds() < RUNNER_LEASE_SECONDS
    except Exception:
        return False


@bni_campaign_router.get("")
async def list_campaigns(request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    camps = await db.bni_campaigns.find({}, {"_id": 0}).sort("created_at", -1).to_list(500)
    stats = await _campaign_stats(db, [c["campaign_id"] for c in camps])
    for c in camps:
        c["stats"] = stats.get(c["campaign_id"], _empty_stats())
        c["is_running"] = _is_running(c)
    return camps


@bni_campaign_router.post("")
async def create_campaign(payload: CampaignCreate, request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)
    if not payload.name.strip():
        raise HTTPException(status_code=400, detail="Campaign name is required")
    tpl = await db.bni_wa_templates.find_one({"template_id": payload.template_id}, {"_id": 0})
    if not tpl:
        raise HTTPException(status_code=404, detail="Template not found — sync templates first")
    if tpl.get("status") != "APPROVED":
        raise HTTPException(status_code=400, detail=f'Template "{tpl["name"]}" is {tpl.get("status", "not approved")} — only APPROVED templates can be sent.')
    if not tpl.get("supported", True):
        raise HTTPException(status_code=400, detail=f'Template "{tpl["name"]}": {tpl.get("unsupported_reason")}')
    variables = [v.dict() for v in payload.variables][:tpl.get("variable_count", 0)]
    if (tpl.get("header") or {}).get("format") == "IMAGE" and not tpl.get("image_url"):
        raise HTTPException(status_code=400, detail="This image template has no saved image. Create an image template in Boss2026 > WhatsApp templates.")
    if len(variables) != tpl.get("variable_count", 0):
        raise HTTPException(status_code=400, detail=f"This template needs {tpl.get('variable_count', 0)} variable(s) mapped")
    for v in variables:
        if v["source"] not in VARIABLE_SOURCES:
            raise HTTPException(status_code=400, detail=f"Unknown variable source: {v['source']}")
        if v["source"] == "custom" and not v["value"].strip():
            raise HTTPException(status_code=400, detail="Custom variables need a value")

    s = await _get_settings(db)
    eligible, skipped = await _resolve_audience(db, payload.audience, s)
    if not eligible:
        raise HTTPException(status_code=400, detail="No members to send to with these filters")
    if any(v["source"] == "preview_link" and not v.get("fallback") for v in variables):
        missing_links = sum(not e.get("preview_link") for e in eligible)
        if missing_links:
            raise HTTPException(status_code=400, detail=f"{missing_links} selected leads have no preview link. Add their links or choose a template without a preview-link variable.")
    plan = _schedule_plan(payload.schedule, eligible, s) if payload.schedule else {}
    if plan and all(at <= _now() for _, at in plan.values()):
        raise HTTPException(status_code=400, detail="That time has already passed for every member — pick a later date or time.")

    now = _iso()
    campaign_id = f"bnicmp_{uuid.uuid4().hex[:10]}"
    camp = {
        "campaign_id": campaign_id,
        "name": payload.name.strip(),
        "template_id": tpl["template_id"],
        "template_name": tpl["name"],
        "template_language": tpl["language"],
        "template_body": tpl["body"],
        "template_image_url": tpl.get("image_url", ""),
        "template_buttons": tpl.get("buttons", []),
        "variables": variables,
        "audience": payload.audience.dict(),
        "skipped": skipped,
        "status": "scheduled" if plan else "draft",
        "schedule": payload.schedule.dict() if payload.schedule else None,
        "pause_reason": "",
        "created_by": user.user_id,
        "created_at": now,
        "started_at": None,
        "completed_at": None,
        "runner_heartbeat": None,
    }
    await db.bni_campaigns.insert_one(camp)
    recipients = []
    for e in eligible:
        tz, at = plan.get(e["outreach_id"], ("", None))
        recipients.append({
            "recipient_id": f"bnircp_{uuid.uuid4().hex[:12]}",
            "campaign_id": campaign_id,
            "outreach_id": e["outreach_id"],
            "name": e.get("name", ""),
            "brand_name": e.get("brand_name", ""),
            "category_id": e.get("category_id", ""),
            "category_name": e.get("category_name", "") or "Uncategorised",
            "chapter_name": e.get("chapter_name", ""),
            "wa_phone": e["wa_phone"],
            "rendered_body": render_body(tpl["body"], variable_values(e, variables)),
            "params": variable_values(e, variables),
            "send_status": "queued",
            # Not before this UTC moment (None = as soon as the campaign runs).
            "send_after": _iso(at) if at else None,
            "timezone": tz,
            "wa_message_id": "",
            "error": "",
            "sent_at": None, "delivered_at": None, "read_at": None,
            "replied_at": None, "last_reply_at": None, "last_reply_text": "", "reply_count": 0,
            "response_status": "Pending",
            "created_at": now,
        })
    await db.bni_campaign_recipients.insert_many(recipients)
    if payload.send_now and not plan:
        await _start(db, campaign_id)
    camp.pop("_id", None)
    camp["recipient_count"] = len(recipients)
    return camp


async def _sent_last_24h(db) -> int:
    since = _iso(_now() - timedelta(hours=24))
    return await db.bni_campaign_recipients.count_documents({"sent_at": {"$gte": since}})


async def _start(db, campaign_id: str):
    camp = await db.bni_campaigns.find_one({"campaign_id": campaign_id}, {"_id": 0})
    if not camp:
        raise HTTPException(status_code=404, detail="Campaign not found")
    if _is_running(camp):
        return
    s = await _get_settings(db)
    _require_configured(s)
    # A runner that died mid-send leaves rows "sending" — put them back.
    stale = _iso(_now() - timedelta(seconds=RUNNER_LEASE_SECONDS * 2))
    await db.bni_campaign_recipients.update_many(
        {"campaign_id": campaign_id, "send_status": "sending", "claimed_at": {"$lt": stale}},
        {"$set": {"send_status": "queued"}},
    )
    await db.bni_campaigns.update_one(
        {"campaign_id": campaign_id},
        {"$set": {"status": "sending", "pause_reason": "", "started_at": camp.get("started_at") or _iso()}},
    )
    task = asyncio.create_task(_run_campaign(campaign_id))
    _TASKS.add(task)
    task.add_done_callback(_TASKS.discard)


@bni_campaign_router.post("/{campaign_id}/send")
async def send_campaign(campaign_id: str, request: Request):
    """Start (or resume) sending a campaign's queued messages."""
    from server import get_current_user, db
    await get_current_user(request)
    await _start(db, campaign_id)
    return {"success": True}


@bni_campaign_router.post("/{campaign_id}/pause")
async def pause_campaign(campaign_id: str, request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    res = await db.bni_campaigns.update_one(
        {"campaign_id": campaign_id, "status": {"$in": ["sending", "scheduled"]}},
        {"$set": {"status": "paused", "pause_reason": "Paused manually"}},
    )
    if res.matched_count == 0:
        raise HTTPException(status_code=400, detail="Campaign isn't sending or scheduled")
    return {"success": True}


@bni_campaign_router.post("/{campaign_id}/send-now")
async def send_campaign_now(campaign_id: str, request: Request):
    """Drop the schedule: every still-queued member is sent right away."""
    from server import get_current_user, db
    await get_current_user(request)
    await db.bni_campaign_recipients.update_many(
        {"campaign_id": campaign_id, "send_status": "queued"}, {"$set": {"send_after": None}},
    )
    await _start(db, campaign_id)
    return {"success": True}


async def _send_template(client, s: dict, to: str, camp: dict, params: List[str]):
    payload = {
        "messaging_product": "whatsapp",
        "to": to,
        "type": "template",
        "template": {"name": camp["template_name"], "language": {"code": camp["template_language"]}},
    }
    components = []
    if camp.get("template_image_url"):
        components.append({"type": "header", "parameters": [{"type": "image", "image": {"link": camp["template_image_url"]}}]})
    if params:
        components.append({"type": "body", "parameters": [{"type": "text", "text": p} for p in params]})
    if components:
        payload["template"]["components"] = components
    resp = await client.post(_graph(s, f"{s['phone_number_id']}/messages"), json=payload, headers=_auth(s))
    data = resp.json() if resp.content else {}
    if resp.status_code == 200 and data.get("messages"):
        return data["messages"][0]["id"], ""
    return "", _meta_error(data)


async def _run_campaign(campaign_id: str):
    """Background sender. Takes a lease on the campaign (heartbeat) so only
    one worker process sends it, then claims recipients one at a time with
    find_one_and_update so no member is ever messaged twice."""
    from server import db
    runner = uuid.uuid4().hex
    lease_cutoff = _iso(_now() - timedelta(seconds=RUNNER_LEASE_SECONDS))
    got = await db.bni_campaigns.find_one_and_update(
        {"campaign_id": campaign_id, "status": "sending",
         "$or": [{"runner_heartbeat": None}, {"runner_heartbeat": {"$lt": lease_cutoff}}]},
        {"$set": {"runner_id": runner, "runner_heartbeat": _iso()}},
    )
    if not got:
        return
    try:
        s = await _get_settings(db)
        async with httpx.AsyncClient(timeout=30.0) as client:
            while True:
                camp = await db.bni_campaigns.find_one({"campaign_id": campaign_id}, {"_id": 0})
                if not camp or camp.get("status") != "sending" or camp.get("runner_id") != runner:
                    return
                if await _sent_last_24h(db) >= s["daily_send_cap"]:
                    # Waits rather than pausing — the scheduler picks it back
                    # up as soon as the rolling 24-hour count drops below the cap.
                    await db.bni_campaigns.update_one({"campaign_id": campaign_id}, {"$set": {
                        "status": "scheduled",
                        "pause_reason": f"Daily send cap of {s['daily_send_cap']} reached — continues automatically as the 24-hour window frees up (raise the cap in Setup once Meta lifts your tier).",
                    }})
                    return
                r = await db.bni_campaign_recipients.find_one_and_update(
                    {"campaign_id": campaign_id, "send_status": "queued",
                     "$or": [{"send_after": None}, {"send_after": {"$lte": _iso()}}]},
                    {"$set": {"send_status": "sending", "claimed_at": _iso()}},
                    sort=[("send_after", 1)],
                )
                if not r:
                    # Nothing due now: either everyone's done, or the rest are
                    # scheduled for later (e.g. 11 AM in a time zone further west).
                    later = await db.bni_campaign_recipients.count_documents({"campaign_id": campaign_id, "send_status": "queued"})
                    await db.bni_campaigns.update_one(
                        {"campaign_id": campaign_id, "runner_id": runner},
                        {"$set": {"status": "scheduled"} if later else {"status": "completed", "completed_at": _iso()}},
                    )
                    return
                try:
                    msg_id, err = await _send_template(client, s, r["wa_phone"], camp, r.get("params") or [])
                except Exception as e:  # network hiccup — count as failed, keep going
                    msg_id, err = "", f"Network error: {e}"
                now = _iso()
                if msg_id:
                    await db.bni_campaign_recipients.update_one(
                        {"recipient_id": r["recipient_id"]},
                        {"$set": {"send_status": "sent", "wa_message_id": msg_id, "sent_at": now, "error": ""}},
                    )
                    await db.bni_wa_messages.insert_one({
                        "message_id": msg_id, "wa_phone": r["wa_phone"], "direction": "out", "type": "template",
                        "text": r.get("rendered_body", ""), "status": "sent", "timestamp": now,
                        "outreach_id": r["outreach_id"], "campaign_id": campaign_id, "recipient_id": r["recipient_id"],
                        "read_by_us": True,
                    })
                    await _mark_outreach_contacted(db, r, camp, now)
                else:
                    await db.bni_campaign_recipients.update_one(
                        {"recipient_id": r["recipient_id"]},
                        {"$set": {"send_status": "failed", "error": err, "sent_at": None}},
                    )
                    if "(code 190)" in err:  # bad token — every further send would fail too
                        await db.bni_campaigns.update_one({"campaign_id": campaign_id}, {"$set": {"status": "paused", "pause_reason": err}})
                        return
                await db.bni_campaigns.update_one({"campaign_id": campaign_id, "runner_id": runner}, {"$set": {"runner_heartbeat": _iso()}})
                await asyncio.sleep(SEND_INTERVAL_SECONDS)
    except Exception as e:
        logger.exception("Campaign %s runner crashed", campaign_id)
        await db.bni_campaigns.update_one({"campaign_id": campaign_id}, {"$set": {"status": "paused", "pause_reason": f"Stopped by an error: {e}"}})
    finally:
        await db.bni_campaigns.update_one({"campaign_id": campaign_id, "runner_id": runner}, {"$set": {"runner_heartbeat": None}})


async def _mark_outreach_contacted(db, r: dict, camp: dict, now: str):
    """Untouched prospects move to "Contacted" once the message is accepted;
    the send is also logged in the row's reach-out history."""
    await db.bni_outreach.update_one(
        {"outreach_id": r["outreach_id"], "status": {"$in": ["To do", "New Lead"]}},
        {"$set": {"status": "Contacted", "updated_at": now}},
    )
    await db.bni_outreach.update_one({"outreach_id": r["outreach_id"]}, {
        "$set": {"reached_out_at": now},
        "$push": {"reach_out_history": {
            "channel": "whatsapp_api", "campaign_id": camp["campaign_id"], "campaign_name": camp["name"],
            "template_name": camp["template_name"], "sent_at": now,
        }},
    })


@bni_campaign_router.delete("/{campaign_id}")
async def delete_campaign(campaign_id: str, request: Request):
    """Removes the campaign and its recipient rows. Inbox messages stay."""
    from server import get_current_user, db
    await get_current_user(request)
    camp = await db.bni_campaigns.find_one({"campaign_id": campaign_id}, {"_id": 0})
    if not camp:
        raise HTTPException(status_code=404, detail="Campaign not found")
    if camp.get("status") == "sending":
        raise HTTPException(status_code=400, detail="Pause the campaign before deleting it")
    await db.bni_campaign_recipients.delete_many({"campaign_id": campaign_id})
    await db.bni_campaigns.delete_one({"campaign_id": campaign_id})
    return {"success": True}


async def campaign_scheduler_loop():
    """Runs for the life of the process (started from server.py). Starts any
    scheduled campaign that has members due, and restarts a "sending"
    campaign whose runner died (e.g. a backend restart). Safe with several
    worker processes: _run_campaign's lease lets only one of them send."""
    from server import db
    while True:
        try:
            now = _iso()
            due = await db.bni_campaign_recipients.distinct(
                "campaign_id",
                {"send_status": {"$in": ["queued", "sending"]}, "$or": [{"send_after": None}, {"send_after": {"$lte": now}}]},
            )
            if due:
                s = await _get_settings(db)
                camps = await db.bni_campaigns.find(
                    {"campaign_id": {"$in": due}, "status": {"$in": ["scheduled", "sending"]}}, {"_id": 0},
                ).to_list(500)
                for c in camps:
                    if _is_running(c):
                        continue
                    if await _sent_last_24h(db) >= s["daily_send_cap"]:
                        break
                    try:
                        await _start(db, c["campaign_id"])
                    except HTTPException as e:  # e.g. WhatsApp not connected yet
                        await db.bni_campaigns.update_one({"campaign_id": c["campaign_id"]}, {"$set": {"pause_reason": e.detail}})
        except Exception as e:
            logger.warning(f"campaign_scheduler_loop tick failed: {e}")
        await asyncio.sleep(SCHEDULER_TICK_SECONDS)


# ============================ recipients / responses ============================

def _recipient_view(r: dict, outreach_status: str) -> dict:
    r["outreach_status"] = outreach_status
    r["response_status"] = effective_response(r.get("response_status"), outreach_status)
    r.pop("params", None)
    return r


@bni_campaign_router.get("/responses")
async def list_responses(request: Request, campaign_id: Optional[str] = None, category_name: Optional[str] = None,
                         response_status: Optional[str] = None, replied: Optional[str] = None):
    """Member-wise tracking across campaigns: who was messaged, delivery,
    whether and what they replied, and where they stand now."""
    from server import get_current_user, db
    await get_current_user(request)
    q = {"send_status": {"$nin": ["queued", "sending"]}}
    if campaign_id:
        q["campaign_id"] = campaign_id
    if category_name:
        q["category_name"] = category_name
    if replied == "yes":
        q["replied_at"] = {"$ne": None}
    elif replied == "no":
        q["replied_at"] = None
        q["send_status"] = {"$in": ["sent", "delivered", "read"]}
    rows = await db.bni_campaign_recipients.find(q, {"_id": 0}).sort([("last_reply_at", -1), ("sent_at", -1)]).to_list(5000)
    statuses = await _outreach_status_map(db, {r["outreach_id"] for r in rows})
    camp_names = {c["campaign_id"]: c["name"] for c in await db.bni_campaigns.find({}, {"_id": 0, "campaign_id": 1, "name": 1}).to_list(500)}
    out = []
    for r in rows:
        v = _recipient_view(r, statuses.get(r["outreach_id"], ""))
        if response_status and v["response_status"] != response_status:
            continue
        v["campaign_name"] = camp_names.get(r["campaign_id"], "")
        out.append(v)
    return out


@bni_campaign_router.get("/{campaign_id}")
async def get_campaign(campaign_id: str, request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    camp = await db.bni_campaigns.find_one({"campaign_id": campaign_id}, {"_id": 0})
    if not camp:
        raise HTTPException(status_code=404, detail="Campaign not found")
    recips = await db.bni_campaign_recipients.find({"campaign_id": campaign_id}, {"_id": 0}).sort("name", 1).to_list(20000)
    statuses = await _outreach_status_map(db, {r["outreach_id"] for r in recips})
    camp["recipients"] = [_recipient_view(r, statuses.get(r["outreach_id"], "")) for r in recips]
    camp["stats"] = (await _campaign_stats(db, [campaign_id]))[campaign_id]
    camp["is_running"] = _is_running(camp)
    return camp


class RecipientUpdate(BaseModel):
    response_status: str
    meeting_date: Optional[str] = None
    meeting_time: Optional[str] = None


@bni_campaign_router.put("/recipients/{recipient_id}")
async def update_recipient(recipient_id: str, payload: RecipientUpdate, request: Request):
    """Set a member's response status. Not Interested / Scheduled / Completed
    are mirrored onto the Outreach row (and Scheduled/Completed into the BNI
    One-to-One tab, same as changing the status on the Outreach tab)."""
    from server import get_current_user, db
    user = await get_current_user(request)
    if payload.response_status not in RESPONSE_STATUSES:
        raise HTTPException(status_code=400, detail=f"Invalid response status: {payload.response_status}")
    r = await db.bni_campaign_recipients.find_one({"recipient_id": recipient_id}, {"_id": 0})
    if not r:
        raise HTTPException(status_code=404, detail="Recipient not found")
    await db.bni_campaign_recipients.update_one({"recipient_id": recipient_id}, {"$set": {"response_status": payload.response_status}})
    outreach_status = {
        "Not Interested": "Not Interested",
        "Scheduled One to One": "Scheduled One to One",
        "One to One Completed": "One to One Completed",
    }.get(payload.response_status)
    if outreach_status:
        await db.bni_outreach.update_one({"outreach_id": r["outreach_id"]}, {"$set": {"status": outreach_status, "updated_at": _iso()}})
        entry = await db.bni_outreach.find_one({"outreach_id": r["outreach_id"]}, {"_id": 0})
        if entry and outreach_status != "Not Interested":
            meeting = "Scheduled" if outreach_status == "Scheduled One to One" else "Completed"
            await _sync_cross_chapter_oto(db, entry, meeting, user.user_id, payload.meeting_date, payload.meeting_time)
    elif payload.response_status in ("Pending", "Replied", "Interested"):
        # Stepping back down from a status that was mirrored onto the outreach
        # row would otherwise be overridden by effective_response on the next
        # read — put the outreach row back to plain "Contacted".
        await db.bni_outreach.update_one(
            {"outreach_id": r["outreach_id"], "status": {"$in": ["Not Interested", "Scheduled One to One", "One to One Completed"]}},
            {"$set": {"status": "Contacted", "updated_at": _iso()}},
        )
    return {"success": True}


# ============================ analytics ============================

@bni_campaign_router.get("/analytics/summary")
async def analytics(request: Request, campaign_id: Optional[str] = None, date_from: Optional[str] = None, date_to: Optional[str] = None):
    """Totals plus a category-by-category breakdown (contacted → delivered →
    replied → interested → scheduled → completed)."""
    from server import get_current_user, db
    await get_current_user(request)
    q = {}
    if campaign_id:
        q["campaign_id"] = campaign_id
    if date_from or date_to:
        rng = {}
        if date_from:
            rng["$gte"] = date_from
        if date_to:
            rng["$lte"] = date_to + "T23:59:59"
        q["sent_at"] = rng
    recips = await db.bni_campaign_recipients.find(
        q, {"_id": 0, "campaign_id": 1, "send_status": 1, "replied_at": 1, "response_status": 1, "outreach_id": 1, "category_name": 1},
    ).to_list(100000)
    statuses = await _outreach_status_map(db, {r["outreach_id"] for r in recips})
    total = _empty_stats()
    by_cat = {}
    for r in recips:
        st_out = statuses.get(r["outreach_id"], "")
        _add_to_stats(total, r, st_out)
        _add_to_stats(by_cat.setdefault(r.get("category_name") or "Uncategorised", _empty_stats()), r, st_out)
    _finish_stats(total)
    categories = []
    for name, st in by_cat.items():
        _finish_stats(st)
        categories.append({"category_name": name, **st})
    categories.sort(key=lambda c: (-c["meeting_rate"], -c["reply_rate"], -c["contacted"]))
    unread = await db.bni_wa_messages.count_documents({"direction": "in", "read_by_us": False})
    return {"summary": total, "by_category": categories, "unread_messages": unread,
            "campaigns": await db.bni_campaigns.count_documents({})}


# ============================ inbox ============================

@bni_campaign_router.get("/inbox/conversations")
async def inbox_conversations(request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    pipeline = [
        {"$sort": {"timestamp": 1}},
        {"$group": {
            "_id": "$wa_phone",
            "last_text": {"$last": "$text"},
            "last_direction": {"$last": "$direction"},
            "last_at": {"$last": "$timestamp"},
            "last_inbound_at": {"$max": {"$cond": [{"$eq": ["$direction", "in"]}, "$timestamp", None]}},
            "unread": {"$sum": {"$cond": [{"$and": [{"$eq": ["$direction", "in"]}, {"$eq": ["$read_by_us", False]}]}, 1, 0]}},
            "outreach_id": {"$max": "$outreach_id"},
            "profile_name": {"$max": "$profile_name"},
        }},
        {"$sort": {"last_at": -1}},
        {"$limit": 500},
    ]
    convs = await db.bni_wa_messages.aggregate(pipeline).to_list(500)
    ids = [c["outreach_id"] for c in convs if c.get("outreach_id")]
    members = {m["outreach_id"]: m for m in await db.bni_outreach.find(
        {"outreach_id": {"$in": ids}}, {"_id": 0, "outreach_id": 1, "name": 1, "brand_name": 1, "category_name": 1, "status": 1}
    ).to_list(len(ids) + 10)}
    boss_ids = [i for i in ids if i.startswith("boss_")]
    if boss_ids:
        for lead in await db.boss2026_leads.find({"lead_id": {"$in": boss_ids}}, {"_id": 0}).to_list(len(boss_ids) + 10):
            members[lead["lead_id"]] = {**_boss_lead_as_member(lead), "status": "Boss2026"}
    out = []
    for c in convs:
        m = members.get(c.get("outreach_id")) or {}
        out.append({
            "wa_phone": c["_id"],
            "name": m.get("name") or c.get("profile_name") or f"+{c['_id']}",
            "brand_name": m.get("brand_name", ""),
            "category_name": m.get("category_name", ""),
            "outreach_status": m.get("status", ""),
            "outreach_id": c.get("outreach_id") or "",
            "last_text": c.get("last_text", ""),
            "last_direction": c.get("last_direction"),
            "last_at": c.get("last_at"),
            "last_inbound_at": c.get("last_inbound_at"),
            "unread": c.get("unread", 0),
            "window_open": _window_open(c.get("last_inbound_at")),
        })
    return out


def _window_open(last_inbound_at: Optional[str]) -> bool:
    if not last_inbound_at:
        return False
    try:
        return _now() - datetime.fromisoformat(last_inbound_at) < timedelta(hours=REPLY_WINDOW_HOURS)
    except Exception:
        return False


@bni_campaign_router.get("/inbox/conversations/{wa_phone}")
async def inbox_thread(wa_phone: str, request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    msgs = await db.bni_wa_messages.find({"wa_phone": wa_phone}, {"_id": 0}).sort("timestamp", 1).to_list(2000)
    await db.bni_wa_messages.update_many({"wa_phone": wa_phone, "direction": "in", "read_by_us": False}, {"$set": {"read_by_us": True}})
    last_in = max((m["timestamp"] for m in msgs if m["direction"] == "in"), default=None)
    return {"messages": msgs, "window_open": _window_open(last_in), "last_inbound_at": last_in}


class ReplyPayload(BaseModel):
    text: str


@bni_campaign_router.post("/inbox/conversations/{wa_phone}/reply")
async def inbox_reply(wa_phone: str, payload: ReplyPayload, request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)
    text = payload.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Type a message")
    s = await _get_settings(db)
    _require_configured(s)
    last_in = await db.bni_wa_messages.find_one({"wa_phone": wa_phone, "direction": "in"}, {"_id": 0}, sort=[("timestamp", -1)])
    if not last_in or not _window_open(last_in["timestamp"]):
        raise HTTPException(status_code=400, detail="The 24-hour reply window is closed — WhatsApp only allows an approved template now. Reply from the WhatsApp Business app or send a new campaign.")
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.post(
            _graph(s, f"{s['phone_number_id']}/messages"),
            json={"messaging_product": "whatsapp", "to": wa_phone, "type": "text", "text": {"body": text[:4096]}},
            headers=_auth(s),
        )
    data = resp.json() if resp.content else {}
    if resp.status_code != 200 or not data.get("messages"):
        raise HTTPException(status_code=400, detail=_meta_error(data))
    doc = {
        "message_id": data["messages"][0]["id"], "wa_phone": wa_phone, "direction": "out", "type": "text",
        "text": text, "status": "sent", "timestamp": _iso(), "outreach_id": last_in.get("outreach_id", ""),
        "campaign_id": last_in.get("campaign_id", ""), "recipient_id": last_in.get("recipient_id", ""),
        "read_by_us": True, "sent_by": user.user_id,
    }
    await db.bni_wa_messages.insert_one(doc)
    doc.pop("_id", None)
    return doc


# ============================ webhook (public — called by Meta) ============================
# Registered under /webhook — kept public (no session) because Meta calls it.
# GET is the one-time verification handshake; POST carries delivery receipts
# and incoming messages. Always answer 200 quickly so Meta doesn't retry.

webhook_router = APIRouter(prefix="/bni/campaigns", tags=["bni"])


@webhook_router.get("/webhook")
async def webhook_verify(request: Request):
    from server import db
    s = await _get_settings(db)
    p = request.query_params
    if p.get("hub.mode") == "subscribe" and s.get("verify_token") and p.get("hub.verify_token") == s["verify_token"]:
        return PlainTextResponse(p.get("hub.challenge", ""))
    raise HTTPException(status_code=403, detail="Verification failed")


@webhook_router.post("/webhook")
async def webhook_receive(request: Request):
    from server import db
    raw = await request.body()
    s = await _get_settings(db)
    if not verify_signature(s.get("app_secret", ""), raw, request.headers.get("X-Hub-Signature-256", "")):
        raise HTTPException(status_code=403, detail="Bad signature")
    try:
        body = json.loads(raw or b"{}")
    except Exception:
        return {"ok": True}
    for entry in body.get("entry") or []:
        for change in entry.get("changes") or []:
            value = change.get("value") or {}
            try:
                for st in value.get("statuses") or []:
                    await _handle_status(db, st)
                names = {c.get("wa_id"): (c.get("profile") or {}).get("name", "") for c in value.get("contacts") or []}
                for msg in value.get("messages") or []:
                    await _handle_inbound(db, s, msg, names.get(msg.get("from"), ""))
            except Exception:
                logger.exception("WhatsApp webhook processing failed")
    return {"ok": True}


def _ts(unix) -> str:
    try:
        return _iso(datetime.fromtimestamp(int(unix), tz=timezone.utc))
    except Exception:
        return _iso()


async def _handle_status(db, st: dict):
    msg_id, status = st.get("id"), st.get("status")
    if not msg_id or status not in ("sent", "delivered", "read", "failed"):
        return
    ts = _ts(st.get("timestamp"))
    await db.bni_wa_messages.update_one({"message_id": msg_id}, {"$set": {"status": status}})
    r = await db.bni_campaign_recipients.find_one({"wa_message_id": msg_id}, {"_id": 0, "recipient_id": 1, "send_status": 1})
    if not r:
        return
    current = r.get("send_status")
    if status == "failed":
        # Receipts can arrive out of order — a message already delivered stays delivered.
        if _SEND_RANK.get(current, 0) < 2:
            errs = st.get("errors") or [{}]
            err = _META_ERRORS.get(errs[0].get("code")) or errs[0].get("title") or errs[0].get("message") or "Failed"
            await db.bni_campaign_recipients.update_one({"recipient_id": r["recipient_id"]}, {"$set": {"send_status": "failed", "error": err}})
        return
    update = {f"{status}_at": ts} if status != "sent" else {}
    if _SEND_RANK[status] > _SEND_RANK.get(current, 0):
        update["send_status"] = status
    if status == "read":
        update.setdefault("delivered_at", ts)
    if update:
        await db.bni_campaign_recipients.update_one({"recipient_id": r["recipient_id"]}, {"$set": update})


async def _find_outreach_by_phone(db, s: dict, wa_phone: str) -> Optional[dict]:
    rows = await db.bni_outreach.find({}, {"_id": 0, "outreach_id": 1, "phone": 1, "phone2": 1, "location": 1, "location_type": 1}).to_list(20000)
    for r in rows:
        loc_type = r.get("location_type") or _guess_location_type(r.get("location", ""))
        cc = s["international_country_code"] if loc_type == "international" else s["local_country_code"]
        if wa_phone in (normalize_phone(r.get("phone", ""), cc), normalize_phone(r.get("phone2", ""), cc)):
            return r
    return None


async def _handle_inbound(db, s: dict, msg: dict, profile_name: str):
    msg_id, wa_phone = msg.get("id"), msg.get("from")
    if not msg_id or not wa_phone:
        return
    if await db.bni_wa_messages.find_one({"message_id": msg_id}, {"_id": 1}):
        return  # Meta retried a delivery we already stored
    text = inbound_text(msg)
    ts = _ts(msg.get("timestamp"))
    recipient = await db.bni_campaign_recipients.find_one(
        {"wa_phone": wa_phone, "send_status": {"$in": ["sent", "delivered", "read"]}}, {"_id": 0}, sort=[("sent_at", -1)],
    )
    outreach_id = recipient["outreach_id"] if recipient else ((await _find_outreach_by_phone(db, s, wa_phone)) or {}).get("outreach_id", "")
    msg_type = msg.get("type", "")
    media = (msg.get(msg_type) or {}) if msg_type in MEDIA_TYPES else {}
    doc = {
        "message_id": msg_id, "wa_phone": wa_phone, "direction": "in", "type": msg_type,
        "text": text, "status": "received", "timestamp": ts, "profile_name": profile_name,
        "outreach_id": outreach_id, "campaign_id": (recipient or {}).get("campaign_id", ""),
        "recipient_id": (recipient or {}).get("recipient_id", ""), "read_by_us": False,
    }
    if media.get("id"):
        doc.update({"media_id": media["id"], "mime_type": media.get("mime_type", ""),
                    "filename": media.get("filename", ""), "voice": bool(media.get("voice"))})
    await db.bni_wa_messages.insert_one(doc)
    if media.get("id"):
        # Meta deletes media after ~30 days — fetch it now (and transcribe voice
        # notes) in the background so the webhook still answers Meta quickly.
        task = asyncio.create_task(_prefetch_media(db, s, msg_id, msg_type == "audio"))
        _BACKGROUND_TASKS.add(task)
        task.add_done_callback(_BACKGROUND_TASKS.discard)
    implied = classify_reply(text, msg.get("type") in ("button", "interactive"))
    if recipient:
        update = {"last_reply_at": ts, "last_reply_text": text}
        if not recipient.get("replied_at"):
            update["replied_at"] = ts
        current = recipient.get("response_status") or "Pending"
        if implied and _RESPONSE_RANK[implied] >= _RESPONSE_RANK.get(current, 0) and current not in ("Scheduled One to One", "One to One Completed"):
            update["response_status"] = implied
        elif current == "Pending":
            update["response_status"] = "Replied"
        # A reply proves the number is reachable — make sure it reads as delivered.
        if _SEND_RANK.get(recipient.get("send_status"), 0) < 2:
            update["send_status"] = "delivered"
            update["delivered_at"] = recipient.get("delivered_at") or ts
        await db.bni_campaign_recipients.update_one(
            {"recipient_id": recipient["recipient_id"]}, {"$set": update, "$inc": {"reply_count": 1}},
        )
    if outreach_id.startswith("boss_"):
        set_fields = {"wa_last_reply_at": ts, "updated_at": _iso()}
        if " ".join(text.lower().split()) in OPT_OUT_WORDS:
            set_fields["wa_opt_out"] = True
        await db.boss2026_leads.update_one({"lead_id": outreach_id}, {"$set": set_fields})
    elif outreach_id:
        set_fields = {"wa_last_reply_at": ts, "updated_at": _iso()}
        if " ".join(text.lower().split()) in OPT_OUT_WORDS:
            set_fields["wa_opt_out"] = True
        await db.bni_outreach.update_one({"outreach_id": outreach_id}, {"$set": set_fields})
        if implied == "Not Interested":
            await db.bni_outreach.update_one(
                {"outreach_id": outreach_id, "status": {"$nin": ["Scheduled One to One", "One to One Completed", "Lead", "Relationship"]}},
                {"$set": {"status": "Not Interested"}},
            )


# ============================ inbox media (audio / image / video / document) ============================
# Inbound media arrives as a Meta media id. The bytes are fetched with the
# WhatsApp token and cached in bni_wa_media so they outlive Meta's ~30-day
# retention; voice notes are also transcribed (Whisper) into the message.

MEDIA_TYPES = ("image", "video", "document", "audio", "sticker")
_BACKGROUND_TASKS: set = set()   # keep references so prefetch tasks aren't garbage-collected
_MEDIA_CACHE_MAX = 15 * 1024 * 1024   # Mongo documents cap at 16 MB
_WHISPER_MAX = 25 * 1024 * 1024
_AUDIO_EXT = {"audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/aac": "m4a",
              "audio/amr": "amr", "audio/wav": "wav", "audio/webm": "webm"}


async def _load_media(db, s: dict, message_id: str):
    """(bytes, mime) for an inbound media message: from the cache, else from Meta."""
    cached = await db.bni_wa_media.find_one({"message_id": message_id}, {"_id": 0})
    if cached:
        return cached["content"], cached.get("mime") or "application/octet-stream"
    m = await db.bni_wa_messages.find_one({"message_id": message_id}, {"_id": 0, "media_id": 1, "mime_type": 1})
    if not m or not m.get("media_id"):
        raise HTTPException(status_code=404, detail="This message was received before media saving was added, so the file isn't available. Open it in WhatsApp.")
    _require_configured(s)
    async with httpx.AsyncClient(timeout=60.0, follow_redirects=True) as client:
        meta = await client.get(_graph(s, m["media_id"]), headers=_auth(s))
        info = meta.json() if meta.content else {}
        if meta.status_code != 200 or not info.get("url"):
            raise HTTPException(status_code=404, detail="WhatsApp no longer has this file (media expires after about 30 days).")
        resp = await client.get(info["url"], headers=_auth(s))
        if resp.status_code != 200:
            raise HTTPException(status_code=502, detail="Couldn't download the file from WhatsApp")
    content = resp.content
    mime = (info.get("mime_type") or m.get("mime_type") or "application/octet-stream").split(";")[0].strip()
    if len(content) <= _MEDIA_CACHE_MAX:
        await db.bni_wa_media.update_one(
            {"message_id": message_id},
            {"$set": {"message_id": message_id, "content": content, "mime": mime, "size": len(content), "cached_at": _iso()}},
            upsert=True,
        )
    return content, mime


async def _transcribe(content: bytes, mime: str) -> str:
    key = os.environ.get("OPENAI_API_KEY") or os.environ.get("EMERGENT_LLM_KEY")
    if not key:
        raise HTTPException(status_code=400, detail="Transcription isn't set up — add OPENAI_API_KEY or EMERGENT_LLM_KEY to the backend .env")
    if len(content) > _WHISPER_MAX:
        raise HTTPException(status_code=400, detail="The audio is too long to transcribe (over 25 MB)")
    from openai import AsyncOpenAI
    base_url = None
    if key.startswith("sk-emergent-"):
        base_url = os.getenv("INTEGRATION_PROXY_URL", "https://integrations.emergentagent.com") + "/llm"
    client = AsyncOpenAI(api_key=key, base_url=base_url, timeout=120.0)
    ext = _AUDIO_EXT.get(mime, "ogg")
    result = await client.audio.transcriptions.create(model="whisper-1", file=(f"voice.{ext}", content, mime))
    return (getattr(result, "text", "") or "").strip()


async def _transcribe_message(db, s: dict, message_id: str) -> str:
    content, mime = await _load_media(db, s, message_id)
    transcript = await _transcribe(content, mime)
    await db.bni_wa_messages.update_one(
        {"message_id": message_id},
        {"$set": {"transcript": transcript or "(no speech detected)", "transcribed_at": _iso()}},
    )
    return transcript or "(no speech detected)"


async def _prefetch_media(db, s: dict, message_id: str, transcribe: bool):
    try:
        if transcribe:
            await _transcribe_message(db, s, message_id)
        else:
            await _load_media(db, s, message_id)
    except Exception:
        logger.warning("Prefetching WhatsApp media %s failed", message_id, exc_info=True)


@bni_campaign_router.get("/inbox/media/{message_id}")
async def inbox_media(message_id: str, request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    content, mime = await _load_media(db, await _get_settings(db), message_id)
    return Response(content=content, media_type=mime, headers={"Cache-Control": "private, max-age=86400"})


@bni_campaign_router.post("/inbox/media/{message_id}/transcribe")
async def inbox_transcribe(message_id: str, request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    m = await db.bni_wa_messages.find_one({"message_id": message_id}, {"_id": 0, "type": 1})
    if not m or m.get("type") != "audio":
        raise HTTPException(status_code=400, detail="Only voice messages can be transcribed")
    try:
        transcript = await _transcribe_message(db, await _get_settings(db), message_id)
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Transcription failed for %s", message_id)
        raise HTTPException(status_code=502, detail=f"Transcription failed: {str(e)[:200]}")
    return {"transcript": transcript}

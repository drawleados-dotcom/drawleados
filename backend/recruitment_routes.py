"""
Recruitment (Hiring Pipeline) — HR Admin

A CRM-style candidate tracker: custom, drag-and-drop stages (mirrors the
Sales Department's Leads pipeline) plus a detailed candidate record (basic
details, address, salary package, resume, notes).
"""
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response
from pydantic import BaseModel
from typing import Optional, List, Dict, Any
from datetime import datetime, timezone, timedelta
import re
import secrets
import uuid

recruitment_router = APIRouter(prefix="/recruitment", tags=["Recruitment"])
db = None

def init_recruitment_db(database):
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
    color: str = '#6366f1'
    order: int = 0

class StageUpdate(BaseModel):
    name: Optional[str] = None
    color: Optional[str] = None
    order: Optional[int] = None

class OpeningCreate(BaseModel):
    title: str
    department: str = ''
    status: str = 'Open'  # Open, On Hold, Closed
    openings_count: int = 1
    description: str = ''

class OpeningUpdate(BaseModel):
    title: Optional[str] = None
    department: Optional[str] = None
    status: Optional[str] = None
    openings_count: Optional[int] = None
    description: Optional[str] = None

class CandidateCreate(BaseModel):
    name: str
    email: str = ''
    phone: str = ''
    address: str = ''
    position_applied: str = ''
    experience_years: str = ''
    source: str = ''
    salary_expected: float = 0
    salary_offered: float = 0
    resume_link: str = ''
    resume_file_id: str = ''  # from POST /recruitment/files/upload
    notes: str = ''
    assigned_to: str = ''  # recruiter/interviewer user_id
    stage_id: str = ''

class CandidateUpdate(BaseModel):
    name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    address: Optional[str] = None
    position_applied: Optional[str] = None
    experience_years: Optional[str] = None
    source: Optional[str] = None
    salary_expected: Optional[float] = None
    salary_offered: Optional[float] = None
    resume_link: Optional[str] = None
    resume_file_id: Optional[str] = None  # "" removes the uploaded resume
    notes: Optional[str] = None
    assigned_to: Optional[str] = None
    stage_id: Optional[str] = None

# ============== AUTH HELPER (mirrors leads_v2_routes.py's local pattern) ==============

async def get_current_user_from_request(request: Request) -> dict:
    session_token = request.cookies.get("session_token")
    if not session_token:
        auth_header = request.headers.get("Authorization", "")
        if auth_header.startswith("Bearer "):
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

DEFAULT_STAGES = [
    {"name": "New Candidate", "color": "#6366f1"},
    {"name": "Screening", "color": "#3b82f6"},
    {"name": "Interview", "color": "#f59e0b"},
    {"name": "Offer", "color": "#8b5cf6"},
    {"name": "Hired", "color": "#22c55e"},
    {"name": "Rejected", "color": "#ef4444"},
]

@recruitment_router.get("/stages")
async def get_stages(request: Request):
    """Get all recruitment pipeline stages. Auto-seeds sensible defaults on
    first call — all freely renamable/reorderable/deletable via the Stages
    manager, same as the Sales Department's Leads pipeline."""
    await get_current_user_from_request(request)
    return await _ensure_stages()


async def _ensure_stages() -> list:
    stages = await db.recruitment_stages.find(
        {"is_deleted": {"$ne": True}}, {"_id": 0}
    ).sort("order", 1).to_list(100)

    if not stages:
        stages = []
        for i, s in enumerate(DEFAULT_STAGES):
            stage = {
                "stage_id": f"rstage_{uuid.uuid4().hex[:8]}",
                "name": s["name"],
                "color": s["color"],
                "order": i,
                "created_at": datetime.now(timezone.utc),
                "is_deleted": False,
            }
            await db.recruitment_stages.insert_one(stage)
            stage.pop("_id", None)
            stages.append(stage)

    return stages

@recruitment_router.post("/stages")
async def create_stage(stage_data: StageCreate, request: Request):
    user = await get_current_user_from_request(request)
    max_order = await db.recruitment_stages.find_one(
        {"is_deleted": {"$ne": True}}, sort=[("order", -1)]
    )
    next_order = (max_order.get("order", -1) + 1) if max_order else 0

    stage_id = f"rstage_{uuid.uuid4().hex[:8]}"
    stage_doc = {
        "stage_id": stage_id,
        "name": stage_data.name,
        "color": stage_data.color,
        "order": stage_data.order if stage_data.order > 0 else next_order,
        "created_by": user["user_id"],
        "created_at": datetime.now(timezone.utc),
        "is_deleted": False,
    }
    await db.recruitment_stages.insert_one(stage_doc)
    return await db.recruitment_stages.find_one({"stage_id": stage_id}, {"_id": 0})

# Static routes before dynamic {stage_id} routes.
@recruitment_router.put("/stages/reorder")
async def reorder_stages(reorder_data: StageReorderRequest, request: Request):
    await get_current_user_from_request(request)
    for item in reorder_data.stages:
        await db.recruitment_stages.update_one(
            {"stage_id": item.stage_id}, {"$set": {"order": item.order}}
        )
    return {"message": "Stages reordered"}

@recruitment_router.put("/stages/{stage_id}")
async def update_stage(stage_id: str, update_data: StageUpdate, request: Request):
    await get_current_user_from_request(request)
    update_dict = update_data.model_dump(exclude_unset=True)
    update_dict["updated_at"] = datetime.now(timezone.utc)
    await db.recruitment_stages.update_one({"stage_id": stage_id}, {"$set": update_dict})
    return await db.recruitment_stages.find_one({"stage_id": stage_id}, {"_id": 0})

@recruitment_router.delete("/stages/{stage_id}")
async def delete_stage(stage_id: str, request: Request):
    await get_current_user_from_request(request)
    candidate_count = await db.recruitment_candidates.count_documents(
        {"stage_id": stage_id, "is_deleted": {"$ne": True}}
    )
    if candidate_count > 0:
        raise HTTPException(status_code=400, detail=f"Cannot delete stage with {candidate_count} candidates. Move them first.")
    await db.recruitment_stages.update_one(
        {"stage_id": stage_id},
        {"$set": {"is_deleted": True, "deleted_at": datetime.now(timezone.utc)}},
    )
    return {"message": "Stage deleted"}

# ============== OPENING POSITIONS ROUTES ==============
# A managed list of job postings — feeds the "Position Applied" dropdown on
# the candidate form (mirrors the Sales Department's Lead Source manager).

OPENING_STATUSES = ["Open", "On Hold", "Closed"]

@recruitment_router.get("/openings")
async def get_openings(request: Request):
    await get_current_user_from_request(request)
    return await db.recruitment_openings.find(
        {"is_deleted": {"$ne": True}}, {"_id": 0}
    ).sort("created_at", -1).to_list(500)

@recruitment_router.post("/openings")
async def create_opening(payload: OpeningCreate, request: Request):
    user = await get_current_user_from_request(request)
    if not payload.title.strip():
        raise HTTPException(status_code=400, detail="Position title is required")
    if payload.status not in OPENING_STATUSES:
        raise HTTPException(status_code=400, detail=f"Invalid status. Must be one of: {', '.join(OPENING_STATUSES)}")

    opening_id = f"open_{uuid.uuid4().hex[:8]}"
    now = datetime.now(timezone.utc)
    doc = {
        "opening_id": opening_id,
        "title": payload.title.strip(),
        "department": payload.department.strip(),
        "status": payload.status,
        "openings_count": payload.openings_count,
        "description": payload.description,
        "created_by": user["user_id"],
        "created_at": now,
        "updated_at": now,
        "is_deleted": False,
    }
    await db.recruitment_openings.insert_one(doc)
    return await db.recruitment_openings.find_one({"opening_id": opening_id}, {"_id": 0})

@recruitment_router.put("/openings/{opening_id}")
async def update_opening(opening_id: str, payload: OpeningUpdate, request: Request):
    await get_current_user_from_request(request)
    update_dict = {k: v for k, v in payload.dict().items() if v is not None}
    if "status" in update_dict and update_dict["status"] not in OPENING_STATUSES:
        raise HTTPException(status_code=400, detail=f"Invalid status. Must be one of: {', '.join(OPENING_STATUSES)}")
    update_dict["updated_at"] = datetime.now(timezone.utc)
    await db.recruitment_openings.update_one({"opening_id": opening_id}, {"$set": update_dict})
    return await db.recruitment_openings.find_one({"opening_id": opening_id}, {"_id": 0})

@recruitment_router.delete("/openings/{opening_id}")
async def delete_opening(opening_id: str, request: Request):
    await get_current_user_from_request(request)
    await db.recruitment_openings.update_one(
        {"opening_id": opening_id},
        {"$set": {"is_deleted": True, "deleted_at": datetime.now(timezone.utc)}},
    )
    return {"message": "Opening deleted"}

# ============== APPLICATION FORMS (one per opening) ==============
# Each opening has its own editable application form and a public link
# (/apply/<apply_token>, no login). A submission becomes a candidate in the
# "New Lead" stage (or the first stage), with every answer kept on the record.

FORM_FIELD_TYPES = {
    "short_text", "long_text", "number", "email", "phone", "date",
    "dropdown", "radio", "checkbox", "url", "file", "section_heading",
    # Indian ID / bank formats, validated on submit (used by onboarding forms).
    "aadhaar", "pan", "ifsc", "account_number",
}
OPTION_TYPES = {"dropdown", "radio", "checkbox"}
# Fields that fill the candidate record's own columns (by `key`).
MAPPED_KEYS = {"name", "phone", "email", "address", "experience_years", "salary_expected", "resume_link", "resume_file"}
MAX_UPLOAD_BYTES = 5 * 1024 * 1024
UPLOAD_TYPES = {  # extension -> (mime, magic-bytes check)
    "pdf": ("application/pdf", lambda b: b.startswith(b"%PDF")),
    "doc": ("application/msword", lambda b: b.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1")),
    "docx": ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", lambda b: b.startswith(b"PK\x03\x04")),
}
CORE_KEYS = ("name", "phone", "email")  # always on the form, always required
MAX_FORM_FIELDS = 60
MAX_ANSWER_LEN = 2000


def _field(field_id, type_, label, required=False, key="", options=None, placeholder=""):
    return {"field_id": field_id, "key": key, "type": type_, "label": label,
            "required": required, "options": options or [], "placeholder": placeholder}


def default_application_fields() -> List[dict]:
    """A standard hiring form; HR can edit it per opening."""
    return [
        _field("h_personal", "section_heading", "Personal details"),
        _field("name", "short_text", "Full name", True, "name", placeholder="As per your ID proof"),
        _field("phone", "phone", "Mobile number", True, "phone", placeholder="e.g. 98765 43210"),
        _field("email", "email", "Email ID", True, "email", placeholder="you@example.com"),
        _field("dob", "date", "Date of birth"),
        _field("address", "long_text", "Current address / city", True, "address"),
        _field("h_education", "section_heading", "Education & experience"),
        _field("qualification", "dropdown", "Highest qualification", True,
               options=["10th / 12th", "Diploma", "Bachelor's degree", "Master's degree", "Other"]),
        _field("college", "short_text", "College / university"),
        _field("passing_year", "number", "Year of passing", placeholder="e.g. 2025"),
        _field("experience_years", "dropdown", "Total work experience", True, "experience_years",
               options=["Fresher", "Less than 1 year", "1–2 years", "2–5 years", "5+ years"]),
        _field("current_company", "short_text", "Current / last company"),
        _field("skills", "long_text", "Key skills", placeholder="e.g. React, Python, SEO"),
        _field("h_preferences", "section_heading", "Job preferences"),
        _field("salary_expected", "number", "Expected salary (₹ per month)", key="salary_expected"),
        _field("notice_period", "dropdown", "When can you join?", True,
               options=["Immediately", "Within 15 days", "Within 30 days", "More than 30 days"]),
        _field("resume_file", "file", "Upload your resume", True, "resume_file"),
        _field("portfolio", "url", "LinkedIn / portfolio link", placeholder="https://…"),
        _field("why_join", "long_text", "Why do you want to join us?"),
    ]


def _normalize_form_fields(raw: List[dict], core_keys=CORE_KEYS, mapped_keys=MAPPED_KEYS,
                           allowed_types=FORM_FIELD_TYPES, core_message: str = "") -> List[dict]:
    """Clean up fields saved from the editor; raises 400 on an unusable form."""
    if not isinstance(raw, list) or not raw:
        raise HTTPException(status_code=400, detail="The form needs at least one field")
    if len(raw) > MAX_FORM_FIELDS:
        raise HTTPException(status_code=400, detail=f"A form can have at most {MAX_FORM_FIELDS} fields")
    out, seen_ids, seen_keys = [], set(), set()
    for f in raw:
        if not isinstance(f, dict):
            continue
        ftype = f.get("type") if f.get("type") in allowed_types else "short_text"
        label = " ".join(str(f.get("label") or "").split())[:200]
        if not label:
            raise HTTPException(status_code=400, detail="Every field and heading needs a label")
        key = f.get("key") if f.get("key") in mapped_keys and f.get("key") not in seen_keys else ""
        if key:
            seen_keys.add(key)
        fid = str(f.get("field_id") or "").strip()[:60]
        if not fid or fid in seen_ids:
            fid = f"f_{uuid.uuid4().hex[:8]}"
        seen_ids.add(fid)
        options = []
        if ftype in OPTION_TYPES:
            options = list(dict.fromkeys(" ".join(str(o).split())[:120] for o in (f.get("options") or []) if str(o).strip()))[:50]
            if not options:
                raise HTTPException(status_code=400, detail=f'"{label}" needs at least one option')
        out.append({
            "field_id": fid, "key": key, "type": ftype, "label": label,
            "required": bool(f.get("required")) and ftype != "section_heading",
            "options": options, "placeholder": str(f.get("placeholder") or "")[:200],
        })
    for core in core_keys:
        field = next((x for x in out if x["key"] == core), None)
        if not field:
            raise HTTPException(status_code=400, detail=core_message or "Full name, Mobile number and Email ID must stay on the form")
        field["required"] = True
    return out


async def _get_opening_or_404(opening_id: str) -> dict:
    opening = await db.recruitment_openings.find_one({"opening_id": opening_id, "is_deleted": {"$ne": True}}, {"_id": 0})
    if not opening:
        raise HTTPException(status_code=404, detail="Opening not found")
    return opening


async def _ensure_apply_token(opening: dict) -> str:
    if opening.get("apply_token"):
        return opening["apply_token"]
    token = secrets.token_urlsafe(9)
    await db.recruitment_openings.update_one(
        {"opening_id": opening["opening_id"]},
        {"$set": {"apply_token": token, "apply_token_created_at": datetime.now(timezone.utc)}},
    )
    return token


class ApplicationFormUpdate(BaseModel):
    intro: str = ""
    fields: List[Dict[str, Any]]


@recruitment_router.get("/openings/{opening_id}/application-form")
async def get_application_form(opening_id: str, request: Request):
    await get_current_user_from_request(request)
    opening = await _get_opening_or_404(opening_id)
    form = opening.get("application_form") or {}
    submissions = await db.recruitment_candidates.count_documents({"opening_id": opening_id, "is_deleted": {"$ne": True}})
    return {
        "opening_id": opening_id,
        "title": opening.get("title", ""),
        "apply_token": await _ensure_apply_token(opening),
        "accepting": opening.get("status") == "Open",
        "is_default": not form.get("fields"),
        "intro": form.get("intro", ""),
        "fields": form.get("fields") or default_application_fields(),
        "default_fields": default_application_fields(),
        "submissions": submissions,
    }


@recruitment_router.put("/openings/{opening_id}/application-form")
async def save_application_form(opening_id: str, payload: ApplicationFormUpdate, request: Request):
    user = await get_current_user_from_request(request)
    opening = await _get_opening_or_404(opening_id)
    fields = _normalize_form_fields(payload.fields)
    now = datetime.now(timezone.utc)
    await db.recruitment_openings.update_one({"opening_id": opening_id}, {"$set": {
        "application_form": {"intro": payload.intro.strip()[:2000], "fields": fields,
                             "updated_at": now, "updated_by": user["user_id"]},
        "updated_at": now,
    }})
    return {"apply_token": await _ensure_apply_token(opening), "fields": fields, "intro": payload.intro.strip()[:2000]}


async def _opening_by_token(token: str) -> dict:
    opening = await db.recruitment_openings.find_one({"apply_token": token, "is_deleted": {"$ne": True}}, {"_id": 0})
    if not opening or not token:
        raise HTTPException(status_code=404, detail="This application link isn't valid")
    return opening


@recruitment_router.get("/public/apply/{token}")
async def public_application_form(token: str):
    opening = await _opening_by_token(token)
    form = opening.get("application_form") or {}
    return {
        "title": opening.get("title", ""),
        "department": opening.get("department", ""),
        "description": opening.get("description", ""),
        "intro": form.get("intro", ""),
        "fields": form.get("fields") or default_application_fields(),
        "accepting": opening.get("status") == "Open",
    }


class ApplicationSubmit(BaseModel):
    answers: Dict[str, Any] = {}
    website: str = ""  # honeypot — hidden from people, filled in by bots


def _clean_answer(field: dict, value) -> tuple:
    """(clean value, error message or "") for one answer."""
    ftype, label = field["type"], field["label"]
    if ftype == "checkbox":
        picked = [o for o in (value if isinstance(value, list) else []) if o in field["options"]]
        if field["required"] and not picked:
            return picked, "Please choose at least one option"
        return picked, ""
    text = " ".join(str(value).split()) if ftype != "long_text" else str(value or "").strip()
    text = (text if value is not None else "")[:MAX_ANSWER_LEN]
    if not text:
        return "", "This field is required" if field["required"] else ""
    if ftype in ("dropdown", "radio") and text not in field["options"]:
        return "", "Please choose one of the options"
    if ftype == "email" and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", text):
        return "", "Enter a valid email address"
    if ftype == "phone" and not (7 <= len(re.sub(r"\D", "", text)) <= 15):
        return "", "Enter a valid mobile number"
    if ftype == "url" and not re.match(r"https?://\S+$", text, re.IGNORECASE):
        return "", "Enter a full link starting with https://"
    if ftype == "number":
        try:
            float(text.replace(",", ""))
        except ValueError:
            return "", "Enter a number"
    if ftype == "aadhaar":
        digits = re.sub(r"\D", "", text)
        if not re.fullmatch(r"[2-9]\d{11}", digits):
            return "", "Enter a valid 12-digit Aadhaar number"
        return f"{digits[:4]} {digits[4:8]} {digits[8:]}", ""
    if ftype == "pan":
        pan = re.sub(r"\s", "", text).upper()
        if not re.fullmatch(r"[A-Z]{5}\d{4}[A-Z]", pan):
            return "", "Enter a valid PAN (e.g. ABCDE1234F)"
        return pan, ""
    if ftype == "ifsc":
        ifsc = re.sub(r"\s", "", text).upper()
        if not re.fullmatch(r"[A-Z]{4}0[A-Z0-9]{6}", ifsc):
            return "", "Enter a valid 11-character IFSC code (e.g. SBIN0001234)"
        return ifsc, ""
    if ftype == "account_number":
        digits = re.sub(r"\D", "", text)
        if not 9 <= len(digits) <= 18:
            return "", "Enter a valid bank account number (9–18 digits)"
        return digits, ""
    return text, ""


async def _new_lead_stage_id() -> str:
    stages = await _ensure_stages()
    for s in stages:
        if (s.get("name") or "").strip().lower() in ("new lead", "new leads"):
            return s["stage_id"]
    return stages[0]["stage_id"] if stages else ""


@recruitment_router.post("/public/apply/{token}")
async def public_submit_application(token: str, payload: ApplicationSubmit):
    opening = await _opening_by_token(token)
    if payload.website:
        return {"message": "Application submitted"}  # bot — drop it quietly
    if opening.get("status") != "Open":
        raise HTTPException(status_code=400, detail="This position is no longer accepting applications")

    fields = (opening.get("application_form") or {}).get("fields") or default_application_fields()
    answers, mapped, errors, files = [], {}, {}, []
    for f in fields:
        if f["type"] == "section_heading":
            continue
        if f["type"] == "file":
            file_id = str((payload.answers or {}).get(f["field_id"]) or "")
            upload = await db.recruitment_files.find_one(
                {"file_id": file_id, "opening_id": opening["opening_id"], "candidate_id": None},
                {"_id": 0, "file_id": 1, "filename": 1, "size": 1},
            ) if file_id else None
            if not upload:
                if file_id or f["required"]:
                    errors[f["field_id"]] = "Please upload the file again" if file_id else "Please upload a file"
                continue
            files.append(upload["file_id"])
            answers.append({"field_id": f["field_id"], "label": f["label"], "value": upload["filename"], "file_id": upload["file_id"]})
            if f.get("key") == "resume_file":
                mapped["resume_file"] = upload
            continue
        value, err = _clean_answer(f, (payload.answers or {}).get(f["field_id"]))
        if err:
            errors[f["field_id"]] = err
            continue
        if value in ("", []):
            continue
        answers.append({"field_id": f["field_id"], "label": f["label"],
                        "value": ", ".join(value) if isinstance(value, list) else value})
        if f.get("key"):
            mapped[f["key"]] = value
    if errors:
        raise HTTPException(status_code=400, detail={"message": "Please fix the highlighted fields", "errors": errors})

    email = mapped["email"].lower()
    phone_digits = re.sub(r"\D", "", mapped["phone"])
    existing = await db.recruitment_candidates.find(
        {"opening_id": opening["opening_id"], "is_deleted": {"$ne": True}}, {"_id": 0, "email": 1, "phone": 1},
    ).to_list(5000)
    if any((c.get("email") or "").lower() == email or (phone_digits and re.sub(r"\D", "", c.get("phone") or "")[-10:] == phone_digits[-10:])
           for c in existing):
        raise HTTPException(status_code=409, detail="You've already applied for this position — we'll be in touch.")

    try:
        salary = float(str(mapped.get("salary_expected", "0")).replace(",", "") or 0)
    except ValueError:
        salary = 0
    now = datetime.now(timezone.utc)
    doc = {
        "candidate_id": f"cand_{uuid.uuid4().hex[:12]}",
        "name": mapped["name"],
        "email": email,
        "phone": mapped["phone"],
        "address": mapped.get("address", ""),
        "position_applied": opening.get("title", ""),
        "opening_id": opening["opening_id"],
        "experience_years": mapped.get("experience_years", ""),
        "source": "Application form",
        "salary_expected": salary,
        "salary_offered": 0,
        "resume_link": mapped.get("resume_link", ""),
        "resume_file_id": (mapped.get("resume_file") or {}).get("file_id", ""),
        "resume_file_name": (mapped.get("resume_file") or {}).get("filename", ""),
        "notes": "",
        "assigned_to": "",
        "stage_id": await _new_lead_stage_id(),
        "application_answers": answers,
        "applied_at": now,
        "activity_log": [{"action": "Applied via application form", "at": now.isoformat(), "by": mapped["name"]}],
        "created_by": "application_form",
        "created_at": now,
        "updated_at": now,
        "is_deleted": False,
    }
    await db.recruitment_candidates.insert_one(doc)
    if files:
        await db.recruitment_files.update_many(
            {"file_id": {"$in": files}}, {"$set": {"candidate_id": doc["candidate_id"]}},
        )
    return {"message": "Application submitted"}


@recruitment_router.post("/public/apply/{token}/upload")
async def public_upload_file(token: str, request: Request):
    """Applicant uploads a resume (PDF/DOC/DOCX, max 5 MB) before submitting;
    the returned file_id is sent as that field's answer. Raw file body, with
    the original name in the X-File-Name header (URL-encoded)."""
    opening = await _opening_by_token(token)
    if opening.get("status") != "Open":
        raise HTTPException(status_code=400, detail="This position is no longer accepting applications")
    return await _store_resume_upload(request, {"opening_id": opening["opening_id"]})


@recruitment_router.post("/files/upload")
async def hr_upload_file(request: Request):
    """HR uploads a candidate's resume from the Add/Edit Candidate form; it is
    attached when the candidate is saved (resume_file_id)."""
    user = await get_current_user_from_request(request)
    return await _store_resume_upload(request, {"opening_id": None, "uploaded_by": user["user_id"]})


async def _store_resume_upload(request: Request, extra: dict) -> dict:
    """Validate a raw PDF/DOC/DOCX body (max 5 MB, name in X-File-Name) and
    store it unattached; it's claimed when a candidate is saved with it."""
    from urllib.parse import unquote
    filename = " ".join(unquote(request.headers.get("x-file-name") or "").split())[:150] or "resume"
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext not in UPLOAD_TYPES:
        raise HTTPException(status_code=400, detail="Upload a PDF or Word document (.pdf, .doc, .docx)")
    content = bytearray()
    async for chunk in request.stream():
        content.extend(chunk)
        if len(content) > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=400, detail="The file is larger than 5 MB")
    content = bytes(content)
    mime, looks_right = UPLOAD_TYPES[ext]
    if not content or not looks_right(content):
        raise HTTPException(status_code=400, detail=f"This doesn't look like a valid .{ext} file")
    now = datetime.now(timezone.utc)
    # Uploads never attached to a candidate are cleared after a day.
    await db.recruitment_files.delete_many({"candidate_id": None, "created_at": {"$lt": now - timedelta(days=1)}})
    file_id = uuid.uuid4().hex
    await db.recruitment_files.insert_one({
        "file_id": file_id, **extra, "candidate_id": None,
        "filename": filename, "mime": mime, "size": len(content), "content": content, "created_at": now,
    })
    return {"file_id": file_id, "filename": filename, "size": len(content)}


async def _attach_resume(file_id: str, candidate_id: str) -> str:
    """Claim an uploaded file for a candidate; returns its file name."""
    f = await db.recruitment_files.find_one(
        {"file_id": file_id, "candidate_id": {"$in": [None, candidate_id]}}, {"_id": 0, "filename": 1},
    )
    if not f:
        raise HTTPException(status_code=400, detail="The uploaded resume has expired — please upload it again")
    await db.recruitment_files.update_one({"file_id": file_id}, {"$set": {"candidate_id": candidate_id}})
    return f["filename"]


@recruitment_router.get("/files/{file_id}")
async def download_candidate_file(file_id: str, request: Request):
    """HR-only download of an applicant's uploaded file."""
    from urllib.parse import quote
    await get_current_user_from_request(request)
    f = await db.recruitment_files.find_one({"file_id": file_id, "candidate_id": {"$ne": None}})
    if not f:
        raise HTTPException(status_code=404, detail="File not found")
    return Response(
        content=bytes(f["content"]), media_type=f["mime"],
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(f['filename'])}",
                 "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store"},
    )


# ============== ONBOARDING FORMS ==============
# HR can create any number of onboarding forms, each with a public link
# (/onboarding/<token>) that a new joiner fills in. Submissions hold Aadhaar,
# PAN and bank details, so every staff endpoint here requires HR access.

ONBOARDING_KEYS = {
    "name", "email", "phone", "dob", "blood_group", "designation", "current_address", "permanent_address",
    "aadhaar", "pan", "bank_name", "account_holder", "account_number", "ifsc",
    "emergency_name", "emergency_relation", "emergency_phone",
}
ONBOARDING_CORE = ("name", "email", "phone")
ONBOARDING_TYPES = FORM_FIELD_TYPES - {"file"}
BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"]


def default_onboarding_fields() -> List[dict]:
    return [
        _field("h_personal", "section_heading", "Personal details"),
        _field("name", "short_text", "Full name", True, "name", placeholder="As per your Aadhaar"),
        _field("email", "email", "Email ID", True, "email", placeholder="you@example.com"),
        _field("phone", "phone", "Contact number", True, "phone", placeholder="e.g. 98765 43210"),
        _field("dob", "date", "Date of birth", True, "dob"),
        _field("blood_group", "dropdown", "Blood group", True, "blood_group", options=BLOOD_GROUPS),
        _field("designation", "short_text", "Designation", True, "designation", placeholder="e.g. Digital Marketing Executive"),
        _field("h_address", "section_heading", "Address"),
        _field("current_address", "long_text", "Current address", True, "current_address", placeholder="House no., street, area, city, PIN code"),
        _field("permanent_address", "long_text", "Permanent address", True, "permanent_address", placeholder="House no., street, area, city, PIN code"),
        _field("h_identity", "section_heading", "Identity details"),
        _field("aadhaar", "aadhaar", "Aadhaar number", True, "aadhaar", placeholder="1234 5678 9012"),
        _field("pan", "pan", "PAN number", True, "pan", placeholder="ABCDE1234F"),
        _field("h_bank", "section_heading", "Bank details"),
        _field("bank_name", "short_text", "Bank name", True, "bank_name", placeholder="e.g. State Bank of India"),
        _field("account_holder", "short_text", "Account holder name", True, "account_holder", placeholder="As printed on your passbook"),
        _field("account_number", "account_number", "Account number", True, "account_number"),
        _field("ifsc", "ifsc", "IFSC code", True, "ifsc", placeholder="e.g. SBIN0001234"),
        _field("h_emergency", "section_heading", "Emergency contact"),
        _field("emergency_name", "short_text", "Emergency contact name", True, "emergency_name"),
        _field("emergency_relation", "dropdown", "Relationship", True, "emergency_relation",
               options=["Father", "Mother", "Spouse", "Brother", "Sister", "Son", "Daughter", "Friend", "Other"]),
        _field("emergency_phone", "phone", "Emergency contact number", True, "emergency_phone", placeholder="e.g. 98765 43210"),
    ]


async def _require_hr(request: Request) -> dict:
    from access import has_hr_access
    user = await get_current_user_from_request(request)
    if not has_hr_access(user):
        raise HTTPException(status_code=403, detail="HR Admin access required")
    return user


def _normalize_onboarding_fields(raw):
    return _normalize_form_fields(
        raw, core_keys=ONBOARDING_CORE, mapped_keys=ONBOARDING_KEYS, allowed_types=ONBOARDING_TYPES,
        core_message="Full name, Email ID and Contact number must stay on the form",
    )


async def _onboarding_form_or_404(form_id: str) -> dict:
    form = await db.onboarding_forms.find_one({"form_id": form_id, "is_deleted": {"$ne": True}}, {"_id": 0})
    if not form:
        raise HTTPException(status_code=404, detail="Onboarding form not found")
    return form


class OnboardingFormCreate(BaseModel):
    title: str


class OnboardingFormUpdate(BaseModel):
    title: Optional[str] = None
    intro: Optional[str] = None
    fields: Optional[List[Dict[str, Any]]] = None
    status: Optional[str] = None  # active | closed


@recruitment_router.get("/onboarding/forms")
async def list_onboarding_forms(request: Request):
    await _require_hr(request)
    forms = await db.onboarding_forms.find({"is_deleted": {"$ne": True}}, {"_id": 0}).sort("created_at", -1).to_list(500)
    ids = [f["form_id"] for f in forms]
    counts, latest = {}, {}
    if ids:
        for s in await db.onboarding_submissions.find(
            {"form_id": {"$in": ids}, "is_deleted": {"$ne": True}}, {"_id": 0, "form_id": 1, "submitted_at": 1, "approval_status": 1},
        ).to_list(20000):
            c = counts.setdefault(s["form_id"], {"total": 0, "new": 0})
            c["total"] += 1
            c["new"] += (s.get("approval_status") or "pending") == "pending"
            if s.get("submitted_at") and (s["form_id"] not in latest or s["submitted_at"] > latest[s["form_id"]]):
                latest[s["form_id"]] = s["submitted_at"]
    users = {u["user_id"]: u.get("name", "") for u in await db.users.find(
        {"user_id": {"$in": list({f.get("created_by") for f in forms if f.get("created_by")})}}, {"_id": 0, "user_id": 1, "name": 1},
    ).to_list(200)} if forms else {}
    for f in forms:
        f["submissions"] = counts.get(f["form_id"], {"total": 0, "new": 0})
        f["last_submitted_at"] = latest.get(f["form_id"])
        f["created_by_name"] = users.get(f.get("created_by"), "")
        f["field_count"] = len([x for x in f.get("fields") or [] if x.get("type") != "section_heading"])
        f.pop("fields", None)
    return forms


@recruitment_router.post("/onboarding/forms")
async def create_onboarding_form(payload: OnboardingFormCreate, request: Request):
    user = await _require_hr(request)
    title = " ".join(payload.title.split())[:150]
    if not title:
        raise HTTPException(status_code=400, detail="Give the form a name")
    now = datetime.now(timezone.utc)
    doc = {
        "form_id": f"onb_{uuid.uuid4().hex[:10]}",
        "title": title,
        "intro": "",
        "fields": default_onboarding_fields(),
        "token": secrets.token_urlsafe(9),
        "status": "active",
        "created_by": user["user_id"],
        "created_at": now,
        "updated_at": now,
        "is_deleted": False,
    }
    await db.onboarding_forms.insert_one(doc)
    doc.pop("_id", None)
    return doc


@recruitment_router.get("/onboarding/forms/{form_id}")
async def get_onboarding_form(form_id: str, request: Request):
    """Same shape as an opening's application form, so one editor serves both."""
    await _require_hr(request)
    form = await _onboarding_form_or_404(form_id)
    submissions = await db.onboarding_submissions.count_documents({"form_id": form_id, "is_deleted": {"$ne": True}})
    return {
        "form_id": form_id, "title": form["title"], "apply_token": form["token"],
        "accepting": form.get("status") == "active", "status": form.get("status", "active"),
        "intro": form.get("intro", ""), "fields": form.get("fields") or default_onboarding_fields(),
        "default_fields": default_onboarding_fields(), "submissions": submissions,
    }


@recruitment_router.put("/onboarding/forms/{form_id}")
async def update_onboarding_form(form_id: str, payload: OnboardingFormUpdate, request: Request):
    user = await _require_hr(request)
    form = await _onboarding_form_or_404(form_id)
    update = {"updated_at": datetime.now(timezone.utc), "updated_by": user["user_id"]}
    if payload.title is not None:
        title = " ".join(payload.title.split())[:150]
        if not title:
            raise HTTPException(status_code=400, detail="Give the form a name")
        update["title"] = title
    if payload.intro is not None:
        update["intro"] = payload.intro.strip()[:2000]
    if payload.fields is not None:
        update["fields"] = _normalize_onboarding_fields(payload.fields)
    if payload.status is not None:
        if payload.status not in ("active", "closed"):
            raise HTTPException(status_code=400, detail="Status must be active or closed")
        update["status"] = payload.status
    await db.onboarding_forms.update_one({"form_id": form_id}, {"$set": update})
    merged = {**form, **update}
    return {"apply_token": form["token"], "fields": merged.get("fields"), "intro": merged.get("intro", ""),
            "title": merged["title"], "status": merged.get("status", "active")}


@recruitment_router.delete("/onboarding/forms/{form_id}")
async def delete_onboarding_form(form_id: str, request: Request):
    await _require_hr(request)
    await _onboarding_form_or_404(form_id)
    await db.onboarding_forms.update_one(
        {"form_id": form_id}, {"$set": {"is_deleted": True, "deleted_at": datetime.now(timezone.utc)}},
    )
    return {"message": "Onboarding form deleted"}


@recruitment_router.get("/onboarding/forms/{form_id}/submissions")
async def list_onboarding_submissions(form_id: str, request: Request):
    await _require_hr(request)
    await _onboarding_form_or_404(form_id)
    return await db.onboarding_submissions.find(
        {"form_id": form_id, "is_deleted": {"$ne": True}}, {"_id": 0},
    ).sort("submitted_at", -1).to_list(5000)


# Submissions wait for approval by the super admin; only then can HR create
# the employee from them.
ONBOARDING_APPROVER_EMAIL = "vinoth@drawlead.com"


def _is_onboarding_approver(user: dict) -> bool:
    return user.get("role") == "super_admin" or (user.get("email") or "").strip().lower() == ONBOARDING_APPROVER_EMAIL


async def _submission_or_404(submission_id: str) -> dict:
    sub = await db.onboarding_submissions.find_one({"submission_id": submission_id, "is_deleted": {"$ne": True}}, {"_id": 0})
    if not sub:
        raise HTTPException(status_code=404, detail="Submission not found")
    return sub


@recruitment_router.get("/onboarding/permissions")
async def onboarding_permissions(request: Request):
    user = await _require_hr(request)
    return {"can_approve": _is_onboarding_approver(user), "approver_email": ONBOARDING_APPROVER_EMAIL}


class OnboardingDecision(BaseModel):
    reason: str = ""


@recruitment_router.post("/onboarding/submissions/{submission_id}/approve")
async def approve_onboarding_submission(submission_id: str, request: Request):
    user = await _require_hr(request)
    if not _is_onboarding_approver(user):
        raise HTTPException(status_code=403, detail=f"Only a Super Admin or {ONBOARDING_APPROVER_EMAIL} can approve onboarding details")
    await _submission_or_404(submission_id)
    await db.onboarding_submissions.update_one({"submission_id": submission_id}, {"$set": {
        "approval_status": "approved", "approved_by": user["user_id"], "approved_by_name": user.get("name", ""),
        "approved_at": datetime.now(timezone.utc), "rejection_reason": "",
    }})
    return await _submission_or_404(submission_id)


@recruitment_router.post("/onboarding/submissions/{submission_id}/reject")
async def reject_onboarding_submission(submission_id: str, payload: OnboardingDecision, request: Request):
    user = await _require_hr(request)
    if not _is_onboarding_approver(user):
        raise HTTPException(status_code=403, detail=f"Only a Super Admin or {ONBOARDING_APPROVER_EMAIL} can reject onboarding details")
    sub = await _submission_or_404(submission_id)
    if sub.get("employee_user_id"):
        raise HTTPException(status_code=400, detail="An employee has already been created from these details")
    await db.onboarding_submissions.update_one({"submission_id": submission_id}, {"$set": {
        "approval_status": "rejected", "approved_by": user["user_id"], "approved_by_name": user.get("name", ""),
        "approved_at": datetime.now(timezone.utc), "rejection_reason": payload.reason.strip()[:500],
    }})
    return await _submission_or_404(submission_id)


def _onboarding_values(sub: dict) -> dict:
    return {a["key"]: a["value"] for a in sub.get("answers") or [] if a.get("key")}


def _profile_fields_from(values: dict) -> dict:
    """Onboarding answers -> employee_profiles fields (the names HR Admin shows)."""
    mapping = {
        "phone": "phone", "dob": "date_of_birth", "blood_group": "blood_group",
        "current_address": "address", "permanent_address": "permanent_address",
        "bank_name": "bank_name", "account_holder": "account_holder_name", "account_number": "account_number",
        "ifsc": "ifsc_code", "pan": "pan_number",
        "emergency_name": "emergency_contact_name", "emergency_relation": "emergency_contact_relation",
        "emergency_phone": "emergency_contact_phone",
    }
    out = {dest: values[src] for src, dest in mapping.items() if values.get(src)}
    if values.get("aadhaar"):
        out["aadhar_number"] = re.sub(r"\D", "", values["aadhaar"])
    return out


class OnboardingEmployeeCreate(BaseModel):
    mode: str = "new"              # new = create a login + profile | existing = fill an existing employee's profile
    user_id: str = ""              # existing mode
    designation_id: str = ""       # new mode — sets the designation's module access, as HR Admin does
    department: str = ""
    joining_date: str = ""
    employment_type: str = "full-time"
    work_mode: str = "office"
    employee_id: str = ""
    password: str = ""


@recruitment_router.post("/onboarding/submissions/{submission_id}/create-employee")
async def create_employee_from_onboarding(submission_id: str, payload: OnboardingEmployeeCreate, request: Request):
    user = await _require_hr(request)
    sub = await _submission_or_404(submission_id)
    if (sub.get("approval_status") or "pending") != "approved":
        raise HTTPException(status_code=400, detail="These details must be approved before creating the employee")
    if sub.get("employee_user_id"):
        raise HTTPException(status_code=400, detail="An employee has already been created from these details")
    values = _onboarding_values(sub)
    profile = _profile_fields_from(values)
    now = datetime.now(timezone.utc)

    if payload.mode == "existing":
        target = await db.users.find_one({"user_id": payload.user_id}, {"_id": 0, "user_id": 1, "name": 1, "email": 1})
        if not target:
            raise HTTPException(status_code=404, detail="Employee not found")
        await db.employee_profiles.update_one(
            {"user_id": target["user_id"]},
            {"$set": {**profile, "updated_at": now}, "$setOnInsert": {"user_id": target["user_id"], "created_at": now}},
            upsert=True,
        )
        employee_user_id, action = target["user_id"], "applied"
    elif payload.mode == "new":
        if len(payload.password) < 8:
            raise HTTPException(status_code=400, detail="Set a password of at least 8 characters for the new login")
        desig = await db.designations.find_one({"designation_id": payload.designation_id}, {"_id": 0}) if payload.designation_id else None
        if not desig:
            raise HTTPException(status_code=400, detail="Choose a designation — it decides what the employee can access")
        if await db.users.find_one({"email": {"$regex": f"^{re.escape(sub['email'])}$", "$options": "i"}}, {"_id": 1}):
            raise HTTPException(status_code=409, detail="An account with this email already exists — use “Add to existing employee” instead")
        import hr_routes
        data = hr_routes.CreateEmployeeRequest(
            full_name=sub["name"], email=sub["email"], phone=values.get("phone", ""),
            date_of_birth=values.get("dob") or None, blood_group=values.get("blood_group", ""),
            bank_name=profile.get("bank_name", ""), account_number=profile.get("account_number", ""),
            ifsc_code=profile.get("ifsc_code", ""), pan_number=profile.get("pan_number", ""),
            aadhar_number=profile.get("aadhar_number", ""), employee_id=payload.employee_id.strip(),
            designation=desig.get("title", ""), department=payload.department.strip(),
            employment_type=payload.employment_type or "full-time", joining_date=payload.joining_date or None,
            work_location=payload.work_mode or "office", work_mode=payload.work_mode or "office",
            role="employee", module_access=desig.get("module_access") or [], password=payload.password,
            emergency_contact_name=profile.get("emergency_contact_name", ""),
            emergency_contact_phone=profile.get("emergency_contact_phone", ""),
            emergency_contact_relation=profile.get("emergency_contact_relation", ""),
            address=profile.get("address", ""),
        )
        created = await hr_routes.create_employee(data, request)
        employee_user_id, action = created["user_id"], "created"
        # Fields HR Admin's create endpoint doesn't take.
        extra = {k: profile[k] for k in ("account_holder_name", "permanent_address") if profile.get(k)}
        if extra:
            await db.employee_profiles.update_one({"user_id": employee_user_id}, {"$set": extra})
        await db.users.update_one({"user_id": employee_user_id}, {"$set": {"designation_id": desig["designation_id"]}})
    else:
        raise HTTPException(status_code=400, detail="Mode must be new or existing")

    await db.onboarding_submissions.update_one({"submission_id": submission_id}, {"$set": {
        "employee_user_id": employee_user_id, "employee_action": action,
        "employee_linked_by": user["user_id"], "employee_linked_at": now,
    }})
    return await _submission_or_404(submission_id)


@recruitment_router.delete("/onboarding/submissions/{submission_id}")
async def delete_onboarding_submission(submission_id: str, request: Request):
    await _require_hr(request)
    res = await db.onboarding_submissions.update_one(
        {"submission_id": submission_id}, {"$set": {"is_deleted": True, "deleted_at": datetime.now(timezone.utc)}},
    )
    if res.matched_count == 0:
        raise HTTPException(status_code=404, detail="Submission not found")
    return {"success": True}


async def _onboarding_by_token(token: str) -> dict:
    form = await db.onboarding_forms.find_one({"token": token, "is_deleted": {"$ne": True}}, {"_id": 0}) if token else None
    if not form:
        raise HTTPException(status_code=404, detail="This onboarding link isn't valid")
    return form


@recruitment_router.get("/public/onboarding/{token}")
async def public_onboarding_form(token: str):
    form = await _onboarding_by_token(token)
    return {
        "title": form["title"], "intro": form.get("intro", ""),
        "fields": form.get("fields") or default_onboarding_fields(),
        "accepting": form.get("status") == "active",
    }


@recruitment_router.post("/public/onboarding/{token}")
async def public_submit_onboarding(token: str, payload: ApplicationSubmit):
    form = await _onboarding_by_token(token)
    if payload.website:
        return {"message": "Details submitted"}  # bot — drop it quietly
    if form.get("status") != "active":
        raise HTTPException(status_code=400, detail="This onboarding form is closed. Please contact HR.")
    answers, mapped, errors = [], {}, {}
    for f in form.get("fields") or default_onboarding_fields():
        if f["type"] in ("section_heading", "file"):
            continue
        value, err = _clean_answer(f, (payload.answers or {}).get(f["field_id"]))
        if err:
            errors[f["field_id"]] = err
            continue
        if value in ("", []):
            continue
        answers.append({"field_id": f["field_id"], "key": f.get("key", ""), "type": f["type"], "label": f["label"],
                        "value": ", ".join(value) if isinstance(value, list) else value})
        if f.get("key"):
            mapped[f["key"]] = value
    if errors:
        raise HTTPException(status_code=400, detail={"message": "Please fix the highlighted fields", "errors": errors})

    email = mapped["email"].lower()
    if await db.onboarding_submissions.find_one(
        {"form_id": form["form_id"], "email": email, "is_deleted": {"$ne": True}}, {"_id": 1},
    ):
        raise HTTPException(status_code=409, detail="You've already submitted this form. Please contact HR to change your details.")
    now = datetime.now(timezone.utc)
    await db.onboarding_submissions.insert_one({
        "submission_id": f"onbs_{uuid.uuid4().hex[:12]}",
        "form_id": form["form_id"],
        "name": mapped["name"],
        "email": email,
        "phone": mapped["phone"],
        "designation": mapped.get("designation", ""),
        "answers": answers,
        "approval_status": "pending",
        "submitted_at": now,
        "is_deleted": False,
    })
    await _notify_onboarding_submitted(form, mapped, now)
    return {"message": "Details submitted"}


async def _notify_onboarding_submitted(form: dict, mapped: dict, submitted_at: datetime):
    """Email the approver. ID and bank numbers are deliberately left out of the
    email — they're only viewable inside Drawlead OS."""
    import os
    from html import escape
    try:
        from notification_service import send_notification
        app_url = os.environ.get("APP_URL", "")
        if "drawlead" not in app_url:
            app_url = "https://os.drawlead.com"
        when = submitted_at.astimezone(timezone(timedelta(hours=5, minutes=30))).strftime("%d %b %Y, %I:%M %p IST")
        rows = "".join(
            f'<tr><td style="padding:6px 12px 6px 0;color:#71717a;">{label}</td><td style="padding:6px 0;color:#18181b;"><b>{escape(str(value))}</b></td></tr>'
            for label, value in (("Name", mapped.get("name")), ("Email", mapped.get("email")), ("Contact", mapped.get("phone")),
                                 ("Designation", mapped.get("designation") or "—"), ("Form", form.get("title")), ("Submitted", when))
        )
        content = (
            "<p>A new joiner has submitted their onboarding details and is waiting for your approval.</p>"
            f'<table cellpadding="0" cellspacing="0" style="margin:16px 0;font-size:14px;">{rows}</table>'
            "<p>Open Drawlead OS → HR Admin → Recruitment → Onboarding to review the full details (ID and bank details are shown only there) and approve.</p>"
        )
        await send_notification(
            [ONBOARDING_APPROVER_EMAIL], f"Onboarding details submitted — {mapped.get('name', '')}",
            "New onboarding submission", content, f"{app_url}/recruitment", "Review & approve",
        )
    except Exception:
        import logging
        logging.getLogger(__name__).exception("Onboarding submission email failed")


# ============== CANDIDATES ROUTES ==============

@recruitment_router.get("/candidates")
async def get_candidates(request: Request):
    await get_current_user_from_request(request)
    candidates = await db.recruitment_candidates.find(
        {"is_deleted": {"$ne": True}}, {"_id": 0}
    ).sort("created_at", -1).to_list(5000)

    user_ids = list(set(c.get("assigned_to") for c in candidates if c.get("assigned_to")))
    users_map = {}
    if user_ids:
        users = await db.users.find({"user_id": {"$in": user_ids}}, {"_id": 0, "user_id": 1, "name": 1}).to_list(200)
        users_map = {u["user_id"]: u["name"] for u in users}
    for c in candidates:
        c["assigned_to_name"] = users_map.get(c.get("assigned_to"), "")

    return candidates

@recruitment_router.post("/candidates")
async def create_candidate(payload: CandidateCreate, request: Request):
    user = await get_current_user_from_request(request)
    if not payload.name.strip():
        raise HTTPException(status_code=400, detail="Candidate name is required")

    stage_id = payload.stage_id
    if not stage_id:
        first_stage = await db.recruitment_stages.find_one(
            {"is_deleted": {"$ne": True}}, {"_id": 0}, sort=[("order", 1)]
        )
        stage_id = first_stage["stage_id"] if first_stage else ""

    candidate_id = f"cand_{uuid.uuid4().hex[:12]}"
    now = datetime.now(timezone.utc)
    doc = {
        "candidate_id": candidate_id,
        **payload.dict(exclude={"stage_id"}),
        "stage_id": stage_id,
        "activity_log": [{"action": "Candidate added", "at": now.isoformat(), "by": user.get("name", "")}],
        "created_by": user["user_id"],
        "created_at": now,
        "updated_at": now,
        "is_deleted": False,
    }
    doc["resume_file_name"] = await _attach_resume(payload.resume_file_id, candidate_id) if payload.resume_file_id else ""
    await db.recruitment_candidates.insert_one(doc)
    doc.pop("_id", None)
    return doc

@recruitment_router.put("/candidates/{candidate_id}")
async def update_candidate(candidate_id: str, payload: CandidateUpdate, request: Request):
    user = await get_current_user_from_request(request)
    candidate = await db.recruitment_candidates.find_one({"candidate_id": candidate_id}, {"_id": 0})
    if not candidate:
        raise HTTPException(status_code=404, detail="Candidate not found")

    update_dict = {k: v for k, v in payload.dict().items() if v is not None}
    now = datetime.now(timezone.utc)
    update_dict["updated_at"] = now
    if "resume_file_id" in update_dict:
        new_file = update_dict["resume_file_id"]
        if not new_file:
            update_dict["resume_file_name"] = ""
        elif new_file != candidate.get("resume_file_id"):
            update_dict["resume_file_name"] = await _attach_resume(new_file, candidate_id)
        else:
            del update_dict["resume_file_id"]

    push_ops = {}
    if update_dict.get("stage_id") and update_dict["stage_id"] != candidate.get("stage_id"):
        stage = await db.recruitment_stages.find_one({"stage_id": update_dict["stage_id"]}, {"_id": 0})
        push_ops["activity_log"] = {
            "action": f"Moved to {stage.get('name') if stage else update_dict['stage_id']}",
            "at": now.isoformat(),
            "by": user.get("name", ""),
        }

    mongo_update = {"$set": update_dict}
    if push_ops:
        mongo_update["$push"] = push_ops
    await db.recruitment_candidates.update_one({"candidate_id": candidate_id}, mongo_update)
    return await db.recruitment_candidates.find_one({"candidate_id": candidate_id}, {"_id": 0})

@recruitment_router.delete("/candidates/{candidate_id}")
async def delete_candidate(candidate_id: str, request: Request):
    await get_current_user_from_request(request)
    await db.recruitment_candidates.update_one(
        {"candidate_id": candidate_id},
        {"$set": {"is_deleted": True, "deleted_at": datetime.now(timezone.utc)}},
    )
    return {"message": "Candidate deleted"}

@recruitment_router.get("/team-members")
async def get_team_members(request: Request):
    """Recruiter/assignee dropdown — any active user."""
    await get_current_user_from_request(request)
    users = await db.users.find(
        {"is_active": {"$ne": False}, "status": {"$ne": "inactive"}}, {"_id": 0, "user_id": 1, "name": 1}
    ).sort("name", 1).to_list(500)
    return users


# ============== OFFER LETTERS ==============
# HR writes offer letters for employees / approved hires: recipient name,
# address and date, a pasted body ("Dear …" to the last line), and the
# letterhead + signature from Offer Letter Settings. The PDF itself is
# rendered in the browser so it matches the on-screen preview exactly.

OFFER_SETTINGS_DEFAULTS = {
    "company_address": "No. 624, 3rd Floor, C2, Khivraj Building,\nAnna Salai, Chennai - 600 006",
    "company_email": "Official@drawlead.com",
    "company_phone": "+91 6383145061",
    "signer_name": "Vinoth Kumar Babu",
    "signer_title": "FOUNDER & CEO",
    "signer_email": "vinoth@drawlead.com",
    "regards_label": "Regards,",
    "signature_image": "",      # empty -> falls back to the invoice signature in Company Profile
    "logo_url": "",             # empty -> Company Profile logo
    "letter_title": "JOB OFFER LETTER",
    "top_bar_color": "#201504",
    "accent_color": "#32b46f",
    "show_watermark": True,
}
_OFFER_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
_OFFER_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


class OfferLetterSettingsUpdate(BaseModel):
    company_address: Optional[str] = None
    company_email: Optional[str] = None
    company_phone: Optional[str] = None
    signer_name: Optional[str] = None
    signer_title: Optional[str] = None
    signer_email: Optional[str] = None
    regards_label: Optional[str] = None
    signature_image: Optional[str] = None
    logo_url: Optional[str] = None
    letter_title: Optional[str] = None
    top_bar_color: Optional[str] = None
    accent_color: Optional[str] = None
    show_watermark: Optional[bool] = None


class OfferLetterPayload(BaseModel):
    recipient_name: str
    recipient_address: str = ""
    recipient_email: str = ""
    position: str = ""
    letter_date: str                 # YYYY-MM-DD
    letter_title: str = ""
    body: str
    signer_name: str = ""
    signer_title: str = ""
    signer_email: str = ""
    source: str = "manual"           # employee | onboarding | manual
    source_id: str = ""
    letter_type: str = "offer"       # offer | experience | relieving
    joining_date: str = ""           # YYYY-MM-DD (experience / relieving)
    relieving_date: str = ""         # YYYY-MM-DD (experience / relieving)
    show_candidate_sign: bool = True  # offer letters: "Accepted by" block for the candidate


LETTER_TYPES = {"offer": "OFR", "experience": "EXP", "relieving": "REL"}


def _letter_type(value: Optional[str]) -> str:
    return value if value in LETTER_TYPES else "offer"


def _type_filter(letter_type: str) -> dict:
    if letter_type == "offer":
        return {"$or": [{"letter_type": "offer"}, {"letter_type": {"$exists": False}}, {"letter_type": None}, {"letter_type": ""}]}
    return {"letter_type": letter_type}


_REF_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"   # no 0/O, 1/I lookalikes
_SERIAL_REF = re.compile(r"^DL-[A-Z]{3}-\d{4}-\d{4}$")    # old sequential format, replaced on read


async def _next_ref_no(letter_type: str, when: Optional[datetime] = None) -> str:
    """Unique random reference number, e.g. DL-OFR-K7M3-Q9XA (not guessable or sequential)."""
    code = LETTER_TYPES[_letter_type(letter_type)]
    for _ in range(20):
        raw = "".join(secrets.choice(_REF_ALPHABET) for _ in range(8))
        ref = f"DL-{code}-{raw[:4]}-{raw[4:]}"
        if not await db.offer_letters.find_one({"ref_no": ref}, {"_id": 1}):
            return ref
    raise HTTPException(status_code=500, detail="Could not generate a unique reference number")


def _ymd(value) -> str:
    """Normalise a stored date (datetime or string) to YYYY-MM-DD, or ''."""
    if not value:
        return ""
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%d")
    m = re.match(r"^(\d{4}-\d{2}-\d{2})", str(value).strip())
    if m:
        return m.group(1)
    for fmt in ("%d-%m-%Y", "%d/%m/%Y", "%d %b %Y", "%d %B %Y"):
        try:
            return datetime.strptime(str(value).strip(), fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    return ""


async def _offer_settings() -> dict:
    doc = await db.offer_letter_settings.find_one({"_id": "default"}) or {}
    doc.pop("_id", None)
    out = {**OFFER_SETTINGS_DEFAULTS, **doc}
    profile = await db.company_profile.find_one({}, {"_id": 0, "logo_url": 1, "invoice_signature_image": 1, "company_name": 1}) or {}
    out["fallback_logo_url"] = profile.get("logo_url") or ""
    out["fallback_signature_image"] = profile.get("invoice_signature_image") or ""
    out["company_name"] = profile.get("company_name") or "Drawlead"
    return out


@recruitment_router.get("/offer-letters/settings")
async def get_offer_letter_settings(request: Request):
    await _require_hr(request)
    return await _offer_settings()


@recruitment_router.get("/letterhead")
async def get_letterhead(request: Request):
    """Read-only letterhead for documents employees can open themselves (their payslips):
    address, contacts, logo, signature and colours — any signed-in user."""
    await get_current_user_from_request(request)
    s = await _offer_settings()
    keys = ("company_name", "company_address", "company_email", "company_phone", "signer_name", "signer_title",
            "signature_image", "fallback_signature_image", "logo_url", "fallback_logo_url",
            "top_bar_color", "accent_color", "show_watermark")
    return {k: s.get(k) for k in keys}


@recruitment_router.put("/offer-letters/settings")
async def update_offer_letter_settings(payload: OfferLetterSettingsUpdate, request: Request):
    user = await _require_hr(request)
    data = payload.model_dump(exclude_unset=True)
    for key in ("top_bar_color", "accent_color"):
        if key in data and data[key] is not None and not _OFFER_COLOR.match(data[key]):
            raise HTTPException(status_code=400, detail=f"{key.replace('_', ' ').capitalize()} must be a hex colour like #34b36f")
    for key in ("signature_image", "logo_url"):
        if data.get(key) and len(data[key]) > 3_000_000:
            raise HTTPException(status_code=400, detail="Image is too large — keep it under 2 MB")
    data = {k: (v.strip() if isinstance(v, str) and k not in ("signature_image", "logo_url") else v) for k, v in data.items() if v is not None}
    data["updated_at"] = datetime.now(timezone.utc)
    data["updated_by"] = user["user_id"]
    await db.offer_letter_settings.update_one({"_id": "default"}, {"$set": data}, upsert=True)
    return await _offer_settings()


@recruitment_router.get("/offer-letters/recipients")
async def offer_letter_recipients(request: Request, type: str = "offer"):
    """Everyone a letter can be addressed to: approved onboarding hires (not
    yet employees) and employees, with whatever address we have. Offer letters
    list current employees only; experience / relieving letters also list past
    (relieved) employees with their joining and relieving dates."""
    await _require_hr(request)
    letter_type = _letter_type(type)
    out = []
    subs = await db.onboarding_submissions.find(
        {"is_deleted": {"$ne": True}, "approval_status": "approved"},
        {"_id": 0, "submission_id": 1, "name": 1, "email": 1, "designation": 1, "answers": 1, "employee_user_id": 1, "submitted_at": 1},
    ).sort("submitted_at", -1).to_list(1000)
    linked = set()
    for s in subs:
        values = _onboarding_values(s)
        if s.get("employee_user_id"):
            linked.add(s["employee_user_id"])
        out.append({
            "source": "onboarding", "id": s["submission_id"], "name": s.get("name", ""), "email": s.get("email", ""),
            "designation": s.get("designation", ""),
            "address": values.get("current_address") or values.get("permanent_address") or "",
        })
    user_filter = {"status": {"$ne": "inactive"}} if letter_type == "offer" else {"role": {"$ne": "super_admin"}}
    users = await db.users.find(
        user_filter,
        {"_id": 0, "user_id": 1, "name": 1, "email": 1, "designation": 1, "status": 1, "join_date": 1, "created_at": 1},
    ).sort("name", 1).to_list(2000)
    profiles = {
        p["user_id"]: p for p in await db.employee_profiles.find(
            {"user_id": {"$in": [u["user_id"] for u in users]}},
            {"_id": 0, "user_id": 1, "address": 1, "permanent_address": 1, "designation": 1, "department": 1,
             "joining_date": 1, "relieving_date": 1, "status": 1},
        ).to_list(2000)
    }
    for u in users:
        p = profiles.get(u["user_id"], {})
        past = u.get("status") == "inactive" or p.get("status") == "inactive"
        out.append({
            "source": "employee", "id": u["user_id"], "name": u.get("name", ""), "email": u.get("email", ""),
            "designation": u.get("designation") or p.get("designation") or "",
            "department": p.get("department") or "",
            "address": p.get("address") or p.get("permanent_address") or "",
            "has_onboarding": u["user_id"] in linked,
            "employment": "past" if past else "current",
            "joining_date": _ymd(p.get("joining_date") or u.get("join_date")),
            "relieving_date": _ymd(p.get("relieving_date")) if past else "",
        })
    return out


def _clean_offer(payload: OfferLetterPayload) -> dict:
    name = payload.recipient_name.strip()
    body = payload.body.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Enter the recipient's name")
    if not body:
        raise HTTPException(status_code=400, detail="Paste the letter content")
    if len(body) > 30000:
        raise HTTPException(status_code=400, detail="Letter content is too long")
    if not _OFFER_DATE.match(payload.letter_date or ""):
        raise HTTPException(status_code=400, detail="Pick the letter date")
    return {
        "recipient_name": name[:200],
        "recipient_address": payload.recipient_address.strip()[:1000],
        "recipient_email": payload.recipient_email.strip()[:200],
        "position": payload.position.strip()[:200],
        "letter_date": payload.letter_date,
        "letter_title": payload.letter_title.strip()[:120],
        "body": body,
        "signer_name": payload.signer_name.strip()[:200],
        "signer_title": payload.signer_title.strip()[:200],
        "signer_email": payload.signer_email.strip()[:200],
        "source": payload.source if payload.source in ("employee", "onboarding", "manual") else "manual",
        "source_id": payload.source_id.strip()[:100],
        "letter_type": _letter_type(payload.letter_type),
        "joining_date": payload.joining_date if _OFFER_DATE.match(payload.joining_date or "") else "",
        "relieving_date": payload.relieving_date if _OFFER_DATE.match(payload.relieving_date or "") else "",
        "show_candidate_sign": bool(payload.show_candidate_sign),
    }


async def _offer_or_404(letter_id: str) -> dict:
    doc = await db.offer_letters.find_one({"letter_id": letter_id, "is_deleted": {"$ne": True}}, {"_id": 0})
    if not doc:
        raise HTTPException(status_code=404, detail="Letter not found")
    if not doc.get("ref_no") or _SERIAL_REF.match(doc["ref_no"]):
        doc["ref_no"] = await _next_ref_no(doc.get("letter_type") or "offer", doc.get("created_at"))
        await db.offer_letters.update_one({"letter_id": letter_id}, {"$set": {"ref_no": doc["ref_no"]}})
    return doc


@recruitment_router.get("/offer-letters")
async def list_offer_letters(request: Request, type: str = "offer"):
    await _require_hr(request)
    query = {"is_deleted": {"$ne": True}, **_type_filter(_letter_type(type))}
    # Letters created before reference numbers existed get one now, oldest first.
    missing = await db.offer_letters.find(
        {**query, "$and": [{"$or": [{"ref_no": {"$exists": False}}, {"ref_no": {"$regex": _SERIAL_REF.pattern}}]}]},
        {"_id": 0, "letter_id": 1, "letter_type": 1, "created_at": 1},
    ).to_list(1000)
    for m in missing:
        ref = await _next_ref_no(m.get("letter_type") or "offer", m.get("created_at"))
        await db.offer_letters.update_one({"letter_id": m["letter_id"]}, {"$set": {"ref_no": ref}})
    return await db.offer_letters.find(query, {"_id": 0}).sort("created_at", -1).to_list(1000)


@recruitment_router.post("/offer-letters")
async def create_offer_letter(payload: OfferLetterPayload, request: Request):
    user = await _require_hr(request)
    now = datetime.now(timezone.utc)
    clean = _clean_offer(payload)
    doc = {
        "letter_id": f"ofl_{uuid.uuid4().hex[:12]}",
        "ref_no": await _next_ref_no(clean["letter_type"], now),
        **clean,
        "created_by": user["user_id"], "created_by_name": user.get("name", ""),
        "created_at": now, "updated_at": now, "is_deleted": False,
    }
    await db.offer_letters.insert_one(doc)
    return await _offer_or_404(doc["letter_id"])


@recruitment_router.put("/offer-letters/{letter_id}")
async def update_offer_letter(letter_id: str, payload: OfferLetterPayload, request: Request):
    user = await _require_hr(request)
    existing = await _offer_or_404(letter_id)
    clean = _clean_offer(payload)
    clean["letter_type"] = existing.get("letter_type") or "offer"   # a letter keeps its type (and Ref No)
    await db.offer_letters.update_one({"letter_id": letter_id}, {"$set": {
        **clean, "updated_at": datetime.now(timezone.utc), "updated_by": user["user_id"],
    }})
    return await _offer_or_404(letter_id)


@recruitment_router.delete("/offer-letters/{letter_id}")
async def delete_offer_letter(letter_id: str, request: Request):
    user = await _require_hr(request)
    await _offer_or_404(letter_id)
    await db.offer_letters.update_one({"letter_id": letter_id}, {"$set": {
        "is_deleted": True, "deleted_by": user["user_id"], "deleted_at": datetime.now(timezone.utc),
    }})
    return {"message": "Letter deleted"}


# ---- email an offer letter (PDF attached) ----

class OfferLetterEmailPayload(BaseModel):
    to: str
    cc: Optional[str] = ""
    subject: str
    message: str
    pdf_base64: str
    file_name: Optional[str] = "Offer Letter.pdf"


_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _email_list(raw: str) -> List[str]:
    out = [e.strip() for e in re.split(r"[,;\s]+", raw or "") if e.strip()]
    bad = [e for e in out if not _EMAIL_RE.match(e)]
    if bad:
        raise HTTPException(status_code=400, detail=f"Invalid email address: {', '.join(bad)}")
    return out


def _decode_pdf(pdf_base64: str) -> str:
    """Validate a base64 PDF from the browser; returns the clean base64 string."""
    import base64
    pdf_b64 = (pdf_base64 or "").split(",", 1)[-1].strip()
    try:
        pdf_bytes = base64.b64decode(pdf_b64, validate=True)
    except Exception:
        raise HTTPException(status_code=400, detail="The PDF attachment is not valid")
    if not pdf_bytes.startswith(b"%PDF") or len(pdf_bytes) > 20 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="The PDF attachment is not valid")
    return pdf_b64


async def send_pdf_email(*, to: str, cc: str, subject: str, message: str, pdf_base64: str,
                         file_name: str, reply_to: Optional[str] = None) -> dict:
    """Send a branded email with one PDF attachment (Resend). Shared by letters and payslips.
    Returns {"to": [...], "cc": [...], "subject": ..., "email_id": ...}."""
    import asyncio
    import os
    from html import escape

    to_list = _email_list(to)
    cc_list = _email_list(cc or "")
    if not to_list:
        raise HTTPException(status_code=400, detail="Enter the recipient's email address")
    if not (subject or "").strip() or not (message or "").strip():
        raise HTTPException(status_code=400, detail="Subject and message are required")
    pdf_b64 = _decode_pdf(pdf_base64)

    try:
        import resend
    except ImportError:
        raise HTTPException(status_code=503, detail="Email service is not installed on the server")
    api_key = os.environ.get("RESEND_API_KEY", "")
    if not api_key or api_key == "re_your_api_key_here":
        raise HTTPException(status_code=503, detail="Email service is not configured (RESEND_API_KEY)")
    resend.api_key = api_key

    settings = await _offer_settings()
    company = settings.get("company_name") or "Drawlead"
    accent = settings.get("accent_color") or "#32b46f"
    sender = os.environ.get("SENDER_EMAIL", "onboarding@resend.dev")
    from_addr = sender if "<" in sender else f"{company} <{sender}>"

    file_name = re.sub(r'[\\/:*?"<>|]+', " ", file_name or "Document.pdf").strip() or "Document.pdf"
    if not file_name.lower().endswith(".pdf"):
        file_name += ".pdf"
    body_html = "<br>".join(escape(line) for line in message.strip().splitlines())
    html = f"""<div style="background:#f4f5f7;padding:24px 12px;font-family:Arial,Helvetica,sans-serif">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:10px;overflow:hidden;border:1px solid #e5e7eb">
    <div style="height:6px;background:{escape(accent)}"></div>
    <div style="padding:28px 28px 8px;color:#1f2937;font-size:15px;line-height:1.6">{body_html}</div>
    <div style="margin:16px 28px 28px;padding:12px 14px;background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;font-size:13px;color:#4b5563">
      &#128206; Attached: <strong>{escape(file_name)}</strong>
    </div>
  </div>
  <div style="max-width:600px;margin:10px auto 0;text-align:center;font-size:11px;color:#9ca3af">{escape(company)}</div>
</div>"""
    params = {
        "from": from_addr,
        "to": to_list,
        "subject": subject.strip(),
        "html": html,
        "text": message.strip(),
        "attachments": [{"filename": file_name, "content": pdf_b64}],
    }
    if cc_list:
        params["cc"] = cc_list
    if reply_to:
        params["reply_to"] = reply_to
    try:
        result = await asyncio.to_thread(resend.Emails.send, params)
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Email could not be sent: {e}")
    return {"to": to_list, "cc": cc_list, "subject": subject.strip(),
            "email_id": (result or {}).get("id") if isinstance(result, dict) else None}


@recruitment_router.post("/offer-letters/{letter_id}/email")
async def email_offer_letter(letter_id: str, payload: OfferLetterEmailPayload, request: Request):
    """Email the letter to the candidate with the PDF (rendered in the browser) attached."""
    user = await _require_hr(request)
    letter = await _offer_or_404(letter_id)
    settings = await _offer_settings()
    sent = await send_pdf_email(
        to=payload.to, cc=payload.cc or "", subject=payload.subject, message=payload.message,
        pdf_base64=payload.pdf_base64, file_name=payload.file_name or "Offer Letter.pdf",
        reply_to=letter.get("signer_email") or settings.get("signer_email") or user.get("email"),
    )
    now = datetime.now(timezone.utc)
    entry = {**sent, "sent_at": now, "sent_by": user["user_id"], "sent_by_name": user.get("name", "")}
    await db.offer_letters.update_one({"letter_id": letter_id}, {
        "$set": {"last_emailed_at": now, "last_emailed_to": ", ".join(sent["to"])},
        "$push": {"email_log": entry},
    })
    return await _offer_or_404(letter_id)

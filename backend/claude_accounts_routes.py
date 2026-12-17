"""
HR Admin -> Others -> Claude.

Register of the company's Claude subscriptions: which mail id, which plan, who
uses it and when it starts/ends. Passwords are deliberately not stored.

Active / expiring / expired is derived from the dates by the UI, so nothing
here has to run daily to keep a status up to date.
"""
import uuid
from datetime import date, datetime, timezone
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, EmailStr, Field, field_validator, model_validator

claude_accounts_router = APIRouter(prefix="/hr/claude-accounts", tags=["hr-claude-accounts"])
db = None


def init_claude_accounts_db(database):
    global db
    db = database


async def _require_hr_admin(request: Request) -> dict:
    """Same rule as `isHRAdmin` in HRAdminPage.js, which shows the tab."""
    session_token = request.cookies.get("session_token") or (
        (request.headers.get("Authorization") or "").replace("Bearer ", "").strip() or None
    )
    if not session_token:
        raise HTTPException(status_code=401, detail="Not authenticated")
    session = await db.user_sessions.find_one({"session_token": session_token}, {"_id": 0})
    if not session:
        raise HTTPException(status_code=401, detail="Invalid session")
    user = await db.users.find_one({"user_id": session["user_id"]}, {"_id": 0, "password_hash": 0})
    if not user:
        raise HTTPException(status_code=401, detail="User not found")
    if user.get("role") not in ("super_admin", "admin", "hr_manager", "hr_admin") \
            and "hr_admin" not in (user.get("module_access") or []):
        raise HTTPException(status_code=403, detail="HR Admin access required")
    return user


class ClaudeAccount(BaseModel):
    email: EmailStr
    name: str = Field(min_length=1, max_length=120)
    plan: Literal["Pro", "Max 5x", "Max 20x", "Team", "Enterprise", "API", "Other"] = "Pro"
    start_date: date
    end_date: date
    billing_cycle: Literal["monthly", "yearly"] = "monthly"
    amount: float = Field(default=0, ge=0)
    currency: Literal["INR", "USD"] = "INR"
    used_by: str = Field(default="", max_length=120)
    notes: str = Field(default="", max_length=1000)

    @field_validator("name", "used_by", "notes", mode="before")
    @classmethod
    def _strip(cls, v):
        return v.strip() if isinstance(v, str) else v

    @model_validator(mode="after")
    def _dates_in_order(self):
        if self.end_date < self.start_date:
            raise ValueError("End date must be on or after the start date")
        return self


async def _doc(payload: ClaudeAccount, exclude_id: Optional[str] = None) -> dict:
    doc = payload.model_dump(mode="json")
    doc["email"] = doc["email"].lower()
    query = {"email": doc["email"]}
    if exclude_id:
        query["account_id"] = {"$ne": exclude_id}
    if await db.claude_accounts.find_one(query, {"_id": 1}):
        raise HTTPException(status_code=409, detail="This mail id is already added — edit that account instead")
    return doc


@claude_accounts_router.get("")
async def list_accounts(request: Request):
    await _require_hr_admin(request)
    return await db.claude_accounts.find({}, {"_id": 0}).sort("end_date", 1).to_list(1000)


@claude_accounts_router.post("")
async def create_account(payload: ClaudeAccount, request: Request):
    user = await _require_hr_admin(request)
    now = datetime.now(timezone.utc).isoformat()
    doc = {
        "account_id": f"claude_{uuid.uuid4().hex[:12]}",
        **await _doc(payload),
        "created_by": user["user_id"],
        "created_at": now,
        "updated_at": now,
    }
    await db.claude_accounts.insert_one(dict(doc))
    return doc


@claude_accounts_router.put("/{account_id}")
async def update_account(account_id: str, payload: ClaudeAccount, request: Request):
    await _require_hr_admin(request)
    doc = await _doc(payload, exclude_id=account_id)
    doc["updated_at"] = datetime.now(timezone.utc).isoformat()
    res = await db.claude_accounts.update_one({"account_id": account_id}, {"$set": doc})
    if not res.matched_count:
        raise HTTPException(status_code=404, detail="Account not found")
    return await db.claude_accounts.find_one({"account_id": account_id}, {"_id": 0})


@claude_accounts_router.delete("/{account_id}")
async def delete_account(account_id: str, request: Request):
    await _require_hr_admin(request)
    res = await db.claude_accounts.delete_one({"account_id": account_id})
    if not res.deleted_count:
        raise HTTPException(status_code=404, detail="Account not found")
    return {"ok": True}

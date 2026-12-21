"""
HR Admin -> Others -> Claude.

Register of the company's Claude subscriptions: which mail id, which plan, who
uses it and when it starts/ends. Passwords are deliberately not stored.

Active / expiring / expired is derived from the dates by the UI, so nothing
here has to run daily to keep a status up to date. `is_active` = False marks
an account that is no longer in use, whatever its dates.

Every create and renewal also records a payment for that billing period in
claude_account_payments, so each account keeps a month-by-month history.
"""
import uuid
from datetime import date, datetime, timedelta, timezone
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
    is_active: bool = True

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


async def _record_payment(account: dict, period_start: str, period_end: str, source: str, user_id: str,
                          paid_on: Optional[str] = None, note: str = "", amount: Optional[float] = None,
                          currency: Optional[str] = None) -> dict:
    doc = {
        "payment_id": f"cpay_{uuid.uuid4().hex[:12]}",
        "account_id": account["account_id"],
        "period_start": period_start,
        "period_end": period_end,
        "plan": account.get("plan", ""),
        "billing_cycle": account.get("billing_cycle", "monthly"),
        "amount": account.get("amount", 0) if amount is None else amount,
        "currency": currency or account.get("currency", "INR"),
        "paid_on": paid_on or period_start,
        "note": note,
        "source": source,  # created | renewed | manual
        "created_by": user_id,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    await db.claude_account_payments.insert_one(dict(doc))
    return doc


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
    await _record_payment(doc, doc["start_date"], doc["end_date"], "created", user["user_id"])
    return doc


@claude_accounts_router.put("/{account_id}")
async def update_account(account_id: str, payload: ClaudeAccount, request: Request, renew: bool = False):
    """`renew=true` (the Renew button) also records a payment for the new period."""
    user = await _require_hr_admin(request)
    old = await db.claude_accounts.find_one({"account_id": account_id}, {"_id": 0})
    if not old:
        raise HTTPException(status_code=404, detail="Account not found")
    doc = await _doc(payload, exclude_id=account_id)
    doc["updated_at"] = datetime.now(timezone.utc).isoformat()
    await db.claude_accounts.update_one({"account_id": account_id}, {"$set": doc})
    updated = await db.claude_accounts.find_one({"account_id": account_id}, {"_id": 0})
    if renew:
        await _ensure_history(old, user["user_id"])  # keep the period being renewed in the history
        # A running plan renews from the day after it ends; a lapsed one from the new start date.
        follow = (date.fromisoformat(old["end_date"]) + timedelta(days=1)).isoformat()
        period_start = max(follow, doc["start_date"])
        if period_start <= doc["end_date"]:
            await _record_payment(updated, period_start, doc["end_date"], "renewed", user["user_id"],
                                  paid_on=date.today().isoformat())
    return updated


@claude_accounts_router.delete("/{account_id}")
async def delete_account(account_id: str, request: Request):
    await _require_hr_admin(request)
    res = await db.claude_accounts.delete_one({"account_id": account_id})
    if not res.deleted_count:
        raise HTTPException(status_code=404, detail="Account not found")
    await db.claude_account_payments.delete_many({"account_id": account_id})
    return {"ok": True}


# ---------- payment history ----------

async def _ensure_history(account: dict, user_id: str):
    """Accounts added before history existed start with their current period."""
    if not await db.claude_account_payments.find_one({"account_id": account["account_id"]}, {"_id": 1}):
        await _record_payment(account, account["start_date"], account["end_date"], "created", user_id)


@claude_accounts_router.get("/{account_id}/payments")
async def list_payments(account_id: str, request: Request):
    user = await _require_hr_admin(request)
    account = await db.claude_accounts.find_one({"account_id": account_id}, {"_id": 0})
    if not account:
        raise HTTPException(status_code=404, detail="Account not found")
    await _ensure_history(account, user["user_id"])
    return await db.claude_account_payments.find({"account_id": account_id}, {"_id": 0}).sort("period_start", -1).to_list(500)


class ClaudePayment(BaseModel):
    period_start: date
    period_end: date
    amount: float = Field(default=0, ge=0)
    currency: Literal["INR", "USD"] = "INR"
    paid_on: Optional[date] = None
    note: str = Field(default="", max_length=500)

    @model_validator(mode="after")
    def _dates_in_order(self):
        if self.period_end < self.period_start:
            raise ValueError("Period end must be on or after the period start")
        return self


@claude_accounts_router.post("/{account_id}/payments")
async def add_payment(account_id: str, payload: ClaudePayment, request: Request):
    """Record a past payment by hand (e.g. months before history was kept)."""
    user = await _require_hr_admin(request)
    account = await db.claude_accounts.find_one({"account_id": account_id}, {"_id": 0})
    if not account:
        raise HTTPException(status_code=404, detail="Account not found")
    await _ensure_history(account, user["user_id"])
    return await _record_payment(
        account, payload.period_start.isoformat(), payload.period_end.isoformat(), "manual", user["user_id"],
        paid_on=(payload.paid_on or payload.period_start).isoformat(), note=payload.note.strip(),
        amount=payload.amount, currency=payload.currency,
    )


@claude_accounts_router.delete("/payments/{payment_id}")
async def delete_payment(payment_id: str, request: Request):
    await _require_hr_admin(request)
    res = await db.claude_account_payments.delete_one({"payment_id": payment_id})
    if not res.deleted_count:
        raise HTTPException(status_code=404, detail="Payment not found")
    return {"ok": True}

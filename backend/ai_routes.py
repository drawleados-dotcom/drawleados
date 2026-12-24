"""
Drawlead AI — context-aware operational assistant.

Our own chatbot on the official Anthropic SDK (see ai_engine.py), replacing the
Emergent LLM wrapper. The engine runs an agentic tool-use loop and can read live
Drawlead data (leads/sales, projects, finance) through read-only tools. Admins
set the shared Anthropic API key / model via /ai/settings (DB override of the
ANTHROPIC_API_KEY env var).
"""
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel
from typing import List, Optional, Dict, Any
from datetime import datetime, timezone
import uuid

import ai_engine

ai_router = APIRouter(prefix="/ai", tags=["AI Assistant"])
db = None


def init_ai_db(database):
    global db
    db = database
    ai_engine.init_ai_engine(database)


# ============== MODELS ==============

class AIPromptRequest(BaseModel):
    prompt: str
    context_type: str = "general"
    context_data: Optional[Dict[str, Any]] = None


class AISettings(BaseModel):
    anthropic_api_key: Optional[str] = None
    model: Optional[str] = None


# ============== AUTH ==============

async def get_current_user(request: Request):
    session_token = request.cookies.get("session_token")
    if not session_token:
        auth_header = request.headers.get("Authorization", "")
        if auth_header.startswith("Bearer "):
            session_token = auth_header[7:]
    if not session_token:
        raise HTTPException(status_code=401, detail="Not authenticated")
    session = await db.user_sessions.find_one({"session_token": session_token})
    if not session:
        raise HTTPException(status_code=401, detail="Invalid session")
    user = await db.users.find_one({"user_id": session["user_id"]}, {"_id": 0, "password_hash": 0})
    if not user:
        raise HTTPException(status_code=401, detail="User not found")
    return user


async def require_admin(request: Request):
    user = await get_current_user(request)
    if user.get("role") not in ("super_admin", "admin"):
        raise HTTPException(status_code=403, detail="Admin access required")
    return user


# ============== CHAT ==============

@ai_router.post("/chat")
async def chat_with_ai(request: Request, prompt_request: AIPromptRequest):
    """Start a new conversation."""
    user = await get_current_user(request)
    try:
        response = await ai_engine.run_chat(user, [], prompt_request.prompt)
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"AI error: {str(e)}")

    conversation_id = f"conv_{uuid.uuid4().hex[:12]}"
    now = datetime.now(timezone.utc)
    await db.ai_conversations.insert_one({
        "conversation_id": conversation_id,
        "user_id": user["user_id"],
        "context_type": prompt_request.context_type,
        "messages": [
            {"role": "user", "content": prompt_request.prompt, "timestamp": now.isoformat()},
            {"role": "assistant", "content": response, "timestamp": now.isoformat()},
        ],
        "created_at": now,
        "updated_at": now,
    })
    return {"response": response, "conversation_id": conversation_id, "context_type": prompt_request.context_type}


@ai_router.post("/chat/{conversation_id}")
async def continue_conversation(request: Request, conversation_id: str, prompt_request: AIPromptRequest):
    """Continue an existing conversation with full history."""
    user = await get_current_user(request)
    conversation = await db.ai_conversations.find_one(
        {"conversation_id": conversation_id, "user_id": user["user_id"]}, {"_id": 0})
    if not conversation:
        raise HTTPException(status_code=404, detail="Conversation not found")

    history = conversation.get("messages", [])
    try:
        response = await ai_engine.run_chat(user, history, prompt_request.prompt)
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"AI error: {str(e)}")

    now = datetime.now(timezone.utc)
    await db.ai_conversations.update_one(
        {"conversation_id": conversation_id},
        {"$push": {"messages": {"$each": [
            {"role": "user", "content": prompt_request.prompt, "timestamp": now.isoformat()},
            {"role": "assistant", "content": response, "timestamp": now.isoformat()},
        ]}}, "$set": {"updated_at": now}},
    )
    return {"response": response, "conversation_id": conversation_id, "context_type": conversation["context_type"]}


# ============== CONVERSATIONS ==============

@ai_router.get("/conversations")
async def get_conversations(request: Request, limit: int = 20):
    user = await get_current_user(request)
    return await db.ai_conversations.find(
        {"user_id": user["user_id"]},
        {"_id": 0, "conversation_id": 1, "context_type": 1, "created_at": 1, "updated_at": 1, "messages": {"$slice": 2}},
    ).sort("updated_at", -1).limit(limit).to_list(limit)


@ai_router.get("/conversations/{conversation_id}")
async def get_conversation(request: Request, conversation_id: str):
    user = await get_current_user(request)
    conversation = await db.ai_conversations.find_one(
        {"conversation_id": conversation_id, "user_id": user["user_id"]}, {"_id": 0})
    if not conversation:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return conversation


@ai_router.delete("/conversations/{conversation_id}")
async def delete_conversation(request: Request, conversation_id: str):
    user = await get_current_user(request)
    result = await db.ai_conversations.delete_one(
        {"conversation_id": conversation_id, "user_id": user["user_id"]})
    if result.deleted_count == 0:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return {"message": "Conversation deleted"}


# ============== SETTINGS (admin) ==============

@ai_router.get("/settings")
async def get_ai_settings(request: Request):
    """Admin: current AI config. The key is never returned in full — only
    whether one is set and its last 4 chars."""
    await require_admin(request)
    doc = await db.settings.find_one({"key": ai_engine.SETTINGS_KEY}, {"_id": 0}) or {}
    key = (doc.get("anthropic_api_key") or "").strip()
    env_key = bool(await ai_engine.resolve_api_key()) and not key
    return {
        "has_key": bool(key) or env_key,
        "key_source": "settings" if key else ("env" if env_key else "none"),
        "key_hint": f"…{key[-4:]}" if key else None,
        "model": doc.get("model") or ai_engine.DEFAULT_MODEL,
    }


@ai_router.put("/settings")
async def update_ai_settings(request: Request, payload: AISettings):
    """Admin: set/clear the Anthropic key override and model. An empty
    anthropic_api_key clears the override (falls back to the env var)."""
    await require_admin(request)
    update = {"key": ai_engine.SETTINGS_KEY, "updated_at": datetime.now(timezone.utc)}
    if payload.anthropic_api_key is not None:
        update["anthropic_api_key"] = payload.anthropic_api_key.strip()
    if payload.model is not None:
        update["model"] = payload.model.strip()
    await db.settings.update_one({"key": ai_engine.SETTINGS_KEY}, {"$set": update}, upsert=True)
    return {"message": "AI settings saved"}


# ============== SUGGESTED PROMPTS ==============

@ai_router.get("/suggested-prompts/{context_type}")
async def get_suggested_prompts(context_type: str):
    prompts = {
        "general": [
            "Give me a quick overview of business health",
            "What should I focus on today?",
            "How many leads do we have and where are they stuck?",
        ],
        "sales": [
            "Which stage has the most leads right now?",
            "Show me the pipeline breakdown",
            "Find leads from Boss 2026",
            "Give me the details of a specific lead by name",
        ],
        "operations": [
            "List our current projects and their status",
            "Which projects are active?",
        ],
        "finance": [
            "Give me a finance summary",
            "How much is outstanding across invoices?",
            "How many invoices are pending vs paid?",
        ],
    }
    return prompts.get(context_type, prompts["general"])

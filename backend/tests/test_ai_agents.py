"""My AI Agents, Phase 1. Runs without a server, MongoDB or LinkedIn:
    pip install mongomock-motor && pytest tests/test_ai_agents.py
"""
import asyncio
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

pytest.importorskip("mongomock_motor")
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import ai_agents_routes as agents
import ai_engine
import leads_v2_routes
import linkedin_routes

BOSS = {"user_id": "u1", "name": "Boss", "role": "super_admin", "email": "boss@example.com", "is_active": True}
FACT = [{"fact": "Runs three warehouses", "source_url": "https://acme.com/about"}]


def run(coro):
    return asyncio.run(coro)


def utc(**delta):
    return datetime.now(timezone.utc) + timedelta(**delta)


@pytest.fixture
def env(monkeypatch):
    monkeypatch.delenv("AI_AGENTS_DRY_RUN", raising=False)
    db = AsyncMongoMockClient()["test"]
    agents.init_ai_agents_db(db)
    linkedin_routes.init_linkedin_db(db)
    who = {"user": BOSS}

    async def current(_request):
        return who["user"]

    async def no_alert(*a):
        alerts.append(a)

    alerts = []
    monkeypatch.setattr(leads_v2_routes, "get_current_user_from_request", current)
    monkeypatch.setattr(agents, "_alert", no_alert)

    async def seed():
        await agents.ensure_indexes()
        await db.users.insert_one(dict(BOSS))
    run(seed())
    app = FastAPI()
    app.include_router(agents.ai_agents_router)
    return SimpleNamespace(db=db, api=TestClient(app), who=who, alerts=alerts, monkeypatch=monkeypatch)


def tool(name, user=BOSS, **args):
    handler = next(t["handler"] for t in agents.AGENT_TOOLS if t["name"] == name)
    return run(handler({**args, "_actor": user}))


def save(website="https://acme.com", **extra):
    return tool("ai_agents_save_prospect", **{
        "company": "Acme", "website": website, "country": "US", "score": 80, "score_reasons": "Fits", "facts": FACT, **extra})


def go_live(env, days=60):
    run(env.db.linkedin_oauth_tokens.insert_one({
        "user_id": "u1", "is_active": True, "token_expiry": utc(days=days), "access_token": "t", "linkedin_member_urn": "urn:li:person:x"}))
    assert env.api.put("/ai-agents/settings", json={"live_posting": True}).status_code == 200


def due_post(env, body="Hello"):
    pid = env.api.post("/ai-agents/posts", json={"body": body}).json()["post_id"]
    r = env.api.post(f"/ai-agents/posts/{pid}/schedule", json={"scheduled_at": utc(seconds=-5).isoformat(), "body": body})
    assert r.status_code == 200, r.text
    return pid


def post_status(env, pid):
    return next(p for p in env.api.get("/ai-agents/posts").json() if p["post_id"] == pid)["status"]


def fake_publish(env, error=None):
    calls = []

    async def publish(user_id, text, link=None):
        calls.append(text)
        await asyncio.sleep(0)
        if error:
            raise error
        return "urn:li:share:1"
    env.monkeypatch.setattr(linkedin_routes, "publish_linkedin_post", publish)
    return calls


# ---- access

@pytest.mark.parametrize("role", ["admin", "employee", ""])
def test_only_super_admin(env, role):
    env.who["user"] = {**BOSS, "role": role, "module_access": ["my_ai_agents"]}
    for path in ("overview", "prospects", "posts", "settings"):
        assert env.api.get(f"/ai-agents/{path}").status_code == 403
    assert "error" in tool("ai_agents_brief", user=env.who["user"])
    assert not ai_engine.user_can_use_tool(env.who["user"], "ai_agents_brief")


def test_mcp_offers_tools_to_super_admin_but_none_that_send():
    names = {s["name"] for s in ai_engine.tools_for_user(BOSS)[0]}
    assert agents.AGENT_TOOL_NAMES <= names
    assert not any(w in n for n in agents.AGENT_TOOL_NAMES for w in ("send", "publish", "schedule", "approve", "delete"))
    assert not agents.AGENT_TOOL_NAMES & set(ai_engine._TOOL_HANDLERS)  # not in the in-app chat


# ---- prospects

def test_duplicates_are_refused_by_website(env):
    assert save("https://www.Acme.com/")["saved"]
    assert "already" in save("http://acme.com/contact")["error"]
    assert env.api.post("/ai-agents/prospects", json={"company": "A", "website": "acme.com"}).status_code == 409


def test_facts_need_a_real_source(env):
    for url in ("", "javascript:alert(1)", "not a url"):
        assert "source_url" in save(facts=[{"fact": "x", "source_url": url}])["error"]
    assert "fact" in save(facts=[])["error"]
    assert "0-100" in save(score=101)["error"]


def test_daily_limit_applies_to_the_agent_only(env):
    env.api.put("/ai-agents/settings", json={"daily_prospect_limit": 2})
    assert save("https://a.com")["saved"] and save("https://b.com")["saved"]
    assert "limit" in save("https://c.com")["error"]
    assert env.api.post("/ai-agents/prospects", json={"company": "C", "website": "c.com"}).status_code == 200


def test_agents_off_switch(env):
    env.api.put("/ai-agents/settings", json={"agents_enabled": False})
    assert "switched off" in save()["error"]


def test_draft_to_reply_flow(env):
    pid = save()["prospect_id"]
    d = tool("ai_agents_save_message_draft", prospect_id=pid, kind="message", body="Hi, book here: {booking_link}")
    assert "https://drawlead.com/book?ref=DL" in d["text"]
    assert "already waiting" in tool("ai_agents_save_message_draft", prospect_id=pid, kind="message", body="Again")["error"]
    assert "limit is 300" in tool("ai_agents_save_message_draft", prospect_id=pid, kind="connect_note", body="x" * 301)["error"]
    base = f"/ai-agents/prospects/{pid}"
    assert env.api.get(base).json()["stage"] == "Drafted"
    assert env.api.get("/ai-agents/overview").json()["actions"][0]["prospect_id"] == pid
    assert env.api.post(f"{base}/messages/{d['message_id']}/sent").json()["stage"] == "Contacted"
    assert env.api.post(f"{base}/messages/{d['message_id']}/sent").status_code == 409  # not twice
    assert env.api.post(f"{base}/inbound", json={"body": "Tell me more"}).json()["stage"] == "Replied"
    waiting = tool("ai_agents_brief")["need_reply_draft"]
    assert waiting[0]["conversation"][-1] == {"from": "them", "text": "Tell me more"}


def test_opt_out_is_permanent(env):
    pid = save()["prospect_id"]
    d = tool("ai_agents_save_message_draft", prospect_id=pid, kind="message", body="Hi")
    base = f"/ai-agents/prospects/{pid}"
    assert env.api.patch(base, json={"stage": "Opted out"}).status_code == 200
    assert env.api.post(f"{base}/messages/{d['message_id']}/sent").status_code == 409
    assert "No more messages" in tool("ai_agents_save_message_draft", prospect_id=pid, kind="reply", body="Hi")["error"]
    assert env.api.patch(base, json={"stage": "New"}).status_code == 409
    assert env.api.delete(base).status_code == 409
    assert "already" in save()["error"]


# ---- settings

def test_settings_are_editable_and_reach_the_agent(env):
    r = env.api.put("/ai-agents/settings", json={
        "services": [" ERP ", "ERP", "", "AI bots"], "industries": ["Retail"], "company_size": "50-500",
        "countries": ["Canada"], "proof_points": ["Cut stock errors for a real client"]})
    assert r.json()["services"] == ["ERP", "AI bots"]
    b = tool("ai_agents_brief")
    assert (b["services"], b["target_industries"], b["target_countries"]) == (["ERP", "AI bots"], ["Retail"], ["Canada"])
    assert b["client_results"] == ["Cut stock errors for a real client"]
    env.api.put("/ai-agents/settings", json={"proof_points": []})
    assert "Do not claim" in tool("ai_agents_brief")["client_results"]
    assert env.api.put("/ai-agents/settings", json={"countries": []}).status_code == 400
    assert env.api.put("/ai-agents/settings", json={"booking_url": "javascript:x"}).status_code == 400


# ---- posts

def test_unapproved_posts_never_go_out(env):
    go_live(env)
    calls = fake_publish(env)
    tool("ai_agents_save_post_draft", topic="t", body="Draft")
    run(agents.publish_due_posts())
    assert calls == []


def test_test_mode_sends_nothing(env):
    calls = fake_publish(env)
    pid = due_post(env)
    run(agents.publish_due_posts())
    assert calls == [] and post_status(env, pid) == "tested"


def test_env_switch_forces_test_mode(env):
    go_live(env)
    env.monkeypatch.setenv("AI_AGENTS_DRY_RUN", "true")
    calls = fake_publish(env)
    due_post(env)
    run(agents.publish_due_posts())
    assert calls == []


def test_published_once_with_two_workers(env):
    go_live(env)
    calls = fake_publish(env)
    pid = due_post(env)

    async def both():
        await asyncio.gather(agents.publish_due_posts(), agents.publish_due_posts())
    run(both())
    run(agents.publish_due_posts())
    assert calls == ["Hello"] and post_status(env, pid) == "published"


def test_future_post_waits(env):
    go_live(env)
    calls = fake_publish(env)
    pid = env.api.post("/ai-agents/posts", json={"body": "Later"}).json()["post_id"]
    url = f"/ai-agents/posts/{pid}/schedule"
    assert env.api.post(url, json={"scheduled_at": utc(days=-1).isoformat(), "body": "Later"}).status_code == 400
    assert env.api.post(url, json={"scheduled_at": utc(days=90).isoformat(), "body": "Later"}).status_code == 400  # sign-in ends first
    assert env.api.post(url, json={"scheduled_at": utc(hours=1).isoformat(), "body": "Old text"}).status_code == 409
    assert env.api.post(url, json={"scheduled_at": utc(hours=1).isoformat(), "body": "Later"}).status_code == 200
    run(agents.publish_due_posts())
    assert calls == []


def test_editing_cancels_approval(env):
    go_live(env)
    calls = fake_publish(env)
    pid = due_post(env)
    assert env.api.put(f"/ai-agents/posts/{pid}", json={"body": "Changed"}).json()["status"] == "draft"
    run(agents.publish_due_posts())
    assert calls == []


@pytest.mark.parametrize("error,status", [
    (linkedin_routes.LinkedInUncertainError(status_code=504, detail="timeout"), "check"),
    (RuntimeError("boom"), "check"),
    (HTTPException(status_code=502, detail="rejected"), "failed"),
])
def test_problem_posts_are_not_retried(env, error, status):
    go_live(env)
    calls = fake_publish(env, error)
    pid = due_post(env)
    run(agents.publish_due_posts())
    run(agents.publish_due_posts())
    assert len(calls) == 1 and post_status(env, pid) == status and len(env.alerts) == 1


def test_crash_while_posting_asks_a_person(env):
    go_live(env)
    calls = fake_publish(env)
    pid = due_post(env)
    run(env.db.ai_posts.update_one({"post_id": pid}, {"$set": {"status": "publishing", "updated_at": utc(minutes=-20)}}))
    run(agents.publish_due_posts())
    assert calls == [] and post_status(env, pid) == "check"
    assert env.api.delete(f"/ai-agents/posts/{pid}").status_code == 409
    assert env.api.post(f"/ai-agents/posts/{pid}/resolve", json={"is_live": True}).json()["status"] == "published"


def test_removed_super_admin_cannot_post(env):
    go_live(env)
    calls = fake_publish(env)
    pid = due_post(env)
    run(env.db.users.update_one({"user_id": "u1"}, {"$set": {"role": "employee"}}))
    run(agents.publish_due_posts())
    assert calls == [] and post_status(env, pid) == "failed"


def test_expiry_warning_once(env):
    go_live(env, days=3)
    run(agents.warn_expiring_tokens())
    run(agents.warn_expiring_tokens())
    assert len(env.alerts) == 1


# ---- LinkedIn API call

@pytest.mark.parametrize("code,error", [(201, None), (400, HTTPException), (503, linkedin_routes.LinkedInUncertainError)])
def test_linkedin_request(env, code, error):
    go_live(env)
    sent = {}

    def post(url, **kw):
        sent.update(kw)
        return SimpleNamespace(status_code=code, text="x", headers={"x-restli-id": "urn:li:share:9"})
    env.monkeypatch.setattr(linkedin_routes.requests, "post", post)
    if error:
        with pytest.raises(error) as e:
            run(linkedin_routes.publish_linkedin_post("u1", "Hi"))
        assert type(e.value) is error
    else:
        assert run(linkedin_routes.publish_linkedin_post("u1", "Save 5 hours (really) #ERP")) == "urn:li:share:9"
        assert sent["json"]["commentary"] == r"Save 5 hours \(really\) #ERP"
        assert sent["headers"]["LinkedIn-Version"] == linkedin_routes.LINKEDIN_API_VERSION


def test_oauth_callback_needs_a_state_we_issued(env):
    app = FastAPI()
    app.include_router(linkedin_routes.linkedin_router)
    api = TestClient(app, follow_redirects=False)
    env.monkeypatch.setattr(linkedin_routes.requests, "post", lambda *a, **k: pytest.fail("must not exchange the code"))
    assert "invalid_state" in api.get("/oauth/linkedin/callback?code=c&state=u1").headers["location"]
    run(env.db.linkedin_oauth_states.insert_one({"state": "old", "user_id": "u1", "return_to": "my-ai-agents", "created_at": utc(hours=-1)}))
    loc = api.get("/oauth/linkedin/callback?code=c&state=old").headers["location"]
    assert "/my-ai-agents?linkedin_error=invalid_state" in loc


def test_linkedin_returns_to_the_live_app_even_if_cors_lists_localhost_first():
    env = {k: v for k, v in os.environ.items() if k not in ("FRONTEND_URL", "LINKEDIN_REDIRECT_URI")}
    env["CORS_ORIGINS"] = "http://localhost:3000,https://os.drawlead.com"
    out = subprocess.run([sys.executable, "-c", "import linkedin_routes as l; print(l.FRONTEND_URL)"],
                         cwd=os.path.dirname(linkedin_routes.__file__), env=env, capture_output=True, text=True, check=True)
    assert out.stdout.strip() == "https://os.drawlead.com"

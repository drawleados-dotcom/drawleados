"""My AI Agents, Phase 1. Runs without a server, MongoDB or LinkedIn:
    pip install mongomock-motor && pytest tests/test_ai_agents.py
"""
import asyncio
import json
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
import ai_analytics
import ai_auto_reply
import ai_series
import ai_comments
import ai_email
import ai_engine
import ai_instagram
import leads_v2_routes
import linkedin_routes
import post_cards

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
        await ai_instagram.ensure_indexes()
        await ai_auto_reply.ensure_indexes()
        await ai_series.ensure_indexes()
        await ai_email.ensure_indexes()
        await db.users.insert_one(dict(BOSS))
    run(seed())
    app = FastAPI()
    app.include_router(agents.ai_agents_router)
    app.include_router(ai_comments.ai_comments_router)
    app.include_router(ai_analytics.ai_analytics_router)
    app.include_router(ai_instagram.ai_instagram_router)
    app.include_router(ai_auto_reply.ai_auto_reply_router)
    app.include_router(ai_series.ai_series_router)
    app.include_router(ai_email.ai_email_router)
    ai_engine.init_ai_engine(db)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.delenv("AI_AGENTS_MODEL", raising=False)
    return SimpleNamespace(db=db, api=TestClient(app), who=who, alerts=alerts, monkeypatch=monkeypatch)


def tool(name, user=BOSS, **args):
    handler = next(t["handler"] for t in agents.AGENT_TOOLS + ai_comments.COMMENT_TOOLS + ai_analytics.ANALYTICS_TOOLS + ai_auto_reply.AUTO_REPLY_TOOLS + ai_series.SERIES_TOOLS + ai_email.EMAIL_TOOLS if t["name"] == name)
    return run(handler({**args, "_actor": user}))


def save(website="https://acme.com", **extra):
    return tool("ai_agents_save_prospect", **{
        "company": "Acme", "website": website, "country": "US", "score": 80, "score_reasons": "Fits", "facts": FACT, **extra})


def go_live(env, days=60):
    run(env.db.linkedin_oauth_tokens.insert_one({
        "user_id": "u1", "is_active": True, "token_expiry": utc(days=days), "access_token": "t", "linkedin_member_urn": "urn:li:person:x",
        "linkedin_name": "Boss", "li_id": "li_x", "added_at": utc()}))
    assert env.api.put("/ai-agents/linkedin/accounts/li_x", json={"live_posting": True}).status_code == 200


def due_post(env, body="Hello", **extra):
    p = env.api.post("/ai-agents/posts", json={"body": body, **extra}).json()
    r = env.api.post(f"/ai-agents/posts/{p['post_id']}/schedule", json={"scheduled_at": utc(seconds=-5).isoformat(), "rev": p["rev"]})
    assert r.status_code == 200, r.text
    return p["post_id"]


def post_status(env, pid):
    return next(p for p in env.api.get("/ai-agents/posts").json() if p["post_id"] == pid)["status"]


def fake_publish(env, error=None):
    calls = []

    async def publish(user_id, text, link=None, media=None, account=None):
        assert account == "li_x"
        calls.append(text)
        env.media = media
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
    assert ai_engine.AGENT_TOOL_NAMES <= names
    assert not any(w in n for n in ai_engine.AGENT_TOOL_NAMES for w in ("send", "publish", "schedule", "approve", "delete"))
    assert not ai_engine.AGENT_TOOL_NAMES & set(ai_engine._TOOL_HANDLERS)  # not in the in-app chat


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
    p = env.api.post("/ai-agents/posts", json={"body": "Later"}).json()
    url = f"/ai-agents/posts/{p['post_id']}/schedule"
    assert env.api.post(url, json={"scheduled_at": utc(days=-1).isoformat(), "rev": p["rev"]}).status_code == 400
    assert env.api.post(url, json={"scheduled_at": utc(hours=1).isoformat(), "rev": "old"}).status_code == 409
    assert env.api.post(url, json={"scheduled_at": utc(hours=1).isoformat(), "rev": p["rev"]}).status_code == 200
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


# ---- content calendar

SLIDES = [{"heading": "Cover"}, {"heading": "Steps", "points": ["One", "Two"]}]


def next_month(add=1):
    d = datetime.now(agents.IST).replace(day=1)
    for _ in range(add):
        d = (d + timedelta(days=32)).replace(day=1)
    return d.strftime("%Y-%m")


def cal_post(day=1, time="09:30", month=None, **extra):
    return {"date": f"{month or next_month()}-{day:02d}", "time": time, "title": f"Day {day}", "body": f"Post {day}", "format": "text", **extra}


def month_posts(env, month=None):
    return env.api.get("/ai-agents/posts", params={"month": month or next_month()}).json()


def test_claude_fills_a_month_and_a_repeat_adds_nothing(env):
    month = next_month()
    before = tool("ai_agents_calendar", month=month)
    assert 28 <= len(before["open_slots"]) <= 31
    batch = [cal_post(1), cal_post(2, format="image", slides=SLIDES[:1]), cal_post(3, format="carousel", slides=SLIDES)]
    assert len(tool("ai_agents_save_posts", posts=batch)["saved"]) == 3
    again = tool("ai_agents_save_posts", posts=batch)
    assert again["saved"] == [] and len(again["not_saved"]) == 3
    after = tool("ai_agents_calendar", month=month)
    assert len(after["open_slots"]) == len(before["open_slots"]) - 3 and len(after["posts"]) == 3
    assert {p["status"] for p in month_posts(env)} == {"draft"}
    assert month_posts(env, next_month(2)) == []


def test_month_edges_follow_india_time(env):
    month, last = next_month(), (datetime.strptime(next_month(2), "%Y-%m") - timedelta(days=1)).day
    r = tool("ai_agents_save_posts", posts=[cal_post(1, "00:10"), cal_post(last, "23:50")])
    assert len(r["saved"]) == 2, r
    assert sorted((p["date"], p["time"]) for p in month_posts(env)) == [(f"{month}-01", "00:10"), (f"{month}-{last}", "23:50")]


@pytest.mark.parametrize("bad,why", [
    ({"date": "2020-01-01"}, "passed"), ({"date": "2027-02-30"}, "date must"), ({"time": "9am"}, "time must"),
    ({"title": ""}, "title"), ({"body": "x" * 3001}, "3000"), ({"format": "video"}, "format"),
    ({"format": "image", "slides": []}, "exactly 1"), ({"format": "carousel", "slides": SLIDES[:1]}, "2-10"),
    ({"format": "image", "slides": [{"heading": "x" * 91}]}, "at most 90"),
    ({"format": "image", "slides": [{"heading": "Hi \U0001F600"}]}, "can't show"),
    ({"format": "image", "slides": ["text"]}, "empty"),
])
def test_bad_calendar_posts_are_refused_one_by_one(env, bad, why):
    r = tool("ai_agents_save_posts", posts=[{**cal_post(5), **bad}, cal_post(6)])
    assert len(r["saved"]) == 1 and why in r["not_saved"][0]["reason"]


def test_at_most_ten_posts_a_day(env):
    r = tool("ai_agents_save_posts", posts=[cal_post(1, f"{h:02d}:00") for h in range(8, 19)])
    assert len(r["saved"]) == 10 and len(r["not_saved"]) == 1


def test_approve_all_uses_calendar_times_and_skips_changed_posts(env):
    go_live(env)
    calls = fake_publish(env)
    tool("ai_agents_save_posts", posts=[cal_post(1), cal_post(2), cal_post(3)])
    env.api.post("/ai-agents/posts", json={"body": "No date"})
    posts = month_posts(env)
    assert len(posts) == 4
    changed = next(p for p in posts if p["topic"] == "Day 2")
    assert tool("ai_agents_update_post", post_id=changed["post_id"], body="New text")["saved"]
    r = env.api.post("/ai-agents/posts/approve", json={"items": [{"post_id": p["post_id"], "rev": p["rev"]} for p in posts]}).json()
    assert r["approved"] == 2 and len(r["skipped"]) == 2
    done = {p["topic"]: p for p in month_posts(env)}
    assert done["Day 1"]["status"] == "scheduled" and done["Day 1"]["time"] == "09:30"
    assert done["Day 2"]["status"] == "draft"
    run(agents.publish_due_posts())
    assert calls == []
    # Claude can't touch an approved post; taking it off the schedule keeps its day.
    assert "scheduled" in tool("ai_agents_update_post", post_id=done["Day 1"]["post_id"], body="x")["error"]
    off = env.api.post(f"/ai-agents/posts/{done['Day 1']['post_id']}/unschedule").json()
    assert (off["status"], off["date"], off["time"]) == ("draft", done["Day 1"]["date"], "09:30")


def test_approve_needs_linkedin_when_live(env):
    go_live(env)
    tool("ai_agents_save_posts", posts=[cal_post(1)])
    run(env.db.linkedin_oauth_tokens.update_one({"li_id": "li_x"}, {"$set": {"is_active": False}}))
    p = month_posts(env)[0]
    r = env.api.post("/ai-agents/posts/approve", json={"items": [{"post_id": p["post_id"], "rev": p["rev"]}]}).json()
    assert r["approved"] == 0 and "Connect this LinkedIn account" in r["skipped"][0]["reason"]
    assert env.api.post(f"/ai-agents/posts/{p['post_id']}/schedule", json={"scheduled_at": utc(days=1).isoformat(), "rev": p["rev"]}).status_code == 400


def test_calendar_routes_are_super_admin_only(env):
    tool("ai_agents_save_posts", posts=[cal_post(1, format="image", slides=SLIDES[:1])])
    pid = month_posts(env)[0]["post_id"]
    env.who["user"] = {**BOSS, "role": "admin"}
    assert env.api.get(f"/ai-agents/posts/{pid}/slides/0").status_code == 403
    assert env.api.post("/ai-agents/posts/approve", json={"items": []}).status_code == 403
    assert env.api.post("/ai-agents/posts/delete", json={"post_ids": [pid]}).status_code == 403
    for name in ("ai_agents_calendar", "ai_agents_save_posts", "ai_agents_update_post"):
        assert "Super Admin" in tool(name, user=env.who["user"], month=next_month(), posts=[cal_post(2)], post_id=pid, body="x")["error"]


def test_posts_from_before_the_calendar_still_work(env):
    go_live(env)
    fake_publish(env)
    at = datetime.strptime(next_month(), "%Y-%m").replace(day=4, hour=5, tzinfo=timezone.utc)
    old = {"topic": "", "body": "Old", "approved_by": "Boss", "owner_id": "u1", "linkedin_urn": "", "error": "",
           "created_by": "Boss", "created_at": utc(), "updated_at": utc(), "published_at": None, "status": "scheduled"}
    run(env.db.ai_posts.insert_many([{**old, "post_id": "a", "scheduled_at": at}, {**old, "post_id": "b", "scheduled_at": utc(seconds=-5)}]))
    run(env.db.linkedin_oauth_tokens.update_one({}, {"$unset": {"added_at": "", "li_id": ""}}))
    run(env.db.ai_agent_settings.update_one({"key": "default"}, {"$set": {"live_posting": True}}, upsert=True))
    run(agents.migrate_linkedin())
    a = next(p for p in month_posts(env) if p["post_id"] == "a")
    assert (a["time"], a["format"]) == ("10:30", "text")
    run(agents.publish_due_posts())
    assert post_status(env, "b") == "published"
    assert env.api.post("/ai-agents/posts/a/unschedule").json()["date"] == a["date"]


def test_bulk_delete_keeps_posted_ones(env):
    go_live(env)
    fake_publish(env)
    pid = due_post(env)
    run(agents.publish_due_posts())
    tool("ai_agents_save_posts", posts=[cal_post(1)])
    ids = [p["post_id"] for p in env.api.get("/ai-agents/posts").json()]
    assert env.api.post("/ai-agents/posts/delete", json={"post_ids": ids}).json() == {"deleted": 1}
    assert post_status(env, pid) == "published"


def test_posting_times_setting(env):
    go_live(env)
    url = "/ai-agents/linkedin/accounts/li_x"
    assert env.api.put(url, json={"post_times": ["18:00", "09:00", "09:00"]}).json()["post_times"] == ["09:00", "18:00"]
    assert len(tool("ai_agents_calendar", month=next_month())["open_slots"]) >= 56
    for bad in ([], ["25:00"], ["9"], [f"{h}:00" for h in range(10, 21)]):
        assert env.api.put(url, json={"post_times": bad}).status_code == 400


# ---- pictures

@pytest.mark.parametrize("fmt,magic", [("image", b"\x89PNG"), ("carousel", b"%PDF")])
def test_picture_goes_out_with_the_post(env, fmt, magic):
    go_live(env)
    fake_publish(env)
    pid = due_post(env, format=fmt, slides=SLIDES[:1] if fmt == "image" else SLIDES)
    png = env.api.get(f"/ai-agents/posts/{pid}/slides/0")
    assert png.headers["content-type"] == "image/png" and png.content[:4] == b"\x89PNG"
    assert env.api.get(f"/ai-agents/posts/{pid}/slides/9").status_code == 404
    run(agents.publish_due_posts())
    assert post_status(env, pid) == "published"
    assert env.media["kind"] == fmt and env.media["data"][:4] == magic


def test_picture_problem_posts_nothing(env):
    go_live(env)
    calls = fake_publish(env)
    pid = due_post(env, format="image", slides=SLIDES[:1])

    def broken(*a):
        raise OSError("font")
    env.monkeypatch.setattr(post_cards, "slide_png", broken)
    run(agents.publish_due_posts())
    assert calls == [] and post_status(env, pid) == "failed"


def test_longest_slide_fits_the_card():
    wide = {"heading": "W" * 90, "text": "W " * 120, "points": ["W" * 90] * 5}
    scale, height = 1.0, 9999
    while height > post_cards.H - 390 and scale > 0.4:
        scale -= 0.04
        height = post_cards._layout(wide, scale, False)[1]
    assert height <= post_cards.H - 390


def media_api(env, answers):
    """A stand-in LinkedIn. `answers`: status codes for each try at creating the post."""
    env.monkeypatch.setattr(linkedin_routes, "MEDIA_WAIT", 0)
    log = []

    def post(url, **kw):
        if "initializeUpload" in url:
            log.append(url)
            return SimpleNamespace(status_code=200, json=lambda: {"value": {"uploadUrl": "https://up", "document": "urn:li:document:1", "image": "urn:li:image:1"}})
        log.append(kw["json"]["content"])
        return SimpleNamespace(status_code=answers.pop(0), text="x", headers={"x-restli-id": "urn:li:share:9"})
    env.monkeypatch.setattr(linkedin_routes.requests, "post", post)
    env.monkeypatch.setattr(linkedin_routes.requests, "put", lambda url, **kw: SimpleNamespace(status_code=env.put_status))
    env.put_status = 201
    return log


def test_linkedin_media_upload(env):
    go_live(env)
    log = media_api(env, [400, 201])  # still processing, then accepted
    media = {"kind": "carousel", "data": b"%PDF", "title": "Guide"}
    assert run(linkedin_routes.publish_linkedin_post("u1", "Hi", media=media)) == "urn:li:share:9"
    assert "/rest/documents" in log[0] and log[1:] == [{"media": {"id": "urn:li:document:1", "title": "Guide"}}] * 2


def test_linkedin_media_never_reposts_after_an_unclear_answer(env):
    go_live(env)
    log = media_api(env, [503, 201])
    with pytest.raises(linkedin_routes.LinkedInUncertainError):
        run(linkedin_routes.publish_linkedin_post("u1", "Hi", media={"kind": "image", "data": b"x", "title": ""}))
    assert len(log) == 2


def test_failed_upload_is_a_plain_failure(env):
    go_live(env)
    log = media_api(env, [201])
    env.put_status = 500
    with pytest.raises(HTTPException) as e:
        run(linkedin_routes.publish_linkedin_post("u1", "Hi", media={"kind": "image", "data": b"x", "title": ""}))
    assert not isinstance(e.value, linkedin_routes.LinkedInUncertainError) and len(log) == 1


# ---- comments

PASTE = """Sam Poe
3m · Operations Head at Example Trading
We use three
spreadsheets for this.
Like  Reply
Jane Roe · Follow
Nice"""


def ai_says(env, comments, stop="end_turn", tokens=(1000, 500)):
    """A stand-in Anthropic client. Returns the list of requests it got."""
    import anthropic
    sent = []

    class Client:
        def __init__(self, **kw):
            self.messages = self

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return None

        async def create(self, **kw):
            sent.append(kw)
            return SimpleNamespace(stop_reason=stop, usage=SimpleNamespace(input_tokens=tokens[0], output_tokens=tokens[1]),
                                   content=[SimpleNamespace(type="text", text=json.dumps(comments if isinstance(comments, dict) else {"comments": comments}))])
    env.monkeypatch.setattr(anthropic, "AsyncAnthropic", Client)
    env.monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key")
    return sent


def said(name="Sam Poe", comment="We use three spreadsheets for this.", **extra):
    return {"name": name, "headline": "Operations Head", "comment": comment, "already_answered": False,
            "reply": "Thanks! Which one is hardest?", "possible_customer": False, "private_message": "", **extra}


def posted(env):
    go_live(env)
    fake_publish(env)
    pid = due_post(env)
    run(agents.publish_due_posts())
    return pid


def comments_of(env, pid):
    return env.api.get(f"/ai-agents/posts/{pid}/comments").json()


def test_pasted_comments_get_replies_once(env):
    pid = posted(env)
    assert comments_of(env, pid) == {"comments": [], "instant": False}
    sent = ai_says(env, [said(possible_customer=True, private_message="Book here: {booking_link} or https://evil.example/x"),
                         said("Jane Roe", "Nice", reply="Thank you! See https://evil.example"), said("Ghost", "Not in the paste")])
    url = f"/ai-agents/posts/{pid}/comments"
    r = env.api.post(url, json={"text": PASTE}).json()
    assert (r["added"], r["skipped"]) == (2, 1)
    assert "tools" not in sent[0] and sent[0]["model"] == ai_engine.DEFAULT_MODEL
    data = comments_of(env, pid)
    sam, jane = data["comments"]
    assert data["instant"] and sam["private_message"] == "Book here: https://drawlead.com/book or"
    assert "evil" not in jane["reply"] and jane["private_message"] == ""
    assert env.api.post(url, json={"text": PASTE}).json()["added"] == 0
    assert env.api.get("/ai-agents/overview").json()["linkedin_accounts"][0]["comments_waiting"] == 2
    assert env.api.put(f"/ai-agents/comments/{sam['comment_id']}", json={"status": "replied"}).status_code == 200
    post = next(p for p in env.api.get("/ai-agents/posts").json() if p["post_id"] == pid)
    assert post["comments_waiting"] == 1
    assert env.api.put(f"/ai-agents/comments/{sam['comment_id']}", json={"status": "x"}).status_code == 400


def test_answered_comment_is_not_waiting(env):
    pid = posted(env)
    ai_says(env, [said(already_answered=True, reply="")])
    env.api.post(f"/ai-agents/posts/{pid}/comments", json={"text": PASTE})
    assert [c["status"] for c in comments_of(env, pid)["comments"]] == ["replied"]


def test_daily_ai_limit(env):
    pid = posted(env)
    sent = ai_says(env, [said()], tokens=(1000, 100000))
    url = f"/ai-agents/posts/{pid}/comments"
    assert env.api.post(url, json={"text": PASTE}).status_code == 200
    assert env.api.post(url, json={"text": PASTE}).status_code == 429
    assert len(sent) == 1
    assert env.api.put("/ai-agents/settings", json={"daily_ai_limit_usd": 0}).status_code == 200
    assert comments_of(env, pid)["instant"] is False
    assert env.api.put("/ai-agents/settings", json={"daily_ai_limit_usd": -1}).status_code == 400


def test_comment_paste_refusals(env):
    pid = posted(env)
    url = f"/ai-agents/posts/{pid}/comments"
    assert env.api.post(url, json={"text": PASTE}).status_code == 409  # no key
    ai_says(env, [said()], stop="max_tokens")
    assert env.api.post(url, json={"text": PASTE}).status_code == 502
    assert env.api.post(url, json={"text": " "}).status_code == 400
    draft = env.api.post("/ai-agents/posts", json={"body": "x"}).json()["post_id"]
    assert env.api.post(f"/ai-agents/posts/{draft}/comments", json={"text": PASTE}).status_code == 409
    assert comments_of(env, pid)["comments"] == []
    env.who["user"] = {**BOSS, "role": "admin"}
    assert env.api.get(url).status_code == env.api.post(url, json={"text": PASTE}).status_code == 403
    assert env.api.put("/ai-agents/comments/x", json={"status": "replied"}).status_code == 403


def test_claude_can_save_replies(env):
    pid = posted(env)
    name = "ai_agents_save_comment_replies"
    assert tool(name, post_id=pid, comments=[said(), said("Jane Roe", "Nice")])["added"] == 2
    assert tool(name, post_id=pid, comments=[said()])["added"] == 0
    assert "Super Admin" in tool(name, user={**BOSS, "role": "admin"}, post_id=pid, comments=[said()])["error"]
    assert ai_engine.user_can_use_tool(BOSS, name) and not ai_engine.user_can_use_tool({**BOSS, "role": "admin", "is_admin": True}, name)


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


def test_calendar_wants_every_day_with_weekends(env):
    month = next_month()
    before = tool("ai_agents_calendar", month=month)["days_without_post"]
    start, end = agents._month_range(month)
    assert len(before) == (end - start).days
    # A post at any time fills its day, also when it is not one of the usual times.
    saved = tool("ai_agents_save_posts", posts=[cal_post(1, time="17:45")])["saved"]
    assert len(saved) == 1
    after = tool("ai_agents_calendar", month=month)
    assert after["days_without_post"] == before[1:]
    assert any("Saturdays and Sundays" in line for line in after["how_to_work"])


# ---- analytics

NOW = datetime.now(agents.IST)
MONTH = NOW.strftime("%Y-%m")
REVIEW = {"summary": "A quiet month.", "worked": ["The question post"], "did_not_work": [], "comment_themes": ["Spreadsheets"], "next_month": ["Write about spreadsheets"]}


def li_id(at):
    return str((int(at.timestamp() * 1000) << 22) + 7)


def us(day):
    return f"{day.month}/{day.day}/{day.year}"


def export(days=(), posts=(), extra=None):
    """A workbook laid out like the one LinkedIn exports."""
    import io
    import openpyxl
    wb = openpyxl.Workbook()
    wb.active.title = "DISCOVERY"
    wb.active.append(["Overall Performance", "a range"])
    wb.active.append(["Impressions", 999999])
    wb.active.append(["Members reached", 640])
    ws = wb.create_sheet("ENGAGEMENT")
    ws.append(["Date", "Impressions", "Engagements"])
    for d, i, e in days:
        ws.append([d, i, e])
    ws = wb.create_sheet("TOP POSTS")
    ws.append(["Maximum of 50 posts available to include in this list"])
    ws.append([])
    ws.append(["Post URL", "Post publish date", "Engagements", None, "Post URL", "Post publish date", "Impressions"])
    for url, i, e in posts:
        ws.append([url, "x", e, None, url, "x", i])
    ws = wb.create_sheet("FOLLOWERS")
    ws.append(["Total followers on 12/26/2026:", 1234])
    ws.append([])
    ws.append(["Date", "New followers"])
    for d, _, _ in days:
        ws.append([d, 2])
    ws = wb.create_sheet("DEMOGRAPHICS")
    ws.append(["Top Demographics", "Value", "Percentage"])
    ws.append(["Job titles", "Founder", 0.125])
    ws.append(["Industries", "Software", "< 1%"])
    for row in extra or []:
        ws.append(row)
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def upload(env, data):
    return env.api.post("/ai-agents/analytics/import", files={"file": ("x.xlsx", data)})


def stats(env, start=MONTH, end=MONTH):
    r = env.api.get("/ai-agents/analytics", params={"start": start, "end": end})
    assert r.status_code == 200, r.text
    return r.json()


def test_file_fills_the_dashboard(env):
    pid = posted(env)
    at = datetime.now(timezone.utc)
    run(env.db.ai_posts.update_one({"post_id": pid}, {"$set": {"linkedin_urn": f"urn:li:share:{li_id(at)}"}}))
    ours = f"https://www.linkedin.com/feed/update/urn:li:activity:{li_id(at + timedelta(milliseconds=900))}"
    other = f"https://www.linkedin.com/posts/me_hello-activity-{li_id(at + timedelta(seconds=-900))}-AbCd"
    fake = f"https://evil.example/urn:li:activity:{li_id(at)}"
    data = export([(us(NOW), "1,000", 50)], [(ours, 800, 40), (other, 100, 1), (fake, 9, 9)])
    assert upload(env, data).json()["posts"] == 2
    assert upload(env, data).json()["days"] == 1  # again: nothing doubles
    d = stats(env)
    assert d["totals"] == {"impressions": 1000, "engagements": 50, "new_followers": 2, "rate": 5.0}
    assert d["reach"]["reached"] == 640 and d["followers"]["total"] == 1234 and d["before"] is None
    assert [r["value"] for r in d["audience"]["rows"]] == ["Founder"]
    mine = next(p for p in d["posts"] if p["post_id"] == pid)
    assert (mine["impressions"], mine["engagements"], mine["rate"]) == (800, 40, 5.0) and "body" not in mine
    assert len([p for p in d["posts"] if p["post_id"] is None]) == (1 if (NOW - timedelta(seconds=900)).strftime("%Y-%m") == MONTH else 0)
    assert d["formats"] == [{"format": "text", "posts": 1, "avg_impressions": 800, "rate": 5.0}]
    # A later file about a shorter period has smaller counts; the fuller ones stay.
    upload(env, export([(us(NOW), 1100, 55)], [(ours, 300, 10)]))
    d = stats(env)
    assert d["totals"]["impressions"] == 1100 and next(p for p in d["posts"] if p["post_id"] == pid)["impressions"] == 800


@pytest.mark.parametrize("day_first", [True, False])
def test_date_order_is_worked_out(day_first):
    days = [datetime(2026, 3, d) for d in range(1, 8)]
    text = [f"{d.day}/{d.month}/{d.year}" if day_first else us(d) for d in days]
    found = ai_analytics.read_export(export([(t, 5, 1) for t in text]))
    assert sorted(found["days"]) == [d.strftime("%Y-%m-%d") for d in days]


def test_file_about_one_post():
    import io
    import openpyxl
    wb = openpyxl.Workbook()
    key = li_id(datetime(2026, 11, 5, tzinfo=timezone.utc))
    for row in (["Post URL", f"https://www.linkedin.com/feed/update/urn:li:activity:{key}"], ["Impressions", "2,000"], ["Members reached", 900],
                ["Reactions", 12], ["Comments", 3], ["Reposts", 1], ["Top demographics", "Value", "Percentage"], ["Job titles", "Founder", 0.5]):
        wb.active.append(row)
    out = io.BytesIO()
    wb.save(out)
    found = ai_analytics.read_export(out.getvalue())
    p = found["posts"][0]
    assert (p["impressions"], p["reached"], p["reactions"], p["comments"], p["reposts"]) == (2000, 900, 12, 3, 1)
    assert found["audience"] == [] and found["reached"] is None


def test_bad_files_are_refused(env):
    import io
    import openpyxl
    empty = io.BytesIO()
    openpyxl.Workbook().save(empty)
    assert upload(env, b"hello").status_code == 400
    assert upload(env, empty.getvalue()).status_code == 400
    assert upload(env, b"x" * (ai_analytics.FILE_MAX + 1)).status_code == 413
    assert stats(env)["days"] == []


def test_compares_with_the_same_days_before(env):
    async def fill():
        for m, top, views in (("2026-03", 31, 10), ("2026-04", 10, 20)):
            await env.db.ai_linkedin_days.insert_many([{"ig_id": "", "date": f"{m}-{d:02d}", "impressions": views, "engagements": 1, "updated_at": utc()} for d in range(1, top + 1)])
    run(fill())
    before = stats(env, "2026-04", "2026-04")["before"]
    assert (before["impressions"], before["start"], before["end"]) == (100, "2026-03-01", "2026-03-10")
    assert stats(env, "2026-03", "2026-04")["before"] is None
    for start, end in (("2026-05", "2026-04"), ("2024-01", "2026-01"), ("x", "2026-01")):
        assert env.api.get("/ai-agents/analytics", params={"start": start, "end": end}).status_code == 400


def test_typed_numbers(env):
    pid = posted(env)
    url = f"/ai-agents/posts/{pid}/numbers"
    assert env.api.put(url, json={"impressions": -1}).status_code == 422
    assert env.api.put(url, json={"impressions": 200, "reactions": 6, "comments": 4}).status_code == 200
    p = stats(env)["posts"][0]
    assert (p["engagements"], p["rate"], p["reposts"]) == (10, 5.0, None)
    env.api.put(url, json={})
    assert stats(env)["posts"][0]["impressions"] is None


def test_month_review_reads_comments_and_feeds_the_next_month(env):
    pid = posted(env)
    ai_says(env, [said()])
    env.api.post(f"/ai-agents/posts/{pid}/comments", json={"text": PASTE})
    sent = ai_says(env, REVIEW)
    r = env.api.post(f"/ai-agents/analytics/{MONTH}/review")
    assert r.status_code == 200 and r.json()["created_by"] == "AI"
    asked = sent[0]["messages"][0]["content"]
    assert "We use three spreadsheets" in asked and "Which one is hardest?" in asked and "tools" not in sent[0]
    assert sent[0]["extra_body"]["output_config"]["format"]["schema"] == ai_analytics.REVIEW_SCHEMA
    assert not stats(env)["months"][0]["newer_data"]
    env.api.put(f"/ai-agents/posts/{pid}/numbers", json={"impressions": 5})
    assert stats(env)["months"][0]["newer_data"]

    # Again, this time by Claude: it replaces the first one.
    facts = tool("ai_agents_analytics", month=MONTH)
    assert facts["posts"][0]["impressions"] == 5 and facts["comments_and_our_replies"][0]["our_reply"]
    assert "saved" in tool("ai_agents_save_month_review", month=MONTH, **{**REVIEW, "summary": "Second look."})
    assert stats(env)["months"][0]["review"]["summary"] == "Second look."
    assert run(env.db.ai_month_reviews.count_documents({})) == 1

    plan = tool("ai_agents_calendar", month=ai_analytics._add_months(MONTH, 1))["learnings"]
    assert plan["month_analyses"][0]["next_month"] == REVIEW["next_month"]
    assert plan["most_seen_posts"][0]["impressions"] == 5
    assert plan["comments_and_our_replies"][0]["comment"].startswith("We use three")


def test_review_limits(env):
    ai_says(env, REVIEW)
    assert env.api.post(f"/ai-agents/analytics/{MONTH}/review").status_code == 409  # nothing to analyse
    posted(env)
    env.api.put("/ai-agents/settings", json={"daily_ai_limit_usd": 0})
    assert env.api.post(f"/ai-agents/analytics/{MONTH}/review").status_code == 429
    assert "error" in tool("ai_agents_save_month_review", month=MONTH, summary="Only this")
    env.who["user"] = {**BOSS, "role": "admin"}
    assert env.api.get("/ai-agents/analytics", params={"start": MONTH, "end": MONTH}).status_code == 403
    assert upload(env, b"x").status_code == 403
    assert env.api.post(f"/ai-agents/analytics/{MONTH}/review").status_code == 403
    assert "error" in tool("ai_agents_analytics", user=env.who["user"], month=MONTH)


# ---- Instagram

MP4 = b"\x00\x00\x00\x18ftypmp42" + bytes(range(256)) * 40


def insta_set(env, ig_id="77", **data):
    r = env.api.put(f"/ai-agents/instagram/accounts/{ig_id}", json=data)
    assert r.status_code == 200, r.text
    return r.json()


def insta_live(env, ig_id="77", name="drawlead", live=True):
    run(env.db.instagram_accounts.insert_one({
        "user_id": "u1", "is_active": True, "ig_id": ig_id, "username": name, "access_token": f"SECRET{ig_id}", "token_expiry": utc(days=50), "added_at": utc()}))
    insta_set(env, ig_id, live_posting=live)


def fake_meta(env, **answers):
    """Stands in for Instagram. `answers` replaces one step: publish, status, permalink."""
    calls = []

    def request(method, url, token="", **kw):
        calls.append((method, url.split(".com/")[1], kw.get("json") or kw.get("params")))
        step = "publish" if url.endswith("media_publish") else "create" if url.endswith("/media") and method == "POST" else \
            "status" if "status_code" in str(kw.get("params")) else "permalink"
        answer = answers.get(step, {"publish": {"id": "900"}, "create": {"id": f"c{len(calls)}"}, "status": {"status_code": "FINISHED"},
                                    "permalink": {"permalink": "https://www.instagram.com/reel/abc/"}}[step])
        if isinstance(answer, Exception):
            raise answer
        return answer
    env.monkeypatch.setattr(ai_instagram, "_request", request)
    env.monkeypatch.setattr(ai_instagram, "POLL", 0)
    return calls


def upload_video(env, data=MP4):
    m = env.api.post("/ai-agents/media", json={"name": "a.mp4", "size": len(data)}).json()
    for n in range(0, -(-len(data) // m["chunk"])):
        r = env.api.put(f"/ai-agents/media/{m['media_id']}/{n}", content=data[n * m["chunk"]:(n + 1) * m["chunk"]])
        assert r.status_code == 200, r.text
    assert env.api.post(f"/ai-agents/media/{m['media_id']}/finish").json()["status"] == "ready"
    return m["media_id"]


def insta_due(env, **post):
    p = env.api.post("/ai-agents/posts", json={"channel": "instagram", "body": "Hello", "topic": "T", **post})
    assert p.status_code == 200, p.text
    p = p.json()
    r = env.api.post(f"/ai-agents/posts/{p['post_id']}/schedule", json={"scheduled_at": utc(seconds=-5).isoformat(), "rev": p["rev"]})
    assert r.status_code == 200, r.text
    return p["post_id"]


def insta_posts(env, **params):
    return env.api.get("/ai-agents/posts", params={"channel": "instagram", **params}).json()


def test_reel_goes_out_once_with_its_link(env):
    insta_live(env)
    calls = fake_meta(env)
    pid = insta_due(env, format="reel", video_id=upload_video(env))
    run(agents.publish_due_posts())  # the LinkedIn round leaves it alone
    assert not calls
    run(ai_instagram.publish_instagram_due())
    run(ai_instagram.publish_instagram_due())
    assert [c[1].split("/")[-1] for c in calls].count("media_publish") == 1
    made = calls[0][2]
    assert made["media_type"] == "REELS" and made["caption"] == "Hello" and made["video_url"].startswith("https://os.drawlead.com/api/ai-agents/public/")
    p = insta_posts(env)[0]
    assert (p["post_id"], p["status"], p["link"]) == (pid, "published", "https://www.instagram.com/reel/abc/")
    assert env.api.get("/ai-agents/posts").json() == []  # not in the LinkedIn calendar
    assert run(env.db.ai_public_links.count_documents({})) == 0


def test_carousel_container_order(env):
    insta_live(env)
    calls = fake_meta(env)
    insta_due(env, format="carousel", slides=[{"heading": "A"}, {"heading": "B"}])
    run(ai_instagram.publish_instagram_due())
    made = [c[2] for c in calls if c[0] == "POST"]
    assert made[0]["is_carousel_item"] and "caption" not in made[0]
    assert made[2]["media_type"] == "CAROUSEL" and len(made[2]["children"].split(",")) == 2 and made[3] == {"creation_id": insta_id(calls)}


def insta_id(calls):
    return [f"c{i}" for i, c in enumerate(calls, 1) if c[0] == "POST" and c[1].endswith("/media")][-1]


@pytest.mark.parametrize("answers,status", [
    ({"publish": ai_instagram.InstagramUnclear("Timeout")}, "check"),
    ({"publish": ai_instagram.InstagramUnclear("Timeout"), "status": {"status_code": "PUBLISHED"}}, None),
    ({"publish": HTTPException(502, "Instagram said no: limit")}, "failed"),
    ({"create": ai_instagram.InstagramUnclear("Timeout")}, "failed"),
    ({"status": {"status_code": "ERROR", "status": "bad codec"}}, "failed"),
    ({"permalink": ai_instagram.InstagramUnclear("Timeout")}, "published"),
])
def test_instagram_answers(env, answers, status):
    if status is None:  # prepared first, then the unclear answer, then "it is live"
        answers, status = {"publish": answers["publish"]}, "published"
        insta_live(env)
        fake_meta(env, **answers)
        inner, seen = ai_instagram._request, []

        def request(method, url, token="", **kw):
            if "status_code" in str(kw.get("params")):
                seen.append(1)
                return {"status_code": "FINISHED" if len(seen) == 1 else "PUBLISHED"}
            return inner(method, url, token, **kw)
        env.monkeypatch.setattr(ai_instagram, "_request", request)
    else:
        insta_live(env)
        fake_meta(env, **answers)
    insta_due(env, format="image", slides=[{"heading": "A"}])
    run(ai_instagram.publish_instagram_due())
    assert insta_posts(env)[0]["status"] == status


def test_instagram_has_its_own_test_mode(env):
    go_live(env)  # LinkedIn only
    calls = fake_meta(env)
    insta_due(env, format="image", slides=[{"heading": "A"}])
    run(ai_instagram.publish_instagram_due())
    assert not calls and insta_posts(env)[0]["status"] == "tested"


def test_reel_needs_its_video(env):
    p = env.api.post("/ai-agents/posts", json={"channel": "instagram", "format": "reel", "body": "x", "video_script": "Hook"}).json()
    approve = lambda q: env.api.post(f"/ai-agents/posts/{q['post_id']}/schedule", json={"scheduled_at": utc(hours=1).isoformat(), "rev": q["rev"]})
    q = env.api.put(f"/ai-agents/posts/{p['post_id']}", json={"body": "x", "video_id": upload_video(env)}).json()
    assert q["video"]["status"] == "ready" and q["video_script"] == "Hook" and q["rev"] != p["rev"]
    assert approve(p).status_code == 409 and approve(q).status_code == 200
    for bad in ({"format": "text"}, {"format": "reel", "body": "x" * 2201}, {"format": "reel", "body": "#a " * 31}, {"format": "reel", "video_id": "nope"}):
        assert env.api.post("/ai-agents/posts", json={"channel": "instagram", "body": "x", **bad}).status_code == 400
    assert env.api.post("/ai-agents/posts", json={"body": "x", "format": "reel"}).status_code == 400


def reel_plan(env, day=1, **extra):
    """A plan Claude saved, as the owner sees it."""
    r = tool("ai_agents_save_posts", channel="instagram", posts=[cal_post(day, time="18:00", format="reel", video_script="Hook", **extra)])
    return next(p for p in insta_posts(env, month=next_month()) if p["post_id"] == r["saved"][0]["post_id"])


def approve_plan(env, *plans):
    return env.api.post("/ai-agents/posts/approve", json={"items": [{"post_id": p["post_id"], "rev": p["rev"]} for p in plans]}).json()


def reel_now(env, p):
    return next(x for x in insta_posts(env) if x["post_id"] == p["post_id"])


def video_comes(env, error=None):
    def download(url, out):
        if error:
            raise error
        out.write(MP4)
        return len(MP4)
    env.monkeypatch.setattr(ai_instagram, "_download", download)
    run(ai_instagram.fetch_videos())


def test_approved_plan_is_made_and_scheduled_by_itself(env):
    insta_live(env)
    one, two = reel_plan(env, 1), reel_plan(env, 2)
    assert (one["reel_no"], two["reel_no"]) == (1, 2)
    assert tool("ai_agents_next_reel")["reel"] is None  # nothing before the owner says yes
    assert "error" in tool("ai_agents_save_reel", post_id=one["post_id"], video_url="https://cdn.example/v.mp4")
    r = approve_plan(env, one, two)
    assert (r["approved"], r["making"]) == (2, 2) and reel_now(env, one)["status"] == "making"
    assert approve_plan(env, one)["approved"] == 0
    got = tool("ai_agents_next_reel")
    assert got["reel"]["reel_no"] == 1 and got["still_waiting_after_this"] == 1
    assert tool("ai_agents_next_reel")["reel"]["reel_no"] == 2  # never the same one twice
    assert tool("ai_agents_next_reel")["reel"] is None
    assert tool("ai_agents_save_reel", post_id=one["post_id"], video_url="https://cdn.example/v.mp4")["saved"]
    video_comes(env)
    p = reel_now(env, one)
    assert (p["status"], p["date"], p["time"]) == ("scheduled", one["date"], "18:00") and p["scheduled_at"] == p["planned_at"]
    assert reel_now(env, two)["status"] == "making"


def run_upload(env, code, data, tmp_path):
    """Runs the code Claude gets, as Claude would, against the test server."""
    import urllib.error
    import urllib.request
    from io import BytesIO
    f, said = tmp_path / "v.mp4", []
    f.write_bytes(data)

    def urlopen(q, timeout=None):
        r = env.api.request(q.get_method(), q.full_url.removeprefix("https://os.drawlead.com/api"), content=q.data)
        if r.status_code >= 400:
            raise urllib.error.HTTPError(q.full_url, r.status_code, "", {}, BytesIO(r.content))
        return BytesIO(r.content)
    env.monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    env.monkeypatch.setattr(urllib.request, "HTTPError", urllib.error.HTTPError, raising=False)
    env.monkeypatch.setattr(sys, "argv", ["upload.py", str(f)])
    try:
        exec(compile(code, "upload.py", "exec"), {"print": said.append})
    except SystemExit as e:
        said.append(str(e))
    return said[-1]


def test_claude_uploads_a_reel_from_its_own_computer(env, tmp_path):
    env.monkeypatch.setattr(ai_instagram, "CHUNK", 4000)
    insta_live(env)
    one, two = reel_plan(env, 1), reel_plan(env, 2)
    approve_plan(env, one, two)
    first, second = tool("ai_agents_next_reel"), tool("ai_agents_next_reel")
    assert "upload_token" not in reel_now(env, one)
    env.who["user"] = {"role": ""}  # no login there
    assert "Only MP4" in run_upload(env, first["upload_code"], b"<html>" * 900, tmp_path)
    assert run_upload(env, first["upload_code"], MP4, tmp_path) == "Reel 1 is saved and on the schedule."
    assert "no longer works" in run_upload(env, first["upload_code"], MP4, tmp_path)  # once only
    env.who["user"] = BOSS
    assert reel_now(env, one)["status"] == "scheduled" and reel_now(env, two)["status"] == "making"
    path = env.api.post(f"/ai-agents/posts/{one['post_id']}/video-link").json()["path"].removeprefix("/api")
    assert env.api.get(path).content == MP4
    # a newer wish of the owner makes the old address useless
    assert env.api.post(f"/ai-agents/posts/{two['post_id']}/change", json={"text": "Shorter"}).status_code == 200
    assert "no longer works" in run_upload(env, second["upload_code"], MP4, tmp_path)
    assert env.api.post("/ai-agents/reel-upload//start?size=5").status_code == 404


def test_failed_video_can_be_made_again(env):
    insta_live(env)
    p = reel_plan(env)
    approve_plan(env, p)
    tool("ai_agents_next_reel")
    tool("ai_agents_save_reel", post_id=p["post_id"], video_url="https://cdn.example/v.mp4")
    assert tool("ai_agents_next_reel")["reel"] is None  # on its way
    video_comes(env, HTTPException(400, "The link is a page"))
    assert reel_now(env, p)["status"] == "making"
    assert tool("ai_agents_next_reel")["reel"]["last_problem"] == "The link is a page"


def test_change_a_reel_by_its_number(env):
    insta_live(env)
    p = reel_plan(env)
    assert "error" in tool("ai_agents_change_reel", reel_no=1, change="x")  # Claude can't get a plan approved this way
    assert env.api.post(f"/ai-agents/posts/{p['post_id']}/change", json={"text": "x"}).status_code == 400
    approve_plan(env, p)
    tool("ai_agents_next_reel")
    tool("ai_agents_save_reel", post_id=p["post_id"], video_url="https://cdn.example/v.mp4")
    video_comes(env)
    assert "error" in tool("ai_agents_change_reel", reel_no=9, change="x")
    assert tool("ai_agents_change_reel", reel_no=1, change="Slower voice")["saved"]
    now = reel_now(env, p)
    assert (now["status"], now["scheduled_at"], now["video"]["status"]) == ("making", None, "ready")  # the old video can't go out
    assert tool("ai_agents_next_reel")["reel"]["change_request"] == "Slower voice"
    tool("ai_agents_save_reel", post_id=p["post_id"], video_url="https://cdn.example/w.mp4")
    video_comes(env)
    now = reel_now(env, p)
    assert (now["status"], now["change_request"], now["video"]["name"]) == ("scheduled", "", "w.mp4")
    assert env.api.post(f"/ai-agents/posts/{p['post_id']}/change", json={"text": "Shorter"}).json()["status"] == "making"
    assert env.api.post(f"/ai-agents/posts/{p['post_id']}/unschedule").json()["status"] == "draft"


def test_reel_that_misses_its_time_needs_a_new_date(env):
    insta_live(env)
    one, two = reel_plan(env, 1), reel_plan(env, 2)
    approve_plan(env, one, two)
    tool("ai_agents_save_reel", post_id=one["post_id"], video_url="https://cdn.example/v.mp4")
    run(env.db.ai_posts.update_many({}, {"$set": {"planned_at": utc(minutes=-1)}}))
    assert tool("ai_agents_next_reel")["reel"] is None
    video_comes(env)
    assert reel_now(env, one)["status"] == "draft" and reel_now(env, one)["error"] == agents.LATE
    run(agents.drop_late_reels())
    assert reel_now(env, two)["status"] == "draft" and len(env.alerts) == 2


def test_plan_edited_while_the_video_comes_is_not_scheduled(env):
    insta_live(env)
    p = reel_plan(env)
    approve_plan(env, p)
    tool("ai_agents_save_reel", post_id=p["post_id"], video_url="https://cdn.example/v.mp4")
    env.api.put(f"/ai-agents/posts/{p['post_id']}", json={"body": "New caption"})
    video_comes(env)
    now = reel_now(env, p)
    assert (now["status"], now["video"]["status"]) == ("draft", "ready")


def test_video_upload_and_player(env, monkeypatch):
    monkeypatch.setattr(ai_instagram, "CHUNK", 4000)
    p = env.api.post("/ai-agents/posts", json={"channel": "instagram", "format": "reel", "body": "x", "video_id": upload_video(env)}).json()
    path = env.api.post(f"/ai-agents/posts/{p['post_id']}/video-link").json()["path"].removeprefix("/api")
    env.who["user"] = {"role": ""}  # no login needed for the random link
    assert env.api.get(path).content == MP4
    r = env.api.get(path, headers={"Range": "bytes=3990-8010"})
    assert r.status_code == 206 and r.content == MP4[3990:8011] and r.headers["content-range"] == f"bytes 3990-8010/{len(MP4)}"
    assert env.api.get(path, headers={"Range": "bytes=-5"}).content == MP4[-5:]
    assert env.api.get(path, headers={"Range": "bytes=999999-"}).status_code == 416
    assert env.api.head(path).headers["content-length"] == str(len(MP4))
    assert env.api.get(path + "x").status_code == 404
    run(env.db.ai_public_links.update_many({}, {"$set": {"expires_at": utc(hours=-1)}}))
    assert env.api.get(path).status_code == 404
    assert env.api.post("/ai-agents/media", json={"name": "a", "size": 1}).status_code == 403


def test_uploads_are_checked(env):
    assert env.api.post("/ai-agents/media", json={"name": "a", "size": ai_instagram.VIDEO_MAX + 1}).status_code == 400
    m = env.api.post("/ai-agents/media", json={"name": "a", "size": 20}).json()["media_id"]
    assert env.api.put(f"/ai-agents/media/{m}/0", content=b"<html>" + b"x" * 14).status_code == 400
    assert env.api.put(f"/ai-agents/media/{m}/0", content=MP4[:19]).status_code == 400
    assert env.api.put(f"/ai-agents/media/{m}/1", content=MP4[:20]).status_code == 404
    assert env.api.post(f"/ai-agents/media/{m}/finish").status_code == 400


@pytest.mark.parametrize("ip", ["127.0.0.1", "10.0.0.5", "169.254.169.254", "::1", "172.17.0.1"])
def test_video_link_cannot_reach_inside(monkeypatch, ip):
    monkeypatch.setattr(ai_instagram.socket, "getaddrinfo", lambda *a, **k: [(0, 0, 0, "", ("8.8.8.8", 443)), (0, 0, 0, "", (ip, 443))])
    with pytest.raises(HTTPException):
        ai_instagram._download("https://innocent.example/v.mp4", None)
    for url in ("http://x.example/v.mp4", "https://x.example:8443/v.mp4", "file:///etc/passwd"):
        with pytest.raises(HTTPException):
            ai_instagram._download(url, None)


def test_claude_fills_instagram_with_reels(env):
    month = next_month()
    plan = tool("ai_agents_calendar", month=month, channel="instagram")
    assert plan["channel"] == "instagram" and plan["open_slots"][0].endswith("18:00")
    reel = cal_post(1, time="18:00", format="reel", video_url="https://cdn.example/v.mp4?sig=1", video_script="Hook")
    r = tool("ai_agents_save_posts", channel="instagram", posts=[reel, cal_post(2, time="18:00", format="reel"), cal_post(3, format="text")])
    assert len(r["saved"]) == 2 and len(r["not_saved"]) == 1
    assert tool("ai_agents_calendar", month=month)["posts"] == []  # LinkedIn is untouched

    def download(url, out):
        out.write(MP4)
        return len(MP4)
    env.monkeypatch.setattr(ai_instagram, "_download", download)
    run(ai_instagram.fetch_videos())
    one, two = sorted(insta_posts(env, month=month), key=lambda p: p["date"])
    assert one["video"] == {"status": "ready", "name": "v.mp4", "size": len(MP4)} and two["video"] is None
    env.monkeypatch.setattr(ai_instagram, "_download", lambda *a: (_ for _ in ()).throw(HTTPException(400, "The link is a page")))
    assert tool("ai_agents_update_post", post_id=two["post_id"], video_url="https://cdn.example/w.mp4")["saved"]
    run(ai_instagram.fetch_videos())
    video = next(p for p in insta_posts(env, month=month) if p["post_id"] == two["post_id"])["video"]
    assert video == {"status": "failed", "error": "The link is a page"}


def test_instagram_sign_in(env):
    env.monkeypatch.setattr(ai_instagram, "APP_ID", "1")
    env.monkeypatch.setattr(ai_instagram, "APP_SECRET", "s")
    assert env.api.get("/oauth/instagram/connect").status_code == 409  # no configuration yet
    env.monkeypatch.setattr(ai_instagram, "CONFIG_ID", "9")

    def start():
        url = env.api.get("/oauth/instagram/connect").json()["authorization_url"]
        assert url.startswith("https://www.facebook.com/dialog/oauth?") and "config_id=9" in url
        return url.split("state=")[1]
    mine = {"id": "77", "username": "drawlead"}
    meta = {"accounts": [mine], "info": {"is_valid": True, "expires_at": 0, "scopes": ["instagram_basic", *ai_instagram.REPLY_SCOPES]}, "strict": False}

    def request(method, u, token="", raw=False, **kw):
        if u.endswith("/oauth/access_token"):
            if meta["strict"] and "redirect_uri" not in kw["params"]:
                raise HTTPException(502, "redirect_uri")
            return {"access_token": "long"}
        if u.endswith("/debug_token"):
            return {"data": meta["info"]}
        assert u.endswith("/me/assigned_instagram_accounts") and token == "long" and raw
        return {"data": meta["accounts"]}
    env.monkeypatch.setattr(ai_instagram, "_request", request)
    go = lambda s: env.api.get("/oauth/instagram/callback", params={"code": "c", "state": s}, follow_redirects=False).headers["location"]
    assert "instagram_error" in go("other")
    meta["accounts"] = []
    assert go(start()).endswith("instagram_error=no_account")
    assert run(env.db.instagram_accounts.count_documents({})) == 0
    meta["accounts"], meta["strict"] = [mine], True
    state = start()
    assert go(state) == "https://os.drawlead.com/my-ai-agents?instagram_connected=true&account=77"
    assert "instagram_error" in go(state)  # works once
    o = env.api.get("/ai-agents/overview")
    assert o.json()["instagram"]["name"] == "drawlead" and o.json()["instagram"]["can_reply"] and "long" not in o.text
    saved = run(env.db.instagram_accounts.find_one({}))
    assert saved["ig_id"] == "77" and agents._aware(saved["token_expiry"]) > utc(days=3000)
    # The app was removed on Meta's side: noticed, and told once.
    alerts = []

    async def alert(*a, **k):
        alerts.append(a)
    env.monkeypatch.setattr(agents, "_alert", alert)
    old = lambda: run(env.db.instagram_accounts.update_one({}, {"$set": {"tried_at": utc(days=-1)}}))
    old()
    run(ai_instagram.check_tokens())
    assert not alerts and env.api.get("/ai-agents/overview").json()["instagram"]["connected"]
    meta["info"] = {"is_valid": False}
    old()
    run(ai_instagram.check_tokens())
    run(ai_instagram.check_tokens())
    assert len(alerts) == 1 and not env.api.get("/ai-agents/overview").json()["instagram"]["connected"]


def test_several_accounts_in_one_sign_in(env):
    env.api.post("/ai-agents/posts", json={"channel": "instagram", "body": "Early", "format": "reel"})

    def sign_in(*ids):
        env.monkeypatch.setattr(ai_instagram, "_sign_in", lambda *a, **k: {"accounts": [{"ig_id": i, "username": f"n{i}"} for i in ids], "permissions": [], "access_token": "t", "token_expiry": utc(days=9)})
        env.monkeypatch.setattr(ai_instagram, "APP_ID", "1")
        env.monkeypatch.setattr(ai_instagram, "APP_SECRET", "s")
        env.monkeypatch.setattr(ai_instagram, "CONFIG_ID", "9")
        state = env.api.get("/oauth/instagram/connect").json()["authorization_url"].split("state=")[1]
        return env.api.get("/oauth/instagram/callback", params={"code": "c", "state": state}, follow_redirects=False).headers["location"]
    assert sign_in("77").endswith("account=77")
    assert [p["ig_id"] for p in insta_posts(env, account="77")] == ["77"]
    insta_set(env, live_posting=True, about="Company")
    assert sign_in("77", "88").endswith("account=88")
    a = env.api.get("/ai-agents/overview").json()["instagram_accounts"]
    assert [(x["ig_id"], x["live_posting"], x["about"]) for x in a] == [("77", True, "Company"), ("88", False, "")]
    # Leaving one, and coming back, keeps its settings.
    assert env.api.post("/oauth/instagram/disconnect", params={"account": "77"}).status_code == 200
    assert [x["ig_id"] for x in env.api.get("/ai-agents/overview").json()["instagram_accounts"]] == ["88"]
    sign_in("77", "88")
    assert env.api.get("/ai-agents/overview").json()["instagram_accounts"][0]["about"] == "Company"


def test_accounts_never_mix(env):
    insta_live(env)
    insta_live(env, "88", "vinoth", live=False)
    calls = fake_meta(env)
    video = upload_video(env)
    mine, other = insta_due(env, account="77", format="reel", video_id=video), insta_due(env, account="88", format="reel", video_id=upload_video(env))
    assert [p["post_id"] for p in insta_posts(env, account="77")] == [mine] and [p["post_id"] for p in insta_posts(env, account="88")] == [other]
    assert env.api.get("/ai-agents/posts", params={"channel": "instagram", "account": "99"}).status_code == 404
    run(ai_instagram.publish_instagram_due())
    assert calls and not any("88/" in c[1] for c in calls)
    status = {p["post_id"]: p["status"] for p in insta_posts(env)}
    assert status == {mine: "published", other: "tested"}
    # Turned on, it goes to its own account; disconnected, it goes nowhere.
    insta_set(env, "88", live_posting=True)
    calls.clear()
    insta_due(env, account="88", format="reel", video_id=upload_video(env))
    run(ai_instagram.publish_instagram_due())
    assert any(c[1].split("/")[1] == "88" for c in calls) and not any("77/" in c[1] for c in calls)
    late = insta_due(env, account="88", format="reel", video_id=upload_video(env))
    env.api.post("/oauth/instagram/disconnect", params={"account": "88"})
    calls.clear()
    run(ai_instagram.publish_instagram_due())
    assert not calls and next(p for p in insta_posts(env) if p["post_id"] == late)["status"] == "failed"
    # Nobody else can approve it for an account they never connected.
    p = env.api.post("/ai-agents/posts", json={"channel": "instagram", "account": "77", "body": "x", "format": "reel", "video_id": upload_video(env)}).json()
    env.who["user"] = {**BOSS, "user_id": "u2"}
    assert env.api.post(f"/ai-agents/posts/{p['post_id']}/schedule", json={"scheduled_at": utc(days=1).isoformat(), "rev": p["rev"]}).status_code == 400


def test_claude_must_name_the_account(env):
    insta_live(env)
    month = (utc() + timedelta(days=32)).strftime("%Y-%m")
    post = {"date": f"{month}-05", "time": "18:00", "title": "T", "body": "B", "format": "reel", "video_script": "S"}
    assert tool("ai_agents_calendar", month=month, channel="instagram")["account"] == "drawlead"
    insta_live(env, "88", "vinoth", live=False)
    insta_set(env, "88", about="Vinoth, in person", post_times=["07:15"])
    r = tool("ai_agents_save_posts", channel="instagram", posts=[post])
    assert "drawlead, vinoth" in r["error"] and not insta_posts(env, month=month)
    for name in ("vinoth", "@Drawlead"):  # the same time is free in each account
        r = tool("ai_agents_save_posts", channel="instagram", account=name, posts=[post])
        assert r["saved"], r
    c = tool("ai_agents_calendar", month=month, channel="instagram", account="vinoth")
    assert c["about_this_account"] == "Vinoth, in person" and "07:15" in str(c) and len(insta_posts(env, month=month, account="88")) == 1
    assert "error" in tool("ai_agents_calendar", month=month, channel="instagram", account="nobody")


def test_auto_reply_per_account(env):
    flow_env(env, [insta_comment()])
    insta_live(env, "88", "vinoth")
    insta_set(env, "77", live_posting=False)
    round_(env)
    assert not env.sent and insta_comments(env)["1"]["auto"] == "pending"  # the other one being live changes nothing
    assert env.api.get("/ai-agents/instagram/comments", params={"show": "all", "account": "88"}).json()["comments"] == []
    assert env.api.get("/ai-agents/instagram/flows", params={"account": "88"}).json()["posts"] == []
    assert len(env.api.get("/ai-agents/instagram/flows", params={"account": "77"}).json()["posts"]) == 1
    insta_set(env, "77", live_posting=True)
    round_(env)
    assert [p for p, _ in env.sent] == ["77/messages", "1/replies"]


def test_old_single_account_is_carried_over(env):
    run(env.db.instagram_accounts.insert_one({"user_id": "u1", "is_active": True, "ig_id": "77", "username": "vinoth", "access_token": "t", "token_expiry": utc(days=9), "connected_at": utc(days=-3)}))
    run(env.db.ai_agent_settings.update_one({"key": "default"}, {"$set": {"instagram_live_posting": True, "instagram_post_times": ["19:00"], "instagram_content_plan": "ERP"}}, upsert=True))
    run(env.db.ai_posts.insert_many([{"post_id": "a", "channel": "instagram", "status": "draft"}, {"post_id": "b", "channel": "instagram", "status": "published", "owner_id": "u1"},
                                     {"post_id": "c", "channel": "instagram", "status": "scheduled", "owner_id": "u9"}, {"post_id": "d", "status": "draft"}]))
    run(env.db.ai_instagram_comments.insert_one({"comment_id": "1", "post_id": "b"}))
    run(env.db.ai_auto_replies.insert_one({"key": "k", "owner_id": "u1", "post_id": "b"}))
    run(ai_instagram.migrate())
    insta_set(env, live_posting=False)
    run(ai_instagram.migrate())  # the second start must not switch it back on
    a = run(agents.ig_pick("u1"))
    assert (a["live_posting"], a["post_times"], a["content_plan"], a["drawlead_logo"]) == (False, ["19:00"], "ERP", True)
    assert {p["post_id"]: p.get("ig_id") for p in run(env.db.ai_posts.find({}).to_list(9))} == {"a": "77", "b": "77", "c": None, "d": None}
    assert run(env.db.ai_instagram_comments.find_one({}))["ig_id"] == "77" == run(env.db.ai_auto_replies.find_one({}))["ig_id"]


def test_personal_account_has_no_drawlead_logo(env):
    insta_live(env)
    p = env.api.post("/ai-agents/posts", json={"channel": "instagram", "body": "x", "format": "image", "slides": [{"heading": "Hi"}]}).json()
    url = f"/ai-agents/posts/{p['post_id']}/slides/0"
    ours = env.api.get(url).content
    insta_set(env, drawlead_logo=False)
    assert env.api.get(url).content != ours
    assert run(agents.picture_handle({**p, "owner_id": "u1"}, None)) == "@drawlead"


def test_instagram_config_number():
    pick = ai_instagram._config_id
    assert pick(" 123 ") == "123" == pick("https://www.facebook.com/dialog/oauth?client_id=5&config_id=123&redirect_uri=x")
    assert pick("") == "" == pick("my config")


def test_old_videos_are_removed(env):
    kept, unused = upload_video(env), upload_video(env)
    env.api.post("/ai-agents/posts", json={"channel": "instagram", "format": "reel", "body": "x", "video_id": kept})
    run(env.db.ai_media.update_many({}, {"$set": {"created_at": utc(days=-3)}}))
    run(ai_instagram.clean_up())
    assert run(env.db.ai_media.distinct("media_id")) == [kept] and run(env.db.ai_media_chunks.distinct("media_id")) == [kept]


# ---- Instagram comments and automatic replies

FLOW = {"enabled": True, "keywords": ["ERP"], "replies": ["Sent you a message!"], "message": "Here you go: {link}", "link": "https://drawlead.com/book"}


def insta_comment(cid="1", text="erp please", who="sam", at=None, **extra):
    return {"id": cid, "text": text, "username": who, "from": {"id": f"p-{who}", "username": who},
            "timestamp": (at or utc(seconds=5)).strftime("%Y-%m-%dT%H:%M:%S%z"), **extra}


def flow_env(env, comments, flow=FLOW, **fail):
    """A live post with a flow, and an Instagram that has these comments."""
    insta_live(env)
    now = utc()
    run(env.db.ai_posts.insert_one({
        "post_id": "ig1", "channel": "instagram", "topic": "T", "body": "Hi", "format": "image", "slides": [], "status": "published", "owner_id": "u1", "ig_id": "77",
        "instagram_media_id": "900", "permalink": "https://www.instagram.com/p/a/", "scheduled_at": now, "published_at": now, "created_at": now, "updated_at": now}))
    if flow:
        r = env.api.put("/ai-agents/instagram/flows/ig1", json=flow)
        assert r.status_code == 200, r.text
    env.sent, env.reads = [], []

    def request(method, url, token="", raw=False, **kw):
        path = url.split("/v27.0/")[1]
        if method == "GET":
            env.reads.append(path)
            return {"data": [{"id": "900", "comments_count": len(comments)}] if path == "77/media" else list(comments)}
        env.sent.append((path, kw["json"]))
        if fail.get(path.split("/")[-1]):
            raise fail[path.split("/")[-1]]
        return {"id": "x"}
    env.monkeypatch.setattr(ai_instagram, "_request", request)


def round_(env):
    run(env.db.instagram_accounts.update_many({}, {"$unset": {"comments_read_at": 1}}))
    run(ai_auto_reply.read_comments())
    run(ai_auto_reply.answer_comments())


def insta_comments(env, show="all"):
    return {c["comment_id"]: c for c in env.api.get("/ai-agents/instagram/comments", params={"show": show}).json()["comments"]}


def link_of(dm):
    """The address behind the last button; it must never be in the text."""
    card = dm["message"]["attachment"]["payload"]
    assert "http" not in card["text"]
    return card["buttons"][-1]["url"]


def test_keyword_gets_one_message_then_a_reply(env):
    comments = [insta_comment("1"), insta_comment("2", "Nice", "jane"), insta_comment("3", "Enterprise", "bob"), insta_comment("4", "ours ERP", "drawlead")]
    flow_env(env, comments)
    round_(env)
    comments.append(insta_comment("5", "ERP again!"))  # the same person
    round_(env)
    round_(env)
    assert [p for p, _ in env.sent] == ["77/messages", "1/replies"]
    text, card = link_of(env.sent[0][1]), env.sent[0][1]["message"]["attachment"]["payload"]
    assert env.sent[0][1]["recipient"] == {"comment_id": "1"} and text.startswith("https://os.drawlead.com/api/go/")
    assert (card["text"], [b["title"] for b in card["buttons"]]) == ("Here you go:", ["Open website"])
    c = insta_comments(env)
    assert (c["1"]["status"], c["1"]["auto"], c["2"]["status"], c["2"]["auto"], c["5"]["auto"], "4" in c) == ("replied", "done", "waiting", None, "repeat", False)

    path = text.split("/api")[1]
    go = lambda agent, method="GET": env.api.request(method, path, headers={"user-agent": agent}, follow_redirects=False)
    env.who["user"] = {"role": ""}
    assert go("Mozilla/5.0 (iPhone)").headers["location"] == "https://drawlead.com/book"
    go("Mozilla/5.0 (iPhone)"), go("facebookexternalhit/1.1"), go("Mozilla/5.0", "HEAD")
    assert env.api.get("/go/nope").status_code == 404
    env.who["user"] = BOSS
    p = env.api.get("/ai-agents/instagram/flows").json()["posts"][0]
    assert (p["comments"], p["people"], p["sent"], p["clicked"]) == (4, 1, 1, 1)
    people = {p["username"]: p for p in env.api.get("/ai-agents/instagram/flows/ig1/people").json() if p["message"] != "repeat"}
    assert people["sam"]["clicks"] == 2 and (people["sam"]["message"], people["jane"]["message"]) == ("sent", "received")


def test_any_comment_gets_the_message(env):
    texts = ["🔥", "❤️❤️", "hi", "வணக்கம்", "", "."]
    comments = [insta_comment(str(n), t, f"p{n}") for n, t in enumerate(texts)]
    flow_env(env, comments, flow={**FLOW, "any_comment": True})  # the word is kept, and is not needed
    round_(env)
    comments.append(insta_comment("9", "👍", "p0"))  # the same person again
    round_(env)
    assert len(dms(env)) == len(texts) and insta_comments(env)["9"]["auto"] == "repeat"


def test_any_comment_or_only_the_words(env):
    flow_env(env, [insta_comment("1", "🔥")])
    round_(env)
    assert not env.sent  # saved before the choice existed: only its words
    put = lambda **kw: env.api.put("/ai-agents/instagram/flows/ig1", json={**FLOW, **kw})
    assert put(any_comment=False, keywords=[]).status_code == 400
    assert put(any_comment=False).json()["any_comment"] is False and put(keywords=[]).json()["any_comment"] is True
    assert put(enabled=False).status_code == 200
    draft = {k: FLOW[k] for k in ("replies", "message", "link")}
    assert tool("ai_agents_save_auto_reply", post_id="ig1", keywords=[], **draft)["error"]
    assert tool("ai_agents_save_auto_reply", post_id="ig1", keywords=["SHOP"], **draft)["saved"]
    f = run(env.db.ai_reply_flows.find_one({"post_id": "ig1"}))
    assert (f["any_comment"], f["keywords"], f["enabled"]) == (True, ["SHOP"], False)
    assert f["follow_first"] and "follow us" in f["follow_message"]
    assert tool("ai_agents_save_auto_reply", post_id="ig1", keywords=["SHOP"], follow_first=False, **draft)["saved"]
    assert run(env.db.ai_reply_flows.find_one({"post_id": "ig1"}))["follow_first"] is False
    assert tool("ai_agents_save_auto_reply", post_id="ig1", keywords=["SHOP"], replies=["Thanks!"], message="")["saved"]  # a public reply only


def test_link_note_in_the_draft_is_not_sent(env):
    flow_env(env, [], flow=None)
    put = lambda **kw: env.api.put("/ai-agents/instagram/flows/ig1", json={**FLOW, **kw})
    for note in ("[இங்க LINK paste பண்ணுங்க]", "[paste the link here]"):
        r = put(message=f"Hi {note}")
        assert r.status_code == 400 and note in r.json()["detail"]
        assert put(message=f"Hi {note}", enabled=False).status_code == 200  # a draft may keep it
    assert put(message="Hi [PDF] {link}").status_code == 200


ASK = {**FLOW, "follow_first": True, "follow_message": "Please follow us, then answer DONE"}


def follow_env(env, comments, follows=None, refuse_buttons=False):
    """An Instagram with an inbox. env.follows is what it says about a person; env.inbox is who wrote when."""
    flow_env(env, comments, flow=ASK)
    plain, env.follows, env.inbox = ai_instagram._request, follows, []

    def request(method, url, token="", raw=False, **kw):
        path = url.split("/v27.0/")[1]
        if path == "77/conversations":
            assert kw["params"]["platform"] == "instagram"
            env.reads.append(path)
            return {"data": [{"id": "t", "updated_time": at.strftime("%Y-%m-%dT%H:%M:%S%z"), "messages": {"data": [
                {"id": "m", "created_time": at.strftime("%Y-%m-%dT%H:%M:%S%z"), "from": {"id": who}}]}} for who, at in env.inbox]}
        if method == "GET" and kw.get("params", {}).get("fields") == "is_user_follow_business":
            if isinstance(env.follows, Exception):
                raise env.follows
            return {"is_user_follow_business": env.follows}
        out = plain(method, url, token, raw, **kw)
        if refuse_buttons and "attachment" in (kw.get("json") or {}).get("message", {}):
            raise HTTPException(502, "Instagram said no: buttons")
        return {**out, "recipient_id": "555"} if path == "77/messages" else out
    env.monkeypatch.setattr(ai_instagram, "_request", request)


def inbox_round(env):
    run(env.db.instagram_accounts.update_many({}, {"$unset": {"inbox_read_at": 1}}))
    run(ai_auto_reply.read_answers())


def dms(env):
    return [j for p, j in env.sent if p == "77/messages"]


def ig_person(cid="1", **kw):
    return {**insta_comment(cid, **kw), "from": {"id": "555", "username": "sam"}}


def done_works(env):
    run(env.db.ai_auto_replies.insert_one({"key": "old", "code": "old", "ig_id": "77", "post_id": "old", "message": "sent", "followed": True, "at": utc(days=-1)}))


def test_second_button_until_an_answer_worked(env):
    follow_env(env, [ig_person()], HTTPException(502, "consent"))
    round_(env)
    titles = lambda dm: [b["title"] for b in dm["message"]["attachment"]["payload"]["buttons"]]
    assert titles(dms(env)[0]) == ["Follow", "I follow you"] and "/api/go/" in link_of(dms(env)[0])
    env.follows, env.inbox = True, [("555", utc(seconds=9))]
    inbox_round(env)
    assert titles(dms(env)[1]) == ["Open website"]
    run(ai_auto_reply._ask_follow({"ig_id": "77", "username": "drawlead", "access_token": "t"}, {"id": "9"}, ASK, "c"))
    assert titles(dms(env)[2]) == ["Follow"]


def test_follow_first_then_link(env):
    follow_env(env, [ig_person()], HTTPException(502, "User consent is required"))
    done_works(env)
    inbox_round(env)
    assert "77/conversations" not in env.reads  # nobody is waiting
    round_(env)
    ask = dms(env)[0]
    assert ask["recipient"] == {"comment_id": "1"} and "api/go" not in str(ask)
    assert [b["title"] for b in ask["message"]["attachment"]["payload"]["buttons"]] == ["Follow"]
    assert ask["message"]["attachment"]["payload"]["buttons"][0]["url"] == "https://www.instagram.com/drawlead/"
    env.inbox = [("555", utc(minutes=-30)), ("999", utc(seconds=9))]  # an older message, and someone else
    inbox_round(env)
    assert len(dms(env)) == 1
    # Answers without following: reminded, twice at most.
    env.follows = False
    for n in range(1, 5):
        env.inbox = [("555", utc(seconds=10 * n))]
        inbox_round(env)
        inbox_round(env)
    assert len(dms(env)) == 3 and "Open website" not in str(dms(env))
    p = env.api.get("/ai-agents/instagram/flows").json()["posts"][0]
    assert (p["asked"], p["sent"]) == (1, 0)
    env.follows, env.inbox = True, [("555", utc(seconds=90))]
    inbox_round(env)
    inbox_round(env)
    assert len(dms(env)) == 4 and dms(env)[3]["recipient"] == {"id": "555"} and "/api/go/" in link_of(dms(env)[3])
    assert env.api.get("/ai-agents/instagram/flows").json()["posts"][0]["sent"] == 1


def test_follower_we_know_gets_the_link_at_once(env):
    follow_env(env, [ig_person()], True)
    round_(env)
    assert len(dms(env)) == 1 and "/api/go/" in link_of(dms(env)[0])


def test_follow_first_when_instagram_is_difficult(env):
    follow_env(env, [ig_person()], HTTPException(502, "no"), refuse_buttons=True)
    round_(env)
    assert dms(env)[1]["message"]["text"].endswith("https://www.instagram.com/drawlead/")  # plain text instead of buttons
    env.inbox = [("555", utc(seconds=9))]
    env.follows = ai_instagram.InstagramUnclear("Timeout")
    inbox_round(env)
    assert len(dms(env)) == 2 and env.api.get("/ai-agents/instagram/comments").json()["inbox_error"]
    insta_set(env, live_posting=False)
    env.follows = HTTPException(502, "not allowed")
    inbox_round(env)
    assert len(dms(env)) == 2  # test mode
    insta_set(env, live_posting=True)
    inbox_round(env)
    assert len(dms(env)) == 4 and "/api/go/" in dms(env)[3]["message"]["text"]  # they did what we asked; buttons refused, so text


def test_link_goes_out_as_soon_as_they_follow(env):
    follow_env(env, [ig_person()], HTTPException(502, "consent"))
    done_works(env)
    round_(env)
    env.follows, env.inbox = False, [("555", utc(seconds=9))]  # DONE, but not following yet
    inbox_round(env)
    inbox_round(env)
    assert len(dms(env)) == 2 and "api/go" not in str(dms(env))  # one reminder
    env.follows = HTTPException(502, "no")
    inbox_round(env)
    assert len(dms(env)) == 2
    env.follows = True  # nothing written again
    inbox_round(env)
    inbox_round(env)
    assert len(dms(env)) == 3 and "/api/go/" in link_of(dms(env)[2])


def test_button_text_and_old_wording(env):
    flow_env(env, [insta_comment()], flow=None)
    put = lambda **kw: env.api.put("/ai-agents/instagram/flows/ig1", json={**FLOW, **kw})
    name = lambda link, button="": ai_auto_reply._button({"link": link, "button": button})
    assert name("https://drawlead.com/book") == "Open website" and name("https://x.in/a.PDF?v=1") == name("https://drive.google.com/file/d/1") == "Open document"
    assert put(button="x" * 21).status_code == 400 and put(button="Open link").json()["button"] == "Open link"
    old = 'Follow பண்ணிட்டு "I follow you" அழுத்துங்க, இல்ல DONE-னு அனுப்புங்க.'
    run(env.db.ai_reply_flows.update_one({}, {"$set": {"follow_message": old}}))
    assert env.api.get("/ai-agents/instagram/flows").json()["posts"][0]["flow"]["follow_message"] == "Follow பண்ணிட்டு DONE-னு அனுப்புங்க."
    round_(env)
    assert dms(env)[0]["message"]["attachment"]["payload"]["buttons"][0]["title"] == "Open link"
    assert "I follow you" not in ai_auto_reply._ask_text(ai_auto_reply.ASK_DEFAULT) and '"Follow"' in ai_auto_reply.ASK_DEFAULT


def test_buttons_sent_before_still_open_the_link(env):
    """"I follow you" buttons that are already in people's messages."""
    follow_env(env, [ig_person()], HTTPException(502, "User consent is required"))
    round_(env)
    path = "/go/" + run(env.db.ai_auto_replies.find_one({}))["code"]
    tap = lambda agent="Mozilla/5.0 (iPhone) Instagram 400": env.api.get(path, headers={"user-agent": agent}, follow_redirects=False)
    env.who["user"] = {"role": ""}
    assert tap().headers["location"] == "https://drawlead.com/book"  # Instagram can't say: let them in
    env.follows = ai_instagram.InstagramUnclear("Timeout")
    assert tap().status_code == 302
    env.follows = False  # Instagram is sure they don't follow
    r = tap()
    assert r.status_code == 200 and "https://www.instagram.com/drawlead/" in r.text and "drawlead.com/book" not in r.text
    env.follows = True
    assert tap().headers["location"] == "https://drawlead.com/book"
    env.who["user"] = BOSS
    p = env.api.get("/ai-agents/instagram/flows").json()["posts"][0]
    assert (p["asked"], p["clicked"]) == (1, 1) and env.api.get("/ai-agents/instagram/flows/ig1/people").json()[0]["clicks"] == 3


def test_done_is_found_by_name_or_at_the_second_address(env):
    follow_env(env, [ig_person()], True)
    env.follows = HTTPException(502, "consent")
    round_(env)
    plain, at = ai_instagram._request, utc(seconds=9).strftime("%Y-%m-%dT%H:%M:%S%z")

    def request(method, url, token="", raw=False, **kw):
        if url.endswith("/77/conversations"):
            raise HTTPException(502, "Instagram said no: unsupported")
        if url.endswith("/me/conversations"):  # another number for the same person
            return {"data": [{"updated_time": at, "messages": {"data": [{"created_time": at, "from": {"id": "987", "username": "Sam"}}]}}]}
        return plain(method, url, token, raw, **kw)
    env.monkeypatch.setattr(ai_instagram, "_request", request)
    env.follows = True
    inbox_round(env)
    inbox_round(env)
    assert len(dms(env)) == 2 and dms(env)[1]["recipient"] == {"id": "987"} and "/api/go/" in link_of(dms(env)[1])
    assert env.api.get("/ai-agents/instagram/comments").json()["inbox_error"] == ""


def test_link_message_fits_above_a_button(env):
    flow_env(env, [], flow=None)
    put = lambda m: env.api.put("/ai-agents/instagram/flows/ig1", json={**FLOW, "message": m}).status_code
    assert (put("x" * 641 + "{link}"), put("x" * 640 + "\n{link}")) == (400, 200)
    assert ai_auto_reply._without_link("Hi\n\n{link}\n\nBye") == "Hi\n\nBye" and ai_auto_reply._without_link("{link}")


def test_follow_message_rules_and_restart(env):
    follow_env(env, [ig_person()], None)
    for bad in ({"follow_message": ""}, {"follow_message": "x" * 601}, {"follow_message": "Go {link}"}, {"message": "", "link": ""}):
        assert env.api.put("/ai-agents/instagram/flows/ig1", json={**ASK, **bad}).status_code == 400, bad
    round_(env)
    run(env.db.ai_auto_replies.update_one({}, {"$set": {"message": "sending", "claimed_at": utc(minutes=-11)}}))
    env.follows, env.inbox = True, [("555", utc(seconds=9))]
    inbox_round(env)
    assert len(dms(env)) == 1 and env.api.get("/ai-agents/instagram/flows/ig1/people").json()[0]["message"] == "unclear"


def test_only_changed_posts_are_read(env):
    comments = [insta_comment("1", "Nice")]
    flow_env(env, comments)
    round_(env)
    round_(env)
    assert env.reads.count("900/comments") == 1
    comments.append(insta_comment("2", "Good"))
    round_(env)
    assert env.reads.count("900/comments") == 2
    run(ai_auto_reply.read_comments())  # the second server process, seconds later
    assert env.reads.count("77/media") == 3


def three_posts(env, bad):
    """ig0 is read first and answers with env.bad; ig1 and ig2 are live."""
    flow_env(env, [])
    first = run(env.db.ai_posts.find_one({"post_id": "ig1"}, {"_id": 0}))
    run(env.db.ai_posts.delete_many({}))
    run(env.db.ai_posts.insert_many([{**first, "post_id": f"ig{n}", "instagram_media_id": f"90{n}"} for n in range(3)]))
    for n in range(3):
        assert env.api.put(f"/ai-agents/instagram/flows/ig{n}", json={**FLOW, "any_comment": True}).status_code == 200
    env.bad, env.listed = bad, ["901", "902"]
    env.comments = {"900": [insta_comment("a", who="zoe")], "901": [insta_comment("b"), insta_comment("c", "Welcome")], "902": [insta_comment("d", "🔥")]}

    def request(method, url, token="", raw=False, **kw):
        path = url.split("/v27.0/")[1]
        if method != "GET":
            env.sent.append((path, kw["json"]))
            return {"id": "x"}
        env.reads.append(path)
        if path == "77/media":
            return {"data": [{"id": i, "comments_count": len(env.comments[i])} for i in env.listed]}
        if path == "900/comments" and env.bad:
            raise env.bad
        return {"data": list(env.comments[path.split("/")[0]])}
    env.monkeypatch.setattr(ai_instagram, "_request", request)
    return lambda: {p["post_id"]: (p["gone"], bool(p["comments_error"])) for p in env.api.get("/ai-agents/instagram/flows").json()["posts"]}


GONE = "Unsupported get request. Object with ID '900' does not exist, cannot be loaded due to missing permissions"


def test_archived_post_does_not_stop_the_others(env):
    state = three_posts(env, ai_instagram.InstagramGone(502, GONE))
    round_(env)
    round_(env)
    # The missed comments are answered, once per person and post.
    assert sorted(j["recipient"]["comment_id"] for j in dms(env)) == ["b", "d"]
    assert state() == {"ig0": (True, True), "ig1": (False, False), "ig2": (False, False)}
    assert env.reads.count("900/comments") == 1  # marked, so not asked again
    assert env.api.get("/ai-agents/instagram/comments").json()["error"] == ""  # not the account's problem
    # Switched on while still archived: marked again. Back on Instagram: read and answered.
    assert env.api.post("/ai-agents/instagram/flows/ig0/check").status_code == 200
    assert state()["ig0"][0] is False
    round_(env)
    assert state()["ig0"][0] is True and env.reads.count("900/comments") == 2
    env.bad = None
    env.listed.append("900")
    round_(env)
    assert len(dms(env)) == 2
    env.api.post("/ai-agents/instagram/flows/ig0/check")
    round_(env)
    assert state()["ig0"] == (False, False) and [j["recipient"]["comment_id"] for j in dms(env)][2:] == ["a"]


@pytest.mark.parametrize("error,listed", [(ai_instagram.InstagramUnclear("Timeout"), False), (HTTPException(502, "Instagram said no: busy"), False),
                                          (KeyError("odd"), False), (ai_instagram.InstagramGone(502, GONE), True)])
def test_other_post_errors_are_tried_again(env, error, listed):
    state = three_posts(env, error)
    if listed:
        env.listed.append("900")
    round_(env)
    assert len(dms(env)) == 2 and state() == {"ig0": (False, True), "ig1": (False, False), "ig2": (False, False)}
    env.bad = None
    round_(env)
    assert len(dms(env)) == 3 and state()["ig0"] == (False, False)


def test_unread_pages_after_a_failure(env):
    flow_env(env, [])
    pages, broken = {None: [insta_comment("1")], "p2": [insta_comment("2", who="ann")]}, [True]

    def request(method, url, token="", raw=False, **kw):
        path = url.split("/v27.0/")[1]
        if method != "GET":
            env.sent.append((path, kw["json"]))
            return {"id": "x"}
        if path == "77/media":
            return {"data": [{"id": "900", "comments_count": 2}]}
        after = kw["params"].get("after")
        if after and broken:
            raise ai_instagram.InstagramUnclear("Timeout")
        return {"data": pages[after], "paging": {"cursors": {"after": None if after else "p2"}}}
    env.monkeypatch.setattr(ai_instagram, "_request", request)
    round_(env)
    broken.clear()
    round_(env)
    assert len(dms(env)) == 2


def test_instagram_says_the_post_does_not_exist(env):
    def answer(**error):
        body = SimpleNamespace(status_code=400, json=lambda: {"error": error})
        env.monkeypatch.setattr(ai_instagram.requests, "request", lambda *a, **kw: body)
        with pytest.raises(HTTPException) as e:
            ai_instagram._request("GET", "https://x")
        return isinstance(e.value, ai_instagram.InstagramGone)
    assert answer(code=100, error_subcode=33, message=GONE) and answer(code=100, message=GONE)
    assert not answer(code=100, message="Invalid parameter") and not answer(code=190, message="Token expired")


@pytest.mark.parametrize("error,state,retry", [(HTTPException(502, "Instagram said no: closed inbox"), "failed", 200), (ai_instagram.InstagramUnclear("Timeout"), "unclear", 409)])
def test_failed_message_makes_no_public_claim(env, error, state, retry):
    fail = {"messages": error}
    flow_env(env, [insta_comment()], **fail)
    round_(env)
    round_(env)
    tries = 2 if retry == 200 else 1  # buttons, then plain text; never again after an unclear answer
    assert [p for p, _ in env.sent] == ["77/messages"] * tries
    assert insta_comments(env, "waiting")["1"]["auto"] == state
    assert env.api.post("/ai-agents/instagram/comments/1/retry").status_code == retry
    round_(env)
    assert len(env.sent) == (4 if retry == 200 else 1)


def test_old_comments_test_mode_and_pause(env):
    comments = [insta_comment("1", at=utc(minutes=-5))]  # from before the flow was on
    flow_env(env, comments)
    round_(env)
    assert not env.sent and insta_comments(env)["1"]["auto"] is None
    comments.append(insta_comment("2", who="ann"))
    insta_set(env, live_posting=False)
    round_(env)
    assert not env.sent and env.api.post("/ai-agents/instagram/comments/1/reply", json={"text": "Hi"}).status_code == 409
    insta_set(env, live_posting=True)
    env.api.put("/ai-agents/instagram/flows/ig1", json={**FLOW, "enabled": False})
    round_(env)
    assert not env.sent and insta_comments(env)["2"]["auto"] is None


def test_restart_while_sending_never_repeats(env):
    flow_env(env, [])
    run(env.db.ai_instagram_comments.insert_one({"comment_id": "9", "post_id": "ig1", "person": "p", "username": "p", "text": "erp", "at": utc(), "status": "waiting",
                                                 "auto": "sending", "claimed_at": utc(minutes=-11)}))
    round_(env)
    assert not env.sent and insta_comments(env)["9"]["auto"] == "unclear"


def profile(env, rows):
    """The posts on the profile; comments and sending stay as in flow_env."""
    before = ai_instagram._request

    def request(method, url, token="", raw=False, **kw):
        path = url.split("/v27.0/")[1]
        if method == "GET" and path == "77/media":
            return {"data": rows}
        if method == "GET" and path in [r["id"] for r in rows]:
            return next(r for r in rows if r["id"] == path)
        return before(method, url, token, raw=raw, **kw)
    env.monkeypatch.setattr(ai_instagram, "_request", request)


def on_profile(mid, caption="Hi", count=1):
    return {"id": mid, "caption": caption, "comments_count": count, "permalink": f"https://www.instagram.com/reel/{mid}/"}


def one_post(env):
    return run(env.db.ai_posts.find_one({"post_id": "ig1"}))


def problems(env):
    return " ".join(p["text"] for p in env.api.get("/ai-agents/overview").json()["instagram_accounts"][0]["problems"])


def test_post_confirmed_by_hand_gets_its_comments_answered(env):
    flow_env(env, [insta_comment()])
    run(env.db.ai_posts.update_one({"post_id": "ig1"}, {"$set": {"status": "check"}, "$unset": {"instagram_media_id": 1, "permalink": 1}}))
    profile(env, [on_profile("901", " Hi\n"), on_profile("902", "Other")])
    assert env.api.post("/ai-agents/posts/ig1/resolve", json={"is_live": True}).json()["link"] == "https://www.instagram.com/reel/901/"
    round_(env)
    assert [p for p, _ in env.sent] == ["77/messages", "1/replies"]


def test_post_without_id_is_repaired_or_shown(env):
    flow_env(env, [insta_comment()])
    run(env.db.ai_posts.update_one({"post_id": "ig1"}, {"$unset": {"instagram_media_id": 1, "permalink": 1}}))
    profile(env, [on_profile("901"), on_profile("902")])  # two with this caption: never guess
    run(ai_instagram.fill_links()), run(ai_instagram.fill_links())
    round_(env)
    assert not env.sent and not one_post(env).get("instagram_media_id") and len(env.alerts) == 1
    assert "Several posts" in problems(env) and env.api.get("/ai-agents/instagram/flows").json()["posts"][0]["unlinked"]
    link = lambda url: env.api.post("/ai-agents/instagram/flows/ig1/link", json={"url": url}).status_code
    assert (link("https://evil.com/reel/902/"), link("https://www.instagram.com/reel/999/"), link("https://www.instagram.com/drawlead/reel/902/?igsh=x")) == (400, 409, 200)
    assert one_post(env)["instagram_media_id"] == "902" and link("https://www.instagram.com/reel/901/") == 409
    round_(env)
    assert [p for p, _ in env.sent] == ["77/messages", "1/replies"] and problems(env) == ""


def test_the_id_of_another_post_is_never_taken(env):
    flow_env(env, [])
    run(env.db.ai_posts.insert_one({"post_id": "ig2", "channel": "instagram", "topic": "New", "body": "Hi", "status": "published", "owner_id": "u1", "ig_id": "77", "published_at": utc()}))
    profile(env, [on_profile("900"), on_profile("905")])
    run(ai_instagram.fill_links())
    assert run(env.db.ai_posts.find_one({"post_id": "ig2"}))["instagram_media_id"] == "905"


def test_comments_found_late_wait_for_the_owner(env):
    comments = [insta_comment("1", at=utc(hours=-20)), insta_comment("2", who="ann", at=utc(days=-8)), insta_comment("3", who="bob")]
    flow_env(env, comments)
    run(env.db.ai_reply_flows.update_one({}, {"$set": {"enabled_at": utc(days=-9)}}))
    round_(env)
    c = insta_comments(env, "waiting")
    assert (c["1"]["auto"], c["2"]["auto"], "3" in c) == ("missed", "missed", False) and "1 comment found late" in problems(env)
    assert [p for p, _ in env.sent] == ["77/messages", "3/replies"]
    ask = lambda: env.api.post("/ai-agents/instagram/missed/send", json={"comment_ids": ["1", "2", "3"]}).json()["started"]
    assert (ask(), ask()) == (1, 0)  # the second is too old for Instagram
    round_(env), round_(env)
    assert [p for p, _ in env.sent][2:] == ["77/messages", "1/replies"]


def test_comments_instagram_hides_are_a_problem(env):
    comments = []
    flow_env(env, comments)
    profile(env, [on_profile("900", count=3)])
    round_(env)
    assert "counts 3 comments" in problems(env)
    comments.append(insta_comment())
    run(env.db.ai_posts.update_one({}, {"$set": {"comments_checked_at": utc(minutes=-6)}}))  # the count is the same, it is read anyway
    round_(env)
    assert problems(env) == "" and len(env.sent) == 2


def test_failed_reply_shows_what_meta_said(env):
    flow_env(env, [insta_comment()], messages=HTTPException(502, "Instagram said no: closed inbox"))
    round_(env)
    row = env.api.get("/ai-agents/instagram/flows/ig1/people").json()[0]
    assert (row["message"], row["error"]) == ("failed", "Instagram said no: closed inbox")
    assert env.api.get("/ai-agents/instagram/flows").json()["posts"][0]["failed"] == 1 and "failed automatic reply" in problems(env)


def test_lost_permission_is_noticed(env):
    flow_env(env, [])
    run(env.db.instagram_accounts.update_one({}, {"$set": {"permissions": list(ai_instagram.REPLY_SCOPES), "tried_at": utc(days=-1)}}))
    env.monkeypatch.setattr(ai_instagram, "_inspect", lambda t: {"is_valid": True, "scopes": ["instagram_manage_comments"], "expires_at": 0})
    run(ai_instagram.check_tokens())
    assert "instagram_manage_messages" in problems(env) and len(env.alerts) == 1


def test_check_tool_reads_only_and_hides_the_token(env):
    flow_env(env, [insta_comment()])
    env.monkeypatch.setattr(ai_instagram, "_inspect", lambda t: {"is_valid": True, "scopes": [], "expires_at": 0, "app_id": "1"})
    seen = tool("ai_agents_instagram_check")
    assert (seen["posts"][0]["media_id"], seen["posts"][0]["comments_instagram_counts"], seen["posts"][0]["comments_instagram_returns"]) == ("900", 1, 1)
    assert not env.sent and "SECRET" not in json.dumps(seen) and "error" in tool("ai_agents_instagram_check", user={**BOSS, "role": "employee"})
    assert "ai_agents_instagram_check" in ai_engine.AGENT_TOOL_NAMES


def test_hourly_limit_waits(env):
    env.monkeypatch.setattr(ai_auto_reply, "PER_HOUR", 1)
    flow_env(env, [insta_comment("1"), insta_comment("2", who="ann")])
    round_(env)
    assert [p for p, _ in env.sent].count("77/messages") == 1
    env.monkeypatch.setattr(ai_auto_reply, "PER_HOUR", 5)
    round_(env)
    assert [p for p, _ in env.sent].count("77/messages") == 2


def test_reply_by_hand(env):
    comments = [insta_comment("1", "Nice"), insta_comment("2", "Good", "ann", replies={"data": [{"username": "drawlead", "text": "Thanks"}]})]
    flow_env(env, comments, flow=None)
    round_(env)
    assert insta_comments(env)["2"]["status"] == "replied" and env.api.get("/ai-agents/overview").json()["instagram"]["comments_waiting"] == 1
    url = "/ai-agents/instagram/comments/1"
    sent = ai_says(env, {"reply": "Thank you! https://evil.example"})
    assert env.api.post(f"{url}/suggest").json()["reply"] == "Thank you!" and "<comment>" in sent[0]["messages"][0]["content"]
    assert env.api.put(url, json={"status": "ignored"}).status_code == 200 and env.api.put(url, json={"status": "waiting"}).status_code == 200
    assert env.api.post(f"{url}/reply", json={"text": "Thanks!"}).status_code == 200
    assert env.api.post(f"{url}/reply", json={"text": "Thanks!"}).status_code == 409
    assert env.sent == [("1/replies", {"message": "Thanks!"})]


def test_flow_rules_and_claude_cannot_switch_on(env):
    flow_env(env, [], flow=None)
    put = lambda **kw: env.api.put("/ai-agents/instagram/flows/ig1", json={**FLOW, **kw})
    for bad in ({"link": "javascript:alert(1)"}, {"link": ""}, {"message": "", "replies": []}, {"message": "x" * 1001}, {"keywords": ["x" * 41]}, {"replies": ["x" * 301]}):
        assert put(**bad).status_code == 400, bad
    r = tool("ai_agents_save_auto_reply", post_id="ig1", **{**FLOW, "message": "Hello"})
    assert r["saved"]
    flow = env.api.get("/ai-agents/instagram/flows").json()["posts"][0]["flow"]
    assert flow["enabled"] is False and flow["message"] == "Hello\n{link}"
    assert put().status_code == 200
    assert "error" in tool("ai_agents_save_auto_reply", post_id="ig1", **FLOW)
    li = env.api.post("/ai-agents/posts", json={"body": "x"}).json()["post_id"]
    assert env.api.put(f"/ai-agents/instagram/flows/{li}", json=FLOW).status_code == 400
    env.who["user"] = {**BOSS, "role": "admin"}
    assert put().status_code == 403 and env.api.get("/ai-agents/instagram/comments").status_code == 403


# ---- Series and their content calendars

REPLY = {"on": True, "message": "Here it is: {link}", "replies": ["Sent!"], "follow_first": True, "follow_message": "Please follow us first"}


def next_ym():
    return (datetime.now(agents.IST).replace(day=1) + timedelta(days=32)).strftime("%Y-%m")


def series(env, name="E-commerce", **kw):
    r = env.api.post("/ai-agents/series", json={"name": name, "brief": "One industry a day", "reply": REPLY, **kw})
    assert r.status_code == 200, r.text
    return r.json()["series_id"]


def calendar(env, sid, code=200, **kw):
    r = env.api.post(f"/ai-agents/series/{sid}/calendars", json={"month": next_ym(), **kw})
    assert r.status_code == code, r.text
    return r.json()


def plan(env, dates, name="E-commerce", **kw):
    return tool("ai_agents_save_posts", channel="instagram", series=name, posts=[
        {"date": d, "title": f"T{d}", "body": "Comment it", "format": "reel", "video_script": "S", "keyword": f"W{d[-2:]}", "link": "https://drawlead.com/x", **kw} for d in dates])


def with_videos(env):
    for p in run(env.db.ai_posts.find({}).to_list(99)):
        run(env.db.ai_posts.update_one({"post_id": p["post_id"]}, {"$set": {"video": {"status": "ready", "media_id": p["post_id"], "name": "a.mp4", "size": 9}}}))


def test_series_is_locked_and_calendars_have_their_own_days(env):
    insta_live(env)
    sid, m = series(env), next_ym()
    body = {"name": "Shop", "reply": REPLY}
    assert env.api.put(f"/ai-agents/series/{sid}", json=body).status_code == 409  # locked
    env.api.post(f"/ai-agents/series/{sid}/lock", json={"locked": False})
    calendar(env, sid, 409)
    assert env.api.put(f"/ai-agents/series/{sid}", json=body).json()["locked"]
    assert env.api.post("/ai-agents/series", json={**body, "reply": {**REPLY, "message": ""}, "name": "Z"}).status_code == 400
    assert env.api.post("/ai-agents/series", json=body).status_code == 409
    assert calendar(env, sid, count=3)["dates"] == [f"{m}-01", f"{m}-02", f"{m}-03"]
    calendar(env, sid, 409)  # one per month
    weekend = {"kind": "weekdays", "days": [5, 6]}
    aid = series(env, "Automation")
    assert "Shop already" in calendar(env, aid, 409, pattern={"every": 1})["detail"]
    a = calendar(env, aid, pattern=weekend, time="10:00")
    assert env.api.put(f"/ai-agents/calendars/{a['calendar_id']}", json={"pattern": {"every": 1}, "time": "18:00"}).status_code == 409
    auto = a["dates"]
    assert 8 <= len(auto) <= 10 and all(datetime.strptime(d, "%Y-%m-%d").weekday() >= 5 for d in auto)
    assert calendar(env, series(env, "OS"), start=f"{m}-02", pattern={"every": 3}, count=2, time="07:00")["dates"] == [f"{m}-02", f"{m}-05"]
    bad = series(env, "Bad")
    for kw in ({"month": "x"}, {"start": "2020-01-01"}, {"time": "25:00"}, {"pattern": {"kind": "weekdays", "days": []}}, {"pattern": {"every": 0}}, {"count": 99}):
        calendar(env, bad, 400, **kw)
    r = env.api.get("/ai-agents/series", params={"month": m}).json()
    assert [c["name"] for c in r["calendars"]] == ["Shop", "Automation", "OS"]
    insta_live(env, "88", "vinoth")
    assert env.api.get("/ai-agents/series", params={"account": "88"}).json()["series"] == []
    env.who["user"] = {**BOSS, "role": "admin"}
    assert env.api.get("/ai-agents/series").status_code == 403


def test_calendar_on_picked_dates(env):
    insta_live(env)
    sid, m = series(env), next_ym()
    pick = lambda *d: {"kind": "dates", "dates": [f"{m}-{x}" for x in d]}
    assert env.api.post("/ai-agents/series", json={"name": "Y", "reply": REPLY, "pattern": pick("01")}).status_code == 400  # a series is for every month
    for bad in (pick(), {"kind": "dates", "dates": ["2020-01-01"]}, {"kind": "dates", "dates": ["x"]}):
        calendar(env, sid, 400, pattern=bad)
    c = calendar(env, sid, pattern=pick("05", "01", "03", "03"))
    assert c["dates"] == [f"{m}-01", f"{m}-03", f"{m}-05"]
    assert tool("ai_agents_series", series="E-commerce", month=m)["calendar"]["dates_without_post"] == c["dates"]
    assert len(plan(env, [*c["dates"], f"{m}-02"])["saved"]) == 3
    r = env.api.put(f"/ai-agents/calendars/{c['calendar_id']}", json={"time": "18:00", "pattern": pick("10", "12", "14", "20")})
    assert r.json()["moved"] == 3 and sorted(p["date"][-2:] for p in insta_posts(env, month=m)) == ["10", "12", "14"]
    series(env, "OS")
    assert len(tool("ai_agents_add_series_calendar", series="OS", month=m, dates=[f"{m}-02", f"{m}-04"])["dates"]) == 2


def test_claude_plans_waits_then_uploads_the_video(env):
    insta_live(env)
    series(env)
    m = next_ym()
    assert not plan(env, [f"{m}-01"])["saved"]  # no calendar yet
    assert len(tool("ai_agents_add_series_calendar", series="e-commerce", month=m, count=2)["dates"]) == 2
    r = plan(env, [f"{m}-01", f"{m}-02", f"{m}-09"])
    assert len(r["saved"]) == 2 and r["not_saved"][0]["date"] == f"{m}-09"
    assert not plan(env, [f"{m}-01"])["saved"]  # again: refused
    look = lambda: tool("ai_agents_series", series="E-commerce", month=m)
    assert look()["calendar"]["dates_without_post"] == [] and "not said yes" in look()["posts"][0]["next_step"] and look()["posts"][0]["link"]
    pid = r["saved"][0]["post_id"]
    assert "error" in tool("ai_agents_video_upload", post_id=pid, size_bytes=len(MP4))
    assert env.api.post("/ai-agents/plan-ok", json={"post_ids": [x["post_id"] for x in r["saved"]]}).json()["approved"] == 2
    assert look()["posts"][0]["next_step"] == "make the video"
    path = tool("ai_agents_video_upload", post_id=pid, size_bytes=len(MP4))["upload_url"].split("/api")[1]
    env.who["user"] = {"role": ""}  # no login
    assert env.api.put("/ai-agents/upload/wrong/0", content=MP4).status_code == 404
    assert env.api.put(f"{path}/0", content=b"x" * len(MP4)).status_code == 400
    assert env.api.put(f"{path}/0", content=MP4).status_code == 200 and env.api.post(f"{path}/finish").json()["saved"]
    assert env.api.put(f"{path}/0", content=MP4).status_code == 404  # works once
    env.who["user"] = BOSS
    p = next(p for p in insta_posts(env, month=m) if p["post_id"] == pid)
    assert p["video"]["status"] == "ready" and p["status"] == "draft" and "approval" in look()["posts"][0]["next_step"]


def test_changing_the_schedule_moves_what_is_left(env):
    insta_live(env)
    c, m = calendar(env, series(env), count=3), next_ym()
    plan(env, c["dates"])
    with_videos(env)
    get = lambda: sorted(insta_posts(env, month=m), key=lambda p: p["date"])
    a, b, _ = get()
    assert env.api.post("/ai-agents/posts/approve", json={"items": [{"post_id": x["post_id"], "rev": x["rev"]} for x in (a, b)]}).json()["approved"] == 2
    run(env.db.ai_posts.update_one({"post_id": a["post_id"]}, {"$set": {"status": "published"}}))
    put = lambda **kw: env.api.put(f"/ai-agents/calendars/{c['calendar_id']}", json=kw)
    r = put(time="09:00", start=f"{m}-01", pattern={"every": 5})
    assert r.status_code == 200 and r.json()["moved"] == 2
    now = get()
    assert [(p["date"][-2:], p["time"], p["status"]) for p in now] == [("01", "18:00", "published"), ("06", "09:00", "scheduled"), ("11", "09:00", "draft")]
    raw = run(env.db.ai_posts.find_one({"post_id": b["post_id"]}))
    assert raw["scheduled_at"] == raw["planned_at"]
    assert put(count=1).status_code == 400  # two posts, one date
    env.api.post("/ai-agents/posts", json={"channel": "instagram", "body": "x", "format": "reel", "planned_at": f"{m}-06T10:00:00+05:30"})
    assert put(time="10:00", start=f"{m}-01", pattern={"every": 5}).status_code == 409
    # One post alone: a new time keeps the approval, new words do not.
    p = now[1]
    edit = {"body": p["body"], "topic": p["topic"], "format": "reel", "video_script": "S", "keyword": p["keyword"], "keyword_link": p["keyword_link"], "planned_at": f"{m}-20T12:00:00+05:30"}
    e = env.api.put(f"/ai-agents/posts/{p['post_id']}", json=edit).json()
    assert (e["status"], e["date"], e["time"]) == ("scheduled", f"{m}-20", "12:00")
    assert env.api.put(f"/ai-agents/posts/{p['post_id']}", json={**edit, "keyword": "OTHER"}).json()["status"] == "draft"
    assert env.api.delete(f"/ai-agents/calendars/{c['calendar_id']}").json()["deleted_posts"] == 2
    assert a["post_id"] in [p["post_id"] for p in get()]


def test_approving_switches_the_keyword_reply_on(env):
    insta_live(env)
    c = calendar(env, series(env), count=2)
    plan(env, c["dates"], link="")
    with_videos(env)
    p, q = sorted(insta_posts(env, month=next_ym()), key=lambda p: p["date"])
    ok = lambda p: env.api.post("/ai-agents/posts/approve", json={"items": [{"post_id": p["post_id"], "rev": p["rev"]}]}).json()
    assert "link" in ok(p)["skipped"][0]["reason"]
    assert tool("ai_agents_update_post", post_id=p["post_id"], link="http://drawlead.com")["error"]
    assert tool("ai_agents_update_post", post_id=p["post_id"], link="https://drawlead.com/shop")["saved"]
    assert ok(p)["skipped"]  # changed since it was seen
    p = next(x for x in insta_posts(env) if x["post_id"] == p["post_id"])
    assert ok(p)["approved"] == 1
    f = run(env.db.ai_reply_flows.find_one({"post_id": p["post_id"]}))
    assert f["enabled"] and f["any_comment"] and f["keywords"] == ["W01"] and f["link"] == "https://drawlead.com/shop" and f["follow_first"]
    # One set up by hand stays as it is.
    assert env.api.put(f"/ai-agents/instagram/flows/{q['post_id']}", json=FLOW).status_code == 200
    tool("ai_agents_update_post", post_id=q["post_id"], link="https://drawlead.com/y")
    assert ok(next(x for x in insta_posts(env) if x["post_id"] == q["post_id"]))["approved"] == 1
    assert run(env.db.ai_reply_flows.find_one({"post_id": q["post_id"]}))["keywords"] == ["ERP"]


# ---- Email Agent

def email_env(env, emails=30, companies=2, live=True, **plan):
    """A plan, an approved template, companies, and a Gmail that keeps what it is given."""
    env.monkeypatch.setenv("EMAIL_AGENT_ADDRESS", "boss@drawlead.com")
    env.monkeypatch.setenv("EMAIL_AGENT_PASSWORD", "abcd efgh")
    env.monkeypatch.setattr(ai_email, "_mail_domain", lambda d: d != "dead.com")
    env.monkeypatch.setattr(ai_email, "_on_page", lambda url, email: "nowhere" not in url)
    env.monkeypatch.setattr(ai_email, "_working_now", lambda *a: True)
    env.monkeypatch.setattr(ai_email, "_days_left", lambda *a: 1)
    env.out, env.fail = [], None

    def smtp(msg):
        if env.fail:
            raise env.fail
        env.out.append(msg)
    env.monkeypatch.setattr(ai_email, "_smtp_send", smtp)
    env.month = ai_email._month_now()
    r = env.api.post("/ai-agents/email/plan", json={"month": env.month, "countries": ["UAE"], "industries": ["Construction"], "emails": emails, **plan})
    assert r.status_code == 200, r.text
    env.plan = env.api.get("/ai-agents/email/plan").json()["plans"][0]["plan_id"]
    approve(env)
    if live:
        assert put_mail(env, sender_name="Boss", address="1 Main Street, Chennai", live=True).status_code == 200
    if companies:
        r = tool("ai_agents_save_email_companies", plan_id=env.plan, companies=[firm(i) for i in range(companies)])
        assert len(r["saved"]) == companies, r


def firm(i=0, **extra):
    return {"company": f"Firm {i}", "website": f"https://firm{i}.com", "email": f"Info@firm{i}.com", "email_source_url": f"https://firm{i}.com/contact", "score": 90 - i,
            "score_reasons": "Fits", "facts": [{"fact": "Builds schools", "source_url": f"https://firm{i}.com"}], "opening": f"I saw that Firm {i} builds schools.",
            "contact_name": "Jane Roe", **extra}


def put_mail(env, **kw):
    return env.api.put("/ai-agents/email/settings", json=kw)


def approve(env, tid="start_construction"):
    t = next(t for t in env.api.get("/ai-agents/email/templates").json() if t["template_id"] == tid)
    assert env.api.post(f"/ai-agents/email/templates/{tid}/approve", json={"rev": t["rev"]}).status_code == 200


def mail_tick(env, n=1):
    for _ in range(n):
        run(env.db.ai_agent_settings.update_one({"key": "email"}, {"$unset": {"next_at": 1}}))
        run(ai_email.send_due())


def firms(env):
    return {p["company"]: p for p in env.api.get("/ai-agents/email/companies").json()}


def later(env, days=8):
    run(env.db.ai_prospects.update_many({"email.next_at": {"$ne": None}}, {"$set": {"email.next_at": utc(minutes=-1)}}))


def incoming(env, sender, text, ref="", subject="Re: hello", **headers):
    """One new email in our inbox."""
    from email.message import EmailMessage
    m = EmailMessage()
    m["From"], m["Subject"], m["Message-ID"] = sender, subject, f"<{abs(hash((sender, text)))}@them>"
    if ref:
        m["In-Reply-To"] = ref
    for k, v in headers.items():
        m[k.replace("_", "-")] = v
    m.set_content(text)
    uid = (run(env.db.ai_agent_settings.find_one({"key": "email"})).get("last_uid") or 0) + 1
    opened = []
    env.monkeypatch.setattr(ai_email, "_new_headers", lambda v, last: (1, {uid: m} if uid > last else {}))
    env.monkeypatch.setattr(ai_email, "_bodies", lambda uids: opened.extend(uids) or {u: m for u in uids})
    run(env.db.ai_agent_settings.update_one({"key": "email"}, {"$unset": {"read_claim": 1}}))
    run(ai_email.read_mail())
    return opened


def test_cold_email_has_name_address_optout_and_no_link(env):
    email_env(env)
    mail_tick(env)
    m = env.out[0]
    text = m.get_content()
    assert m["To"] == "info@firm0.com" and m["Subject"] == "site updates at Firm 0" and m["From"] == "Boss <boss@drawlead.com>"
    assert "Hi Jane," in text and "I saw that Firm 0 builds schools." in text and "1 Main Street, Chennai" in text and 'reply "no"' in text
    assert "http" not in text and "{" not in text and "/api/e/" in m["List-Unsubscribe"]
    p = firms(env)["Firm 0"]
    assert (p["stage"], p["email"]["state"], p["email"]["step"]) == ("Contacted", "active", 1)


def test_emails_are_spaced_and_limited(env):
    email_env(env, companies=5)
    run(ai_email.send_due())
    run(ai_email.send_due())  # the other server process, or a minute later
    assert len(env.out) == 1
    put_mail(env, daily_limit=3)
    mail_tick(env, 6)
    assert len(env.out) == 3 and len({m["To"] for m in env.out}) == 3
    assert put_mail(env, daily_limit=51).status_code == 400


def test_follow_ups_stay_in_the_conversation_and_end(env):
    email_env(env, companies=1)
    for _ in range(5):
        mail_tick(env)
        later(env)
    assert len(env.out) == 3
    assert env.out[1]["In-Reply-To"] == env.out[0]["Message-ID"] and env.out[1]["Subject"] == "Re: site updates at Firm 0"
    assert "drawlead.com/book?ref=" in env.out[2].get_content() and firms(env)["Firm 0"]["email"]["state"] == "done"


def test_target_counts_follow_ups(env):
    email_env(env, emails=6, companies=2)  # 6 emails = 2 companies with 3 emails each
    assert "all its companies" in tool("ai_agents_save_email_companies", plan_id=env.plan, companies=[firm(7)])["error"]
    p = env.api.get("/ai-agents/email/plan").json()["plans"][0]
    assert (p["companies"], p["found"], p["to_find"]) == (2, 2, 0)


def test_nothing_is_sent_without_approval_or_switch(env):
    email_env(env, live=False)
    mail_tick(env)
    assert not env.out and put_mail(env, live=True).status_code == 400  # no name and address yet
    put_mail(env, sender_name="Boss", address="1 Main Street, Chennai", live=True)
    t = next(t for t in env.api.get("/ai-agents/email/templates").json() if t["template_id"] == "start_construction")
    steps = [{**t["steps"][0], "body": "Hi {first_name}, new text"}]
    env.api.put("/ai-agents/email/templates/start_construction", json={"name": "A", "industry": "Construction", "steps": steps})
    mail_tick(env)
    assert not env.out  # the edit took the approval away
    assert env.api.post("/ai-agents/email/templates/start_construction/approve", json={"rev": t["rev"]}).status_code == 409
    approve(env)
    env.monkeypatch.setenv("AI_AGENTS_DRY_RUN", "true")
    mail_tick(env)
    assert not env.out
    env.monkeypatch.delenv("AI_AGENTS_DRY_RUN")
    mail_tick(env)
    assert len(env.out) == 1


def test_answer_stops_follow_ups_and_is_answered_in_thread(env):
    email_env(env, companies=1)
    mail_tick(env)
    opened = incoming(env, "Jane Roe <jane@firm0.com>", "Sounds good. What does it cost?\n\nOn Mon, 4 Jan 2027 Boss wrote:\n> Hi Jane", ref=env.out[0]["Message-ID"])
    assert opened and len(env.alerts) == 1
    later(env)
    mail_tick(env)
    assert len(env.out) == 1
    c = env.api.get("/ai-agents/email/replies").json()["companies"][0]
    assert c["messages"][-1]["body"] == "Sounds good. What does it cost?" and c["stage"] == "Replied"
    assert env.api.get("/ai-agents/overview").json()["email"]["replies_waiting"] == 1
    assert tool("ai_agents_email_plan")["answers_that_need_a_draft"][0]["company"] == "Firm 0"
    tool("ai_agents_save_message_draft", prospect_id=c["prospect_id"], kind="reply", body="Pick a time: {booking_link}")
    assert "ref=" in env.api.get("/ai-agents/email/replies").json()["companies"][0]["draft"] and not env.api.get("/ai-agents/overview").json()["actions"]
    url = f"/ai-agents/email/replies/{c['prospect_id']}"
    assert env.api.post(url, json={"text": "It depends."}).status_code == 200
    assert env.api.post(url, json={"text": "It depends."}).status_code == 409
    assert env.out[1]["To"] == "jane@firm0.com" and env.out[1]["In-Reply-To"].endswith("@them>") and len(env.out) == 2
    assert env.api.get("/ai-agents/email/replies").json()["companies"] == []
    env.api.post(f"{url}/booked")
    t = env.api.get("/ai-agents/email/analytics").json()
    assert t["total"] == {"companies": 1, "emails": 1, "bounced": 0, "replied": 1, "opted_out": 0, "booked": 1} and t["by"]["country"][0]["name"] == "UAE"


@pytest.mark.parametrize("text", ["No", "no thanks.", "Please remove me from your list", "Not interested\n\nSam", "STOP"])
def test_no_means_never_again(env, text):
    email_env(env, companies=1)
    mail_tick(env)
    incoming(env, "info@firm0.com", text)
    p = firms(env)["Firm 0"]
    assert p["stage"] == "Opted out"
    later(env)
    mail_tick(env)
    assert len(env.out) == 1 and env.api.post(f"/ai-agents/email/replies/{p['prospect_id']}", json={"text": "But"}).status_code == 409
    assert "opted out" in tool("ai_agents_save_email_companies", plan_id=env.plan, companies=[firm(5, email="info@firm0.com")])["not_saved"][0]["error"]


def test_a_no_inside_a_sentence_is_an_answer(env):
    email_env(env, companies=1)
    mail_tick(env)
    incoming(env, "info@firm0.com", "No problem, call me tomorrow")
    assert firms(env)["Firm 0"]["stage"] == "Replied"


def test_opt_out_link_needs_a_press(env):
    email_env(env, companies=1)
    mail_tick(env)
    path = env.out[0]["List-Unsubscribe"].split("/api")[1].split(">")[0]
    env.who["user"] = {"role": ""}
    assert env.api.get(path).status_code == 200
    env.who["user"] = BOSS
    assert firms(env)["Firm 0"]["stage"] == "Contacted"
    assert env.api.post(path).status_code == 200 and firms(env)["Firm 0"]["stage"] == "Opted out" and env.api.post("/e/x").status_code == 404


def test_other_mail_is_never_opened_and_auto_replies_are_no_answer(env):
    email_env(env, companies=1)
    mail_tick(env)
    assert incoming(env, "friend@example.com", "Dinner?") == []
    incoming(env, "info@firm0.com", "I am away", Auto_Submitted="auto-replied")
    assert firms(env)["Firm 0"]["email"]["state"] == "active"


def test_bounces_stop_everything(env):
    email_env(env, companies=4)
    mail_tick(env, 4)
    for i in range(3):
        incoming(env, "Mail Delivery <mailer-daemon@googlemail.com>", f"Address not found {env.out[i]['Message-ID']}", X_Failed_Recipients=env.out[i]["To"])
    assert [p["email"]["state"] for p in firms(env).values()].count("bounced") == 3
    s = env.api.get("/ai-agents/email/settings").json()
    assert not s["live"] and "3 of the last 4" in s["paused_reason"] and env.alerts


@pytest.mark.parametrize("error,state,again", [
    (ai_email.MailRefused("network", "down"), "ready", 1), (ai_email.MailRefused("login", "bad"), "ready", 0),
    (ai_email.MailUnclear("Timeout"), "stopped", 0), (ai_email.MailRefused("recipient", "no such user"), "bounced", 0)])
def test_gmail_trouble(env, error, state, again):
    email_env(env, companies=1)
    env.fail = error
    mail_tick(env)
    assert firms(env)["Firm 0"]["email"]["state"] == state
    env.fail = None
    mail_tick(env)
    assert len(env.out) == again


def test_restart_while_sending_an_email(env):
    email_env(env, companies=1)
    run(env.db.ai_prospects.update_one({}, {"$set": {"email.state": "sending", "email.claimed_at": utc(minutes=-11)}}))
    mail_tick(env, 2)
    assert not env.out and firms(env)["Firm 0"]["email"]["state"] == "stopped"


def test_company_checks(env):
    email_env(env, companies=0)
    save("https://known.com")
    r = tool("ai_agents_save_email_companies", plan_id=env.plan, companies=[
        firm(1, email_source_url="https://nowhere.com"), firm(2, email="x@dead.com"), firm(3, email="jane"), firm(4, opening="See https://evil.example"),
        firm(5, website="https://known.com"), firm(6, email_source_url="")])
    assert [(s["company"], s["state"]) for s in r["saved"]] == [("Firm 1", "check"), ("Firm 5", "ready")] and len(r["not_saved"]) == 4
    known = firms(env)
    mail_tick(env, 3)
    assert [m["To"] for m in env.out] == ["info@firm5.com"]  # the unconfirmed one waits
    pid = known["Firm 1"]["prospect_id"]
    assert env.api.get(f"/ai-agents/email/companies/{pid}/preview").json()["approved"]
    assert env.api.post(f"/ai-agents/email/companies/{pid}/use").json()["state"] == "ready"
    mail_tick(env)
    assert len(env.out) == 2


def test_addresses_from_contact_tools(env):
    email_env(env, companies=0)
    found = {"email_source_url": "", "email_tool": "hunter"}
    r = tool("ai_agents_save_email_companies", plan_id=env.plan, companies=[
        firm(1, **found, email_verified=True), firm(2, **found), firm(3, **found, email_verified=True, email="sam@other.com"),
        firm(4, **{**found, "email_tool": "guess"}, email_verified=True)])
    assert [s["state"] for s in r["saved"]] == ["ready", "check", "check"] and len(r["not_saved"]) == 1
    assert firms(env)["Firm 1"]["email"]["tool"] == "Hunter"


def test_deleted_company_is_not_written_to_again(env):
    email_env(env, companies=1)
    mail_tick(env)
    env.api.delete(f"/ai-agents/prospects/{firms(env)['Firm 0']['prospect_id']}")
    r = tool("ai_agents_save_email_companies", plan_id=env.plan, companies=[firm(0, email="other@firm0.com")])
    mail_tick(env)
    assert r["saved"] and len(env.out) == 1


def test_plan_split_and_two_versions(env):
    email_env(env, companies=0)
    env.api.post("/ai-agents/email/plan", json={"month": env.month, "countries": ["UAE", "India"], "industries": ["Construction"], "emails": 30})
    plans = {p["country"]: p["plan_id"] for p in env.api.get("/ai-agents/email/plan").json()["plans"]}
    for n, pid in enumerate(plans.values()):
        tool("ai_agents_save_email_companies", plan_id=pid, companies=[firm(n * 10 + i) for i in range(2)])
    save_template = next(x["handler"] for x in ai_email.EMAIL_TOOLS if x["name"] == "ai_agents_save_email_template")
    tid = run(save_template({"_actor": BOSS, "name": "B", "industry": "Construction", "steps": [{"subject": "b", "body": "Hi {first_name}"}]}))["template_id"]
    approve(env, tid)
    mail_tick(env, 4)
    assert len(env.out) == 4 and sorted(m["Subject"] == "b" for m in env.out) == [False, False, True, True]
    assert {r["name"]: r["companies"] for r in env.api.get("/ai-agents/email/analytics").json()["by"]["country"]} == {"UAE": 2, "India": 2}


@pytest.mark.parametrize("steps", [[], [{"subject": "", "body": "x"}], [{"subject": "a", "body": "http://x.com"}], [{"subject": "a", "body": "{price}"}],
                                   [{"subject": "a", "body": "x"}, {"body": "y", "wait_days": 1}], [{"subject": "a", "body": "x"}] * 4])
def test_bad_templates_are_refused(env, steps):
    assert env.api.post("/ai-agents/email/templates", json={"name": "T", "steps": steps}).status_code == 400


def test_email_agent_is_super_admin_only(env):
    env.who["user"] = {**BOSS, "role": "admin"}
    for path in ("plan", "companies", "templates", "replies", "settings", "analytics"):
        assert env.api.get(f"/ai-agents/email/{path}").status_code == 403
    assert put_mail(env, live=True).status_code == 403 and "Super Admin" in tool("ai_agents_email_plan", user=env.who["user"])["error"]


def test_hidden_addresses_and_quotes():
    code = "2a" + "".join(f"{ord(c) ^ 0x2a:02x}" for c in "info@a.com")
    assert ai_email._cf_emails(f'<a data-cfemail="{code}">') == "info@a.com"
    assert ai_email._new_text("Yes\n\n-----Original Message-----\nold") == "Yes" and ai_email._first_name("Dr. Jane Roe") == "Dr. Jane Roe"


def test_inbox_answer_format():
    class Box:
        def uid(self, *a):
            return "OK", [(b"1 (UID 23 BODY[HEADER] {20}", b"From: a@b.com\r\nSubject: Hi\r\n\r\n"), b")", (b"2 (UID 24 BODY[HEADER] {9}", b"From: c@d.com\r\n\r\n"), b")"]
    got = ai_email._fetch(Box(), [23, 24], "BODY.PEEK[HEADER]")
    assert got[23]["Subject"] == "Hi" and got[24]["From"] == "c@d.com"


@pytest.mark.parametrize("full,short", [
    ("Platinum House Contracting LLC", "Platinum House Contracting"), ("Richmond General Contracting L.L.C.", "Richmond General Contracting"),
    ("Al Ahd General Contracting & Maintenance LLC (AGCM)", "Al Ahd General Contracting & Maintenance"), ("Lim Steel Pte. Ltd.", "Lim Steel"),
    ("Morals General Contracting", "Morals General Contracting"), ("Costco", "Costco"), ("(LLC)", "(LLC)")])
def test_company_name_in_an_email(full, short):
    assert ai_email._short_name(full) == short


def test_series_reels_keep_their_own_two_approvals(env):
    insta_live(env)
    p = reel_plan(env)
    run(env.db.ai_posts.update_one({"post_id": p["post_id"]}, {"$set": {"series_id": "series_x", "plan": "ok"}}))
    r = approve_plan(env, p)
    assert r["approved"] == 0 and r["skipped"][0]["reason"] == "Add the video first"
    assert tool("ai_agents_next_reel")["reel"] is None
    assert env.api.post(f"/ai-agents/posts/{p['post_id']}/change", json={"text": "x"}).status_code == 400
    env.api.put(f"/ai-agents/posts/{p['post_id']}", json={"body": "x", "video_id": upload_video(env)})
    assert reel_now(env, p)["status"] == "draft"
    assert approve_plan(env, reel_now(env, p)) == {"approved": 1, "making": 0, "skipped": []}


def test_reel_prompt_and_kit_belong_to_the_series(env):
    insta_live(env)
    data = b"PK\x03\x04" + b"k" * 50
    up = lambda d: (m := env.api.post("/ai-agents/media", json={"name": "kit.zip", "size": len(d), "kind": "kit"}).json()["media_id"], env.api.put(f"/ai-agents/media/{m}/0", content=d).status_code)
    assert up(MP4[:50])[1] == 400
    kit, _ = up(data)
    body = {"name": "E-commerce", "reply": REPLY, "reel_prompt": " My recipe ", "reel_kit": kit}
    assert env.api.post("/ai-agents/series", json=body).status_code == 400  # not finished
    env.api.post(f"/ai-agents/media/{kit}/finish")
    assert env.api.post("/ai-agents/series", json={**body, "reel_prompt": "x" * 60001}).status_code == 400
    s = env.api.post("/ai-agents/series", json=body).json()
    assert (s["reel_prompt"], s["reel_kit"]) == ("My recipe", kit)
    other = env.api.post("/ai-agents/series", json={"name": "OS", "reply": REPLY, "time": "10:00"}).json()
    assert env.api.post("/ai-agents/posts", json={"channel": "instagram", "format": "reel", "body": "x", "video_id": kit}).status_code == 400
    run(env.db.ai_media.update_many({}, {"$set": {"created_at": utc(days=-9)}}))
    run(ai_instagram.clean_up())  # a kit in use is kept
    m = next_ym()
    for x in (s, other):
        assert env.api.post(f"/ai-agents/series/{x['series_id']}/calendars", json={"month": m, "count": 1}).status_code == 200
        saved = tool("ai_agents_save_posts", channel="instagram", series=x["name"], posts=[{"date": f"{m}-01", "title": "Rice", "body": "Comment RICE", "format": "reel", "keyword": "RICE", "video_script": "Hook"}])
        assert "error" not in saved, saved
    look = lambda name, **kw: tool("ai_agents_series", series=name, month=m, **kw)
    assert "reel_prompt" not in look("E-commerce")  # not before the owner says yes
    ids = [p["post_id"] for p in insta_posts(env, month=m)]
    env.api.post("/ai-agents/plan-ok", json={"post_ids": ids})
    got = look("E-commerce")
    assert got["posts"][0]["next_step"] == "make the video" and got["reel_prompt"] == "My recipe"
    assert look("E-commerce", have_prompt=True)["reel_prompt"] == "The same as before."
    r = env.api.get(got["reel_kit"].removeprefix("https://os.drawlead.com/api"))
    assert r.content == data and r.headers["content-type"] == "application/zip"
    assert look("OS")["reel_prompt"].startswith("Not set") and look("OS")["reel_kit"].startswith("Not saved")

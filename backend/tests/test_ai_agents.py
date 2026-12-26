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
import ai_comments
import ai_engine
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
        await db.users.insert_one(dict(BOSS))
    run(seed())
    app = FastAPI()
    app.include_router(agents.ai_agents_router)
    app.include_router(ai_comments.ai_comments_router)
    ai_engine.init_ai_engine(db)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.delenv("AI_AGENTS_MODEL", raising=False)
    return SimpleNamespace(db=db, api=TestClient(app), who=who, alerts=alerts, monkeypatch=monkeypatch)


def tool(name, user=BOSS, **args):
    handler = next(t["handler"] for t in agents.AGENT_TOOLS + ai_comments.COMMENT_TOOLS if t["name"] == name)
    return run(handler({**args, "_actor": user}))


def save(website="https://acme.com", **extra):
    return tool("ai_agents_save_prospect", **{
        "company": "Acme", "website": website, "country": "US", "score": 80, "score_reasons": "Fits", "facts": FACT, **extra})


def go_live(env, days=60):
    run(env.db.linkedin_oauth_tokens.insert_one({
        "user_id": "u1", "is_active": True, "token_expiry": utc(days=days), "access_token": "t", "linkedin_member_urn": "urn:li:person:x"}))
    assert env.api.put("/ai-agents/settings", json={"live_posting": True}).status_code == 200


def due_post(env, body="Hello", **extra):
    p = env.api.post("/ai-agents/posts", json={"body": body, **extra}).json()
    r = env.api.post(f"/ai-agents/posts/{p['post_id']}/schedule", json={"scheduled_at": utc(seconds=-5).isoformat(), "rev": p["rev"]})
    assert r.status_code == 200, r.text
    return p["post_id"]


def post_status(env, pid):
    return next(p for p in env.api.get("/ai-agents/posts").json() if p["post_id"] == pid)["status"]


def fake_publish(env, error=None):
    calls = []

    async def publish(user_id, text, link=None, media=None):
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


def test_at_most_five_posts_a_day(env):
    r = tool("ai_agents_save_posts", posts=[cal_post(1, f"{h:02d}:00") for h in range(8, 14)])
    assert len(r["saved"]) == 5 and len(r["not_saved"]) == 1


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
    env.api.put("/ai-agents/settings", json={"live_posting": True})
    tool("ai_agents_save_posts", posts=[cal_post(1)])
    p = month_posts(env)[0]
    assert env.api.post("/ai-agents/posts/approve", json={"items": [{"post_id": p["post_id"], "rev": p["rev"]}]}).status_code == 400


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
    assert env.api.put("/ai-agents/settings", json={"post_times": ["18:00", "09:00", "09:00"]}).json()["post_times"] == ["09:00", "18:00"]
    assert len(tool("ai_agents_calendar", month=next_month())["open_slots"]) >= 56
    for bad in ([], ["25:00"], ["9"], [f"{h}:00" for h in range(10, 16)]):
        assert env.api.put("/ai-agents/settings", json={"post_times": bad}).status_code == 400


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
                                   content=[SimpleNamespace(type="text", text=json.dumps({"comments": comments}))])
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
    assert env.api.get("/ai-agents/overview").json()["comments_waiting"] == 2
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

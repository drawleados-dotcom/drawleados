"""Website Insights connection. Runs without a server, MongoDB or the website:
    pip install mongomock-motor && pytest tests/test_website_insights.py
"""
import asyncio
import os
import sys

import httpx
import pytest

pytest.importorskip("mongomock_motor")
from fastapi import FastAPI
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import insights_routes as ins

GOOD = "dl_live_" + "a" * 44 + "1234"
URL = "/website-insights/connection"


@pytest.fixture
def env(monkeypatch):
    monkeypatch.delenv("DRAWLEAD_INSIGHTS_KEY", raising=False)
    monkeypatch.delenv("DRAWLEAD_INSIGHTS_API", raising=False)
    db = AsyncMongoMockClient()["test"]
    ins.init_insights_db(db)

    async def seed():
        for uid, role in (("boss", "super_admin"), ("adm", "admin")):
            await db.users.insert_one({"user_id": uid, "role": role})
            await db.user_sessions.insert_one({"session_token": uid, "user_id": uid, "expires_at": "2999-01-01T00:00:00+00:00"})
        await db.user_sessions.insert_one({"session_token": "old", "user_id": "boss", "expires_at": "2020-01-01T00:00:00+00:00"})
    asyncio.run(seed())

    seen = []

    def website(req):
        seen.append(req)
        if req.headers["authorization"] == f"Bearer {GOOD}":
            return httpx.Response(200, json={"ok": True, "site": "drawlead.com", "key_name": "Drawlead OS", "scopes": ["insights:read"]})
        return httpx.Response(401, json={"error": {"code": "invalid_key", "message": "This API key is not valid.", "field": None}})

    real = httpx.AsyncClient
    state = {"handler": website}
    monkeypatch.setattr(ins.httpx, "AsyncClient", lambda **k: real(transport=httpx.MockTransport(lambda r: state["handler"](r)), **k))
    app = FastAPI()
    app.include_router(ins.insights_router)

    def client(token="boss"):
        return TestClient(app, headers={"Authorization": f"Bearer {token}"} if token else {})
    return client, db, seen, state


def test_connect_test_disconnect(env):
    client, db, seen, _ = env
    c = client()
    assert c.get(URL).json()["connected"] is False
    assert c.post(URL + "/test").status_code == 400
    r = c.put(URL, json={"api_key": f"  {GOOD}\n"})
    assert r.status_code == 200 and r.json()["key_name"] == "Drawlead OS" and r.json()["source"] == "app"
    assert str(seen[0].url) == "https://drawlead.com/api/v1/ping"
    for res in (r, c.get(URL), c.post(URL + "/test")):
        assert res.status_code == 200 and GOOD not in res.text and res.json()["key_hint"].endswith("1234")
    assert asyncio.run(db.system_settings.find_one({"key": "website_insights"}))["api_key"] == GOOD
    assert c.delete(URL).json()["connected"] is False


def test_bad_key_is_not_saved_and_keeps_the_old_one(env):
    client, _, seen, _ = env
    c = client()
    c.put(URL, json={"api_key": GOOD})
    n = len(seen)
    assert c.put(URL, json={"api_key": "sk-something-else"}).status_code == 400
    assert len(seen) == n  # a key of another service is never sent to the website
    r = c.put(URL, json={"api_key": "dl_live_" + "b" * 48})
    assert r.status_code == 400 and r.json()["detail"] == "This API key is not valid."  # not 401: that would log the user out
    assert c.get(URL).json()["key_hint"].endswith("1234")


def test_only_super_admin(env):
    client, *_ = env
    for token, code in ((None, 401), ("nobody", 401), ("old", 401), ("adm", 403)):
        c = client(token)
        assert [c.get(URL).status_code, c.put(URL, json={"api_key": GOOD}).status_code,
                c.post(URL + "/test").status_code, c.delete(URL).status_code] == [code] * 4


def test_env_key_and_site_down(env, monkeypatch):
    client, _, _, state = env
    monkeypatch.setenv("DRAWLEAD_INSIGHTS_KEY", GOOD)
    c = client()
    assert c.get(URL).json()["source"] == "env"

    def down(req):
        raise httpx.ConnectError("down")
    state["handler"] = down
    assert c.post(URL + "/test").status_code == 502
    state["handler"] = lambda r: httpx.Response(200, text="<html>")
    assert c.post(URL + "/test").status_code == 502

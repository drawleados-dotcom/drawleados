"""Social Media Agent projects: who may see and change what.
    pip install mongomock-motor && pytest tests/test_ai_projects.py
"""
import re
from datetime import datetime, timedelta
from urllib.parse import parse_qs, urlparse

import pytest

from test_ai_agents import BOSS, env, run, utc  # noqa: F401  (env is a fixture)
from test_ai_youtube import MP4, tube  # noqa: F401
import ai_agents_routes as agents
import ai_instagram as insta
import ai_projects
import ai_series
import linkedin_routes

RAVI = {"user_id": "u2", "name": "Ravi", "role": "employee", "is_active": True}
MEENA = {"user_id": "u3", "name": "Meena", "role": "admin", "is_active": True}
SLIDE = [{"heading": "Hi", "text": "", "points": []}]


def month_of(when):
    return when.astimezone(agents.IST).strftime("%Y-%m")


# The middle of next month: far from every edge.
WHEN = (datetime.now(agents.IST).replace(day=1, hour=12, minute=0, second=0, microsecond=0) + timedelta(days=32)).replace(day=15)
MONTH = month_of(WHEN)


@pytest.fixture
def two(tube, monkeypatch):  # noqa: F811
    """Two companies. Ravi works on the first one only."""
    env = tube  # noqa: F811
    env.api.app.include_router(ai_projects.ai_projects_router)
    monkeypatch.setattr(insta, "APP_ID", "a")
    monkeypatch.setattr(insta, "APP_SECRET", "b")
    monkeypatch.setattr(insta, "CONFIG_ID", "c")

    async def seed():
        await env.db.users.insert_many([dict(RAVI), dict(MEENA), {"user_id": "c1", "name": "Client", "role": "client", "is_active": True}, {"user_id": "x", "name": "Gone", "role": "employee", "is_active": False}])
        for n, (ig, name) in enumerate((("ig1", "drawlead"), ("ig2", "vinoth_insights"))):
            await env.db.instagram_accounts.insert_one({
                "user_id": "u1", "ig_id": ig, "username": name, "is_active": True, "access_token": "t", "token_expiry": utc(days=90), "added_at": utc(seconds=n), **agents.IG_DEFAULTS})
            await env.db.youtube_channels.insert_one({
                "user_id": "u1", "channel_id": f"UC{n + 1}", "title": f"Channel {n + 1}", "is_active": True, "status": "connected", "refresh_token": "x", "live_posting": False,
                "ig_id": ig, "category": "28", "short_line": "Link in bio", "default_link": "", "added_at": utc(seconds=n)})
        for n, (li, name) in enumerate((("a", "Drawlead Boss"), ("b", "Vinoth"))):
            await env.db.linkedin_oauth_tokens.insert_one({
                "user_id": "u1", "linkedin_member_urn": f"urn:li:person:{li}", "li_id": f"li_{li}", "linkedin_name": name, "is_active": True, "access_token": f"t-{li}",
                "token_expiry": utc(days=50), "added_at": utc(seconds=n), "main": n == 0, **agents.DEFAULTS["linkedin"]})
        await ai_projects.start()
        await ai_projects.start()  # the second server process
    run(seed())
    env.first, env.second = [p["project_id"] for p in env.api.get("/ai-agents/social/projects").json()["projects"]]
    assert env.api.put(f"/ai-agents/social/projects/{env.first}", json={"members": ["u2", "c1", "x", "nobody"]}).status_code == 200
    for project, li in ((env.first, "li_a"), (env.second, "li_b")):
        assert env.api.put(f"/ai-agents/social/projects/{project}/accounts", json={"kind": "linkedin", "account_id": li, "inside": True}).status_code == 200
    return env


def as_(env, user, project=None):  # noqa: F811
    env.who["user"] = user
    env.api.headers.pop("X-Social-Project", None)
    if project:
        env.api.headers["X-Social-Project"] = project


def post(env, account, **extra):  # noqa: F811
    r = env.api.post("/ai-agents/posts", json={"channel": "instagram", "account": account, "body": "Hello", "topic": account, "format": "image", "slides": SLIDE, "planned_at": WHEN.isoformat(), **extra})
    assert r.status_code == 200, r.text
    return r.json()


def video(env, kind="video"):  # noqa: F811
    data = MP4 + b"v" * 50
    m = env.api.post("/ai-agents/media", json={"name": "a.mp4", "size": len(data), "kind": kind}).json()
    assert env.api.put(f"/ai-agents/media/{m['media_id']}/0", content=data).status_code == 200
    assert env.api.post(f"/ai-agents/media/{m['media_id']}/finish").status_code == 200
    return m["media_id"]


# ---- the first projects

def test_each_connected_account_gets_a_project_once(two):
    rows = two.api.get("/ai-agents/social/projects").json()["projects"]
    assert [p["name"] for p in rows] == ["Drawlead", "Vinoth Insights"]
    docs = run(two.db.social_projects.find({}).to_list(9))
    assert [(d["ig_ids"], d["yt_ids"]) for d in docs] == [(["ig1"], ["UC1"]), (["ig2"], ["UC2"])]
    assert docs[0]["members"] == ["u2"]  # no client login, nobody who left


# ---- who gets in

def private_routes(env):  # noqa: F811
    """Every route behind the login, with made-up ids."""
    for path, methods in env.api.app.openapi()["paths"].items():
        if not re.match(r"/(ai-agents|oauth)/", path) or re.search(r"/public/|/reel-upload/|/upload/|/callback|/social/|/email", path):
            continue
        for method in methods:
            yield method.upper(), re.sub(r"\{(n|index|at)\}", "0", re.sub(r"\{(?!n\}|index\}|at\})\w+\}", "zz", path))


BODY = {"body": "x", "text": "x", "name": "x", "size": 1, "items": [], "post_ids": [], "scheduled_at": utc(days=1).isoformat(), "rev": "x", "is_live": True, "locked": True,
        "company": "x", "website": "x.com", "kind": "message", "status": "ignored", "keywords": ["x"], "replies": ["x"], "message": "x", "enabled": False}


def call(env, method, path):  # noqa: F811
    return env.api.request(method, path, json=None if method == "GET" else BODY, params={"month": MONTH, "channel": "instagram"})


@pytest.mark.parametrize("user", [RAVI, MEENA, {**BOSS, "is_active": False}])
def test_without_a_project_everything_stays_super_admin_only(two, user):
    as_(two, user)
    routes = list(private_routes(two))
    assert len(routes) > 50
    let_in = [(m, p) for m, p in routes if call(two, m, p).status_code not in (403, 422)]
    assert not let_in


def test_a_stranger_can_not_open_a_project(two):
    for user, project in ((RAVI, two.second), (MEENA, two.first), (RAVI, "nonsense"), ({**RAVI, "is_active": False}, two.first)):
        as_(two, user, project)
        let_in = [(m, p) for m, p in private_routes(two) if call(two, m, p).status_code not in (403, 404, 422)]
        assert not let_in
        assert two.api.get(f"/ai-agents/social/projects/{project}").status_code in (403, 404)


def test_the_team_gets_only_the_posting_parts(two):
    as_(two, RAVI, two.first)
    for method, path in private_routes(two):
        if re.search(r"/(prospects|settings|overview)|oauth|channels/zz$|(instagram|linkedin)/accounts", path) and "playlists" not in path:
            assert call(two, method, path).status_code in (403, 422), (method, path)
    for body in ({"live_posting": True}, {"content_plan": "x"}):
        assert two.api.put("/ai-agents/instagram/accounts/ig1", json=body).status_code == 403
        assert two.api.put("/ai-agents/youtube/channels/UC1", json=body).status_code == 403
        assert two.api.put("/ai-agents/linkedin/accounts/li_a", json=body).status_code == 403
    for path in ("/oauth/instagram/connect", "/oauth/youtube/connect"):
        assert two.api.get(path).status_code == 403
    assert two.api.post("/oauth/instagram/disconnect?account=ig1").status_code == 403
    assert two.api.post("/oauth/youtube/disconnect?channel=UC1").status_code == 403


def test_the_team_can_not_manage_projects(two):
    as_(two, RAVI, two.first)
    base = f"/ai-agents/social/projects/{two.first}"
    assert two.api.post("/ai-agents/social/projects", json={"name": "Mine"}).status_code == 403
    assert two.api.put(base, json={"members": ["u2", "u3"]}).status_code == 403
    assert two.api.delete(base).status_code == 403
    assert two.api.get("/ai-agents/social/people").status_code == 403
    assert two.api.get(f"{base}/accounts").status_code == 403
    assert two.api.put(f"{base}/accounts", json={"kind": "instagram", "account_id": "ig2", "inside": True}).status_code == 403
    assert two.api.get("/ai-agents/social/access").json() == {"can_manage": False, "projects": 1}
    seen = two.api.get("/ai-agents/social/projects").json()
    assert [p["project_id"] for p in seen["projects"]] == [two.first] and not seen["can_manage"]
    one = two.api.get(base).json()
    assert "members" not in one and [a["ig_id"] for a in one["instagram_accounts"]] == ["ig1"]
    as_(two, MEENA)
    assert two.api.get("/ai-agents/social/access").json() == {"can_manage": False, "projects": 0}


# ---- working inside

def test_a_team_member_writes_and_schedules(two):
    as_(two, RAVI, two.first)
    p = post(two, "ig1")
    r = two.api.post("/ai-agents/posts/approve", json={"items": [{"post_id": p["post_id"], "rev": p["rev"]}]}).json()
    assert r["approved"] == 1, r
    doc = run(two.db.ai_posts.find_one({"post_id": p["post_id"]}))
    # The account is the owner's, the name is Ravi's.
    assert (doc["status"], doc["owner_id"], doc["approved_by"], doc["created_by"]) == ("scheduled", "u1", "Ravi", "Ravi")
    as_(two, BOSS)
    assert [x["post_id"] for x in two.api.get("/ai-agents/posts", params={"channel": "instagram", "account": "ig1", "month": MONTH}).json()] == [p["post_id"]]


def test_a_post_the_team_approved_really_goes_out(two, monkeypatch):
    sent = []

    async def publish(user_id, post):
        sent.append((user_id, post["ig_id"]))
        return {"instagram_media_id": "m", "permalink": ""}
    monkeypatch.setattr(insta, "publish_instagram_post", publish)
    run(two.db.instagram_accounts.update_one({"ig_id": "ig1"}, {"$set": {"live_posting": True}}))
    as_(two, RAVI, two.first)
    p = post(two, "ig1")
    assert two.api.post(f"/ai-agents/posts/{p['post_id']}/schedule", json={"scheduled_at": utc(seconds=-5).isoformat(), "rev": p["rev"]}).status_code == 200
    run(agents.publish_due_posts("instagram"))
    assert sent == [("u1", "ig1")]
    assert run(two.db.ai_posts.find_one({"post_id": p["post_id"]}))["status"] == "published"


def test_nothing_of_another_project_can_be_read_or_changed(two):
    as_(two, BOSS)
    p = post(two, "ig2", format="image")
    reel = post(two, "ig2", format="reel", slides=[], video_id=video(two))
    series = two.api.post("/ai-agents/series", json={"account": "ig2", "name": "Secret", "format": "image"}).json()
    cal = two.api.post(f"/ai-agents/series/{series['series_id']}/calendars", json={"month": MONTH}).json()
    yt = two.api.post("/ai-agents/youtube/posts", json={"kind": "short", "channel": "UC2", "title": "Secret", "planned_at": WHEN.isoformat(), "media_id": video(two)}).json()
    run(two.db.ai_posts.update_one({"post_id": reel["post_id"]}, {"$set": {"plan": "waiting"}}))
    run(two.db.ai_instagram_comments.insert_many([
        {"comment_id": "c2", "post_id": p["post_id"], "ig_id": "ig2", "text": "Secret", "username": "x", "status": "waiting", "auto": "failed", "at": utc()}]))
    run(two.db.ai_auto_replies.insert_one({"post_id": p["post_id"], "ig_id": "ig2", "comment_id": "c2", "username": "x", "message": "failed", "at": utc()}))

    async def everything():
        return {c: await two.db[c].find({}).sort("_id", 1).to_list(999) for c in ("ai_posts", "ai_series", "ai_series_calendars", "youtube_posts", "ai_instagram_comments", "ai_reply_flows", "ai_auto_replies", "ai_public_links")}
    before = run(everything())

    as_(two, RAVI, two.first)
    ids = {"/posts/zz": p["post_id"], "series/zz": series["series_id"], "calendars/zz": cal["calendar_id"], "youtube/posts/zz": yt["yt_id"], "comments/zz": "c2", "flows/zz": p["post_id"], "accounts/zz": "ig2", "channels/zz": "UC2"}
    full = {**BODY, "format": "image", "slides": SLIDE, "channel": "instagram", "account": "ig1", "month": MONTH, "title": "x", "planned_at": WHEN.isoformat(), "pattern": {"kind": "every", "every": 1}, "link": "", "follow_first": False, "size": 60}
    tried = 0
    for method, path in private_routes(two):
        if "zz" not in path or "/media/" in path:
            continue
        for part in sorted(ids, key=len, reverse=True):
            if part in path:
                real = path.replace(part, part[:-2] + ids[part])
                break
        else:
            assert "prospects" in path or "analytics/zz/review" in path or "linkedin/accounts" in path, path
            continue
        body = None if method == "GET" else {k: v for k, v in full.items() if not ("youtube" in path and k == "kind")} | ({"kind": "short"} if "youtube" in path else {})
        r = two.api.request(method, real, json=body)
        assert r.status_code in ((409,) if real.endswith("/c2/retry") else (403, 404)), (method, real, r.status_code, r.text[:200])
        tried += 1
    assert tried > 30, tried
    for pid, rev in ((p["post_id"], p["rev"]), (reel["post_id"], reel["rev"])):
        assert two.api.post("/ai-agents/posts/approve", json={"items": [{"post_id": pid, "rev": rev}]}).json()["approved"] == 0
        assert two.api.post("/ai-agents/posts/delete", json={"post_ids": [pid]}).json() == {"deleted": 0}
        assert two.api.post("/ai-agents/plan-ok", json={"post_ids": [pid]}).json() == {"approved": 0}
    assert two.api.post("/ai-agents/youtube/approve", json={"items": [{"yt_id": yt["yt_id"], "rev": yt["rev"]}]}).json()["approved"] == 0
    assert run(everything()) == before

    # Lists, with the other account named and with none named
    for account in ("ig2", "vinoth_insights"):
        assert two.api.get("/ai-agents/posts", params={"channel": "instagram", "account": account}).status_code == 404
        assert two.api.get("/ai-agents/series", params={"account": account}).status_code == 404
        assert two.api.get("/ai-agents/instagram/comments", params={"account": account}).status_code == 404
        assert two.api.get("/ai-agents/instagram/flows", params={"account": account}).status_code == 404
    assert two.api.get("/ai-agents/youtube/posts", params={"channel": "UC2", "month": MONTH}).status_code == 404
    assert two.api.get("/ai-agents/posts", params={"channel": "instagram"}).json() == []
    assert two.api.get("/ai-agents/posts").json() == []  # LinkedIn
    assert two.api.get("/ai-agents/instagram/comments", params={"show": "all"}).json()["comments"] == []
    assert two.api.get("/ai-agents/instagram/flows").json()["posts"] == []
    assert two.api.get("/ai-agents/series").json()["series"] == []
    assert [c["channel_id"] for c in two.api.get("/ai-agents/youtube").json()["channels"]] == ["UC1"]
    assert [a["ig_id"] for a in two.api.get("/ai-agents/youtube").json()["instagram_accounts"]] == ["ig1"]


def test_an_empty_project_shows_nothing_and_leaves_nothing_behind(two):
    pid = two.api.post("/ai-agents/social/projects", json={"name": "Urban Space"}).json()["project_id"]
    post(two, "ig1")
    as_(two, BOSS, pid)
    assert two.api.get(f"/ai-agents/social/projects/{pid}").json()["all"]["total"] == 0
    assert two.api.get("/ai-agents/posts?channel=instagram").json() == []
    for path in ("/ai-agents/series", "/ai-agents/instagram/comments", "/ai-agents/instagram/flows", f"/ai-agents/youtube/posts?month={MONTH}"):
        assert two.api.get(path).status_code == 409, path
    n = run(two.db.ai_posts.count_documents({}))
    assert two.api.post("/ai-agents/posts", json={"channel": "instagram", "body": "x", "format": "image", "slides": SLIDE}).status_code == 409
    assert run(two.db.ai_posts.count_documents({})) == n


def test_leaving_the_team_ends_the_access(two):
    as_(two, RAVI, two.first)
    assert two.api.get("/ai-agents/posts?channel=instagram").status_code == 200
    as_(two, BOSS)
    two.api.put(f"/ai-agents/social/projects/{two.first}", json={"members": []})
    as_(two, RAVI, two.first)
    assert two.api.get("/ai-agents/posts?channel=instagram").status_code == 404


# ---- accounts

def test_an_account_is_in_one_project_only(two):
    url = "/ai-agents/social/projects/{}/accounts"
    move = {"kind": "instagram", "account_id": "ig2"}
    assert two.api.put(url.format(two.first), json={**move, "inside": True}).status_code == 409
    assert two.api.put(url.format(two.second), json={**move, "inside": False}).status_code == 200
    assert two.api.put(url.format(two.first), json={**move, "inside": True}).status_code == 200
    rows = {r["account_id"]: r["project"]["name"] for r in two.api.get(url.format(two.first)).json()}
    assert rows == {"ig1": "Drawlead", "ig2": "Drawlead", "UC1": "Drawlead", "UC2": "Vinoth Insights", "li_a": "Drawlead", "li_b": "Vinoth Insights"}
    assert two.api.put(url.format(two.first), json={"kind": "instagram", "account_id": "made-up", "inside": True}).status_code == 404


def test_connecting_inside_a_project_adds_only_new_accounts(two, monkeypatch):
    pid = two.api.post("/ai-agents/social/projects", json={"name": "Urban Space"}).json()["project_id"]
    monkeypatch.setattr(insta, "_sign_in", lambda code: {"accounts": [{"ig_id": i, "username": i} for i in ("ig1", "ig2", "ig3")], "permissions": [], "access_token": "t2", "token_expiry": utc(days=60)})
    as_(two, BOSS, pid)
    state = parse_qs(urlparse(two.api.get("/oauth/instagram/connect").json()["authorization_url"]).query)["state"][0]
    as_(two, BOSS)
    r = two.api.get("/oauth/instagram/callback", params={"code": "c", "state": state}, follow_redirects=False)
    assert f"/our-tasks?social_agent=1&social_project={pid}&tab=accounts&instagram_connected=true&account=ig3" in r.headers["location"]
    assert run(two.db.social_projects.find_one({"project_id": pid}))["ig_ids"] == ["ig3"]
    assert run(two.db.social_projects.find_one({"project_id": two.first}))["ig_ids"] == ["ig1"]
    r = two.api.get("/oauth/instagram/callback", params={"error": "denied"}, follow_redirects=False)
    assert "/my-ai-agents?instagram_error=denied" in r.headers["location"]


def test_connecting_a_channel_that_has_a_project_does_not_move_it(two):
    as_(two, BOSS, two.second)
    state = parse_qs(urlparse(two.api.get("/oauth/youtube/connect").json()["authorization_url"]).query)["state"][0]
    r = two.api.get("/oauth/youtube/callback", params={"code": "c", "state": state}, follow_redirects=False)
    assert f"social_project={two.second}&tab=accounts&youtube_connected=true" in r.headers["location"]
    assert run(two.db.social_projects.find_one({"project_id": two.second}))["yt_ids"] == ["UC2"]


def test_deleting_a_project_keeps_accounts_and_posts(two):
    post(two, "ig1")
    assert two.api.delete(f"/ai-agents/social/projects/{two.first}").status_code == 200
    assert run(two.db.ai_posts.count_documents({"ig_id": "ig1"})) == 1
    assert run(two.db.instagram_accounts.count_documents({"ig_id": "ig1", "is_active": True})) == 1


def test_names(two):
    assert two.api.post("/ai-agents/social/projects", json={"name": "drawlead"}).status_code == 409
    assert two.api.post("/ai-agents/social/projects", json={"name": "  "}).status_code == 400
    assert [p["user_id"] for p in two.api.get("/ai-agents/social/people").json()] == ["u3", "u2"]


# ---- the numbers

def test_every_post_is_in_one_card(two):
    def give(pid, **fields):
        run(two.db.ai_posts.update_one({"post_id": pid}, {"$set": fields}))
    reel = {"format": "reel", "slides": []}
    post(two, "ig1")                                             # picture, not approved: pending
    post(two, "ig1", **reel)                                     # no video: to create
    post(two, "ig1", **reel, video_id=video(two))                # video, not approved: pending
    give(post(two, "ig1", **reel)["post_id"], status="making")   # to create
    for status in ("scheduled", "publishing", "published", "failed", "check", "tested"):
        give(post(two, "ig1")["post_id"], status=status)
    post(two, "ig1", planned_at=None)                            # no date
    post(two, "ig2")                                             # another project
    for media in (None, video(two)):
        assert two.api.post("/ai-agents/youtube/posts", json={"channel": "UC1", "title": "x", "planned_at": WHEN.isoformat(), **({"media_id": media} if media else {})}).status_code == 200
    r = two.api.get(f"/ai-agents/social/projects/{two.first}", params={"month": MONTH}).json()
    assert r["platforms"]["instagram"] == {"total": 10, "to_create": 2, "pending": 3, "scheduled": 2, "published": 1, "problem": 2, "not_written": 0, "undated": 1}
    assert r["platforms"]["youtube"] == {"total": 2, "to_create": 1, "pending": 1, "scheduled": 0, "published": 0, "problem": 0, "not_written": 0, "undated": 0}
    for c in (r["all"], *r["platforms"].values()):
        assert c["total"] == c["to_create"] + c["pending"] + c["scheduled"] + c["published"] + c["problem"]
    assert r["all"]["total"] == 12
    listed = two.api.get("/ai-agents/social/projects", params={"month": MONTH}).json()["projects"]
    assert [p["all"]["total"] for p in listed] == [12, 1]


def test_open_dates_of_a_series_count_as_to_create(two):
    s = two.api.post("/ai-agents/series", json={"account": "ig1", "name": "S", "format": "image", "time": "12:00"}).json()
    cal = two.api.post(f"/ai-agents/series/{s['series_id']}/calendars", json={"month": MONTH, "start": f"{MONTH}-10", "count": 6}).json()
    p = post(two, "ig1")
    run(two.db.ai_posts.update_one({"post_id": p["post_id"]}, {"$set": {"series_id": s["series_id"], "calendar_id": cal["calendar_id"]}}))
    c = two.api.get(f"/ai-agents/social/projects/{two.first}", params={"month": MONTH}).json()["platforms"]["instagram"]
    assert (c["total"], c["to_create"], c["not_written"], c["pending"]) == (6, 5, 5, 1)


def test_the_project_is_forgotten_after_the_request(two):
    as_(two, BOSS, two.first)
    assert len(two.api.get("/ai-agents/youtube").json()["channels"]) == 1
    as_(two, BOSS)
    assert len(two.api.get("/ai-agents/youtube").json()["channels"]) == 2
    assert len(two.api.get("/ai-agents/overview").json()["instagram_accounts"]) == 2


# ---- LinkedIn

def li_post(env, account, **extra):  # noqa: F811
    r = env.api.post("/ai-agents/posts", json={"channel": "linkedin", "account": account, "body": "Hello", "topic": account, "planned_at": WHEN.isoformat(), **extra})
    assert r.status_code == 200, r.text
    return r.json()


def test_linkedin_of_another_project_can_not_be_read_or_changed(two):
    as_(two, BOSS)
    p = li_post(two, "li_b", format="image", slides=SLIDE)
    live = li_post(two, "li_b")
    run(two.db.ai_posts.update_one({"post_id": live["post_id"]}, {"$set": {"status": "published", "published_at": utc()}}))
    series = two.api.post("/ai-agents/series", json={"channel": "linkedin", "account": "li_b", "name": "Secret", "format": "text"}).json()
    cal = two.api.post(f"/ai-agents/series/{series['series_id']}/calendars", json={"month": MONTH, "time": "08:00"}).json()
    run(two.db.ai_comments.insert_one({"comment_id": "lc", "post_id": live["post_id"], "key": "k", "name": "Secret", "comment": "Secret", "reply": "x", "status": "waiting", "created_at": utc()}))
    today = datetime.now(agents.IST).strftime("%Y-%m-%d")
    run(two.db.ai_linkedin_days.insert_one({"ig_id": "li_b", "date": today, "impressions": 999, "updated_at": utc()}))
    run(two.db.ai_linkedin_meta.insert_one({"ig_id": "li_b", "key": "audience", "rows": [{"value": "Secret"}]}))
    run(two.db.ai_month_reviews.insert_one({"ig_id": "li_b", "month": today[:7], "summary": "Secret", "created_at": utc()}))

    async def everything():
        return {c: await two.db[c].find({}).sort("_id", 1).to_list(999) for c in ("ai_posts", "ai_series", "ai_series_calendars", "ai_comments", "ai_linkedin_days", "ai_month_reviews", "linkedin_oauth_tokens")}
    before = run(everything())
    as_(two, RAVI, two.first)
    pid, api = p["post_id"], two.api
    tries = [api.get(f"/ai-agents/posts/{pid}/slides/0"), api.put(f"/ai-agents/posts/{pid}", json={"body": "x"}), api.delete(f"/ai-agents/posts/{pid}"),
             api.post(f"/ai-agents/posts/{pid}/schedule", json={"scheduled_at": utc(days=1).isoformat(), "rev": p["rev"]}), api.post(f"/ai-agents/posts/{pid}/unschedule"),
             api.get(f"/ai-agents/posts/{live['post_id']}/comments"), api.post(f"/ai-agents/posts/{live['post_id']}/comments", json={"text": "x"}), api.put("/ai-agents/comments/lc", json={"status": "ignored"}),
             api.put(f"/ai-agents/posts/{live['post_id']}/numbers", json={"impressions": 1}), api.post("/ai-agents/posts", json={"channel": "linkedin", "account": "li_b", "body": "x"}),
             api.get("/ai-agents/posts", params={"account": "li_b"}), api.get("/ai-agents/series", params={"channel": "linkedin", "account": "li_b"}),
             api.post(f"/ai-agents/series/{series['series_id']}/lock", json={"locked": False}), api.put(f"/ai-agents/calendars/{cal['calendar_id']}", json={"month": MONTH}), api.delete(f"/ai-agents/calendars/{cal['calendar_id']}"),
             api.get("/ai-agents/analytics", params={"start": MONTH, "end": MONTH, "account": "li_b"}), api.post(f"/ai-agents/analytics/{MONTH}/review?account=li_b"),
             api.post("/ai-agents/analytics/import?account=li_b", files={"file": ("x.xlsx", b"x")})]
    assert [r.status_code for r in tries] == [404] * len(tries)
    assert api.post("/ai-agents/posts/approve", json={"items": [{"post_id": pid, "rev": p["rev"]}]}).json()["approved"] == 0
    assert api.post("/ai-agents/posts/delete", json={"post_ids": [pid]}).json() == {"deleted": 0}
    assert run(everything()) == before
    seen = api.get("/ai-agents/analytics", params={"start": today[:7], "end": today[:7]}).json()
    assert seen["days"] == [] and seen["posts"] == [] and not seen["audience"] and seen["months"][0]["review"] is None and not seen["known_until"]
    assert "Secret" not in api.get(f"/ai-agents/social/projects/{two.first}").text
    as_(two, BOSS, two.second)
    seen = api.get("/ai-agents/analytics", params={"start": today[:7], "end": today[:7]}).json()
    assert seen["totals"]["impressions"] == 999 and seen["months"][0]["review"]["summary"] == "Secret"
    assert api.get(f"/ai-agents/social/projects/{two.second}").json()["linkedin_accounts"][0]["comments_waiting"] == 1


def test_a_linkedin_post_goes_out_on_its_own_account(two, monkeypatch):
    assert two.api.put("/ai-agents/linkedin/accounts/li_a", json={"live_posting": True}).status_code == 200
    sent = []

    def reply(url, **kw):
        sent.append((kw["headers"]["Authorization"], kw["json"]["author"], kw["json"]["commentary"]))
        return type("R", (), {"status_code": 201, "text": "", "headers": {"x-restli-id": "urn:li:share:1"}})()
    monkeypatch.setattr(linkedin_routes.requests, "post", reply)
    as_(two, RAVI, two.first)
    p = li_post(two, "", body="From Ravi")
    assert p["ig_id"] == "li_a"
    assert two.api.post(f"/ai-agents/posts/{p['post_id']}/schedule", json={"scheduled_at": utc(seconds=-5).isoformat(), "rev": p["rev"]}).status_code == 200
    as_(two, BOSS, two.second)
    q = li_post(two, "", body="Still in test mode")
    assert two.api.post(f"/ai-agents/posts/{q['post_id']}/schedule", json={"scheduled_at": utc(seconds=-5).isoformat(), "rev": q["rev"]}).status_code == 200
    as_(two, BOSS)
    run(agents.publish_due_posts())
    assert sent == [("Bearer t-a", "urn:li:person:a", "From Ravi")]
    rows = {d["post_id"]: d for d in run(two.db.ai_posts.find({}).to_list(9))}
    assert (rows[p["post_id"]]["status"], rows[p["post_id"]]["approved_by"], rows[q["post_id"]]["status"]) == ("published", "Ravi", "tested")
    assert two.api.put("/ai-agents/linkedin/accounts/li_b", json={"live_posting": True}).json()["test_mode"] is False
    r = li_post(two, "li_b", body="B")
    two.api.post(f"/ai-agents/posts/{r['post_id']}/schedule", json={"scheduled_at": utc(seconds=-5).isoformat(), "rev": r["rev"]})
    run(agents.publish_due_posts())
    assert sent[-1][:2] == ("Bearer t-b", "urn:li:person:b")


def test_linkedin_counts_in_the_cards(two):
    li_post(two, "li_a")
    li_post(two, "li_a", planned_at=None)
    li_post(two, "li_b")
    post(two, "ig1")
    r = two.api.get(f"/ai-agents/social/projects/{two.first}", params={"month": MONTH}).json()
    assert (r["platforms"]["linkedin"]["total"], r["platforms"]["linkedin"]["pending"], r["platforms"]["linkedin"]["undated"], r["all"]["total"]) == (1, 1, 1, 2)
    assert list(r["platforms"]) == ["instagram", "youtube", "linkedin"]


@pytest.fixture
def sign_in(two, monkeypatch):
    """Signs a LinkedIn person in, from where the headers and return_to say."""
    import sys
    from types import SimpleNamespace as NS

    async def current(_request):
        return NS(**two.who["user"])
    monkeypatch.setitem(sys.modules, "server", NS(get_current_user=current))
    two.api.app.include_router(linkedin_routes.linkedin_router)
    monkeypatch.setattr(linkedin_routes, "LINKEDIN_CLIENT_ID", "a")
    monkeypatch.setattr(linkedin_routes, "LINKEDIN_CLIENT_SECRET", "b")
    monkeypatch.setattr(linkedin_routes.requests, "post", lambda *a, **k: NS(status_code=200, text="", json=lambda: {"access_token": "new", "expires_in": 5000}))

    def go(sub, return_to="dashboard"):
        monkeypatch.setattr(linkedin_routes.requests, "get", lambda *a, **k: NS(status_code=200, text="", json=lambda: {"sub": sub, "name": f"Person {sub}"}))
        r = two.api.get("/oauth/linkedin/connect", params={"return_to": return_to})
        if r.status_code != 200:
            return r.status_code
        state = parse_qs(urlparse(r.json()["authorization_url"]).query)["state"][0]
        return two.api.get("/oauth/linkedin/callback", params={"code": "c", "state": state}, follow_redirects=False).headers["location"]
    return go


def tokens(env, user="u1"):  # noqa: F811
    return {t["li_id"]: (t["is_active"], t["main"]) for t in run(env.db.linkedin_oauth_tokens.find({"user_id": user}).to_list(9))}


def test_connecting_linkedin_inside_a_project(two, sign_in):
    pid = two.api.post("/ai-agents/social/projects", json={"name": "Urban Space"}).json()["project_id"]
    as_(two, BOSS, pid)
    assert f"social_project={pid}&tab=accounts&linkedin_connected=true&account=li_c" in sign_in("c")
    assert "linkedin_connected=true" in sign_in("a")  # in another project already: stays there
    assert run(two.db.social_projects.find_one({"project_id": pid}))["li_ids"] == ["li_c"]
    assert run(two.db.social_projects.find_one({"project_id": two.first}))["li_ids"] == ["li_a"]
    assert tokens(two) == {"li_a": (True, True), "li_b": (True, False), "li_c": (True, False)}  # Operations still posts as before
    new = run(two.db.linkedin_oauth_tokens.find_one({"li_id": "li_c"}))
    assert (new["live_posting"], new["linkedin_name"], new["access_token"]) == (False, "Person c", "new")
    assert run(linkedin_routes.get_valid_linkedin_credentials("u1"))["li_id"] == "li_a"
    assert two.api.post("/oauth/linkedin/disconnect?account=li_a").status_code == 404
    assert two.api.post("/oauth/linkedin/disconnect?account=li_c").status_code == 200
    assert tokens(two)["li_c"] == (False, False) and tokens(two)["li_a"] == (True, True)


def test_only_a_super_admin_connects_linkedin_for_the_agents(two, sign_in):
    as_(two, RAVI, two.first)
    assert sign_in("c") == 403 and two.api.post("/oauth/linkedin/disconnect?account=li_a").status_code == 403
    as_(two, RAVI)
    assert sign_in("c", "my-ai-agents") == 403 and two.api.post("/oauth/linkedin/disconnect?account=li_a").status_code == 403
    assert tokens(two) == {"li_a": (True, True), "li_b": (True, False)}


def test_operations_keeps_one_linkedin_per_person(two, sign_in):
    as_(two, RAVI)
    assert "/dashboard?linkedin_connected=true" in sign_in("r1")
    assert "/dashboard?linkedin_connected=true" in sign_in("r2")
    assert tokens(two, "u2") == {"li_r1": (False, False), "li_r2": (True, True)}
    assert two.api.get("/oauth/linkedin/status").json()["linkedin_name"] == "Person r2"
    assert two.api.post("/oauth/linkedin/disconnect").status_code == 200
    assert two.api.get("/oauth/linkedin/status").json() == {"connected": False}
    as_(two, BOSS)
    sign_in("d")  # a Super Admin keeps the accounts of the agents
    assert tokens(two) == {"li_a": (True, False), "li_b": (True, False), "li_d": (True, True)}


def test_the_old_linkedin_account_keeps_everything(two):
    old = {"channel": "linkedin", "body": "x", "topic": "", "status": "draft", "updated_at": utc(), "planned_at": WHEN}

    async def go():
        db = two.db
        await db.linkedin_oauth_tokens.delete_many({})
        await db.linkedin_oauth_tokens.insert_many([
            {"user_id": "u1", "linkedin_member_urn": "urn:li:person:a", "linkedin_name": "Boss", "is_active": True, "access_token": "t", "token_expiry": utc(days=9), "connected_at": utc()},
            {"user_id": "u2", "linkedin_member_urn": "urn:li:person:r", "linkedin_name": "Ravi", "is_active": True, "access_token": "t", "token_expiry": utc(days=9), "connected_at": utc(days=-9)}])
        await db.ai_agent_settings.update_one({"key": "default"}, {"$set": {"live_posting": True, "post_times": ["07:30"], "content_plan": "ERP"}}, upsert=True)
        await db.ai_posts.insert_many([{**old, "post_id": "d"}, {**old, "post_id": "s", "status": "scheduled", "owner_id": "u1"}, {**old, "post_id": "i", "channel": "instagram", "ig_id": "ig1"}])
        await db.ai_series.insert_one({"series_id": "q", "channel": "linkedin", "ig_id": "", "name": "Q"})
        await db.ai_linkedin_days.insert_one({"date": "2026-12-01", "impressions": 5})
        await agents.ensure_indexes()
        await agents.migrate_linkedin()
        await agents.migrate_linkedin()
        return ({p["post_id"]: p["ig_id"] async for p in db.ai_posts.find({})}, (await db.ai_series.find_one({}))["ig_id"], (await db.ai_linkedin_days.find_one({}))["ig_id"],
                {t["li_id"]: (t["live_posting"], t["post_times"], t["content_plan"]) async for t in db.linkedin_oauth_tokens.find({})})
    posts, series, days, accounts = run(go())
    assert posts == {"d": "li_a", "s": "li_a", "i": "ig1"} and (series, days) == ("li_a", "li_a")
    assert accounts["li_a"] == (True, ["07:30"], "ERP") and accounts["li_r"][0] is False


def test_claude_must_say_which_linkedin(two):
    from test_ai_agents import tool
    day = {"date": f"{MONTH}-20", "time": "09:30", "title": "T", "body": "B", "format": "text"}
    for name, args in (("ai_agents_calendar", {"month": MONTH}), ("ai_agents_save_posts", {"posts": [day]}), ("ai_agents_save_post_draft", {"topic": "T", "body": "B"}), ("ai_agents_analytics", {"month": MONTH})):
        assert "Several LinkedIn accounts" in tool(name, **args)["error"], name
    assert len(tool("ai_agents_save_posts", posts=[day], account="Vinoth")["saved"]) == 1
    assert len(tool("ai_agents_save_posts", posts=[day], account="li_a")["saved"]) == 1  # the same time on another account is free
    assert tool("ai_agents_save_posts", posts=[day], account="Vinoth")["saved"] == []
    assert [p["topic"] for p in two.api.get("/ai-agents/posts", params={"account": "li_b"}).json()] == ["T"]


def test_a_client_on_linkedin_gets_no_drawlead_logo_or_link(two, monkeypatch):
    import ai_comments
    assert two.api.put("/ai-agents/linkedin/accounts/li_a", json={"drawlead_logo": False, "about": "A rice shop"}).status_code == 200
    as_(two, BOSS, two.first)
    p = li_post(two, "", format="image", slides=SLIDE)
    assert run(agents.picture_handle({**p, "owner_id": "u1"}, "u1")) == "Drawlead Boss"
    run(two.db.ai_posts.update_one({"post_id": p["post_id"]}, {"$set": {"status": "published"}}))
    asked = []

    async def model(system, prompt, *a):
        asked.append(system + prompt)
        return {"comments": [{"name": "Sam", "comment": "Price?", "reply": "Hi", "possible_customer": True, "private_message": "Book: {booking_link}"}]}
    monkeypatch.setattr(ai_comments, "_ask_model", model)
    assert two.api.post(f"/ai-agents/posts/{p['post_id']}/comments", json={"text": "Sam Price?"}).json()["added"] == 1
    c = run(two.db.ai_comments.find_one({}))
    assert "drawlead" not in c["private_message"] and "Business OS" not in asked[0] and "A rice shop" in asked[0]


# ---- Dashboard, Marketing: what went out

def test_posted_counts_per_day_and_account(two):
    ist = lambda d, h: datetime(2027, 1, d, h, tzinfo=agents.IST)
    sent = lambda n, channel, account, when, status="published": {"post_id": n, "channel": channel, "ig_id": account, "status": status, "published_at": when}
    run(two.db.ai_posts.insert_many([
        sent("a", "instagram", "ig1", ist(1, 0)), sent("b", "instagram", "ig1", ist(1, 23)), sent("c", "instagram", "ig1", ist(7, 12)),
        sent("d", "instagram", "ig2", ist(8, 1)), sent("e", "linkedin", "li_a", ist(2, 9)), sent("f", "instagram", "ig1", ist(1, 9), "scheduled"),
        sent("g", "instagram", "ig1", ist(1, 0) - timedelta(minutes=1)), sent("h", "instagram", "ig1", datetime(2027, 2, 4, 23, tzinfo=agents.IST))]))
    run(two.db.youtube_posts.insert_one({"yt_id": "y", "channel_id": "UC1", "status": "published", "published_at": ist(3, 18), "source_id": "y"}))
    r = two.api.get("/ai-agents/social/posted?month=2027-01").json()
    assert [(w[0], w[-1]) for w in r["weeks"]][::4] == [("2027-01-01", "2027-01-07"), ("2027-01-29", "2027-02-04")] and len(r["weeks"]) == 5
    first, second = r["groups"]
    assert [(a["kind"], a["days"]) for a in first["accounts"]] == [
        ("linkedin", {"2027-01-02": 1}), ("youtube", {"2027-01-03": 1}), ("instagram", {"2027-01-01": 2, "2027-01-07": 1, "2027-02-04": 1})]
    assert [a["days"] for a in second["accounts"]] == [{}, {}, {"2027-01-08": 1}]
    assert two.api.get("/ai-agents/social/posted?month=2027-02").json()["weeks"][0][0] == "2027-02-05"  # no week twice
    assert two.api.get("/ai-agents/social/posted?month=x").status_code == 400


def test_posted_accounts_outside_a_project_and_disconnected_ones(two):
    run(two.db.social_projects.update_one({"project_id": two.second}, {"$set": {"yt_ids": []}}))
    run(two.db.instagram_accounts.update_one({"ig_id": "ig2"}, {"$set": {"is_active": False}}))
    groups = lambda: {g["name"]: [a["id"] for a in g["accounts"]] for g in two.api.get("/ai-agents/social/posted?month=2027-01").json()["groups"]}
    assert groups()["Not in a project"] == ["UC2"] and "ig2" not in sum(groups().values(), [])
    run(two.db.ai_posts.insert_one({"post_id": "p", "channel": "instagram", "ig_id": "ig2", "status": "published", "published_at": datetime(2027, 1, 5, tzinfo=agents.IST)}))
    assert "ig2" in sum(groups().values(), [])


def test_posted_shows_the_team_only_its_project(two):
    save = lambda: two.api.put("/ai-agents/social/targets", json={"targets": [{"account_id": "ig1", "posts": 7}, {"account_id": "ig2", "posts": 3}]}).status_code
    assert save() == 200
    as_(two, RAVI)
    r = two.api.get("/ai-agents/social/posted").json()
    assert [g["id"] for g in r["groups"]] == [two.first] and r["targets"] == {"ig1": 7} and not r["can_manage"] and save() == 403
    as_(two, MEENA)
    assert two.api.get("/ai-agents/social/posted").json()["groups"] == []

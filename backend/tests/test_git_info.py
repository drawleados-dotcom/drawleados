"""
Git Info — end-to-end tests: the real FastAPI app and a real local MongoDB,
with GitHub replaced by an in-memory fake.

    GIT_INFO_TEST_MONGO=mongodb://127.0.0.1:27017 pytest tests/test_git_info.py

Uses a throwaway database and refuses to run against anything but localhost.
"""
import asyncio
import hashlib
import hmac
import json
import os
import re
import sys
import time
import uuid
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlparse

import httpx
import pytest

MONGO = os.environ.get("GIT_INFO_TEST_MONGO", "")
if not re.match(r"^mongodb://(127\.0\.0\.1|localhost)(:\d+)?/?$", MONGO):
    pytest.skip("set GIT_INFO_TEST_MONGO to a local MongoDB", allow_module_level=True)

from cryptography.fernet import Fernet  # noqa: E402

DB_NAME = f"git_info_test_{uuid.uuid4().hex[:8]}"
os.environ.update(
    MONGO_URL=MONGO, DB_NAME=DB_NAME, GITHUB_APP_CLIENT_ID="cid", GITHUB_APP_CLIENT_SECRET="csecret",
    GITHUB_APP_SLUG="drawlead-os", GITHUB_WEBHOOK_SECRET="whsecret", GIT_TOKEN_ENC_KEY=Fernet.generate_key().decode(),
    GIT_PUBLIC_URL="https://os.example.test", ANTHROPIC_API_KEY="")
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import git_info_ai as ai  # noqa: E402
import git_info_core as core  # noqa: E402
import git_info_routes as routes  # noqa: E402
import git_info_sync as sync  # noqa: E402
import server  # noqa: E402

LOOP = asyncio.new_event_loop()
db = server.db
API = "/api/git-info"


def run(coro):
    return LOOP.run_until_complete(coro)


def z(dt):
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


DAY1 = datetime(2026, 3, 1, 10, 0, tzinfo=timezone.utc)


class FakeGitHub:
    def __init__(self):
        self.users, self.repos, self.codes, self.calls = {}, {}, {}, []
        self.hook, self.refreshes, self.bad_refresh, self.jwks = None, 0, False, []
        self.expires_in = 28800

    def user(self, uid, login):
        self.users[f"tok-{login}"] = {"id": uid, "login": login, "name": login.title(), "type": "User"}
        self.codes[f"code-{login}"] = f"tok-{login}"

    def repo(self, rid, full, members, private=True, installed=True):
        self.repos[rid] = {"id": rid, "full": full, "members": set(members), "private": private, "installed": installed,
                           "commits": [], "runs": [], "deployments": [], "prs": {}, "lost": set()}
        return self.repos[rid]

    def handle(self, req: httpx.Request) -> httpx.Response:
        path, q = req.url.path, dict(req.url.params)
        self.calls.append(path)
        if self.hook:
            r = self.hook(req)
            if r is not None:
                return r
        ok = lambda d: httpx.Response(200, json=d)  # noqa: E731
        no = lambda s=404: httpx.Response(s, json={"message": "Not Found"})  # noqa: E731
        if path == "/login/oauth/access_token":
            form = {k: v[0] for k, v in parse_qs(req.content.decode()).items()}
            if form.get("grant_type") == "refresh_token":
                self.refreshes += 1
                if self.bad_refresh:
                    return ok({"error": "bad_refresh_token"})
                tok = form["refresh_token"].replace("ref-", "")
            else:
                assert form["code_verifier"]
                tok = self.codes.get(form["code"])
                if not tok:
                    return ok({"error": "bad_verification_code"})
            return ok({"access_token": tok, "refresh_token": f"ref-{tok}", "expires_in": self.expires_in})
        if path == "/.well-known/jwks":
            return ok({"keys": self.jwks})
        if req.method == "DELETE":
            return httpx.Response(204)
        me = self.users.get(req.headers.get("authorization", "").replace("Bearer ", ""))
        if not me:
            return no(401)
        if path == "/user":
            return ok(me)
        if path == "/user/installations":
            return ok({"installations": [{"id": 1}]})
        page, per = int(q.get("page", 1)), int(q.get("per_page", 30))
        cut = lambda xs: xs[(page - 1) * per: page * per]  # noqa: E731
        info = lambda r: {"id": r["id"], "full_name": r["full"], "name": r["full"].split("/")[1],  # noqa: E731
                          "owner": {"login": r["full"].split("/")[0]}, "private": r["private"],
                          "html_url": f"https://github.com/{r['full']}", "default_branch": "main"}
        if path == "/user/installations/1/repositories":
            return ok({"repositories": cut([info(r) for r in self.repos.values() if me["login"] in r["members"] and r["installed"]])})
        m = re.match(r"^/repositories/(\d+)$", path)
        r = self.repos.get(int(m.group(1))) if m else next(
            (x for x in self.repos.values() if path.startswith(f"/repos/{x['full']}")), None)
        if not r or (r["private"] and me["login"] not in r["members"]):
            return no()
        if m:
            return ok(info(r))
        rest = path[len(f"/repos/{r['full']}"):]
        if rest == "":
            return ok(info(r))
        shas = [c["sha"] for c in r["commits"]]
        light = lambda c: {k: c[k] for k in ("sha", "commit", "author", "parents")}  # noqa: E731
        if rest == "/actions/workflows":
            return ok({"workflows": [{"id": 5, "name": "Deploy", "path": ".github/workflows/deploy.yml"}]})
        if rest == "/environments":
            return ok({"environments": [{"name": "production"}, {"name": "staging"}]})
        if rest == "/actions/workflows/5/runs":
            runs = sorted(r["runs"], key=lambda x: -x["id"])
            if q.get("status") == "success":
                runs = [x for x in runs if x["conclusion"] == "success"]
            return ok({"total_count": len(runs), "workflow_runs": cut(runs)})
        m = re.match(r"^/actions/runs/(\d+)/jobs$", rest)
        if m:
            return ok({"jobs": next(x for x in r["runs"] if x["id"] == int(m.group(1)))["_jobs"] if page == 1 else []})
        if rest == "/deployments":
            return ok(cut([d for d in reversed(r["deployments"]) if d["environment"] == q["environment"]]))
        m = re.match(r"^/deployments/(\d+)/statuses$", rest)
        if m:
            return ok(next(d for d in r["deployments"] if d["id"] == int(m.group(1)))["_st"] if page == 1 else [])
        m = re.match(r"^/compare/(\w+)\.\.\.(\w+)$", rest)
        if m:
            a, b = m.groups()
            if a not in shas or b not in shas or {a, b} & r["lost"]:
                return no()
            new = [light(c) for c in r["commits"][shas.index(a) + 1: shas.index(b) + 1]]
            return ok({"total_commits": len(new), "commits": cut(new)})
        if rest == "/commits":
            return ok(cut([light(c) for c in r["commits"][: shas.index(q["sha"]) + 1]][::-1]))
        m = re.match(r"^/commits/(\w+)$", rest)
        if m:
            return ok(r["commits"][shas.index(m.group(1))]) if m.group(1) in shas else no()
        m = re.match(r"^/pulls/(\d+)$", rest)
        if m:
            return ok(r["prs"][int(m.group(1))]) if int(m.group(1)) in r["prs"] else no()
        return no()


gh = FakeGitHub()


def commit(repo, who, message, files=("src/app.js",), parents=1, bot=False, patch="+x"):
    sha = hashlib.sha1(f"{repo['id']}{len(repo['commits'])}".encode()).hexdigest()
    u = gh.users.get(f"tok-{who}") if who else None
    author = {"id": 99, "login": "dependabot[bot]", "type": "Bot"} if bot else ({k: u[k] for k in ("id", "login", "type")} if u else None)
    repo["commits"].append({
        "sha": sha, "author": author, "parents": [{"sha": "p"}] * parents,
        "commit": {"message": message, "author": {"name": who or "Ghost", "email": "x@y.zz", "date": z(DAY1)}},
        "files": [{"filename": f, "patch": patch} for f in files], "stats": {"additions": len(files), "deletions": 0}})
    return sha


def deploy(repo, at, conclusion="success", job="success", job_name="deploy", branch="main", event="push", status="completed", number=None):
    n = len(repo["runs"]) + 1
    build = {"name": "build", "conclusion": "success", "completed_at": z(at - timedelta(minutes=5))}
    jobs = [build] + ([{"name": job_name, "conclusion": job, "completed_at": z(at)}] if job_name else [])
    repo["runs"].append({
        "id": repo["id"] * 100000 + n, "run_number": number or n, "run_attempt": 1, "head_sha": repo["commits"][-1]["sha"],
        "head_branch": branch, "event": event, "status": status, "conclusion": conclusion, "created_at": z(at), "updated_at": z(at),
        "html_url": f"https://github.com/{repo['full']}/actions/runs/{n}", "actor": {"login": "releaser"}, "_jobs": jobs})
    return repo["runs"][-1]


async def http(method, path, user=None, **kw):
    headers = {**kw.pop("headers", {}), **({"Authorization": f"Bearer sess-{user}"} if user else {})}
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://t") as c:
        return await c.request(method, path, headers=headers, **kw)


def call(method, path, user, expect=200, **kw):
    r = run(http(method, path, user, **kw))
    assert r.status_code == expect, (path, r.status_code, r.text)
    return r.json()


def work(limit=60):
    """Run the worker until it has nothing due."""
    n = 0
    while run(sync.worker_tick(db)):
        n += 1
        assert n < limit, "the worker never went idle"


def connect(user, login, kind="personal", expect=200):
    url = call("POST", f"{API}/accounts/connect", user, json={"account_type": kind})["url"]
    state = parse_qs(urlparse(url).query)["state"][0]
    return call("POST", f"{API}/accounts/callback", user, expect, json={"code": f"code-{login}", "state": state})


FLOW = {"method": "workflow", "workflow_id": 5, "workflow_name": "Deploy", "branch": "main", "job_names": ["deploy"]}


def configure(user, repo, project="p1", expect=200, evidence=None, **kw):
    return call("PUT", f"{API}/repositories/grepo_{repo['id']}/config", user, expect,
                json={"project_id": project, "evidence": evidence or FLOW, **kw})


def scan(user, repo):
    job = call("POST", f"{API}/repositories/grepo_{repo['id']}/scan", user)
    work()
    return run(db.git_sync_jobs.find_one({"job_id": job["job_id"]}, {"_id": 0}))


def tasks(user, **params):
    return call("GET", f"{API}/my-tasks", user, params=params)["items"]


def hook_event(event, payload, secret="whsecret", delivery=None):
    body = json.dumps(payload).encode()
    return run(http("POST", f"{API}/webhook", content=body, headers={
        "X-GitHub-Event": event, "X-GitHub-Delivery": delivery or uuid.uuid4().hex,
        "X-Hub-Signature-256": "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()}))


@pytest.fixture(scope="session", autouse=True)
def _drop():
    yield
    assert DB_NAME.startswith("git_info_test_")
    run(server.client.drop_database(DB_NAME))


@pytest.fixture(autouse=True)
def world(monkeypatch):
    global gh
    gh = FakeGitHub()
    monkeypatch.setattr(core, "transport", httpx.MockTransport(lambda r: gh.handle(r)))
    monkeypatch.setattr(core, "RETRY_DELAYS", (0, 0, 0))
    routes._jwks.update(at=0.0, keys={})

    async def reset():
        for c in await db.list_collection_names():
            await db[c].delete_many({})
        await core.ensure_indexes(db)
        for uid, role, desg in (("asha", "employee", "Developer"), ("ravi", "employee", "Developer"),
                                ("boss", "super_admin", "CEO"), ("lead", "employee", "Web Lead"),
                                ("ops", "employee", "Head of Operations")):
            await db.users.insert_one({"user_id": uid, "email": f"{uid}@example.com", "name": uid.title(), "role": role,
                                       "designation": desg, "is_active": True, "created_at": "2026-01-01T00:00:00+00:00"})
            await db.user_sessions.insert_one({"session_token": f"sess-{uid}", "user_id": uid,
                                               "expires_at": datetime.now(timezone.utc) + timedelta(days=1)})
        await db.designations.insert_one({"designation_id": "d1", "title": "Web Lead", "operations_assign_to_team": True,
                                          "operations_departments": ["website"]})
        for pid, members, depts in (("p1", ["asha", "ravi"], ["website"]), ("p2", ["asha"], ["erp", "seo"]), ("secret", [], [])):
            await db.projects.insert_one({"project_id": pid, "name": f"Project {pid}", "members": members,
                                          "departments": depts, "created_by": "boss", "order": 1})
        await db.git_settings.insert_one({"_id": "global", "enabled": True, "ai_enabled": False})
    run(reset())
    for uid, login in ((1, "asha-gh"), (2, "ravi-gh"), (3, "asha-work"), (4, "stranger")):
        gh.user(uid, login)


@pytest.fixture
def shop():
    """Three months of history: two developers, a failed deploy and a retry."""
    r = gh.repo(10, "acme/shop", ["asha-gh", "ravi-gh"])
    commit(r, "asha-gh", "Checkout: add coupon field", ["src/checkout/coupon.js"])
    deploy(r, DAY1)
    commit(r, "asha-gh", "Catalog: filter by price", ["src/catalog/filter.js"])
    commit(r, "ravi-gh", "Admin: export orders", ["admin/orders.py"])
    deploy(r, DAY1 + timedelta(days=9), conclusion="failure", job="failure")
    commit(r, "asha-gh", "Retry deploy", [])
    deploy(r, DAY1 + timedelta(days=10))
    commit(r, "ravi-gh", "Admin: refunds page", ["admin/refunds.py"])
    deploy(r, datetime(2026, 5, 31, 20, 0, tzinfo=timezone.utc))  # 1 June in India
    return r


def ready(shop, both=True):
    connect("asha", "asha-gh")
    if both:
        connect("ravi", "ravi-gh")
    configure("asha", shop)


# ------------------------------------------------------------ history scan
def test_history_from_first_deployment(shop):
    ready(shop)
    job = scan("asha", shop)
    assert job["status"] == "completed" and job["type"] == "initial" and job["counts"]["imported"] == 4
    assert job["counts"]["failed_deployments"] == 1
    mine = tasks("asha")
    assert [t["task_name"] for t in mine] == ["Catalog: filter by price", "Checkout: add coupon field"]
    first = tasks("asha", date_from="2026-03-01", date_to="2026-03-01")
    assert len(first) == 1
    t = first[0]
    assert (t["status"], t["source"], t["assigned_to"], t["project_id"], t["department"]) == ("completed", "github", "asha", "p1", "website")
    assert t["created_at"].startswith("2026-03-01T15:30:00+05:30") and t["work_link"].startswith("https://github.com/acme/shop/commit/")
    # work from the failed deploy is dated by the deploy that really shipped it
    assert tasks("ravi", date_from="2026-03-10", date_to="2026-03-10") == []
    assert len(tasks("ravi", date_from="2026-03-11", date_to="2026-03-11")) == 1
    # the day is the company's (IST), not UTC
    assert [x["task_name"] for x in tasks("ravi", date_from="2026-06-01", date_to="2026-06-01")] == ["Admin: refunds page"]
    # filtering reads the database, never GitHub
    n = len(gh.calls)
    tasks("asha", date_from="2026-01-01")
    assert len(gh.calls) == n


def test_no_hours_are_invented(shop):
    ready(shop)
    scan("asha", shop)
    for t in run(db.git_tasks.find({}).to_list(99)):
        assert t["time_tracking"] == {"total_seconds": 0, "status": "not_started", "sessions": []}
        assert not {"start_time", "end_time", "worked_hours"} & set(t)
    w = call("GET", "/api/our-tasks/work-hours/2026-03-01", "asha")
    assert w["seconds"] == 0


def test_existing_task_data_is_untouched(shop):
    """Reviews, client portal, project counts and handover all read our_tasks."""
    created = call("POST", "/api/our-tasks/tasks", "asha", json={"task_name": "Manual", "project_id": "p1", "due_date": "2026-03-01"})
    names = [c for c in run(db.list_collection_names()) if not c.startswith("git_")]
    before = {c: run(db[c].find({}).to_list(None)) for c in names}
    ready(shop)
    scan("asha", shop)
    assert run(db.git_tasks.count_documents({})) == 4
    after = {c: run(db[c].find({}).to_list(None)) for c in run(db.list_collection_names()) if not c.startswith("git_")}
    assert {k: v for k, v in after.items() if v} == {k: v for k, v in before.items() if v}
    listed = call("GET", "/api/our-tasks/tasks", "asha")
    assert [t["task_id"] for t in listed] == [created["task_id"]]
    assert len(call("GET", "/api/projects/p1", "asha")["tasks"]) == 1


def test_rescan_never_duplicates(shop):
    ready(shop)
    scan("asha", shop)
    ids = sorted(t["task_id"] for t in run(db.git_tasks.find({}).to_list(99)))
    again = scan("asha", shop)
    assert again["type"] == "rescan" and again["counts"]["imported"] == 0
    assert sorted(t["task_id"] for t in run(db.git_tasks.find({}).to_list(99))) == ids


def test_rollback_and_redeploy_import_once(shop):
    ready(shop)
    scan("asha", shop)
    commits = shop["commits"]
    old = deploy(shop, DAY1 + timedelta(days=120))
    old["head_sha"] = commits[0]["sha"]              # roll back to the first version
    deploy(shop, DAY1 + timedelta(days=121))         # and forward again
    job = scan("asha", shop)
    assert job["counts"]["imported"] == 0 and job["counts"]["duplicates"] > 0
    assert run(db.git_tasks.count_documents({})) == 4


def test_crash_between_plan_and_write_is_safe(shop, monkeypatch):
    ready(shop)
    real, hits = sync._finish, []

    async def dies_once(ctx, dep, state, **f):
        if state == "done" and not hits:
            hits.append(1)
            raise sync.GitHubError(0, "connection lost")
        return await real(ctx, dep, state, **f)
    monkeypatch.setattr(sync, "_finish", dies_once)
    call("POST", f"{API}/repositories/grepo_10/scan", "asha")
    work()
    job = run(db.git_sync_jobs.find_one({"type": "initial"}))
    assert job["status"] == "queued" and job["attempts"] == 1
    run(db.git_sync_jobs.update_many({}, {"$set": {"next_run_at": core.iso()}}))
    work()
    assert run(db.git_tasks.count_documents({})) == 4


def test_scan_resumes_in_slices_with_correct_order(monkeypatch):
    r = gh.repo(11, "acme/long", ["asha-gh"])
    for i in range(230):
        commit(r, "asha-gh", f"Change {i}", [f"src/f{i}.js"])
        deploy(r, DAY1 + timedelta(hours=i))
    monkeypatch.setattr(sync, "SLICE_SECONDS", 0)  # one page / no imports per slice
    connect("asha", "asha-gh")
    configure("asha", r)
    call("POST", f"{API}/repositories/grepo_11/scan", "asha")
    for _ in range(3):
        run(sync.worker_tick(db))
    assert run(db.git_tasks.count_documents({})) == 0
    monkeypatch.setattr(sync, "SLICE_SECONDS", 45)
    work()
    assert run(db.git_deployments.count_documents({"import_state": "done", "commit_count": 1})) == 230
    assert run(db.git_tasks.count_documents({})) == 230


def test_rate_limit_waits_and_resumes(shop):
    ready(shop)
    reset = int(time.time()) + 600
    gh.hook = lambda req: httpx.Response(403, json={"message": "API rate limit exceeded"}, headers={
        "x-ratelimit-remaining": "0", "x-ratelimit-reset": str(reset)}) if "/compare/" in req.url.path else None
    call("POST", f"{API}/repositories/grepo_10/scan", "asha")
    work()
    job = run(db.git_sync_jobs.find_one({"type": "initial"}))
    assert job["status"] == "queued" and job["attempts"] == 0 and core.parse_dt(job["next_run_at"]).timestamp() >= reset
    gh.hook = None
    run(db.git_sync_jobs.update_many({}, {"$set": {"next_run_at": core.iso()}}))
    work()
    assert run(db.git_tasks.count_documents({})) == 4


def test_short_github_outage_is_retried(shop):
    ready(shop)
    fails = []

    def flaky(req):
        if "/compare/" in req.url.path and len(fails) < 2:
            fails.append(1)
            return httpx.Response(502, json={})
    gh.hook = flaky
    assert scan("asha", shop)["status"] == "completed"
    assert run(db.git_tasks.count_documents({})) == 4


def test_missing_early_history_is_flagged_not_guessed():
    r = gh.repo(12, "acme/old", ["asha-gh"])
    for i in range(5):
        commit(r, "asha-gh", f"Old {i}")
    deploy(r, DAY1, number=57)  # runs 1-56 are gone from GitHub
    connect("asha", "asha-gh")
    configure("asha", r)
    job = scan("asha", r)
    assert job["counts"]["imported"] == 1 and job["counts"]["unverified"] == 1
    assert [i["kind"] for i in call("GET", f"{API}/reviews", "asha")["items"]] == ["history_gap"]


# ------------------------------------------------- what counts as deployed
@pytest.mark.parametrize("kw,state", [
    (dict(conclusion="failure", job="failure"), "failed"),
    (dict(conclusion="cancelled", job="cancelled"), "cancelled"),
    (dict(job="skipped"), "failed"),                     # build green, deploy skipped
    (dict(job_name=None), "unverified"),                 # build green, no deploy job at all
    (dict(conclusion=None, job=None, status="in_progress"), "in_progress"),
])
def test_only_a_successful_production_job_counts(kw, state):
    r = gh.repo(13, "acme/x", ["asha-gh"])
    commit(r, "asha-gh", "Work")
    deploy(r, datetime.now(timezone.utc) - timedelta(minutes=5), **kw)
    connect("asha", "asha-gh")
    configure("asha", r)
    scan("asha", r)
    assert run(db.git_deployments.find_one({}))["status"] == state
    assert run(db.git_tasks.count_documents({})) == 0


def test_other_branches_and_pull_requests_are_ignored():
    r = gh.repo(14, "acme/y", ["asha-gh"])
    commit(r, "asha-gh", "Work")
    deploy(r, DAY1, branch="staging")
    deploy(r, DAY1, event="pull_request")
    connect("asha", "asha-gh")
    configure("asha", r)
    scan("asha", r)
    assert run(db.git_deployments.count_documents({})) == 0


def test_environment_deployments():
    r = gh.repo(15, "acme/env", ["asha-gh"])
    connect("asha", "asha-gh")
    for i, (env, states) in enumerate([
        ("staging", ["success"]), ("production", ["inactive", "success", "in_progress"]), ("production", ["failure"]),
        ("production", ["inactive"]), ("production", ["success"]),
    ]):
        commit(r, "asha-gh", f"Env work {i}", [f"d{i}/a.js"])
        at = z(DAY1 + timedelta(days=i))
        r["deployments"].append({"id": i + 1, "sha": r["commits"][-1]["sha"], "ref": "main", "environment": env, "created_at": at,
                                 "creator": {"login": "x"}, "_st": [{"state": s, "created_at": at} for s in states]})
    configure("asha", r, evidence={"method": "environment", "environment": "production"})
    scan("asha", r)
    got = [d["status"] for d in run(db.git_deployments.find({}).sort("deployed_at", 1).to_list(9))]
    assert got == ["success", "failed", "unverified", "success"]
    assert {t["completed_day"] for t in tasks("asha")} == {"2026-03-02", "2026-03-05"}


def test_staging_or_build_job_needs_confirmation(shop):
    ready(shop)
    for ev in ({"method": "environment", "environment": "staging"}, {**FLOW, "job_names": ["build"]}, {**FLOW, "job_names": ["deploy-staging"]}):
        configure("asha", shop, expect=422, evidence=ev)
    configure("asha", shop, evidence={**FLOW, "job_names": ["build"]}, confirmed_production=True)


def test_commits_gone_from_github_are_unverified(shop):
    ready(shop)
    shop["lost"].add(shop["commits"][-1]["sha"])
    job = scan("asha", shop)
    assert job["status"] == "completed" and job["counts"]["unverified"] == 1
    assert run(db.git_deployments.count_documents({"import_state": "unverified"})) == 1


# ----------------------------------------------------------- attribution
def test_work_goes_to_authors_not_the_person_who_deployed():
    r = gh.repo(16, "acme/z", ["asha-gh", "ravi-gh"])
    commit(r, "asha-gh", "Search: suggestions", ["a/s.js"])
    commit(r, "ravi-gh", "Mail: receipts", ["b/m.js"])
    commit(r, "ravi-gh", "Merge branch", ["b/m.js"], parents=2)
    commit(r, None, "Bump deps", ["package.json"], bot=True)
    commit(r, "stranger", "Unknown person's work", ["c/x.js"])
    commit(r, None, "No GitHub user", ["c/y.js"])
    deploy(r, DAY1)
    connect("asha", "asha-gh")
    connect("ravi", "ravi-gh")
    configure("asha", r)
    scan("asha", r)
    assert [t["task_name"] for t in tasks("asha")] == ["Search: suggestions"]
    assert [t["task_name"] for t in tasks("ravi")] == ["Mail: receipts"]
    assert run(db.git_tasks.count_documents({})) == 2
    items = call("GET", f"{API}/reviews", "asha")["items"]
    assert {i["login"] for i in items} == {"stranger", "Ghost"} and not any(i["can_retry"] for i in items)


def test_developer_who_connects_later_can_claim_old_work(shop):
    ready(shop, both=False)
    scan("asha", shop)
    assert run(db.git_tasks.count_documents({"assigned_to": "ravi"})) == 0
    connect("ravi", "ravi-gh")
    item = next(i for i in call("GET", f"{API}/reviews", "ravi")["items"] if i["can_retry"])
    call("POST", f"{API}/reviews/{item['review_id']}/retry", "ravi")
    work()
    assert len(tasks("ravi")) == 2 and len(tasks("asha")) == 2
    assert call("GET", f"{API}/reviews", "ravi")["total"] == 0


def test_auto_complete_off_and_inactive_employee(shop):
    connect("asha", "asha-gh")
    ravi = connect("ravi", "ravi-gh")["account_id"]
    call("PATCH", f"{API}/accounts/{ravi}", "ravi", json={"auto_complete": False})
    configure("asha", shop)
    run(db.users.update_one({"user_id": "asha"}, {"$set": {"is_active": False}}))
    call("POST", f"{API}/repositories/grepo_10/scan", "ravi")
    work()
    assert run(db.git_tasks.count_documents({})) == 0
    run(db.users.update_one({"user_id": "asha"}, {"$set": {"is_active": True}}))
    call("PATCH", f"{API}/accounts/{ravi}", "ravi", json={"auto_complete": True})
    scan("asha", shop)
    assert run(db.git_tasks.count_documents({})) == 4


# ---------------------------------------------- accounts and permissions
def test_several_accounts_and_projects(shop):
    other = gh.repo(20, "client/site", ["asha-work"])
    commit(other, "asha-work", "Landing: hero", ["h.js"])
    deploy(other, DAY1)
    ready(shop)
    connect("asha", "asha-work", "client")
    configure("asha", other, "p2")
    scan("asha", shop)
    scan("asha", other)
    assert {(t["project_id"], t["git"]["account_login"]) for t in tasks("asha")} == {("p1", "asha-gh"), ("p2", "asha-work")}
    first = call("GET", f"{API}/my-tasks", "asha")
    assert first["accounts"] == ["asha-gh", "asha-work"] and first["repositories"] == ["acme/shop", "client/site"]
    assert call("GET", f"{API}/overview", "asha")["accounts"] == 2


def test_account_conflict_and_state_checks():
    connect("asha", "asha-gh")
    connect("ravi", "asha-gh", expect=409)
    url = call("POST", f"{API}/accounts/connect", "ravi", json={})["url"]
    state = parse_qs(urlparse(url).query)["state"][0]
    body = {"code": "code-ravi-gh", "state": state}
    call("POST", f"{API}/accounts/callback", "asha", 400, json=body)  # someone else's sign-in
    call("POST", f"{API}/accounts/callback", "ravi", 400, json=body)  # and it is spent
    connect("ravi", "nobody", expect=409)                             # GitHub rejects the code


def test_isolation_between_employees(shop):
    ready(shop, both=False)
    scan("asha", shop)
    acc = call("GET", f"{API}/accounts", "asha")[0]["account_id"]
    dep = call("GET", f"{API}/deployments", "asha")["items"][0]["deployment_id"]
    for path in ("accounts", "repositories", "my-tasks", "deployments", "sync-jobs", "reviews"):
        d = call("GET", f"{API}/{path}", "ravi")
        assert (d if isinstance(d, list) else d["items"]) == [], path
    call("GET", f"{API}/deployments/{dep}", "ravi", 404)
    call("PATCH", f"{API}/accounts/{acc}", "ravi", 404, json={"enabled": False})
    call("DELETE", f"{API}/accounts/{acc}", "ravi", 404)
    call("PUT", f"{API}/repositories/grepo_10/config", "ravi", 404, json={"project_id": "p1", "evidence": FLOW})
    call("GET", f"{API}/settings", "asha", 403)
    call("PUT", f"{API}/settings", "asha", 403, json={"enabled": False})
    call("GET", f"{API}/audit", "asha", 403)
    call("GET", f"{API}/overview", None, 401)
    configure("asha", shop, "secret", expect=400)  # not a member of that project
    # In a shared repository a colleague sees the deployment, not my tasks.
    connect("ravi", "ravi-gh")
    row = [r for r in call("GET", f"{API}/deployments", "ravi")["items"] if r["deployed_day"] == "2026-03-01"][0]
    assert row["task_count"] == 0 and row["developers"] == [] and row["summary"] is None
    assert call("GET", f"{API}/deployments/{row['deployment_id']}", "ravi")["tasks"] == []
    configure("ravi", shop, expect=403)
    # admin and department lead see the team's
    assert len(tasks("boss")) == 2 and len(tasks("lead")) == 2
    assert call("GET", f"{API}/overview", "boss")["scope"] == "everyone"


def test_operations_manages_git_info_like_an_admin(shop):
    ready(shop)
    scan("asha", shop)
    assert call("GET", f"{API}/status", "ops")["is_admin"] is True
    assert call("GET", f"{API}/status", "lead")["is_admin"] is False
    call("PUT", f"{API}/settings", "lead", 403, json={"enabled": False})
    call("PUT", f"{API}/settings", "ops", json={"enabled": False})
    assert call("GET", f"{API}/status", "asha")["enabled"] is False
    call("PUT", f"{API}/settings", "ops", json={"enabled": True})
    assert call("GET", f"{API}/settings", "ops")["enabled"] is True
    assert call("GET", f"{API}/audit", "ops")["items"]
    assert call("GET", f"{API}/overview", "ops")["scope"] == "everyone"
    assert len(call("GET", f"{API}/accounts", "ops")) == 2
    assert [r["full_name"] for r in call("GET", f"{API}/repositories", "ops")] == ["acme/shop"]
    # The grant is for the request only.
    assert "module_access" not in run(db.users.find_one({"user_id": "ops"}))


def test_admin_does_not_see_unmapped_personal_repositories(shop):
    gh.repo(30, "asha-gh/diary", ["asha-gh"])
    ready(shop)
    assert [r["full_name"] for r in call("GET", f"{API}/repositories", "boss")] == ["acme/shop"]


def test_disconnect_keeps_history_and_stops_sync(shop):
    ready(shop, both=False)
    scan("asha", shop)
    acc = call("GET", f"{API}/accounts", "asha")[0]["account_id"]
    call("DELETE", f"{API}/accounts/{acc}", "asha")
    assert run(db.git_account_tokens.count_documents({})) == 0
    assert len(tasks("asha")) == 2 and len(call("GET", f"{API}/deployments", "asha")["items"]) == 2
    commit(shop, "asha-gh", "Later work", ["l.js"])
    deploy(shop, datetime.now(timezone.utc))
    assert hook_event("workflow_run", {"action": "completed", "repository": {"id": 10}}).json()["status"] == "ignored"
    work()
    assert len(tasks("asha")) == 2
    connect("asha", "asha-gh")  # same record, no second identity
    assert run(db.git_accounts.count_documents({})) == 1


def test_no_credential_ever_leaves_the_api(shop, caplog):
    ready(shop)
    scan("asha", shop)
    text = "".join(json.dumps(call("GET", f"{API}/{p}", "boss")) for p in (
        "accounts", "repositories", "deployments", "sync-jobs", "reviews", "my-tasks", "settings", "audit", "status", "overview"))
    for secret in ("tok-asha-gh", "ref-tok", "csecret", "whsecret", "access_enc", "refresh_enc", os.environ["GIT_TOKEN_ENC_KEY"]):
        assert secret not in text and secret not in caplog.text
    assert "tok-asha-gh" not in str(run(db.git_account_tokens.find({}).to_list(9)))


def test_expiring_token_is_refreshed_once_and_bad_refresh_asks_to_reconnect(shop):
    ready(shop, both=False)
    old = core.iso(datetime.now(timezone.utc))
    acc = run(db.git_accounts.find_one({}))["account_id"]
    run(db.git_account_tokens.update_one({}, {"$set": {"expires_at": old, "updated_at": "x"}}))

    async def together():
        return await asyncio.gather(*(core.account_token(db, acc) for _ in range(3)))
    assert run(together()) == ["tok-asha-gh"] * 3 and gh.refreshes == 1
    run(db.git_account_tokens.update_one({}, {"$set": {"expires_at": old}}))
    gh.bad_refresh = True
    assert scan("asha", shop)["status"] == "failed"
    assert run(db.git_accounts.find_one({}))["status"] == "reauth_required"


# ----------------------------------------------------- automatic sync
def later(shop, who="asha-gh", msg="New: gift cards"):
    commit(shop, who, msg, [f"g/{len(shop['commits'])}.js"])
    return deploy(shop, datetime.now(timezone.utc) + timedelta(seconds=2))


def test_webhook_imports_new_work_only(shop):
    ready(shop)
    work()
    assert run(db.git_tasks.count_documents({})) == 0  # history is not imported unasked
    later(shop)
    payload = {"action": "completed", "repository": {"id": 10}, "workflow_run": {"id": 1}}
    assert hook_event("workflow_run", payload).json()["status"] == "accepted"
    work()
    assert [t["task_name"] for t in tasks("asha")] == ["New: gift cards"]
    assert hook_event("workflow_run", payload).json()["status"] == "duplicate"
    work()
    assert run(db.git_tasks.count_documents({})) == 1
    scan("asha", shop)  # history can still be added afterwards
    assert run(db.git_tasks.count_documents({})) == 5


def test_webhook_signature_and_burst(shop):
    ready(shop)
    work()
    assert hook_event("workflow_run", {"repository": {"id": 10}}, secret="wrong").status_code == 401
    assert run(http("POST", f"{API}/webhook", content=b"{}")).status_code == 401
    later(shop)
    for i in range(5):
        hook_event("workflow_run", {"action": "completed", "n": i, "repository": {"id": 10}})
    assert run(db.git_sync_jobs.count_documents({"status": "queued"})) == 1
    # A signed event is only a hint: a deployment that failed on GitHub creates nothing.
    shop["runs"][-1].update(conclusion="failure")
    shop["runs"][-1]["_jobs"][-1]["conclusion"] = "failure"
    work()
    assert run(db.git_tasks.count_documents({})) == 0


def test_missed_webhook_is_caught_by_regular_check(shop):
    ready(shop)
    work()
    later(shop)
    run(db.git_repositories.update_many({}, {"$set": {"next_poll_at": core.iso()}}))
    work()
    assert len(tasks("asha")) == 1


def test_failed_run_that_is_rerun_successfully(shop):
    ready(shop)
    work()
    r = later(shop)
    r["conclusion"] = r["_jobs"][-1]["conclusion"] = "failure"
    hook_event("workflow_run", {"action": "completed", "n": 1, "repository": {"id": 10}})
    work()
    assert tasks("asha") == []
    r.update(run_attempt=2, conclusion="success")
    r["_jobs"][-1]["conclusion"] = "success"
    hook_event("workflow_run", {"action": "completed", "n": 2, "repository": {"id": 10}})
    work()
    assert len(tasks("asha")) == 1


@pytest.mark.parametrize("off", ["repository", "module", "account"])
def test_switched_off_means_nothing_is_imported(shop, off):
    ready(shop)
    work()
    acc = next(a for a in call("GET", f"{API}/accounts", "asha"))["account_id"]
    flip = {
        "repository": lambda v: call("PATCH", f"{API}/repositories/grepo_10", "asha", json={"enabled": v}),
        "module": lambda v: call("PUT", f"{API}/settings", "boss", json={"enabled": v}),
        "account": lambda v: call("PATCH", f"{API}/accounts/{acc}", "asha", json={"enabled": v}),
    }[off]
    flip(False)
    later(shop)
    hook_event("workflow_run", {"action": "completed", "repository": {"id": 10}})
    work()
    assert run(db.git_tasks.count_documents({})) == 0
    if off == "module":
        assert call("GET", f"{API}/my-tasks", "asha")["enabled"] is False
    if off != "account":  # and it isn't imported behind your back afterwards
        time.sleep(3)
        flip(True)
        work()
        assert run(db.git_tasks.count_documents({})) == 0


def test_cancel_stops_a_scan(shop):
    ready(shop)
    job = call("POST", f"{API}/repositories/grepo_10/scan", "asha")
    call("POST", f"{API}/sync-jobs/{job['job_id']}/cancel", "asha")
    work()
    assert run(db.git_tasks.count_documents({})) == 0
    call("POST", f"{API}/sync-jobs/{job['job_id']}/retry", "asha")
    work()
    assert run(db.git_tasks.count_documents({})) == 4


def test_two_workers_do_not_overlap(shop):
    ready(shop)
    call("POST", f"{API}/repositories/grepo_10/scan", "asha")

    async def both():
        for _ in range(8):
            await asyncio.gather(sync.worker_tick(db), sync.worker_tick(db))
    run(both())
    assert run(db.git_tasks.count_documents({})) == 4


def test_signed_pipeline_event(shop):
    import jwt
    from cryptography.hazmat.primitives.asymmetric import rsa
    key, other = (rsa.generate_private_key(public_exponent=65537, key_size=2048) for _ in range(2))
    gh.jwks = [{**json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key())), "kid": "k1", "alg": "RS256", "use": "sig"}]
    ready(shop)
    work()
    later(shop)

    def send(k=key, **over):
        n = int(time.time())
        claims = {"iss": routes.OIDC_ISSUER, "aud": "drawlead-os", "iat": n, "exp": n + 300, "jti": "j1",
                  "repository_id": "10", "run_id": "1", **over}
        return run(http("POST", f"{API}/events/deployment", headers={
            "Authorization": "Bearer " + jwt.encode(claims, k, algorithm="RS256", headers={"kid": "k1"})}))
    assert send(k=other).status_code == 401
    assert send(aud="someone-else").status_code == 401
    assert send(exp=int(time.time()) - 60).status_code == 401
    assert run(http("POST", f"{API}/events/deployment")).status_code == 401
    assert send().json()["status"] == "accepted"
    assert send().json()["status"] == "duplicate"
    work()
    assert len(tasks("asha")) == 1


# ------------------------------------------------------------ summaries
def test_ai_groups_commits_and_never_sees_secrets(shop, monkeypatch):
    prompts = []

    async def fake(prompt):
        prompts.append(prompt)
        n = len(json.loads(prompt)["commits"])
        return "```json\n" + json.dumps({"tasks": [{"title": "Coupon checkout", "description": "Adds coupons.", "commits": list(range(1, n + 1))}]}) + "\n```"
    monkeypatch.setattr(ai, "_ask", fake)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "k")
    run(db.git_settings.update_one({}, {"$set": {"ai_enabled": True}}))
    r = gh.repo(40, "acme/ai", ["asha-gh"])
    leak = "password=hunter22 ghp_abcdefghijklmnopqrstuvwx someone@corp.com mongodb://u:pw123@h/db"
    gh.repos[40]["prs"][7] = {"title": "Coupons", "body": f"Details {leak}"}
    commit(r, "asha-gh", f"Coupon field (#7)\n\n{leak}", ["src/coupon.js", ".env"], patch=f"+{leak} CODE_LINE")
    commit(r, "asha-gh", "Fix coupon rounding", ["src/coupon.js"])
    deploy(r, DAY1)
    connect("asha", "asha-gh")
    configure("asha", r)
    scan("asha", r)
    got = tasks("asha")
    assert len(got) == 1 and got[0]["task_name"] == "Coupon checkout" and len(got[0]["git"]["commit_shas"]) == 2
    for bad in ("hunter22", "ghp_", "someone@corp.com", "pw123", ".env", "CODE_LINE"):
        assert bad not in prompts[0]
    assert '"Coupons"' in prompts[0]


@pytest.mark.parametrize("answer", ["not json", '{"tasks":[]}', '{"tasks":[{"title":"X","commits":[99]}]}', RuntimeError("down")])
def test_bad_ai_answer_falls_back(answer, monkeypatch):
    async def fake(_):
        if isinstance(answer, Exception):
            raise answer
        return answer
    monkeypatch.setattr(ai, "_ask", fake)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "k")
    cs = [{"sha": str(i), "message": m, "files": [{"filename": f}]} for i, (m, f) in enumerate(
        [("HR Admin: a", "x/a.js"), ("HR Admin: b", "x/b.js"), ("fix: token=abcdef123", "y/c.js")])]
    out = run(ai.summarise("P", cs, {}, {"ai_enabled": True}))
    assert sorted(c["sha"] for t in out for c in t["commits"]) == ["0", "1", "2"]
    assert len(out) == 2 and "abcdef123" not in json.dumps([[t["title"], t["description"]] for t in out])


def test_ai_request_uses_the_assistants_key_and_model(monkeypatch):
    import httpx
    from anthropic import AsyncAnthropic
    seen = []

    def answer(req):
        seen.append((req.headers["x-api-key"], json.loads(req.content)))
        return httpx.Response(200, json={
            "id": "m", "type": "message", "role": "assistant", "model": "x", "stop_reason": "end_turn", "stop_sequence": None,
            "usage": {"input_tokens": 1, "output_tokens": 1},
            "content": [{"type": "text", "text": '{"tasks":[{"title":"Coupons","description":"Adds coupons.","commits":[1]}]}'}]})
    monkeypatch.setattr(ai.ai_engine, "AsyncAnthropic", lambda **k: AsyncAnthropic(
        **k, http_client=httpx.AsyncClient(transport=httpx.MockTransport(answer))))
    monkeypatch.setenv("ANTHROPIC_API_KEY", "k")
    out = run(ai.summarise("P", [{"sha": "1", "message": "m", "files": []}], {}, {"ai_enabled": True}))
    assert out[0]["title"] == "Coupons" and out[0]["by"] == "ai"
    assert seen[0][0] == "k" and seen[0][1]["model"] == ai.ai_engine.DEFAULT_MODEL


def test_slow_ai_does_not_block_the_app(monkeypatch):
    async def slow(_):
        await asyncio.sleep(1)
        return "x"
    monkeypatch.setattr(ai, "_ask", slow)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "k")

    async def both():
        job = asyncio.create_task(ai.summarise("P", [{"sha": "1", "message": "m", "files": []}], {}, {"ai_enabled": True}))
        await asyncio.sleep(0.05)
        t = time.monotonic()
        assert (await http("GET", "/api/health")).status_code == 200
        took = time.monotonic() - t
        await job
        return took
    assert run(both()) < 0.5


# --------------------------------------------------------------- settings
def test_off_by_default_and_needs_server_setup(monkeypatch):
    run(db.git_settings.delete_many({}))
    assert call("GET", f"{API}/status", "asha")["enabled"] is False
    call("POST", f"{API}/accounts/connect", "asha", 409, json={})
    assert run(sync.worker_tick(db)) is False
    monkeypatch.setenv("GITHUB_WEBHOOK_SECRET", "")
    call("PUT", f"{API}/settings", "boss", 400, json={"enabled": True})
    assert run(http("POST", f"{API}/webhook", content=b"{}")).status_code == 503


def test_evidence_options_and_public_repository(shop):
    ready(shop)
    opts = call("GET", f"{API}/repositories/grepo_10/evidence-options", "asha")
    assert [e["production"] for e in opts["environments"]] == [True, False]
    jobs = call("GET", f"{API}/repositories/grepo_10/evidence-options", "asha", params={"workflow_id": 5})["jobs"]
    assert {j["name"]: j["suggested"] for j in jobs} == {"build": False, "deploy": True}
    gh.repo(50, "oss/lib", [], private=False, installed=False)
    gh.repo(51, "oss/hidden", ["asha-gh"], private=True, installed=False)
    acc = call("GET", f"{API}/accounts", "asha")[0]["account_id"]
    add = lambda n, code=200: call("POST", f"{API}/repositories/public", "asha", code, json={"account_id": acc, "full_name": n})  # noqa: E731
    add("https://github.com/oss/lib")
    add("oss/hidden", 400)
    add("../../user", 400)
    call("POST", f"{API}/accounts/{acc}/refresh", "asha")
    assert "oss/lib" in [r["full_name"] for r in call("GET", f"{API}/repositories", "asha")]


def test_changing_the_production_job_rechecks_everything(shop):
    ready(shop)
    configure("asha", shop, evidence={**FLOW, "job_names": ["deploy-prod"]})
    scan("asha", shop)
    assert run(db.git_deployments.count_documents({"status": "unverified"})) == 3 and run(db.git_tasks.count_documents({})) == 0
    configure("asha", shop)
    scan("asha", shop)
    assert run(db.git_tasks.count_documents({})) == 4 and call("GET", f"{API}/reviews", "asha")["total"] == 0


def test_deleted_project_stops_import_until_remapped(shop):
    ready(shop)
    run(db.projects.delete_one({"project_id": "p1"}))
    scan("asha", shop)
    assert run(db.git_tasks.count_documents({})) == 0
    configure("asha", shop, "p2")
    scan("asha", shop)
    assert run(db.git_tasks.count_documents({"project_id": "p2"})) == 4


def test_bad_dates_are_rejected():
    call("GET", f"{API}/my-tasks", "asha", 400, params={"date_from": "yesterday"})


# -------------------------------------------------- start / end times, approval
def clock_in(user, day, start, end=None, breaks=()):
    """As the clock-in button stores it: the wall clock, labelled UTC."""
    at = lambda hm: datetime.fromisoformat(f"{day}T{hm}:00+00:00")
    run(db.attendance.insert_one({
        "attendance_id": uuid.uuid4().hex, "user_id": user, "date": at("00:00"), "clock_in": at(start),
        "clock_out": at(end) if end else None, "sessions": [],
        "breaks": [{"start_time": at(a), "end_time": at(b)} for a, b in breaks]}))


def imported(n, user="asha", day="2026-03-02", first=6):
    """n tasks that went live 30 minutes apart, from first:00 UTC (11:30 IST)."""
    for i in range(n):
        at = f"{day}T{first + i // 2:02d}:{30 * (i % 2):02d}:00+00:00"
        run(db.git_tasks.insert_one({
            "task_id": f"{user}-{day}-{first}-{i}", "task_name": f"Work {i}", "status": "completed", "source": "github",
            "assigned_to": user, "project_id": "p1", "completed_at": at, "completed_day": day, "work_link": "https://x/y",
            "time_tracking": {"total_seconds": 0, "status": "not_started", "sessions": []},
            "git": {"deployment_id": "d", "account_login": "a", "repository": "r"}}))


def ist_times(user, day="2026-03-02"):
    hm = lambda s: datetime.fromisoformat(s).astimezone(core.IST).strftime("%H:%M")
    rows = sorted(tasks(user, date_from=day, date_to=day), key=lambda t: (t["completed_at"], t["task_id"]))
    return [[(hm(s["start"]), hm(s["end"])) for s in t["time_tracking"]["sessions"]] for t in rows]


def test_times_share_the_clocked_in_day_equally():
    imported(4)  # live 11:30, 12:00, 12:30, 13:00 IST
    assert ist_times("asha") == [[], [], [], []]  # never clocked in: nothing is made up
    clock_in("asha", "2026-03-02", "10:00", "19:00", breaks=[("11:00", "11:20")])
    # 10:00-13:00 without the break = 160 minutes = 40 each
    assert ist_times("asha") == [[("10:00", "10:40")], [("10:40", "11:00"), ("11:20", "11:40")],
                                 [("11:40", "12:20")], [("12:20", "13:00")]]
    # Time tracked by hand on another task is not counted twice.
    run(db.our_tasks.insert_one({"task_id": "m1", "assigned_to": "asha", "time_tracking": {"sessions": [
        {"start": "2026-03-02T06:10:00.000Z", "end": "2026-03-02T07:30:00.000Z", "user_id": "asha"}]}}))
    assert ist_times("asha")[-1] == [("11:20", "11:40")]
    assert ist_times("ravi") == []


def test_send_to_operations_fixes_times_and_can_be_decided():
    imported(2)
    clock_in("asha", "2026-03-02", "10:00")
    before = ist_times("asha")
    assert before == [[("10:00", "11:00")], [("11:00", "12:00")]]
    ids = [f"asha-2026-03-02-6-{i}" for i in range(2)]
    send = f"{API}/tasks/request-approval"
    call("POST", send, "ravi", 409, json={"task_ids": ids})  # not Ravi's
    assert call("POST", send, "asha", json={"task_ids": ids}) == {"sent": 2}
    call("POST", send, "asha", 409, json={"task_ids": ids})
    imported(1, first=8)  # live 13:30: only shares what is left
    assert ist_times("asha") == [*before, [("12:00", "13:30")]]

    pending = "/api/our-tasks/approvals/pending"
    assert {t["task_id"] for t in call("GET", pending, "ops")} == set(ids)
    assert len(call("GET", pending, "boss")) == 2 and call("GET", pending, "ravi") == []
    decide = "/api/our-tasks/tasks/{}/approval-decision".format
    call("POST", decide(ids[0]), "asha", 403, json={"decision": "approve", "approved_by": "operations"})
    done = call("POST", decide(ids[0]), "ops", json={"decision": "approve", "approved_by": "operations"})
    assert done["approval_request"]["status"] == "approved"
    call("POST", decide(ids[0]), "ops", 409, json={"decision": "approve", "approved_by": "operations"})
    call("POST", decide(ids[1]), "ops", json={"decision": "reject", "remarks": "Wrong colour"})
    assert run(db.our_tasks.count_documents({"parent_task_id": ids[1], "assigned_to": "asha", "status": "pending"})) == 1
    assert call("GET", pending, "ops") == []
    assert call("POST", send, "asha", json={"task_ids": ids}) == {"sent": 1}  # the rejected one, again
    assert ist_times("asha")[:2] == before


def test_deployment_history_by_developer(shop):
    ready(shop)
    scan("asha", shop)
    everything = call("GET", f"{API}/deployments", "ops")
    assert [d["user_id"] for d in everything["developers"]] == ["asha", "ravi"]
    mine = call("GET", f"{API}/deployments", "ops", params={"developer": "ravi"})
    assert 0 < mine["total"] < everything["total"] and mine["developers"] == everything["developers"]
    assert all("ravi" in [d["user_id"] for d in r["developers"]] for r in mine["items"])
    # An employee can't use the filter to find out what a colleague worked on.
    call("GET", f"{API}/deployments", "asha", 403, params={"developer": "ravi"})
    own = call("GET", f"{API}/deployments", "asha", params={"developer": "asha"})
    assert own["total"] and "developers" not in own

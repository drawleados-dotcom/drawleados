"""
Git Info — the background scanner.

A job walks a repository in two steps, both resumable after a restart or a
GitHub rate limit because every step is saved:

  1. list    every deployment of the configured production job / environment,
             with its real outcome (git_deployments)
  2. import  successful deployments oldest first: what changed since the
             previous successful one, who wrote it, a few short task
             summaries (git_tasks)

Only step 2 creates tasks, and only for a deployment proven successful, a
repository mapped to a project, and commits whose GitHub author is an
employee's connected account.
"""
import asyncio
import logging
import re
import uuid
from datetime import timedelta
from typing import Optional

from pymongo import ReturnDocument, UpdateOne

from git_info_ai import summarise
from git_info_core import (
    AuthExpired, GitHubClient, GitHubError, RateLimited, account_token, enqueue, get_settings,
    ist_day, iso, now, parse_dt, redact, stable_id,
)

logger = logging.getLogger("git_info")

LOCK_MINUTES = 10
SLICE_SECONDS = 45        # a long scan yields, so other repositories still sync
MAX_ATTEMPTS = 5
MAX_COMMIT_PAGES = 30     # 3,000 commits in one deployment
USABLE = {"connected": True, "enabled": True, "status": "connected"}  # accounts a sync may use
TERMINAL = ("success", "failed", "cancelled", "unverified")

NON_PRODUCTION_RE = re.compile(r"\b(stag(e|ing)|preview|dev|development|test(ing)?|qa|uat|sandbox)\b", re.I)
DEPLOY_WORD_RE = re.compile(r"(deploy|release|publish|prod|rollout|ship|live)", re.I)


class Stop(Exception):
    """The job must not continue (cancelled, disabled, or lock lost)."""


class Context:
    def __init__(self, db, job: dict, repo: dict, owner: str, settings: dict):
        self.db, self.job, self.repo, self.owner, self.settings = db, job, repo, owner, settings
        self.gh: Optional[GitHubClient] = None
        self._beat_at = None

    async def beat(self, force: bool = False):
        """Keep the lock, and notice a cancel / disable quickly."""
        if not force and self._beat_at and now() - self._beat_at < timedelta(seconds=10):
            return
        self._beat_at = now()
        held = await self.db.git_repositories.find_one_and_update(
            {"repo_id": self.repo["repo_id"], "lock_owner": self.owner},
            {"$set": {"lock_until": iso(now() + timedelta(minutes=LOCK_MINUTES))}},
        )
        if not held:
            raise Stop("Another worker took over")
        if not held.get("enabled"):
            raise Stop("Repository sync is switched off")
        if held.get("evidence_version") != self.repo.get("evidence_version"):
            raise Stop("The deployment settings changed")
        if not (await get_settings(self.db))["enabled"]:
            raise Stop("Git Info is switched off")
        job = await self.db.git_sync_jobs.find_one({"job_id": self.job["job_id"]}, {"status": 1})
        if not job or job["status"] != "running":
            raise Stop("Cancelled")

    async def save(self, **fields):
        self.job.update(fields)
        await self.db.git_sync_jobs.update_one({"job_id": self.job["job_id"]}, {"$set": {**fields, "updated_at": iso()}})

    async def count(self, **by):
        by = {k: v for k, v in by.items() if v}
        if by:
            await self.db.git_sync_jobs.update_one(
                {"job_id": self.job["job_id"]}, {"$inc": {f"counts.{k}": v for k, v in by.items()}})


# ------------------------------------------------------------------ worker
async def git_worker_loop():
    """Started from server.py. Idle (one small read) while Git Info is off."""
    from server import db
    while True:
        busy = False
        try:
            busy = await worker_tick(db)
        except Exception:
            logger.exception("Git Info worker tick failed")
        await asyncio.sleep(1 if busy else 15)


async def worker_tick(db) -> bool:
    settings = await get_settings(db)
    if not settings["enabled"]:
        return False
    await _queue_due_polls(db, settings)
    stale = iso(now() - timedelta(minutes=LOCK_MINUTES + 1))
    jobs = await db.git_sync_jobs.find(
        {"$or": [{"status": "queued", "next_run_at": {"$lte": iso()}},
                 {"status": "running", "updated_at": {"$lt": stale}}]},
        {"_id": 0},
    ).sort("next_run_at", 1).to_list(200)
    for job in jobs:
        if job["type"] == "auto" and await db.git_sync_jobs.find_one(
                {"repo_id": job["repo_id"], "type": {"$ne": "auto"}, "status": {"$in": ["queued", "running"]}}):
            continue  # the running scan comes first; this one stays queued
        owner = uuid.uuid4().hex
        repo = await db.git_repositories.find_one_and_update(
            {"repo_id": job["repo_id"], "$or": [{"lock_until": None}, {"lock_until": {"$lt": iso()}}]},
            {"$set": {"lock_owner": owner, "lock_until": iso(now() + timedelta(minutes=LOCK_MINUTES))}},
            projection={"_id": 0}, return_document=ReturnDocument.AFTER,
        )
        if not repo:
            continue
        try:
            claimed = await db.git_sync_jobs.find_one_and_update(
                {"job_id": job["job_id"], "status": job["status"], "updated_at": job.get("updated_at")},
                {"$set": {"status": "running", "started_at": job.get("started_at") or iso(), "updated_at": iso()}},
                projection={"_id": 0}, return_document=ReturnDocument.AFTER,
            )
            if claimed:
                await run_job(db, claimed, repo, owner, settings)
                return True
        finally:
            await db.git_repositories.update_one(
                {"repo_id": job["repo_id"], "lock_owner": owner}, {"$set": {"lock_owner": None, "lock_until": None}})
    return False


async def _queue_due_polls(db, settings: dict):
    """Catches anything a missed webhook would have reported."""
    for _ in range(50):
        repo = await db.git_repositories.find_one_and_update(
            {"enabled": True, "next_poll_at": {"$lte": iso()}},
            {"$set": {"next_poll_at": iso(now() + timedelta(minutes=max(5, int(settings["poll_minutes"]))))}},
        )
        if not repo:
            return
        # Nobody can read it right now (switched off, or needs reconnecting):
        # don't fill the sync history with the same failure every half hour.
        if await db.git_accounts.find_one({"account_id": {"$in": repo.get("linked_account_ids") or []}, **USABLE}):
            await enqueue(db, repo["repo_id"], "auto")


async def run_job(db, job: dict, repo: dict, owner: str, settings: dict):
    ctx = Context(db, job, repo, owner, settings)
    try:
        await ctx.beat(force=True)
        account = await _open_client(ctx)
        try:
            done = await _run_slice(ctx)
        finally:
            await ctx.gh.__aexit__()
        if not done:
            await _requeue(ctx, iso())
            return
        await ctx.save(status="completed", phase="done", finished_at=iso(), error=None)
        fields = {"last_sync_at": iso(), "last_success_at": iso(), "last_error": None, "last_account_id": account}
        if job["type"] == "initial":
            fields["history_scanned_at"] = iso()
        await db.git_repositories.update_one({"repo_id": repo["repo_id"]}, {"$set": fields})
    except Stop as e:
        await db.git_sync_jobs.update_one(
            {"job_id": job["job_id"], "status": "running"},
            {"$set": {"status": "cancelled", "error": str(e), "finished_at": iso(), "updated_at": iso()}})
    except RateLimited as e:
        await _requeue(ctx, iso(e.reset_at), phase="waiting for GitHub's rate limit")
    except Exception as e:
        if not isinstance(e, GitHubError):
            logger.exception(f"Git Info job {job['job_id']} failed")
        message = redact(str(e))[:300] if isinstance(e, GitHubError) else "Unexpected error while syncing"
        attempts = job["attempts"] + 1
        permanent = isinstance(e, AuthExpired) or (isinstance(e, GitHubError) and 400 <= e.status < 500)
        if permanent or attempts >= MAX_ATTEMPTS:
            await ctx.save(status="failed", error=message, attempts=attempts, finished_at=iso())
        else:
            await _requeue(ctx, iso(now() + timedelta(minutes=2 ** attempts)), attempts=attempts, error=message)
        await db.git_repositories.update_one(
            {"repo_id": repo["repo_id"]}, {"$set": {"last_sync_at": iso(), "last_error": message}})


async def _requeue(ctx: Context, at: str, **fields):
    """Back to the queue with its progress. If an identical job is already
    waiting, that one would restart the listing, so it is dropped instead."""
    await ctx.db.git_sync_jobs.delete_many(
        {"repo_id": ctx.repo["repo_id"], "type": ctx.job["type"], "status": "queued", "job_id": {"$ne": ctx.job["job_id"]}})
    # An event that arrived mid-run may be newer than the pages already listed.
    if ctx.job["type"] == "auto" and ctx.job.get("listed"):
        fields = {**fields, "listed": False, "cursor": 1}
    await ctx.db.git_sync_jobs.update_one(
        {"job_id": ctx.job["job_id"], "status": "running"},
        {"$set": {"status": "queued", "next_run_at": at, "updated_at": iso(), **fields}})


async def _open_client(ctx: Context) -> str:
    """The configuring employee's access first, then any other linked one."""
    accounts = await ctx.db.git_accounts.find(
        {"account_id": {"$in": ctx.repo.get("linked_account_ids") or []}, **USABLE}, {"_id": 0},
    ).to_list(50)
    accounts.sort(key=lambda a: a["account_id"] != ctx.repo.get("config_account_id"))
    error: GitHubError = AuthExpired("No connected GitHub account can read this repository")
    for a in accounts:
        client = None
        try:
            client = GitHubClient(await account_token(ctx.db, a["account_id"]), on_request=ctx.beat)
            info = await client.get(f"/repositories/{ctx.repo['github_repo_id']}")
        except (RateLimited, Stop):
            if client:
                await client.__aexit__()
            raise
        except GitHubError as e:
            if client:
                await client.__aexit__()
            error = e
            if e.status not in (401, 403, 404):
                raise
            continue
        if info["full_name"] != ctx.repo["full_name"]:  # renamed or transferred
            fields = {"full_name": info["full_name"], "name": info["name"], "html_url": info["html_url"]}
            await ctx.db.git_repositories.update_one({"repo_id": ctx.repo["repo_id"]}, {"$set": fields})
            ctx.repo.update(fields)
        ctx.gh = client
        return a["account_id"]
    raise error


async def _run_slice(ctx: Context) -> bool:
    """True when the job is finished, False when its time slice ran out."""
    deadline = now() + timedelta(seconds=SLICE_SECONDS)
    db, rid = ctx.db, ctx.repo["repo_id"]
    if not ctx.job.get("listed"):
        await ctx.save(phase="reading deployments")
        if not await _list_deployments(ctx, deadline):
            return False
        if ctx.job["type"] != "auto":
            # A requested scan also covers what automatic sync left out, and
            # retries work whose developer or project was unknown before.
            await db.git_deployments.update_many(
                {"repo_id": rid, "status": "success", "$or": [
                    {"import_state": {"$in": ["not_imported", "failed", "unmapped", "unverified"]}},
                    {"has_unassigned": True}]},
                {"$set": {"import_state": "pending", "plan": None}})
        pending = await db.git_deployments.count_documents({"repo_id": rid, "import_state": "pending"})
        await ctx.save(listed=True, phase="importing work", total=pending, processed=0)

    while True:
        dep = await db.git_deployments.find_one(
            {"repo_id": rid, "import_state": "pending"}, {"_id": 0}, sort=[("deployed_at", 1), ("deployment_id", 1)])
        if not dep:
            return True
        if now() >= deadline:
            return False
        await ctx.beat(force=True)
        try:
            await _import_deployment(ctx, dep)
        except (Stop, GitHubError):
            raise
        except Exception:
            logger.exception(f"Git Info could not import {dep['deployment_id']}")
            await _finish(ctx, dep, "failed", error="Could not read this deployment's changes")
            await ctx.count(failed=1)
        await db.git_sync_jobs.update_one(
            {"job_id": ctx.job["job_id"]}, {"$inc": {"processed": 1}, "$set": {"updated_at": iso()}})


# -------------------------------------------------------- 1. deployments
async def _list_deployments(ctx: Context, deadline) -> bool:
    ev, repo = ctx.repo["evidence"], ctx.repo["full_name"]
    auto = ctx.job["type"] == "auto"
    if ev["method"] == "environment":
        pages = ctx.gh.pages(f"/repos/{repo}/deployments", start=ctx.job["cursor"], max_pages=1000,
                             environment=ev["environment"])
        read = _read_environment_deployment
    else:
        # No filters in the query: a filtered run list stops at 1,000 results.
        pages = ctx.gh.pages(f"/repos/{repo}/actions/workflows/{ev['workflow_id']}/runs", key="workflow_runs",
                             start=ctx.job["cursor"], max_pages=1000)
        read = _read_workflow_run
    since = ctx.repo.get("auto_since") or iso()
    async for page, items in pages:
        reached_known = False
        for item in items:
            doc, was_known = await read(ctx, item)
            if doc is None:
                continue
            if was_known or (doc["status"] == "success" and doc["deployed_at"] < since):
                reached_known = True
        await ctx.save(cursor=page + 1)
        if auto and reached_known:
            break
        if now() >= deadline and len(items) == 100:
            return False
    return True


async def _store_deployment(ctx: Context, known: Optional[dict], doc: dict) -> dict:
    rid = ctx.repo["repo_id"]
    doc = {**doc, "repo_id": rid, "evidence_version": ctx.repo.get("evidence_version"), "updated_at": iso()}
    doc["deployed_day"] = ist_day(doc["deployed_at"])
    if doc["status"] == "success":
        if known and known.get("import_state") in ("done", "no_changes"):
            doc["import_state"] = known["import_state"]
        else:
            # A requested scan lists newest first, so nothing may be imported
            # until the list is complete: each deployment is compared with the
            # one before it. _run_slice releases them.
            new = ctx.job["type"] == "auto" and doc["deployed_at"] >= (ctx.repo.get("auto_since") or iso())
            doc["import_state"] = "pending" if new else "not_imported"
    else:
        doc["import_state"] = "none"
    await ctx.db.git_deployments.update_one(
        {"deployment_id": doc["deployment_id"]},
        {"$set": doc, "$setOnInsert": {"created_at": iso(), "task_count": 0, "has_unassigned": False}}, upsert=True)
    if doc["status"] in TERMINAL:
        await ctx.count(deployments=1, unverified=int(doc["status"] == "unverified"),
                        failed_deployments=int(doc["status"] in ("failed", "cancelled")))
    if doc["status"] == "unverified":
        await _review(ctx, doc["deployment_id"], "unverified_deployment", "evidence", note=doc.get("note"))
    else:
        await ctx.db.git_review_items.update_many(
            {"deployment_id": doc["deployment_id"], "kind": "unverified_deployment", "status": "open"},
            {"$set": {"status": "resolved", "updated_at": iso()}})
    if doc["status"] == "in_progress" and doc["deployed_at"] > iso(now() - timedelta(hours=6)):
        soon = iso(now() + timedelta(minutes=2))
        await ctx.db.git_repositories.update_one(
            {"repo_id": rid, "next_poll_at": {"$gt": soon}}, {"$set": {"next_poll_at": soon}})
    return doc


async def _known(ctx: Context, dep_id: str) -> tuple:
    known = await ctx.db.git_deployments.find_one({"deployment_id": dep_id}, {"_id": 0})
    settled = bool(known and known["status"] in TERMINAL
                   and known.get("evidence_version") == ctx.repo.get("evidence_version"))
    return known, settled


def job_matches(name: str, wanted: list) -> bool:
    """`deploy`, a matrix leg `deploy (eu)`, or a called workflow `x / deploy`."""
    name = (name or "").strip().lower()
    return any(name == w or name.startswith(f"{w} (") or name.endswith(f"/ {w}")
               for w in (str(x).strip().lower() for x in wanted) if w)


async def _read_workflow_run(ctx: Context, run: dict) -> tuple:
    """The outcome of the named production job, not of the run: a green build
    whose deploy job was skipped is not a deployment."""
    ev, repo = ctx.repo["evidence"], ctx.repo["full_name"]
    if run.get("head_branch") != ev["branch"] or run.get("event") in ("pull_request", "pull_request_target"):
        return None, False
    dep_id = stable_id("gdep", ctx.repo["repo_id"], "run", run["id"])
    known, settled = await _known(ctx, dep_id)
    attempt = run.get("run_attempt") or 1
    if settled and known.get("run_attempt") == attempt:
        return known, True

    status, note = "unverified", None
    done_at = run.get("updated_at") or run["created_at"]
    if run.get("conclusion") in ("skipped", "startup_failure", "action_required", "stale"):
        status = "failed"
    else:
        try:
            jobs = [j async for _, items in ctx.gh.pages(
                f"/repos/{repo}/actions/runs/{run['id']}/jobs", key="jobs", max_pages=5) for j in items]
        except (RateLimited, AuthExpired):
            raise
        except GitHubError as e:
            if e.status not in (404, 410):
                raise
            jobs = []
        named = [j for j in jobs if job_matches(j.get("name"), ev["job_names"])]
        results = {j.get("conclusion") for j in named}
        if named and results == {"success"}:
            status = "success"
            done_at = max(j["completed_at"] for j in named)
        elif run.get("status") != "completed":
            status = "in_progress"
        elif named:
            status = "cancelled" if "cancelled" in results and "failure" not in results else "failed"
        elif run.get("conclusion") == "failure":
            status = "failed"
        elif run.get("conclusion") == "cancelled":
            status = "cancelled"
        else:
            note = "This run has no job matching the configured production deployment job"
    return await _store_deployment(ctx, known, {
        "deployment_id": dep_id, "source": "workflow", "run_id": run["id"], "run_number": run.get("run_number"),
        "run_attempt": attempt, "sha": run["head_sha"], "branch": run.get("head_branch"), "status": status, "note": note,
        "deployed_at": iso(parse_dt(done_at)), "html_url": run.get("html_url"),
        "triggered_by": (run.get("actor") or {}).get("login"),
    }), False


async def _read_environment_deployment(ctx: Context, d: dict) -> tuple:
    dep_id = stable_id("gdep", ctx.repo["repo_id"], "env", d["id"])
    known, settled = await _known(ctx, dep_id)
    if settled:
        return known, True
    states = [s async for _, items in ctx.gh.pages(
        f"/repos/{ctx.repo['full_name']}/deployments/{d['id']}/statuses", max_pages=3) for s in items]
    good = [s for s in states if s["state"] == "success"]
    latest = states[0]["state"] if states else None  # newest first
    at, note = d["created_at"], None
    if good:  # a later deployment turns this one "inactive"; it still happened
        status, at = "success", min(s["created_at"] for s in good)
    elif latest in ("failure", "error"):
        status = "failed"
    elif latest in ("queued", "pending", "in_progress") or not states:
        recent = parse_dt(d["created_at"]) > now() - timedelta(days=1)
        status = "in_progress" if recent else "unverified"
    else:
        status = "unverified"
    if status == "unverified":
        note = "GitHub has no success status for this deployment"
    url = next((s.get("log_url") or s.get("target_url") for s in good if s.get("log_url") or s.get("target_url")), None)
    return await _store_deployment(ctx, known, {
        "deployment_id": dep_id, "source": "environment", "github_deployment_id": d["id"], "sha": d["sha"],
        "branch": d.get("ref"), "status": status, "note": note, "deployed_at": iso(parse_dt(at)),
        "html_url": url if str(url or "").startswith("https://") else f"{ctx.repo['html_url']}/deployments",
        "triggered_by": (d.get("creator") or {}).get("login"),
    }), False


# ------------------------------------------------------------- 2. import
async def _finish(ctx: Context, dep: dict, state: str, **fields):
    await ctx.db.git_deployments.update_one(
        {"deployment_id": dep["deployment_id"]},
        {"$set": {"import_state": state, "plan": None, "updated_at": iso(), **fields}})


async def _review(ctx: Context, dep_id: str, kind: str, key: str, **fields):
    await ctx.db.git_review_items.update_one(
        {"review_id": stable_id("grev", dep_id, kind, key)},
        {"$set": {"status": "open", "updated_at": iso(), **fields},
         "$setOnInsert": {"repo_id": ctx.repo["repo_id"], "deployment_id": dep_id, "kind": kind, "created_at": iso()}},
        upsert=True)


async def _import_deployment(ctx: Context, dep: dict):
    db, repo = ctx.db, ctx.repo
    project = await db.projects.find_one(
        {"project_id": repo.get("project_id")}, {"_id": 0, "project_id": 1, "name": 1, "departments": 1},
    ) if repo.get("project_id") else None
    if not project:
        await _review(ctx, dep["deployment_id"], "unmapped_repository", "project")
        await _finish(ctx, dep, "unmapped")
        await ctx.count(skipped=1)
        return
    await db.git_review_items.update_many(
        {"deployment_id": dep["deployment_id"], "kind": "unmapped_repository", "status": "open"},
        {"$set": {"status": "resolved", "updated_at": iso()}})

    plan = dep.get("plan")
    if not plan:
        plan = await _plan(ctx, dep, project)
        if plan is None:
            return
        # Saved before anything is created: after a crash the same tasks are
        # written again under the same ids instead of being re-worded.
        await db.git_deployments.update_one({"deployment_id": dep["deployment_id"]}, {"$set": {"plan": plan}})

    tasks = plan["tasks"]
    if tasks:
        await ctx.beat(force=True)
        res = await db.git_tasks.bulk_write(
            [UpdateOne({"task_id": t["task_id"]}, {"$setOnInsert": t}, upsert=True) for t in tasks])
        await db.git_commits.bulk_write([
            UpdateOne({"repo_id": repo["repo_id"], "sha": sha},
                      {"$setOnInsert": {"task_id": t["task_id"], "deployment_id": dep["deployment_id"],
                                        "user_id": t["assigned_to"], "imported_at": iso()}}, upsert=True)
            for t in tasks for sha in t["git"]["commit_shas"]])
        await ctx.count(imported=res.upserted_count)

    for r in plan["reviews"]:
        await _review(ctx, dep["deployment_id"], r["kind"], r["key"], **r["fields"])
    open_keys = [stable_id("grev", dep["deployment_id"], r["kind"], r["key"]) for r in plan["reviews"]]
    await db.git_review_items.update_many(
        {"deployment_id": dep["deployment_id"], "status": "open", "review_id": {"$nin": open_keys}},
        {"$set": {"status": "resolved", "updated_at": iso()}})
    await ctx.count(skipped=plan["skipped"], duplicates=plan["duplicates"],
                    unverified=sum(1 for r in plan["reviews"] if r["kind"] == "history_gap"))

    total = await db.git_tasks.count_documents({"git.deployment_id": dep["deployment_id"]})
    titles = await db.git_tasks.find({"git.deployment_id": dep["deployment_id"]}, {"task_name": 1}).to_list(6)
    waiting = any(r["kind"] == "unidentified_developer" for r in plan["reviews"]) or plan["disabled"]
    await _finish(
        ctx, dep, "done" if total else "no_changes", task_count=total, commit_count=plan["commit_count"],
        base_sha=plan["base_sha"], project_id=project["project_id"], project_name=project.get("name"),
        has_unassigned=bool(waiting), developers=plan["developers"], error=None,
        summary="; ".join(t["task_name"] for t in titles[:5]) + ("…" if len(titles) > 5 else "") if titles else (
            "Deployed work is waiting for a connected developer" if waiting else "No new changes"))


async def _plan(ctx: Context, dep: dict, project: dict) -> Optional[dict]:
    db, repo = ctx.db, ctx.repo
    base = await db.git_deployments.find_one(
        {"repo_id": repo["repo_id"], "status": "success", "deployed_at": {"$lt": dep["deployed_at"]}},
        {"sha": 1}, sort=[("deployed_at", -1)])
    reviews = []
    try:
        commits, gap = await _changes(ctx, base["sha"] if base else None, dep)
    except (RateLimited, AuthExpired):
        raise
    except GitHubError as e:
        if e.status not in (404, 409, 422):
            raise
        await _review(ctx, dep["deployment_id"], "unverified_deployment", "changes",
                      note="GitHub no longer has the commits for this deployment")
        await _finish(ctx, dep, "unverified")
        await ctx.count(unverified=1)
        return None
    if gap:
        reviews.append({"kind": "history_gap", "key": "history", "fields": {
            "note": "Earlier work has no deployment record on GitHub, so only this deployment's own commit was imported"}})

    seen = {c["sha"] async for c in db.git_commits.find(
        {"repo_id": repo["repo_id"], "sha": {"$in": [c["sha"] for c in commits]}}, {"sha": 1})}
    prs, by_author, skipped = {}, {}, 0
    for c in commits:
        if c["sha"] in seen:
            continue
        message, author = c["commit"]["message"], c.get("author") or {}
        if len(c.get("parents") or []) > 1 or author.get("type") == "Bot" or str(author.get("login", "")).endswith("[bot]"):
            skipped += 1
            continue
        by_author.setdefault(
            author.get("id") or f"name:{(c['commit'].get('author') or {}).get('name') or 'Unknown'}", []
        ).append({"sha": c["sha"], "message": message, "login": author.get("login"),
                  "date": (c["commit"].get("author") or {}).get("date"), "pr": _pr_number(message)})

    ids = [k for k in by_author if isinstance(k, int)]
    accounts = {a["github_user_id"]: a async for a in db.git_accounts.find(
        {"github_user_id": {"$in": ids}, "connected": True}, {"_id": 0})}
    users = {u["user_id"]: u async for u in db.users.find(
        {"user_id": {"$in": [a["user_id"] for a in accounts.values()]}},
        {"_id": 0, "user_id": 1, "name": 1, "is_active": 1, "status": 1})}

    tasks, developers, disabled = [], [], False
    for key, group in by_author.items():
        account = accounts.get(key)
        user = users.get(account["user_id"]) if account else None
        if not user:
            login = group[0]["login"]
            reviews.append({"kind": "unidentified_developer", "key": str(key), "fields": {
                "github_user_id": key if isinstance(key, int) else None,
                "login": login or redact(str(key)[5:])[:80], "commit_count": len(group),
                "note": "No employee has connected this GitHub account" if login
                        else "These commits aren't linked to any GitHub account"}})
            skipped += len(group)
            continue
        if (not account.get("enabled") or not account.get("auto_complete")
                or user.get("is_active") is False or user.get("status") == "inactive"):
            disabled, skipped = True, skipped + len(group)
            continue
        work = []
        for c in group:
            detail = await ctx.gh.get(f"/repos/{repo['full_name']}/commits/{c['sha']}")
            c["files"] = [{k: f.get(k) for k in ("filename", "patch")} for f in detail.get("files") or []]
            if not c["files"]:  # an empty "retry deploy" commit is not work
                skipped += 1
                continue
            c.update(additions=(detail.get("stats") or {}).get("additions", 0),
                     deletions=(detail.get("stats") or {}).get("deletions", 0))
            if c["pr"] and c["pr"] not in prs:
                prs[c["pr"]] = await _pull_request(ctx, c["pr"])
            work.append(c)
        if not work:
            continue
        developers.append({"user_id": user["user_id"], "name": user.get("name"), "login": account["login"]})
        for s in await summarise(project.get("name") or repo["full_name"], work, prs, ctx.settings, ctx.beat):
            tasks.append(_task(repo, dep, project, account, s))
    return {"tasks": tasks, "reviews": reviews, "skipped": skipped, "duplicates": len(seen), "disabled": disabled,
            "commit_count": len(commits), "base_sha": base["sha"] if base else None, "developers": developers}


async def _changes(ctx: Context, base: Optional[str], dep: dict) -> tuple:
    """(commits this deployment introduced, whether earlier history is unknown)"""
    repo, head = ctx.repo["full_name"], dep["sha"]
    if base == head:
        return [], False
    if base:
        out = []
        for page in range(1, MAX_COMMIT_PAGES + 1):
            data = await ctx.gh.get(f"/repos/{repo}/compare/{base}...{head}", per_page=100, page=page)
            out += data.get("commits") or []
            if len(out) >= data.get("total_commits", 0) or not data.get("commits"):
                break
        return out, False
    # First known deployment. Only when GitHub still has the very first one
    # can everything before it be said to have gone live with it.
    complete = dep["source"] == "environment" or await ctx.db.git_deployments.find_one(
        {"repo_id": ctx.repo["repo_id"], "source": "workflow", "run_number": 1})
    if complete:
        return [c async for _, items in ctx.gh.pages(
            f"/repos/{repo}/commits", sha=head, max_pages=MAX_COMMIT_PAGES) for c in items][::-1], False
    return [await ctx.gh.get(f"/repos/{repo}/commits/{head}")], True


def _pr_number(message: str) -> Optional[int]:
    m = re.search(r"\(#(\d+)\)\s*$", message.split("\n")[0])
    return int(m.group(1)) if m else None


async def _pull_request(ctx: Context, number: int) -> Optional[dict]:
    try:
        pr = await ctx.gh.get(f"/repos/{ctx.repo['full_name']}/pulls/{number}")
    except (RateLimited, AuthExpired):
        raise
    except GitHubError:
        return None  # an issue number, or no permission: only extra context
    return {"title": pr.get("title") or "", "body": pr.get("body") or ""}


def _task(repo: dict, dep: dict, project: dict, account: dict, s: dict) -> dict:
    """Same field names as an our_tasks document, so My Tasks can show it as
    is. The timer is empty on purpose: a deployment says nothing about hours."""
    shas = [c["sha"] for c in s["commits"]]
    depts = project.get("departments") or []
    return {
        "task_id": stable_id("gt", dep["deployment_id"], account["user_id"], *sorted(shas)),
        "task_name": s["title"], "description": s["description"], "status": "completed", "source": "github",
        "type": "development", "priority": "medium",
        "assigned_to": account["user_id"], "assigned_by": None, "created_by": None,
        "project_id": project["project_id"], "project_name": project.get("name"),
        "department": repo.get("department") or (depts[0] if len(depts) == 1 else None),
        "category": repo.get("category"),
        "completed_at": dep["deployed_at"], "completed_day": ist_day(dep["deployed_at"]),
        "work_link": f"{repo['html_url']}/commit/{shas[-1]}", "due_date": None, "recurrence": "none",
        "time_tracking": {"total_seconds": 0, "status": "not_started", "sessions": []},
        "git": {
            "repo_id": repo["repo_id"], "repository": repo["full_name"], "account_id": account["account_id"],
            "account_login": account["login"], "deployment_id": dep["deployment_id"],
            "deployment_url": dep.get("html_url"), "commit_shas": shas, "summary_by": s["by"],
        },
        "imported_at": iso(),
    }

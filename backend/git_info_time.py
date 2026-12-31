"""
Git Info — start and end times for imported tasks.

A deployment says when work went live, not when it was done. The times here are
an estimate: the employee's clocked-in time that day, up to the last deployment
and without breaks or time already tracked on other tasks, shared equally
between that day's imported tasks in the order they went live.

They are worked out when tasks are read, and saved on the task only when it is
sent for approval. After that they never move, and the tasks still open share
what is left of the day. A day without clocked-in time gets no times.
"""
from datetime import datetime, timedelta

from git_info_core import IST, iso, now, parse_dt

NO_TIME = {"total_seconds": 0, "status": "not_started", "sessions": []}


def _clock(value):
    """Attendance keeps a chosen time as the office wall clock (whole minutes,
    labelled UTC); a time taken from the server clock is real UTC."""
    d = parse_dt(value)
    if d and not d.second and not d.microsecond:
        return d.replace(tzinfo=IST)
    return d


def _attendance(rec: dict) -> tuple:
    """(clocked-in intervals, breaks); an open one ends now."""
    pairs = [(s.get("clock_in"), s.get("clock_out")) for s in rec.get("sessions") or []]
    if rec.get("clock_in") and (rec["clock_in"], rec.get("clock_out")) not in pairs:
        pairs.append((rec["clock_in"], rec.get("clock_out")))
    breaks = [(b.get("start_time"), b.get("end_time")) for b in rec.get("breaks") or []]
    if not breaks or rec.get("is_manual"):  # HR corrects the lunch fields only
        breaks = [(rec.get("lunch_start"), rec.get("lunch_end"))]
    return tuple([(_clock(a), _clock(b) or now()) for a, b in group if a] for group in (pairs, breaks))


def subtract(intervals: list, busy: list) -> list:
    """The parts of `intervals` not covered by `busy`."""
    free = sorted(i for i in intervals if i[1] > i[0])
    for b0, b1 in busy:
        if b1 <= b0:
            continue
        free = [p for a, b in free for p in ((a, min(b, b0)), (max(a, b1), b)) if p[1] > p[0]]
    merged = []
    for a, b in sorted(free):
        if merged and a <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(b, merged[-1][1]))
        else:
            merged.append((a, b))
    return merged


def share(free: list, n: int) -> list:
    """`free` cut into n equal parts, on whole minutes. A part that crosses a
    gap has several sessions, exactly like a paused timer. [] = too little time."""
    free = [(a.replace(second=0, microsecond=0), b.replace(second=0, microsecond=0)) for a, b in free]
    free = [(a, b) for a, b in free if b > a]
    total = sum(int((b - a).total_seconds()) // 60 for a, b in free)
    if n < 1 or total < n:
        return []
    out = []
    for i in range(n):
        lo, hi, at, part = total * i // n, total * (i + 1) // n, 0, []
        for a, b in free:
            size = int((b - a).total_seconds()) // 60
            s, e = max(lo, at), min(hi, at + size)
            if e > s:
                part.append((a + timedelta(minutes=s - at), a + timedelta(minutes=e - at)))
            at += size
        out.append(part)
    return out


def _tracking(part: list, user_id: str) -> dict:
    sessions = [{"start": iso(a), "end": iso(b), "duration_seconds": int((b - a).total_seconds()), "user_id": user_id}
                for a, b in part]
    return {"total_seconds": sum(s["duration_seconds"] for s in sessions), "status": "finished", "auto": True, "sessions": sessions}


def _sessions(task: dict, user_id: str = None) -> list:
    out = []
    for s in (task.get("time_tracking") or {}).get("sessions") or []:
        start = parse_dt(s.get("start"))
        if start and (not user_id or s.get("user_id") in (None, user_id)):
            out.append((start, parse_dt(s.get("end")) or now()))
    return out


async def fill_times(db, rows: list) -> list:
    """Sets time_tracking on every row that has no saved times yet."""
    wanted = {(t["assigned_to"], t["completed_day"]) for t in rows if not t.get("time_saved_at")}
    if not wanted:
        return rows
    users, days = sorted({u for u, _ in wanted}), sorted({d for _, d in wanted})
    first = datetime.strptime(days[0], "%Y-%m-%d").replace(tzinfo=IST)
    last = datetime.strptime(days[-1], "%Y-%m-%d").replace(tzinfo=IST) + timedelta(days=1)

    # Everything of those days, not only the rows being shown: a filter or a
    # page boundary must not change anyone's times.
    by_day = {}
    async for t in db.git_tasks.find(
            {"assigned_to": {"$in": users}, "completed_day": {"$gte": days[0], "$lte": days[-1]}},
            {"_id": 0, "task_id": 1, "assigned_to": 1, "completed_day": 1, "completed_at": 1, "time_tracking": 1, "time_saved_at": 1}):
        by_day.setdefault((t["assigned_to"], t["completed_day"]), []).append(t)

    clocked = {}
    async for rec in db.attendance.find(
            {"user_id": {"$in": users}, "date": {
                "$gte": datetime.fromisoformat(f"{days[0]}T00:00:00+00:00"),
                "$lt": datetime.fromisoformat(f"{days[-1]}T00:00:00+00:00") + timedelta(days=1)}},
            {"_id": 0, "user_id": 1, "date": 1, "clock_in": 1, "clock_out": 1, "sessions": 1, "breaks": 1,
             "lunch_start": 1, "lunch_end": 1, "is_manual": 1}):
        clocked[(rec["user_id"], rec["date"].strftime("%Y-%m-%d"))] = _attendance(rec)

    tracked = {u: [] for u in users}
    async for t in db.our_tasks.find(
            {"assigned_to": {"$in": users}, "time_tracking.sessions.start": {
                "$gte": iso(first - timedelta(days=1)), "$lt": iso(last)}},
            {"_id": 0, "assigned_to": 1, "time_tracking.sessions": 1}):
        tracked[t["assigned_to"]] += _sessions(t, t["assigned_to"])

    times = {}
    for key in wanted & clocked.keys():
        group = sorted(by_day.get(key, []), key=lambda t: (t["completed_at"], t["task_id"]))
        waiting = [t for t in group if not t.get("time_saved_at")]
        if not waiting:
            continue
        intervals, breaks = clocked[key]
        until = parse_dt(waiting[-1]["completed_at"])
        saved = [s for t in group if t.get("time_saved_at") for s in _sessions(t)]
        free = subtract([(a, min(b, until)) for a, b in intervals], breaks + saved + tracked[key[0]])
        for t, part in zip(waiting, share(free, len(waiting))):
            times[t["task_id"]] = _tracking(part, key[0])
    for t in rows:
        if not t.get("time_saved_at"):
            t["time_tracking"] = times.get(t["task_id"]) or dict(NO_TIME)
    return rows

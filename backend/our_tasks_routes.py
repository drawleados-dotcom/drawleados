"""
Our Tasks Routes - Team-wide task management for all users
Similar to BDE Tasks but accessible to all team members
"""
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field
from typing import Optional, List, Dict, Any
from datetime import datetime, timezone, timedelta
import uuid
import asyncio

from access import has_hr_access, has_operations_access
from internal_request import InternalRequest
from ad_tasks_routes import AdFilePayload, parse_image

our_tasks_router = APIRouter(prefix="/our-tasks", tags=["Our Tasks"])

# Models
class CustomRecurrence(BaseModel):
    repeat_every: int = 1
    repeat_unit: str = "week"  # day, week, month, year
    repeat_on_days: List[int] = []  # 0-6 for Sun-Sat
    ends: str = "never"  # never, on_date, after_occurrences
    end_date: Optional[str] = None
    occurrences: int = 13

class TaskCreate(BaseModel):
    task_name: str
    description: Optional[str] = ""
    priority: str = "medium"  # high, medium, low
    type: str = "general"  # general, follow_up, meeting, proposal, call
    assigned_to: Optional[str] = None
    assigned_by: Optional[str] = None
    due_date: Optional[str] = None
    due_time: Optional[str] = None
    all_day: bool = False
    recurrence: str = "none"  # none, daily, weekly, monthly, yearly, weekdays, custom
    custom_recurrence: Optional[CustomRecurrence] = None
    status: str = "pending"  # pending, in_progress, completed, on_hold
    work_link: Optional[str] = None  # Link to work file/project
    department: Optional[str] = None
    project_id: Optional[str] = None
    project_name: Optional[str] = None
    category: Optional[str] = None
    website_page_id: Optional[str] = None    # Website dept only: one of the project's Pages, or "others"
    website_page_name: Optional[str] = None
    page_section_id: Optional[str] = None    # Website dept only: one of that page's own sections
    page_section_name: Optional[str] = None
    erp_user_id: Optional[str] = None        # ERP dept only: one of the project's erp_users
    erp_user_name: Optional[str] = None
    erp_page_id: Optional[str] = None        # one of that user's pages
    erp_page_name: Optional[str] = None
    erp_sub_tab_id: Optional[str] = None     # one of that page's sub tabs
    erp_sub_tab_name: Optional[str] = None
    erp_ultra_sub_tab_id: Optional[str] = None  # one of that sub tab's ultra sub tabs
    erp_ultra_sub_tab_name: Optional[str] = None
    erp_ultra_tab_id: Optional[str] = None   # one of that ultra sub tab's ultra tabs
    erp_ultra_tab_name: Optional[str] = None
    erp_ultra_tab_pro_id: Optional[str] = None  # one of that ultra tab's ultra tab pro entries
    erp_ultra_tab_pro_name: Optional[str] = None
    erp_task_type: Optional[str] = None      # ERP dept only: New Module, New Feature, Correction
    sub_department_id: Optional[str] = None  # one of the selected department's sub_departments (e.g. Management)
    sub_department_name: Optional[str] = None
    workflow_id: Optional[str] = None        # one of the project's erp_workflow rows
    workflow_name: Optional[str] = None
    sub_workflow_id: Optional[str] = None    # one of that workflow's own sub_workflows
    sub_workflow_name: Optional[str] = None
    sub_sub_workflow_id: Optional[str] = None  # one of that sub workflow's own sub_sub_workflows
    sub_sub_workflow_name: Optional[str] = None
    reference_image: Optional[str] = None    # data: URI of a pasted screenshot, if attached
    voice_note: Optional[str] = None         # data: URI of a recorded voice note, if attached
    design_file: Optional[str] = None        # data: URI of an uploaded design file (Section's Design tab)
    design_file_name: Optional[str] = None   # original filename, for display/download
    completed_on: Optional[str] = None       # YYYY-MM-DD: work finished on a past day (see _completed_on_fields)

class TaskUpdate(BaseModel):
    task_name: Optional[str] = None
    description: Optional[str] = None
    priority: Optional[str] = None
    type: Optional[str] = None
    assigned_to: Optional[str] = None
    assigned_by: Optional[str] = None
    due_date: Optional[str] = None
    due_time: Optional[str] = None
    all_day: Optional[bool] = None
    recurrence: Optional[str] = None
    custom_recurrence: Optional[Dict[str, Any]] = None
    status: Optional[str] = None
    work_link: Optional[str] = None
    department: Optional[str] = None
    project_id: Optional[str] = None
    project_name: Optional[str] = None
    category: Optional[str] = None
    website_page_id: Optional[str] = None
    website_page_name: Optional[str] = None
    page_section_id: Optional[str] = None
    page_section_name: Optional[str] = None
    erp_user_id: Optional[str] = None
    erp_user_name: Optional[str] = None
    erp_page_id: Optional[str] = None
    erp_page_name: Optional[str] = None
    erp_sub_tab_id: Optional[str] = None
    erp_sub_tab_name: Optional[str] = None
    erp_ultra_sub_tab_id: Optional[str] = None
    erp_ultra_sub_tab_name: Optional[str] = None
    erp_ultra_tab_id: Optional[str] = None
    erp_ultra_tab_name: Optional[str] = None
    erp_ultra_tab_pro_id: Optional[str] = None
    erp_ultra_tab_pro_name: Optional[str] = None
    erp_task_type: Optional[str] = None
    sub_department_id: Optional[str] = None
    sub_department_name: Optional[str] = None
    workflow_id: Optional[str] = None
    workflow_name: Optional[str] = None
    sub_workflow_id: Optional[str] = None
    sub_workflow_name: Optional[str] = None
    sub_sub_workflow_id: Optional[str] = None
    sub_sub_workflow_name: Optional[str] = None
    reference_image: Optional[str] = None
    voice_note: Optional[str] = None
    design_file: Optional[str] = None
    design_file_name: Optional[str] = None
    completed_on: Optional[str] = None  # YYYY-MM-DD, completed tasks only (see _completed_on_fields)

class StatusUpdate(BaseModel):
    status: str

class TimeTrackingAction(BaseModel):
    action: str  # start, pause, resume, finish

class TimeEditPayload(BaseModel):
    start_time: Optional[str] = None  # "HH:MM" or full ISO
    end_time: Optional[str] = None    # "HH:MM" or full ISO
    date: Optional[str] = None        # "YYYY-MM-DD" — defaults to today
    till_now: bool = False            # run the timer from start_time until the user stops it

class ApprovalRequestPayload(BaseModel):
    approver_role: str  # 'operations' | 'pm' | 'ceo' | 'marketing_head' | 'hr'
    approver_user_id: Optional[str] = None
    department: Optional[str] = None
    note: Optional[str] = None
    work_link: Optional[str] = None


# Helper function to check if a task should appear on a specific date based on recurrence
def task_occurs_on_date(task: dict, check_date: str) -> bool:
    """Check if a recurring task occurs on the given date"""
    recurrence = task.get("recurrence", "none")
    if recurrence == "none":
        return task.get("due_date") == check_date
    
    start_date_str = task.get("due_date")
    if not start_date_str:
        return False
    
    try:
        start_date = datetime.strptime(start_date_str, "%Y-%m-%d")
        target_date = datetime.strptime(check_date, "%Y-%m-%d")
        
        # Task hasn't started yet
        if target_date < start_date:
            return False
        
        # Check end conditions
        custom_rec = task.get("custom_recurrence", {})
        ends = custom_rec.get("ends", "never") if recurrence == "custom" else "never"
        
        if ends == "on_date":
            end_date_str = custom_rec.get("end_date")
            if end_date_str:
                end_date = datetime.strptime(end_date_str, "%Y-%m-%d")
                if target_date > end_date:
                    return False
        
        day_of_week = target_date.weekday()  # 0=Monday, 6=Sunday
        # Convert to Sunday=0 format
        day_of_week_sun = (day_of_week + 1) % 7
        
        if recurrence == "daily":
            return True
        
        elif recurrence == "weekly":
            # Same day of week as start date
            return start_date.weekday() == target_date.weekday()
        
        elif recurrence == "monthly":
            # Same day of month
            return start_date.day == target_date.day
        
        elif recurrence == "yearly":
            # Same month and day
            return start_date.month == target_date.month and start_date.day == target_date.day
        
        elif recurrence == "weekdays":
            # Monday to Friday (weekday 0-4)
            return target_date.weekday() < 5
        
        elif recurrence == "custom":
            repeat_unit = custom_rec.get("repeat_unit", "week")
            repeat_every = custom_rec.get("repeat_every", 1)
            repeat_on_days = custom_rec.get("repeat_on_days", [])
            
            if repeat_unit == "day":
                days_diff = (target_date - start_date).days
                return days_diff >= 0 and days_diff % repeat_every == 0
            
            elif repeat_unit == "week":
                # Check if day of week matches
                if repeat_on_days:
                    if day_of_week_sun not in repeat_on_days:
                        return False
                
                # Check week interval
                weeks_diff = (target_date - start_date).days // 7
                if repeat_every > 1:
                    # Find start of week for both dates
                    start_week = start_date - timedelta(days=start_date.weekday())
                    target_week = target_date - timedelta(days=target_date.weekday())
                    weeks_diff = (target_week - start_week).days // 7
                    return weeks_diff % repeat_every == 0
                return True
            
            elif repeat_unit == "month":
                months_diff = (target_date.year - start_date.year) * 12 + (target_date.month - start_date.month)
                return months_diff >= 0 and months_diff % repeat_every == 0 and start_date.day == target_date.day
            
            elif repeat_unit == "year":
                years_diff = target_date.year - start_date.year
                return years_diff >= 0 and years_diff % repeat_every == 0 and start_date.month == target_date.month and start_date.day == target_date.day
        
        return False
    except Exception:
        return False

def get_recurrence_label(task: dict) -> str:
    """Get a human-readable label for the recurrence pattern"""
    recurrence = task.get("recurrence", "none")
    if recurrence == "none":
        return "One-time"
    elif recurrence == "daily":
        return "Daily"
    elif recurrence == "weekly":
        return "Weekly"
    elif recurrence == "monthly":
        return "Monthly"
    elif recurrence == "yearly":
        return "Yearly"
    elif recurrence == "weekdays":
        return "Weekdays (Mon-Fri)"
    elif recurrence == "custom":
        custom_rec = task.get("custom_recurrence", {})
        repeat_every = custom_rec.get("repeat_every", 1)
        repeat_unit = custom_rec.get("repeat_unit", "week")
        repeat_on_days = custom_rec.get("repeat_on_days", [])
        
        day_names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
        
        if repeat_on_days:
            days_str = ", ".join([day_names[d] for d in sorted(repeat_on_days)])
            if repeat_every == 1:
                return f"Every {days_str}"
            else:
                return f"Every {repeat_every} {repeat_unit}s on {days_str}"
        else:
            if repeat_every == 1:
                return f"Every {repeat_unit}"
            else:
                return f"Every {repeat_every} {repeat_unit}s"
    return "Unknown"


# Get all tasks (All users can see all tasks in this module)
@our_tasks_router.get("/tasks")
async def get_tasks(request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)
    
    try:
        # All authenticated users can see all team tasks
        # Past work recorded later (recorded_at, see _completed_on_fields) carries
        # an old created date, so it is loaded separately: it neither falls off
        # the newest-2000 list nor pushes other people's tasks off it. Everyone
        # gets their own; admins get all of it.
        tasks = await db.our_tasks.find(
            {"recorded_at": {"$exists": False}}, {"_id": 0}
        ).sort("created_at", -1).to_list(2000)
        past_query = {"recorded_at": {"$exists": True}}
        if user.role not in ("super_admin", "admin"):
            past_query["$or"] = [{"assigned_to": user.user_id}, {"created_by": user.user_id}]
        tasks += await db.our_tasks.find(past_query, {"_id": 0}).sort("created_at", -1).to_list(5000)
        tasks.sort(key=lambda t: str(t.get("created_at") or ""), reverse=True)
        
        # Collect unique user_ids referenced by any task and batch-fetch their names
        # ONCE instead of N+1 queries (this was the major slowness).
        uid_set = set()
        for t in tasks:
            for k in ("assigned_to", "assigned_by", "created_by"):
                if t.get(k):
                    uid_set.add(t[k])
        users_map = {}
        if uid_set:
            users_cursor = db.users.find(
                {"user_id": {"$in": list(uid_set)}},
                {"_id": 0, "user_id": 1, "name": 1}
            )
            async for u in users_cursor:
                users_map[u["user_id"]] = u.get("name") or "Unknown"

        for task in tasks:
            task["assigned_to_name"] = users_map.get(task.get("assigned_to")) if task.get("assigned_to") else None
            task["assigned_by_name"] = users_map.get(task.get("assigned_by")) if task.get("assigned_by") else None
            task["created_by_name"] = users_map.get(task.get("created_by")) if task.get("created_by") else None

        # Meta Ads ad tasks still waiting on an earlier step get flagged, so
        # their timer button can be disabled instead of failing on click. Only
        # decoration — a problem here must never break the task list.
        try:
            from ad_tasks_routes import annotate_ad_blocked
            await annotate_ad_blocked(db, tasks)
        except Exception:
            import logging
            logging.getLogger(__name__).exception("Could not flag blocked ad tasks")

        return tasks
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


_IST = timezone(timedelta(hours=5, minutes=30))


def _completed_on_fields(completed_on: str, status: Optional[str], recorded_at: str) -> dict:
    """Dates for work that was finished on an earlier day and is only being
    recorded now: the task shows that day as its created / updated date.
    `recorded_at` keeps the moment it was really entered. Completed tasks only,
    never a future day."""
    if status != "completed":
        raise HTTPException(status_code=400, detail="completed_on can only be set on a completed task")
    try:
        day = datetime.strptime(completed_on, "%Y-%m-%d")
    except ValueError:
        raise HTTPException(status_code=400, detail="completed_on must be a date like 2026-12-18")
    if day.date() > datetime.now(_IST).date():
        raise HTTPException(status_code=400, detail="completed_on can't be in the future")
    # Noon IST, so the calendar day reads the same in UTC and in India.
    at = day.replace(hour=12, tzinfo=_IST).astimezone(timezone.utc).isoformat()
    return {"completed_on": day.strftime("%Y-%m-%d"), "created_at": at, "updated_at": at, "recorded_at": recorded_at}


# Create a task
@our_tasks_router.post("/tasks")
async def create_task(task_data: TaskCreate, request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)
    
    try:
        task_id = f"ot_{uuid.uuid4().hex[:12]}"
        now = datetime.now(timezone.utc)
        
        task = {
            "task_id": task_id,
            "task_name": task_data.task_name,
            "description": task_data.description or "",
            "priority": task_data.priority,
            "type": task_data.type,
            "assigned_to": task_data.assigned_to or user.user_id,
            "assigned_by": user.user_id,
            "due_date": task_data.due_date,
            "due_time": task_data.due_time,
            "all_day": task_data.all_day,
            "recurrence": task_data.recurrence,
            "custom_recurrence": task_data.custom_recurrence.dict() if task_data.custom_recurrence else None,
            "status": task_data.status,
            "work_link": task_data.work_link,
            "department": task_data.department,
            "project_id": task_data.project_id,
            "project_name": task_data.project_name,
            "category": task_data.category,
            "website_page_id": task_data.website_page_id,
            "website_page_name": task_data.website_page_name,
            "page_section_id": task_data.page_section_id,
            "page_section_name": task_data.page_section_name,
            "erp_user_id": task_data.erp_user_id,
            "erp_user_name": task_data.erp_user_name,
            "erp_page_id": task_data.erp_page_id,
            "erp_page_name": task_data.erp_page_name,
            "erp_sub_tab_id": task_data.erp_sub_tab_id,
            "erp_sub_tab_name": task_data.erp_sub_tab_name,
            "erp_ultra_sub_tab_id": task_data.erp_ultra_sub_tab_id,
            "erp_ultra_sub_tab_name": task_data.erp_ultra_sub_tab_name,
            "erp_ultra_tab_id": task_data.erp_ultra_tab_id,
            "erp_ultra_tab_name": task_data.erp_ultra_tab_name,
            "erp_ultra_tab_pro_id": task_data.erp_ultra_tab_pro_id,
            "erp_ultra_tab_pro_name": task_data.erp_ultra_tab_pro_name,
            "erp_task_type": task_data.erp_task_type,
            "sub_department_id": task_data.sub_department_id,
            "sub_department_name": task_data.sub_department_name,
            "workflow_id": task_data.workflow_id,
            "workflow_name": task_data.workflow_name,
            "sub_workflow_id": task_data.sub_workflow_id,
            "sub_workflow_name": task_data.sub_workflow_name,
            "sub_sub_workflow_id": task_data.sub_sub_workflow_id,
            "sub_sub_workflow_name": task_data.sub_sub_workflow_name,
            "reference_image": task_data.reference_image,
            "voice_note": task_data.voice_note,
            "design_file": task_data.design_file,
            "design_file_name": task_data.design_file_name,
            "created_by": user.user_id,
            "created_at": now.isoformat(),
            "updated_at": now.isoformat(),
            # "manual" = created in the OS UI, "mcp" = via the Claude/ChatGPT
            # connector. Drives the Source filter / badge on the Our Tasks page.
            "source": "mcp" if isinstance(request, InternalRequest) else "manual",
            "time_tracking": {
                "total_seconds": 0,
                "status": "not_started",
                "sessions": []
            }
        }
        
        if task_data.completed_on:
            task.update(_completed_on_fields(task_data.completed_on, task_data.status, now.isoformat()))

        await db.our_tasks.insert_one(task)
        task.pop("_id", None)
        # Logged explicitly (not just synthesised from created_at) so the
        # timeline still has its origin story even after the task itself is
        # later deleted.
        await _log_task_event(
            task_id, "created", user, f'Task created — "{task_data.task_name}"',
            {
                "assigned_to": await _user_name(db, task["assigned_to"]),
                "due_date": task_data.due_date, "due_time": task_data.due_time, "type": task_data.type,
            },
        )

        if task["assigned_to"] and task["assigned_to"] != user.user_id:
            try:
                from push_routes import send_push_notification
                asyncio.create_task(send_push_notification(
                    task["assigned_to"],
                    "New task assigned",
                    task_data.task_name,
                    url="/our-tasks",
                ))
            except Exception:
                pass

        # Bridge: if this task is a Meeting tied to a Project, also create a corresponding
        # entry in the meetings collection so it shows up in the project's Meeting tab.
        if (task_data.type or "").lower() == "meeting" and task_data.project_id:
            try:
                meeting_id = f"meet_{uuid.uuid4().hex[:12]}"
                meeting_doc = {
                    "meeting_id": meeting_id,
                    "title": task_data.task_name,
                    "description": task_data.description or "",
                    "agenda": task_data.description or "",
                    "date": task_data.due_date or "",
                    "start_time": task_data.due_time or "",
                    "end_time": "",
                    "all_day": bool(task_data.all_day),
                    "meeting_type": "video",
                    "category": "team",
                    "meeting_link": task_data.work_link or "",
                    "location": "",
                    "attendees": [],
                    "project_id": task_data.project_id,
                    "client_name": "",
                    "notes": "",
                    "reminder": 15,
                    "status": "scheduled",
                    "task_ids": [task_id],
                    "linked_task_id": task_id,
                    "created_by": user.user_id,
                    "created_at": now.isoformat(),
                    "updated_at": now.isoformat(),
                }
                await db.meetings.insert_one(meeting_doc)
                # Store reverse link so deletion/status sync can find the meeting later.
                await db.our_tasks.update_one(
                    {"task_id": task_id},
                    {"$set": {"linked_meeting_id": meeting_id}},
                )
                task["linked_meeting_id"] = meeting_id
            except Exception:
                # Don't fail task creation if the meeting bridge errors.
                pass

        # Add user names before returning
        if task.get("assigned_to"):
            assigned_user = await db.users.find_one({"user_id": task["assigned_to"]}, {"name": 1, "_id": 0})
            task["assigned_to_name"] = assigned_user.get("name") if assigned_user else "Unknown"
        if task.get("assigned_by"):
            assigned_by_user = await db.users.find_one({"user_id": task["assigned_by"]}, {"name": 1, "_id": 0})
            task["assigned_by_name"] = assigned_by_user.get("name") if assigned_by_user else "Unknown"
        if task.get("created_by"):
            creator = await db.users.find_one({"user_id": task["created_by"]}, {"name": 1, "_id": 0})
            task["created_by_name"] = creator.get("name") if creator else "Unknown"
        
        return task
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@our_tasks_router.get("/work-hours/{date}")
async def get_work_hours_for_date(date: str, request: Request, user_id: Optional[str] = None):
    """Sum total time-tracked seconds across all of a user's tasks for the given date.
    Date format: YYYY-MM-DD. Returns: {seconds, hours, formatted}."""
    from server import get_current_user, db
    requester = await get_current_user(request)
    # Default to requester; HR-privileged users can query any user's hours
    target = user_id or requester.user_id
    if target != requester.user_id and not has_hr_access(requester):
        raise HTTPException(status_code=403, detail="Cannot view other users' hours")

    try:
        day_start = datetime.strptime(date, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    except ValueError:
        raise HTTPException(status_code=400, detail="date must be YYYY-MM-DD")
    day_end = day_start + timedelta(days=1)

    total_seconds = 0
    # Meeting-type tasks are scheduled events — even if no timer was started,
    # credit the scheduled duration (start_time → end_time) on this date.
    MEETING_TYPES = {"meeting", "team_meeting", "client_meeting"}

    cursor = db.our_tasks.find(
        {"$or": [{"assigned_to": target}, {"created_by": target}]},
        {"_id": 0, "time_tracking": 1, "type": 1, "start_time": 1, "end_time": 1}
    )
    async for t in cursor:
        task_tracked_seconds = 0
        for s in (t.get("time_tracking", {}).get("sessions") or []):
            if s.get("user_id") and s.get("user_id") != target:
                continue
            st = s.get("start")
            en = s.get("end")
            if not st:
                continue
            try:
                st_dt = datetime.fromisoformat(st.replace("Z", "+00:00"))
                en_dt = datetime.fromisoformat(en.replace("Z", "+00:00")) if en else datetime.now(timezone.utc)
            except Exception:
                continue
            overlap_start = max(st_dt, day_start)
            overlap_end = min(en_dt, day_end)
            if overlap_end > overlap_start:
                task_tracked_seconds += int((overlap_end - overlap_start).total_seconds())

        # For meeting-type tasks, fall back to scheduled duration if not actively tracked.
        if (t.get("type") or "").lower() in MEETING_TYPES:
            try:
                m_start = t.get("start_time")
                m_end = t.get("end_time")
                if m_start and m_end:
                    m_st = datetime.fromisoformat(str(m_start).replace("Z", "+00:00"))
                    m_en = datetime.fromisoformat(str(m_end).replace("Z", "+00:00"))
                    overlap_start = max(m_st, day_start)
                    overlap_end = min(m_en, day_end)
                    if overlap_end > overlap_start:
                        scheduled_seconds = int((overlap_end - overlap_start).total_seconds())
                        # Use whichever is larger (avoids double-counting if both tracked & scheduled)
                        task_tracked_seconds = max(task_tracked_seconds, scheduled_seconds)
            except Exception:
                pass

        total_seconds += task_tracked_seconds

    hours = total_seconds / 3600.0
    h = int(hours)
    m = int((hours - h) * 60)
    return {"date": date, "user_id": target, "seconds": total_seconds, "hours": round(hours, 2), "formatted": f"{h}h {m}m"}


@our_tasks_router.get("/summary/{date}")
async def get_operations_summary(date: str, request: Request):
    """Returns 5 summary metrics for the Operations page on a given date:
      - worked_hours: total tracked hours (incl. meetings scheduled this day)
      - total_to_do: total open tasks assigned to me (pending + in_progress)
      - pending: tasks in 'pending' status
      - awaiting_ops: tasks awaiting Operations approval (approval_request.approver_role in {operations, pm, marketing_head})
      - awaiting_ceo: tasks awaiting CEO approval (approval_request.approver_role == 'ceo')
    """
    from server import get_current_user, db
    user = await get_current_user(request)
    uid = user.user_id

    # 1) Reuse work_hours computation
    try:
        day_start = datetime.strptime(date, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    except ValueError:
        raise HTTPException(status_code=400, detail="date must be YYYY-MM-DD")
    day_end = day_start + timedelta(days=1)
    MEETING_TYPES = {"meeting", "team_meeting", "client_meeting"}

    total_seconds = 0
    cursor = db.our_tasks.find(
        {"$or": [{"assigned_to": uid}, {"created_by": uid}]},
        {"_id": 0, "time_tracking": 1, "type": 1, "start_time": 1, "end_time": 1}
    )
    async for t in cursor:
        ts = 0
        for s in (t.get("time_tracking", {}).get("sessions") or []):
            if s.get("user_id") and s.get("user_id") != uid:
                continue
            st = s.get("start"); en = s.get("end")
            if not st:
                continue
            try:
                st_dt = datetime.fromisoformat(st.replace("Z", "+00:00"))
                en_dt = datetime.fromisoformat(en.replace("Z", "+00:00")) if en else datetime.now(timezone.utc)
            except Exception:
                continue
            os_, oe_ = max(st_dt, day_start), min(en_dt, day_end)
            if oe_ > os_:
                ts += int((oe_ - os_).total_seconds())
        if (t.get("type") or "").lower() in MEETING_TYPES:
            try:
                if t.get("start_time") and t.get("end_time"):
                    mst = datetime.fromisoformat(str(t["start_time"]).replace("Z", "+00:00"))
                    men = datetime.fromisoformat(str(t["end_time"]).replace("Z", "+00:00"))
                    os_, oe_ = max(mst, day_start), min(men, day_end)
                    if oe_ > os_:
                        ts = max(ts, int((oe_ - os_).total_seconds()))
            except Exception:
                pass
        total_seconds += ts
    hours = total_seconds / 3600.0
    h = int(hours); mm = int((hours - h) * 60)

    # 2-5) Counts on tasks assigned to me
    base_q = {"assigned_to": uid}

    total_to_do = await db.our_tasks.count_documents({**base_q, "status": {"$in": ["pending", "in_progress"]}})
    pending = await db.our_tasks.count_documents({**base_q, "status": "pending"})

    # Approval queue routing (matches ApprovalsPage buckets)
    awaiting_ops = await db.our_tasks.count_documents({
        **base_q,
        "approval_request.status": "pending",
        "approval_request.approver_role": {"$in": ["operations", "pm", "marketing_head"]},
    })
    awaiting_ceo = await db.our_tasks.count_documents({
        **base_q,
        "approval_request.status": "pending",
        "approval_request.approver_role": "ceo",
    })

    return {
        "date": date,
        "worked_hours": {"seconds": total_seconds, "hours": round(hours, 2), "formatted": f"{h}h {mm}m"},
        "total_to_do": total_to_do,
        "pending": pending,
        "awaiting_ops": awaiting_ops,
        "awaiting_ceo": awaiting_ceo,
    }


# Dashboard > Operations: the Projects page's projects, grouped by the
# services (departments) each is linked to, with the selected dates' task
# counts and the hours tracked on them, plus who worked those hours.
OPS_DEPARTMENTS = [
    ("website", "Website"), ("social_media", "Social Media"), ("meta", "Meta Ads"), ("seo", "SEO"),
    ("erp", "ERP"), ("finance", "Finance"), ("hr", "HR"), ("business_dev", "Business Dev"),
]


@our_tasks_router.get("/department-summary")
async def get_department_summary(request: Request, from_date: Optional[str] = None, to_date: Optional[str] = None):
    """Per service, per project, for [from_date, to_date] (YYYY-MM-DD, default
    today): to_do (tasks due in the range — or created in it when they have
    no due date), pending (of those, not completed), completed, and worked
    seconds tracked in the range, split by the person who tracked them.
    Only services that have projects are returned."""
    from server import get_current_user, db
    await get_current_user(request)

    today = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    try:
        start = datetime.strptime(from_date, "%Y-%m-%d").replace(tzinfo=timezone.utc) if from_date else today
        end = datetime.strptime(to_date, "%Y-%m-%d").replace(tzinfo=timezone.utc) if to_date else start
    except ValueError:
        raise HTTPException(status_code=400, detail="Dates must be YYYY-MM-DD")
    if end < start:
        start, end = end, start
    range_end = end + timedelta(days=1)
    start_key, end_key = start.strftime("%Y-%m-%d"), end.strftime("%Y-%m-%d")
    now = datetime.now(timezone.utc)

    def parse(v):
        try:
            d = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
        except Exception:
            return None
        return d if d.tzinfo else d.replace(tzinfo=timezone.utc)

    def in_range(t):
        day = str(t.get("due_date") or t.get("created_at") or "")[:10]
        return bool(day) and start_key <= day <= end_key

    projects = await db.projects.find(
        {}, {"_id": 0, "project_id": 1, "name": 1, "departments": 1, "is_pinned": 1, "order": 1},
    ).to_list(1000)
    projects.sort(key=lambda p: (0 if p.get("is_pinned") else 1, p.get("order") or 0))

    # stats[(project_id, dept_key)]
    stats: Dict[Any, Dict[str, Any]] = {}
    project_depts = {}
    for p in projects:
        pid = p.get("project_id")
        if not pid:
            continue
        project_depts[pid] = [d for d in (p.get("departments") or []) if d]
        for d in project_depts[pid]:
            stats[(pid, d)] = {"to_do": 0, "pending": 0, "completed": 0, "worked_seconds": 0, "people": {}}

    user_ids = set()
    cursor = db.our_tasks.find(
        {"project_id": {"$in": list(project_depts.keys())}},
        {"_id": 0, "department": 1, "project_id": 1, "status": 1, "due_date": 1, "created_at": 1,
         "assigned_to": 1, "time_tracking.sessions": 1},
    )
    async for t in cursor:
        pid = t["project_id"]
        depts = project_depts.get(pid) or []
        dkey = str(t.get("department") or "").strip().lower()
        # A task without a department counts toward its project's only service.
        if not dkey and len(depts) == 1:
            dkey = depts[0]
        st_ = stats.get((pid, dkey))
        if st_ is None:
            continue
        if in_range(t):
            st_["to_do"] += 1
            if t.get("status") == "completed":
                st_["completed"] += 1
            else:
                st_["pending"] += 1
        for s in ((t.get("time_tracking") or {}).get("sessions") or []):
            st = parse(s.get("start")) if s.get("start") else None
            if not st:
                continue
            en = parse(s.get("end")) if s.get("end") else now
            if not en:
                continue
            secs = int((min(en, range_end) - max(st, start)).total_seconds())
            if secs <= 0:
                continue
            uid = s.get("user_id") or t.get("assigned_to") or "unknown"
            user_ids.add(uid)
            st_["worked_seconds"] += secs
            st_["people"][uid] = st_["people"].get(uid, 0) + secs

    names = {}
    if user_ids:
        async for u in db.users.find({"user_id": {"$in": list(user_ids)}}, {"_id": 0, "user_id": 1, "name": 1}):
            names[u["user_id"]] = u.get("name") or "Unknown"

    out = []
    known = [k for k, _ in OPS_DEPARTMENTS]
    extra = sorted({d for ds in project_depts.values() for d in ds if d not in known})
    labels = dict(OPS_DEPARTMENTS)
    for dkey in known + extra:
        rows = []
        for p in projects:
            st_ = stats.get((p.get("project_id"), dkey))
            if st_ is None:
                continue
            rows.append({
                "project_id": p["project_id"], "project_name": p.get("name") or "Untitled project",
                "to_do": st_["to_do"], "pending": st_["pending"], "completed": st_["completed"],
                "worked_seconds": st_["worked_seconds"],
                "people": sorted(
                    [{"user_id": uid, "name": names.get(uid, "Unknown"), "seconds": secs} for uid, secs in st_["people"].items()],
                    key=lambda x: -x["seconds"],
                ),
            })
        if not rows:
            continue
        out.append({
            "key": dkey, "label": labels.get(dkey, dkey.replace("_", " ").title()), "projects": rows,
            "to_do": sum(r["to_do"] for r in rows), "pending": sum(r["pending"] for r in rows),
            "completed": sum(r["completed"] for r in rows), "worked_seconds": sum(r["worked_seconds"] for r in rows),
        })
    return {"from_date": start_key, "to_date": end_key, "departments": out}


# Get a single task
@our_tasks_router.get("/tasks/{task_id}")
async def get_task(task_id: str, request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)
    
    try:
        task = await db.our_tasks.find_one({"task_id": task_id}, {"_id": 0})
        if not task:
            raise HTTPException(status_code=404, detail="Task not found")
        
        # Add user names
        if task.get("assigned_to"):
            assigned_user = await db.users.find_one({"user_id": task["assigned_to"]}, {"name": 1, "_id": 0})
            task["assigned_to_name"] = assigned_user.get("name") if assigned_user else "Unknown"
        if task.get("assigned_by"):
            assigned_by_user = await db.users.find_one({"user_id": task["assigned_by"]}, {"name": 1, "_id": 0})
            task["assigned_by_name"] = assigned_by_user.get("name") if assigned_by_user else "Unknown"
        if task.get("created_by"):
            creator = await db.users.find_one({"user_id": task["created_by"]}, {"name": 1, "_id": 0})
            task["created_by_name"] = creator.get("name") if creator else "Unknown"
        
        return task
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# Fields worth a timeline entry when a full edit (PUT) changes them — label
# used in the event's summary/details. Anything not listed here (e.g.
# internal bookkeeping fields) is silently skipped.
TRACKED_TASK_FIELDS = {
    "completed_on": "Completed on",
    "task_name": "Task name", "description": "Description", "due_date": "Due date",
    "due_time": "Due time", "priority": "Priority", "status": "Status",
    "work_link": "Work link", "assigned_to": "Assigned to",
}


async def _user_name(db, user_id: Optional[str]) -> Optional[str]:
    if not user_id:
        return None
    u = await db.users.find_one({"user_id": user_id}, {"_id": 0, "name": 1})
    return (u or {}).get("name") or user_id


def _fmt_change(v) -> str:
    return "—" if v in (None, "") else str(v)


async def _log_task_edit(db, task_id: str, before: dict, update_dict: dict, user) -> None:
    """Diff a PUT's changes against the task's prior state and log one
    timeline event covering all of them — a reassignment gets its own
    readable headline; everything else is summarised as "<field> changed"."""
    changes = {
        field: {"label": label, "from": before.get(field), "to": update_dict[field]}
        for field, label in TRACKED_TASK_FIELDS.items()
        if field in update_dict and update_dict[field] != before.get(field)
    }
    if not changes:
        return
    parts, details = [], {}
    for field, ch in changes.items():
        if field == "assigned_to":
            from_name = await _user_name(db, ch["from"])
            to_name = await _user_name(db, ch["to"])
            parts.append(f"Reassigned to {to_name or '—'}" + (f" (from {from_name})" if from_name else ""))
            details["assigned_to"] = f"{from_name or '—'} → {to_name or '—'}"
        else:
            parts.append(f"{ch['label']} changed")
            details[field] = f"{_fmt_change(ch['from'])} → {_fmt_change(ch['to'])}"
    kind = "reassigned" if list(changes.keys()) == ["assigned_to"] else "edited"
    await _log_task_event(task_id, kind, user, "; ".join(parts), details)


# Update a task
@our_tasks_router.put("/tasks/{task_id}")
async def update_task(task_id: str, task_data: TaskUpdate, request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)
    
    try:
        task = await db.our_tasks.find_one({"task_id": task_id})
        if not task:
            raise HTTPException(status_code=404, detail="Task not found")

        # Authorization: creator, assignee, or super_admin/admin can do a full update.
        is_admin = user.role in ["super_admin", "admin"]
        is_creator = task.get("created_by") == user.user_id
        is_assignee = task.get("assigned_to") == user.user_id
        if not (is_admin or is_creator or is_assignee):
            raise HTTPException(status_code=403, detail="Only the creator, the assignee, or an admin can edit this task.")
        
        # Meta Ads ad tasks belong to their ad: the details are managed from the
        # project's Ads tab, and the assignee only supplies their own inputs
        # (link / upload via the ad panel) and runs the timer. Nobody edits the
        # task's name, description, due date etc. here — only a status change,
        # which is gated below.
        if task.get("ad_field") and any(v is not None for k, v in task_data.dict().items() if k != "status"):
            raise HTTPException(
                status_code=403,
                detail="Meta Ads tasks can't be edited here — add your link or upload from the task's Meta Ads panel. Their details are managed from the project's Ads tab.",
            )

        # Meta Ads ad tasks: completing / starting is gated (see ad_tasks_routes).
        if task.get("ad_field") and task_data.status and task_data.status != task.get("status"):
            from ad_tasks_routes import guard_ad_task
            if task_data.status == "completed":
                await guard_ad_task(db, task, "complete")
            elif task_data.status == "in_progress":
                await guard_ad_task(db, task, "start")

        update_dict = {k: v for k, v in task_data.dict().items() if v is not None}
        update_dict["updated_at"] = datetime.now(timezone.utc).isoformat()
        if task_data.completed_on:
            if not (is_admin or is_creator):
                raise HTTPException(status_code=403, detail="Only the creator or an admin can set completed_on.")
            update_dict.update(_completed_on_fields(
                task_data.completed_on,
                update_dict.get("status") or task.get("status"),
                task.get("recorded_at") or task.get("created_at") or update_dict["updated_at"],
            ))
        if update_dict.get("status") == "completed":
            # Free up storage: a pasted reference screenshot is only useful
            # while the task is still being worked, not once it's done —
            # overrides any reference_image this same request also sent.
            update_dict["reference_image"] = None

        await db.our_tasks.update_one(
            {"task_id": task_id},
            {"$set": update_dict}
        )
        await _log_task_edit(db, task_id, task, update_dict, user)

        updated = await db.our_tasks.find_one({"task_id": task_id}, {"_id": 0})

        # Add user names
        if updated.get("assigned_to"):
            assigned_user = await db.users.find_one({"user_id": updated["assigned_to"]}, {"name": 1, "_id": 0})
            updated["assigned_to_name"] = assigned_user.get("name") if assigned_user else "Unknown"
        if updated.get("assigned_by"):
            assigned_by_user = await db.users.find_one({"user_id": updated["assigned_by"]}, {"name": 1, "_id": 0})
            updated["assigned_by_name"] = assigned_by_user.get("name") if assigned_by_user else "Unknown"
        if updated.get("created_by"):
            creator = await db.users.find_one({"user_id": updated["created_by"]}, {"name": 1, "_id": 0})
            updated["created_by_name"] = creator.get("name") if creator else "Unknown"

        return updated
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# Delete a task
@our_tasks_router.delete("/tasks/{task_id}")
async def delete_task(task_id: str, request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)
    
    try:
        task = await db.our_tasks.find_one({"task_id": task_id})
        if not task:
            raise HTTPException(status_code=404, detail="Task not found")
        
        # Only the assignee or super_admin/admin can delete.
        is_admin = user.role in ["super_admin", "admin"]
        is_assignee = task.get("assigned_to") == user.user_id
        if not (is_admin or is_assignee):
            raise HTTPException(status_code=403, detail="Only the assignee or an admin can delete this task")
        
        assignee_name = await _user_name(db, task.get("assigned_to"))
        await _log_task_event(
            task_id, "deleted", user, f'Task deleted — "{task.get("task_name", "")}"',
            {"assigned_to": assignee_name, "status_at_deletion": task.get("status")},
        )
        await db.our_tasks.delete_one({"task_id": task_id})
        # Bridge: also delete the linked meeting (best-effort).
        linked_meeting_id = task.get("linked_meeting_id")
        if linked_meeting_id:
            try:
                await db.meetings.delete_one({"meeting_id": linked_meeting_id})
            except Exception:
                pass
        return {"message": "Task deleted"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# Update task status
@our_tasks_router.patch("/tasks/{task_id}/status")
async def update_task_status(task_id: str, status_data: StatusUpdate, request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)
    
    try:
        task = await db.our_tasks.find_one({"task_id": task_id})
        if not task:
            raise HTTPException(status_code=404, detail="Task not found")

        # Meta Ads ad tasks: completing / starting is gated (see ad_tasks_routes).
        if task.get("ad_field") and status_data.status != task.get("status"):
            from ad_tasks_routes import guard_ad_task
            if status_data.status == "completed":
                await guard_ad_task(db, task, "complete")
            elif status_data.status == "in_progress":
                await guard_ad_task(db, task, "start")

        update_fields = {
            "status": status_data.status,
            "updated_at": datetime.now(timezone.utc).isoformat()
        }
        if status_data.status == "completed":
            # Free up storage: a pasted reference screenshot is only useful
            # while the task is still being worked, not once it's done.
            update_fields["reference_image"] = None
        await db.our_tasks.update_one(
            {"task_id": task_id},
            {"$set": update_fields}
        )
        if status_data.status != task.get("status"):
            await _log_task_event(
                task_id, "status_changed", user,
                f"Status changed: {_fmt_change(task.get('status'))} → {_fmt_change(status_data.status)}",
                {"from": task.get("status"), "to": status_data.status},
            )

        # Bridge: mirror status to the linked meeting (completed↔completed, else scheduled).
        linked_meeting_id = task.get("linked_meeting_id")
        if linked_meeting_id:
            try:
                meeting_status = "completed" if status_data.status == "completed" else "scheduled"
                await db.meetings.update_one(
                    {"meeting_id": linked_meeting_id},
                    {"$set": {"status": meeting_status, "updated_at": datetime.now(timezone.utc).isoformat()}},
                )
            except Exception:
                pass
        
        updated = await db.our_tasks.find_one({"task_id": task_id}, {"_id": 0})
        return updated
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ============== CONTENT CALENDAR DELIVERABLE TASKS ==============
# A calendar cell (Content / Creative / Editing / Thumbnail link, or Posting)
# can be assigned to a person: that creates a normal project task tagged with
# the calendar entry + column it's for. The endpoints below power the
# special view of such a task in the assignee's My Tasks — the post's
# details, and ONLY the assignee can act on it:
#   * link tasks    -> calendar-submit  (adds the link, completes the task)
#   * posting tasks -> calendar-posting (schedule with a date, or mark posted;
#                      posting spawns the next-day report task)
#   * post_report   -> calendar-report  (post link + likes/comments/shares/reach)

CALENDAR_LINK_FIELDS = {
    "content_link": "Content Link",
    "creative_link": "Creative Link",
    "editing_link": "Editing",
    "thumbnail_link": "Thumbnail",
}
CALENDAR_TASK_LABELS = {**CALENDAR_LINK_FIELDS, "posting": "Posting", "post_report": "Post Report"}


def _calendar_kind(field: str) -> str:
    return "posting" if field == "posting" else "report" if field == "post_report" else "link"


def _next_day(date_str: Optional[str]) -> str:
    """The day after a YYYY-MM-DD post date (today+1 if it's missing/bad)."""
    try:
        base = datetime.strptime(date_str or "", "%Y-%m-%d")
    except ValueError:
        base = datetime.now(timezone.utc).replace(tzinfo=None)
    return (base + timedelta(days=1)).strftime("%Y-%m-%d")


class CalendarSubmitPayload(BaseModel):
    link: Optional[str] = None
    file: Optional[AdFilePayload] = None


class CalendarPostingPayload(BaseModel):
    action: str  # "schedule" | "post"
    scheduled_date: Optional[str] = None  # YYYY-MM-DD, required for schedule
    scheduled_time: Optional[str] = None  # HH:MM, optional


class CalendarReportPayload(BaseModel):
    post_link: str
    likes: int = Field(ge=0)
    comments: int = Field(ge=0)
    shares: int = Field(ge=0)
    reach: int = Field(ge=0)


async def _calendar_file_meta(db, file_id: Optional[str]) -> Optional[dict]:
    if not file_id:
        return None
    doc = await db.calendar_creative_files.find_one({"file_id": file_id}, {"_id": 0})
    if not doc:
        return None
    return {"file_id": doc["file_id"], "name": doc.get("filename"), "content_type": doc.get("content_type"), "data_url": doc.get("data_url")}


async def _calendar_task_and_entry(db, task_id: str):
    task = await db.our_tasks.find_one({"task_id": task_id}, {"_id": 0})
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    entry_id = task.get("content_calendar_entry_id")
    field = task.get("content_calendar_field")
    if not entry_id or field not in CALENDAR_TASK_LABELS:
        raise HTTPException(status_code=400, detail="This task isn't linked to a Content Calendar post")
    project = await db.projects.find_one(
        {"project_id": task.get("project_id")}, {"_id": 0, "name": 1, "content_calendar": 1}
    )
    entry = next((e for e in ((project or {}).get("content_calendar") or []) if e.get("id") == entry_id), None)
    return task, project, entry, field


def _require_assignee(task, user):
    # Only the person it's assigned to acts on it.
    if task.get("assigned_to") != user.user_id:
        raise HTTPException(status_code=403, detail="Only the assignee can do this")


async def _set_entry(db, task, patch: Dict[str, Any]) -> None:
    """Set fields on the calendar entry this task is linked to."""
    result = await db.projects.update_one(
        {"project_id": task.get("project_id"), "content_calendar.id": task["content_calendar_entry_id"]},
        {"$set": {**{f"content_calendar.$.{k}": v for k, v in patch.items()},
                  "updated_at": datetime.now(timezone.utc).isoformat()}},
    )
    if result.matched_count == 0:
        raise HTTPException(status_code=404, detail="This post was removed from the Content Calendar")


@our_tasks_router.get("/tasks/{task_id}/calendar-context")
async def get_calendar_task_context(task_id: str, request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)
    task, project, entry, field = await _calendar_task_and_entry(db, task_id)
    if not entry:
        raise HTTPException(status_code=404, detail="This post was removed from the Content Calendar")
    kind = _calendar_kind(field)
    is_assignee = task.get("assigned_to") == user.user_id
    if kind == "link":
        # Done tasks are closed — unless the reviewer rejected the link, in
        # which case the assignee resubmits a fixed one.
        can_submit = is_assignee and (task.get("status") != "completed" or entry.get(f"{field}_status") == "rejected")
    else:
        can_submit = is_assignee and task.get("status") != "completed"
    return {
        "kind": kind,
        "project_name": (project or {}).get("name"),
        "field": field,
        "field_label": CALENDAR_TASK_LABELS[field],
        "platform": entry.get("platform"),
        "post_title": entry.get("post_title") or "",
        "post_date": entry.get("post_date"),
        "post_type": entry.get("post_type"),
        "description": entry.get("description") or "",
        "hashtags": entry.get("hashtags") or "",
        "keywords": entry.get("keywords") or "",
        "links": {f: (entry.get(f) or "") for f in CALENDAR_LINK_FIELDS},
        "current_link": (entry.get(field) or "") if kind == "link" else "",
        "current_file": (await _calendar_file_meta(db, entry.get(f"{field}_file_id"))) if kind == "link" and field != "content_link" else None,
        "review_status": (entry.get(f"{field}_status") or "pending") if kind == "link" else None,
        "reject_reason": (entry.get(f"{field}_reject_reason") or "") if kind == "link" else "",
        "entry_status": entry.get("status") or "created",
        "scheduled_date": entry.get("scheduled_date") or "",
        "scheduled_time": entry.get("scheduled_time") or "",
        "post_link": entry.get("post_link") or "",
        "post_report": entry.get("post_report") or None,
        "report_due_date": _next_day(entry.get("post_date")),
        "can_submit": can_submit,
    }


# Content is a link only (a doc / caption source, not a file); Creative,
# Editing and Thumbnail also accept an uploaded image — same as a Meta Ads
# ad's Creative/Editing step — so a designer can hand over the file directly.
CALENDAR_FILE_FIELDS = {"creative_link", "editing_link", "thumbnail_link"}


@our_tasks_router.post("/tasks/{task_id}/calendar-submit")
async def submit_calendar_task_link(task_id: str, payload: CalendarSubmitPayload, request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)
    task, project, entry, field = await _calendar_task_and_entry(db, task_id)
    if field not in CALENDAR_LINK_FIELDS:
        raise HTTPException(status_code=400, detail="This task isn't a link task")
    _require_assignee(task, user)
    if not entry:
        raise HTTPException(status_code=404, detail="This post was removed from the Content Calendar")

    link = (payload.link or "").strip()
    patch: Dict[str, Any] = {}
    now = datetime.now(timezone.utc).isoformat()

    if field not in CALENDAR_FILE_FIELDS:
        if not link:
            raise HTTPException(status_code=400, detail="Link is required")
        patch[field] = link
    else:
        if not link and not payload.file:
            raise HTTPException(status_code=400, detail="Upload the file or add its link to complete this task")
        if link:
            patch[field] = link
        if payload.file:
            parse_image(payload.file)
            file_id = f"ccf_{uuid.uuid4().hex[:12]}"
            await db.calendar_creative_files.insert_one({
                "file_id": file_id,
                "project_id": task.get("project_id"),
                "entry_id": task.get("content_calendar_entry_id"),
                "field": field,
                "filename": (payload.file.name or "file")[:200],
                "content_type": payload.file.content_type.lower(),
                "data_url": payload.file.data_url,
                "uploaded_by": user.user_id,
                "uploaded_by_name": user.name,
                "uploaded_at": now,
            })
            old_id = entry.get(f"{field}_file_id")
            if old_id:
                await db.calendar_creative_files.delete_one({"file_id": old_id})
            patch[f"{field}_file_id"] = file_id
            patch[f"{field}_file_name"] = (payload.file.name or "file")[:200]

    patch.update({
        f"{field}_status": "pending",
        f"{field}_reject_reason": "",
        f"{field}_task_status": "completed",
        f"{field}_submitted_by_name": user.name,
    })
    await _set_entry(db, task, patch)
    await db.our_tasks.update_one(
        {"task_id": task_id},
        {"$set": {"status": "completed", "calendar_submitted_link": link or None, "reference_image": None, "updated_at": now}},
    )
    return await db.our_tasks.find_one({"task_id": task_id}, {"_id": 0})


@our_tasks_router.get("/calendar-files/{file_id}")
async def get_calendar_creative_file(file_id: str, request: Request):
    from server import get_current_user, db
    await get_current_user(request)
    doc = await db.calendar_creative_files.find_one({"file_id": file_id}, {"_id": 0})
    if not doc:
        raise HTTPException(status_code=404, detail="File not found")
    return doc


@our_tasks_router.post("/tasks/{task_id}/calendar-posting")
async def calendar_posting_action(task_id: str, payload: CalendarPostingPayload, request: Request):
    """The posting assignee either schedules the post (needs a date) or marks
    it posted. Posting completes this task and creates the next-day report
    task for the same person; either way the calendar row's status follows."""
    from server import get_current_user, db
    user = await get_current_user(request)
    task, project, entry, field = await _calendar_task_and_entry(db, task_id)
    if field != "posting":
        raise HTTPException(status_code=400, detail="This task isn't a posting task")
    _require_assignee(task, user)
    if not entry:
        raise HTTPException(status_code=404, detail="This post was removed from the Content Calendar")
    if task.get("status") == "completed":
        raise HTTPException(status_code=400, detail="This post is already marked as posted")

    now = datetime.now(timezone.utc).isoformat()
    if payload.action == "schedule":
        try:
            datetime.strptime(payload.scheduled_date or "", "%Y-%m-%d")
        except ValueError:
            raise HTTPException(status_code=400, detail="Pick the date it's scheduled for")
        if payload.scheduled_time:
            try:
                datetime.strptime(payload.scheduled_time, "%H:%M")
            except ValueError:
                raise HTTPException(status_code=400, detail="Time must look like 14:30")
        await _set_entry(db, task, {
            "status": "scheduled",
            "scheduled_date": payload.scheduled_date,
            "scheduled_time": payload.scheduled_time or "",
            "scheduled_by_name": user.name,
            "posting_task_status": "scheduled",
        })
        await db.our_tasks.update_one({"task_id": task_id}, {"$set": {"status": "in_progress", "updated_at": now}})
    elif payload.action == "post":
        patch = {
            "status": "posted",
            "posted_by_name": user.name,
            "posted_at": now,
            "posting_task_status": "completed",
        }
        # The day after the post date the same person is asked for the live
        # link + results, as a task of its own (created once).
        report_task_id = entry.get("report_task_id")
        if not report_task_id:
            title = entry.get("post_title") or "Untitled Post"
            report_due = _next_day(entry.get("post_date"))
            report_task_id = f"ot_{uuid.uuid4().hex[:12]}"
            await db.our_tasks.insert_one({
                "task_id": report_task_id,
                "task_name": f"Post Report: {title}",
                "description": (
                    f"Submit the live post link and how it did (likes, comments, shares, reach) for: "
                    f"{title}{' · ' + entry['platform'] if entry.get('platform') else ''}"
                    f"{' · ' + entry['post_date'] if entry.get('post_date') else ''}"
                ),
                "status": "pending",
                "priority": "medium",
                "type": "general",
                "tags": [],
                "assigned_to": task["assigned_to"],
                "created_by": user.user_id,
                "created_by_name": user.name,
                "due_date": report_due,
                "work_link": None,
                "department": "social_media",
                "category": "Posting Report",
                "project_id": task.get("project_id"),
                "project_name": (project or {}).get("name"),
                "content_calendar_entry_id": task["content_calendar_entry_id"],
                "content_calendar_field": "post_report",
                "time_tracking": {"total_seconds": 0, "status": "not_started", "sessions": []},
                "created_at": now,
                "updated_at": now,
            })
            patch.update({
                "report_task_id": report_task_id,
                "report_assignee": task["assigned_to"],
                "report_date": report_due,
                "report_task_status": "assigned",
            })
        await _set_entry(db, task, patch)
        await db.our_tasks.update_one({"task_id": task_id}, {"$set": {"status": "completed", "reference_image": None, "updated_at": now}})
    else:
        raise HTTPException(status_code=400, detail="Action must be 'schedule' or 'post'")
    return await db.our_tasks.find_one({"task_id": task_id}, {"_id": 0})


@our_tasks_router.post("/tasks/{task_id}/calendar-report")
async def submit_calendar_post_report(task_id: str, payload: CalendarReportPayload, request: Request):
    """The next-day task: the live post link and the results."""
    from server import get_current_user, db
    user = await get_current_user(request)
    task, project, entry, field = await _calendar_task_and_entry(db, task_id)
    if field != "post_report":
        raise HTTPException(status_code=400, detail="This task isn't a post report task")
    _require_assignee(task, user)
    link = (payload.post_link or "").strip()
    if not link:
        raise HTTPException(status_code=400, detail="Post link is required")
    if not entry:
        raise HTTPException(status_code=404, detail="This post was removed from the Content Calendar")

    now = datetime.now(timezone.utc).isoformat()
    await _set_entry(db, task, {
        "post_link": link,
        "post_report": {
            "likes": payload.likes, "comments": payload.comments,
            "shares": payload.shares, "reach": payload.reach,
            "submitted_by_name": user.name, "submitted_at": now,
        },
        "report_task_status": "completed",
    })
    await db.our_tasks.update_one(
        {"task_id": task_id},
        {"$set": {"status": "completed", "calendar_submitted_link": link, "reference_image": None, "updated_at": now}},
    )
    return await db.our_tasks.find_one({"task_id": task_id}, {"_id": 0})


# Time tracking actions
@our_tasks_router.post("/tasks/{task_id}/time")
async def time_tracking_action(task_id: str, action_data: TimeTrackingAction, request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)
    
    try:
        task = await db.our_tasks.find_one({"task_id": task_id})
        if not task:
            raise HTTPException(status_code=404, detail="Task not found")
        
        # Meta Ads ad tasks: can't start until the earlier steps are done, and
        # can't be finished from the timer — they complete by submitting.
        if task.get("ad_field") and action_data.action in ("start", "resume", "finish"):
            from ad_tasks_routes import guard_ad_task
            await guard_ad_task(db, task, "complete" if action_data.action == "finish" else "start")

        now = datetime.now(timezone.utc)
        time_tracking = task.get("time_tracking", {"total_seconds": 0, "status": "not_started", "sessions": []})
        action = action_data.action
        
        if action == "start":
            if time_tracking.get("status") == "running":
                raise HTTPException(status_code=400, detail="Timer already running")
            
            # Start a new session
            time_tracking["status"] = "running"
            time_tracking["current_session_start"] = now.isoformat()
            time_tracking["sessions"].append({
                "start": now.isoformat(),
                "end": None,
                "duration_seconds": 0,
                "user_id": user.user_id
            })
            
            # Update task status to in_progress if pending
            task_status = task.get("status", "pending")
            if task_status == "pending":
                await db.our_tasks.update_one(
                    {"task_id": task_id},
                    {"$set": {"status": "in_progress"}}
                )
        
        elif action == "pause":
            if time_tracking.get("status") != "running":
                raise HTTPException(status_code=400, detail="Timer not running")
            
            # End current session
            if time_tracking["sessions"]:
                current_session = time_tracking["sessions"][-1]
                if current_session["end"] is None:
                    start_time = datetime.fromisoformat(current_session["start"].replace('Z', '+00:00'))
                    duration = (now - start_time).total_seconds()
                    current_session["end"] = now.isoformat()
                    current_session["duration_seconds"] = int(duration)
                    time_tracking["total_seconds"] += int(duration)
            
            time_tracking["status"] = "paused"
            time_tracking.pop("current_session_start", None)
        
        elif action == "resume":
            if time_tracking.get("status") == "running":
                raise HTTPException(status_code=400, detail="Timer already running")
            
            # Start a new session
            time_tracking["status"] = "running"
            time_tracking["current_session_start"] = now.isoformat()
            time_tracking["sessions"].append({
                "start": now.isoformat(),
                "end": None,
                "duration_seconds": 0,
                "user_id": user.user_id
            })
        
        elif action == "finish":
            # End current session if running
            if time_tracking.get("status") == "running" and time_tracking["sessions"]:
                current_session = time_tracking["sessions"][-1]
                if current_session["end"] is None:
                    start_time = datetime.fromisoformat(current_session["start"].replace('Z', '+00:00'))
                    duration = (now - start_time).total_seconds()
                    current_session["end"] = now.isoformat()
                    current_session["duration_seconds"] = int(duration)
                    time_tracking["total_seconds"] += int(duration)
            
            time_tracking["status"] = "finished"
            time_tracking.pop("current_session_start", None)
            # Deliberately does NOT touch task.status — "finish" stops the
            # timer only. Marking the task itself done is the Complete
            # button's job (update_task_status), which routes through the
            # Send for Approval flow. This used to also set status to
            # "completed" directly here, silently bypassing that approval
            # step every time someone just stopped their timer.

        await db.our_tasks.update_one(
            {"task_id": task_id},
            {"$set": {
                "time_tracking": time_tracking,
                "updated_at": now.isoformat()
            }}
        )
        
        updated = await db.our_tasks.find_one({"task_id": task_id}, {"_id": 0})
        return updated
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# Get tasks by date (for calendar day detail view)
@our_tasks_router.get("/tasks/by-date/{date}")
async def get_tasks_by_date(date: str, request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)
    
    try:
        # Parse date
        target_date = datetime.strptime(date, "%Y-%m-%d")
        next_date = target_date + timedelta(days=1)
        today = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
        
        is_future = target_date.date() > today.date()
        
        # Build query for tasks
        if is_future:
            base_query = {"due_date": date}
        else:
            base_query = {
                "$or": [
                    {"due_date": date},
                    {"created_at": {"$gte": target_date.isoformat(), "$lt": next_date.isoformat()}},
                    {"updated_at": {"$gte": target_date.isoformat(), "$lt": next_date.isoformat()}}
                ]
            }
        
        tasks = await db.our_tasks.find(base_query, {"_id": 0}).sort("created_at", -1).to_list(100)

        # Batch-load all referenced users in a single query, then enrich.
        if tasks:
            uid_set = set()
            for t in tasks:
                for k in ("assigned_to", "assigned_by", "created_by"):
                    if t.get(k):
                        uid_set.add(t[k])
            user_rows = await db.users.find(
                {"user_id": {"$in": list(uid_set)}}, {"_id": 0, "user_id": 1, "name": 1},
            ).to_list(500) if uid_set else []
            name_by_uid = {u["user_id"]: u.get("name", "Unknown") for u in user_rows}

            for task in tasks:
                task["assigned_to_name"] = name_by_uid.get(task.get("assigned_to")) if task.get("assigned_to") else None
                task["assigned_by_name"] = name_by_uid.get(task.get("assigned_by")) if task.get("assigned_by") else None
                task["created_by_name"] = name_by_uid.get(task.get("created_by")) if task.get("created_by") else None

                # Compute day_seconds from sessions
                day_seconds = 0
                sessions = task.get("time_tracking", {}).get("sessions") or []
                for session in sessions:
                    if (session.get("start") or "").startswith(date):
                        day_seconds += session.get("duration_seconds", 0)
                task["day_seconds"] = day_seconds

        return {"date": date, "is_future": is_future, "tasks": tasks}
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid date format. Use YYYY-MM-DD")
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# Inline-edit start/end time of a task's timer
@our_tasks_router.patch("/tasks/{task_id}/time-edit")
async def edit_time_tracking(task_id: str, payload: TimeEditPayload, request: Request):
    """
    Edit the Start Time and/or End Time of a task's timer.
    Behaviour:
      - If task has no sessions: create one session with the given start/end.
      - If sessions exist: update the FIRST session's start and the LAST session's end.
      - Recalculates total_seconds based on all sessions.
      - Time values may be "HH:MM" (combined with `date` or today's date) or full ISO timestamps.
    """
    from server import get_current_user, db
    user = await get_current_user(request)

    task = await db.our_tasks.find_one({"task_id": task_id})
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")

    # Locked once started-and-stopped (timer finished) or once Operations has approved —
    # mirrors the frontend's edit-button visibility rules.
    existing_status = (task.get("time_tracking") or {}).get("status")
    if existing_status == "finished":
        raise HTTPException(status_code=400, detail="Task time is locked once started and stopped")
    if task.get("approval_request", {}).get("status") == "approved":
        raise HTTPException(status_code=400, detail="Task time is locked — already approved by Operations")

    # Determine base date — explicit, else first existing session date, else today
    base_date = payload.date
    if not base_date:
        existing_sessions = task.get("time_tracking", {}).get("sessions", [])
        if existing_sessions and existing_sessions[0].get("start"):
            base_date = existing_sessions[0]["start"][:10]
        else:
            base_date = datetime.now(timezone.utc).strftime("%Y-%m-%d")

    def to_iso(value: Optional[str]) -> Optional[str]:
        if not value:
            return None
        # If already looks like ISO (has 'T'), return as-is
        if "T" in value:
            return value
        # Otherwise treat as HH:MM and combine with base_date in UTC
        try:
            hh, mm = value.split(":")[:2]
            dt = datetime.strptime(f"{base_date} {int(hh):02d}:{int(mm):02d}", "%Y-%m-%d %H:%M").replace(tzinfo=timezone.utc)
            return dt.isoformat()
        except Exception:
            raise HTTPException(status_code=400, detail=f"Invalid time format: {value}. Use HH:MM")

    new_start_iso = to_iso(payload.start_time)
    new_end_iso = to_iso(payload.end_time)

    time_tracking = task.get("time_tracking") or {"total_seconds": 0, "status": "not_started", "sessions": []}
    sessions = time_tracking.get("sessions", [])
    now = datetime.now(timezone.utc)

    def parse_dt(value: str) -> datetime:
        try:
            dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except Exception:
            raise HTTPException(status_code=400, detail=f"Invalid time: {value}")
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)

    # A running timer is one whose last session is still open.
    was_running = bool(sessions) and time_tracking.get("status") == "running" and not sessions[-1].get("end")
    closes_running = was_running and bool(new_end_iso) and not payload.till_now
    started_now = False

    # "Till now": the timer runs from the given start time until the user
    # pauses / finishes it (or later sets an end time by hand).
    if payload.till_now:
        if new_end_iso:
            raise HTTPException(status_code=400, detail="Choose either an end time or Till now, not both")
        if not new_start_iso:
            raise HTTPException(status_code=400, detail="Choose the start time to run the timer from")
        if parse_dt(new_start_iso) > now + timedelta(minutes=1):
            raise HTTPException(status_code=400, detail="Start time can't be in the future")
    if closes_running and parse_dt(new_end_iso) > now + timedelta(minutes=1):
        raise HTTPException(status_code=400, detail="End time can't be in the future")

    if not sessions:
        if not new_start_iso and not new_end_iso:
            raise HTTPException(status_code=400, detail="Provide at least start_time or end_time")
        if not new_start_iso:
            raise HTTPException(status_code=400, detail="start_time required when no existing sessions")
        if payload.till_now:
            # Same rule as pressing Start: Meta Ads tasks wait for their earlier steps.
            if task.get("ad_field"):
                from ad_tasks_routes import guard_ad_task
                await guard_ad_task(db, task, "start")
            started_now = True
        # Create a new session from start to end; Till now leaves it open (running).
        sessions = [{
            "start": new_start_iso,
            "end": new_end_iso,
            "duration_seconds": 0,
            "user_id": user.user_id,
        }]
    else:
        if payload.till_now and not was_running:
            raise HTTPException(
                status_code=400,
                detail="Till now only applies to a task that hasn't started or is running — use Resume on the timer",
            )
        if new_start_iso:
            sessions[0]["start"] = new_start_iso
        if new_end_iso:
            sessions[-1]["end"] = new_end_iso

    # Validate that end > start for each session that has both
    for s in sessions:
        if s.get("start") and s.get("end"):
            try:
                st = datetime.fromisoformat(s["start"].replace("Z", "+00:00"))
                en = datetime.fromisoformat(s["end"].replace("Z", "+00:00"))
                if en <= st:
                    raise HTTPException(status_code=400, detail="End time must be after start time")
                s["duration_seconds"] = int((en - st).total_seconds())
            except HTTPException:
                raise
            except Exception:
                pass

    # Recalculate total_seconds across all sessions
    total = sum(int(s.get("duration_seconds") or 0) for s in sessions)
    time_tracking["sessions"] = sessions
    time_tracking["total_seconds"] = total

    last = sessions[-1]
    if payload.till_now:
        time_tracking["status"] = "running"
        time_tracking["current_session_start"] = last["start"]
    elif closes_running:
        # Setting an end time on a running timer stops it (like Pause).
        time_tracking["status"] = "paused"
        time_tracking.pop("current_session_start", None)
    elif last.get("end") and time_tracking.get("status") != "running":
        time_tracking["status"] = time_tracking.get("status") or "paused"

    set_fields = {
        "time_tracking": time_tracking,
        "updated_at": now.isoformat(),
    }
    if started_now and task.get("status", "pending") == "pending":
        set_fields["status"] = "in_progress"

    await db.our_tasks.update_one({"task_id": task_id}, {"$set": set_fields})

    updated = await db.our_tasks.find_one({"task_id": task_id}, {"_id": 0})
    return updated

# ============== TASK APPROVAL REQUESTS ==============
# Allows a task assignee to request approval from a specific role
# (operations / pm / ceo / marketing_head / hr). Stored on the task itself
# and surfaced in the Approvals page.

VALID_APPROVER_ROLES = {"operations", "pm", "ceo", "marketing_head", "hr"}

@our_tasks_router.post("/tasks/{task_id}/request-approval")
async def request_task_approval(task_id: str, payload: ApprovalRequestPayload, request: Request):
    from server import get_current_user, db
    user = await get_current_user(request)

    if payload.approver_role not in VALID_APPROVER_ROLES:
        raise HTTPException(status_code=400, detail=f"Invalid approver_role. Allowed: {sorted(VALID_APPROVER_ROLES)}")

    work_link = (payload.work_link or "").strip()
    if not work_link:
        raise HTTPException(status_code=400, detail="Work link is required to send for approval")

    task = await db.our_tasks.find_one({"task_id": task_id})
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")

    # Meta Ads ad tasks complete by submitting from their panel, not by approval.
    if task.get("ad_field"):
        from ad_tasks_routes import guard_ad_task
        await guard_ad_task(db, task, "complete")

    approval_request = {
        "approver_role": payload.approver_role,
        "approver_user_id": payload.approver_user_id,
        "department": payload.department,
        "note": payload.note,
        "work_link": work_link,
        "status": "pending",  # pending | approved | rejected
        "requested_by": user.user_id,
        "requested_by_name": user.name,
        "requested_at": datetime.now(timezone.utc).isoformat(),
        "decided_by": None,
        "decided_at": None,
        "decision_remarks": None,
    }

    await db.our_tasks.update_one(
        {"task_id": task_id},
        {"$set": {
            "approval_request": approval_request,
            "work_link": work_link,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }}
    )
    return {"message": "Approval requested", "approval_request": approval_request}


@our_tasks_router.get("/approvals/pending")
async def list_pending_task_approvals(request: Request, approver_role: Optional[str] = None, department: Optional[str] = None):
    """Return tasks with pending approval_request, optionally filtered by approver_role and department.
    The Approvals page calls this to show pending task approval requests."""
    from server import get_current_user, db
    user = await get_current_user(request)

    query: dict = {"approval_request.status": "pending"}
    if approver_role:
        query["approval_request.approver_role"] = approver_role
    if department:
        query["approval_request.department"] = department

    tasks = await db.our_tasks.find(query, {"_id": 0}).sort("approval_request.requested_at", -1).to_list(200)
    # Tasks imported from GitHub live in their own collection.
    from git_info_routes import pending_git_approvals
    git = await pending_git_approvals(db, user, approver_role, department)
    if git:
        tasks = sorted(tasks + git, key=lambda t: str(t["approval_request"].get("requested_at") or ""), reverse=True)
    return tasks


@our_tasks_router.post("/tasks/{task_id}/approval-decision")
async def decide_task_approval(task_id: str, payload: dict, request: Request):
    """Decide on a task approval request.
    payload:
      { decision: 'approve' | 'reject' | 'forward_ceo',
        approved_by: 'operations' | 'client' (required for approve),
        remarks: str (required for reject) }

    Behaviour:
      - approve         → mark approved, store who approved (operations/client)
      - forward_ceo     → keep status=pending, switch approver_role to 'ceo' (re-route)
      - reject          → mark rejected AND create a new task in our_tasks for the original assignee
                          with title "[Rejected by <role>] <original task>" and remarks in description
    """
    from server import get_current_user, db
    user = await get_current_user(request)

    decision = (payload or {}).get("decision")
    if decision not in {"approve", "reject", "forward_ceo", "forward_operations"}:
        raise HTTPException(status_code=400, detail="decision must be 'approve', 'reject', 'forward_ceo', or 'forward_operations'")

    tasks_coll = db.our_tasks
    task = await db.our_tasks.find_one({"task_id": task_id})
    if not task:
        from git_info_routes import git_task_to_decide
        task, tasks_coll = await git_task_to_decide(db, user, task_id), db.git_tasks
    if not task or not task.get("approval_request"):
        raise HTTPException(status_code=404, detail="Task or pending approval not found")

    now_iso = datetime.now(timezone.utc).isoformat()
    req = task.get("approval_request") or {}

    if decision == "approve":
        approved_by = (payload or {}).get("approved_by")
        if approved_by not in {"operations", "client"}:
            raise HTTPException(status_code=400, detail="approved_by must be 'operations' or 'client'")
        await tasks_coll.update_one(
            {"task_id": task_id},
            {"$set": {
                "approval_request.status": "approved",
                "approval_request.decided_by": user.user_id,
                "approval_request.decided_at": now_iso,
                "approval_request.approved_by_role": approved_by,
                "updated_at": now_iso,
            }}
        )

    elif decision == "forward_ceo":
        # Re-route the same pending request to CEO queue
        await tasks_coll.update_one(
            {"task_id": task_id},
            {"$set": {
                "approval_request.approver_role": "ceo",
                "approval_request.forwarded_by": user.user_id,
                "approval_request.forwarded_from": req.get("approver_role"),
                "approval_request.forwarded_at": now_iso,
                "updated_at": now_iso,
            }}
        )

    elif decision == "forward_operations":
        # PM / Marketing Head approves at their level and forwards to Operations for final approval
        await tasks_coll.update_one(
            {"task_id": task_id},
            {"$set": {
                "approval_request.approver_role": "operations",
                "approval_request.forwarded_by": user.user_id,
                "approval_request.forwarded_from": req.get("approver_role"),
                "approval_request.forwarded_at": now_iso,
                "approval_request.intermediate_approved_by_role": req.get("approver_role"),
                "approval_request.intermediate_approved_at": now_iso,
                "updated_at": now_iso,
            }}
        )

    else:  # reject
        remarks = ((payload or {}).get("remarks") or "").strip()
        if not remarks:
            raise HTTPException(status_code=400, detail="Remarks are required when rejecting")

        # Capture the rejecting role label (PM / Operations / CEO / Marketing Head / HR / Client)
        rejected_by_role = (payload or {}).get("rejected_by_role") or req.get("approver_role") or "operations"
        role_label_map = {
            "operations": "Operations",
            "pm": "PM",
            "ceo": "CEO",
            "marketing_head": "Marketing Head",
            "hr": "HR",
            "client": "Client",
        }
        rejected_label = role_label_map.get(rejected_by_role, rejected_by_role.title())

        # Mark original task's approval as rejected
        await tasks_coll.update_one(
            {"task_id": task_id},
            {"$set": {
                "approval_request.status": "rejected",
                "approval_request.decided_by": user.user_id,
                "approval_request.decided_at": now_iso,
                "approval_request.decision_remarks": remarks,
                "approval_request.rejected_by_role": rejected_by_role,
                "updated_at": now_iso,
            }}
        )

        # Create a NEW task assigned back to the original assignee/requester
        original_assignee = task.get("assigned_to") or req.get("requested_by")
        new_task = {
            "task_id": f"ot_{uuid.uuid4().hex[:12]}",
            "task_name": f"[Rejected by {rejected_label}] {task.get('task_name', 'Task')}",
            "description": f"Rejection remarks: {remarks}\n\nOriginal task: {task.get('task_name')}\nOriginal task_id: {task_id}",
            "status": "pending",
            "priority": task.get("priority") or "high",
            "type": task.get("type") or "general",
            "tags": list({*(task.get("tags") or []), f"rejected_by_{rejected_by_role}", "rework"}),
            "assigned_to": original_assignee,
            "created_by": user.user_id,
            "created_by_name": user.name,
            "due_date": None,
            "work_link": task.get("work_link"),
            "department": req.get("department") or task.get("department"),
            "parent_task_id": task_id,
            "rejection_metadata": {
                "rejected_by_role": rejected_by_role,
                "rejected_by_user_id": user.user_id,
                "rejected_by_name": user.name,
                "remarks": remarks,
                "rejected_at": now_iso,
            },
            "time_tracking": {"total_seconds": 0, "status": "not_started", "sessions": []},
            "created_at": now_iso,
            "updated_at": now_iso,
        }
        await db.our_tasks.insert_one(new_task)

    updated = await tasks_coll.find_one({"task_id": task_id}, {"_id": 0})
    return updated



# -----------------------------------------------------------------------------
# Meeting group helpers — collapse duplicate Meeting/Team-Meeting/Client-Meeting
# tasks that were created one-per-assignee. Two siblings belong to the same
# meeting group when ANY of these is true:
#   1. They share a non-empty `meeting_group_id`.
#   2. type ∈ {meeting, team_meeting, client_meeting} AND task_name AND
#      due_date AND created_by all match (legacy heuristic).
# -----------------------------------------------------------------------------
MEETING_FAMILY = {"meeting", "team_meeting", "client_meeting"}


async def _meeting_siblings_query(task: dict) -> Optional[dict]:
    t = (task.get("type") or "").lower()
    if t not in MEETING_FAMILY:
        return None
    gid = task.get("meeting_group_id")
    if gid:
        return {"meeting_group_id": gid}
    # Heuristic fallback for legacy duplicates that share creator + name + date.
    name = task.get("task_name")
    creator = task.get("created_by")
    due_date = task.get("due_date")
    if not (name and creator):
        return None
    return {
        "type": {"$in": list(MEETING_FAMILY)},
        "task_name": name,
        "created_by": creator,
        "due_date": due_date or None,
    }


@our_tasks_router.get("/tasks/{task_id}/meeting-group")
async def get_meeting_group(task_id: str, request: Request):
    """Return all sibling meeting tasks (one row per assignee), each with name + status."""
    from server import get_current_user, db
    await get_current_user(request)
    task = await db.our_tasks.find_one({"task_id": task_id})
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    query = await _meeting_siblings_query(task)
    if not query:
        # Not a meeting — return itself as a group of 1.
        return {
            "is_meeting_group": False,
            "meeting_group_id": None,
            "members": [{
                "task_id": task["task_id"],
                "assigned_to": task.get("assigned_to"),
                "assigned_to_name": task.get("assigned_to_name") or "—",
                "status": task.get("status") or "pending",
            }],
        }
    siblings = []
    async for sib in db.our_tasks.find(query, {"_id": 0}):
        siblings.append(sib)
    # Lazy backfill: if heuristic matched ≥2 siblings without a stored group_id,
    # write one shared id back so future cascades are O(1) lookups.
    if siblings and not task.get("meeting_group_id"):
        gid = f"mtg_{uuid.uuid4().hex[:12]}"
        sibling_ids = [s["task_id"] for s in siblings]
        await db.our_tasks.update_many(
            {"task_id": {"$in": sibling_ids}},
            {"$set": {"meeting_group_id": gid}},
        )
        for s in siblings:
            s["meeting_group_id"] = gid
    # Resolve assignee names for any sibling missing them.
    user_ids = list({s.get("assigned_to") for s in siblings if s.get("assigned_to")})
    name_map = {}
    if user_ids:
        async for u in db.users.find({"user_id": {"$in": user_ids}}, {"_id": 0, "user_id": 1, "name": 1}):
            name_map[u["user_id"]] = u.get("name") or "—"
    members = [
        {
            "task_id": s["task_id"],
            "assigned_to": s.get("assigned_to"),
            "assigned_to_name": s.get("assigned_to_name") or name_map.get(s.get("assigned_to"), "—"),
            "status": s.get("status") or "pending",
            "approval_request": s.get("approval_request"),
        }
        for s in siblings
    ]
    members.sort(key=lambda m: (m["assigned_to_name"] or "").lower())
    return {
        "is_meeting_group": len(members) > 1,
        "meeting_group_id": siblings[0].get("meeting_group_id") if siblings else None,
        "members": members,
    }


class GroupStatusPayload(BaseModel):
    status: str  # e.g. 'completed', 'approved' (mapped to operations approval)


@our_tasks_router.post("/tasks/{task_id}/group-status")
async def cascade_group_status(task_id: str, payload: GroupStatusPayload, request: Request):
    """Cascade a status change to every sibling task in the same meeting group.

    Used by "Approve All" / "Mark all complete" inside the Assign-to-Team
    meeting-group popup. Returns the count of tasks updated.
    """
    from server import get_current_user, db
    await get_current_user(request)
    task = await db.our_tasks.find_one({"task_id": task_id})
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    query = await _meeting_siblings_query(task)
    if not query:
        # Not a meeting — fall back to single-task update.
        await db.our_tasks.update_one(
            {"task_id": task_id},
            {"$set": {"status": payload.status, "updated_at": datetime.now(timezone.utc).isoformat()}},
        )
        return {"updated": 1}
    res = await db.our_tasks.update_many(
        query,
        {"$set": {"status": payload.status, "updated_at": datetime.now(timezone.utc).isoformat()}},
    )
    # Also auto-stamp a group_id if missing so future calls hit the O(1) path.
    if not task.get("meeting_group_id"):
        gid = f"mtg_{uuid.uuid4().hex[:12]}"
        await db.our_tasks.update_many(query, {"$set": {"meeting_group_id": gid}})
    return {"updated": res.modified_count}


@our_tasks_router.get("/tasks/{task_id}/timeline")
async def get_task_timeline(task_id: str, request: Request):
    """Return a chronological audit timeline for one task.

    Only Super Admin / Admin can view this — the frontend also gates the
    eye-on-clock icon to super_admin. Events are synthesised from existing
    task fields (created_at, approval_request) plus the dedicated
    `task_events` collection, which every write path (edit, reassign, status
    change, delete) appends a specific entry to. A since-deleted task still
    has a timeline — its "deleted" event and everything before it — as long
    as anything was ever logged for its task_id.
    """
    from server import get_current_user, db
    user = await get_current_user(request)
    role = (user.role or "").lower()
    if role not in ("super_admin", "admin"):
        raise HTTPException(status_code=403, detail="Timeline is visible to Super Admin only")

    task = await db.our_tasks.find_one({"task_id": task_id}, {"_id": 0})
    task_events = await db.task_events.find({"task_id": task_id}, {"_id": 0}).sort("at", 1).to_list(500)
    if not task and not task_events:
        raise HTTPException(status_code=404, detail="Task not found")
    logged_kinds = {ev.get("kind") for ev in task_events}
    events = []

    if task:
        # Synthesised events from the task document itself. "created" is only
        # synthesised here for tasks that predate explicit create-time
        # logging — new ones already have it in task_events. Edits,
        # reassignments, status changes and deletion always come from there.
        if task.get("created_at") and "created" not in logged_kinds:
            events.append({
                "kind": "created",
                "at": task["created_at"],
                "by": task.get("created_by_name") or task.get("created_by") or "—",
                "summary": f"Task created — \"{task.get('task_name','')}\"",
                "details": {
                    "assigned_to": task.get("assigned_to_name"),
                    "due_date": task.get("due_date"),
                    "due_time": task.get("due_time"),
                    "type": task.get("type"),
                },
            })
        ar = task.get("approval_request") or {}
        if ar.get("requested_at"):
            events.append({
                "kind": "approval_requested",
                "at": ar["requested_at"],
                "by": ar.get("requested_by_name") or ar.get("requested_by") or "—",
                "summary": f"Approval requested → {ar.get('approver_role') or 'operations'}",
                "details": {"note": ar.get("note"), "status": ar.get("status")},
            })
        if ar.get("decided_at"):
            events.append({
                "kind": "approval_decided",
                "at": ar["decided_at"],
                "by": ar.get("decided_by_name") or ar.get("decided_by") or "—",
                "summary": f"Approval {ar.get('status') or 'decided'} by {ar.get('approver_role') or 'operations'}",
                "details": {"comment": ar.get("decision_comment"), "status": ar.get("status")},
            })

    # Dedicated event log entries — created (new tasks) / edited / reassigned
    # / status_changed / deleted, everything the write paths log explicitly.
    for ev in task_events:
        # Normalise the timestamp to ISO string so the merge sort below
        # doesn't blow up comparing str vs datetime.
        v = ev.get("at")
        if hasattr(v, "isoformat"):
            ev["at"] = v.isoformat()
        events.append(ev)

    # Sort ascending and return.
    events.sort(key=lambda e: str(e.get("at") or ""))
    return {"task_id": task_id, "task_deleted": not task, "events": events}


async def _log_task_event(task_id: str, kind: str, user, summary: str, details: Optional[dict] = None):
    """Append one row to the `task_events` audit log. Best-effort, never raises."""
    try:
        from server import db
        await db.task_events.insert_one({
            "task_id": task_id,
            "kind": kind,
            "at": datetime.now(timezone.utc).isoformat(),
            "by": getattr(user, "user_id", None) or "—",
            "by_name": getattr(user, "name", None) or "—",
            "summary": summary,
            "details": details or {},
        })
    except Exception:
        pass

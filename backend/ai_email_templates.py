"""Starting texts for the Email Agent. They are saved as drafts: the owner edits and approves them."""

_FOLLOW_UP = (
    "Hi {first_name},\n\nI wrote to you a few days ago about %s at {company}.\n\n"
    "If it would help, I can show you on a short call how one screen could replace the separate files. "
    "Is that worth 15 minutes?"
)
_LAST = (
    "Hi {first_name},\n\nThis is my last email about this. If %s is something you want to fix this year, "
    "you can pick a time here:\n{booking_link}\n\nIf not, no problem, and I wish {company} a good year."
)


def _set(key, industry, subject, body, topic, last_topic):
    return {"template_id": f"start_{key}", "name": f"{industry}: first version", "industry": industry, "steps": [
        {"subject": subject, "body": body, "wait_days": 0},
        {"subject": "", "body": _FOLLOW_UP % topic, "wait_days": 3},
        {"subject": "", "body": _LAST % last_topic, "wait_days": 7},
    ]}


STARTERS = [
    _set("construction", "Construction", "site updates at {company}",
         "Hi {first_name},\n\n{opening}\n\nWhen site updates, purchases and costs sit in different chats and spreadsheets, "
         "it is hard to see early that a project is going over budget. We build one system that puts them on a single screen.\n\n"
         "How do you follow project costs at {company} today?",
         "following site updates and project costs", "seeing project costs early"),
    _set("hospital", "Hospital", "daily reports at {company}",
         "Hi {first_name},\n\n{opening}\n\nWhen appointments, billing, stock and staff rosters are in separate tools, someone has to "
         "put the daily report together by hand. We build one system that brings the management side into a single screen.\n\n"
         "Who puts that report together at {company} today?",
         "putting the daily management report together", "the daily reporting work"),
    _set("manufacturing", "Manufacturing", "production and stock at {company}",
         "Hi {first_name},\n\n{opening}\n\nWhen orders, stock and production are kept in different spreadsheets, the numbers rarely "
         "agree on the same day. We build one system that keeps them together.\n\n"
         "How do you check stock against open orders at {company} today?",
         "keeping stock and production numbers together", "matching stock with orders"),
]

"""Boss2026 leads -> Sales > Pre-sales ("Boss 2026" stage, red Boss2026 tag); no server or DB."""
import asyncio
import os
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import leads_v2_routes as lv
import bni_campaign_routes as c


class Cursor:
    def __init__(self, rows):
        self.rows = rows

    def __aiter__(self):
        async def gen():
            for r in self.rows:
                yield r
        return gen()


BOSS = {
    "lead_id": "boss_abc", "name": "Ravi Kumar", "phone": "98765 43210", "wa_phone": "919876543210",
    "industry_name": "Kumar Constructions", "category": "Construction",
    "preview_link": "https://example.com/event/boss2026-1?k=x", "created_at": "2026-12-05T13:40:00+00:00",
    "registered_host": "Harish", "host_no": "5",
}


@pytest.fixture
def db(monkeypatch):
    database = SimpleNamespace(
        leads_v2=SimpleNamespace(find_one=AsyncMock(return_value=None), update_one=AsyncMock(), find=lambda *a, **k: Cursor([])),
        lead_stages=SimpleNamespace(find_one=AsyncMock(return_value={"stage_id": "stage_boss"})),
        lead_sources=SimpleNamespace(find_one=AsyncMock(return_value={"name": "Boss2026"}), update_one=AsyncMock()),
        lead_industries=SimpleNamespace(find_one=AsyncMock(return_value=None)),
        lead_settings=SimpleNamespace(find_one_and_update=AsyncMock(return_value=None)),
    )
    monkeypatch.setattr(lv, "db", database)
    return database


def test_new_boss_lead_lands_in_boss_2026_stage_with_tag(db):
    lead_id = asyncio.run(lv.sync_boss2026_presales_lead(BOSS))
    (query, update), kwargs = db.leads_v2.update_one.await_args
    doc = update["$setOnInsert"]
    assert query == {"boss2026_lead_id": "boss_abc"} and kwargs["upsert"] is True
    assert doc["lead_id"] == lead_id
    assert doc["stage_id"] == "stage_boss" and doc["pipeline"] == "pre_sales"
    assert doc["is_boss2026"] is True and doc["source"] == "Boss2026"
    assert doc["name"] == "Ravi Kumar" and doc["phone"] == "+919876543210"
    assert doc["company_name"] == "Kumar Constructions" and doc["industry"] == "Construction"
    assert doc["custom_fields"] == {"preview_link": BOSS["preview_link"]}
    # Keeps the date it registered (IST), so backfilled leads aren't all "today".
    assert doc["date_of_lead"] == "2026-12-05"
    assert doc["registered_host"] == "Harish" and doc["registered_host_no"] == "5"
    assert doc["lead_owner"] == ""  # round robin off


def test_round_robin_gives_new_leads_to_owners_in_turn(db):
    db.lead_settings.find_one_and_update.return_value = {"owner_ids": ["u1", "u2", "u3"], "counter": 4}
    asyncio.run(lv.sync_boss2026_presales_lead(BOSS))
    assert db.leads_v2.update_one.await_args.args[1]["$setOnInsert"]["lead_owner"] == "u2"
    query = db.lead_settings.find_one_and_update.await_args.args[0]
    assert query["enabled"] is True


def test_host_arriving_later_is_filled_in_on_the_existing_lead(db):
    db.leads_v2.find_one.return_value = {"lead_id": "lead_existing"}
    assert asyncio.run(lv.sync_boss2026_presales_lead(BOSS)) == "lead_existing"
    (query, update), _ = db.leads_v2.update_one.await_args
    assert query == {"lead_id": "lead_existing"}
    assert update == {"$set": {"registered_host": "Harish", "registered_host_no": "5"}}


def test_assign_unassigned_spreads_oldest_first(db, monkeypatch):
    monkeypatch.setattr(lv, "get_current_user_from_request", AsyncMock(return_value={"role": "admin", "user_id": "a"}))
    db.lead_settings.find_one = AsyncMock(return_value={"owner_ids": ["u1", "u2"], "counter": 1})
    db.lead_settings.update_one = AsyncMock()
    leads = [{"lead_id": f"l{i}"} for i in range(5)]
    db.leads_v2.find = lambda *a, **k: SimpleNamespace(sort=lambda *a: SimpleNamespace(to_list=AsyncMock(return_value=leads)))
    db.leads_v2.update_one = AsyncMock(return_value=SimpleNamespace(modified_count=1))
    result = asyncio.run(lv.assign_unassigned_boss2026(SimpleNamespace()))
    owners = [c.args[1]["$set"]["lead_owner"] for c in db.leads_v2.update_one.await_args_list]
    assert owners == ["u2", "u1", "u2", "u1", "u2"]
    assert result == {"assigned": 5, "per_owner": {"u1": 2, "u2": 3}}
    assert db.lead_settings.update_one.await_args.args[1] == {"$inc": {"counter": 5}}


def test_already_copied_lead_is_left_alone(db):
    db.leads_v2.find_one.return_value = {"lead_id": "lead_existing", "registered_host": "Harish", "registered_host_no": "5"}
    assert asyncio.run(lv.sync_boss2026_presales_lead(BOSS)) == "lead_existing"
    db.leads_v2.update_one.assert_not_awaited()


def test_phone_already_in_leads_is_tagged_not_duplicated(db):
    db.leads_v2.find = lambda *a, **k: Cursor([{"lead_id": "lead_web", "phone": "+91 98765-43210"}])
    assert asyncio.run(lv.sync_boss2026_presales_lead(BOSS)) == "lead_web"
    (query, update), _ = db.leads_v2.update_one.await_args
    assert query == {"lead_id": "lead_web"}
    assert update["$set"]["is_boss2026"] is True and update["$set"]["boss2026_lead_id"] == "boss_abc"
    assert "stage_id" not in update["$set"]


def test_missing_stage_is_created_after_lead(db):
    db.lead_stages.find_one = AsyncMock(side_effect=[None, {"order": 1}])
    db.lead_stages.update_many = AsyncMock()
    db.lead_stages.insert_one = AsyncMock()
    stage_id = asyncio.run(lv._boss2026_stage_id())
    stage = db.lead_stages.insert_one.await_args.args[0]
    assert stage["stage_id"] == stage_id and stage["name"] == "Boss 2026"
    assert stage["order"] == 2 and stage["pipeline"] == "pre_sales"
    assert db.lead_stages.update_many.await_args.args[1] == {"$inc": {"order": 1}}


def test_one_failure_does_not_stop_the_rest(monkeypatch):
    monkeypatch.setattr(lv, "sync_boss2026_presales_lead", AsyncMock(side_effect=[RuntimeError("x"), "lead_2"]))
    assert asyncio.run(lv.sync_boss2026_presales_leads([{"lead_id": "a"}, {"lead_id": "b"}])) == 1


def test_ingest_copies_accepted_leads_to_presales(monkeypatch):
    boss_rows = [{**BOSS}]
    database = SimpleNamespace(
        wa_settings=SimpleNamespace(find_one=AsyncMock(return_value={"api_key": "k"})),
        boss2026_leads=SimpleNamespace(
            update_one=AsyncMock(return_value=SimpleNamespace(upserted_id="x")),
            find=lambda q, p: SimpleNamespace(to_list=AsyncMock(return_value=boss_rows)),
        ),
    )
    monkeypatch.setitem(sys.modules, "server", SimpleNamespace(db=database))
    monkeypatch.setattr(c, "_get_settings", AsyncMock(return_value={"local_country_code": "91"}))
    copy = AsyncMock()
    monkeypatch.setattr(c, "sync_boss2026_presales_leads", copy)

    async def run():
        req = SimpleNamespace(headers={"x-api-key": "k"}, json=AsyncMock(return_value={"leads": [{"phone": "9876543210"}, {"name": "no phone"}]}))
        result = await c.boss2026_ingest(req)
        await asyncio.gather(*c._background_tasks)
        return result

    result = asyncio.run(run())
    assert result["created"] == 1 and len(result["rejected"]) == 1
    copy.assert_awaited_once_with(boss_rows)


@pytest.mark.parametrize("endpoint", ["delete_lead", "permanent_delete_lead"])
def test_boss2026_leads_cannot_be_deleted(db, monkeypatch, endpoint):
    from fastapi import HTTPException
    monkeypatch.setattr(lv, "get_current_user_from_request", AsyncMock(return_value={"role": "admin", "user_id": "u"}))
    monkeypatch.setattr(lv, "lead_permissions_for", AsyncMock(return_value={"can_delete": True}))
    db.leads_v2.find_one.return_value = {"_id": 1}
    db.leads_v2.delete_one = AsyncMock()
    with pytest.raises(HTTPException) as error:
        asyncio.run(getattr(lv, endpoint)("lead_boss", SimpleNamespace()))
    assert error.value.status_code == 403
    db.leads_v2.update_one.assert_not_awaited()
    db.leads_v2.delete_one.assert_not_awaited()

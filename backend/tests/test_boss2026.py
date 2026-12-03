"""Boss2026 import and campaign regressions; no server or Meta calls."""
import asyncio
import os
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import bni_campaign_routes as c


@pytest.fixture
def db(monkeypatch):
    database = SimpleNamespace(
        wa_settings=SimpleNamespace(find_one=AsyncMock(return_value={"api_key": "test-key"})),
        boss2026_leads=SimpleNamespace(update_one=AsyncMock()),
        bni_campaign_recipients=SimpleNamespace(distinct=AsyncMock(return_value=[])),
    )
    monkeypatch.setitem(sys.modules, "server", SimpleNamespace(db=database))
    monkeypatch.setattr(c, "_get_settings", AsyncMock(return_value={"local_country_code": "91"}))
    return database


def request(body, key="test-key"):
    return SimpleNamespace(headers={"x-api-key": key}, json=AsyncMock(return_value=body))


@pytest.mark.parametrize("key", ["", "wrong-key"])
def test_import_requires_api_key(db, key):
    with pytest.raises(HTTPException) as error:
        asyncio.run(c.boss2026_ingest(request({"phone": "9876543210"}, key)))
    assert error.value.status_code == 401
    db.boss2026_leads.update_one.assert_not_awaited()


def test_import_maps_columns_updates_by_phone_and_reports_rejections(db):
    db.boss2026_leads.update_one.side_effect = [
        SimpleNamespace(upserted_id="new-id"), SimpleNamespace(upserted_id=None),
    ]
    result = asyncio.run(c.boss2026_ingest(request({"leads": [
        {"Name": " Ravi  Kumar ", "Phone Number": "98765 43210",
         "Industry Name": "Kumar Constructions", "Category": "Construction"},
        {"phone": "+91 98765 43210", "category": "Builder"},
        {"name": "Missing phone"}, "invalid row",
    ]})))
    assert result["created"] == 1
    assert result["updated"] == 1
    assert [r["index"] for r in result["rejected"]] == [2, 3]
    first, second = db.boss2026_leads.update_one.await_args_list
    assert first.args[0] == second.args[0] == {"wa_phone": "919876543210"}
    assert first.args[1]["$set"]["name"] == "Ravi Kumar"
    assert first.args[1]["$set"]["industry_name"] == "Kumar Constructions"
    # Partial updates preserve the existing name and opt-out status.
    assert "name" not in second.args[1]["$set"]
    assert "wa_opt_out" not in second.args[1]["$set"]
    assert first.kwargs["upsert"] is True


@pytest.mark.parametrize("body", [[], {"leads": []}, None, {"leads": [{}] * 1001}])
def test_invalid_batches_do_not_write(db, body):
    with pytest.raises(HTTPException) as error:
        asyncio.run(c.boss2026_ingest(request(body)))
    assert error.value.status_code == 400
    db.boss2026_leads.update_one.assert_not_awaited()


def test_campaign_preserves_imported_number_and_skips_ineligible_leads(db):
    lead = {"lead_id": "boss_1", "phone": "9876543210", "wa_phone": "919876543210",
            "name": "Ravi", "industry_name": "Kumar", "category": "Construction"}
    rows = [lead, {**lead, "lead_id": "boss_2"},
            {**lead, "lead_id": "boss_3", "wa_opt_out": True},
            {**lead, "lead_id": "boss_4"}]
    db.boss2026_leads.find = Mock(return_value=SimpleNamespace(to_list=AsyncMock(return_value=rows)))
    db.bni_campaign_recipients.distinct.return_value = ["boss_4"]
    eligible, skipped = asyncio.run(c._resolve_audience(
        db, c.AudienceFilter(source="boss2026", category_names=["Construction"], location_type="international"),
        {"local_country_code": "971", "international_country_code": "44"},
    ))
    assert len(eligible) == 1
    assert eligible[0]["wa_phone"] == "919876543210"
    assert eligible[0]["brand_name"] == "Kumar"
    assert eligible[0]["category_name"] == "Construction"
    assert skipped == {"no_phone": 0, "opted_out": 1, "already_messaged": 1, "duplicate_phone": 1, "excluded": 0}
    assert db.boss2026_leads.find.call_args.args[0] == {"category": {"$in": ["Construction"]}}

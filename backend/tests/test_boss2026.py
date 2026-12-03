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
    monkeypatch.setitem(sys.modules, "server", SimpleNamespace(db=database, get_current_user=AsyncMock(return_value=SimpleNamespace(user_id="tester"))))
    monkeypatch.setattr(c, "_get_settings", AsyncMock(return_value={"local_country_code": "91", "international_country_code": "971",
                                                                  "access_token": "test-token", "phone_number_id": "123", "waba_id": "456", "app_id": "789", "api_version": "v21.0"}))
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


def test_manual_add_saves_normalised_lead(db):
    db.boss2026_leads.find_one = AsyncMock(return_value=None)
    db.boss2026_leads.insert_one = AsyncMock()
    lead = asyncio.run(c.boss2026_add(c.BossLeadCreate(
        name=" Ravi  Kumar ", phone="98765 43210", industry_name="Kumar Constructions",
        category="Construction", preview_link="https://example.com/demo",
    ), request({})))
    saved = db.boss2026_leads.insert_one.await_args.args[0]
    assert saved["wa_phone"] == "919876543210" and saved["name"] == "Ravi Kumar"
    assert saved["source"] == "manual" and saved["created_by"] == "tester" and saved["wa_opt_out"] is False
    assert lead["lead_id"].startswith("boss_") and lead["messaged"] is False


@pytest.mark.parametrize("fields,status", [
    ({"phone": ""}, 400),
    ({"phone": "9876543210", "preview_link": "http://example.com"}, 400),
    ({"phone": "+91 98765 43210"}, 409),
])
def test_manual_add_rejects_bad_or_duplicate_leads(db, fields, status):
    db.boss2026_leads.find_one = AsyncMock(return_value={"name": "Ravi"})
    db.boss2026_leads.insert_one = AsyncMock()
    with pytest.raises(HTTPException) as error:
        asyncio.run(c.boss2026_add(c.BossLeadCreate(**fields), request({})))
    assert error.value.status_code == status
    db.boss2026_leads.insert_one.assert_not_awaited()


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


@pytest.mark.parametrize("ids", [[], ["boss_1", "boss_3"]])
def test_explicit_selection_is_applied_in_database_query(db, ids):
    db.boss2026_leads.find = Mock(return_value=SimpleNamespace(to_list=AsyncMock(return_value=[])))
    eligible, _ = asyncio.run(c._resolve_audience(db, c.AudienceFilter(source="boss2026", include_outreach_ids=ids), {}))
    assert eligible == []
    assert db.boss2026_leads.find.call_args.args[0] == {"lead_id": {"$in": ids}}


def test_preview_link_import_validation(db):
    db.boss2026_leads.update_one.return_value = SimpleNamespace(upserted_id="new")
    result = asyncio.run(c.boss2026_ingest(request([
        {"phone": "9876543210", "preview_link": "javascript:alert(1)"},
        {"phone": "9876543210", "preview_url": "https://example.com/demo"},
    ])))
    assert result["created"] == 1 and len(result["rejected"]) == 1
    assert db.boss2026_leads.update_one.await_args.args[1]["$set"]["preview_link"] == "https://example.com/demo"


def test_boss_template_tokens_map_to_lead_fields():
    text, mapping = c.convert_tokens("Hello {{name}}, {{phone}} at {{industry_name}}: {{preview_link}}. Welcome!")
    assert mapping == ["name", "phone", "brand_name", "preview_link"]
    assert text == "Hello {{1}}, {{2}} at {{3}}: {{4}}. Welcome!"


def meta_client(monkeypatch, responses):
    client = AsyncMock()
    client.__aenter__.return_value = client
    client.post.side_effect = [SimpleNamespace(status_code=200, content=b"json", json=lambda data=data: data) for data in responses]
    monkeypatch.setattr(c.httpx, "AsyncClient", Mock(return_value=client))
    return client


def test_create_image_template_and_booking_button(db, monkeypatch):
    db.bni_template_images = SimpleNamespace(find_one=AsyncMock(return_value={"handle": "sample-handle"}))
    db.bni_wa_templates = SimpleNamespace(update_one=AsyncMock())
    client = meta_client(monkeypatch, [{"id": "meta-id", "status": "PENDING"}])
    req = request({})
    req.url_for = lambda *args, **kwargs: "https://os.example.com/api/bni/campaigns/template-images/image-id"
    doc = asyncio.run(c.create_template(c.TemplateCreate(
        name="boss_consultation", source="boss2026", image_id="image-id",
        body="Hi {{name}}, grow {{industry_name}} with us.", booking_url="https://example.com/book",
        quick_replies=["Interested", "Not now"],
    ), req))
    components = client.post.await_args.kwargs["json"]["components"]
    assert components[0] == {"type": "HEADER", "format": "IMAGE", "example": {"header_handle": ["sample-handle"]}}
    assert components[-1]["buttons"][0] == {"type": "URL", "text": "Book a free consultation", "url": "https://example.com/book"}
    assert doc["status"] == "PENDING" and doc["source"] == "boss2026"
    assert doc["image_url"].endswith("/image-id")
    assert doc["variable_map"] == ["name", "brand_name"]


@pytest.mark.parametrize("url", ["javascript:alert(1)", "http://example.com", "https://example.com/{{1}}", "https://u:p@example.com"])
def test_invalid_booking_urls_never_reach_meta(db, monkeypatch, url):
    client = meta_client(monkeypatch, [])
    with pytest.raises(HTTPException) as error:
        asyncio.run(c.create_template(c.TemplateCreate(name="test", body="Hello there", booking_url=url), request({})))
    assert error.value.status_code == 400
    client.post.assert_not_awaited()


def test_send_image_template_includes_header_and_personalized_body(monkeypatch):
    client = meta_client(monkeypatch, [{"messages": [{"id": "wamid.test"}]}])
    message_id, error = asyncio.run(c._send_template(client,
        {"phone_number_id": "123", "api_version": "v21.0", "access_token": "token"}, "919876543210",
        {"template_name": "boss_consultation", "template_language": "en", "template_image_url": "https://example.com/header.png"},
        ["Ravi", "Kumar Constructions"]))
    assert message_id == "wamid.test" and error == ""
    payload = client.post.await_args.kwargs["json"]
    assert payload["to"] == "919876543210"
    assert payload["template"]["components"] == [
        {"type": "header", "parameters": [{"type": "image", "image": {"link": "https://example.com/header.png"}}]},
        {"type": "body", "parameters": [{"type": "text", "text": "Ravi"}, {"type": "text", "text": "Kumar Constructions"}]},
    ]


def test_image_upload_stores_durable_asset_and_approval_handle(db, monkeypatch):
    import io
    from PIL import Image
    data = io.BytesIO()
    Image.new("RGB", (2, 2)).save(data, format="PNG")
    content = data.getvalue()
    async def stream():
        yield content
    req = request({})
    req.stream = stream
    req.url_for = lambda name, image_id: f"https://example.com/api/bni/campaigns/template-images/{image_id}"
    db.bni_template_images = SimpleNamespace(insert_one=AsyncMock())
    client = meta_client(monkeypatch, [{"id": "upload:123"}, {"h": "approval-handle"}])
    result = asyncio.run(c.upload_template_image(req))
    saved = db.bni_template_images.insert_one.await_args.args[0]
    assert saved["content"] == content and saved["handle"] == "approval-handle"
    assert result["url"].endswith(saved["image_id"])
    assert client.post.await_args_list[0].args[0].endswith("/789/uploads")
    assert client.post.await_args_list[1].kwargs["headers"]["file_offset"] == "0"


def test_invalid_image_does_not_call_meta(db, monkeypatch):
    client = meta_client(monkeypatch, [])
    async def stream():
        yield b"<svg>not an image</svg>"
    req = request({})
    req.stream = stream
    with pytest.raises(HTTPException) as error:
        asyncio.run(c.upload_template_image(req))
    assert error.value.status_code == 400
    client.post.assert_not_awaited()


@pytest.mark.parametrize("problem", ["pending", "missing_image", "missing_link"])
def test_campaign_validation_prevents_unsafe_or_incomplete_sends(db, monkeypatch, problem):
    template = {"template_id": "tpl", "name": "consultation", "status": "APPROVED", "variable_count": 1}
    variables = [c.CampaignVariable(source="name")]
    if problem == "pending":
        template["status"] = "PENDING"
    elif problem == "missing_image":
        template["header"] = {"format": "IMAGE"}
    else:
        variables = [c.CampaignVariable(source="preview_link")]
    db.bni_wa_templates = SimpleNamespace(find_one=AsyncMock(return_value=template))
    db.bni_campaigns = SimpleNamespace(insert_one=AsyncMock())
    monkeypatch.setattr(c, "_resolve_audience", AsyncMock(return_value=([{"outreach_id": "boss_1", "name": "Ravi"}], {})))
    with pytest.raises(HTTPException) as error:
        asyncio.run(c.create_campaign(c.CampaignCreate(name="Test", template_id="tpl", variables=variables,
            audience=c.AudienceFilter(source="boss2026", include_outreach_ids=["boss_1"]), send_now=True), request({})))
    assert error.value.status_code == 400
    db.bni_campaigns.insert_one.assert_not_awaited()

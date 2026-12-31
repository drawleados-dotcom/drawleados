"""My AI Agents, YouTube. Runs without a server, MongoDB or YouTube:
    pip install mongomock-motor && pytest tests/test_ai_youtube.py
"""
import json
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from test_ai_agents import BOSS, env, run, utc  # noqa: F401  (env is a fixture)
import ai_agents_routes as agents
import ai_instagram as insta
import ai_series
import ai_youtube as yt

PNG = b"\x89PNG\r\n\x1a\n" + b"p" * 100
MP4 = b"\0\0\0\x18ftypmp42"


class FakeYouTube:
    """Keeps videos the way YouTube does, and can break on request."""
    def __init__(self):
        self.videos, self.sessions, self.calls, self.fail, self.thumbs, self.listed = {}, {}, [], {}, {}, []
        self.processing, self.partial = False, None

    def error(self, code, reason):
        return httpx.Response(code, json={"error": {"message": reason, "errors": [{"reason": reason}]}})

    def __call__(self, r: httpx.Request) -> httpx.Response:
        path, q = r.url.path, dict(r.url.params)
        what = f"{r.method} {path.split('/')[-1]}"
        self.calls.append(what)
        if self.fail.get(what):
            answer = self.fail[what].pop(0)
            if answer == "drop":
                raise httpx.ConnectError("secret address")
            if answer:
                return self.error(*answer)
        if path == "/token":
            form = parse_qs(r.content.decode())
            if form["grant_type"] == ["authorization_code"]:
                return httpx.Response(200, json={"access_token": "at", "refresh_token": "refresh-secret", "expires_in": 3600, "scope": yt.SCOPE})
            assert form["refresh_token"] == ["refresh-secret"]
            return httpx.Response(200, json={"access_token": "at", "expires_in": 3600})
        assert r.headers["authorization"] == "Bearer at"
        if path.endswith("/channels"):
            return httpx.Response(200, json={"items": [{"id": "UC1", "snippet": {"title": "Drawlead"}}]})
        if path.endswith("/playlists"):
            return httpx.Response(200, json={"items": [{"id": "PL1", "snippet": {"title": "Shorts"}}]})
        if path.endswith("/upload/youtube/v3/videos"):
            sid = f"s{len(self.sessions) + 1}"
            self.sessions[sid] = {"size": int(r.headers["x-upload-content-length"]), "data": b"", "meta": json.loads(r.content)}
            return httpx.Response(200, headers={"location": f"https://www.googleapis.com/session/{sid}"})
        if path.startswith("/session/"):
            s = self.sessions[path.split("/")[-1]]
            span = re.fullmatch(r"bytes (?:(\d+)-(\d+)|\*)/(\d+)", r.headers["content-range"])
            if span.group(1):
                assert int(span.group(1)) == len(s["data"]), "a piece was sent twice or left out"
                take = self.partial or len(r.content)
                self.partial = None
                s["data"] += r.content[:take]
            if len(s["data"]) < s["size"]:
                return httpx.Response(308, headers={"range": f"bytes=0-{len(s['data']) - 1}"} if s["data"] else {})
            if "id" not in s:
                s["id"] = f"v{len(self.videos) + 1}"
                self.videos[s["id"]] = {**s["meta"], "uploadStatus": "uploaded"}
            return httpx.Response(200, json={"id": s["id"]})
        if path.endswith("/thumbnails/set"):
            self.thumbs[q["videoId"]] = r.content
            return httpx.Response(200, json={})
        if path.endswith("/playlistItems"):
            self.listed.append(json.loads(r.content)["snippet"]["resourceId"]["videoId"])
            return httpx.Response(200, json={})
        if path.endswith("/videos") and r.method == "PUT":
            d = json.loads(r.content)
            if d["id"] not in self.videos:
                return self.error(404, "videoNotFound")
            for part in q["part"].split(","):  # YouTube replaces a whole part
                self.videos[d["id"]][part] = d[part]
            return httpx.Response(200, json=d)
        if path.endswith("/videos"):
            v = self.videos.get(q["id"])
            return httpx.Response(200, json={"items": [{"id": q["id"], "status": {**v["status"], "uploadStatus": v["uploadStatus"]},
                                                       "processingDetails": {"processingStatus": "processing" if self.processing else "succeeded"}}] if v else []})
        raise AssertionError(r.url)

    def go_public(self, vid):
        self.videos[vid]["status"] = {"privacyStatus": "public"}


@pytest.fixture
def tube(env, monkeypatch):  # noqa: F811
    fake = FakeYouTube()
    monkeypatch.setattr(yt, "transport", httpx.MockTransport(fake))
    monkeypatch.setattr(yt, "CLIENT_ID", "cid")
    monkeypatch.setattr(yt, "CLIENT_SECRET", "csecret")
    monkeypatch.setattr(insta, "CHUNK", 1000)
    yt._tokens.clear()
    env.api.app.include_router(yt.ai_youtube_router)
    run(yt.ensure_indexes())
    env.tube = fake
    return env


def connect(env, live=True, **settings):  # noqa: F811
    url = env.api.get("/oauth/youtube/connect").json()["authorization_url"]
    r = env.api.get("/oauth/youtube/callback", params={"code": "c", "state": parse_qs(urlparse(url).query)["state"][0]}, follow_redirects=False)
    assert "youtube_connected=true" in r.headers["location"], r.headers["location"]
    r = env.api.put("/ai-agents/youtube/channels/UC1", json={"live_posting": live, **settings})
    assert r.status_code == 200, r.text
    return url


def media(env, data, name="v.mp4", kind="video"):  # noqa: F811
    m = env.api.post("/ai-agents/media", json={"name": name, "size": len(data), "kind": kind}).json()
    for n in range(-(-len(data) // m["chunk"])):
        r = env.api.put(f"/ai-agents/media/{m['media_id']}/{n}", content=data[n * m["chunk"]:(n + 1) * m["chunk"]])
        if r.status_code != 200:
            return r
    assert env.api.post(f"/ai-agents/media/{m['media_id']}/finish").status_code == 200
    return m["media_id"]


VIDEO = MP4 + bytes(range(256)) * 13


def short(env, when=None, **extra):  # noqa: F811
    r = env.api.post("/ai-agents/youtube/posts", json={"title": "Rice page", "description": "Look. {link}", "planned_at": (when or utc(hours=1)).isoformat(), "media_id": media(env, VIDEO), **extra})
    assert r.status_code == 200, r.text
    return r.json()


def approve(env, *posts):  # noqa: F811
    return env.api.post("/ai-agents/youtube/approve", json={"items": [{"yt_id": p["yt_id"], "rev": p["rev"]} for p in posts]}).json()


def get(env, p):  # noqa: F811
    return run(env.db.youtube_posts.find_one({"yt_id": p["yt_id"]}))


def clock(env, **delta):  # noqa: F811
    env.monkeypatch.setattr(agents, "_now", lambda: datetime.now(timezone.utc) + timedelta(**delta))


def work():
    for job in (yt.upload_due, yt.sync, yt.confirm, yt.extras):
        run(job())


def test_sign_in_keeps_the_token_secret(tube):
    url = connect(tube)
    q = parse_qs(urlparse(url).query)
    assert q["access_type"] == ["offline"] and q["scope"] == [yt.SCOPE]
    saved = run(tube.db.youtube_channels.find_one({}))
    assert "refresh-secret" not in str(saved) and yt.unseal(saved["refresh_token"]) == "refresh-secret"
    shown = tube.api.get("/ai-agents/youtube").text
    assert "Drawlead" in shown and "refresh" not in shown and saved["refresh_token"] not in shown
    r = tube.api.get("/oauth/youtube/callback", params={"code": "c", "state": q["state"][0]}, follow_redirects=False)
    assert "invalid_state" in r.headers["location"]  # a link works once


@pytest.mark.parametrize("role", ["admin", "employee"])
def test_only_super_admin(tube, role):
    connect(tube)
    p = short(tube)
    tube.who["user"] = {**BOSS, "role": role}
    for method, path in (("get", ""), ("get", "/posts?month=2027-01"), ("delete", f"/posts/{p['yt_id']}"), ("post", f"/posts/{p['yt_id']}/unschedule"), ("get", f"/posts/{p['yt_id']}/thumbnail")):
        assert getattr(tube.api, method)(f"/ai-agents/youtube{path}").status_code == 403, path
    assert tube.api.get("/oauth/youtube/connect").status_code == 403


def test_another_super_admin_cannot_touch_the_channel(tube):
    connect(tube)
    p = short(tube)
    tube.who["user"] = {**BOSS, "user_id": "u2"}
    assert tube.api.delete(f"/ai-agents/youtube/posts/{p['yt_id']}").status_code == 404
    assert approve(tube, p)["approved"] == 0


def test_a_short_goes_out_at_its_time(tube):
    connect(tube, default_link="https://drawlead.com/rice")
    p = short(tube, tags=["rice", "web design"], thumb_id=media(tube, PNG, "t.png", "thumbnail"), playlist_id="PL1", ai_content=True)
    work()
    assert not tube.tube.videos  # not approved, so nothing leaves
    assert approve(tube, p) == {"approved": 1, "skipped": []}
    work()
    (v,), s = tube.tube.videos.values(), tube.tube.sessions["s1"]
    assert s["data"] == VIDEO and s["meta"]["status"]["privacyStatus"] == "private" and "publishAt" not in s["meta"]["status"]
    assert v["status"]["privacyStatus"] == "private" and v["status"]["containsSyntheticMedia"] is True
    assert v["status"]["publishAt"] == get(tube, p)["planned_at"].strftime("%Y-%m-%dT%H:%M:%SZ")
    assert v["snippet"] == {"title": "Rice page", "description": "Look. https://drawlead.com/rice", "tags": ["rice", "web design"], "categoryId": "28"}
    assert tube.tube.thumbs["v1"] == PNG and tube.tube.listed == ["v1"]
    before = len(tube.tube.calls)
    work()
    assert len(tube.tube.calls) == before  # nothing is done twice
    clock(tube, hours=1, minutes=3)
    tube.tube.go_public("v1")
    work()
    done = tube.api.get("/ai-agents/youtube/posts", params={"month": p["date"][:7]}).json()[0]
    assert done["status"] == "published" and done["url"] == "https://www.youtube.com/shorts/v1"
    assert tube.api.delete(f"/ai-agents/youtube/posts/{p['yt_id']}").status_code == 409
    assert "session" not in str(done) and not tube.alerts


def test_a_far_away_short_waits(tube):
    connect(tube)
    approve(tube, short(tube, utc(days=2)))
    work()
    assert not tube.tube.sessions


def test_test_mode_sends_nothing(tube):
    connect(tube, live=False)
    p = short(tube)
    approve(tube, p)
    work()
    clock(tube, hours=1, minutes=1)
    work()
    assert get(tube, p)["status"] == "tested" and not tube.tube.videos


def test_an_interrupted_upload_goes_on_where_it_stopped(tube):
    connect(tube)
    p = short(tube)
    approve(tube, p)
    tube.tube.fail["PUT s1"] = [None, "drop"]
    run(yt.upload_due())
    assert len(tube.tube.sessions["s1"]["data"]) == 1000 and "Trying again" in get(tube, p)["error"] and "secret" not in get(tube, p)["error"]
    tube.tube.partial = 256
    clock(tube, minutes=2)
    work()
    assert list(tube.tube.sessions) == ["s1"] and tube.tube.sessions["s1"]["data"] == VIDEO and list(tube.tube.videos) == ["v1"]
    assert get(tube, p)["synced"] and get(tube, p)["error"] == ""


def test_crash_after_the_last_piece_makes_no_second_video(tube):
    connect(tube)
    p = short(tube)
    approve(tube, p)
    run(yt.upload_due())
    run(tube.db.youtube_posts.update_one({"yt_id": p["yt_id"]}, {"$set": {"video_id": ""}}))  # the server died before saving the id
    work()
    assert get(tube, p)["video_id"] == "v1" and len(tube.tube.sessions) == 1


def test_a_lost_session_starts_again(tube):
    connect(tube)
    approve(tube, short(tube))
    tube.tube.fail["PUT s1"] = [None, "drop", (404, "gone")]
    run(yt.upload_due())
    clock(tube, minutes=2)
    work()
    assert list(tube.tube.videos) == ["v1"] and tube.tube.sessions["s2"]["data"] == VIDEO


def test_taking_the_approval_away_keeps_the_video_private(tube):
    connect(tube)
    p = short(tube)
    approve(tube, p)
    work()
    assert "publishAt" in tube.tube.videos["v1"]["status"]
    r = tube.api.post(f"/ai-agents/youtube/posts/{p['yt_id']}/unschedule")
    assert r.json()["status"] == "draft"
    work()
    assert tube.tube.videos["v1"]["status"]["privacyStatus"] == "private" and "publishAt" not in tube.tube.videos["v1"]["status"]
    assert get(tube, p)["hide_ids"] == []
    approve(tube, r.json())
    work()
    assert "publishAt" in tube.tube.videos["v1"]["status"] and len(tube.tube.videos) == 1


def test_approval_taken_away_while_youtube_is_told(tube):
    connect(tube)
    p = short(tube)
    approve(tube, p)
    run(yt.upload_due())
    real, once = yt._call, []

    async def slow(ch, method, url, **kw):
        out = await real(ch, method, url, **kw)
        if "publishAt" in str(kw) and not once:
            once.append(1)
            now = await tube.db.youtube_posts.find_one({"yt_id": p["yt_id"]}, {"_id": 0})
            await yt._change(now, ["scheduled"], dict(yt.UNAPPROVED), off=True)
        return out
    tube.monkeypatch.setattr(yt, "_call", slow)
    run(yt.sync())
    run(yt.sync())
    assert once and "publishAt" not in tube.tube.videos["v1"]["status"] and get(tube, p)["status"] == "draft"


def test_deleting_and_switching_off_live_posting_hide_videos(tube):
    connect(tube)
    a, b = short(tube), short(tube, utc(hours=2))
    approve(tube, a, b)
    work()
    assert tube.api.post("/oauth/youtube/disconnect", params={"channel": "UC1"}).status_code == 409
    assert tube.api.delete(f"/ai-agents/youtube/posts/{a['yt_id']}").status_code == 200
    tube.api.put("/ai-agents/youtube/channels/UC1", json={"live_posting": False})
    work()
    assert all("publishAt" not in v["status"] for v in tube.tube.videos.values())
    assert get(tube, b)["status"] == "scheduled"
    tube.api.put("/ai-agents/youtube/channels/UC1", json={"live_posting": True})
    work()
    assert "publishAt" not in tube.tube.videos["v1"]["status"] and "publishAt" in tube.tube.videos["v2"]["status"]
    tube.api.put("/ai-agents/youtube/channels/UC1", json={"live_posting": False})
    work()
    assert tube.api.post("/oauth/youtube/disconnect", params={"channel": "UC1"}).status_code == 200
    assert run(tube.db.youtube_channels.find_one({}))["refresh_token"] == ""


def test_only_a_new_time_keeps_the_approval(tube):
    connect(tube)
    p = short(tube)
    approve(tube, p)
    work()
    url, later = f"/ai-agents/youtube/posts/{p['yt_id']}", utc(hours=5).replace(microsecond=0)
    assert tube.api.put(url, json={"planned_at": later.isoformat()}).json()["status"] == "scheduled"
    work()
    assert tube.tube.videos["v1"]["status"]["publishAt"] == later.strftime("%Y-%m-%dT%H:%M:%SZ")
    r = tube.api.put(url, json={"title": "New"}).json()
    assert r["status"] == "draft"
    assert approve(tube, p)["approved"] == 0  # the version seen before
    work()
    assert "publishAt" not in tube.tube.videos["v1"]["status"]


def test_a_new_file_becomes_a_new_video(tube):
    connect(tube)
    p = short(tube)
    approve(tube, p)
    work()
    r = tube.api.put(f"/ai-agents/youtube/posts/{p['yt_id']}", json={"media_id": media(tube, VIDEO + b"2")}).json()
    approve(tube, r)
    work()
    assert "publishAt" not in tube.tube.videos["v1"]["status"] and "publishAt" in tube.tube.videos["v2"]["status"]


@pytest.mark.parametrize("answer,status,word", [((400, "uploadLimitExceeded"), "failed", "new date"), ((403, "quotaExceeded"), "scheduled", "Trying again"), ((400, "invalidTitle"), "failed", "invalidTitle"), ((503, "backendError"), "scheduled", "Trying again")])
def test_when_youtube_refuses(tube, answer, status, word):
    connect(tube)
    p = short(tube)
    approve(tube, p)
    tube.tube.fail["POST videos"] = [answer]
    work()
    assert get(tube, p)["status"] == status and word in get(tube, p)["error"]
    assert bool(tube.alerts) == (status == "failed")


def test_late_is_not_published_without_a_new_yes(tube):
    connect(tube)
    p = short(tube)
    approve(tube, p)
    tube.tube.fail["POST videos"] = [(503, "backendError")] * 20
    work()
    clock(tube, hours=1, minutes=20)
    work()
    assert get(tube, p)["status"] == "failed" and get(tube, p)["error"] == yt.LATE and not tube.tube.videos and tube.alerts


def test_an_ended_sign_in_is_reported_once(tube):
    connect(tube)
    a, b = short(tube), short(tube, utc(hours=2))
    approve(tube, a, b)
    yt._tokens.clear()
    real = tube.tube.__call__
    tube.monkeypatch.setattr(yt, "transport", httpx.MockTransport(lambda r: httpx.Response(400, json={"error": "invalid_grant"}) if r.url.path == "/token" else real(r)))
    work()
    clock(tube, minutes=5)
    work()
    assert [x[1] for x in tube.alerts] == ["Reconnect YouTube"]
    assert tube.api.get("/ai-agents/youtube").json()["channels"][0]["connected"] is False
    assert get(tube, a)["status"] == "scheduled"


def test_a_thumbnail_problem_does_not_stop_the_video(tube):
    connect(tube)
    p = short(tube, thumb_id=media(tube, PNG, "t.png", "thumbnail"))
    approve(tube, p)
    tube.tube.processing = True
    work()
    assert not tube.tube.thumbs and get(tube, p)["synced"]
    tube.tube.processing = False
    tube.tube.fail["POST set"] = [(403, "forbidden")]
    clock(tube, minutes=3)
    work()
    now = get(tube, p)
    assert now["status"] == "scheduled" and "YouTube Studio" in now["warning"] and "publishAt" in tube.tube.videos["v1"]["status"]


def test_a_refused_or_still_private_video_is_reported(tube):
    connect(tube)
    a, b = short(tube), short(tube)
    approve(tube, a, b)
    work()
    tube.tube.videos["v1"]["uploadStatus"] = "rejected"
    clock(tube, hours=1, minutes=40)
    work()
    assert get(tube, a)["status"] == "failed" and get(tube, b)["status"] == "check"
    assert tube.api.post(f"/ai-agents/youtube/posts/{b['yt_id']}/resolve", json={"is_live": True}).json()["status"] == "published"


def direct(env, yt_id, data, name="long.mp4", stop=None):  # noqa: F811
    url = f"/ai-agents/youtube/posts/{yt_id}/direct"
    s = env.api.post(url, json={"name": name, "size": len(data)}).json()
    n = 0
    while not s["done"] and n != stop:
        r = env.api.put(f"{url}/{s['next']}", content=data[s["next"]:s["next"] + s["chunk"]])
        if r.status_code != 200:
            return r
        s, n = r.json(), n + 1
    return s


def test_a_long_video_goes_straight_through(tube):
    connect(tube)
    p = tube.api.post("/ai-agents/youtube/posts", json={"kind": "long", "title": "How we build", "description": "All steps", "planned_at": utc(days=3).isoformat()}).json()
    assert approve(tube, p)["skipped"][0]["reason"] == "Add the video first"
    direct(tube, p["yt_id"], VIDEO, stop=2)  # the page was closed
    shown = tube.api.get("/ai-agents/youtube/posts", params={"month": p["date"][:7]}).json()[0]
    assert shown["unfinished"] == {"name": "long.mp4", "size": len(VIDEO)} and "googleapis" not in str(shown)
    assert direct(tube, p["yt_id"], VIDEO)["done"]
    assert tube.tube.sessions["s1"]["data"] == VIDEO and len(tube.tube.sessions) == 1
    assert run(tube.db.ai_media.count_documents({})) == 0  # nothing is kept on our server
    work()
    assert "publishAt" not in tube.tube.videos["v1"]["status"]
    month = p["date"][:7]
    p = tube.api.get("/ai-agents/youtube/posts", params={"month": month}).json()[0]
    assert p["url"] == "https://studio.youtube.com/video/v1/edit" and approve(tube, p)["approved"] == 1
    work()
    assert "publishAt" in tube.tube.videos["v1"]["status"]
    assert tube.api.post(f"/ai-agents/youtube/posts/{p['yt_id']}/direct", json={"name": "x.mp4", "size": 5}).status_code == 409


def test_long_video_checks(tube):
    connect(tube)
    p = tube.api.post("/ai-agents/youtube/posts", json={"kind": "long", "title": "T"}).json()
    assert direct(tube, p["yt_id"], b"<html>" + b"x" * 50).status_code == 400
    tube.tube.fail["PUT s2"] = ["drop"]
    assert direct(tube, p["yt_id"], VIDEO).status_code == 503
    s = short(tube)
    assert tube.api.post(f"/ai-agents/youtube/posts/{s['yt_id']}/direct", json={"name": "x.mp4", "size": 5}).status_code == 400


@pytest.mark.parametrize("bad", [{"title": ""}, {"title": "x" * 101}, {"title": "a <b>"}, {"description": "அ" * 1700}, {"tags": ["x" * 100] * 1 + [f"{i}" * 60 for i in range(9)]}, {"category": "99"}, {"link": "http://a.com"}, {"media_id": "nope"}, {"thumb_id": "nope"}])
def test_limits(tube, bad):
    connect(tube)
    assert tube.api.post("/ai-agents/youtube/posts", json={"title": "Ok", **bad}).status_code == 400


def reel(env, **extra):  # noqa: F811
    run(env.db.instagram_accounts.update_one({"ig_id": "77"}, {"$set": {"user_id": "u1", "is_active": True, "username": "drawlead", "access_token": "x"}}, upsert=True))
    when = utc(days=2).replace(microsecond=0)
    p = run(agents.add_post("Your rice shop needs a page. Comment RICE and follow us to get the link.\n\nSee how it looks!\n\n#rice #webdesign", "Rice page", "Claude", when,
                            agents._visual("reel", None, None, "instagram"), "instagram", None, "Hook", "77", {"series_id": "s1", "plan": "waiting", "keyword": "RICE", "link": "", **extra}))
    return p, when


def test_approved_reels_are_copied_once(tube):
    p, when = reel(tube)
    connect(tube)  # the only Instagram account is chosen by itself
    month = when.astimezone(agents.IST).strftime("%Y-%m")

    def listed():
        run(yt.copy_all())
        return tube.api.get("/ai-agents/youtube/posts", params={"month": month}).json()
    assert listed() == []  # the plan has no yes yet
    tube.api.post("/ai-agents/plan-ok", json={"post_ids": [p["post_id"]]})
    (c,) = listed()
    assert c["title"] == "Rice page" and c["status"] == "draft" and c["from_instagram"] and c["tags"] == ["rice", "webdesign"] and c["notes"] == "Hook"
    assert "comment" not in c["text"].lower() and "follow" not in c["text"].lower() and "Your rice shop needs a page." in c["text"] and "See how it looks!" in c["text"]
    assert "channel bio" in c["text"] and "https://drawlead.com/book" in c["text"] and datetime.fromisoformat(c["planned_at"]) == when
    # the link and a new date of the reel come along
    run(tube.db.ai_posts.update_one({"post_id": p["post_id"]}, {"$set": {"link": "https://drawlead.com/templates/rice", "planned_at": when + timedelta(minutes=30)}}))
    (c,) = listed()
    assert "https://drawlead.com/templates/rice" in c["text"] and datetime.fromisoformat(c["planned_at"]) == when + timedelta(minutes=30)
    # a date chosen here stays
    own = when + timedelta(minutes=45)
    tube.api.put(f"/ai-agents/youtube/posts/{c['yt_id']}", json={"planned_at": own.isoformat()})
    run(tube.db.ai_posts.update_one({"post_id": p["post_id"]}, {"$set": {"planned_at": when}}))
    assert datetime.fromisoformat(listed()[0]["planned_at"]) == own
    tube.api.delete(f"/ai-agents/youtube/posts/{c['yt_id']}")
    assert listed() == []  # and does not come back
    assert run(tube.db.ai_posts.find_one({"post_id": p["post_id"]}))["status"] == "draft"  # Instagram is untouched


def test_nothing_is_copied_when_switched_off(tube):
    reel(tube, plan="ok")
    connect(tube, ig_id="")
    run(yt.copy_all())
    assert run(tube.db.youtube_posts.count_documents({})) == 0


def yt_tool(name, /, **args):
    return run(next(t["handler"] for t in yt.YOUTUBE_TOOLS if t["name"] == name)({**args, "_actor": BOSS}))


def test_claude_writes_but_cannot_approve(tube):
    connect(tube)
    day = utc(days=3).astimezone(agents.IST).strftime("%Y-%m-%d")
    r = yt_tool("ai_agents_save_youtube", videos=[{"kind": "long", "date": day, "title": "Plan", "description": "Get it: {link}", "tags": ["erp"], "notes": "Outline"}, {"kind": "short", "date": day, "time": "10:00", "title": "S"}, {"kind": "short", "date": day, "time": "11:00", "title": "<x>"}])
    assert len(r["saved"]) == 2 and len(r["not_saved"]) == 1
    assert "already" in yt_tool("ai_agents_save_youtube", videos=[{"kind": "long", "date": day, "title": "Plan"}])["not_saved"][0]["reason"]
    cal = yt_tool("ai_agents_youtube", month=day[:7])
    assert {v["title"] for v in cal["videos"]} == {"Plan", "S"} and "refresh" not in str(cal)
    sid = r["saved"][1]["yt_id"]
    assert yt_tool("ai_agents_save_youtube", videos=[{"yt_id": sid, "title": "Better"}])["saved"][0]["title"] == "Better"
    assert "error" in yt_tool("ai_agents_youtube_upload", yt_id=r["saved"][0]["yt_id"], size_bytes=10)
    url = yt_tool("ai_agents_youtube_upload", yt_id=sid, size_bytes=len(VIDEO), name="s.mp4")["upload_url"].split("/api", 1)[1]
    for n in range(-(-len(VIDEO) // 1000)):
        assert tube.api.put(f"{url}/{n}", content=VIDEO[n * 1000:(n + 1) * 1000]).status_code == 200
    assert tube.api.post(f"{url}/finish").status_code == 200 and tube.api.post(f"{url}/finish").status_code == 404
    now = get(tube, {"yt_id": sid})
    assert now["status"] == "draft" and now["video"]["status"] == "ready"
    assert not any(re.search("approve|publish|delete", t["name"]) for t in yt.YOUTUBE_TOOLS)


def test_files_in_use_are_kept(tube):
    connect(tube)
    short(tube, thumb_id=media(tube, PNG, "t.png", "thumbnail"))
    media(tube, VIDEO)
    clock(tube, days=3)
    run(insta.clean_up())
    assert run(tube.db.ai_media.count_documents({})) == 2


def test_a_thumbnail_is_a_picture(tube):
    connect(tube)
    assert media(tube, b"<svg>" + b"x" * 50, "t.png", "thumbnail").status_code == 400
    p = short(tube, thumb_id=media(tube, PNG, "t.png", "thumbnail"))
    r = tube.api.get(f"/ai-agents/youtube/posts/{p['yt_id']}/thumbnail")
    assert r.content == PNG and r.headers["content-type"] == "image/png"
    assert tube.api.post("/ai-agents/youtube/posts", json={"title": "T", "media_id": p["thumb"]["media_id"]}).status_code == 400
    link = tube.api.post(f"/ai-agents/youtube/posts/{p['yt_id']}/video-link").json()["path"]
    assert tube.api.get(link.removeprefix("/api")).content == VIDEO

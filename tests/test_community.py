from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from io import BytesIO
import os
from pathlib import Path
from threading import Barrier
from time import monotonic, sleep
from uuid import uuid4

import psycopg
import pytest
from fastapi.testclient import TestClient
from PIL import Image, PngImagePlugin
from psycopg import sql
from psycopg.conninfo import make_conninfo

from api.main import SESSION, app, digest
from api.setup import DEFAULT_DSN, DEMO_PASSWORDS, initialize, seed_demo_members


@pytest.fixture
def isolated_database(monkeypatch):
    # Use a new schema in the dedicated test database for each test.
    test_dsn = os.environ.get("ROOMSYNC_TEST_DATABASE_URL")
    if not test_dsn or test_dsn == DEFAULT_DSN:
        pytest.fail("Set ROOMSYNC_TEST_DATABASE_URL to a dedicated PostgreSQL test database.")
    schema = "test_" + uuid4().hex
    with psycopg.connect(test_dsn, autocommit=True) as control:
        control.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
        dsn = make_conninfo(test_dsn, options=f"-c search_path={schema}")
        monkeypatch.setenv("ROOMSYNC_DATABASE_URL", dsn)
        try:
            yield dsn
        finally:
            control.execute(sql.SQL("DROP SCHEMA IF EXISTS {} CASCADE").format(sql.Identifier(schema + "_ledger")))
            control.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))


@pytest.fixture
def clients(isolated_database):
    host = TestClient(app)
    zhou = TestClient(app)
    third = TestClient(app)
    with psycopg.connect(isolated_database) as db:
        initialize(db)
        seed_demo_members(db)
    assert host.post("/api/session", json={"account": "casey", "password": DEMO_PASSWORDS["casey"]}).status_code == 200
    assert zhou.post("/api/session", json={"account": "zhou", "password": DEMO_PASSWORDS["zhou"]}).status_code == 200
    token = "suite-only-" + uuid4().hex
    with psycopg.connect(isolated_database) as db:
        db.execute("INSERT INTO sessions (token_hash, member_id) VALUES (%s, 'lin')", (digest(token),))
    third.cookies.set(SESSION, token)
    return host, zhou, third


def draft(**changes):
    starts = (datetime.now(timezone.utc) + timedelta(days=4)).replace(second=0, microsecond=0)
    return {"title": "Community hike", "kind": "outdoors", "starts": starts.isoformat(), "place": "Riverside Park",
            "capacity": 2, "note": "Bring water.", "county_id": "us-ny-queens", **changes}


def publish(host, **changes):
    body = draft(**changes)
    key = str(uuid4())
    result = host.post("/api/activities", json={**body, "key": key})
    assert result.status_code == 201, result.text
    return body, "/api/activities/" + result.json()["id"], key


def updates(client):
    return client.get("/api/updates").json()


def test_meetup_is_restricted_and_arrivals_are_separate_from_registration(clients, isolated_database, monkeypatch):
    host, zhou, lin = clients
    monkeypatch.setenv("ROOMSYNC_LEDGER_ORIGIN", "http://localhost:8000")
    details = {"meeting_point": "East entrance / Court 4", "recognition": "蓝色球包"}
    _, url, _ = publish(host, title="Queens badminton")
    card = url + "/meet-up"
    ledger = url + "/ledger"
    assert host.put(ledger, json={"group_id": 45}).status_code == 200
    assert host.put(card, json=details).status_code == 200
    assert zhou.put(url + "/registration").status_code == 200
    assert lin.get(card).status_code == 404
    public = lin.get(url).json()
    assert all(key not in public for key in ("meeting_point", "recognition", "participants", "host_arrived"))
    assert zhou.put(card, json=details).status_code == 403
    assert zhou.put(card + "/arrival").status_code == 409
    assert host.put(card + "/arrival").status_code == 409
    baseline = zhou.get(url).json()

    with psycopg.connect(isolated_database) as db:
        db.execute("UPDATE activities SET starts = clock_timestamp() WHERE id = %s", (baseline["id"],))
    assert host.put(card + "/arrival").json()["host_arrived"]
    for _ in range(2):
        response = zhou.put(card + "/arrival")
        assert response.status_code == 200
        assert response.json() == {
            **details, "host_arrived": True, "my_arrived": True, "arrival_open": True, "photo_version": None,
        }
    assert lin.put(card + "/arrival").status_code == 404
    [participant] = host.get(card).json()["participants"]
    assert participant["name"] == "Zhou"
    assert participant["arrived"]
    activity = zhou.get(url).json()
    assert activity["registration"] == "joined"
    assert activity["active_count"] == 1
    assert activity["outcome"] is None
    assert activity["revision"] == baseline["revision"]
    assert host.get(ledger).json()["link"]["group_id"] == 45
    assert updates(zhou) == []


def test_meetup_rechecks_registration_and_handles_official_activity_changes(clients, isolated_database):
    host, zhou, lin = clients
    body, url, _ = publish(host, title="Queens badminton")
    card = url + "/meet-up"
    assert host.put(card, json={"meeting_point": "Court 4"}).status_code == 200
    joined = zhou.put(url + "/registration").json()
    # Set an arrival on this registration to check that a later signup starts clean.
    with psycopg.connect(isolated_database) as db:
        db.execute("""
            INSERT INTO activity_arrivals
            SELECT id FROM registrations WHERE activity_id = %s AND member_id = 'zhou'
        """, (joined["id"],))
        db.execute("UPDATE activity_meetups SET host_arrived = true WHERE activity_id = %s", (joined["id"],))
    assert zhou.get(card).json()["my_arrived"]
    assert zhou.delete(url + "/registration").status_code == 200
    assert zhou.get(card).status_code == 404
    assert host.get(card).json()["participants"] == []
    assert zhou.put(url + "/registration").status_code == 200
    assert not zhou.get(card).json()["my_arrived"]

    edit = {**body, "place": "Queens Community Sports Center", "revision": host.get(url).json()["revision"]}
    assert host.patch(url, json=edit).json()["review"]["count"] == 1
    assert zhou.get(card).json()["host_arrived"]
    change = host.patch(url, json={**edit, "confirm": True})
    assert change.json()["notified"] == 1
    assert change.json()["activity"]["place"] == edit["place"]
    assert not zhou.get(card).json()["host_arrived"]
    assert zhou.get(card).json()["meeting_point"] == "Court 4"
    assert host.post(url + "/cancel").status_code == 200
    for member in (host, zhou, lin):
        assert member.get(card).status_code == 404
        assert member.put(card + "/arrival").status_code == 404
    notices = updates(zhou)
    assert sorted(notice["kind"] for notice in notices) == ["cancellation", "schedule"]
    assert updates(lin) == []


def test_venue_photo_is_normalized_and_every_version_requires_a_current_registration(clients):
    host, zhou, lin = clients
    _, url, _ = publish(host, title="Queens sports hall")
    card = url + "/meet-up"
    endpoint = card + "/photo"
    assert zhou.put(url + "/registration").status_code == 200
    png = BytesIO()
    text = PngImagePlugin.PngInfo()
    text.add_text("Comment", "Private synthetic image metadata")
    Image.new("RGBA", (2_400, 1_200), "#3774af").save(png, "PNG", pnginfo=text)
    photo = png.getvalue()
    assert zhou.put(endpoint, content=photo).status_code == 403
    assert lin.delete(endpoint).status_code == 403
    uploaded = host.put(endpoint, content=photo)
    assert uploaded.status_code == 200
    version = uploaded.json()["photo_version"]
    assert host.put(endpoint, content=photo).json()["photo_version"] == version
    direct = endpoint + "/" + version
    assert "photo_version" not in lin.get(url).json()
    assert lin.get(card).status_code == 404
    assert lin.get(direct).status_code == 404
    assert TestClient(app).get(direct).status_code == 401
    served = zhou.get(direct)
    assert served.status_code == 200
    assert served.headers["content-type"] == "image/jpeg"
    assert served.headers["cache-control"] == "no-store"
    assert served.headers["cross-origin-resource-policy"] == "same-origin"
    assert served.headers["x-content-type-options"] == "nosniff"
    with Image.open(BytesIO(served.content)) as result:
        assert result.size == (1_280, 640)
        assert result.format == "JPEG"
        assert not result.getexif()
        assert not {"comment", "icc_profile", "exif", "xmp"}.intersection(result.info)

    assert host.put(endpoint, content=b'<svg xmlns="http://www.w3.org/2000/svg"/>').status_code == 422
    assert host.put(endpoint, content=photo[:60]).status_code == 422
    assert host.put(endpoint, content=b"0" * (4 * 1024 * 1024 + 1)).status_code == 413
    too_wide = BytesIO()
    Image.new("RGB", (8_001, 1)).save(too_wide, "PNG")
    assert host.put(endpoint, content=too_wide.getvalue()).status_code == 413
    animated = BytesIO()
    Image.new("RGB", (10, 10), "red").save(
        animated, "PNG", save_all=True, append_images=[Image.new("RGB", (10, 10), "blue")], duration=100,
    )
    assert host.put(endpoint, content=animated.getvalue()).status_code == 422
    assert zhou.get(direct).status_code == 200

    assert zhou.delete(url + "/registration").status_code == 200
    assert zhou.get(direct).status_code == 404
    assert zhou.put(url + "/registration").status_code == 200
    assert zhou.get(direct).status_code == 200
    replacement = BytesIO()
    exif = Image.Exif()
    exif[274] = 6
    exif[270] = "Synthetic private description"
    Image.new("RGB", (100, 50), "orange").save(replacement, "JPEG", exif=exif)
    new_version = host.put(endpoint, content=replacement.getvalue()).json()["photo_version"]
    new_direct = endpoint + "/" + new_version
    assert new_version != version
    assert zhou.get(direct).status_code == 404
    with Image.open(BytesIO(zhou.get(new_direct).content)) as result:
        assert result.size == (50, 100)
        assert not result.getexif()
    assert host.delete(endpoint).json()["photo_version"] is None
    assert zhou.get(new_direct).status_code == 404
    restored_version = host.put(endpoint, content=photo).json()["photo_version"]
    assert host.post(url + "/cancel").status_code == 200
    for member in (host, zhou, lin):
        assert member.get(endpoint + "/" + restored_version).status_code == 404
    assert host.put(endpoint, content=photo).status_code == 404
    assert host.get(url).json()["has_venue_photo"] is True
    assert "has_venue_photo" not in lin.get(url).json()
    assert zhou.delete(endpoint).status_code == 403
    assert lin.delete(endpoint).status_code == 403
    removed = host.delete(endpoint)
    assert removed.status_code == 200
    assert removed.json()["photo_version"] is None
    assert host.get(url).json()["has_venue_photo"] is False


def test_publish_idempotency_and_discovery(clients):
    host, zhou, _ = clients
    body, path, key = publish(host)
    repeated = host.post("/api/activities", json={**body, "key": key})
    assert repeated.json()["id"] == path.rsplit("/", 1)[-1]
    bad_body = {**body, "title": " ", "key": str(uuid4())}
    assert host.post("/api/activities", json=bad_body).status_code == 422
    assert len(zhou.get("/api/activities?kind=outdoors").json()) == 1
    assert zhou.get("/api/activities?kind=sports").json() == []
    assert zhou.get("/api/activities?kind=运动").status_code == 422
    assert host.post("/api/activities", json={**body, "kind": "运动", "key": str(uuid4())}).status_code == 422
    assert len(host.get("/api/activities?view=hosted").json()) == 1
    assert host.put(path + "/registration").status_code == 403


def test_concurrent_last_seat_retry_cancel_and_rejoin(clients, isolated_database):
    host, zhou, third = clients
    _, path, _ = publish(host, capacity=1)
    gate = Barrier(2)

    def join(person):
        gate.wait(timeout=5)
        return person.put(path + "/registration").status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs = [pool.submit(join, person) for person in (zhou, third)]
        codes = [job.result(timeout=10) for job in jobs]
    assert sorted(codes) == [200, 409]
    winner = (zhou, third)[codes.index(200)]
    loser = (zhou, third)[codes.index(409)]
    assert winner.put(path + "/registration").json()["active_count"] == 1
    assert loser.get(path).json()["active_count"] == 1
    assert winner.delete(path + "/registration").json()["registration"] == "withdrawn"
    assert winner.delete(path + "/registration").json()["active_count"] == 0
    assert len(winner.get("/api/activities?view=joined").json()) == 1
    rejoined = winner.put(path + "/registration").json()
    assert rejoined["registration"] == "joined" and rejoined["last_cancelled_at"]
    with psycopg.connect(isolated_database) as db:
        assert db.execute("SELECT count(*) FROM registrations").fetchone()[0] == 2


def test_edit_recipient_snapshot_and_private_updates(clients):
    host, zhou, third = clients
    body, path, _ = publish(host)
    assert zhou.put(path + "/registration").status_code == 200
    assert third.put(path + "/registration").status_code == 200
    old = host.get(path).json()
    assert len(old["roster"]) == 2
    assert "roster" not in zhou.get(path).json()
    assert zhou.patch(path, json={**body, "revision": old["revision"]}).status_code == 403
    assert zhou.post(path + "/cancel").status_code == 403
    assert host.patch(path, json={**body, "capacity": 3, "revision": old["revision"]}).status_code == 409

    description = host.patch(path, json={**body, "note": "Bring a spare bottle.", "revision": old["revision"]}).json()
    assert description["notified"] == 0 and updates(zhou) == []
    revision = description["activity"]["revision"]
    later = (datetime.fromisoformat(body["starts"]) + timedelta(hours=2)).isoformat()
    edit = {**body, "starts": later, "place": "Riverside Park West Gate", "revision": revision}
    preview = host.patch(path, json=edit).json()["review"]
    assert preview["count"] == 2 and {row["field"] for row in preview["changes"]} == {"starts", "place"}
    assert host.get(path).json()["place"] == body["place"] and updates(zhou) == []

    assert third.delete(path + "/registration").status_code == 200
    assert host.patch(path, json={**edit, "confirm": True}).status_code == 409
    assert updates(zhou) == [] and host.get(path).json()["place"] == body["place"]
    edit["revision"] = host.get(path).json()["revision"]
    assert host.patch(path, json=edit).json()["review"]["count"] == 1
    committed = host.patch(path, json={**edit, "confirm": True}).json()
    assert committed["notified"] == 1 and committed["activity"]["active_count"] == 1
    assert host.patch(path, json={**edit, "confirm": True}).status_code == 409
    assert zhou.get(path).json()["registration"] == "joined"
    assert third.put(path + "/registration").status_code == 200
    assert updates(host) == updates(third) == []
    [notice] = updates(zhou)
    assert notice["read_at"] is None
    assert notice["changes"][1] == {"field": "place", "before": body["place"], "after": edit["place"]}
    read = f"/api/updates/{notice['id']}/read"
    assert third.put(read).status_code == host.put(read).status_code == 404
    read_at = zhou.put(read).json()["read_at"]
    assert zhou.put(read).json()["read_at"] == read_at
    assert updates(zhou)[0]["read_at"] == read_at
    assert zhou.delete(path + "/registration").json()["registration"] == "withdrawn"


def test_cancelled_and_started_lifecycle(clients, isolated_database):
    host, zhou, _ = clients
    body, path, _ = publish(host)
    assert zhou.put(path + "/registration").status_code == 200
    assert host.post(path + "/cancel").json()["cancelled"]
    assert host.post(path + "/cancel").json()["cancelled"]
    assert zhou.get("/api/activities").json() == []
    assert zhou.get("/api/activities?view=joined").json()[0]["cancelled"]
    assert zhou.get(path).json()["registration"] == "joined"
    assert zhou.put(path + "/registration").status_code == 409
    assert zhou.delete(path + "/registration").status_code == 409
    _, started, _ = publish(host)
    with psycopg.connect(isolated_database) as db:
        db.execute("UPDATE activities SET starts = now() - interval '1 minute' WHERE id = %s", (started.rsplit("/", 1)[-1],))
    assert host.get(started).json()["started"]
    assert zhou.put(started + "/registration").status_code == 409
    assert host.patch(started, json={**body, "revision": 1}).status_code == 409
    assert host.post(started + "/cancel").status_code == 409


def test_schedule_write_rolls_back_if_notice_fails(clients, isolated_database):
    host, zhou, _ = clients
    body, path, _ = publish(host)
    assert zhou.put(path + "/registration").status_code == 200
    revision = host.get(path).json()["revision"]
    with psycopg.connect(isolated_database) as db:
        db.execute("ALTER TABLE update_recipients ADD CHECK (member_id <> 'zhou')")
    server = TestClient(app, raise_server_exceptions=False, cookies=host.cookies)
    attempt = server.patch(path, json={**body, "place": "New meeting place", "revision": revision, "confirm": True})
    assert attempt.status_code == 500
    assert host.get(path).json()["place"] == body["place"]
    assert zhou.get(path).json()["registration"] == "joined"
    assert updates(zhou) == []
    assert server.post(path + "/cancel").status_code == 500
    activity = host.get(path).json()
    assert not activity["cancelled"] and activity["revision"] == revision
    assert updates(zhou) == []


def test_read_state_is_independent_for_two_recipients(clients):
    host, zhou, third = clients
    body, path, _ = publish(host)
    for participant in (zhou, third):
        assert participant.put(path + "/registration").status_code == 200
    revision = host.get(path).json()["revision"]
    edit = {**body, "place": "Community Center, Second Floor", "revision": revision}
    assert host.patch(path, json=edit).json()["review"]["count"] == 2
    assert host.patch(path, json={**edit, "confirm": True}).json()["notified"] == 2
    [notice] = updates(zhou)
    assert zhou.put(f"/api/updates/{notice['id']}/read").status_code == 200
    assert updates(zhou)[0]["read_at"]
    assert updates(third)[0]["read_at"] is None


def test_prejoin_discussion_pin_and_private_reply(clients):
    host, zhou, third = clients
    body, path, _ = publish(host)
    before = zhou.get(path).json()
    assert before["registration"] is None
    assert zhou.get(path + "/coordination").json() == {"pinned_note": None, "questions": []}
    assert TestClient(app).get(path + "/coordination").status_code == 401
    assert zhou.put(path + "/pinned-note", json={"body": "Wrong author"}).status_code == 403
    assert zhou.delete(path + "/pinned-note").status_code == 403
    assert host.put(path + "/pinned-note", json={"body": "x" * 601}).status_code == 422
    assert zhou.post(path + "/questions", json={"body": " \t\n "}).status_code == 422
    assert zhou.post(path + "/questions", json={"body": "x" * 1201}).status_code == 422

    question = "Is this suitable for beginners?"
    posted = zhou.post(path + "/questions", json={"body": question})
    assert posted.status_code == 201
    question_id = posted.json()["questions"][0]["id"]
    assert third.get(path + "/coordination").json()["questions"][0]["body"] == question
    assert updates(host) == updates(zhou) == updates(third) == []

    pin = "  Meet at Court 3.\n集合点见！  "
    assert host.put(path + "/pinned-note", json={"body": "Meet outside."}).status_code == 200
    assert host.put(path + "/pinned-note", json={"body": pin}).json()["pinned_note"] == pin
    assert host.delete(path + "/pinned-note").json()["pinned_note"] is None
    assert host.put(path + "/pinned-note", json={"body": pin}).status_code == 200
    assert zhou.get(path + "/coordination").json()["pinned_note"] == pin
    assert updates(host) == updates(zhou) == updates(third) == []

    thread = f"{path}/questions/{question_id}/replies"
    _, other_path, _ = publish(host)
    assert host.post(f"{other_path}/questions/{question_id}/replies", json={"body": "Wrong activity"}).status_code == 404
    assert host.post(thread, json={"body": "  "}).status_code == 422
    assert zhou.post(thread, json={"body": "I have my own racket."}).status_code == 201
    assert updates(zhou) == []
    answer = "  Yes! We'll start with a short warm-up.\n欢迎！ "
    posted = host.post(thread, json={"body": answer})
    assert posted.status_code == 201
    reply = posted.json()["questions"][0]["replies"][-1]
    assert reply["body"] == answer and reply["organizer"]
    assert host.post(f"{thread}/{reply['id']}/replies", json={"body": "Nested reply"}).status_code == 405
    assert updates(host) == updates(third) == []
    [notice] = updates(zhou)
    assert notice["kind"] == "reply" and notice["question_id"] == question_id and notice["read_at"] is None
    read = f"/api/updates/{notice['id']}/read"
    assert host.put(read).status_code == third.put(read).status_code == 404
    assert updates(zhou)[0]["read_at"] is None

    unchanged = zhou.get(path).json()
    assert (unchanged["starts"], unchanged["place"], unchanged["revision"], unchanged["active_count"]) == (
        before["starts"], body["place"], before["revision"], before["active_count"])
    assert unchanged["registration"] is None and "roster" not in unchanged
    assert zhou.put(path + "/registration").json()["registration"] == "joined"
    revision = host.get(path).json()["revision"]
    edit = {**body, "place": "Court 4", "revision": revision}
    assert host.patch(path, json=edit).json()["review"]["count"] == 1
    assert host.patch(path, json={**edit, "confirm": True}).json()["notified"] == 1
    assert zhou.get(path).json()["place"] == "Court 4"
    assert zhou.get(path + "/coordination").json()["pinned_note"] == pin
    assert zhou.put(read).status_code == 200
    schedule, reply_notice = updates(zhou)
    assert schedule["kind"] == "schedule" and schedule["read_at"] is None
    assert reply_notice["id"] == notice["id"] and reply_notice["read_at"] is not None


def test_cancelled_activity_retains_readable_coordination(clients):
    host, zhou, _ = clients
    _, path, _ = publish(host)
    assert host.put(path + "/pinned-note", json={"body": "Meet at the entrance."}).status_code == 200
    question = zhou.post(path + "/questions", json={"body": "Is parking available?"}).json()["questions"][0]
    thread = f"{path}/questions/{question['id']}/replies"
    assert host.post(thread, json={"body": "Yes, by the gate."}).status_code == 201
    assert host.post(path + "/cancel").json()["cancelled"]
    board = zhou.get(path + "/coordination").json()
    assert board["pinned_note"] == "Meet at the entrance."
    assert board["questions"][0]["replies"][0]["body"] == "Yes, by the gate."
    assert zhou.post(path + "/questions", json={"body": "Late question"}).status_code == 409
    assert host.post(thread, json={"body": "Late reply"}).status_code == 409
    assert host.put(path + "/pinned-note", json={"body": "Late pin"}).status_code == 409
    assert host.delete(path + "/pinned-note").status_code == 409
    assert len(updates(zhou)) == 1


def test_failed_reply_notice_rolls_back_reply(clients, isolated_database):
    host, zhou, _ = clients
    _, path, _ = publish(host)
    question = zhou.post(path + "/questions", json={"body": "Can I join?"}).json()["questions"][0]
    with psycopg.connect(isolated_database) as db:
        db.execute("ALTER TABLE update_recipients ADD CHECK (member_id <> 'zhou')")
    server = TestClient(app, raise_server_exceptions=False, cookies=host.cookies)
    result = server.post(f"{path}/questions/{question['id']}/replies", json={"body": "Yes."})
    assert result.status_code == 500
    assert zhou.get(path + "/coordination").json()["questions"][0]["replies"] == []
    assert updates(zhou) == []


def test_upgrade_preserves_legacy_activities_registrations_and_updates(isolated_database):
    with psycopg.connect(isolated_database) as db:
        base_schema = Path(__file__).resolve().parents[1] / "api" / "schema.sql"
        db.execute(base_schema.read_text(encoding="utf-8"))
        db.execute("ALTER TABLE activities DROP CONSTRAINT activities_kind_english_check")
        db.execute("""
            ALTER TABLE activities ADD CONSTRAINT activities_kind_check
                CHECK (kind IN ('运动', '桌游', '户外', '聚餐', '其他'))
        """)
        db.execute("INSERT INTO members (id, name) VALUES ('casey', 'Casey'), ('zhou', %s), ('lin', 'Lin')", ("小周",))
        old_session = uuid4().hex
        db.execute("INSERT INTO sessions (token_hash, member_id) VALUES (%s, 'zhou')", (digest(old_session),))
        db.execute("""
            INSERT INTO activities (id, organizer_id, title, kind, starts, place, capacity, note)
            VALUES ('legacy', 'casey', %s, %s, now() + interval '2 days', %s, 3, %s)
        """, ("羽毛球", "运动", "Court 2", "  自带球拍  "))
        db.execute("INSERT INTO registrations (activity_id, member_id) VALUES ('legacy', 'zhou')")
        db.execute("""
            INSERT INTO activity_updates (activity_id, revision, title, changes)
            VALUES ('legacy', 2, %s, '[{"field":"place","before":"Court 1","after":"Court 2"}]')
        """, ("羽毛球",))
        db.execute("INSERT INTO update_recipients VALUES (1, 'zhou', now()), (1, 'lin', NULL)")
        db.execute(base_schema.with_name("coordination.sql").read_text(encoding="utf-8"))
        db.execute("INSERT INTO activity_questions (activity_id, author_id, body) VALUES ('legacy', 'zhou', 'Old question')")
        db.execute("INSERT INTO activity_replies (question_id, author_id, body) VALUES (1, 'casey', 'Old reply')")
        db.execute("""
            INSERT INTO activity_updates (activity_id, title, changes, reply_id)
            VALUES ('legacy', 'Legacy activity', '[]', 1)
        """)
        db.execute("INSERT INTO update_recipients VALUES (2, 'zhou', now())")
        existing_activity = db.execute("SELECT * FROM activities").fetchone()
        existing_signup = db.execute("SELECT * FROM registrations").fetchone()
        existing_updates = db.execute("SELECT id, revision, changes, reply_id FROM activity_updates ORDER BY id").fetchall()
        existing_receipts = db.execute("SELECT * FROM update_recipients ORDER BY member_id").fetchall()
    with psycopg.connect(isolated_database) as db:
        initialize(db)
        initialize(db)
        assert db.execute("SELECT * FROM activities").fetchone() == (
            *existing_activity[:3], "sports", *existing_activity[4:], None, None, "public", 1,
        )
        assert db.execute("SELECT count(*) FROM activity_waitlist").fetchone() == (0,)
        assert db.execute("SELECT * FROM registrations").fetchone() == existing_signup
        assert db.execute("SELECT id, revision, changes, reply_id FROM activity_updates ORDER BY id").fetchall() == existing_updates
        assert db.execute("SELECT * FROM update_recipients ORDER BY member_id").fetchall() == existing_receipts
    retained = TestClient(app)
    retained.cookies.set(SESSION, old_session)
    assert retained.get("/api/session").json() == {"id": "zhou", "name": "小周"}
    guest = TestClient(app)
    legacy_session = guest.post("/api/session", json={"account": "zhou", "password": DEMO_PASSWORDS["zhou"]})
    assert legacy_session.json()["name"] == "小周"
    path = "/api/activities/legacy"
    assert guest.get(path).json()["registration"] == "joined"
    assert guest.get(path).json()["kind"] == "sports"
    assert guest.get(path).json()["county_id"] is None
    assert [activity["id"] for activity in guest.get("/api/activities").json()] == ["legacy"]
    assert guest.get("/api/activities?state_id=us-ny").json() == []
    assert guest.get(path).json()["note"] == "  自带球拍  "
    [old_question] = guest.get(path + "/coordination").json()["questions"]
    assert old_question["body"] == "Old question" and not old_question["withdrawn"]
    assert old_question["replies"][0]["body"] == "Old reply" and not old_question["replies"][0]["withdrawn"]
    assert guest.post(path + "/questions", json={"body": "Where should we meet?"}).status_code == 201
    reply, notice = updates(guest)
    assert reply["kind"] == "reply" and not reply["reply_withdrawn"] and reply["read_at"]
    assert notice["kind"] == "schedule" and notice["question_id"] is None and notice["read_at"]


def test_map_only_update_and_calendar_use_the_latest_arrangement(clients):
    host, guest, other = clients
    map_url = "https://www.openstreetmap.org/?mlat=42.1&mlon=-71.1"
    title = "Practice, drills; and doubles"
    place = "Community Hall, East Entrance; Floor 2 " + "球" * 40
    body, path, _ = publish(host, title=title, place=place)
    calendar = path + "/calendar.ics"
    assert guest.get(calendar).status_code == host.get(calendar).status_code == 403
    for person in (guest, other):
        assert person.put(path + "/registration").status_code == 200
    revision = host.get(path).json()["revision"]
    for invalid in ("http://maps.apple.com/", "https://maps.apple.com.evil.test/", "https://www.google.com/url?q=x",
                    "https://user@maps.apple.com/", "https://maps.apple.com:444/",
                    "https://www.google.com/maps/../url?q=x", "https://www.google.com/maps/%2e%2e/url?q=x"):
        assert host.patch(path, json={**body, "map_url": invalid, "revision": revision}).status_code == 422
    edit = {**body, "map_url": map_url, "revision": revision}
    result = host.patch(path, json=edit).json()
    expected_change = {"field": "map_url", "before": None, "after": map_url}
    assert result["review"] == {"changes": [expected_change], "count": 2}
    assert updates(guest) == []
    assert host.patch(path, json={**edit, "confirm": True}).json()["notified"] == 2
    assert host.patch(path, json={**edit, "confirm": True}).status_code == 409
    for person in (guest, other):
        [notice] = updates(person)
        assert notice["kind"] == "schedule" and notice["changes"] == [expected_change]
        assert person.get(path).json()["map_url"] == map_url

    new_start = (datetime.fromisoformat(body["starts"]) + timedelta(hours=2)).isoformat()
    revision = host.get(path).json()["revision"]
    assert host.patch(path, json={**body, "starts": new_start, "revision": revision, "confirm": True}).json()["notified"] == 2
    assert guest.get(path).json()["map_url"] == map_url
    download = guest.get(calendar)
    assert download.status_code == 200
    assert download.headers["content-type"].startswith("text/calendar")
    assert ".ics" in download.headers["content-disposition"]
    assert all(len(line) <= 75 for line in download.content.split(b"\r\n"))
    event = download.text.replace("\r\n ", "")
    assert "DTSTART:" + datetime.fromisoformat(new_start).strftime("%Y%m%dT%H%M%SZ") in event
    assert r"SUMMARY:Practice\, drills\; and doubles" in event
    assert r"LOCATION:Community Hall\, East Entrance\; Floor 2 " + "球" * 40 in event
    assert f"URL:http://testserver/#/discover/{path.rsplit('/', 1)[-1]}" in event
    assert guest.delete(path + "/registration").status_code == 200
    assert guest.get(calendar).status_code == 403
    assert host.post(path + "/cancel").status_code == 200
    assert other.get(calendar).status_code == 403


def test_withdrawal_respects_authorship_and_the_server_deadline(clients, isolated_database):
    host, guest, other = clients
    _, path, _ = publish(host)
    question = guest.post(path + "/questions", json={"body": "Bring a helmet?"}).json()["questions"][0]
    question_path = f"{path}/questions/{question['id']}"
    assert question["withdraw_until"]
    for person in (host, other):
        assert person.delete(question_path).status_code == 403
        assert person.get(path + "/coordination").json()["questions"][0]["withdraw_until"] is None
    reply = host.post(question_path + "/replies", json={"body": "Use the loaner if needed."}).json()["questions"][0]["replies"][0]
    reply_path = f"{question_path}/replies/{reply['id']}"
    assert guest.delete(reply_path).status_code == 403
    with psycopg.connect(isolated_database) as db:
        db.execute("UPDATE activity_questions SET created_at = clock_timestamp() - interval '110 seconds' WHERE id = %s",
                   (question["id"],))
    removed = guest.delete(question_path)
    assert removed.status_code == 200
    [placeholder] = removed.json()["questions"]
    assert placeholder["withdrawn"] and placeholder["body"] is None
    assert placeholder["replies"][0]["body"] == "Use the loaner if needed."
    assert guest.delete(question_path).status_code == 200
    assert host.post(question_path + "/replies", json={"body": "Late reply"}).status_code == 409
    assert host.delete(reply_path).status_code == 200
    [notice] = updates(guest)
    assert notice["question_id"] == question["id"] and notice["reply_withdrawn"] and notice["read_at"] is None
    assert guest.put(f"/api/updates/{notice['id']}/read").status_code == 200
    assert guest.get(path + "/coordination").json()["questions"][0]["replies"][0]["body"] is None

    late = guest.post(path + "/questions", json={"body": "Keep this question."}).json()["questions"][-1]
    late_path = f"{path}/questions/{late['id']}"
    with psycopg.connect(isolated_database) as db:
        db.execute("UPDATE activity_questions SET created_at = clock_timestamp() - interval '120 seconds' WHERE id = %s",
                   (late["id"],))
    assert guest.delete(late_path).status_code == 409
    assert guest.get(path + "/coordination").json()["questions"][-1]["body"] == "Keep this question."


def test_private_ledger_reference_uses_only_the_configured_origin(clients, monkeypatch):
    host, guest, other = clients
    _, path, _ = publish(host)
    activity_id = path.rsplit("/", 1)[-1]
    endpoint = path + "/ledger"
    monkeypatch.setenv("ROOMSYNC_LEDGER_ORIGIN", "https://example.test/groups")
    assert host.get(endpoint).json() == {"configured": False, "link": None}
    assert host.put(endpoint, json={"group_id": 7}).status_code == 409

    monkeypatch.setenv("ROOMSYNC_LEDGER_ORIGIN", "http://127.0.0.1:8000/")
    assert host.put(endpoint, json={"group_id": 0}).status_code == 422
    assert host.put(endpoint, json={"group_id": 7, "url": "https://example.test"}).status_code == 422
    assert host.put(endpoint, json={"group_id": 7}).json()["link"] == {
        "group_id": 7, "url": "http://127.0.0.1:8000/groups/7",
    }
    for person in (guest, other):
        assert person.get(endpoint).status_code == 403
        assert person.put(endpoint, json={"group_id": 8}).status_code == 403
        assert person.delete(endpoint).status_code == 403
        assert person.get(path).json().get("ledger") is None
        assert "groups/7" not in person.get("/api/activities").text
    assert guest.put(path + "/registration").status_code == 200
    assert "groups/7" not in guest.get(path + "/calendar.ics").text
    assert host.get(endpoint).json()["link"]["group_id"] == 7
    assert "groups/7" not in host.get(path).text

    monkeypatch.setenv("ROOMSYNC_LEDGER_ORIGIN", "https://ledger.example.test")
    assert host.get(endpoint).json()["link"] == {"group_id": 7, "url": None}
    assert host.put(endpoint, json={"group_id": 8}).json()["link"]["url"] == "https://ledger.example.test/groups/8"
    assert host.delete(endpoint).json()["link"] is None
    assert host.get(endpoint).json()["link"] is None
    assert guest.get(path).json()["id"] == activity_id and guest.get(path).json()["registration"] == "joined"


def test_friend_requests_use_exact_usernames_and_only_recipients_can_decide(clients):
    host, guest, other = clients
    assert host.get("/api/friends/find/Zhou").status_code == 404
    assert host.get("/api/friends/find/zhou").json()["id"] == "zhou"
    request = host.post("/api/friends/requests", json={"username": "zhou"}).json()[0]
    assert request["status"] == "pending" and not request["incoming"]
    assert host.post("/api/friends/requests", json={"username": "zhou"}).json()[0]["id"] == request["id"]
    path = f"/api/friends/requests/{request['id']}"
    assert host.patch(path, json={"status": "accepted"}).status_code == 404
    assert other.patch(path, json={"status": "accepted"}).status_code == 404
    assert guest.patch(path, json={"status": "accepted"}).json()[0]["status"] == "accepted"
    assert guest.patch(path, json={"status": "declined"}).status_code == 409
    other_request = other.post("/api/friends/requests", json={"username": "zhou"}).json()[0]
    response = guest.patch(f"/api/friends/requests/{other_request['id']}", json={"status": "declined"})
    assert response.json()[0]["status"] == "declined"
    assert next(row for row in other.get("/api/friends").json() if row["id"] == other_request["id"])["status"] == "declined"


def accept_friend(host, recipient, username):
    row = next(item for item in host.post("/api/friends/requests", json={"username": username}).json()
               if item["username"] == username)
    response = recipient.patch(f"/api/friends/requests/{row['id']}", json={"status": "accepted"})
    assert response.status_code == 200


def test_private_activity_has_explicit_visibility_across_reads_and_actions(clients):
    host, guest, other = clients
    private = {"visibility": "invite_only", "invitees": ["zhou"]}
    assert host.post("/api/activities", json={**draft(), **private, "key": str(uuid4())}).status_code == 422
    accept_friend(host, guest, "zhou")
    accept_friend(host, other, "lin")
    body, path, key = publish(host, **private)
    private_id = path.rsplit("/", 1)[-1]
    repeated = host.post("/api/activities", json={**body, "key": key}).json()
    assert repeated["id"] == private_id
    assert host.get(path).json()["visibility"] == "invite_only"
    assert host.get(path).json()["roster"] == []
    assert guest.get(path).json()["invitation"] == "invited"
    assert "roster" not in guest.get(path).json()
    assert guest.get("/api/activities?view=invited").json()[0]["id"] == private_id
    assert guest.get(path).json()["active_count"] == 0
    _, public, _ = publish(host, title="Public control")
    assert other.get(public).json()["visibility"] == "public"
    assert other.put(public + "/registration").status_code == 200
    for suffix in ("", "?state_id=us-ny", "?state_id=us-ny&county_id=us-ny-queens", "?view=invited", "?view=joined"):
        assert all(item["id"] != private_id for item in other.get("/api/activities" + suffix).json())
    assert other.get(path).status_code == 404
    assert other.get(path).json() == {"detail": "Activity not found."}
    assert other.get(path + "/coordination").status_code == 404
    assert other.get(path + "/calendar.ics").status_code == 404
    assert other.get(path + "/ledger").status_code == 404
    assert other.put(path + "/registration").status_code == 404
    assert other.delete(path + "/registration").status_code == 404
    assert other.post(path + "/questions", json={"body": "Is there room?"}).status_code == 404
    assert other.post(path + "/invitation/decline").status_code == 404
    assert other.post(path + "/cancel").status_code == 404
    assert other.put(path + "/pinned-note", json={"body": "Meet here."}).status_code == 404

    assert guest.put(path + "/registration").json()["registration"] == "joined"
    assert guest.get("/api/activities?view=invited").json() == []
    assert guest.get(path).json()["active_count"] == 1
    assert guest.post(path + "/invitation/decline").status_code == 409
    edit = {key: value for key, value in body.items() if key not in ("visibility", "invitees")}
    revision = host.get(path).json()["revision"]
    assert host.patch(path, json={**edit, "place": "New entrance", "revision": revision, "confirm": True}).status_code == 200
    [notice] = updates(guest)
    assert notice["activity_id"] == private_id and notice["kind"] == "schedule"
    assert updates(other) == []
    assert other.put(f"/api/updates/{notice['id']}/read").status_code == 404
    assert guest.delete(path + "/registration").json()["registration"] == "withdrawn"
    assert guest.post(path + "/invitation/decline").json()["invitation"] == "declined"
    assert guest.put(path + "/registration").status_code == 409
    assert guest.get(path).status_code == 200


def test_an_invitee_can_decline_without_using_a_spot(clients):
    host, guest, _ = clients
    accept_friend(host, guest, "zhou")
    _, path, _ = publish(host, visibility="invite_only", invitees=["zhou"], capacity=1)
    assert guest.post(path + "/invitation/decline").json()["invitation"] == "declined"
    assert guest.post(path + "/invitation/decline").status_code == 200
    assert guest.put(path + "/registration").status_code == 409
    assert host.get(path).json()["active_count"] == 0
    assert updates(guest) == []


def test_local_posts_use_county_and_state_scopes_and_require_community_sign_in(clients):
    host, guest, _ = clients
    text = "  周末有人想打羽毛球吗？\nBring a racket.  "
    queens = host.post("/api/local-posts", json={"county_id": "us-ny-queens", "body": text})
    assert queens.status_code == 201
    post = queens.json()
    nassau = host.post("/api/local-posts", json={"county_id": "us-ny-nassau", "body": "Nassau walk."}).json()
    path = f"/api/local-posts/{post['id']}"
    assert post["body"] == text and post["replies"] == []
    assert post["activity_id"] is None
    assert guest.get("/api/local-posts").json() == []
    assert guest.get("/api/discover/county").json() is None
    rejected = guest.put("/api/discover/county", json={"county_id": "unsupported"})
    assert rejected.status_code == 422
    pref = guest.put("/api/discover/county", json={"county_id": "us-ny-queens"})
    assert pref.json() == {"county_id": "us-ny-queens", "state_id": "us-ny"}
    assert guest.get("/api/discover/county").json() == pref.json()
    assert [item["id"] for item in guest.get("/api/local-posts").json()] == [post["id"]]
    assert [item["id"] for item in guest.get("/api/local-posts?county_id=us-ny-nassau").json()] == [nassau["id"]]
    assert {item["id"] for item in guest.get("/api/local-posts?state_id=us-ny").json()} == {post["id"], nassau["id"]}
    assert guest.get("/api/local-posts?state_id=wrong&county_id=us-ny-queens").status_code == 422
    assert guest.get(path).json()["body"] == text

    signed_out = TestClient(app)
    assert signed_out.get(path).status_code == 401
    assert signed_out.post(path + "/replies", json={"body": "Interested."}).status_code == 401
    assert signed_out.post("/api/local-posts", json={"body": "Hello", "county_id": "us-ny-queens"}).status_code == 401
    assert guest.post(path + "/replies", json={"body": "  \n "}).status_code == 422
    reply = guest.post(path + "/replies", json={"body": "Count me in."})
    assert reply.status_code == 201
    assert reply.json()["replies"][0]["body"] == "Count me in."
    assert guest.get("/api/activities?view=joined").json() == []
    assert guest.get("/api/updates").json() == []


def test_post_author_can_publish_one_public_activity_and_withdraw_the_post_without_losing_it(clients):
    host, guest, other = clients
    post = host.post("/api/local-posts", json={"county_id": "us-ny-queens", "body": "Weekend badminton?"}).json()
    path = f"/api/local-posts/{post['id']}"
    reply = guest.post(path + "/replies", json={"body": "Yes, I am interested."}).json()["replies"][0]
    payload = {**draft(), "title": "Queens weekend badminton", "source_post_id": post["id"], "key": str(uuid4())}
    assert guest.post("/api/activities", json=payload).status_code == 403
    assert guest.delete(path).status_code == 403
    assert host.delete(f"{path}/replies/{reply['id']}").status_code == 403
    assert host.post("/api/activities", json={**payload, "visibility": "invite_only"}).status_code == 422
    assert host.post("/api/activities", json={**payload, "county_id": "us-ny-kings"}).status_code == 422
    accept_friend(host, guest, "zhou")
    _, private_path, private_key = publish(host, title="Unrelated private activity", visibility="invite_only",
                                          invitees=["zhou"])
    assert host.post("/api/activities", json={**payload, "key": private_key}).status_code == 409
    assert other.get(private_path).status_code == 404
    assert other.get(path).json()["activity_id"] is None

    response = host.post("/api/activities", json=payload)
    assert response.status_code == 201
    activity = response.json()
    assert activity["visibility"] == "public" and activity["county_id"] == "us-ny-queens"
    assert host.post("/api/activities", json=payload).json()["id"] == activity["id"]
    assert host.post("/api/activities", json={**payload, "key": str(uuid4())}).status_code == 409
    assert guest.get(path).json()["activity_id"] == activity["id"]
    assert other.get(path).json()["activity_id"] == activity["id"]
    activity_path = f"/api/activities/{activity['id']}"
    assert guest.get(activity_path).json()["registration"] is None
    assert guest.put(activity_path + "/registration").json()["registration"] == "joined"

    withdrawn = host.delete(path).json()
    assert withdrawn["withdrawn"] and withdrawn["body"] is None
    assert withdrawn["activity_id"] == activity["id"]
    assert withdrawn["replies"][0]["body"] == "Yes, I am interested."
    assert guest.post(path + "/replies", json={"body": "Another reply."}).status_code == 409
    assert guest.get(activity_path).json()["registration"] == "joined"
    assert host.post("/api/activities", json=payload).json()["id"] == activity["id"]
    assert guest.get("/api/activities?view=joined").json()[0]["id"] == activity["id"]
    assert other.get(private_path + "/coordination").status_code == 404


def test_local_post_and_reply_withdrawal_use_the_two_minute_deadline(clients, isolated_database):
    host, guest, _ = clients
    post = host.post("/api/local-posts", json={"county_id": "us-ny-kings", "body": "Walk this week?"}).json()
    path = f"/api/local-posts/{post['id']}"
    reply = guest.post(path + "/replies", json={"body": "Near the park?"}).json()["replies"][0]
    guest.post(path + "/replies", json={"body": "We can meet at the gate."})
    assert host.get(path).json()["replies"][0]["withdraw_until"] is None
    with psycopg.connect(isolated_database) as db:
        db.execute("UPDATE local_posts SET created_at = clock_timestamp() - interval '120 seconds' WHERE id = %s",
                   (post["id"],))
        db.execute("UPDATE local_post_replies SET created_at = clock_timestamp() - interval '120 seconds' WHERE id = %s",
                   (reply["id"],))
    assert host.delete(path).status_code == 409
    assert guest.delete(f"{path}/replies/{reply['id']}").status_code == 409
    recent = guest.get(path).json()["replies"][-1]
    withdrawn = guest.delete(f"{path}/replies/{recent['id']}").json()["replies"]
    assert withdrawn[-1]["withdrawn"] and withdrawn[-1]["body"] is None
    assert withdrawn[0]["body"] == "Near the park?"
    assert host.get(path).json()["body"] == "Walk this week?"


def test_simultaneous_publications_for_one_local_post_do_not_duplicate_activities(clients, isolated_database):
    host, _, _ = clients
    post = host.post("/api/local-posts", json={"county_id": "us-ny-queens", "body": "Try badminton?"}).json()
    gate = Barrier(2)

    def submit():
        gate.wait(timeout=5)
        return host.post("/api/activities", json={**draft(), "source_post_id": post["id"], "key": str(uuid4())})

    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs = [pool.submit(submit) for _ in range(2)]
        responses = [job.result(timeout=10) for job in jobs]
    assert sorted(response.status_code for response in responses) == [201, 409]
    with psycopg.connect(isolated_database) as db:
        assert db.execute("SELECT count(*) FROM activities").fetchone()[0] == 1
    [activity] = host.get("/api/activities?view=hosted").json()
    assert host.get(f"/api/local-posts/{post['id']}").json()["activity_id"] == activity["id"]


def test_signup_rechecks_an_invitation_declined_while_waiting(clients, isolated_database):
    host, guest, _ = clients
    accept_friend(host, guest, "zhou")
    _, path, _ = publish(host, visibility="invite_only", invitees=["zhou"], capacity=1)
    activity_id = path.rsplit("/", 1)[-1]
    with ThreadPoolExecutor(max_workers=1) as workers, psycopg.connect(isolated_database) as db:
        db.execute("SELECT id FROM activities WHERE id = %s FOR UPDATE", (activity_id,))
        db.execute("UPDATE activity_invitations SET declined_at = now() WHERE activity_id = %s", (activity_id,))
        blocker = db.info.backend_pid
        joining = workers.submit(guest.put, path + "/registration")
        deadline = monotonic() + 5
        while monotonic() < deadline:
            if db.execute("SELECT 1 FROM pg_locks WHERE NOT granted AND %s = ANY(pg_blocking_pids(pid))", (blocker,)).fetchone():
                break
            sleep(0.025)
        else:
            pytest.fail("Signup did not wait for the activity lock.")
        db.commit()
        assert joining.result(timeout=5).status_code == 409
    assert host.get(path).json()["active_count"] == 0

def account_payload(username, **changes):
    return {"username": username, "name": "Local Test Member", "password": "local-account-test-value", **changes}


def account_invitation(issuer, path=None):
    result = issuer.post("/api/account-invitations", json={
        "return_activity_id": path.rsplit("/", 1)[-1] if path else None,
    })
    assert result.status_code == 201
    assert set(result.json()) == {"token", "expires_at"}
    return result.json()["token"]


def test_clean_signup_persists_without_demo_accounts(isolated_database):
    with psycopg.connect(isolated_database) as db:
        initialize(db)
        initialize(db)
        assert db.execute("SELECT count(*) FROM members").fetchone()[0] == 0
    visitor = TestClient(app)
    assert visitor.get("/api/auth/options").json() == []
    body = account_payload(" Casey ", name="小周")
    assert visitor.post("/api/session", json={"account": "casey", "password": DEMO_PASSWORDS["casey"]}).status_code == 401
    signup = visitor.post("/api/accounts", json=body)
    assert signup.status_code == 201
    assert signup.json() == {"member": {"id": "casey", "name": "小周"}, "return_activity_id": None}
    assert "HttpOnly" in signup.headers["set-cookie"]
    assert "SameSite=strict" in signup.headers["set-cookie"]
    assert signup.headers["cache-control"] == "no-store"
    assert visitor.get("/api/session").json() == {"id": "casey", "name": "小周"}
    assert visitor.post("/api/accounts", json=account_payload("second-user")).status_code == 409

    with psycopg.connect(isolated_database) as db:
        password, demo = db.execute("SELECT password_hash, is_demo FROM account_credentials").fetchone()
        assert password.startswith("$argon2id$") and body["password"] not in password and not demo
        initialize(db, fixtures=True)
        assert db.execute("SELECT password_hash FROM account_credentials WHERE member_id = 'casey'").fetchone()[0] == password
        assert db.execute("SELECT count(*) FROM activities WHERE organizer_id = 'casey'").fetchone()[0] == 0

    visitor.delete("/api/session")
    assert visitor.get("/api/session").status_code == 401
    assert visitor.post("/api/session", json={"account": "casey", "password": DEMO_PASSWORDS["casey"]}).status_code == 401
    assert visitor.post("/api/session", json={"account": "CASEY", "password": body["password"]}).status_code == 200


def test_invited_and_self_registered_members_return_and_join_independently(clients, isolated_database):
    host, _, _ = clients
    _, path, _ = publish(host, capacity=4)
    _, other, _ = publish(host, title="Other event")
    activity_id = path.rsplit("/", 1)[-1]
    token = account_invitation(host, path)
    invited = TestClient(app)
    signup = TestClient(app)
    assert invited.get(path).status_code == 401
    assert invited.post("/api/account-invitations", json={}).status_code == 401
    assert invited.post("/api/account-invitations/validate", json={"token": token}).status_code == 200
    draft_invited = account_payload("invited-reader", invitation_token=token, return_activity_id=other.rsplit("/", 1)[-1])
    draft_signup = account_payload("self-registered", return_activity_id=activity_id)

    for index, (visitor, body) in enumerate(((invited, draft_invited), (signup, draft_signup))):
        created = visitor.post("/api/accounts", json=body)
        assert created.status_code == 201
        assert created.json()["return_activity_id"] == activity_id
        assert visitor.get("/api/friends").json() == []
        before = visitor.get(path).json()
        assert before["registration"] is None and before["active_count"] == index
        assert visitor.get("/api/activities?view=joined").json() == []
        assert visitor.put(path + "/registration").json()["registration"] == "joined"
        visitor.delete("/api/session")
        assert visitor.post("/api/session", json={"account": body["username"], "password": body["password"]}).status_code == 200
        assert [item["id"] for item in visitor.get("/api/activities?view=joined").json()] == [activity_id]

    assert host.get(path).json()["active_count"] == 2
    with psycopg.connect(isolated_database) as db:
        [(stored, destination, redeemer)] = db.execute(
            "SELECT token_hash, return_activity_id, redeemed_by FROM account_invitations"
        ).fetchall()
        assert (stored, destination, redeemer) == (digest(token), activity_id, "invited-reader")
        assert stored != token


def test_expired_used_and_duplicate_accounts_keep_invitation_and_credentials_consistent(clients, isolated_database):
    host, _, _ = clients
    clean = TestClient(app)
    token = account_invitation(host)
    original = host.get("/api/session").json()
    duplicate = clean.post("/api/accounts", json=account_payload(" CASEY ", invitation_token=token))
    assert duplicate.status_code == 409
    assert clean.get("/api/session").status_code == 401
    assert clean.post("/api/account-invitations/validate", json={"token": token}).status_code == 200
    assert host.get("/api/session").json() == original

    body = account_payload("recovery-check", invitation_token=token)
    assert clean.post("/api/accounts", json=body).status_code == 201
    assert clean.post("/api/account-invitations/validate", json={"token": token}).status_code == 410
    another = TestClient(app)
    assert another.post("/api/accounts", json=account_payload("reused-link", invitation_token=token)).status_code == 410
    assert another.get("/api/session").status_code == 401
    expired = account_invitation(host)
    with psycopg.connect(isolated_database) as db:
        db.execute("UPDATE account_invitations SET expires_at = now() - interval '1 second' WHERE token_hash = %s",
                   (digest(expired),))
    assert another.post("/api/account-invitations/validate", json={"token": expired}).status_code == 410
    assert another.post("/api/accounts", json=account_payload("expired-link", invitation_token=expired)).status_code == 410

    malformed = another.post("/api/accounts", json=account_payload("invalid-input", password="tiny-secret",
                                                                   invitation_token="invalid-token"))
    assert malformed.status_code == 422
    assert "tiny-secret" not in malformed.text and "invalid-token" not in malformed.text
    assert another.post("/api/accounts", json=account_payload("expired-link")).status_code == 201
    with psycopg.connect(isolated_database) as db:
        assert db.execute("SELECT 1 FROM members WHERE id = 'reused-link'").fetchone() is None


def test_concurrent_attempts_redeem_an_account_invitation_once(clients, isolated_database):
    host, _, _ = clients
    token = account_invitation(host)
    gate = Barrier(2)

    def redeem(username):
        visitor = TestClient(app)
        gate.wait(timeout=5)
        return visitor.post("/api/accounts", json=account_payload(username, invitation_token=token)).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(redeem, username) for username in ("redeemer-one", "redeemer-two")]
        assert sorted(future.result(timeout=15) for future in futures) == [201, 410]
    with psycopg.connect(isolated_database) as db:
        [(redeemed,)] = db.execute("SELECT redeemed_by FROM account_invitations").fetchall()
        assert db.execute("SELECT id FROM members WHERE id LIKE 'redeemer-%'").fetchall() == [(redeemed,)]


def test_return_ids_are_local_and_account_invitations_do_not_grant_private_activity_access(clients):
    host, invited, _ = clients
    friend = host.post("/api/friends/requests", json={"username": "zhou"}).json()
    invited.patch(f"/api/friends/requests/{friend[0]['id']}", json={"status": "accepted"})
    _, private, _ = publish(host, title="Private workshop", visibility="invite_only", invitees=["zhou"])
    activity_id = private.rsplit("/", 1)[-1]
    assert host.post("/api/account-invitations", json={"return_activity_id": activity_id}).status_code == 404
    assert host.post("/api/account-invitations", json={"return_activity_id": "//outside.example"}).status_code == 422
    account = TestClient(app)
    for outside in ("https://outside.example", "//outside.example", "../discover", "other%2fpath"):
        response = account.post("/api/accounts", json=account_payload("new-reader", return_activity_id=outside))
        assert response.status_code == 422 and "location" not in response.headers

    token = account_invitation(host)
    created = account.post("/api/accounts", json=account_payload("new-reader", return_activity_id=activity_id,
                                                                 invitation_token=token))
    assert created.status_code == 201 and created.json()["return_activity_id"] is None
    direct = TestClient(app)
    self_signup = direct.post("/api/accounts", json=account_payload("second-reader", return_activity_id=activity_id))
    assert self_signup.status_code == 201 and self_signup.json()["return_activity_id"] is None
    for visitor in (account, direct):
        for method, endpoint in (("GET", private), ("PUT", private + "/registration")):
            unavailable = visitor.request(method, endpoint)
            assert unavailable.status_code == 404
            assert unavailable.json() == {"detail": "Activity not found."}
        assert visitor.get("/api/activities?view=discover").json() == []
        assert visitor.get("/api/activities?view=invited").json() == []
        assert visitor.get("/api/updates").json() == []
    assert invited.get(private).status_code == 200
    assert invited.put(private + "/registration").json()["registration"] == "joined"


def test_new_publication_from_a_past_activity_uses_only_the_confirmed_draft(clients, isolated_database, monkeypatch):
    host, friend, other = clients
    monkeypatch.setenv("ROOMSYNC_LEDGER_ORIGIN", "http://localhost:8000")
    accept_friend(host, friend, "zhou")
    accept_friend(host, other, "lin")
    post = host.post("/api/local-posts", json={"body": "Anyone up for a hike?", "county_id": "us-ny-queens"}).json()
    payload, source, _ = publish(host, source_post_id=post["id"], map_url="https://maps.apple.com/?q=Riverside")
    assert friend.put(source + "/registration").status_code == 200
    assert host.put(source + "/pinned-note", json={"body": "Meet at the old gate."}).status_code == 200
    assert friend.post(source + "/questions", json={"body": "Will the gate be open?"}).status_code == 201
    assert host.put(source + "/ledger", json={"group_id": 95}).status_code == 200
    edit = {field: payload[field] for field in draft()}
    edit.update(place="Riverside Park East Gate", map_url=payload["map_url"],
                revision=host.get(source).json()["revision"], confirm=True)
    assert host.patch(source, json=edit).json()["notified"] == 1
    [notice] = updates(friend)
    assert friend.put(f"/api/updates/{notice['id']}/read").status_code == 200
    source_id = source.rsplit("/", 1)[-1]
    with psycopg.connect(isolated_database) as db:
        db.execute("UPDATE activities SET starts = now() - interval '1 day' WHERE id = %s", (source_id,))
    original = host.get(source).json()
    original_updates = updates(friend)
    original_discussion = host.get(source + "/coordination").json()
    assert original["started"] and original["active_count"] == 1

    copy_fields = {field: original[field] for field in (*draft(), "map_url") if field != "starts"}
    new_body, repeated, key = publish(host, **copy_fields, visibility="invite_only", invitees=["zhou"])
    repeated_id = repeated.rsplit("/", 1)[-1]
    assert repeated_id != source_id and new_body["starts"] != original["starts"]
    assert host.post("/api/activities", json={**new_body, "key": key}).json()["id"] == repeated_id
    assert {field: host.get(repeated).json()[field] for field in copy_fields} == copy_fields
    assert host.get(repeated).json()["roster"] == []
    assert host.get(repeated + "/coordination").json() == {"pinned_note": None, "questions": []}
    assert host.get(repeated + "/ledger").json()["link"] is None
    assert friend.get(repeated).json()["invitation"] == "invited"
    assert friend.get(repeated).json()["registration"] is None
    for denied in (other.get(repeated), other.put(repeated + "/registration")):
        assert denied.status_code == 404
        assert denied.json() == {"detail": "Activity not found."}
    assert other.get(source).status_code == 200
    assert friend.put(repeated + "/registration").json()["registration"] == "joined"

    assert host.get(source).json() == original
    [question] = original_discussion["questions"]
    assert question["body"] == "Will the gate be open?"
    assert host.get(source + "/coordination").json() == original_discussion
    assert host.get(source + "/ledger").json()["link"]["group_id"] == 95
    assert host.get(f"/api/local-posts/{post['id']}").json()["activity_id"] == source_id
    assert updates(friend) == original_updates and updates(other) == []


def test_inbox_local_reply_is_recipient_only_idempotent_and_keeps_withdrawn_target(clients):
    host, friend, other = clients
    post = host.post("/api/local-posts", json={"body": "Sunday doubles?", "county_id": "us-ny-queens"}).json()
    path = "/api/local-posts/" + post["id"]
    assert host.post(path + "/replies", json={"body": "I can bring rackets."}).status_code == 201
    assert host.get("/api/inbox").json()["counts"] == {"todo": 0, "unread": 0}
    headers = {"Idempotency-Key": str(uuid4())}
    body = {"body": "Sunday works for me."}
    with ThreadPoolExecutor(max_workers=2) as pool:
        replies = list(pool.map(lambda _: friend.post(path + "/replies", json=body, headers=headers), range(2)))
    assert all(reply.status_code == 201 and len(reply.json()["replies"]) == 2 for reply in replies)
    [notice] = host.get("/api/inbox").json()["updates"]
    assert notice["kind"] == "local_reply" and notice["post_id"] == post["id"] and notice["read_at"] is None
    read = f"/api/inbox/local-replies/{notice['id']}/read"
    for viewer in (friend, other):
        assert viewer.get("/api/inbox").json()["updates"] == []
        assert viewer.put(read).status_code == 404
    assert friend.delete(f"{path}/replies/{notice['id']}").status_code == 200
    [withdrawn] = host.get("/api/inbox").json()["updates"]
    assert withdrawn["reply_withdrawn"] and body["body"] not in str(withdrawn)
    read_at = host.put(read).json()["read_at"]
    assert host.put(read).json()["read_at"] == read_at
    assert host.get("/api/inbox").json()["counts"] == {"todo": 0, "unread": 0}
    assert host.get(path).json()["replies"][-1]["body"] is None


def test_inbox_derives_pending_state_and_leaks_no_private_counts(clients):
    host, friend, other = clients
    accept_friend(host, other, "lin")
    other_post = other.post("/api/local-posts", json={"body": "Anyone up for a walk?", "county_id": "us-ny-queens"}).json()
    host.post(f"/api/local-posts/{other_post['id']}/replies", json={"body": "See you there."})
    baseline = other.get("/api/inbox").json()
    assert baseline["counts"] == {"todo": 0, "unread": 1}

    friendship = {"username": "zhou"}
    request_row = next(item for item in host.post("/api/friends/requests", json=friendship).json() if item["username"] == "zhou")
    host.post("/api/friends/requests", json=friendship)
    pending = friend.get("/api/inbox").json()
    assert pending["counts"] == {"todo": 1, "unread": 0}
    assert [(item["kind"], item["id"]) for item in pending["todo"]] == [("friend_request", str(request_row["id"]))]
    assert friend.get("/api/inbox").json() == pending
    accept_friend(host, friend, "zhou")
    assert friend.get("/api/inbox").json()["todo"] == []

    body, path, key = publish(host, visibility="invite_only", invitees=["zhou"], title="Private practice")
    host.post("/api/activities", json={**body, "key": key})
    [invitation] = friend.get("/api/inbox").json()["todo"]
    assert invitation["kind"] == "activity_invitation"
    assert friend.get(path).json()["registration"] is None
    assert friend.get("/api/inbox").json()["todo"] == [invitation]
    assert other.get("/api/inbox").json() == baseline
    assert friend.put(path + "/registration").status_code == 200
    assert friend.get("/api/inbox").json()["todo"] == []
    assert other.get("/api/inbox").json() == baseline
    changes = draft(starts=body["starts"], title=body["title"], place="Changed private court")
    edited = host.patch(path, json={**changes, "revision": host.get(path).json()["revision"], "confirm": True})
    assert edited.json()["notified"] == 1
    [notice] = friend.get("/api/inbox").json()["updates"]
    assert notice["changes"] == [{"field": "place", "before": body["place"], "after": changes["place"]}]
    assert other.put(f"/api/updates/{notice['id']}/read").status_code == 404
    assert friend.put(f"/api/updates/{notice['id']}/read").status_code == 200
    assert friend.get("/api/inbox").json()["counts"] == {"todo": 0, "unread": 0}
    assert friend.get(path).json()["registration"] == "joined"
    assert other.get(path).status_code == other.put(path + "/registration").status_code == 404
    assert other.get("/api/inbox").json() == baseline


def reviewer_account(isolated_database):
    reviewer = TestClient(app)
    assert reviewer.post("/api/accounts", json=account_payload("reviewer-fixture")).status_code == 201
    with psycopg.connect(isolated_database) as db:
        db.execute("INSERT INTO community_reviewers (member_id) VALUES ('reviewer-fixture')")
    return reviewer


def test_reply_reports_are_private_grouped_and_do_not_restore_author_withdrawals(clients, isolated_database):
    host, reporter, reply_author = clients
    reviewer = reviewer_account(isolated_database)
    post = host.post("/api/local-posts", json={"body": "Open badminton meetup", "county_id": "us-ny-queens"}).json()
    path = "/api/local-posts/" + post["id"]
    text = "Unsolicited raffle example"
    [reply] = reply_author.post(path + "/replies", json={"body": text}).json()["replies"]
    target = {"post_id": post["id"], "reply_id": reply["id"]}
    draft_report = {**target, "reason": "spam", "note": "Private context from Zhou"}
    with ThreadPoolExecutor(max_workers=2) as pool:
        receipts = list(pool.map(lambda _: reporter.post("/api/reports", json=draft_report), range(2)))
    assert all(receipt.status_code == 201 for receipt in receipts)
    assert receipts[0].json() == receipts[1].json()
    assert host.post("/api/reports", json={**draft_report, "note": "Private context from Casey"}).status_code == 201
    assert reporter.get("/api/reports").json()["reports"] == [receipts[0].json()]
    assert reply_author.get("/api/reports").json() == {"reports": [], "can_review": False}
    hide = {**target, "action": "hide", "reason": "Unsolicited sale."}
    for account in (reporter, reply_author, host):
        assert account.get("/api/moderation/reports").status_code == 403
        assert account.post("/api/moderation/decisions", json=hide).status_code == 403
    [group] = reviewer.get("/api/moderation/reports").json()
    assert group["body"] == text and group["pending"] == 2
    assert {item["reporter"] for item in group["reports"]} == {"Zhou", "Casey"}
    assert reviewer.post("/api/moderation/decisions", json=hide).status_code == 201
    assert reviewer.post("/api/moderation/decisions", json=hide).status_code == 409
    assert reporter.post("/api/reports", json=draft_report).json()["status"] == "reviewed"
    assert reply_author.post("/api/reports", json=draft_report).status_code == 409
    for account in (reply_author, reporter, host, reviewer):
        response = account.get(path).json()
        [hidden] = response["replies"]
        assert hidden["hidden"] and hidden["body"] is None
        assert text not in str(response) and draft_report["note"] not in str(response)
    inbox = host.get("/api/inbox").json()
    [notice] = inbox["updates"]
    assert notice["reply_hidden"] and notice["author"] is None and text not in str(inbox)
    assert host.put(f"/api/inbox/local-replies/{reply['id']}/read").status_code == 200
    assert reply_author.delete(f"{path}/replies/{reply['id']}").status_code == 200
    restore = {**target, "action": "restore", "reason": "Correcting the moderation decision."}
    assert reviewer.post("/api/moderation/decisions", json=restore).status_code == 201
    [withdrawn] = reporter.get(path).json()["replies"]
    assert withdrawn["withdrawn"] and not withdrawn["hidden"] and withdrawn["body"] is None
    [final] = reviewer.get("/api/moderation/reports").json()
    assert [item["action"] for item in final["decisions"]] == ["hide", "restore"]
    assert all(item["actor"] == "Local Test Member" for item in final["decisions"])


def test_hide_and_restore_linked_post_preserves_activity_and_reports_on_withdrawn_content_can_close(clients, isolated_database):
    host, reporter, outsider = clients
    reviewer = reviewer_account(isolated_database)
    post = host.post("/api/local-posts", json={"body": "Demo sensitive text", "county_id": "us-ny-queens"}).json()
    path = "/api/local-posts/" + post["id"]
    _, activity, _ = publish(host, source_post_id=post["id"], capacity=4)
    assert reporter.put(activity + "/registration").status_code == 200
    original = host.get(activity).json()
    target = {"post_id": post["id"]}
    assert reporter.post("/api/reports", json={**target, "reason": "other"}).status_code == 201
    assert reviewer.post("/api/moderation/decisions", json={**target, "action": "hide", "reason": "Temporary review."}).status_code == 201
    feed = outsider.get("/api/local-posts?county_id=us-ny-queens").json()
    [masked] = feed
    assert masked["hidden"] and masked["body"] is None and masked["activity_id"] == original["id"]
    assert outsider.get(path).json()["body"] is None
    assert host.get(activity).json() == original
    assert outsider.get(activity).status_code == 200
    assert reviewer.post("/api/moderation/decisions", json={**target, "action": "restore", "reason": "Reviewed context."}).status_code == 201
    assert outsider.get(path).json()["body"] == post["body"]
    assert host.get(activity).json() == original
    assert reporter.get(activity).json()["registration"] == "joined"
    assert outsider.put(activity + "/registration").json()["registration"] == "joined"

    [reply] = host.post(path + "/replies", json={"body": "Harmless warm-up reminder"}).json()["replies"]
    reply_target = {**target, "reply_id": reply["id"]}
    assert reporter.post("/api/reports", json={**reply_target, "reason": "other"}).status_code == 201
    assert host.delete(f"{path}/replies/{reply['id']}").status_code == 200
    assert reviewer.post("/api/moderation/decisions", json={**reply_target, "action": "hide", "reason": "Review."}).status_code == 409
    assert reviewer.post("/api/moderation/decisions", json={**reply_target, "action": "dismiss", "reason": "Already withdrawn."}).status_code == 201
    assert {item["status"] for item in reporter.get("/api/reports").json()["reports"]} == {"reviewed"}


def test_private_cancellation_notifies_only_current_registrants_once(clients):
    organizer, attendee, former_attendee = clients
    outsider = TestClient(app)
    assert outsider.post("/api/accounts", json=account_payload("uninvited-member")).status_code == 201
    for client, username in ((attendee, "zhou"), (former_attendee, "lin"), (outsider, "uninvited-member")):
        accept_friend(organizer, client, username)
    _, path, _ = publish(organizer, title="Private cancellation check", visibility="invite_only", invitees=["zhou", "lin"])
    for client in (attendee, former_attendee):
        assert client.put(path + "/registration").status_code == 200
    assert former_attendee.delete(path + "/registration").json()["registration"] == "withdrawn"
    outside_before = outsider.get("/api/inbox").json()
    former_before = former_attendee.get("/api/inbox").json()
    revision = organizer.get(path).json()["revision"]
    assert attendee.post(path + "/cancel").status_code == 403

    gate = Barrier(2)

    def cancel_once():
        client = TestClient(app, cookies=organizer.cookies)
        gate.wait(timeout=5)
        return client.post(path + "/cancel")

    with ThreadPoolExecutor(max_workers=2) as pool:
        attempts = [pool.submit(cancel_once) for _ in range(2)]
        for attempt in attempts:
            response = attempt.result(timeout=10)
            assert response.status_code == 200
            assert response.json()["cancelled"] and response.json()["revision"] == revision + 1

    inbox = attendee.get("/api/inbox").json()
    assert inbox["counts"] == {"todo": 0, "unread": 1}
    [notice] = inbox["updates"]
    assert notice["kind"] == "cancellation" and notice["activity_id"] == path.rsplit("/", 1)[-1]
    assert notice["title"] == "Private cancellation check" and notice["read_at"] is None
    assert [item["id"] for item in updates(attendee)] == [notice["id"]]
    read = f"/api/updates/{notice['id']}/read"
    assert former_attendee.get("/api/inbox").json() == former_before
    assert outsider.get("/api/inbox").json() == outside_before
    assert former_attendee.put(read).status_code == outsider.put(read).status_code == 404
    assert outsider.get(path).status_code == outsider.put(path + "/registration").status_code == 404
    assert former_attendee.get(path).json()["registration"] == "withdrawn"
    activity = attendee.get(path).json()
    assert activity["cancelled"] and activity["registration"] == "joined"

    read_at = attendee.put(read).json()["read_at"]
    assert organizer.post(path + "/cancel").status_code == 200
    after_retry = attendee.get("/api/inbox").json()
    assert after_retry["counts"]["unread"] == 0
    [read_notice] = after_retry["updates"]
    assert datetime.fromisoformat(read_notice["read_at"]) == datetime.fromisoformat(read_at)
    assert {**read_notice, "read_at": None} == notice


def test_post_publication_notifies_only_explicit_subscribers_and_retries_once(clients, isolated_database):
    organizer, follower, unsubscribed = clients
    post = organizer.post("/api/local-posts", json={"body": "Weekend badminton?", "county_id": "us-ny-queens"}).json()
    post_path = "/api/local-posts/" + post["id"]
    subscription = post_path + "/subscription"
    assert unsubscribed.post(post_path + "/replies", json={"body": "I may be free."}).status_code == 201
    assert not unsubscribed.get(post_path).json()["subscribed"]
    assert organizer.put(subscription).status_code == 403
    assert follower.put(subscription).json()["subscribed"]
    assert follower.put(subscription).json()["subscribed"]
    assert unsubscribed.put(subscription).json()["subscribed"]
    assert not unsubscribed.delete(subscription).json()["subscribed"]
    publication = {**draft(), "key": str(uuid4()), "source_post_id": post["id"]}

    with psycopg.connect(isolated_database) as db:
        db.execute("ALTER TABLE update_recipients ADD CHECK (member_id <> 'zhou')")
    failing = TestClient(app, raise_server_exceptions=False, cookies=organizer.cookies)
    assert failing.post("/api/activities", json=publication).status_code == 500
    assert follower.get(post_path).json()["activity_id"] is None
    assert follower.get(post_path).json()["subscribed"]
    assert updates(follower) == []
    with psycopg.connect(isolated_database) as db:
        db.execute("ALTER TABLE update_recipients DROP CONSTRAINT update_recipients_member_id_check")

    created = organizer.post("/api/activities", json=publication)
    assert created.status_code == 201
    activity_id = created.json()["id"]
    assert organizer.post("/api/activities", json=publication).json()["id"] == activity_id
    assert follower.put(subscription).status_code == 409
    assert not follower.get(post_path).json()["subscribed"]
    assert updates(unsubscribed) == []
    [notice] = follower.get("/api/inbox").json()["updates"]
    assert notice["kind"] == "publication" and notice["activity_id"] == activity_id
    path = "/api/activities/" + activity_id
    assert follower.get(path).json()["registration"] is None
    assert unsubscribed.put(f"/api/updates/{notice['id']}/read").status_code == 404
    assert follower.put(f"/api/updates/{notice['id']}/read").status_code == 200
    assert follower.put(path + "/registration").json()["registration"] == "joined"


def test_outcome_requires_an_eligible_organizer_and_preserves_private_access(clients, isolated_database):
    organizer, invited, outsider = clients
    accept_friend(organizer, invited, "zhou")
    _, path, _ = publish(organizer, visibility="invite_only", invitees=["zhou"])
    joined = invited.put(path + "/registration").json()
    outcome = {"status": "held", "summary": "Great turnout. 下次见！", "revision": joined["revision"]}
    assert organizer.put(path + "/outcome", json=outcome).status_code == 409
    assert invited.put(path + "/outcome", json=outcome).status_code == 403
    assert outsider.put(path + "/outcome", json=outcome).status_code == 404
    with psycopg.connect(isolated_database) as db:
        db.execute("UPDATE activities SET starts = now() - interval '1 hour' WHERE id = %s", (joined["id"],))
    assert invited.get(path).json()["outcome"] is None
    saved = organizer.put(path + "/outcome", json=outcome).json()
    assert saved["outcome"] == "held" and saved["outcome_summary"] == outcome["summary"]
    assert saved["revision"] == outcome["revision"] + 1
    assert organizer.put(path + "/outcome", json=outcome).json()["revision"] == saved["revision"]
    assert invited.get(path).json()["registration"] == "joined"
    assert invited.get("/api/activities?view=joined").json()[0]["outcome"] == "held"
    assert outsider.get(path).status_code == 404 and outsider.get("/api/inbox").json()["updates"] == []
    correction = {"status": "not_held", "summary": "The venue closed unexpectedly.", "revision": saved["revision"]}
    assert organizer.put(path + "/outcome", json=correction).json()["outcome"] == "not_held"
    assert organizer.put(path + "/outcome", json={**outcome, "summary": "Another summary."}).status_code == 409
    _, cancelled, _ = publish(organizer)
    assert organizer.post(cancelled + "/cancel").status_code == 200
    assert organizer.put(cancelled + "/outcome", json=outcome).status_code == 409

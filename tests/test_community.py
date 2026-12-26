from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import os
from threading import Barrier
from uuid import uuid4

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import sql
from psycopg.conninfo import make_conninfo

from api.main import DEMO_PASSWORDS, SESSION, app, digest
from api.setup import DEFAULT_DSN, initialize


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
            with psycopg.connect(dsn) as db:
                initialize(db)
            yield dsn
        finally:
            control.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))


@pytest.fixture
def clients(isolated_database):
    host = TestClient(app)
    zhou = TestClient(app)
    third = TestClient(app)
    assert host.post("/api/session", json={"account": "casey", "password": DEMO_PASSWORDS["casey"]}).status_code == 200
    assert zhou.post("/api/session", json={"account": "zhou", "password": DEMO_PASSWORDS["zhou"]}).status_code == 200
    token = "suite-only-" + uuid4().hex
    with psycopg.connect(isolated_database) as db:
        db.execute("INSERT INTO sessions (token_hash, member_id) VALUES (%s, 'lin')", (digest(token),))
    third.cookies.set(SESSION, token)
    return host, zhou, third


def draft(**changes):
    starts = (datetime.now(timezone.utc) + timedelta(days=4)).replace(second=0, microsecond=0)
    return {"title": "社区活动", "kind": "户外", "starts": starts.isoformat(), "place": "河滨公园",
            "capacity": 2, "note": "带水", **changes}


def publish(host, **changes):
    body = draft(**changes)
    key = str(uuid4())
    result = host.post("/api/activities", json={**body, "key": key})
    assert result.status_code == 201, result.text
    return body, "/api/activities/" + result.json()["id"], key


def updates(client):
    return client.get("/api/updates").json()


def test_publish_idempotency_and_discovery(clients):
    host, zhou, _ = clients
    body, path, key = publish(host)
    repeated = host.post("/api/activities", json={**body, "key": key})
    assert repeated.json()["id"] == path.rsplit("/", 1)[-1]
    bad_body = {**body, "title": " ", "key": str(uuid4())}
    assert host.post("/api/activities", json=bad_body).status_code == 422
    assert len(zhou.get("/api/activities?kind=户外").json()) == 1
    assert zhou.get("/api/activities?kind=运动").json() == []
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

    description = host.patch(path, json={**body, "note": "更新说明", "revision": old["revision"]}).json()
    assert description["notified"] == 0 and updates(zhou) == []
    revision = description["activity"]["revision"]
    later = (datetime.fromisoformat(body["starts"]) + timedelta(hours=2)).isoformat()
    edit = {**body, "starts": later, "place": "河滨公园西门", "revision": revision}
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
    attempt = server.patch(path, json={**body, "place": "新地点", "revision": revision, "confirm": True})
    assert attempt.status_code == 500
    assert host.get(path).json()["place"] == body["place"]
    assert zhou.get(path).json()["registration"] == "joined"
    assert updates(zhou) == []


def test_read_state_is_independent_for_two_recipients(clients):
    host, zhou, third = clients
    body, path, _ = publish(host)
    for participant in (zhou, third):
        assert participant.put(path + "/registration").status_code == 200
    revision = host.get(path).json()["revision"]
    edit = {**body, "place": "社区二楼", "revision": revision}
    assert host.patch(path, json=edit).json()["review"]["count"] == 2
    assert host.patch(path, json={**edit, "confirm": True}).json()["notified"] == 2
    [notice] = updates(zhou)
    assert zhou.put(f"/api/updates/{notice['id']}/read").status_code == 200
    assert updates(zhou)[0]["read_at"]
    assert updates(third)[0]["read_at"] is None

from uuid import uuid4

import psycopg
from fastapi.testclient import TestClient

from api.main import app
from test_community import accept_friend, account_payload, clients, isolated_database, publish, updates


def consent(revision=1, **fields):
    return {"auto_enroll": True, "schedule_revision": revision, "request_key": str(uuid4()), **fields}


def extra_account():
    client = TestClient(app)
    assert client.post("/api/accounts", json=account_payload("initial-participant")).status_code == 201
    return client


def test_waitlist_reconfirmation_is_revision_bound_and_oldest_eligible_wins(clients):
    host, zhou, lin = clients
    participant = extra_account()
    original, activity, _ = publish(host, capacity=1)
    registration = activity + "/registration"
    joined = participant.put(registration).json()
    assert joined["registration"] == "joined"
    first = zhou.put(registration, json=consent()).json()
    second = lin.put(registration, json=consent()).json()
    first_confirmation = activity + f"/waitlist/{first['waitlist_id']}/confirmation"
    second_confirmation = activity + f"/waitlist/{second['waitlist_id']}/confirmation"
    assert first["waitlist_id"] < second["waitlist_id"]
    assert lin.put(first_confirmation, json={"schedule_revision": 1}).status_code == 404
    assert zhou.get(activity + "/meet-up").status_code == 404
    assert zhou.get(activity + "/calendar.ics").status_code == 403
    assert host.get(activity).json()["waitlist_id"] is None

    map_change = {**original, "map_url": "https://www.google.com/maps?q=Court+4",
                  "revision": host.get(activity).json()["revision"], "confirm": True}
    assert host.patch(activity, json=map_change).json()["activity"]["schedule_revision"] == 1
    assert zhou.get("/api/inbox").json()["todo"] == []
    for place in ("Queens Court 2", "Queens Court 3"):
        change = {**map_change, "place": place, "revision": host.get(activity).json()["revision"]}
        preview = host.patch(activity, json={**change, "confirm": False}).json()["review"]
        assert preview["count"] == 1 and preview["waitlisted"] == 2
        assert host.patch(activity, json=change).json()["notified"] == 1
    assert zhou.get("/api/activities?view=waitlisted").json()[0]["waitlist_state"] == "confirm"
    assert [task["kind"] for task in zhou.get("/api/inbox").json()["todo"]] == ["waitlist_confirmation"]
    assert updates(zhou) == updates(lin) == []
    assert zhou.put(first_confirmation, json={"schedule_revision": 1}).status_code == 409
    assert zhou.put(registration, json=consent(3)).status_code == 409
    assert lin.put(second_confirmation, json={"schedule_revision": 2}).status_code == 409
    assert lin.put(second_confirmation, json={"schedule_revision": 3}).json()["waitlist_id"] == second["waitlist_id"]
    assert lin.get("/api/inbox").json()["todo"] == []

    withdrawal = registration + f"?registration_id={joined['registration_id']}"
    assert participant.delete(withdrawal).status_code == participant.delete(withdrawal).status_code == 200
    assert [notice["kind"] for notice in updates(lin)] == ["waitlist_promotion"]
    assert lin.get(activity + "/calendar.ics").status_code == 200
    assert zhou.get(activity).json()["waitlist_id"] == first["waitlist_id"]
    assert zhou.put(first_confirmation, json={"schedule_revision": 3}).json()["waitlist_state"] == "queued"
    assert lin.delete(registration).status_code == 200
    assert zhou.get(activity).json()["registration"] == "joined"
    assert [notice["kind"] for notice in updates(zhou)] == ["waitlist_promotion"]
    assert len(updates(lin)) == 1
    assert [notice["kind"] for notice in updates(participant)] == ["schedule"] * 3


def test_waitlist_consent_and_leave_retries_preserve_the_current_entry(clients):
    host, zhou, lin = clients
    _, activity, _ = publish(host, capacity=1)
    signup = activity + "/registration"
    assert zhou.put(signup).status_code == 200
    assert lin.put(signup).status_code == 409
    for invalid in (False, 1, "true"):
        assert lin.put(signup, json=consent(auto_enroll=invalid)).status_code == 422
    request = consent()
    first = lin.put(signup, json=request).json()
    assert lin.put(signup, json=request).json()["waitlist_id"] == first["waitlist_id"]
    leave = activity + f"/waitlist/{first['waitlist_id']}"
    assert lin.delete(leave).json()["waitlist_id"] is None
    assert lin.put(signup, json=request).json()["waitlist_id"] is None
    second = lin.put(signup, json=consent()).json()
    assert second["waitlist_id"] > first["waitlist_id"]
    assert lin.delete(leave).json()["waitlist_id"] == second["waitlist_id"]
    assert zhou.delete(signup).status_code == 200
    assert lin.delete(activity + f"/waitlist/{second['waitlist_id']}").json()["registration"] == "joined"
    assert len(updates(lin)) == 1


def test_private_cancelled_and_started_activity_boundaries(clients, isolated_database):
    host, zhou, lin = clients
    accept_friend(host, zhou, "zhou")
    _, private, _ = publish(host, visibility="invite_only", invitees=["zhou"])
    assert zhou.put(private + "/registration", json=consent()).status_code == 409
    assert lin.put(private + "/registration", json=consent()).status_code == 404
    assert zhou.put(private + "/registration").status_code == 200

    for close in ("cancel", "start"):
        _, activity, _ = publish(host, capacity=1)
        signup = activity + "/registration"
        assert zhou.put(signup).status_code == 200
        entry = lin.put(signup, json=consent()).json()["waitlist_id"]
        if close == "cancel":
            assert host.post(activity + "/cancel").status_code == 200
        else:
            with psycopg.connect(isolated_database) as db:
                db.execute("UPDATE activities SET starts = clock_timestamp() - interval '1 minute' WHERE id = %s",
                           (activity.rsplit("/", 1)[1],))
        path = activity + f"/waitlist/{entry}"
        assert lin.get(activity).json()["waitlist_state"] == "closed"
        assert lin.put(path + "/confirmation", json={"schedule_revision": 1}).status_code == 409
        assert lin.put(signup, json=consent()).status_code == 409
        assert zhou.delete(signup).status_code == 409
        assert not updates(lin)
        assert lin.delete(path).json()["waitlist_id"] is None
        assert lin.delete(path).status_code == 200

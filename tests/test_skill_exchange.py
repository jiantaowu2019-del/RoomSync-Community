from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import psycopg

from test_community import clients, isolated_database


def add_listing(client, county="us-ny-queens"):
    response = client.post("/api/skill-listings", json={
        "county_id": county, "teach": "Tennis fundamentals", "learn": "Watercolor",
        "description": "A short introductory exchange.",
    })
    assert response.status_code == 201, response.text
    return response.json()


def create_request(client, path, draft):
    response = client.post(path + "/requests", json=draft)
    assert response.status_code == 201, response.text
    return response.json()


def test_skill_exchange_roles_inbox_privacy_retries_and_moderation(clients, isolated_database):
    owner, requester, other = clients
    inbox = "/api/inbox"
    listings = "/api/skill-listings"
    exchanges = "/api/skill-requests"
    listing = add_listing(owner)
    nassau = add_listing(other, "us-ny-nassau")
    path = listings + "/" + listing["id"]
    baseline = other.get(inbox).json()
    assert [row["id"] for row in requester.get(listings + "?county_id=us-ny-queens").json()] == [listing["id"]]
    assert [row["id"] for row in requester.get(listings + "?county_id=us-ny-nassau").json()] == [nassau["id"]]
    draft = {"key": str(uuid4()), "note": "I can bring watercolor paper.\n\nSunday morning works for me."}
    assert owner.post(path + "/requests", json=draft).status_code == 403
    assert requester.post(path + "/requests", json={**draft, "note": " "}).status_code == 422
    original = create_request(requester, path, draft)
    private_url = exchanges + "/" + original["id"]
    read_notice = f"{inbox}/skill-exchanges/{original['id']}/read"
    assert owner.get(private_url).json()["note"] == draft["note"]
    assert original["status"] == "pending"
    assert original["id"] == create_request(requester, path, draft)["id"]
    assert requester.post(path + "/requests", json={**draft, "key": str(uuid4())}).status_code == 409
    assert other.get(path).json()["request"] is None
    assert "note" not in requester.get(path).json()["request"]
    assert "note" not in requester.get(exchanges).json()[0]
    assert other.get(exchanges).json() == []
    assert other.get(private_url).status_code == 404
    assert other.put(private_url + "/status", json={"status": "accepted"}).status_code == 404
    assert requester.put(private_url + "/status", json={"status": "accepted"}).status_code == 403
    assert owner.put(private_url + "/status", json={"status": "withdrawn"}).status_code == 403
    assert requester.put(read_notice).status_code == 404
    owner_todo = owner.get(inbox).json()
    assert owner_todo["counts"]["todo"] == 1
    [card] = owner_todo["todo"]
    assert (card["id"], card["kind"], card["title"], card["sender_id"]) == (original["id"], "skill_request", "Zhou", "zhou")
    assert card["proposal"] == draft["note"]
    assert card["listing"] == {key: listing[key] for key in ("teach", "learn", "description")}
    assert requester.get(inbox).json()["todo"] == []
    assert other.get(inbox).json() == baseline
    for _ in range(2):
        assert requester.put(private_url + "/status", json={"status": "withdrawn"}).json()["status"] == "withdrawn"
    assert owner.put(private_url + "/status", json={"status": "accepted"}).status_code == 409
    assert create_request(requester, path, draft)["status"] == "withdrawn"
    assert owner.get(inbox).json()["counts"]["todo"] == 0
    assert requester.get(inbox).json()["updates"] == []

    for status in ("declined", "accepted"):
        exchange = create_request(requester, path, {**draft, "key": str(uuid4())})
        url = exchanges + "/" + exchange["id"]
        assert exchange["status"] == "pending"
        for _ in range(2):
            assert owner.put(url + "/status", json={"status": status}).json()["status"] == status
        assert requester.put(url + "/status", json={"status": "withdrawn"}).status_code == 409
        assert requester.get(url).json()["status"] == status
        assert owner.get(inbox).json()["counts"]["todo"] == 0
        updates = requester.get(inbox).json()
        [notice] = [row for row in updates["updates"] if row["id"] == exchange["id"]]
        assert notice["kind"] == "skill_response" and notice["status"] == status and not notice["read_at"]
        read_url = f"{inbox}/skill-exchanges/{exchange['id']}/read"
        assert owner.put(read_url).status_code == 404
        assert other.put(read_url).status_code == 404
        marked = requester.put(read_url).json()["read_at"]
        assert requester.put(read_url).json()["read_at"] == marked
        assert requester.get(inbox).json()["counts"]["unread"] == 0
        assert other.get(inbox).json() == baseline

    assert requester.put(path + "/availability", json={"closed": True}).status_code == 403
    assert owner.put(path + "/availability", json={"closed": True}).json()["closed"]
    assert owner.get(listings + "?mine=true").json()[0]["closed"]
    assert requester.get(listings + "?county_id=us-ny-queens").json() == []
    assert owner.put(path + "/availability", json={"closed": False}).json()["closed"] is False
    assert other.post(path + "/requests", json={**draft, "note": " "}).status_code == 422

    with psycopg.connect(isolated_database) as db:
        db.execute("INSERT INTO community_reviewers (member_id) VALUES ('lin')")
    target = {"post_id": listing["id"]}
    report = requester.post("/api/reports", json={**target, "reason": "other", "note": "Listing report."}).json()
    assert report["post_kind"] == "skill"
    assert requester.post("/api/reports", json={**target, "reason": "other"}).json()["id"] == report["id"]
    assert owner.get("/api/reports").json()["reports"] == []
    [review] = other.get("/api/moderation/reports").json()
    assert review["teach"] == listing["teach"] and "Sunday morning works for me." not in str(review)
    pending = create_request(other, path, {"key": str(uuid4()), "note": "A third member's private proposal."})
    assert other.post("/api/moderation/decisions", json={
        **target, "action": "hide", "reason": "Temporary listing review.",
    }).status_code == 201
    for account in (owner, requester, other):
        assert account.get(path).status_code == 404
        assert account.get("/api/local-posts/" + listing["id"]).status_code == 404
    hidden_request = requester.get(url).json()
    assert hidden_request["listing_id"] is None and hidden_request["teach"] is None
    assert hidden_request["note"] == draft["note"]
    assert other.get(url).status_code == 404 and other.get(inbox).json() == baseline
    [hidden_card] = owner.get(inbox).json()["todo"]
    assert hidden_card["listing"] is None and hidden_card["proposal"] == pending["note"]
    assert requester.get(inbox).json()["todo"] == []
    assert other.post("/api/moderation/decisions", json={
        **target, "action": "restore", "reason": "Listing review complete.",
    }).status_code == 201
    assert requester.get(path).json()["request"]["status"] == "accepted"
    [restored_card] = owner.get(inbox).json()["todo"]
    assert restored_card["listing"] == card["listing"]
    with psycopg.connect(isolated_database) as db:
        assert db.execute("""
            SELECT status, count(*) FROM skill_exchange_requests GROUP BY status ORDER BY status
        """).fetchall() == [("accepted", 1), ("declined", 1), ("pending", 1), ("withdrawn", 1)]


def test_simultaneous_skill_requests_and_conflicting_decisions(clients, isolated_database):
    owner, requester, other = clients
    listing = add_listing(owner)
    path = f"/api/skill-listings/{listing['id']}/requests"
    key = str(uuid4())
    barrier = Barrier(2)

    def send():
        barrier.wait()
        return requester.post(path, json={"key": key, "note": "A single exchange."})

    with ThreadPoolExecutor(2) as pool:
        left, right = [future.result() for future in (pool.submit(send), pool.submit(send))]
    assert left.status_code == right.status_code == 201
    assert left.json()["id"] == right.json()["id"]
    request_id = left.json()["id"]
    assert owner.get("/api/inbox").json()["counts"]["todo"] == 1
    path = f"/api/skill-requests/{request_id}/status"
    barrier = Barrier(2)

    def decide(status):
        barrier.wait()
        return owner.put(path, json={"status": status})

    with ThreadPoolExecutor(2) as pool:
        decisions = [future.result() for future in (pool.submit(decide, "accepted"), pool.submit(decide, "declined"))]
    assert sorted(row.status_code for row in decisions) == [200, 409]
    [notice] = requester.get("/api/inbox").json()["updates"]
    assert notice["id"] == request_id
    assert other.get("/api/inbox").json()["updates"] == []
    with psycopg.connect(isolated_database) as db:
        assert db.execute("SELECT id, status FROM skill_exchange_requests").fetchall() == [(request_id, notice["status"])]

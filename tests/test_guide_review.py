from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import psycopg
from fastapi.testclient import TestClient

from api.main import app
from test_community import clients, isolated_database, reviewer_account


GUIDE = "/api/local-guide"
SUBMISSIONS = GUIDE + "/submissions"
REVIEW = "/api/moderation/venue-submissions"
REPORT_QUEUE = "/api/moderation/reports"
DECISIONS = "/api/moderation/decisions"


def proposal(**changes):
    return {
        "name": "Harbor Test Courts & Gym", "county_id": "us-ny-queens", "neighborhood": "Queens Fixture",
        "street_address": "9000 Imaginary Court #2", "postal_code": "00001",
        "sport": "basketball", "setting": "indoor", "evidence_url": "https://parks.example/harbor-courts",
        **changes,
    }


def submit(member, **changes):
    response = member.post(SUBMISSIONS, json=proposal(**changes))
    assert response.status_code == 201, response.text
    return response.json()


def decide_venue(reviewer, row, action="approve", reason=""):
    return reviewer.post(REVIEW + "/" + row["id"] + "/decision",
                         json={"revision": row["revision"], "action": action, "reason": reason})


def test_pending_venue_is_private_and_approval_publishes_once(clients, isolated_database):
    owner, member, bystander = clients
    reviewer = reviewer_account(isolated_database)
    for link in ("javascript:alert(1)", "http://parks.example", "https://member@parks.example/path",
                 "https://127.0.0.1", "https://parks.example\\unsafe", "https://parks.example:3000"):
        assert owner.post(SUBMISSIONS, json=proposal(evidence_url=link)).status_code == 422
    row = submit(owner)
    path = GUIDE + "/venues/" + row["id"]
    address = "9000 Imaginary Court #2, Queens Fixture, NY 00001"
    assert row["address"] == address
    url = urlsplit(row["map_url"])
    assert (url.scheme, url.netloc, url.path) == ("https", "www.google.com", "/maps/search/")
    assert parse_qs(url.query) == {"api": ["1"], "query": [row["name"] + ", " + address]}
    assert "%23" in url.query and "%26" in url.query
    assert owner.get(SUBMISSIONS).json()[0]["status"] == "pending"
    assert member.get(SUBMISSIONS + "/" + row["id"]).status_code == 404
    assert bystander.get(REVIEW).status_code == 403
    assert decide_venue(member, row).status_code == 403
    for account in (owner, member, bystander, reviewer):
        assert account.get(path).status_code == 404
        assert account.put(path + "/save").status_code == 404
        assert not any(venue["id"] == row["id"] for venue in account.get(GUIDE + "/venues").json())
    pending = reviewer.get(REVIEW).json()
    assert [(entry["name"], entry["address"], entry["county_name"], entry["evidence_url"]) for entry in pending] == [
        (row["name"], address, "Queens County", "https://parks.example/harbor-courts"),
    ]

    # Force the durable review write to fail after the venue insert, then retry through the API.
    with psycopg.connect(isolated_database) as db:
        db.execute("ALTER TABLE guide_submission_decisions ADD CONSTRAINT force_review_failure CHECK (false) NOT VALID")
    broken = TestClient(app, raise_server_exceptions=False)
    broken.cookies.update(reviewer.cookies)
    assert decide_venue(broken, row).status_code == 500
    assert owner.get(SUBMISSIONS + "/" + row["id"]).json()["status"] == "pending"
    assert owner.get(path).status_code == 404
    with psycopg.connect(isolated_database) as db:
        db.execute("ALTER TABLE guide_submission_decisions DROP CONSTRAINT force_review_failure")
    approved = decide_venue(reviewer, row)
    assert approved.status_code == 200, approved.text
    assert decide_venue(reviewer, row).json() == approved.json()
    assert owner.get(SUBMISSIONS + "/" + row["id"]).json()["published_venue_id"] == row["id"]
    venue = member.get(path).json()
    assert venue["address"] == address and venue["map_url"] == row["map_url"]
    assert "evidence_url" not in venue and "submitter_id" not in venue
    with psycopg.connect(isolated_database) as db:
        assert db.execute("SELECT count(*) FROM guide_venues WHERE id = %s", (row["id"],)).fetchone() == (1,)
        assert db.execute("SELECT count(*) FROM guide_submission_decisions").fetchone() == (1,)


def test_residential_proposal_can_be_returned_and_only_owner_can_resubmit(clients, isolated_database):
    owner, member, _ = clients
    reviewer = reviewer_account(isolated_database)
    payload = proposal(name="Imaginary Residences Gym", street_address="9999 Fictional Apartment Lane",
                       evidence_url="https://residences.example/resident-amenities", description="Claimed to offer public drop-in basketball.")
    row = owner.post(SUBMISSIONS, json=payload).json()
    assert reviewer.get(REVIEW).json()[0]["evidence_url"] == payload["evidence_url"]
    reason = "The submitted evidence describes access for residents only."
    path = SUBMISSIONS + "/" + row["id"]
    assert decide_venue(reviewer, row, "return").status_code == 422
    assert decide_venue(reviewer, row, "return", reason).json()["status"] == "returned"
    assert owner.get(path).json()["feedback"] == reason
    assert member.get(path).status_code == 404
    assert member.put(path, json={**payload, "revision": 1}).status_code == 404
    assert member.get(GUIDE + "/venues/" + row["id"]).status_code == 404
    revised = owner.put(path, json={**payload, "revision": 1, "name": "Corrected Public Test Gym",
                                   "evidence_url": "https://parks.example/public-gym"})
    assert revised.json()["revision"] == 2 and revised.json()["status"] == "pending"
    assert decide_venue(reviewer, row).status_code == 409
    assert reviewer.get(REVIEW).json()[0]["evidence_url"] == "https://parks.example/public-gym"


def test_guide_reports_hide_exact_targets_and_keep_saves_and_history(clients, isolated_database):
    owner, reporter, bystander = clients
    reviewer = reviewer_account(isolated_database)
    row = submit(owner)
    assert decide_venue(reviewer, row).status_code == 200
    venue_id = row["id"]
    path = GUIDE + "/venues/" + venue_id
    key = str(uuid4())
    draft = {"topic": "access", "visit_date": "2025-04-14", "body": "Use the synthetic north gate.", "request_key": key}
    first = owner.post(path + "/notes", json=draft).json()
    sibling = bystander.post(path + "/notes", json={**draft, "body": "The other court is open today."}).json()
    assert owner.put(path + "/save").status_code == 200
    assert bystander.put(path + "/save").status_code == 200
    report = {"venue_id": venue_id, "note_id": first["id"], "reason": "misleading", "note": "Synthetic review context."}
    assert reporter.post("/api/reports", json={**report, "venue_id": "astoria-river"}).status_code == 404
    assert reporter.post("/api/reports", json={**report, "reason": "non_public"}).status_code == 422
    receipt = reporter.post("/api/reports", json=report)
    assert receipt.status_code == 201, receipt.text
    assert reporter.post("/api/reports", json=report).json() == receipt.json()
    assert owner.get("/api/reports").json()["reports"] == []
    assert bystander.get(REPORT_QUEUE).status_code == 403
    move = {"venue_id": venue_id, "note_id": first["id"], "action": "hide", "reason": "Incorrect access information."}
    assert reporter.post(DECISIONS, json=move).status_code == 403
    assert reviewer.post(DECISIONS, json=move).status_code == 201
    for member in (owner, reporter, bystander):
        visible = member.get(path).json()
        assert visible["notes"] == [sibling] and visible["note_count"] == 1
        assert [entry["note_count"] for entry in member.get(GUIDE + "/venues").json()] == [1]
    assert owner.post(path + "/notes", json=draft).status_code == 404
    venue_report = {"venue_id": venue_id, "reason": "wrong_location", "note": "Entry address is incorrect."}
    second = reporter.post("/api/reports", json=venue_report)
    assert second.status_code == 201 and second.json()["id"] != receipt.json()["id"]
    assert bystander.post("/api/reports", json={**venue_report, "reason": "non_public"}).status_code == 201
    decision = {"venue_id": venue_id, "action": "hide", "reason": "Confirm a corrected public address."}
    assert reviewer.post(DECISIONS, json=decision).status_code == 201
    for member in (owner, reporter, bystander, reviewer):
        assert member.get(path).json() == {"detail": "Venue not found."}
        assert member.get(GUIDE + "/saved").json() == []
        assert member.get(GUIDE + "/venues").json() == []
        assert member.post(path + "/notes", json=draft).status_code == 404
    groups = reviewer.get(REPORT_QUEUE).json()
    assert {entry["note_id"] for entry in groups} == {None, first["id"]}
    assert all(entry["evidence_url"] == row["evidence_url"] and entry["hidden"] for entry in groups)
    assert {report["reporter"] for group in groups for report in group["reports"]} == {"Zhou", "Lin"}
    assert reporter.get("/api/reports").json()["reports"][0]["status"] == "reviewed"
    assert reviewer.post(DECISIONS, json={**decision, "action": "restore"}).status_code == 201
    assert owner.get(GUIDE + "/saved").json()[0]["id"] == venue_id
    assert bystander.get(path).json()["notes"] == [sibling]
    assert reviewer.post(DECISIONS, json={**move, "action": "restore"}).status_code == 201
    sibling_report = reporter.post("/api/reports", json={**report, "note_id": sibling["id"]})
    assert sibling_report.status_code == 201
    assert reviewer.post(DECISIONS, json={**move, "note_id": sibling["id"], "action": "dismiss"}).status_code == 201
    assert {note["id"] for note in owner.get(path).json()["notes"]} == {first["id"], sibling["id"]}

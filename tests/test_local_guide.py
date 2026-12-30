from uuid import uuid4

import psycopg
from fastapi.testclient import TestClient

from api.main import app
from api.setup import DEMO_PASSWORDS, initialize, seed_guide_venues
from test_community import clients, isolated_database


GUIDE = "/api/local-guide"
HALL = GUIDE + "/venues/queens-shuttle"
OTHER = GUIDE + "/venues/astoria-river"


def test_sample_catalog_is_opt_in_and_saves_are_private(clients, isolated_database):
    casey, zhou, _ = clients
    assert casey.get(GUIDE + "/venues").json() == []
    assert casey.get(HALL).status_code == 404
    with psycopg.connect(isolated_database) as db:
        seed_guide_venues(db)
        seed_guide_venues(db)
    fixtures = casey.get(GUIDE + "/venues").json()
    assert len(fixtures) == 7 and all(venue["is_sample"] for venue in fixtures)
    assert {venue["county_id"] for venue in fixtures} == {"us-ny-queens", "us-ny-kings", "us-ny-nassau"}
    anonymous = TestClient(app)
    for url in (GUIDE + "/venues", GUIDE + "/saved", HALL):
        assert anonymous.get(url).status_code == 401
    assert anonymous.put(HALL + "/save").status_code == 401
    assert anonymous.delete(HALL + "/save").status_code == 401
    assert casey.put(GUIDE + "/venues/missing/save").status_code == 404
    assert casey.put(HALL + "/save").json() == casey.put(HALL + "/save").json() == {"saved": True}
    assert [venue["id"] for venue in casey.get(GUIDE + "/saved").json()] == ["queens-shuttle"]
    assert zhou.get(GUIDE + "/saved?member_id=casey").json() == []
    after = zhou.get(GUIDE + "/venues")
    assert after.headers["Cache-Control"] == "no-store"
    assert after.json() == fixtures
    assert not zhou.get(HALL).json()["saved"]
    assert zhou.put(HALL + "/save").json() == {"saved": True}
    assert casey.delete(HALL + "/save").json() == casey.delete(HALL + "/save").json() == {"saved": False}
    assert not casey.get(HALL).json()["saved"]
    assert zhou.delete("/api/session").status_code == 200
    assert zhou.post("/api/session", json={"account": "zhou", "password": DEMO_PASSWORDS["zhou"]}).status_code == 200
    assert zhou.get(HALL).json()["saved"]
    assert [venue["id"] for venue in zhou.get(GUIDE + "/saved").json()] == ["queens-shuttle"]


def test_notes_preserve_calendar_date_and_text_with_the_session_author(clients, isolated_database):
    casey, zhou, _ = clients
    with psycopg.connect(isolated_database) as db:
        seed_guide_venues(db)
    note = {"topic": "access", "visit_date": "2025-03-08", "body": "  <strong>Use the east entrance.</strong>\nSecond line.  ",
            "request_key": str(uuid4())}
    assert TestClient(app).post(HALL + "/notes", json=note).status_code == 401
    for spoof in ({"author_id": "zhou"}, {"author": "Zhou"}, {"venue_id": "astoria-river"}):
        assert casey.post(HALL + "/notes", json={**note, **spoof}).status_code == 422
    invalid_inputs = ({"body": "            "}, {"body": "a" * 281}, {"body": "A valid length with\x00 an invalid character"},
                      {"visit_date": "2025-02-30"}, {"visit_date": "2099-03-08"},
                      {"visit_date": "2025-03-08T00:00:00Z"}, {"topic": "invalid"})
    for change in invalid_inputs:
        assert casey.post(HALL + "/notes", json={**note, **change}).status_code == 422
    assert casey.post(GUIDE + "/venues/missing/notes", json=note).status_code == 404
    assert casey.get(HALL).json()["notes"] == []
    posted = casey.post(HALL + "/notes?author_id=zhou", json=note)
    assert posted.status_code == 201
    saved_note = posted.json()
    assert saved_note == {"id": saved_note["id"], "topic": "access", "visit_date": "2025-03-08",
                          "body": note["body"], "author": "Casey"}
    assert casey.post(HALL + "/notes", json=note).json() == saved_note
    assert casey.post(HALL + "/notes", json={**note, "body": "Another valid note body."}).status_code == 409
    newer = zhou.post(HALL + "/notes", json={**note, "visit_date": "2025-01-01"}).json()
    assert newer["author"] == "Zhou"
    assert zhou.get(HALL).json()["notes"] == [newer, saved_note]
    assert casey.get(HALL).json()["note_count"] == 2
    assert zhou.get(OTHER).json()["notes"] == []
    with psycopg.connect(isolated_database) as db:
        initialize(db, fixtures=True)
    assert zhou.get(HALL).json()["notes"] == [newer, saved_note]

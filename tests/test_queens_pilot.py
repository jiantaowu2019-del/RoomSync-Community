import psycopg
import pytest

from api.setup import initialize, seed_guide_venues, seed_queens_pilot
from test_community import clients, isolated_database, reviewer_account


def test_pilot_seed_preserves_saves_and_moderation(clients, isolated_database):
    owner, reporter, _ = clients
    reviewer = reviewer_account(isolated_database)
    with psycopg.connect(isolated_database) as db:
        seed_queens_pilot(db)
        with pytest.raises(ValueError, match="separate database"):
            seed_guide_venues(db)
    catalog = owner.get("/api/local-guide/venues").json()
    assert {venue["id"] for venue in catalog} == {
        "pilot-astoria-tennis", "pilot-cunningham-tennis", "pilot-kissena-basketball",
    }
    assert all(venue["county_id"] == "us-ny-queens" and not venue["is_sample"] for venue in catalog)
    assert all(venue["note_count"] == 0 and venue["public_source_url"].startswith("https://nycgovparks.org/")
               for venue in catalog)
    venue_id = "pilot-kissena-basketball"
    detail = "/api/local-guide/venues/" + venue_id
    assert owner.put(detail + "/save").status_code == 200
    assert reporter.post("/api/reports", json={"venue_id": venue_id, "reason": "wrong_location"}).status_code == 201
    decision = {"venue_id": venue_id, "action": "hide", "reason": "Synthetic pilot moderation test."}
    assert reviewer.post("/api/moderation/decisions", json=decision).status_code == 201
    assert reviewer.get("/api/moderation/reports").json()[0]["evidence_url"].startswith("https://nycgovparks.org/")
    with psycopg.connect(isolated_database) as db:
        seed_queens_pilot(db)
    assert owner.get(detail).status_code == 404
    assert owner.get("/api/local-guide/saved").json() == []
    assert reviewer.post("/api/moderation/decisions", json={**decision, "action": "restore"}).status_code == 201
    assert owner.get("/api/local-guide/saved").json()[0]["id"] == venue_id


def test_pilot_seed_refuses_fictional_catalog(isolated_database):
    with psycopg.connect(isolated_database) as db:
        initialize(db)
        seed_guide_venues(db)
        with pytest.raises(ValueError, match="separate database"):
            seed_queens_pilot(db)
        assert db.execute("SELECT count(*) FROM guide_venues WHERE public_source_url IS NOT NULL").fetchone() == (0,)

import re
from datetime import date
from typing import Literal
from urllib.parse import urlencode
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator


class GuideNote(BaseModel):
    model_config = ConfigDict(extra="forbid")
    topic: Literal["access", "cost", "conditions", "other"]
    visit_date: date
    body: str = Field(max_length=280)
    request_key: UUID | None = None

    @field_validator("visit_date", mode="before")
    @classmethod
    def calendar_date(cls, value):
        if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
            raise ValueError("Choose a calendar date for the visit.")
        return value

    @field_validator("body")
    @classmethod
    def note_length(cls, value):
        if "\x00" in value or len(value.strip()) < 12:
            raise ValueError("Write at least 12 characters about your visit.")
        return value


VENUES = """
    SELECT v.id, v.county_id, v.name, v.neighborhood, v.sport, v.setting, v.description, v.cost,
           v.booking, v.entrance, v.facilities, v.is_sample, v.address, v.public_source_url,
           c.name AS county_name, s.member_id IS NOT NULL AS saved,
           (SELECT count(*)::int FROM guide_notes n WHERE n.venue_id = v.id AND NOT n.moderation_hidden) AS note_count
    FROM guide_venues v JOIN counties c ON c.id = v.county_id
    LEFT JOIN guide_saves s ON s.venue_id = v.id AND s.member_id = %s
"""
NOTES = """
    SELECT n.id, n.topic, n.visit_date, n.body, m.name AS author
    FROM guide_notes n JOIN members m ON m.id = n.author_id
"""


def lookup_url(name, address):
    if address:
        return "https://www.google.com/maps/search/?" + urlencode({"api": 1, "query": f"{name}, {address}"})
    return None


def list_venues(db, member_id, saved_only=False):
    if saved_only:
        return db.execute(VENUES + " WHERE NOT v.moderation_hidden AND s.member_id IS NOT NULL ORDER BY s.saved_at DESC, v.id",
                          (member_id,)).fetchall()
    return db.execute(VENUES + " WHERE NOT v.moderation_hidden ORDER BY v.name, v.id", (member_id,)).fetchall()


def venue_detail(db, member_id, venue_id):
    require_venue(db, venue_id)
    venue = db.execute(VENUES + " WHERE v.id = %s", (member_id, venue_id)).fetchone()
    notes = db.execute(NOTES + " WHERE n.venue_id = %s AND NOT n.moderation_hidden ORDER BY n.posted_at DESC, n.id DESC",
                       (venue_id,)).fetchall()
    return {**venue, "note_count": len(notes), "notes": notes, "map_url": lookup_url(venue["name"], venue["address"])}


def require_venue(db, venue_id):
    if not db.execute("SELECT 1 FROM guide_venues WHERE id = %s AND NOT moderation_hidden FOR SHARE", (venue_id,)).fetchone():
        raise HTTPException(404, "Venue not found.")


def change_save(db, member_id, venue_id, saved):
    require_venue(db, venue_id)
    if saved:
        db.execute("""
            INSERT INTO guide_saves (member_id, venue_id) VALUES (%s, %s) ON CONFLICT DO NOTHING
        """, (member_id, venue_id))
    else:
        db.execute("DELETE FROM guide_saves WHERE member_id = %s AND venue_id = %s", (member_id, venue_id))
    return {"saved": saved}


def post_note(db, member_id, venue_id, body):
    require_venue(db, venue_id)
    today = db.execute("""
        SELECT (clock_timestamp() AT TIME ZONE 'America/New_York')::date AS today
    """).fetchone()["today"]
    if body.visit_date > today:
        raise HTTPException(422, "Choose a visit date on or before today.")
    entry = db.execute("""
        INSERT INTO guide_notes (venue_id, author_id, topic, visit_date, body, request_key)
        VALUES (%s, %s, %s, %s, %s, %s)
        ON CONFLICT (venue_id, author_id, request_key) DO NOTHING RETURNING id
    """, (venue_id, member_id, body.topic, body.visit_date, body.body, body.request_key)).fetchone()
    if entry:
        return db.execute(NOTES + " WHERE n.id = %s", (entry["id"],)).fetchone()
    previous = db.execute(NOTES + " WHERE n.venue_id = %s AND n.author_id = %s AND n.request_key = %s AND NOT n.moderation_hidden",
                          (venue_id, member_id, body.request_key)).fetchone()
    if not previous:
        raise HTTPException(404, "Note not found.")
    if (previous["topic"], previous["visit_date"], previous["body"]) != (body.topic, body.visit_date, body.body):
        raise HTTPException(409, "This submission was already used for another note.")
    return previous

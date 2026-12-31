from typing import Literal
from uuid import UUID, uuid4

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from .discussion import validate_content
from .local_posts import lock_post


class ListingDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    county_id: str = Field(min_length=1, max_length=80)
    teach: str = Field(max_length=160)
    learn: str = Field(max_length=160)
    description: str = Field(max_length=600)


class ListingAvailability(BaseModel):
    model_config = ConfigDict(extra="forbid")
    closed: bool = Field(strict=True)


class RequestDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: UUID
    note: str = Field(max_length=300)


class RequestDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["accepted", "declined", "withdrawn"]


LISTINGS = """
    SELECT p.id, p.body AS description, p.author_id = %s AS is_owner, m.name AS owner,
           l.teach, l.learn, l.closed_at IS NOT NULL AS closed,
           p.county_id, c.state_id, c.name || ', ' || s.name AS region_name, p.created_at
    FROM skill_listings l JOIN local_posts p ON p.id = l.post_id
    JOIN members m ON m.id = p.author_id JOIN counties c ON c.id = p.county_id
    JOIN states s ON s.id = c.state_id
    WHERE NOT p.moderation_hidden AND p.withdrawn_at IS NULL
"""

VISIBLE_LISTING = "NOT p.moderation_hidden AND p.withdrawn_at IS NULL"
REQUEST_JOINS = """
    FROM skill_exchange_requests r
    JOIN skill_listings l ON l.post_id = r.listing_id
    JOIN local_posts p ON p.id = l.post_id
    JOIN members requester ON requester.id = r.requester_id
    JOIN members owner ON owner.id = p.author_id
"""
REQUEST_SUMMARY = f"""
    SELECT r.id, CASE WHEN {VISIBLE_LISTING} THEN r.listing_id END AS listing_id,
           CASE WHEN {VISIBLE_LISTING} THEN l.teach END AS teach,
           CASE WHEN {VISIBLE_LISTING} THEN l.learn END AS learn,
           r.status, r.created_at, r.resolved_at, requester.name AS requester, owner.name AS owner,
           p.author_id = v.id AS is_owner
"""
PARTICIPANT = "(p.author_id = v.id OR r.requester_id = v.id)"


def list_listings(db, member_id, region_clause, region_args):
    return db.execute(LISTINGS + " AND l.closed_at IS NULL" + region_clause + " ORDER BY p.created_at DESC, p.id",
                      (member_id, *region_args)).fetchall()


def list_owned_listings(db, member_id):
    return db.execute(LISTINGS + " AND p.author_id = %s ORDER BY p.created_at DESC, p.id",
                      (member_id, member_id)).fetchall()


def get_listing(db, member_id, listing_id):
    listing = db.execute(LISTINGS + " AND p.id = %s", (member_id, listing_id)).fetchone()
    if listing is None:
        raise HTTPException(404, "Skill listing not found.")
    listing["request"] = db.execute("""
        SELECT id, status FROM skill_exchange_requests WHERE listing_id = %s AND requester_id = %s
        ORDER BY created_at DESC, id DESC LIMIT 1
    """, (listing_id, member_id)).fetchone()
    return listing


def create_listing(db, member_id, draft):
    validate_content(draft.teach, 160)
    validate_content(draft.learn, 160)
    validate_content(draft.description, 600)
    listing_id = uuid4().hex
    db.execute("""
        INSERT INTO local_posts (id, author_id, county_id, body, post_kind) VALUES (%s, %s, %s, %s, 'skill')
    """, (listing_id, member_id, draft.county_id, draft.description))
    db.execute("INSERT INTO skill_listings (post_id, teach, learn) VALUES (%s, %s, %s)",
               (listing_id, draft.teach, draft.learn))
    return get_listing(db, member_id, listing_id)


def lock_listing(db, listing_id):
    post = lock_post(db, listing_id)
    if post["post_kind"] != "skill" or post["moderation_hidden"] or post["withdrawn_at"]:
        raise HTTPException(404, "Skill listing not found.")
    return post


def set_listing_availability(db, member_id, listing_id, closed):
    post = lock_listing(db, listing_id)
    if post["author_id"] != member_id:
        raise HTTPException(403, "Only the listing owner can change its availability.")
    db.execute("""
        UPDATE skill_listings SET closed_at = CASE WHEN %s THEN coalesce(closed_at, clock_timestamp()) END
        WHERE post_id = %s
    """, (closed, listing_id))
    return get_listing(db, member_id, listing_id)


def get_request(db, member_id, request_id):
    row = db.execute(REQUEST_SUMMARY + ", r.note " + REQUEST_JOINS
                     + " CROSS JOIN (SELECT %s::text AS id) v WHERE r.id = %s AND " + PARTICIPANT,
                     (member_id, request_id)).fetchone()
    if row is None:
        raise HTTPException(404, "Exchange request not found.")
    return row


def list_requests(db, member_id):
    return db.execute(REQUEST_SUMMARY + REQUEST_JOINS + " CROSS JOIN (SELECT %s::text AS id) v WHERE "
                      + PARTICIPANT + " ORDER BY r.created_at DESC, r.id", (member_id,)).fetchall()


def create_request(db, member_id, listing_id, draft):
    # The listing lock serializes new requests and public availability changes.
    existing = db.execute("""
        SELECT id FROM skill_exchange_requests WHERE listing_id = %s AND requester_id = %s AND request_key = %s
    """, (listing_id, member_id, draft.key)).fetchone()
    if existing:
        return get_request(db, member_id, existing["id"])
    post = lock_listing(db, listing_id)
    if post["author_id"] == member_id:
        raise HTTPException(403, "You own this skill listing.")
    validate_content(draft.note, 300)
    current = db.execute("""
        SELECT id, request_key FROM skill_exchange_requests
        WHERE listing_id = %s AND requester_id = %s AND (request_key = %s OR status IN ('pending', 'accepted'))
        ORDER BY (request_key = %s) DESC LIMIT 1
    """, (listing_id, member_id, draft.key, draft.key)).fetchone()
    if current:
        if current["request_key"] == draft.key:
            return get_request(db, member_id, current["id"])
        raise HTTPException(409, "You already have a current request for this listing. Open My exchanges to review it.")
    if db.execute("SELECT closed_at FROM skill_listings WHERE post_id = %s", (listing_id,)).fetchone()["closed_at"]:
        raise HTTPException(409, "This listing is closed to new requests.")
    request_id = uuid4().hex
    db.execute("""
        INSERT INTO skill_exchange_requests (id, listing_id, requester_id, request_key, note)
        VALUES (%s, %s, %s, %s, %s)
    """, (request_id, listing_id, member_id, draft.key, draft.note))
    return get_request(db, member_id, request_id)


def decide_request(db, member_id, request_id, status):
    row = db.execute("SELECT r.status, p.author_id = v.id AS is_owner " + REQUEST_JOINS + """
        CROSS JOIN (SELECT %s::text AS id) v WHERE r.id = %s AND
    """ + PARTICIPANT + " FOR UPDATE OF r", (member_id, request_id)).fetchone()
    if row is None:
        raise HTTPException(404, "Exchange request not found.")
    if row["is_owner"] == (status == "withdrawn"):
        raise HTTPException(403, "This request action belongs to the other member.")
    if row["status"] != status:
        if row["status"] != "pending":
            raise HTTPException(409, "This exchange request has already been resolved.")
        db.execute("UPDATE skill_exchange_requests SET status = %s, resolved_at = clock_timestamp() WHERE id = %s",
                   (status, request_id))
    return get_request(db, member_id, request_id)


def read_notice(db, member_id, request_id):
    row = db.execute("""
        UPDATE skill_exchange_requests SET notice_read_at = coalesce(notice_read_at, clock_timestamp())
        WHERE id = %s AND requester_id = %s AND status IN ('accepted', 'declined')
        RETURNING notice_read_at AS read_at
    """, (request_id, member_id)).fetchone()
    if row is None:
        raise HTTPException(404, "Inbox update not found.")
    return row

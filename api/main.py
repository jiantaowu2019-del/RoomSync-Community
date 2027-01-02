import os
import secrets
from asyncio import Semaphore
from contextlib import asynccontextmanager, contextmanager, nullcontext
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID, uuid4

import psycopg
from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response
from fastapi.concurrency import contextmanager_in_threadpool
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

from . import activity_billing, guide_submissions, local_guide, skill_exchange
from .accounts import (AccountDraft, AccountInvitationDraft, InvitationLookup, Login, create_account,
                       digest, find_invitation, issue_invitation, verify_password)
from .attendance import activity_calendar, configured_ledger_origin, https_map_url
from .discussion import validate_content, withdraw_content
from .friends import find_member, friend_requests, respond_to_friend_request, send_friend_request, validate_invitees
from .local_posts import POSTS, clear_accepted_reply, lock_post, post_view
from .meetup import MEETUP_TODAY, MeetupDraft, meetup_access, meetup_view, reset_arrivals
from .moderation import DecisionDraft, ReportDraft, decide, file_report, is_reviewer, own_reports, queue, require_reviewer
from .setup import DEFAULT_DSN
from .venue_photo import read_venue_photo, venue_jpeg
from .waitlist import ScheduleConfirmation, WaitlistConsent, promote_eligible

@asynccontextmanager
async def lifespan(app):
    # Keep contending HTTP requests in the app until a database connection is available.
    yield {"database_slots": Semaphore(8)}


app = FastAPI(title="RoomSync Community", lifespan=lifespan)
SESSION = "roomsync_community_session"
ActivityKind = Literal["sports", "board_games", "outdoors", "food", "other"]


class Draft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=55)
    kind: ActivityKind
    starts: AwareDatetime
    place: str = Field(min_length=1, max_length=100)
    map_url: str | None = Field(default=None, max_length=2048)
    county_id: str | None = Field(default=None, max_length=80)
    capacity: int = Field(strict=True, ge=1, le=99)
    note: str = Field(max_length=600)

    @field_validator("title", "place", "note")
    @classmethod
    def valid_activity_text(cls, value, info):
        if (info.field_name != "note" and not value.strip()) or "\x00" in value:
            raise ValueError("Enter valid activity text.")
        return value

    @field_validator("map_url")
    @classmethod
    def valid_map_url(cls, value):
        if value in (None, ""):
            return None
        if not https_map_url(value):
            raise ValueError("Enter an HTTPS link to Google Maps, Apple Maps or OpenStreetMap.")
        return value


class Publication(Draft):
    key: UUID
    county_id: str = Field(min_length=1, max_length=80)
    visibility: Literal["public", "invite_only"] = "public"
    invitees: list[Annotated[str, Field(min_length=1, max_length=64)]] = Field(default_factory=list, max_length=100)
    source_post_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{32}$")


class Edit(Draft):
    revision: int
    confirm: bool = False


class Content(BaseModel):
    model_config = ConfigDict(extra="forbid")
    body: str


class SelectedCounty(BaseModel):
    model_config = ConfigDict(extra="forbid")
    county_id: str = Field(min_length=1, max_length=80)


class LocalPostDraft(SelectedCounty):
    body: str
    post_kind: Literal["general", "question"] = "general"


class AcceptedReply(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reply_id: int | None = Field(strict=True, ge=1, le=9223372036854775807)


class LedgerReference(BaseModel):
    model_config = ConfigDict(extra="forbid")
    group_id: int = Field(strict=True, ge=1, le=9007199254740991)


class FriendRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    username: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{0,63}$")


class FriendDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["accepted", "declined"]


def fail(code, detail):
    raise HTTPException(code, detail)


@contextmanager
def database_transaction():
    with psycopg.connect(os.environ.get("ROOMSYNC_DATABASE_URL", DEFAULT_DSN), row_factory=dict_row) as db:
        yield db


async def connection(request: Request):
    async with getattr(request.state, "database_slots", nullcontext()):
        async with contextmanager_in_threadpool(database_transaction()) as db:
            yield db


Database = Annotated[psycopg.Connection, Depends(connection, scope="function")]


def session_member(db, token):
    if not token:
        return None
    return db.execute("""
        SELECT m.id, m.name FROM sessions s JOIN members m ON m.id = s.member_id
        WHERE token_hash = %s AND expires_at > now()
    """, (digest(token),)).fetchone()


def current_member(request: Request, db: Database):
    member = session_member(db, request.cookies.get(SESSION))
    if member is None:
        fail(401, "Sign in to RoomSync Community.")
    return member


Member = Annotated[dict, Depends(current_member, scope="function")]


@app.middleware("http")
async def local_origin(request, call_next):
    origin = request.headers.get("origin")
    if request.method not in ("GET", "HEAD", "OPTIONS") and origin and origin != str(request.base_url).rstrip("/"):
        return JSONResponse({"detail": "Submit this action from the local RoomSync page."}, status_code=403)
    result = await call_next(request)
    if request.url.path.startswith("/api/"):
        result.headers["Cache-Control"] = "no-store"
    return result


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, error: RequestValidationError):
    if request.url.path in {"/api/session", "/api/accounts", "/api/account-invitations/validate"}:
        return JSONResponse({"detail": "Check the fields and try again."}, status_code=422)
    return await request_validation_exception_handler(request, error)


def start_session(db, member_id, request, response):
    old = request.cookies.get(SESSION)
    if old:
        db.execute("DELETE FROM sessions WHERE token_hash = %s", (digest(old),))
    token = secrets.token_urlsafe(32)
    db.execute("INSERT INTO sessions (token_hash, member_id) VALUES (%s, %s)", (digest(token), member_id))
    response.set_cookie(SESSION, token, max_age=604800, httponly=True,
                        samesite="strict", secure=request.url.scheme == "https")


@app.post("/api/session")
def login(body: Login, request: Request, response: Response, db: Database):
    member = db.execute("""
        SELECT m.id, m.name, c.password_hash FROM members m
        JOIN account_credentials c ON c.member_id = m.id WHERE m.id = %s
    """, (body.account,)).fetchone()
    if member is None or not verify_password(member.pop("password_hash"), body.password.get_secret_value()):
        fail(401, "Check your username and password, then try again.")
    start_session(db, member["id"], request, response)
    return member


@app.get("/api/session")
def session(member: Member):
    return member


@app.delete("/api/session")
def logout(request: Request, response: Response, db: Database):
    db.execute("DELETE FROM sessions WHERE token_hash = %s", (digest(request.cookies.get(SESSION, "")),))
    response.delete_cookie(SESSION)
    return {"ok": True}


@app.get("/api/auth/options")
def demo_accounts(db: Database):
    return db.execute("""
        SELECT m.id, m.name FROM account_credentials c JOIN members m ON m.id = c.member_id
        WHERE c.is_demo ORDER BY m.name, m.id
    """).fetchall()


@app.post("/api/accounts", status_code=201)
def sign_up(body: AccountDraft, request: Request, response: Response, db: Database):
    if session_member(db, request.cookies.get(SESSION)):
        fail(409, "Sign out before creating a new account.")
    member, activity_id = create_account(db, body)
    start_session(db, member["id"], request, response)
    return {"member": member, "return_activity_id": activity_id}


@app.post("/api/account-invitations", status_code=201)
def account_invitation(body: AccountInvitationDraft, db: Database, member: Member):
    return issue_invitation(db, member["id"], body.return_activity_id)


@app.post("/api/account-invitations/validate")
def validate_invitation(body: InvitationLookup, db: Database):
    find_invitation(db, digest(body.token))
    return {"valid": True}


def county_region(db, county_id):
    if county_id is None:
        return None
    county = db.execute("""
        SELECT c.state_id, c.name || ', ' || s.name AS name
        FROM counties c JOIN states s ON s.id = c.state_id WHERE c.id = %s
    """, (county_id,)).fetchone()
    if county is None:
        fail(422, "Choose a supported county.")
    return county


@app.get("/api/regions")
def regions(db: Database, member: Member):
    return db.execute("""
        SELECT s.id, s.name, (SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.name)
                              FROM counties c WHERE c.state_id = s.id) AS counties
        FROM states s ORDER BY s.name
    """).fetchall()


def region_filter(db, state_id, county_id):
    if county_id is not None:
        county = county_region(db, county_id)
        if state_id is not None and county["state_id"] != state_id:
            fail(422, "Choose a county in the selected state.")
        return " AND c.id = %s", [county_id]
    if state_id is not None:
        if db.execute("SELECT 1 FROM states WHERE id = %s", (state_id,)).fetchone() is None:
            fail(422, "Choose a supported state.")
        return " AND c.state_id = %s", [state_id]
    return "", []


@app.get("/api/discover/county")
def preferred_county(db: Database, member: Member):
    return db.execute("""
        SELECT p.county_id, c.state_id FROM discover_preferences p
        JOIN counties c ON c.id = p.county_id WHERE p.member_id = %s
    """, (member["id"],)).fetchone()


@app.put("/api/discover/county")
def choose_county(body: SelectedCounty, db: Database, member: Member):
    county = county_region(db, body.county_id)
    db.execute("""
        INSERT INTO discover_preferences (member_id, county_id) VALUES (%s, %s)
        ON CONFLICT (member_id) DO UPDATE SET county_id = excluded.county_id
    """, (member["id"], body.county_id))
    return {"county_id": body.county_id, "state_id": county["state_id"]}


@app.get("/api/local-guide/venues")
def guide_venues(db: Database, member: Member):
    return local_guide.list_venues(db, member["id"])


@app.get("/api/local-guide/saved")
def guide_saved(db: Database, member: Member):
    return local_guide.list_venues(db, member["id"], saved_only=True)


@app.get("/api/local-guide/venues/{venue_id}")
def guide_venue(venue_id: str, db: Database, member: Member):
    return local_guide.venue_detail(db, member["id"], venue_id)


@app.put("/api/local-guide/venues/{venue_id}/save")
def save_guide_venue(venue_id: str, db: Database, member: Member):
    return local_guide.change_save(db, member["id"], venue_id, saved=True)


@app.delete("/api/local-guide/venues/{venue_id}/save")
def remove_guide_save(venue_id: str, db: Database, member: Member):
    return local_guide.change_save(db, member["id"], venue_id, saved=False)


@app.post("/api/local-guide/venues/{venue_id}/notes", status_code=201)
def publish_guide_note(venue_id: str, body: local_guide.GuideNote, db: Database, member: Member):
    return local_guide.post_note(db, member["id"], venue_id, body)


@app.get("/api/local-guide/submissions")
def guide_own_submissions(db: Database, member: Member):
    return guide_submissions.list_submissions(db, member["id"])


@app.post("/api/local-guide/submissions", status_code=201)
def create_guide_submission(body: guide_submissions.SubmissionDraft, db: Database, member: Member):
    return guide_submissions.create(db, member["id"], body)


@app.get("/api/local-guide/submissions/{submission_id}")
def guide_own_submission(submission_id: str, db: Database, member: Member):
    return guide_submissions.submission(db, submission_id, member["id"])


@app.put("/api/local-guide/submissions/{submission_id}")
def resubmit_guide_venue(submission_id: str, body: guide_submissions.Resubmission, db: Database, member: Member):
    return guide_submissions.resubmit(db, member["id"], submission_id, body)


@app.get("/api/moderation/venue-submissions")
def guide_review_queue(db: Database, member: Member):
    require_reviewer(db, member["id"])
    return guide_submissions.list_submissions(db)


@app.post("/api/moderation/venue-submissions/{submission_id}/decision")
def review_guide_submission(submission_id: str, body: guide_submissions.ReviewDraft, db: Database, member: Member):
    require_reviewer(db, member["id"])
    return guide_submissions.review(db, member["id"], submission_id, body)


@app.get("/api/local-posts")
def list_local_posts(db: Database, member: Member, state_id: str | None = None, county_id: str | None = None,
                     post_kind: Literal["general", "question"] = "general"):
    if state_id is None and county_id is None:
        preferred = preferred_county(db, member)
        if preferred is None:
            return []
        county_id = preferred["county_id"]
    where, args = region_filter(db, state_id, county_id)
    return db.execute(POSTS + " WHERE p.post_kind = %s" + where + " ORDER BY p.created_at DESC, p.id",
                      [member["id"], post_kind, *args]).fetchall()


@app.post("/api/local-posts", status_code=201)
def create_local_post(body: LocalPostDraft, db: Database, member: Member):
    validate_content(body.body, 1200)
    county_region(db, body.county_id)
    post_id = uuid4().hex
    db.execute("INSERT INTO local_posts (id, author_id, county_id, body, post_kind) VALUES (%s, %s, %s, %s, %s)",
               (post_id, member["id"], body.county_id, body.body, body.post_kind))
    return post_view(db, member["id"], post_id)


@app.get("/api/local-posts/{post_id}")
def get_local_post(post_id: str, db: Database, member: Member):
    if lock_post(db, post_id, read=True)["post_kind"] == "skill":
        fail(404, "Local post not found.")
    return post_view(db, member["id"], post_id)


@app.put("/api/local-posts/{post_id}/accepted-reply")
def accept_local_reply(post_id: str, body: AcceptedReply, db: Database, member: Member):
    post = lock_post(db, post_id)
    if post["post_kind"] != "question" or post["withdrawn_at"] or post["moderation_hidden"]:
        fail(404, "Question not found.")
    if post["author_id"] != member["id"]:
        fail(403, "Only the question author can select an answer or reopen the question.")
    if body.reply_id is not None and not db.execute("""
        SELECT 1 FROM local_post_replies
        WHERE post_id = %s AND id = %s AND withdrawn_at IS NULL AND NOT moderation_hidden
    """, (post_id, body.reply_id)).fetchone():
        fail(404, "Answer not found on this question.")
    db.execute("UPDATE local_posts SET accepted_reply_id = %s WHERE id = %s", (body.reply_id, post_id))
    return post_view(db, member["id"], post_id)


@app.put("/api/local-posts/{post_id}/subscription")
def subscribe_to_post(post_id: str, db: Database, member: Member):
    post = lock_post(db, post_id)
    if post["post_kind"] != "general" or post["withdrawn_at"] or post["moderation_hidden"]:
        fail(404, "Local post not found.")
    if post["activity_id"]:
        fail(409, "This post already has a published activity. Refresh the post to open it.")
    if post["author_id"] == member["id"]:
        fail(403, "You publish the activity for this post.")
    db.execute("""
        INSERT INTO local_post_subscriptions (post_id, member_id) VALUES (%s, %s) ON CONFLICT DO NOTHING
    """, (post_id, member["id"]))
    return post_view(db, member["id"], post_id)


@app.delete("/api/local-posts/{post_id}/subscription")
def unsubscribe_from_post(post_id: str, db: Database, member: Member):
    if lock_post(db, post_id)["post_kind"] == "skill":
        fail(404, "Local post not found.")
    db.execute("DELETE FROM local_post_subscriptions WHERE post_id = %s AND member_id = %s",
               (post_id, member["id"]))
    return post_view(db, member["id"], post_id)


@app.post("/api/local-posts/{post_id}/replies", status_code=201)
def reply_to_local_post(post_id: str, body: Content, db: Database, member: Member,
                        idempotency_key: Annotated[UUID | None, Header()] = None):
    post = lock_post(db, post_id)
    if post["post_kind"] == "skill":
        fail(404, "Local post not found.")
    if idempotency_key and db.execute("""
        SELECT 1 FROM local_post_replies WHERE post_id = %s AND author_id = %s AND request_key = %s
    """, (post_id, member["id"], idempotency_key)).fetchone():
        return post_view(db, member["id"], post_id)
    if post["withdrawn_at"]:
        fail(409, "This post has been withdrawn.")
    if post["moderation_hidden"]:
        fail(409, "This post is unavailable for new replies.")
    validate_content(body.body, 1200)
    reply = db.execute("""
        INSERT INTO local_post_replies (post_id, author_id, body, request_key)
        VALUES (%s, %s, %s, %s) RETURNING id
    """, (post_id, member["id"], body.body, idempotency_key)).fetchone()
    if post["author_id"] != member["id"]:
        db.execute("INSERT INTO local_reply_updates (reply_id) VALUES (%s)", (reply["id"],))
    return post_view(db, member["id"], post_id)


@app.delete("/api/local-posts/{post_id}")
def withdraw_local_post(post_id: str, db: Database, member: Member):
    if lock_post(db, post_id)["post_kind"] == "skill":
        fail(404, "Local post not found.")
    withdraw_content(db, member["id"], "local_posts", post_id)
    clear_accepted_reply(db, post_id)
    return post_view(db, member["id"], post_id)


@app.delete("/api/local-posts/{post_id}/replies/{reply_id}")
def withdraw_local_reply(post_id: str, reply_id: int, db: Database, member: Member):
    lock_post(db, post_id)
    if not db.execute("SELECT 1 FROM local_post_replies WHERE post_id = %s AND id = %s",
                      (post_id, reply_id)).fetchone():
        fail(404, "Reply not found on this local post.")
    withdraw_content(db, member["id"], "local_post_replies", reply_id)
    clear_accepted_reply(db, post_id, reply_id)
    return post_view(db, member["id"], post_id)


@app.get("/api/skill-listings")
def list_skill_listings(db: Database, member: Member, state_id: str | None = None, county_id: str | None = None,
                        mine: bool = False):
    if mine:
        return skill_exchange.list_owned_listings(db, member["id"])
    if state_id is None and county_id is None:
        preferred = preferred_county(db, member)
        if preferred is None:
            return []
        county_id = preferred["county_id"]
    where, args = region_filter(db, state_id, county_id)
    return skill_exchange.list_listings(db, member["id"], where, args)


@app.post("/api/skill-listings", status_code=201)
def create_skill_listing(body: skill_exchange.ListingDraft, db: Database, member: Member):
    county_region(db, body.county_id)
    return skill_exchange.create_listing(db, member["id"], body)


@app.get("/api/skill-listings/{listing_id}")
def get_skill_listing(listing_id: str, db: Database, member: Member):
    return skill_exchange.get_listing(db, member["id"], listing_id)


@app.put("/api/skill-listings/{listing_id}/availability")
def set_skill_listing_availability(listing_id: str, body: skill_exchange.ListingAvailability, db: Database, member: Member):
    return skill_exchange.set_listing_availability(db, member["id"], listing_id, body.closed)


@app.post("/api/skill-listings/{listing_id}/requests", status_code=201)
def create_skill_request(listing_id: str, body: skill_exchange.RequestDraft, db: Database, member: Member):
    return skill_exchange.create_request(db, member["id"], listing_id, body)


@app.get("/api/skill-requests")
def list_skill_requests(db: Database, member: Member):
    return skill_exchange.list_requests(db, member["id"])


@app.get("/api/skill-requests/{request_id}")
def get_skill_request(request_id: str, db: Database, member: Member):
    return skill_exchange.get_request(db, member["id"], request_id)


@app.put("/api/skill-requests/{request_id}/status")
def decide_skill_request(request_id: str, body: skill_exchange.RequestDecision, db: Database, member: Member):
    return skill_exchange.decide_request(db, member["id"], request_id, body.status)


@app.put("/api/inbox/skill-exchanges/{request_id}/read")
def read_skill_request_notice(request_id: str, db: Database, member: Member):
    return skill_exchange.read_notice(db, member["id"], request_id)


@app.get("/api/reports")
def report_status(db: Database, member: Member):
    return {"reports": own_reports(db, member["id"]), "can_review": is_reviewer(db, member["id"])}


@app.post("/api/reports", status_code=201)
def submit_report(body: ReportDraft, db: Database, member: Member):
    return file_report(db, member["id"], body)


@app.get("/api/moderation/reports")
def review_queue(db: Database, member: Member):
    require_reviewer(db, member["id"])
    return queue(db)


@app.post("/api/moderation/decisions", status_code=201)
def review_decision(body: DecisionDraft, db: Database, member: Member):
    require_reviewer(db, member["id"])
    return decide(db, member["id"], body)


@app.get("/api/friends")
def list_friends(db: Database, member: Member):
    return friend_requests(db, member["id"])


@app.get("/api/friends/find/{username}")
def find_friend(username: str, db: Database, member: Member):
    return find_member(db, username, member["id"])


@app.post("/api/friends/requests", status_code=201)
def request_friend(body: FriendRequest, db: Database, member: Member):
    return send_friend_request(db, member["id"], body.username)


@app.patch("/api/friends/requests/{request_id}")
def decide_friend(request_id: int, body: FriendDecision, db: Database, member: Member):
    return respond_to_friend_request(db, member["id"], request_id, body.status)


ACTIVITY_VIEWER = """
    CROSS JOIN (SELECT %s::text AS id) v
    LEFT JOIN activity_invitations ai ON ai.activity_id = a.id AND ai.member_id = v.id
"""
ACTIVITY_ACCESS = "(a.visibility = 'public' OR a.organizer_id = v.id OR ai.member_id IS NOT NULL)"

ACTIVITIES = f"""
    SELECT a.id, a.title, a.kind, a.starts, a.place, a.map_url, a.capacity, a.note, a.organizer_id,
           a.revision, a.cancelled_at IS NOT NULL AS cancelled,
           a.starts <= statement_timestamp() AS started, m.name AS organizer, ({MEETUP_TODAY}) AS meetup_today,
           seat_count.active_count, mine.registration, mine.registration_id, mine.last_cancelled_at,
           a.schedule_revision, w.id AS waitlist_id,
           CASE WHEN w.id IS NULL THEN NULL
                WHEN a.cancelled_at IS NOT NULL OR a.starts <= statement_timestamp() THEN 'closed'
                WHEN w.confirmed_schedule_revision <> a.schedule_revision THEN 'confirm'
                ELSE 'queued' END AS waitlist_state,
           a.county_id, c.state_id, c.name || ', ' || s.name AS region_name, a.visibility,
           o.status AS outcome, o.summary AS outcome_summary,
           CASE WHEN ai.declined_at IS NOT NULL THEN 'declined'
                WHEN ai.member_id IS NOT NULL THEN 'invited' END AS invitation
    FROM activities a JOIN members m ON m.id = a.organizer_id
    LEFT JOIN counties c ON c.id = a.county_id
    LEFT JOIN states s ON s.id = c.state_id
    LEFT JOIN activity_outcomes o ON o.activity_id = a.id
    {ACTIVITY_VIEWER}
    LEFT JOIN activity_waitlist w ON w.activity_id = a.id AND w.member_id = v.id AND w.status = 'queued'
    CROSS JOIN LATERAL (
        SELECT count(*)::int AS active_count FROM registrations r
        WHERE r.activity_id = a.id AND r.cancelled_at IS NULL
    ) seat_count
    CROSS JOIN LATERAL (
        SELECT CASE WHEN bool_or(r.cancelled_at IS NULL) THEN 'joined'
                    WHEN count(*) > 0 THEN 'withdrawn' END AS registration,
               max(r.id) FILTER (WHERE r.cancelled_at IS NULL) AS registration_id,
               max(r.cancelled_at) AS last_cancelled_at
        FROM registrations r WHERE r.activity_id = a.id AND r.member_id = v.id
    ) mine
"""


def activity_view(db, member_id, activity_id):
    a = db.execute(ACTIVITIES + f" WHERE a.id = %s AND {ACTIVITY_ACCESS}", (member_id, activity_id)).fetchone()
    if a is None:
        fail(404, "Activity not found.")
    if a["organizer_id"] == member_id:
        a["roster"] = db.execute("""
            SELECT m.name FROM registrations r JOIN members m ON m.id = r.member_id
            WHERE r.activity_id = %s AND r.cancelled_at IS NULL ORDER BY r.id
        """, (activity_id,)).fetchall()
        if a["cancelled"]:
            a["has_venue_photo"] = db.execute("""
                SELECT EXISTS (SELECT 1 FROM activity_venue_photos WHERE activity_id = %s) AS present
            """, (activity_id,)).fetchone()["present"]
    return a


@app.get("/api/activities")
def list_activities(db: Database, member: Member,
                    view: Literal["discover", "joined", "hosted", "invited", "waitlisted"] = "discover",
                    kind: ActivityKind | None = None,
                    state_id: str | None = None, county_id: str | None = None):
    conditions = {
        "discover": "a.visibility = 'public' AND a.cancelled_at IS NULL AND a.starts > statement_timestamp()",
        "joined": "mine.registration IS NOT NULL",
        "hosted": "a.organizer_id = v.id",
        "invited": "ai.member_id IS NOT NULL AND (mine.registration IS NULL OR ai.declined_at IS NOT NULL)",
        "waitlisted": "w.id IS NOT NULL",
    }
    query = ACTIVITIES + f" WHERE {ACTIVITY_ACCESS} AND " + conditions[view]
    args = [member["id"]]
    if kind:
        query += " AND a.kind = %s"
        args.append(kind)
    where, region_args = region_filter(db, state_id, county_id)
    return db.execute(query + where + " ORDER BY a.starts, a.id", args + region_args).fetchall()


@app.get("/api/activities/{activity_id}")
def detail(activity_id: str, db: Database, member: Member):
    # Keep the organizer's count and roster on the same read snapshot.
    lock_activity(db, activity_id, member["id"], read=True)
    return activity_view(db, member["id"], activity_id)


def future(starts):
    if starts <= datetime.now(timezone.utc):
        fail(422, "Choose a start time in the future.")


def publication_for_key(db, key):
    return db.execute("""
        SELECT a.id, a.organizer_id, p.id AS source_post_id FROM activities a
        LEFT JOIN local_posts p ON p.activity_id = a.id WHERE a.publish_key = %s
    """, (key,)).fetchone()


@app.post("/api/activities", status_code=201)
def publish(body: Publication, db: Database, member: Member):
    source = lock_post(db, body.source_post_id) if body.source_post_id else None
    if source and source["author_id"] != member["id"]:
        fail(403, "Only the post author can create its activity.")
    if source and source["post_kind"] != "general":
        fail(409, "Only a general local post can be linked to an activity.")
    existing = publication_for_key(db, body.key)
    if existing is None:
        if source:
            if source["activity_id"]:
                fail(409, "This post already has a published activity.")
            if source["withdrawn_at"]:
                fail(409, "This post has been withdrawn.")
            if source["moderation_hidden"]:
                fail(409, "This post is unavailable for publishing an activity.")
            if body.visibility != "public" or body.county_id != source["county_id"]:
                fail(422, "Publish a public activity in the post's county.")
        future(body.starts)
        county_region(db, body.county_id)
        validate_invitees(db, member["id"], body.invitees, body.visibility)
        existing = db.execute("""
            INSERT INTO activities (id, organizer_id, title, kind, starts, place, map_url, capacity, note,
                                    publish_key, county_id, visibility)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (publish_key) DO NOTHING RETURNING id, organizer_id
        """, (uuid4().hex, member["id"], body.title, body.kind, body.starts, body.place, body.map_url, body.capacity,
              body.note, body.key, body.county_id, body.visibility)).fetchone()
        if existing is not None and body.invitees:
            with db.cursor() as cursor:
                cursor.executemany("INSERT INTO activity_invitations (activity_id, member_id) VALUES (%s, %s)",
                                   [(existing["id"], username) for username in body.invitees])
        if existing is None:
            existing = publication_for_key(db, body.key)
        else:
            if source:
                db.execute("UPDATE local_posts SET activity_id = %s WHERE id = %s",
                           (existing["id"], source["id"]))
                recipients = db.execute("""
                    DELETE FROM local_post_subscriptions WHERE post_id = %s RETURNING member_id
                """, (source["id"],)).fetchall()
                if recipients:
                    record_activity_update(db, existing["id"], 1, body.title, [], recipients, kind="publication")
            existing["source_post_id"] = body.source_post_id
    if existing["organizer_id"] != member["id"] or existing["source_post_id"] != body.source_post_id:
        fail(409, "This publication key has already been used. Preview the activity again.")
    return activity_view(db, member["id"], existing["id"])


def lock_activity(db, activity_id, member_id, *, organizer=False, read=False):
    lock = "SHARE" if read else "UPDATE"
    activity = db.execute(f"""
        SELECT a.*, ({MEETUP_TODAY}) AS meetup_today
        FROM activities a {ACTIVITY_VIEWER}
        WHERE a.id = %s AND {ACTIVITY_ACCESS} FOR {lock} OF a
    """, (member_id, activity_id)).fetchone()
    if activity is None:
        fail(404, "Activity not found.")
    if organizer and member_id != activity["organizer_id"]:
        fail(403, "Only the organizer can manage this activity.")
    return activity


def require_upcoming(activity):
    if activity["cancelled_at"]:
        fail(409, "This activity is cancelled. Return to the activity details.")
    if activity["starts"] <= datetime.now(timezone.utc):
        fail(409, "This activity has started. Return to the activity details.")


def bump(db, activity_id):
    return db.execute("UPDATE activities SET revision = revision + 1 WHERE id = %s RETURNING revision",
                      (activity_id,)).fetchone()["revision"]


class OutcomeDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["held", "not_held"]
    summary: str = Field(default="", max_length=500)
    revision: int = Field(ge=1, strict=True)


@app.put("/api/activities/{activity_id}/outcome")
def save_outcome(activity_id: str, body: OutcomeDraft, db: Database, member: Member):
    activity = lock_activity(db, activity_id, member["id"], organizer=True)
    if activity["cancelled_at"] or activity["starts"] > datetime.now(timezone.utc):
        fail(409, "Record an outcome after the scheduled start of an uncancelled activity.")
    if "\x00" in body.summary:
        fail(422, "Enter a valid summary.")
    previous = db.execute("SELECT status, summary FROM activity_outcomes WHERE activity_id = %s",
                          (activity_id,)).fetchone()
    if previous != {"status": body.status, "summary": body.summary}:
        if activity["revision"] != body.revision:
            fail(409, "The activity has changed. Reload it before saving the outcome.")
        db.execute("""
            INSERT INTO activity_outcomes (activity_id, status, summary) VALUES (%s, %s, %s)
            ON CONFLICT (activity_id) DO UPDATE SET status = excluded.status, summary = excluded.summary
        """, (activity_id, body.status, body.summary))
        bump(db, activity_id)
    return activity_view(db, member["id"], activity_id)


@app.put("/api/activities/{activity_id}/registration")
def join(activity_id: str, db: Database, member: Member, consent: WaitlistConsent | None = None):
    activity = lock_activity(db, activity_id, member["id"])
    if consent and db.execute("""
        SELECT 1 FROM waitlist_join_requests WHERE activity_id = %s AND member_id = %s AND request_key = %s
    """, (activity_id, member["id"], consent.request_key)).fetchone():
        return activity_view(db, member["id"], activity_id)
    require_upcoming(activity)
    if activity["organizer_id"] == member["id"]:
        fail(403, "Organizers do not register for their own activities.")
    if consent:
        if activity["visibility"] != "public":
            fail(409, "The waitlist is available for public activities.")
        require_current_schedule(activity, consent.schedule_revision)
    if activity["visibility"] == "invite_only" and db.execute("""
        SELECT 1 FROM activity_invitations
        WHERE activity_id = %s AND member_id = %s AND declined_at IS NOT NULL
    """, (activity_id, member["id"])).fetchone():
        fail(409, "You declined this invitation.")
    if activity["visibility"] == "public":
        promote_waitlist(db, activity)
    current = activity_view(db, member["id"], activity_id)
    if current["registration"] != "joined" and current["waitlist_id"] is None:
        if current["active_count"] < activity["capacity"]:
            require_upcoming(activity)
            db.execute("INSERT INTO registrations (activity_id, member_id) VALUES (%s, %s)", (activity_id, member["id"]))
            bump(db, activity_id)
        elif consent:
            require_upcoming(activity)
            db.execute("""
                INSERT INTO activity_waitlist (activity_id, member_id, confirmed_schedule_revision)
                VALUES (%s, %s, %s)
            """, (activity_id, member["id"], activity["schedule_revision"]))
        else:
            return JSONResponse({"detail": "The last spot was just taken. You can still view the activity details."},
                                status_code=409)
    elif current["waitlist_id"] is not None and current["waitlist_state"] == "confirm":
        return JSONResponse({"detail": "Confirm the current schedule to stay eligible for a spot."}, status_code=409)
    if consent:
        db.execute("INSERT INTO waitlist_join_requests VALUES (%s, %s, %s)",
                   (activity_id, member["id"], consent.request_key))
    return activity_view(db, member["id"], activity_id)


@app.delete("/api/activities/{activity_id}/registration")
def withdraw(activity_id: str, db: Database, member: Member, registration_id: int | None = None):
    activity = lock_activity(db, activity_id, member["id"])
    if registration_id is not None and not db.execute("""
        SELECT 1 FROM registrations WHERE id = %s AND activity_id = %s AND member_id = %s AND cancelled_at IS NULL
    """, (registration_id, activity_id, member["id"])).fetchone():
        return activity_view(db, member["id"], activity_id)
    require_upcoming(activity)
    changed = db.execute("""
        UPDATE registrations SET cancelled_at = clock_timestamp()
        WHERE activity_id = %s AND member_id = %s AND cancelled_at IS NULL
    """, (activity_id, member["id"]))
    if changed.rowcount:
        bump(db, activity_id)
        promote_waitlist(db, activity)
    return activity_view(db, member["id"], activity_id)


def require_current_schedule(activity, revision):
    if activity["schedule_revision"] != revision:
        fail(409, "The schedule changed. Review the current time and location before confirming.")


def waitlist_entry(db, activity_id, member_id, entry_id):
    entry = db.execute("""
        SELECT status FROM activity_waitlist WHERE id = %s AND activity_id = %s AND member_id = %s
    """, (entry_id, activity_id, member_id)).fetchone()
    if entry is None:
        fail(404, "Waitlist entry not found.")
    return entry["status"]


@app.put("/api/activities/{activity_id}/waitlist/{entry_id}/confirmation")
def confirm_waitlist(activity_id: str, entry_id: int, body: ScheduleConfirmation, db: Database, member: Member):
    activity = lock_activity(db, activity_id, member["id"])
    status = waitlist_entry(db, activity_id, member["id"], entry_id)
    require_current_schedule(activity, body.schedule_revision)
    if status == "queued":
        require_upcoming(activity)
        db.execute("UPDATE activity_waitlist SET confirmed_schedule_revision = %s WHERE id = %s",
                   (body.schedule_revision, entry_id))
        promote_waitlist(db, activity)
    return activity_view(db, member["id"], activity_id)


@app.delete("/api/activities/{activity_id}/waitlist/{entry_id}")
def leave_waitlist(activity_id: str, entry_id: int, db: Database, member: Member):
    lock_activity(db, activity_id, member["id"])
    if waitlist_entry(db, activity_id, member["id"], entry_id) == "queued":
        db.execute("UPDATE activity_waitlist SET status = 'left' WHERE id = %s", (entry_id,))
    return activity_view(db, member["id"], activity_id)


@app.post("/api/activities/{activity_id}/invitation/decline")
def decline_activity_invitation(activity_id: str, db: Database, member: Member):
    activity = lock_activity(db, activity_id, member["id"])
    invitation = db.execute("SELECT declined_at FROM activity_invitations WHERE activity_id = %s AND member_id = %s",
                            (activity_id, member["id"])).fetchone()
    if invitation is None:
        fail(404, "Activity not found.")
    if not invitation["declined_at"]:
        require_upcoming(activity)
        if db.execute("""
            SELECT 1 FROM registrations WHERE activity_id = %s AND member_id = %s AND cancelled_at IS NULL
        """, (activity_id, member["id"])).fetchone():
            fail(409, "Cancel your registration before declining this invitation.")
        db.execute("""
            UPDATE activity_invitations SET declined_at = clock_timestamp() WHERE activity_id = %s AND member_id = %s
        """, (activity_id, member["id"]))
    return activity_view(db, member["id"], activity_id)


@app.post("/api/activities/{activity_id}/cancel")
def cancel(activity_id: str, db: Database, member: Member):
    activity = lock_activity(db, activity_id, member["id"], organizer=True)
    if not activity["cancelled_at"]:
        require_upcoming(activity)
        cancelled = db.execute("""
            UPDATE activities SET cancelled_at = clock_timestamp(), revision = revision + 1 WHERE id = %s
            RETURNING revision
        """, (activity_id,)).fetchone()
        recipients = active_registrations(db, activity_id)
        if recipients:
            record_activity_update(db, activity_id, cancelled["revision"], activity["title"], [], recipients,
                                   kind="cancellation")
    return activity_view(db, member["id"], activity_id)


def active_registrations(db, activity_id):
    return db.execute("""
        SELECT member_id FROM registrations WHERE activity_id = %s AND cancelled_at IS NULL ORDER BY id
    """, (activity_id,)).fetchall()


def record_activity_update(db, activity_id, revision, title, changes, recipients, *, kind="schedule"):
    update = db.execute("""
        INSERT INTO activity_updates
            (activity_id, revision, title, changes, is_cancellation, is_publication, is_waitlist_promotion)
        VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING id
    """, (activity_id, revision, title, Jsonb(changes), kind == "cancellation", kind == "publication",
          kind == "waitlist_promotion")).fetchone()
    with db.cursor() as cursor:
        cursor.executemany("INSERT INTO update_recipients (update_id, member_id) VALUES (%s, %s)",
                           [(update["id"], row["member_id"]) for row in recipients])


def promote_waitlist(db, activity):
    if activity["visibility"] != "public":
        return
    recipients = promote_eligible(db, activity["id"])
    if recipients:
        revision = bump(db, activity["id"])
        record_activity_update(db, activity["id"], revision, activity["title"], [], recipients,
                               kind="waitlist_promotion")


@app.patch("/api/activities/{activity_id}")
def edit(activity_id: str, body: Edit, db: Database, member: Member):
    activity = lock_activity(db, activity_id, member["id"], organizer=True)
    require_upcoming(activity)
    if body.revision != activity["revision"]:
        fail(409, "The activity or its registrations have changed. Reload the activity and review your changes.")
    future(body.starts)
    active = active_registrations(db, activity_id)
    if active and any(getattr(body, key) != activity[key] for key in ("title", "kind", "capacity")):
        fail(409, "People have registered. The title, category and capacity are locked.")

    changes = []
    if body.starts != activity["starts"]:
        changes.append({"field": "starts", "before": activity["starts"].isoformat(), "after": body.starts.isoformat()})
    if body.place != activity["place"]:
        changes.append({"field": "place", "before": activity["place"], "after": body.place})
    map_url = body.map_url if "map_url" in body.model_fields_set else activity["map_url"]
    if map_url != activity["map_url"]:
        changes.append({"field": "map_url", "before": activity["map_url"], "after": map_url})
    county_id = body.county_id if "county_id" in body.model_fields_set else activity["county_id"]
    if county_id != activity["county_id"]:
        old_region = county_region(db, activity["county_id"])
        new_region = county_region(db, county_id)
        changes.append({"field": "region", "before": old_region["name"] if old_region else None,
                        "after": new_region["name"] if new_region else None})
    schedule_changed = any(change["field"] in ("starts", "place", "region") for change in changes)
    waiting = db.execute("""
        SELECT count(*) AS count FROM activity_waitlist WHERE activity_id = %s AND status = 'queued'
    """, (activity_id,)).fetchone()["count"] if schedule_changed else 0
    if changes and (active or waiting) and not body.confirm:
        review = {"changes": changes, "count": len(active)}
        if waiting:
            review["waitlisted"] = waiting
        return {"review": review}

    db.execute("""
        UPDATE activities SET title = %s, kind = %s, starts = %s, place = %s, map_url = %s, capacity = %s,
                              note = %s, county_id = %s, revision = revision + 1,
                              schedule_revision = schedule_revision + %s WHERE id = %s
    """, (body.title, body.kind, body.starts, body.place, map_url, body.capacity, body.note, county_id,
          int(schedule_changed), activity_id))
    if schedule_changed:
        reset_arrivals(db, activity_id)
    if changes and active:
        record_activity_update(db, activity_id, body.revision + 1, body.title, changes, active)
    if body.capacity > activity["capacity"] and not schedule_changed:
        promote_waitlist(db, activity)
    return {"activity": activity_view(db, member["id"], activity_id), "notified": len(active) if changes else 0}


@app.get("/api/activities/{activity_id}/calendar.ics")
def calendar_download(activity_id: str, request: Request, db: Database, member: Member):
    lock_activity(db, activity_id, member["id"], read=True)
    activity = activity_view(db, member["id"], activity_id)
    if activity["registration"] != "joined" or activity["cancelled"]:
        fail(403, "An active registration is needed to export this activity.")
    url = f"{request.base_url}#/discover/{activity_id}"
    return Response(activity_calendar(activity, url), media_type="text/calendar",
                    headers={"Content-Disposition": 'attachment; filename="roomsync-activity.ics"'})


@app.get("/api/activities/{activity_id}/meet-up")
def get_meetup(activity_id: str, db: Database, member: Member):
    activity = lock_activity(db, activity_id, member["id"], read=True)
    host, registration_id = meetup_access(db, activity, member["id"])
    return meetup_view(db, activity, host, registration_id)


@app.put("/api/activities/{activity_id}/meet-up")
def save_meetup(activity_id: str, body: MeetupDraft, db: Database, member: Member):
    activity = lock_activity(db, activity_id, member["id"], organizer=True)
    meetup_access(db, activity, member["id"])
    db.execute("""
        INSERT INTO activity_meetups (activity_id, meeting_point, recognition) VALUES (%s, %s, %s)
        ON CONFLICT (activity_id) DO UPDATE
        SET meeting_point = excluded.meeting_point, recognition = excluded.recognition
    """, (activity_id, body.meeting_point, body.recognition))
    return meetup_view(db, activity, True, None)


@app.put("/api/activities/{activity_id}/meet-up/arrival")
def mark_meetup_arrival(activity_id: str, db: Database, member: Member):
    activity = lock_activity(db, activity_id, member["id"])
    host, registration_id = meetup_access(db, activity, member["id"])
    if not activity["meetup_today"]:
        fail(409, "Arrival is available on the day of the activity, New York time.")
    if host:
        db.execute("""
            INSERT INTO activity_meetups (activity_id, host_arrived) VALUES (%s, true)
            ON CONFLICT (activity_id) DO UPDATE SET host_arrived = true
        """, (activity_id,))
    else:
        db.execute("INSERT INTO activity_arrivals VALUES (%s) ON CONFLICT DO NOTHING", (registration_id,))
    return meetup_view(db, activity, host, registration_id)


@app.put("/api/activities/{activity_id}/meet-up/photo")
def save_venue_photo(activity_id: str, db: Database, member: Member,
                     upload: Annotated[bytearray, Depends(read_venue_photo, scope="function")]):
    activity = lock_activity(db, activity_id, member["id"], organizer=True)
    meetup_access(db, activity, member["id"])
    jpeg = venue_jpeg(upload)
    db.execute("""
        INSERT INTO activity_venue_photos (activity_id, version, jpeg) VALUES (%s, %s, %s)
        ON CONFLICT (activity_id) DO UPDATE SET version = excluded.version, jpeg = excluded.jpeg
        WHERE activity_venue_photos.jpeg <> excluded.jpeg
    """, (activity_id, uuid4(), jpeg))
    return meetup_view(db, activity, True, None)


@app.delete("/api/activities/{activity_id}/meet-up/photo")
def remove_venue_photo(activity_id: str, db: Database, member: Member):
    activity = lock_activity(db, activity_id, member["id"], organizer=True)
    db.execute("DELETE FROM activity_venue_photos WHERE activity_id = %s", (activity_id,))
    return meetup_view(db, activity, True, None)


@app.get("/api/activities/{activity_id}/meet-up/photo/{version}")
def get_venue_photo(activity_id: str, version: UUID, db: Database, member: Member):
    activity = lock_activity(db, activity_id, member["id"], read=True)
    meetup_access(db, activity, member["id"])
    photo = db.execute("""
        SELECT jpeg FROM activity_venue_photos WHERE activity_id = %s AND version = %s
    """, (activity_id, version)).fetchone()
    if not photo:
        fail(404, "Venue photo not found.")
    return Response(photo["jpeg"], media_type="image/jpeg", headers={
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
    })


@app.get("/api/activities/{activity_id}/billing")
def get_activity_billing(activity_id: str, db: Database, member: Member):
    activity = lock_activity(db, activity_id, member["id"], read=True)
    return activity_billing.read(db, activity, member)


@app.post("/api/activities/{activity_id}/billing", status_code=201)
def create_activity_billing(activity_id: str, db: Database, member: Member):
    activity = lock_activity(db, activity_id, member["id"], organizer=True)
    return activity_billing.create(db, activity, member)


@app.put("/api/activities/{activity_id}/billing/invitation")
def invite_activity_billing(activity_id: str, body: activity_billing.Invitation, db: Database, member: Member):
    activity = lock_activity(db, activity_id, member["id"], organizer=True)
    return activity_billing.invite(db, activity, member, body.member_id)


@app.post("/api/activities/{activity_id}/billing/accept")
def accept_activity_billing(activity_id: str, db: Database, member: Member):
    lock_activity(db, activity_id, member["id"], read=True)
    return activity_billing.accept(db, activity_id, member["id"])


@app.post("/api/activities/{activity_id}/billing/expenses", status_code=201)
def create_activity_expense(activity_id: str, body: activity_billing.ExpenseDraft, db: Database, member: Member):
    lock_activity(db, activity_id, member["id"], read=True)
    return activity_billing.create_expense(db, activity_id, member["id"], body)


@app.get("/api/activities/{activity_id}/billing/expenses/{expense_id}")
def get_activity_expense(activity_id: str, expense_id: int, db: Database, member: Member):
    lock_activity(db, activity_id, member["id"], read=True)
    return activity_billing.expense(db, activity_id, member["id"], expense_id)


def ledger_reference(db, activity_id, origin):
    row = db.execute("SELECT origin, group_id FROM activity_ledger_links WHERE activity_id = %s",
                     (activity_id,)).fetchone()
    link = None
    if row:
        link = {"group_id": row["group_id"], "url": (
            f"{origin}/groups/{row['group_id']}" if origin and origin == row["origin"] else None
        )}
    return {"configured": bool(origin), "link": link}


@app.get("/api/activities/{activity_id}/ledger")
def get_ledger_reference(activity_id: str, db: Database, member: Member):
    lock_activity(db, activity_id, member["id"], organizer=True, read=True)
    origin = configured_ledger_origin(os.environ.get("ROOMSYNC_LEDGER_ORIGIN", ""))
    return ledger_reference(db, activity_id, origin)


@app.put("/api/activities/{activity_id}/ledger")
def save_ledger_reference(activity_id: str, reference: LedgerReference, db: Database, member: Member):
    lock_activity(db, activity_id, member["id"], organizer=True)
    origin = configured_ledger_origin(os.environ.get("ROOMSYNC_LEDGER_ORIGIN", ""))
    if origin is None:
        fail(409, "Configure the Ledger origin before linking a group.")
    db.execute("""
        INSERT INTO activity_ledger_links (activity_id, origin, group_id) VALUES (%s, %s, %s)
        ON CONFLICT (activity_id) DO UPDATE SET origin = excluded.origin, group_id = excluded.group_id
    """, (activity_id, origin, reference.group_id))
    return ledger_reference(db, activity_id, origin)


@app.delete("/api/activities/{activity_id}/ledger")
def remove_ledger_reference(activity_id: str, db: Database, member: Member):
    lock_activity(db, activity_id, member["id"], organizer=True)
    db.execute("DELETE FROM activity_ledger_links WHERE activity_id = %s", (activity_id,))
    return ledger_reference(db, activity_id, configured_ledger_origin(os.environ.get("ROOMSYNC_LEDGER_ORIGIN", "")))


def coordination_view(db, activity_id, member_id):
    note = db.execute("SELECT body FROM activity_pinned_notes WHERE activity_id = %s", (activity_id,)).fetchone()
    questions = db.execute("""
        SELECT q.id, q.body, q.created_at, q.withdrawn_at IS NOT NULL AS withdrawn,
               CASE WHEN q.author_id = %s AND q.withdrawn_at IS NULL AND a.cancelled_at IS NULL
                    AND statement_timestamp() < q.created_at + interval '120 seconds'
                    THEN q.created_at + interval '120 seconds' END AS withdraw_until,
               m.name AS author, q.author_id = a.organizer_id AS organizer
        FROM activity_questions q JOIN members m ON m.id = q.author_id
        JOIN activities a ON a.id = q.activity_id WHERE q.activity_id = %s ORDER BY q.id
    """, (member_id, activity_id)).fetchall()
    by_id = {question["id"]: question for question in questions}
    for question in questions:
        question["replies"] = []
    for reply in db.execute("""
        SELECT r.id, r.question_id, r.body, r.created_at, r.withdrawn_at IS NOT NULL AS withdrawn,
               CASE WHEN r.author_id = %s AND r.withdrawn_at IS NULL AND a.cancelled_at IS NULL
                    AND statement_timestamp() < r.created_at + interval '120 seconds'
                    THEN r.created_at + interval '120 seconds' END AS withdraw_until,
               m.name AS author, r.author_id = a.organizer_id AS organizer
        FROM activity_replies r JOIN activity_questions q ON q.id = r.question_id
        JOIN members m ON m.id = r.author_id JOIN activities a ON a.id = q.activity_id
        WHERE q.activity_id = %s ORDER BY r.id
    """, (member_id, activity_id)):
        by_id[reply.pop("question_id")]["replies"].append(reply)
    return {"pinned_note": note["body"] if note else None, "questions": questions}


def require_coordination_open(activity):
    if activity["cancelled_at"]:
        fail(409, "This activity is cancelled. Its discussion and pinned note are read-only.")


@app.get("/api/activities/{activity_id}/coordination")
def get_coordination(activity_id: str, db: Database, member: Member):
    lock_activity(db, activity_id, member["id"], read=True)
    return coordination_view(db, activity_id, member["id"])


@app.put("/api/activities/{activity_id}/pinned-note")
def save_pinned_note(activity_id: str, content: Content, db: Database, member: Member):
    require_coordination_open(lock_activity(db, activity_id, member["id"], organizer=True))
    validate_content(content.body, 600)
    db.execute("""
        INSERT INTO activity_pinned_notes (activity_id, body) VALUES (%s, %s)
        ON CONFLICT (activity_id) DO UPDATE SET body = excluded.body
    """, (activity_id, content.body))
    return coordination_view(db, activity_id, member["id"])


@app.delete("/api/activities/{activity_id}/pinned-note")
def remove_pinned_note(activity_id: str, db: Database, member: Member):
    require_coordination_open(lock_activity(db, activity_id, member["id"], organizer=True))
    db.execute("DELETE FROM activity_pinned_notes WHERE activity_id = %s", (activity_id,))
    return coordination_view(db, activity_id, member["id"])


@app.post("/api/activities/{activity_id}/questions", status_code=201)
def ask_question(activity_id: str, content: Content, db: Database, member: Member):
    require_coordination_open(lock_activity(db, activity_id, member["id"]))
    validate_content(content.body, 1200)
    db.execute("INSERT INTO activity_questions (activity_id, author_id, body) VALUES (%s, %s, %s)",
               (activity_id, member["id"], content.body))
    return coordination_view(db, activity_id, member["id"])


@app.post("/api/activities/{activity_id}/questions/{question_id}/replies", status_code=201)
def reply_to_question(activity_id: str, question_id: int, content: Content, db: Database, member: Member):
    activity = lock_activity(db, activity_id, member["id"])
    require_coordination_open(activity)
    validate_content(content.body, 1200)
    question = db.execute("SELECT author_id, withdrawn_at FROM activity_questions WHERE id = %s AND activity_id = %s",
                          (question_id, activity_id)).fetchone()
    if question is None:
        fail(404, "Question not found in this activity.")
    if question["withdrawn_at"]:
        fail(409, "This question has been withdrawn.")
    reply = db.execute("""
        INSERT INTO activity_replies (question_id, author_id, body) VALUES (%s, %s, %s) RETURNING id
    """, (question_id, member["id"], content.body)).fetchone()
    if question["author_id"] != member["id"]:
        notice = db.execute("""
            INSERT INTO activity_updates (activity_id, title, changes, reply_id)
            VALUES (%s, %s, '[]', %s) RETURNING id
        """, (activity_id, activity["title"], reply["id"])).fetchone()
        db.execute("INSERT INTO update_recipients (update_id, member_id) VALUES (%s, %s)",
                   (notice["id"], question["author_id"]))
    return coordination_view(db, activity_id, member["id"])


@app.delete("/api/activities/{activity_id}/questions/{question_id}")
def withdraw_question(activity_id: str, question_id: int, db: Database, member: Member):
    require_coordination_open(lock_activity(db, activity_id, member["id"]))
    if not db.execute("SELECT 1 FROM activity_questions WHERE id = %s AND activity_id = %s",
                      (question_id, activity_id)).fetchone():
        fail(404, "Question not found in this activity.")
    withdraw_content(db, member["id"], "activity_questions", question_id)
    return coordination_view(db, activity_id, member["id"])


@app.delete("/api/activities/{activity_id}/questions/{question_id}/replies/{reply_id}")
def withdraw_reply(activity_id: str, question_id: int, reply_id: int, db: Database, member: Member):
    require_coordination_open(lock_activity(db, activity_id, member["id"]))
    if not db.execute("""
        SELECT 1 FROM activity_replies r JOIN activity_questions q ON q.id = r.question_id
        WHERE r.id = %s AND q.id = %s AND q.activity_id = %s
    """, (reply_id, question_id, activity_id)).fetchone():
        fail(404, "Reply not found in this activity.")
    withdraw_content(db, member["id"], "activity_replies", reply_id)
    return coordination_view(db, activity_id, member["id"])


ACTIVITY_UPDATES = f"""
        SELECT u.id, u.activity_id, u.title, u.changes, r.read_at, reply.question_id,
               u.created_at,
               reply.withdrawn_at IS NOT NULL AS reply_withdrawn,
               CASE WHEN u.is_cancellation THEN 'cancellation'
                    WHEN u.is_publication THEN 'publication'
                    WHEN u.is_waitlist_promotion THEN 'waitlist_promotion'
                    WHEN u.reply_id IS NULL THEN 'schedule' ELSE 'reply' END AS kind
        FROM activity_updates u JOIN update_recipients r ON r.update_id = u.id
        JOIN activities a ON a.id = u.activity_id
        {ACTIVITY_VIEWER}
        LEFT JOIN activity_replies reply ON reply.id = u.reply_id
        WHERE r.member_id = v.id AND {ACTIVITY_ACCESS}
"""


@app.get("/api/updates")
def list_updates(db: Database, member: Member):
    rows = db.execute(ACTIVITY_UPDATES + " ORDER BY u.id DESC", (member["id"],)).fetchall()
    for row in rows:
        row.pop("created_at")
    return rows


@app.get("/api/inbox")
def inbox(db: Database, member: Member):
    # Counts and items use the same database snapshot and recipient filters.
    result = db.execute(f"""
        WITH viewer AS (SELECT %s::text AS id), pending AS (
            SELECT 'friend_request' AS kind, f.id::text AS id, m.name AS title, m.id AS sender_id,
                   NULL::timestamptz AS starts
            FROM friend_requests f JOIN members m ON m.id = f.sender_id, viewer v
            WHERE f.recipient_id = v.id AND f.status = 'pending'
            UNION ALL
            SELECT 'activity_invitation', a.id, a.title, a.organizer_id, a.starts
            FROM activity_invitations ai JOIN activities a ON a.id = ai.activity_id, viewer v
            WHERE ai.member_id = v.id AND ai.declined_at IS NULL AND a.visibility = 'invite_only'
                AND a.cancelled_at IS NULL AND a.starts > statement_timestamp()
                AND NOT EXISTS (SELECT 1 FROM registrations r WHERE r.activity_id = a.id AND r.member_id = v.id)
            UNION ALL
            SELECT 'waitlist_confirmation', a.id, a.title, a.organizer_id, a.starts
            FROM activity_waitlist w JOIN activities a ON a.id = w.activity_id, viewer v
            WHERE w.member_id = v.id AND w.status = 'queued' AND a.visibility = 'public'
                AND w.confirmed_schedule_revision <> a.schedule_revision
                AND a.cancelled_at IS NULL AND a.starts > statement_timestamp()
        ), skill_pending AS (
            SELECT 'skill_request' AS kind, r.id, requester.name AS title, r.requester_id AS sender_id,
                   NULL::timestamptz AS starts, r.note AS proposal,
                   CASE WHEN {skill_exchange.VISIBLE_LISTING}
                        THEN jsonb_build_object('teach', l.teach, 'learn', l.learn, 'description', p.body) END AS listing
            {skill_exchange.REQUEST_JOINS} CROSS JOIN viewer v
            WHERE p.author_id = v.id AND r.status = 'pending'
        ), todo_items AS (
            SELECT to_jsonb(p) AS item, p.starts, p.id FROM pending p
            UNION ALL
            SELECT to_jsonb(s), s.starts, s.id FROM skill_pending s
        ), activity_notices AS ({ACTIVITY_UPDATES}), local_notices AS (
            SELECT 'local_reply' AS kind, r.id, p.id AS post_id,
                   CASE WHEN NOT r.moderation_hidden THEN m.name END AS author, n.read_at,
                   r.created_at, r.withdrawn_at IS NOT NULL AS reply_withdrawn, r.moderation_hidden AS reply_hidden
            FROM local_reply_updates n JOIN local_post_replies r ON r.id = n.reply_id
            JOIN local_posts p ON p.id = r.post_id JOIN members m ON m.id = r.author_id, viewer v
            WHERE p.author_id = v.id AND r.author_id <> v.id
        ), skill_notices AS (
            SELECT 'skill_response' AS kind, r.id, owner.name AS title, r.status, r.notice_read_at AS read_at,
                   r.resolved_at AS created_at
            {skill_exchange.REQUEST_JOINS} CROSS JOIN viewer v
            WHERE r.requester_id = v.id AND r.status IN ('accepted', 'declined')
        ), notices AS (
            SELECT to_jsonb(a) AS item, a.created_at, a.kind, a.id FROM activity_notices a
            UNION ALL
            SELECT to_jsonb(l), l.created_at, l.kind, l.id FROM local_notices l
            UNION ALL
            SELECT to_jsonb(s), s.created_at, s.kind, NULL::bigint FROM skill_notices s
        )
        SELECT (SELECT coalesce(jsonb_agg(item ORDER BY starts NULLS FIRST, id), '[]') FROM todo_items) AS todo,
               (SELECT coalesce(jsonb_agg(item ORDER BY created_at DESC, kind, id DESC, item->>'id'), '[]') FROM notices) AS updates
    """, (member["id"], member["id"])).fetchone()
    result["counts"] = {"todo": len(result["todo"]), "unread": sum(not item["read_at"] for item in result["updates"])}
    return result


@app.put("/api/inbox/local-replies/{reply_id}/read")
def read_local_reply_update(reply_id: int, db: Database, member: Member):
    row = db.execute("""
        UPDATE local_reply_updates n SET read_at = coalesce(n.read_at, clock_timestamp())
        FROM local_post_replies r JOIN local_posts p ON p.id = r.post_id
        WHERE n.reply_id = r.id AND r.id = %s AND p.author_id = %s AND r.author_id <> p.author_id
        RETURNING n.read_at
    """, (reply_id, member["id"])).fetchone()
    if row is None:
        fail(404, "Inbox update not found.")
    return row


@app.put("/api/updates/{update_id}/read")
def read_update(update_id: int, db: Database, member: Member):
    row = db.execute(f"""
        UPDATE update_recipients r SET read_at = coalesce(r.read_at, clock_timestamp())
        FROM activity_updates u JOIN activities a ON a.id = u.activity_id {ACTIVITY_VIEWER}
        WHERE u.id = %s AND r.update_id = u.id AND r.member_id = v.id AND {ACTIVITY_ACCESS}
        RETURNING r.read_at
    """, (member["id"], update_id)).fetchone()
    if row is None:
        fail(404, "Activity update not found.")
    return row


dist = Path(__file__).resolve().parents[1] / "web" / "dist"
app.mount("/", StaticFiles(directory=dist, html=True, check_dir=False), name="web")

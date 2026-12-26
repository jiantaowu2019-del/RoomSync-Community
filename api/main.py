import os
import secrets
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID, uuid4

import psycopg
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

from .setup import DEFAULT_DSN

app = FastAPI(title="RoomSync Community")
SESSION = "roomsync_community_session"
DEMO_PASSWORDS = {"casey": "Casey-local-v1", "zhou": "Zhou-local-v1"}


class Login(BaseModel):
    account: str
    password: str


class Draft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=55)
    kind: Literal["运动", "桌游", "户外", "聚餐", "其他"]
    starts: AwareDatetime
    place: str = Field(min_length=1, max_length=100)
    capacity: int = Field(strict=True, ge=1, le=99)
    note: str = Field(max_length=600)

    @field_validator("title", "place", "note")
    @classmethod
    def valid_activity_text(cls, value, info):
        if (info.field_name != "note" and not value.strip()) or "\x00" in value:
            raise ValueError("Enter valid activity text.")
        return value


class Publication(Draft):
    key: UUID


class Edit(Draft):
    revision: int
    confirm: bool = False


class Content(BaseModel):
    model_config = ConfigDict(extra="forbid")
    body: str


def fail(code, detail):
    raise HTTPException(code, detail)


def connection():
    with psycopg.connect(os.environ.get("ROOMSYNC_DATABASE_URL", DEFAULT_DSN), row_factory=dict_row) as db:
        yield db


Database = Annotated[psycopg.Connection, Depends(connection, scope="function")]


def digest(token):
    return sha256(token.encode()).hexdigest()


def current_member(request: Request, db: Database):
    token = request.cookies.get(SESSION, "")
    member = db.execute("""
        SELECT m.id, m.name FROM sessions s JOIN members m ON m.id = s.member_id
        WHERE token_hash = %s AND expires_at > now()
    """, (digest(token),)).fetchone()
    if member is None:
        fail(401, "Sign in to a local demo account.")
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


@app.post("/api/session")
def login(body: Login, request: Request, response: Response, db: Database):
    expected = DEMO_PASSWORDS.get(body.account)
    if expected is None or not secrets.compare_digest(body.password.encode(), expected.encode()):
        fail(401, "Check your account and password, then try again.")
    member = db.execute("SELECT id, name FROM members WHERE id = %s", (body.account,)).fetchone()
    if member is None:
        fail(503, "Set up the local database first.")
    old = request.cookies.get(SESSION)
    if old:
        db.execute("DELETE FROM sessions WHERE token_hash = %s", (digest(old),))
    token = secrets.token_urlsafe(32)
    db.execute("INSERT INTO sessions (token_hash, member_id) VALUES (%s, %s)", (digest(token), member["id"]))
    response.set_cookie(SESSION, token, max_age=604800, httponly=True, samesite="strict")
    return member


@app.get("/api/session")
def session(member: Member):
    return member


@app.delete("/api/session")
def logout(request: Request, response: Response, db: Database):
    db.execute("DELETE FROM sessions WHERE token_hash = %s", (digest(request.cookies.get(SESSION, "")),))
    response.delete_cookie(SESSION)
    return {"ok": True}


ACTIVITIES = """
    SELECT a.id, a.title, a.kind, a.starts, a.place, a.capacity, a.note, a.organizer_id,
           a.revision, a.cancelled_at IS NOT NULL AS cancelled,
           a.starts <= statement_timestamp() AS started, m.name AS organizer,
           seat_count.active_count, mine.registration, mine.last_cancelled_at
    FROM activities a JOIN members m ON m.id = a.organizer_id
    CROSS JOIN LATERAL (
        SELECT count(*)::int AS active_count FROM registrations r
        WHERE r.activity_id = a.id AND r.cancelled_at IS NULL
    ) seat_count
    CROSS JOIN LATERAL (
        SELECT CASE WHEN bool_or(r.cancelled_at IS NULL) THEN 'joined'
                    WHEN count(*) > 0 THEN 'withdrawn' END AS registration,
               max(r.cancelled_at) AS last_cancelled_at
        FROM registrations r WHERE r.activity_id = a.id AND r.member_id = %s
    ) mine
"""


def activity_view(db, member_id, activity_id):
    a = db.execute(ACTIVITIES + " WHERE a.id = %s", (member_id, activity_id)).fetchone()
    if a is None:
        fail(404, "Activity not found.")
    if a["organizer_id"] == member_id:
        a["roster"] = db.execute("""
            SELECT m.name FROM registrations r JOIN members m ON m.id = r.member_id
            WHERE r.activity_id = %s AND r.cancelled_at IS NULL ORDER BY r.id
        """, (activity_id,)).fetchall()
    return a


@app.get("/api/activities")
def list_activities(db: Database, member: Member,
                    view: Literal["discover", "joined", "hosted"] = "discover",
                    kind: Literal["运动", "桌游", "户外", "聚餐", "其他"] | None = None):
    conditions = {
        "discover": "a.cancelled_at IS NULL AND a.starts > statement_timestamp()",
        "joined": "mine.registration IS NOT NULL",
        "hosted": "a.organizer_id = %s",
    }
    query = ACTIVITIES + " WHERE " + conditions[view]
    args = [member["id"]]
    if view == "hosted":
        args.append(member["id"])
    if kind:
        query += " AND a.kind = %s"
        args.append(kind)
    return db.execute(query + " ORDER BY a.starts, a.id", args).fetchall()


@app.get("/api/activities/{activity_id}")
def detail(activity_id: str, db: Database, member: Member):
    # Keep the organizer's count and roster on the same read snapshot.
    db.execute("SELECT id FROM activities WHERE id = %s FOR SHARE", (activity_id,))
    return activity_view(db, member["id"], activity_id)


def future(starts):
    if starts <= datetime.now(timezone.utc):
        fail(422, "Choose a start time in the future.")


@app.post("/api/activities", status_code=201)
def publish(body: Publication, db: Database, member: Member):
    existing = db.execute("SELECT id, organizer_id FROM activities WHERE publish_key = %s", (body.key,)).fetchone()
    if existing is None:
        future(body.starts)
        existing = db.execute("""
            INSERT INTO activities (id, organizer_id, title, kind, starts, place, capacity, note, publish_key)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (publish_key) DO NOTHING RETURNING id, organizer_id
        """, (uuid4().hex, member["id"], body.title, body.kind, body.starts, body.place, body.capacity,
              body.note, body.key)).fetchone()
        if existing is None:
            existing = db.execute("SELECT id, organizer_id FROM activities WHERE publish_key = %s",
                                  (body.key,)).fetchone()
    if existing["organizer_id"] != member["id"]:
        fail(409, "This publication key has already been used. Preview the activity again.")
    return activity_view(db, member["id"], existing["id"])


def lock_activity(db, activity_id, organizer=None):
    activity = db.execute("SELECT * FROM activities WHERE id = %s FOR UPDATE", (activity_id,)).fetchone()
    if activity is None:
        fail(404, "Activity not found.")
    if organizer and organizer != activity["organizer_id"]:
        fail(403, "Only the organizer can manage this activity.")
    return activity


def require_upcoming(activity):
    if activity["cancelled_at"]:
        fail(409, "This activity is cancelled. Return to the activity details.")
    if activity["starts"] <= datetime.now(timezone.utc):
        fail(409, "This activity has started. Return to the activity details.")


def bump(db, activity_id):
    db.execute("UPDATE activities SET revision = revision + 1 WHERE id = %s", (activity_id,))


@app.put("/api/activities/{activity_id}/registration")
def join(activity_id: str, db: Database, member: Member):
    activity = lock_activity(db, activity_id)
    require_upcoming(activity)
    if activity["organizer_id"] == member["id"]:
        fail(403, "Organizers do not register for their own activities.")
    registered = db.execute("""
        SELECT member_id FROM registrations WHERE activity_id = %s AND cancelled_at IS NULL
    """, (activity_id,)).fetchall()
    if any(row["member_id"] == member["id"] for row in registered):
        return activity_view(db, member["id"], activity_id)
    if len(registered) >= activity["capacity"]:
        fail(409, "The last spot was just taken. You can still view the activity details.")
    db.execute("INSERT INTO registrations (activity_id, member_id) VALUES (%s, %s)", (activity_id, member["id"]))
    bump(db, activity_id)
    return activity_view(db, member["id"], activity_id)


@app.delete("/api/activities/{activity_id}/registration")
def withdraw(activity_id: str, db: Database, member: Member):
    activity = lock_activity(db, activity_id)
    require_upcoming(activity)
    changed = db.execute("""
        UPDATE registrations SET cancelled_at = clock_timestamp()
        WHERE activity_id = %s AND member_id = %s AND cancelled_at IS NULL
    """, (activity_id, member["id"]))
    if changed.rowcount:
        bump(db, activity_id)
    return activity_view(db, member["id"], activity_id)


@app.post("/api/activities/{activity_id}/cancel")
def cancel(activity_id: str, db: Database, member: Member):
    activity = lock_activity(db, activity_id, member["id"])
    if not activity["cancelled_at"]:
        require_upcoming(activity)
        db.execute("""
            UPDATE activities SET cancelled_at = clock_timestamp(), revision = revision + 1 WHERE id = %s
        """, (activity_id,))
    return activity_view(db, member["id"], activity_id)


@app.patch("/api/activities/{activity_id}")
def edit(activity_id: str, body: Edit, db: Database, member: Member):
    activity = lock_activity(db, activity_id, member["id"])
    require_upcoming(activity)
    if body.revision != activity["revision"]:
        fail(409, "The activity or its registrations have changed. Reload the activity and review your changes.")
    future(body.starts)
    active = db.execute("""
        SELECT member_id FROM registrations WHERE activity_id = %s AND cancelled_at IS NULL ORDER BY id
    """, (activity_id,)).fetchall()
    if active and any(getattr(body, key) != activity[key] for key in ("title", "kind", "capacity")):
        fail(409, "People have registered. The title, category and capacity are locked.")

    changes = []
    if body.starts != activity["starts"]:
        changes.append({"field": "starts", "before": activity["starts"].isoformat(), "after": body.starts.isoformat()})
    if body.place != activity["place"]:
        changes.append({"field": "place", "before": activity["place"], "after": body.place})
    if changes and active and not body.confirm:
        return {"review": {"changes": changes, "count": len(active)}}

    db.execute("""
        UPDATE activities SET title = %s, kind = %s, starts = %s, place = %s, capacity = %s,
                              note = %s, revision = revision + 1 WHERE id = %s
    """, (body.title, body.kind, body.starts, body.place, body.capacity, body.note, activity_id))
    if changes and active:
        update = db.execute("""
            INSERT INTO activity_updates (activity_id, revision, title, changes)
            VALUES (%s, %s, %s, %s) RETURNING id
        """, (activity_id, body.revision + 1, body.title, Jsonb(changes))).fetchone()
        with db.cursor() as cursor:
            cursor.executemany("INSERT INTO update_recipients (update_id, member_id) VALUES (%s, %s)",
                               [(update["id"], row["member_id"]) for row in active])
    return {"activity": activity_view(db, member["id"], activity_id), "notified": len(active) if changes else 0}


def coordination_view(db, activity_id):
    note = db.execute("SELECT body FROM activity_pinned_notes WHERE activity_id = %s", (activity_id,)).fetchone()
    questions = db.execute("""
        SELECT q.id, q.body, q.created_at, m.name AS author, q.author_id = a.organizer_id AS organizer
        FROM activity_questions q JOIN members m ON m.id = q.author_id
        JOIN activities a ON a.id = q.activity_id WHERE q.activity_id = %s ORDER BY q.id
    """, (activity_id,)).fetchall()
    by_id = {question["id"]: question for question in questions}
    for question in questions:
        question["replies"] = []
    for reply in db.execute("""
        SELECT r.id, r.question_id, r.body, r.created_at, m.name AS author, r.author_id = a.organizer_id AS organizer
        FROM activity_replies r JOIN activity_questions q ON q.id = r.question_id
        JOIN members m ON m.id = r.author_id JOIN activities a ON a.id = q.activity_id
        WHERE q.activity_id = %s ORDER BY r.id
    """, (activity_id,)):
        by_id[reply.pop("question_id")]["replies"].append(reply)
    return {"pinned_note": note["body"] if note else None, "questions": questions}


def require_coordination_open(activity):
    if activity["cancelled_at"]:
        fail(409, "This activity is cancelled. Its discussion and pinned note are read-only.")


def validate_content(body, limit):
    if not body.strip() or "\x00" in body or len(body) > limit:
        fail(422, f"Enter text between 1 and {limit} characters.")


@app.get("/api/activities/{activity_id}/coordination")
def get_coordination(activity_id: str, db: Database, member: Member):
    if db.execute("SELECT id FROM activities WHERE id = %s FOR SHARE", (activity_id,)).fetchone() is None:
        fail(404, "Activity not found.")
    return coordination_view(db, activity_id)


@app.put("/api/activities/{activity_id}/pinned-note")
def save_pinned_note(activity_id: str, content: Content, db: Database, member: Member):
    require_coordination_open(lock_activity(db, activity_id, member["id"]))
    validate_content(content.body, 600)
    db.execute("""
        INSERT INTO activity_pinned_notes (activity_id, body) VALUES (%s, %s)
        ON CONFLICT (activity_id) DO UPDATE SET body = excluded.body
    """, (activity_id, content.body))
    return coordination_view(db, activity_id)


@app.delete("/api/activities/{activity_id}/pinned-note")
def remove_pinned_note(activity_id: str, db: Database, member: Member):
    require_coordination_open(lock_activity(db, activity_id, member["id"]))
    db.execute("DELETE FROM activity_pinned_notes WHERE activity_id = %s", (activity_id,))
    return coordination_view(db, activity_id)


@app.post("/api/activities/{activity_id}/questions", status_code=201)
def ask_question(activity_id: str, content: Content, db: Database, member: Member):
    require_coordination_open(lock_activity(db, activity_id))
    validate_content(content.body, 1200)
    db.execute("INSERT INTO activity_questions (activity_id, author_id, body) VALUES (%s, %s, %s)",
               (activity_id, member["id"], content.body))
    return coordination_view(db, activity_id)


@app.post("/api/activities/{activity_id}/questions/{question_id}/replies", status_code=201)
def reply_to_question(activity_id: str, question_id: int, content: Content, db: Database, member: Member):
    activity = lock_activity(db, activity_id)
    require_coordination_open(activity)
    validate_content(content.body, 1200)
    question = db.execute("SELECT author_id FROM activity_questions WHERE id = %s AND activity_id = %s",
                          (question_id, activity_id)).fetchone()
    if question is None:
        fail(404, "Question not found in this activity.")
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
    return coordination_view(db, activity_id)


@app.get("/api/updates")
def list_updates(db: Database, member: Member):
    return db.execute("""
        SELECT u.id, u.activity_id, u.title, u.changes, r.read_at, reply.question_id,
               CASE WHEN u.reply_id IS NULL THEN 'schedule' ELSE 'reply' END AS kind
        FROM activity_updates u JOIN update_recipients r ON r.update_id = u.id
        LEFT JOIN activity_replies reply ON reply.id = u.reply_id
        WHERE r.member_id = %s ORDER BY u.id DESC
    """, (member["id"],)).fetchall()


@app.put("/api/updates/{update_id}/read")
def read_update(update_id: int, db: Database, member: Member):
    row = db.execute("""
        UPDATE update_recipients SET read_at = coalesce(read_at, clock_timestamp())
        WHERE update_id = %s AND member_id = %s RETURNING read_at
    """, (update_id, member["id"])).fetchone()
    if row is None:
        fail(404, "Activity update not found.")
    return row


dist = Path(__file__).resolve().parents[1] / "web" / "dist"
app.mount("/", StaticFiles(directory=dist, html=True, check_dir=False), name="web")

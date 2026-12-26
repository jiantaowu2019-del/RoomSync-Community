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
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from .setup import DEFAULT_DSN

app = FastAPI(title="RoomSync Community")
SESSION = "roomsync_community_session"
DEMO_PASSWORDS = {"casey": "Casey-local-v1", "zhou": "Zhou-local-v1"}


class Login(BaseModel):
    account: str
    password: str


class Draft(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    title: str = Field(min_length=1, max_length=55)
    kind: Literal["运动", "桌游", "户外", "聚餐", "其他"]
    starts: AwareDatetime
    place: str = Field(min_length=1, max_length=100)
    capacity: int = Field(strict=True, ge=1, le=99)
    note: str = Field(max_length=600)


class Publication(Draft):
    key: UUID


class Edit(Draft):
    revision: int
    confirm: bool = False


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
        fail(401, "请登录本地体验账号。")
    return member


Member = Annotated[dict, Depends(current_member, scope="function")]


@app.middleware("http")
async def local_origin(request, call_next):
    origin = request.headers.get("origin")
    if request.method not in ("GET", "HEAD", "OPTIONS") and origin and origin != str(request.base_url).rstrip("/"):
        return JSONResponse({"detail": "请从 RoomSync 本地页面提交操作。"}, status_code=403)
    result = await call_next(request)
    if request.url.path.startswith("/api/"):
        result.headers["Cache-Control"] = "no-store"
    return result


@app.post("/api/session")
def login(body: Login, request: Request, response: Response, db: Database):
    expected = DEMO_PASSWORDS.get(body.account)
    if expected is None or not secrets.compare_digest(body.password.encode(), expected.encode()):
        fail(401, "账号或密码有误，请检查后重试。")
    member = db.execute("SELECT id, name FROM members WHERE id = %s", (body.account,)).fetchone()
    if member is None:
        fail(503, "请先初始化本地数据库。")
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
        fail(404, "找不到这场活动。")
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
        fail(422, "请选择未来的开始时间。")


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
        fail(409, "发布凭据已使用，请重新预览。")
    return activity_view(db, member["id"], existing["id"])


def lock_activity(db, activity_id, organizer=None):
    activity = db.execute("SELECT * FROM activities WHERE id = %s FOR UPDATE", (activity_id,)).fetchone()
    if activity is None:
        fail(404, "找不到这场活动。")
    if organizer and organizer != activity["organizer_id"]:
        fail(403, "只有发起者可以管理这场活动。")
    return activity


def require_upcoming(activity):
    if activity["cancelled_at"]:
        fail(409, "活动已取消，请返回活动详情。")
    if activity["starts"] <= datetime.now(timezone.utc):
        fail(409, "活动已开始，请返回活动详情查看当前状态。")


def bump(db, activity_id):
    db.execute("UPDATE activities SET revision = revision + 1 WHERE id = %s", (activity_id,))


@app.put("/api/activities/{activity_id}/registration")
def join(activity_id: str, db: Database, member: Member):
    activity = lock_activity(db, activity_id)
    require_upcoming(activity)
    if activity["organizer_id"] == member["id"]:
        fail(403, "发起者无需报名自己的活动。")
    registered = db.execute("""
        SELECT member_id FROM registrations WHERE activity_id = %s AND cancelled_at IS NULL
    """, (activity_id,)).fetchall()
    if any(row["member_id"] == member["id"] for row in registered):
        return activity_view(db, member["id"], activity_id)
    if len(registered) >= activity["capacity"]:
        fail(409, "最后一个名额已被占用。你仍可查看活动详情。")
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
        fail(409, "活动或报名人数已变化。请重新载入活动后检查更改。")
    future(body.starts)
    active = db.execute("""
        SELECT member_id FROM registrations WHERE activity_id = %s AND cancelled_at IS NULL ORDER BY id
    """, (activity_id,)).fetchall()
    if active and any(getattr(body, key) != activity[key] for key in ("title", "kind", "capacity")):
        fail(409, "已有成员报名，活动名称、类型和名额已锁定。")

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


@app.get("/api/updates")
def list_updates(db: Database, member: Member):
    return db.execute("""
        SELECT u.id, u.activity_id, u.title, u.changes, r.read_at
        FROM activity_updates u JOIN update_recipients r ON r.update_id = u.id
        WHERE r.member_id = %s ORDER BY u.id DESC
    """, (member["id"],)).fetchall()


@app.put("/api/updates/{update_id}/read")
def read_update(update_id: int, db: Database, member: Member):
    row = db.execute("""
        UPDATE update_recipients SET read_at = coalesce(read_at, clock_timestamp())
        WHERE update_id = %s AND member_id = %s RETURNING read_at
    """, (update_id, member["id"])).fetchone()
    if row is None:
        fail(404, "找不到这条活动通知。")
    return row


dist = Path(__file__).resolve().parents[1] / "web" / "dist"
app.mount("/", StaticFiles(directory=dist, html=True, check_dir=False), name="web")

from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from .discussion import validate_content
from .local_posts import lock_post


class Target(BaseModel):
    model_config = ConfigDict(extra="forbid")
    post_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    reply_id: int | None = Field(default=None, strict=True, ge=1, le=9223372036854775807)


class ReportDraft(Target):
    reason: Literal["spam", "harassment", "unsafe", "other"]
    note: str = Field(default="", max_length=300)


class DecisionDraft(Target):
    action: Literal["dismiss", "hide", "restore"]
    reason: str = Field(min_length=1, max_length=300)


REPORT_VIEW = """
    SELECT r.id, r.post_id, r.reply_id, r.reason, r.note, r.created_at,
           CASE WHEN r.decision_id IS NULL THEN 'submitted' ELSE 'reviewed' END AS status,
           d.created_at AS reviewed_at
    FROM content_reports r LEFT JOIN moderation_decisions d ON d.id = r.decision_id
"""


def is_reviewer(db, member_id):
    return db.execute("SELECT 1 FROM community_reviewers WHERE member_id = %s", (member_id,)).fetchone() is not None


def require_reviewer(db, member_id):
    if not is_reviewer(db, member_id):
        raise HTTPException(403, "Reviewer access is required.")


def lock_target(db, body):
    # Serialize submissions, withdrawals and decisions using the thread's existing write lock.
    post = lock_post(db, body.post_id)
    if body.reply_id is None:
        return post
    reply = db.execute("SELECT * FROM local_post_replies WHERE post_id = %s AND id = %s",
                       (body.post_id, body.reply_id)).fetchone()
    if reply is None:
        raise HTTPException(404, "Reply not found on this local post.")
    return reply


def file_report(db, member_id, body):
    target = lock_target(db, body)
    existing = db.execute(REPORT_VIEW + """
        WHERE r.reporter_id = %s AND r.post_id = %s AND r.reply_id IS NOT DISTINCT FROM %s
    """, (member_id, body.post_id, body.reply_id)).fetchone()
    if existing:
        return existing
    if target["withdrawn_at"] or target["moderation_hidden"]:
        raise HTTPException(409, "This content is unavailable for reporting.")
    if "\x00" in body.note:
        raise HTTPException(422, "Enter a valid note.")
    row = db.execute("""
        INSERT INTO content_reports (post_id, reply_id, reporter_id, reason, note)
        VALUES (%s, %s, %s, %s, %s) RETURNING id
    """, (body.post_id, body.reply_id, member_id, body.reason, body.note)).fetchone()
    return db.execute(REPORT_VIEW + " WHERE r.id = %s", (row["id"],)).fetchone()


def own_reports(db, member_id):
    return db.execute(REPORT_VIEW + " WHERE r.reporter_id = %s ORDER BY r.id DESC", (member_id,)).fetchall()


def queue(db):
    return db.execute("""
        WITH targets AS (
            SELECT post_id, reply_id, min(id) AS first_report, count(*) FILTER (WHERE decision_id IS NULL) AS pending
            FROM content_reports GROUP BY post_id, reply_id
        )
        SELECT t.post_id, t.reply_id, t.pending,
               CASE WHEN t.reply_id IS NULL THEN p.body ELSE r.body END AS body,
               CASE WHEN t.reply_id IS NULL THEN p.withdrawn_at ELSE r.withdrawn_at END IS NOT NULL AS withdrawn,
               CASE WHEN t.reply_id IS NULL THEN p.moderation_hidden ELSE r.moderation_hidden END AS hidden,
               CASE WHEN t.reply_id IS NULL THEN NULL ELSE p.body END AS post_body,
               owner.name AS author,
               (SELECT jsonb_agg(jsonb_build_object('id', cr.id, 'reporter', m.name, 'username', m.id,
                           'reason', cr.reason, 'note', cr.note, 'created_at', cr.created_at,
                           'status', CASE WHEN cr.decision_id IS NULL THEN 'submitted' ELSE 'reviewed' END) ORDER BY cr.id)
                FROM content_reports cr JOIN members m ON m.id = cr.reporter_id
                WHERE cr.post_id = t.post_id AND cr.reply_id IS NOT DISTINCT FROM t.reply_id) AS reports,
               (SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'action', d.action, 'reason', d.reason,
                           'actor', m.name, 'created_at', d.created_at) ORDER BY d.id), '[]')
                FROM moderation_decisions d JOIN members m ON m.id = d.actor_id
                WHERE d.post_id = t.post_id AND d.reply_id IS NOT DISTINCT FROM t.reply_id) AS decisions
        FROM targets t JOIN local_posts p ON p.id = t.post_id
        LEFT JOIN local_post_replies r ON r.id = t.reply_id
        JOIN members owner ON owner.id = coalesce(r.author_id, p.author_id)
        ORDER BY (t.pending > 0) DESC, t.first_report DESC
    """).fetchall()


def decide(db, member_id, body):
    validate_content(body.reason, 300)
    target = lock_target(db, body)
    pending = db.execute("""
        SELECT 1 FROM content_reports
        WHERE post_id = %s AND reply_id IS NOT DISTINCT FROM %s AND decision_id IS NULL LIMIT 1
    """, (body.post_id, body.reply_id)).fetchone()
    if body.action == "restore":
        if not target["moderation_hidden"]:
            raise HTTPException(409, "This content is not hidden.")
    elif not pending:
        raise HTTPException(409, "There are no pending reports for this item.")
    elif body.action == "hide" and (target["withdrawn_at"] or target["moderation_hidden"]):
        raise HTTPException(409, "This content is no longer visible. Close the report without action.")

    record = db.execute("""
        INSERT INTO moderation_decisions (post_id, reply_id, actor_id, action, reason)
        VALUES (%s, %s, %s, %s, %s) RETURNING id, created_at
    """, (body.post_id, body.reply_id, member_id, body.action, body.reason)).fetchone()
    if body.action != "restore":
        db.execute("""
            UPDATE content_reports SET decision_id = %s
            WHERE post_id = %s AND reply_id IS NOT DISTINCT FROM %s AND decision_id IS NULL
        """, (record["id"], body.post_id, body.reply_id))
    if body.action != "dismiss":
        hidden = body.action == "hide"
        if body.reply_id is None:
            db.execute("UPDATE local_posts SET moderation_hidden = %s WHERE id = %s", (hidden, body.post_id))
        else:
            db.execute("UPDATE local_post_replies SET moderation_hidden = %s WHERE id = %s", (hidden, body.reply_id))
    return record

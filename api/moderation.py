from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .discussion import validate_content
from .local_posts import clear_accepted_reply, lock_post


class Target(BaseModel):
    model_config = ConfigDict(extra="forbid")
    post_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{32}$")
    reply_id: int | None = Field(default=None, strict=True, ge=1, le=9223372036854775807)
    venue_id: str | None = Field(default=None, max_length=80, pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
    note_id: int | None = Field(default=None, strict=True, ge=1, le=9223372036854775807)

    @model_validator(mode="after")
    def single_target(self):
        if (self.post_id is None) == (self.venue_id is None) or (
            self.post_id and self.note_id is not None
        ) or (self.venue_id and self.reply_id is not None):
            raise ValueError("Choose one report target.")
        return self

    def target_values(self):
        return self.post_id, self.reply_id, self.venue_id, self.note_id


class ReportDraft(Target):
    reason: Literal["spam", "harassment", "unsafe", "other", "wrong_location", "non_public", "misleading"]
    note: str = Field(default="", max_length=300)

    @model_validator(mode="after")
    def reason_matches_target(self):
        if self.reason in ("wrong_location", "non_public") and (not self.venue_id or self.note_id):
            raise ValueError("Choose a reason for the venue itself.")
        if self.reason == "misleading" and not self.note_id:
            raise ValueError("Choose a reason for the venue note.")
        return self


class DecisionDraft(Target):
    action: Literal["dismiss", "hide", "restore"]
    reason: str = Field(min_length=1, max_length=300)


REPORT_VIEW = """
    SELECT r.id, r.post_id, r.reply_id, r.venue_id, r.note_id, p.post_kind, r.reason, r.note, r.created_at,
           CASE WHEN r.decision_id IS NULL THEN 'submitted' ELSE 'reviewed' END AS status,
           d.created_at AS reviewed_at
    FROM content_reports r LEFT JOIN moderation_decisions d ON d.id = r.decision_id
    LEFT JOIN local_posts p ON p.id = r.post_id
"""
TARGET_MATCH = """
    (r.post_id, r.reply_id, r.venue_id, r.note_id) IS NOT DISTINCT FROM (%s::text, %s::bigint, %s::text, %s::bigint)
"""


def is_reviewer(db, member_id):
    return db.execute("SELECT 1 FROM community_reviewers WHERE member_id = %s", (member_id,)).fetchone() is not None


def require_reviewer(db, member_id):
    if not is_reviewer(db, member_id):
        raise HTTPException(403, "Reviewer access is required.")


def lock_target(db, body):
    if body.venue_id:
        venue = db.execute("SELECT moderation_hidden FROM guide_venues WHERE id = %s FOR UPDATE",
                           (body.venue_id,)).fetchone()
        if venue is None:
            raise HTTPException(404, "Venue not found.")
        if body.note_id is None:
            return venue
        note = db.execute("SELECT moderation_hidden FROM guide_notes WHERE venue_id = %s AND id = %s FOR UPDATE",
                          (body.venue_id, body.note_id)).fetchone()
        if note is None:
            raise HTTPException(404, "Note not found on this venue.")
        return {**note, "parent_hidden": venue["moderation_hidden"]}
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
    existing = db.execute(REPORT_VIEW + " WHERE r.reporter_id = %s AND " + TARGET_MATCH,
                          (member_id, *body.target_values())).fetchone()
    if existing:
        return existing
    if body.venue_id and (target["moderation_hidden"] or target.get("parent_hidden")):
        raise HTTPException(404, "Venue or note not found.")
    if target.get("withdrawn_at") or target["moderation_hidden"]:
        raise HTTPException(409, "This content is unavailable for reporting.")
    if "\x00" in body.note:
        raise HTTPException(422, "Enter a valid note.")
    row = db.execute("""
        INSERT INTO content_reports (post_id, reply_id, venue_id, note_id, reporter_id, reason, note)
        VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING id
    """, (*body.target_values(), member_id, body.reason, body.note)).fetchone()
    return db.execute(REPORT_VIEW + " WHERE r.id = %s", (row["id"],)).fetchone()


def own_reports(db, member_id):
    return db.execute(REPORT_VIEW + " WHERE r.reporter_id = %s ORDER BY r.id DESC", (member_id,)).fetchall()


def queue(db):
    return db.execute("""
        WITH targets AS (
            SELECT post_id, reply_id, venue_id, note_id, min(id) AS first_report,
                   count(*) FILTER (WHERE decision_id IS NULL) AS pending
            FROM content_reports GROUP BY post_id, reply_id, venue_id, note_id
        )
        SELECT t.post_id, t.reply_id, t.venue_id, t.note_id, t.pending, p.post_kind, sl.teach, sl.learn,
               CASE WHEN n.id IS NOT NULL THEN n.body WHEN v.id IS NOT NULL THEN v.description
                    WHEN t.reply_id IS NULL THEN p.body ELSE r.body END AS body,
               (CASE WHEN t.reply_id IS NULL THEN p.withdrawn_at ELSE r.withdrawn_at END) IS NOT NULL AS withdrawn,
               coalesce(n.moderation_hidden, v.moderation_hidden, r.moderation_hidden, p.moderation_hidden) AS hidden,
               CASE WHEN t.reply_id IS NULL THEN NULL ELSE p.body END AS post_body,
               coalesce(owner.name, 'Local Guide') AS author,
               v.name AS venue_name, v.address AS venue_address, c.name AS venue_county,
               coalesce(s.evidence_url, v.public_source_url) AS evidence_url,
               n.visit_date,
               (SELECT jsonb_agg(jsonb_build_object('id', cr.id, 'reporter', m.name, 'username', m.id,
                           'reason', cr.reason, 'note', cr.note, 'created_at', cr.created_at,
                           'status', CASE WHEN cr.decision_id IS NULL THEN 'submitted' ELSE 'reviewed' END) ORDER BY cr.id)
                FROM content_reports cr JOIN members m ON m.id = cr.reporter_id
                WHERE (cr.post_id, cr.reply_id, cr.venue_id, cr.note_id)
                    IS NOT DISTINCT FROM (t.post_id, t.reply_id, t.venue_id, t.note_id)) AS reports,
               (SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'action', d.action, 'reason', d.reason,
                           'actor', m.name, 'created_at', d.created_at) ORDER BY d.id), '[]')
                FROM moderation_decisions d JOIN members m ON m.id = d.actor_id
                WHERE (d.post_id, d.reply_id, d.venue_id, d.note_id)
                    IS NOT DISTINCT FROM (t.post_id, t.reply_id, t.venue_id, t.note_id)) AS decisions
        FROM targets t LEFT JOIN local_posts p ON p.id = t.post_id
        LEFT JOIN skill_listings sl ON sl.post_id = p.id
        LEFT JOIN local_post_replies r ON r.id = t.reply_id
        LEFT JOIN guide_venues v ON v.id = t.venue_id
        LEFT JOIN guide_notes n ON n.id = t.note_id
        LEFT JOIN counties c ON c.id = v.county_id
        LEFT JOIN guide_submissions s ON s.published_venue_id = v.id
        LEFT JOIN members owner ON owner.id = coalesce(n.author_id, s.submitter_id, r.author_id, p.author_id)
        ORDER BY (t.pending > 0) DESC, t.first_report DESC
    """).fetchall()


def decide(db, member_id, body):
    validate_content(body.reason, 300)
    target = lock_target(db, body)
    pending = db.execute("SELECT 1 FROM content_reports r WHERE decision_id IS NULL AND " + TARGET_MATCH + " LIMIT 1",
                         body.target_values()).fetchone()
    if body.action == "restore":
        if not target["moderation_hidden"]:
            raise HTTPException(409, "This content is not hidden.")
    elif not pending:
        raise HTTPException(409, "There are no pending reports for this item.")
    elif body.action == "hide" and (target.get("withdrawn_at") or target["moderation_hidden"]):
        raise HTTPException(409, "This content is no longer visible. Close the report without action.")

    record = db.execute("""
        INSERT INTO moderation_decisions (post_id, reply_id, venue_id, note_id, actor_id, action, reason)
        VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING id, created_at
    """, (*body.target_values(), member_id, body.action, body.reason)).fetchone()
    if body.action != "restore":
        db.execute("UPDATE content_reports r SET decision_id = %s WHERE decision_id IS NULL AND " + TARGET_MATCH,
                   (record["id"], *body.target_values()))
    if body.action != "dismiss":
        hidden = body.action == "hide"
        if body.note_id is not None:
            db.execute("UPDATE guide_notes SET moderation_hidden = %s WHERE id = %s", (hidden, body.note_id))
        elif body.venue_id is not None:
            db.execute("UPDATE guide_venues SET moderation_hidden = %s WHERE id = %s", (hidden, body.venue_id))
        elif body.reply_id is None:
            db.execute("UPDATE local_posts SET moderation_hidden = %s WHERE id = %s", (hidden, body.post_id))
        else:
            db.execute("UPDATE local_post_replies SET moderation_hidden = %s WHERE id = %s", (hidden, body.reply_id))
        if hidden and body.post_id is not None:
            clear_accepted_reply(db, body.post_id, body.reply_id)
    return record

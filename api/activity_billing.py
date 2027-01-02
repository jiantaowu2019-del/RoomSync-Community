"""Bind the existing Ledger engine to Community activities and authenticated members."""

import hashlib
import json
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from typing import Annotated
from uuid import UUID

from fastapi import HTTPException
from psycopg import sql
from psycopg.pq import TransactionStatus
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field

from .ledger_core import groups, ledger


class Invitation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    member_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{0,63}$")


class ExpenseDraft(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    description: str = Field(min_length=1, max_length=160, pattern=r"^[^\x00]+$")
    total_minor: int = Field(strict=True, ge=1, le=100_000_000)
    participant_ids: list[Annotated[int, Field(strict=True, ge=1, le=9007199254740991)]] = Field(min_length=2, max_length=100)
    key: UUID


@contextmanager
def ledger_cursor(db):
    with db.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT current_schema() AS community, current_setting('search_path') AS path")
        original = cur.fetchone()
        schema = original["community"] + "_ledger"
        cur.execute("SELECT set_config('search_path', %s, true)", (sql.Identifier(schema).as_string(db),))
        try:
            yield cur
        finally:
            if db.info.transaction_status != TransactionStatus.INERROR:
                cur.execute("SELECT set_config('search_path', %s, true)", (original["path"],))


def initialize(db):
    """Install Ledger in a sibling schema with a single transaction for both domains."""
    with db.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT current_schema() AS name")
        community_schema = cur.fetchone()["name"]
        ledger_schema = community_schema + "_ledger"
        cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (ledger_schema,))
        cur.execute(sql.SQL("CREATE SCHEMA IF NOT EXISTS {}").format(sql.Identifier(ledger_schema)))
    with ledger_cursor(db) as cur:
        cur.execute("""
            CREATE TABLE IF NOT EXISTS schema_migrations (
                name text PRIMARY KEY,
                applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
            )
        """)
        migrations = Path(__file__).with_name("ledger_core") / "migrations"
        for path in sorted(migrations.glob("*.sql")):
            cur.execute("SELECT 1 FROM schema_migrations WHERE name = %s", (path.name,))
            if cur.fetchone() is None:
                cur.execute(path.read_text(encoding="utf-8"))
                cur.execute("INSERT INTO schema_migrations (name) VALUES (%s)", (path.name,))
        cur.execute(sql.SQL("""
            CREATE TABLE IF NOT EXISTS activity_groups (
                activity_id text PRIMARY KEY REFERENCES {}.activities(id),
                group_id bigint NOT NULL UNIQUE REFERENCES groups(id)
            )
        """).format(sql.Identifier(community_schema)))


def ledger_identity(cur, member):
    # The schema is dedicated to Community identities. Its credentials are owned by Community.
    cur.execute("""
        INSERT INTO members (username, display_name, password_hash)
        VALUES (%s, %s, 'Community session only')
        ON CONFLICT (username) DO NOTHING
    """, (member["id"], member["name"]))


def membership(cur, activity_id, member_id):
    cur.execute("""
        SELECT a.group_id, u.id AS actor_id, m.status,
               (SELECT max(event.id) FROM membership_events event
                WHERE event.group_id = a.group_id AND event.member_id = u.id AND event.kind = 'INVITED'
               ) AS invitation_id
        FROM activity_groups a
        LEFT JOIN members u ON u.username = %s
        LEFT JOIN group_memberships m ON m.group_id = a.group_id AND m.member_id = u.id
        WHERE a.activity_id = %s
    """, (member_id, activity_id))
    return cur.fetchone()


def require_membership(cur, activity_id, member_id, *, allow_invited=False):
    row = membership(cur, activity_id, member_id)
    if row is None or row["status"] not in (("active", "invited") if allow_invited else ("active",)):
        raise HTTPException(404, "Activity ledger not found.")
    return row


def read(db, activity, member):
    organizer = activity["organizer_id"] == member["id"]
    with ledger_cursor(db) as cur:
        row = membership(cur, activity["id"], member["id"])
        if row is None and organizer:
            return {"status": "empty"}
        if row is None or row["status"] not in ("active", "invited"):
            raise HTTPException(404, "Activity ledger not found.")
        if row["status"] == "invited":
            return {"status": "invited"}
        group = groups.group_detail(cur, row["group_id"], row["actor_id"])
        expenses = ledger.list_expenses(cur, row["actor_id"], row["group_id"])
    view = {"status": "active", "actor_id": row["actor_id"], "members": group["members"], "expenses": expenses}
    if organizer:
        view["invitees"] = db.execute("""
            SELECT m.id, m.name FROM registrations r JOIN members m ON m.id = r.member_id
            WHERE r.activity_id = %s AND r.cancelled_at IS NULL
            ORDER BY m.name, m.id
        """, (activity["id"],)).fetchall()
    return view


def create(db, activity, member):
    with ledger_cursor(db) as cur:
        if membership(cur, activity["id"], member["id"]) is None:
            ledger_identity(cur, member)
            cur.execute("SELECT id FROM members WHERE username = %s", (member["id"],))
            group = groups.create_group(cur, cur.fetchone()["id"], activity["title"])
            cur.execute("INSERT INTO activity_groups VALUES (%s, %s)", (activity["id"], group["id"]))
    return {"created": True}


def invite(db, activity, member, member_id):
    recipient = db.execute("""
        SELECT m.id, m.name FROM registrations r JOIN members m ON m.id = r.member_id
        WHERE r.activity_id = %s AND r.member_id = %s AND r.cancelled_at IS NULL
    """, (activity["id"], member_id)).fetchone()
    if recipient is None:
        raise HTTPException(404, "Registered attendee not found.")
    with ledger_cursor(db) as cur:
        row = require_membership(cur, activity["id"], member["id"])
        ledger_identity(cur, recipient)
        groups.invite(cur, row["group_id"], row["actor_id"], member_id)
    return {"invited": True}


def accept(db, activity_id, member_id):
    with ledger_cursor(db) as cur:
        row = require_membership(cur, activity_id, member_id, allow_invited=True)
        groups.join(cur, row["group_id"], row["actor_id"], row["invitation_id"])
    return {"accepted": True}


def create_expense(db, activity_id, member_id, draft):
    with ledger_cursor(db) as cur:
        row = require_membership(cur, activity_id, member_id)
        actor_id, group_id = row["actor_id"], row["group_id"]
        participants = sorted(draft.participant_ids)
        canonical = json.dumps([group_id, draft.description, draft.total_minor, participants])
        fingerprint = hashlib.sha256(canonical.encode()).hexdigest()
        key = str(draft.key)
        cur.execute("""
            INSERT INTO idempotency_records (actor_id, request_key, fingerprint)
            VALUES (%s, %s, %s) ON CONFLICT DO NOTHING RETURNING request_key
        """, (actor_id, key, fingerprint))
        if cur.fetchone() is None:
            cur.execute("""
                SELECT fingerprint, response FROM idempotency_records
                WHERE actor_id = %s AND request_key = %s
            """, (actor_id, key))
            previous = cur.fetchone()
            if previous["fingerprint"] != fingerprint:
                raise HTTPException(409, "This request already recorded a different expense.")
            return previous["response"]
        result = ledger.create_group_expense(cur, group_id, actor_id, draft.description,
                                             draft.total_minor, participants, "PAYER")
        cur.execute("""
            UPDATE idempotency_records SET response = %s WHERE actor_id = %s AND request_key = %s
        """, (Jsonb(result), actor_id, key))
        return result


def expense(db, activity_id, member_id, expense_id):
    with ledger_cursor(db) as cur:
        row = require_membership(cur, activity_id, member_id)
        cur.execute("SELECT 1 FROM expenses WHERE id = %s AND group_id = %s", (expense_id, row["group_id"]))
        if cur.fetchone() is None:
            raise HTTPException(404, "Expense not found.")
        return ledger.expense_detail(cur, expense_id, row["actor_id"], SimpleNamespace(recipients={}))

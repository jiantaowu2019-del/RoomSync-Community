"""Initialize and optionally seed a dedicated local database."""
import argparse
import os
from pathlib import Path

import psycopg

from . import activity_billing
from .accounts import password_hash

DEFAULT_DSN = "postgresql://roomsync@127.0.0.1:55436/roomsync_community"
DEMO_PASSWORDS = {"casey": "Casey-local-v1", "zhou": "Zhou-local-v1", "lin": "Lin-local-v1"}
MEMBERS = [
    ("casey", "Casey"), ("zhou", "Zhou"), ("lin", "Lin"), ("jamie", "Jamie"),
    ("mina", "Mina"), ("olivia", "Olivia"), ("alex", "Alex"),
]
EVENTS = [
    ("badminton", "lin", "Weekend Badminton", "sports", 0, 14, "North Sports Hall · Court 2", 6,
     "Rotating doubles. Bring a racket and indoor shoes, and arrive ten minutes early.",
     ("casey", "jamie", "mina", "olivia", "alex")),
    ("boardgames", "mina", "Saturday Board Games", "board_games", 0, 19, "Community Center · Multipurpose Room", 4,
     "We'll start with a short cooperative game and explain the rules at the table.", ("alex", "zhou", "jamie", "lin")),
    ("walk", "jamie", "Riverside Morning Walk", "outdoors", 1, 9, "Riverside Park · East Gate", 8,
     "A four-kilometer out-and-back walk. Bring water and walking shoes.", ("lin", "casey", "olivia")),
    ("lunch", "casey", "Sunday Community Lunch", "food", 1, 12, "Community Center · Dining Area", 8,
     "Bring a snack to share. Water and tableware are available at the venue.", ("zhou", "lin")),
    ("beginnerbadminton", "casey", "Beginner Badminton", "sports", 0, 16, "North Sports Hall · Court 3", 6,
     "A casual doubles session. Bring a racket and indoor shoes.", ()),
]


def add_demo_credential(db, member_id):
    db.execute("""
        INSERT INTO account_credentials (member_id, password_hash, is_demo) VALUES (%s, %s, true)
        ON CONFLICT (member_id) DO NOTHING
    """, (member_id, password_hash(DEMO_PASSWORDS[member_id])))


def seed_demo_members(db):
    for member_id, name in MEMBERS:
        added = db.execute("INSERT INTO members VALUES (%s, %s) ON CONFLICT DO NOTHING RETURNING id",
                           (member_id, name)).fetchone()
        if added and member_id in DEMO_PASSWORDS:
            add_demo_credential(db, member_id)


def seed_guide_venues(db):
    if db.execute("SELECT 1 FROM guide_venues WHERE public_source_url IS NOT NULL LIMIT 1").fetchone():
        raise ValueError("Load fictional fixtures in a separate database from the Queens pilot.")
    db.execute(Path(__file__).with_name("local_guide_fixtures.sql").read_text(encoding="utf-8"))


def seed_queens_pilot(db):
    if db.execute("SELECT 1 FROM guide_venues WHERE is_sample LIMIT 1").fetchone():
        raise ValueError("Load the Queens pilot in a separate database from fictional fixtures.")
    db.execute(Path(__file__).with_name("queens_pilot_venues.sql").read_text(encoding="utf-8"))


def initialize(db, fixtures=False):
    first_account_setup = db.execute("SELECT to_regclass('account_credentials') IS NULL").fetchone()[0]
    for filename in ("schema.sql", "categories.sql", "coordination.sql", "attendance.sql", "regions.sql", "invitations.sql",
                     "local_posts.sql", "accounts.sql", "inbox.sql", "moderation.sql", "cancellation_updates.sql",
                     "activity_follow_through.sql", "meetup.sql", "waitlist.sql", "local_guide.sql", "guide_review.sql",
                     "guide_pilot_source.sql", "neighborhood_help.sql", "skill_exchange.sql"):
        db.execute(Path(__file__).with_name(filename).read_text(encoding="utf-8"))
    activity_billing.initialize(db)
    if first_account_setup:
        # These existing identities could sign in before credentials moved into PostgreSQL.
        existing_demos = db.execute("SELECT id FROM members WHERE id = ANY(%s)", (list(DEMO_PASSWORDS),))
        for (member_id,) in existing_demos:
            add_demo_credential(db, member_id)
    if not fixtures:
        return
    seed_guide_venues(db)
    seed_demo_members(db)
    registered = {member_id for (member_id,) in db.execute(
        "SELECT member_id FROM account_credentials WHERE NOT is_demo"
    )}
    for activity_id, host, title, kind, day, hour, place, capacity, note, members in EVENTS:
        if registered.intersection((host, *members)):
            continue
        result = db.execute("""
            INSERT INTO activities (id, organizer_id, title, kind, starts, place, capacity, note)
            VALUES (%s, %s, %s, %s,
                    (date_trunc('week', now() AT TIME ZONE 'America/New_York')
                      + interval '12 days' + make_interval(days => %s, hours => %s))
                      AT TIME ZONE 'America/New_York', %s, %s, %s)
            ON CONFLICT (id) DO NOTHING RETURNING id
        """, (activity_id, host, title, kind, day, hour, place, capacity, note)).fetchone()
        if result and members:
            with db.cursor() as cursor:
                cursor.executemany("INSERT INTO registrations (activity_id, member_id) VALUES (%s, %s)",
                                   [(activity_id, member) for member in members])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    catalog = parser.add_mutually_exclusive_group()
    catalog.add_argument("--fixtures", action="store_true")
    catalog.add_argument("--pilot-queens", action="store_true", help="Load the sourced Queens pilot directory.")
    parser.add_argument("--demo-accounts", action="store_true", help="Load synthetic sign-ins without venue or activity fixtures.")
    parser.add_argument("--reviewer", help="Grant reviewer access to an existing Community username in the selected database.")
    args = parser.parse_args()
    with psycopg.connect(os.environ.get("ROOMSYNC_DATABASE_URL", DEFAULT_DSN)) as db:
        initialize(db, args.fixtures)
        if args.pilot_queens:
            seed_queens_pilot(db)
        if args.demo_accounts:
            seed_demo_members(db)
        if args.reviewer:
            if not db.execute("SELECT 1 FROM account_credentials WHERE member_id = %s", (args.reviewer,)).fetchone():
                parser.error("The reviewer must be an existing account in the selected database.")
            db.execute("INSERT INTO community_reviewers (member_id) VALUES (%s) ON CONFLICT DO NOTHING", (args.reviewer,))

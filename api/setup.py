"""Initialize and optionally seed a dedicated local database."""
import argparse
import os
from pathlib import Path

import psycopg

DEFAULT_DSN = "postgresql://roomsync@127.0.0.1:55436/roomsync_community"
MEMBERS = [
    ("casey", "Casey"), ("zhou", "Zhou"), ("lin", "Lin"), ("jamie", "Jamie"),
    ("mina", "Mina"), ("olivia", "Olivia"), ("alex", "Alex"),
]
EVENTS = [
    ("badminton", "lin", "Weekend Badminton", "运动", 0, 14, "North Sports Hall · Court 2", 6,
     "Rotating doubles. Bring a racket and indoor shoes, and arrive ten minutes early.",
     ("casey", "jamie", "mina", "olivia", "alex")),
    ("boardgames", "mina", "Saturday Board Games", "桌游", 0, 19, "Community Center · Multipurpose Room", 4,
     "We'll start with a short cooperative game and explain the rules at the table.", ("alex", "zhou", "jamie", "lin")),
    ("walk", "jamie", "Riverside Morning Walk", "户外", 1, 9, "Riverside Park · East Gate", 8,
     "A four-kilometer out-and-back walk. Bring water and walking shoes.", ("lin", "casey", "olivia")),
    ("lunch", "casey", "Sunday Community Lunch", "聚餐", 1, 12, "Community Center · Dining Area", 8,
     "Bring a snack to share. Water and tableware are available at the venue.", ("zhou", "lin")),
    ("beginnerbadminton", "casey", "Beginner Badminton", "运动", 0, 16, "North Sports Hall · Court 3", 6,
     "A casual doubles session. Bring a racket and indoor shoes.", ()),
]


def initialize(db, fixtures=False):
    for filename in ("schema.sql", "coordination.sql", "attendance.sql", "regions.sql", "invitations.sql", "local_posts.sql"):
        db.execute(Path(__file__).with_name(filename).read_text(encoding="utf-8"))
    with db.cursor() as cursor:
        cursor.executemany("INSERT INTO members VALUES (%s, %s) ON CONFLICT DO NOTHING", MEMBERS)
    if not fixtures:
        return
    for activity_id, host, title, kind, day, hour, place, capacity, note, members in EVENTS:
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
    parser.add_argument("--fixtures", action="store_true")
    args = parser.parse_args()
    with psycopg.connect(os.environ.get("ROOMSYNC_DATABASE_URL", DEFAULT_DSN)) as db:
        initialize(db, args.fixtures)

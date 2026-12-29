"""Compare rows before and after two upgrades of a restored Community database."""
import argparse
import json
from pathlib import Path

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict

from api.setup import initialize
from verification.waitlist_trial import safe_database


def verify(dsn):
    safe_database(dsn)
    tables = (
        "members", "activities", "registrations", "activity_invitations", "activity_updates",
        "update_recipients", "activity_outcomes", "activity_meetups", "activity_venue_photos",
        "local_posts", "local_post_replies",
    )
    with psycopg.connect(dsn) as db:
        def snapshot():
            return {
                table: db.execute(sql.SQL("""
                    SELECT to_jsonb(row) - 'schedule_revision' - 'is_waitlist_promotion' FROM {} row ORDER BY 1
                """).format(sql.Identifier(table))).fetchall() for table in tables
            }

        assert db.execute("SELECT to_regclass('activity_waitlist') IS NULL").fetchone()[0]
        before = snapshot()
        assert before["activities"] and before["registrations"] and before["update_recipients"]
        for _ in range(2):
            initialize(db)
            assert snapshot() == before
            assert db.execute("SELECT count(*) FROM activities WHERE schedule_revision <> 1").fetchone()[0] == 0
            assert db.execute("SELECT count(*) FROM activity_updates WHERE is_waitlist_promotion").fetchone()[0] == 0
            assert db.execute("SELECT count(*) FROM activity_waitlist").fetchone()[0] == 0
            assert db.execute("SELECT count(*) FROM waitlist_join_requests").fetchone()[0] == 0
    return {"status": "passed", "database": conninfo_to_dict(dsn)["dbname"], "upgrade_runs": 2,
            "preserved_rows": {table: len(rows) for table, rows in before.items()},
            "retroactive_waitlist_entries": 0, "retroactive_promotion_notices": 0}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dsn", required=True)
    parser.add_argument("--output", type=Path, default=Path("work/waitlist-upgrade.json"))
    args = parser.parse_args()
    result = json.dumps(verify(args.dsn), indent=2)
    args.output.write_text(result + "\n", encoding="utf-8")
    print(result)

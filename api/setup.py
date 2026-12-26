"""Initialize and optionally seed a dedicated local database."""
import argparse
import os
from pathlib import Path

import psycopg

DEFAULT_DSN = "postgresql://roomsync@127.0.0.1:55436/roomsync_community"
MEMBERS = [
    ("casey", "Casey"), ("zhou", "小周"), ("lin", "林然"), ("jamie", "Jamie"),
    ("mina", "Mina"), ("olivia", "Olivia"), ("alex", "Alex"),
]
EVENTS = [
    ("badminton", "lin", "周末羽毛球", "运动", 0, 14, "北区体育馆 · 2 号场", 6,
     "双打轮换，欢迎新手。请穿室内运动鞋，自带球拍，提前 10 分钟在场边集合。",
     ("casey", "jamie", "mina", "olivia", "alex")),
    ("boardgames", "mina", "周六桌游夜", "桌游", 0, 19, "社区活动中心 · 多功能室", 4,
     "从一轮轻量合作桌游开始，现场讲规则。", ("alex", "zhou", "jamie", "lin")),
    ("walk", "jamie", "河边晨走", "户外", 1, 9, "河滨公园 · 东门", 8,
     "沿河往返，约 4 公里。记得带水，穿适合步行的鞋。", ("lin", "casey", "olivia")),
    ("lunch", "casey", "周日社区午餐", "聚餐", 1, 12, "社区中心 · 公共餐区", 8,
     "带一份方便分享的小食。餐区有水和餐具，可以现场自取。", ("zhou", "lin")),
]


def initialize(db, fixtures=False):
    db.execute(Path(__file__).with_name("schema.sql").read_text(encoding="utf-8"))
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
        if result:
            with db.cursor() as cursor:
                cursor.executemany("INSERT INTO registrations (activity_id, member_id) VALUES (%s, %s)",
                                   [(activity_id, member) for member in members])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fixtures", action="store_true")
    args = parser.parse_args()
    with psycopg.connect(os.environ.get("ROOMSYNC_DATABASE_URL", DEFAULT_DSN)) as db:
        initialize(db, args.fixtures)

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator


MEETUP_TODAY = """
    (a.starts AT TIME ZONE 'America/New_York')::date =
    (statement_timestamp() AT TIME ZONE 'America/New_York')::date
"""


class MeetupDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    meeting_point: str = Field(min_length=1, max_length=120)
    recognition: str = Field(default="", max_length=300)

    @field_validator("meeting_point", "recognition")
    @classmethod
    def validate_text(cls, value, info):
        if "\x00" in value or (info.field_name == "meeting_point" and not value.strip()):
            raise ValueError("Enter a valid meeting point or recognition note.")
        return value


def meetup_access(db, activity, member_id):
    host = activity["organizer_id"] == member_id
    registration = None if host else db.execute("""
        SELECT id FROM registrations WHERE activity_id = %s AND member_id = %s AND cancelled_at IS NULL
    """, (activity["id"], member_id)).fetchone()
    if activity["cancelled_at"] or (not host and registration is None):
        raise HTTPException(404, "Meet-up Card unavailable.")
    return host, registration["id"] if registration else None


def meetup_view(db, activity, host, registration_id):
    activity_id = activity["id"]
    card = db.execute("""
        SELECT meeting_point, recognition, host_arrived FROM activity_meetups WHERE activity_id = %s
    """, (activity_id,)).fetchone()
    view = card or {"meeting_point": "", "recognition": "", "host_arrived": False}
    view["arrival_open"] = activity["meetup_today"]
    photo = db.execute("SELECT version FROM activity_venue_photos WHERE activity_id = %s", (activity_id,)).fetchone()
    view["photo_version"] = photo["version"] if photo else None
    if host:
        view["participants"] = db.execute("""
            SELECT r.id, m.name, ar.registration_id IS NOT NULL AS arrived
            FROM registrations r JOIN members m ON m.id = r.member_id
            LEFT JOIN activity_arrivals ar ON ar.registration_id = r.id
            WHERE r.activity_id = %s AND r.cancelled_at IS NULL ORDER BY r.id
        """, (activity_id,)).fetchall()
    else:
        view["my_arrived"] = db.execute("""
            SELECT EXISTS (SELECT 1 FROM activity_arrivals WHERE registration_id = %s) AS arrived
        """, (registration_id,)).fetchone()["arrived"]
    return view


def reset_arrivals(db, activity_id):
    db.execute("UPDATE activity_meetups SET host_arrived = false WHERE activity_id = %s", (activity_id,))
    db.execute("""
        DELETE FROM activity_arrivals ar USING registrations r
        WHERE ar.registration_id = r.id AND r.activity_id = %s
    """, (activity_id,))

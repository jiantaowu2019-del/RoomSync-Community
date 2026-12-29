from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator


class ScheduleConfirmation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schedule_revision: int = Field(ge=1, strict=True)


class WaitlistConsent(ScheduleConfirmation):
    auto_enroll: bool = Field(strict=True)
    request_key: UUID

    @field_validator("auto_enroll")
    @classmethod
    def must_consent(cls, value):
        if not value:
            raise ValueError("Confirm automatic registration to join the waitlist.")
        return value


def promote_eligible(db, activity_id):
    # All callers hold the activity row lock. Queue IDs are allocated under that same lock.
    return db.execute("""
        WITH candidates AS (
            SELECT w.id, w.member_id
            FROM activity_waitlist w JOIN activities a ON a.id = w.activity_id
            WHERE a.id = %(activity_id)s AND a.visibility = 'public' AND a.cancelled_at IS NULL
                AND a.starts > clock_timestamp() AND w.status = 'queued'
                AND w.confirmed_schedule_revision = a.schedule_revision
            ORDER BY w.id
            LIMIT GREATEST(0, (SELECT capacity FROM activities WHERE id = %(activity_id)s) -
                (SELECT count(*) FROM registrations WHERE activity_id = %(activity_id)s AND cancelled_at IS NULL))
        ), seated AS (
            INSERT INTO registrations (activity_id, member_id)
            SELECT %(activity_id)s, member_id FROM candidates ORDER BY id
            RETURNING id, member_id
        )
        UPDATE activity_waitlist w SET status = 'promoted', promoted_registration_id = seated.id
        FROM candidates JOIN seated USING (member_id)
        WHERE w.id = candidates.id
        RETURNING w.member_id
    """, {"activity_id": activity_id}).fetchall()

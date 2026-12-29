ALTER TABLE activities ADD COLUMN IF NOT EXISTS schedule_revision integer NOT NULL DEFAULT 1
    CHECK (schedule_revision >= 1);

CREATE TABLE IF NOT EXISTS activity_waitlist (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    activity_id text NOT NULL REFERENCES activities,
    member_id text NOT NULL REFERENCES members,
    confirmed_schedule_revision integer NOT NULL CHECK (confirmed_schedule_revision >= 1),
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'left', 'promoted')),
    promoted_registration_id bigint UNIQUE REFERENCES registrations,
    CHECK ((status = 'promoted') = (promoted_registration_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS activity_waitlist_one_queued
    ON activity_waitlist (activity_id, member_id) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS activity_waitlist_eligible
    ON activity_waitlist (activity_id, confirmed_schedule_revision, id) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS activity_waitlist_member
    ON activity_waitlist (member_id, activity_id) WHERE status = 'queued';

CREATE TABLE IF NOT EXISTS waitlist_join_requests (
    activity_id text NOT NULL REFERENCES activities,
    member_id text NOT NULL REFERENCES members,
    request_key uuid NOT NULL,
    PRIMARY KEY (activity_id, member_id, request_key)
);

ALTER TABLE activity_updates ADD COLUMN IF NOT EXISTS is_waitlist_promotion boolean NOT NULL DEFAULT false
    CHECK (NOT is_waitlist_promotion OR (NOT is_cancellation AND NOT is_publication
        AND revision IS NOT NULL AND reply_id IS NULL AND changes = '[]'::jsonb));

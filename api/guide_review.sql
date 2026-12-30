ALTER TABLE guide_venues ADD COLUMN IF NOT EXISTS address text;
ALTER TABLE guide_venues ADD COLUMN IF NOT EXISTS moderation_hidden boolean NOT NULL DEFAULT false;
ALTER TABLE guide_notes ADD COLUMN IF NOT EXISTS moderation_hidden boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS guide_note_target ON guide_notes (venue_id, id);

CREATE TABLE IF NOT EXISTS guide_submissions (
    id text PRIMARY KEY,
    submitter_id text NOT NULL REFERENCES members,
    county_id text NOT NULL REFERENCES counties,
    name text NOT NULL,
    neighborhood text NOT NULL,
    street_address text NOT NULL,
    postal_code text NOT NULL,
    sport text NOT NULL CHECK (sport IN ('badminton', 'basketball', 'tennis', 'pickleball')),
    setting text NOT NULL CHECK (setting IN ('indoor', 'outdoor')),
    evidence_url text NOT NULL,
    description text NOT NULL,
    cost text NOT NULL,
    booking text NOT NULL,
    entrance text NOT NULL,
    facilities text NOT NULL,
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'returned', 'approved')),
    published_venue_id text UNIQUE REFERENCES guide_venues,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK ((status = 'approved') = (published_venue_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS guide_submissions_owner ON guide_submissions (submitter_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS guide_submissions_pending ON guide_submissions (updated_at, id) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS guide_submission_decisions (
    submission_id text NOT NULL REFERENCES guide_submissions,
    revision integer NOT NULL CHECK (revision > 0),
    reviewer_id text NOT NULL REFERENCES members,
    action text NOT NULL CHECK (action IN ('approve', 'return')),
    reason text NOT NULL CHECK (char_length(reason) <= 300 AND (action <> 'return' OR char_length(btrim(reason)) > 0)),
    decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (submission_id, revision)
);

ALTER TABLE content_reports ALTER COLUMN post_id DROP NOT NULL;
ALTER TABLE moderation_decisions ALTER COLUMN post_id DROP NOT NULL;
ALTER TABLE content_reports ADD COLUMN IF NOT EXISTS venue_id text REFERENCES guide_venues;
ALTER TABLE content_reports ADD COLUMN IF NOT EXISTS note_id bigint;
ALTER TABLE moderation_decisions ADD COLUMN IF NOT EXISTS venue_id text REFERENCES guide_venues;
ALTER TABLE moderation_decisions ADD COLUMN IF NOT EXISTS note_id bigint;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'content_reports'::regclass AND conname = 'report_one_target') THEN
        ALTER TABLE content_reports
            ADD CONSTRAINT report_one_target CHECK (
                (post_id IS NOT NULL AND venue_id IS NULL AND note_id IS NULL) OR
                (venue_id IS NOT NULL AND post_id IS NULL AND reply_id IS NULL)
            ),
            ADD CONSTRAINT report_guide_note FOREIGN KEY (venue_id, note_id) REFERENCES guide_notes (venue_id, id),
            ADD CONSTRAINT report_reason_for_target CHECK (
                reason IN ('spam', 'harassment', 'unsafe', 'other') OR
                (venue_id IS NOT NULL AND note_id IS NULL AND reason IN ('wrong_location', 'non_public')) OR
                (note_id IS NOT NULL AND reason = 'misleading')
            ),
            DROP CONSTRAINT IF EXISTS content_reports_reason_check,
            DROP CONSTRAINT IF EXISTS content_reports_reporter_id_post_id_reply_id_key;
        ALTER TABLE moderation_decisions
            ADD CONSTRAINT decision_one_target CHECK (
                (post_id IS NOT NULL AND venue_id IS NULL AND note_id IS NULL) OR
                (venue_id IS NOT NULL AND post_id IS NULL AND reply_id IS NULL)
            ),
            ADD CONSTRAINT decision_guide_note FOREIGN KEY (venue_id, note_id) REFERENCES guide_notes (venue_id, id);
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS content_reports_unique_target
    ON content_reports (reporter_id, post_id, reply_id, venue_id, note_id) NULLS NOT DISTINCT;
CREATE INDEX IF NOT EXISTS content_reports_guide_target ON content_reports (venue_id, note_id, id)
    WHERE venue_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS moderation_decisions_guide_target ON moderation_decisions (venue_id, note_id, id)
    WHERE venue_id IS NOT NULL;

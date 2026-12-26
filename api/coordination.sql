CREATE TABLE IF NOT EXISTS activity_pinned_notes (
    activity_id text PRIMARY KEY REFERENCES activities,
    body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 600)
);

CREATE TABLE IF NOT EXISTS activity_questions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    activity_id text NOT NULL REFERENCES activities,
    author_id text NOT NULL REFERENCES members,
    body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1200),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS activity_questions_by_activity ON activity_questions (activity_id, id);

CREATE TABLE IF NOT EXISTS activity_replies (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    question_id bigint NOT NULL REFERENCES activity_questions,
    author_id text NOT NULL REFERENCES members,
    body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1200),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS activity_replies_by_question ON activity_replies (question_id, id);

ALTER TABLE activity_updates ADD COLUMN IF NOT EXISTS reply_id bigint UNIQUE REFERENCES activity_replies;
ALTER TABLE activity_updates ALTER COLUMN revision DROP NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'activity_updates'::regclass AND conname = 'activity_update_has_one_source'
    ) THEN
        ALTER TABLE activity_updates ADD CONSTRAINT activity_update_has_one_source CHECK (
            (revision IS NOT NULL AND reply_id IS NULL) OR (revision IS NULL AND reply_id IS NOT NULL)
        );
    END IF;
END
$$;

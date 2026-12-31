DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
                   WHERE conrelid = 'local_posts'::regclass AND conname = 'local_post_kind_with_skills') THEN
        ALTER TABLE local_posts DROP CONSTRAINT local_post_kind,
            ADD CONSTRAINT local_post_kind_with_skills CHECK (post_kind IN ('general', 'question', 'skill'));
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS skill_listings (
    post_id text PRIMARY KEY REFERENCES local_posts ON DELETE CASCADE,
    teach text NOT NULL CHECK (char_length(teach) BETWEEN 1 AND 160),
    learn text NOT NULL CHECK (char_length(learn) BETWEEN 1 AND 160),
    closed_at timestamptz
);

CREATE TABLE IF NOT EXISTS skill_exchange_requests (
    id text PRIMARY KEY,
    listing_id text NOT NULL REFERENCES skill_listings,
    requester_id text NOT NULL REFERENCES members,
    request_key uuid NOT NULL,
    note text NOT NULL CHECK (char_length(note) BETWEEN 1 AND 300),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'withdrawn')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    resolved_at timestamptz,
    notice_read_at timestamptz,
    UNIQUE (listing_id, requester_id, request_key),
    CHECK ((status = 'pending') = (resolved_at IS NULL)),
    CHECK (notice_read_at IS NULL OR status IN ('accepted', 'declined'))
);

CREATE UNIQUE INDEX IF NOT EXISTS skill_exchange_one_current
    ON skill_exchange_requests (listing_id, requester_id) WHERE status IN ('pending', 'accepted');
CREATE INDEX IF NOT EXISTS skill_exchange_by_requester ON skill_exchange_requests (requester_id, created_at DESC);
CREATE INDEX IF NOT EXISTS skill_exchange_by_listing ON skill_exchange_requests (listing_id, created_at DESC);

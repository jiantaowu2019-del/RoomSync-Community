CREATE TABLE IF NOT EXISTS discover_preferences (
    member_id text PRIMARY KEY REFERENCES members,
    county_id text NOT NULL REFERENCES counties
);

CREATE TABLE IF NOT EXISTS local_posts (
    id text PRIMARY KEY,
    author_id text NOT NULL REFERENCES members,
    county_id text NOT NULL REFERENCES counties,
    body text CHECK (char_length(body) BETWEEN 1 AND 1200),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    withdrawn_at timestamptz,
    activity_id text UNIQUE REFERENCES activities,
    CHECK ((body IS NULL) = (withdrawn_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS local_posts_by_county ON local_posts (county_id, created_at DESC, id);

CREATE TABLE IF NOT EXISTS local_post_replies (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    post_id text NOT NULL REFERENCES local_posts,
    author_id text NOT NULL REFERENCES members,
    body text CHECK (char_length(body) BETWEEN 1 AND 1200),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    withdrawn_at timestamptz,
    CHECK ((body IS NULL) = (withdrawn_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS local_replies_by_post ON local_post_replies (post_id, id);

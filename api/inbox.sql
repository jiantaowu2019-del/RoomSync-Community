ALTER TABLE local_post_replies ADD COLUMN IF NOT EXISTS request_key uuid;
CREATE UNIQUE INDEX IF NOT EXISTS local_reply_request_key
    ON local_post_replies (post_id, author_id, request_key) WHERE request_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS local_reply_updates (
    reply_id bigint PRIMARY KEY REFERENCES local_post_replies ON DELETE CASCADE,
    read_at timestamptz
);
CREATE INDEX IF NOT EXISTS local_posts_by_author ON local_posts (author_id, id);

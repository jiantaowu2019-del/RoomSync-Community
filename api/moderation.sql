ALTER TABLE local_posts ADD COLUMN IF NOT EXISTS moderation_hidden boolean NOT NULL DEFAULT false;
ALTER TABLE local_post_replies ADD COLUMN IF NOT EXISTS moderation_hidden boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS local_reply_target ON local_post_replies (post_id, id);

CREATE TABLE IF NOT EXISTS community_reviewers (
    member_id text PRIMARY KEY REFERENCES members
);

CREATE TABLE IF NOT EXISTS moderation_decisions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    post_id text NOT NULL REFERENCES local_posts,
    reply_id bigint,
    actor_id text NOT NULL REFERENCES members,
    action text NOT NULL CHECK (action IN ('dismiss', 'hide', 'restore')),
    reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 300),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (post_id, reply_id) REFERENCES local_post_replies (post_id, id)
);
CREATE INDEX IF NOT EXISTS moderation_decisions_target ON moderation_decisions (post_id, reply_id, id);

CREATE TABLE IF NOT EXISTS content_reports (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    post_id text NOT NULL REFERENCES local_posts,
    reply_id bigint,
    reporter_id text NOT NULL REFERENCES members,
    reason text NOT NULL CHECK (reason IN ('spam', 'harassment', 'unsafe', 'other')),
    note text NOT NULL CHECK (char_length(note) <= 300),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    decision_id bigint REFERENCES moderation_decisions,
    FOREIGN KEY (post_id, reply_id) REFERENCES local_post_replies (post_id, id),
    UNIQUE NULLS NOT DISTINCT (reporter_id, post_id, reply_id)
);
CREATE INDEX IF NOT EXISTS content_reports_target ON content_reports (post_id, reply_id, id);

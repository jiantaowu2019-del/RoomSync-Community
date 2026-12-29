CREATE TABLE IF NOT EXISTS local_post_subscriptions (
    post_id text NOT NULL REFERENCES local_posts ON DELETE CASCADE,
    member_id text NOT NULL REFERENCES members,
    PRIMARY KEY (post_id, member_id)
);

ALTER TABLE activity_updates ADD COLUMN IF NOT EXISTS is_publication boolean NOT NULL DEFAULT false
    CHECK (NOT is_publication OR (NOT is_cancellation AND revision IS NOT NULL AND revision = 1
                                  AND reply_id IS NULL AND changes = '[]'::jsonb));

CREATE TABLE IF NOT EXISTS activity_outcomes (
    activity_id text PRIMARY KEY REFERENCES activities,
    status text NOT NULL CHECK (status IN ('held', 'not_held')),
    summary text NOT NULL CHECK (char_length(summary) <= 500)
);

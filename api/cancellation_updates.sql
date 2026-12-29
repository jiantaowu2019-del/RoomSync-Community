ALTER TABLE activity_updates ADD COLUMN IF NOT EXISTS is_cancellation boolean NOT NULL DEFAULT false
    CHECK (NOT is_cancellation OR (revision IS NOT NULL AND reply_id IS NULL AND changes = '[]'::jsonb));

CREATE UNIQUE INDEX IF NOT EXISTS activity_updates_one_cancellation ON activity_updates (activity_id)
    WHERE is_cancellation;

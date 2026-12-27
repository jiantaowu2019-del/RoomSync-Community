ALTER TABLE activities ADD COLUMN IF NOT EXISTS map_url text;
ALTER TABLE activity_questions ADD COLUMN IF NOT EXISTS withdrawn_at timestamptz;
ALTER TABLE activity_replies ADD COLUMN IF NOT EXISTS withdrawn_at timestamptz;
ALTER TABLE activity_questions ALTER COLUMN body DROP NOT NULL;
ALTER TABLE activity_replies ALTER COLUMN body DROP NOT NULL;

CREATE TABLE IF NOT EXISTS activity_ledger_links (
    activity_id text PRIMARY KEY REFERENCES activities,
    origin text NOT NULL,
    group_id bigint NOT NULL CHECK (group_id BETWEEN 1 AND 9007199254740991)
);

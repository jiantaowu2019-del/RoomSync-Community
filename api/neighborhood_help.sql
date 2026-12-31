ALTER TABLE local_posts ADD COLUMN IF NOT EXISTS post_kind text NOT NULL DEFAULT 'general';
ALTER TABLE local_posts ADD COLUMN IF NOT EXISTS accepted_reply_id bigint;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
                   WHERE conrelid = 'local_posts'::regclass AND conname = 'local_post_accepted_reply') THEN
        ALTER TABLE local_posts
            ADD CONSTRAINT local_post_kind CHECK (post_kind IN ('general', 'question')),
            ADD CONSTRAINT local_post_question_only CHECK (post_kind = 'question' OR accepted_reply_id IS NULL),
            ADD CONSTRAINT local_post_activity_only CHECK (post_kind = 'general' OR activity_id IS NULL),
            ADD CONSTRAINT local_post_accepted_reply FOREIGN KEY (id, accepted_reply_id)
                REFERENCES local_post_replies (post_id, id);
    END IF;
END $$;

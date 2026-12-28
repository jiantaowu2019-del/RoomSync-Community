-- Map the stored category values from the registration baseline before accepting English IDs.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'activities'::regclass AND conname = 'activities_kind_english_check'
    ) THEN
        ALTER TABLE activities DROP CONSTRAINT activities_kind_check;
        UPDATE activities AS activity SET kind = mapping.current_kind
        FROM (VALUES ('运动', 'sports'), ('桌游', 'board_games'), ('户外', 'outdoors'),
                     ('聚餐', 'food'), ('其他', 'other')) AS mapping(legacy_kind, current_kind)
        WHERE activity.kind = mapping.legacy_kind;
        ALTER TABLE activities ADD CONSTRAINT activities_kind_english_check
            CHECK (kind IN ('sports', 'board_games', 'outdoors', 'food', 'other'));
    END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS friend_requests (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sender_id text NOT NULL REFERENCES members,
    recipient_id text NOT NULL REFERENCES members,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
    CHECK (sender_id <> recipient_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS friend_requests_by_pair
    ON friend_requests (LEAST(sender_id, recipient_id), GREATEST(sender_id, recipient_id));

ALTER TABLE activities ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'public'
    CHECK (visibility IN ('public', 'invite_only'));

CREATE TABLE IF NOT EXISTS activity_invitations (
    activity_id text NOT NULL REFERENCES activities,
    member_id text NOT NULL REFERENCES members,
    declined_at timestamptz,
    PRIMARY KEY (activity_id, member_id)
);
CREATE INDEX IF NOT EXISTS activity_invitations_by_member ON activity_invitations (member_id, activity_id);

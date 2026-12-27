CREATE TABLE IF NOT EXISTS account_credentials (
    member_id text PRIMARY KEY REFERENCES members,
    password_hash text NOT NULL,
    is_demo boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS account_invitations (
    token_hash text PRIMARY KEY,
    created_by text NOT NULL REFERENCES members,
    return_activity_id text REFERENCES activities ON DELETE SET NULL,
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
    redeemed_by text UNIQUE REFERENCES members,
    redeemed_at timestamptz,
    CHECK ((redeemed_by IS NULL) = (redeemed_at IS NULL))
);

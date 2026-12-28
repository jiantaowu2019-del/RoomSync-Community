CREATE TABLE IF NOT EXISTS members (
    id text PRIMARY KEY,
    name text NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash text PRIMARY KEY,
    member_id text NOT NULL REFERENCES members,
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days')
);

CREATE TABLE IF NOT EXISTS activities (
    id text PRIMARY KEY,
    organizer_id text NOT NULL REFERENCES members,
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 55),
    kind text NOT NULL CONSTRAINT activities_kind_english_check
        CHECK (kind IN ('sports', 'board_games', 'outdoors', 'food', 'other')),
    starts timestamptz NOT NULL,
    place text NOT NULL CHECK (char_length(place) BETWEEN 1 AND 100),
    capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 99),
    note text NOT NULL CHECK (char_length(note) <= 600),
    cancelled_at timestamptz,
    revision integer NOT NULL DEFAULT 1,
    publish_key uuid UNIQUE
);
CREATE INDEX IF NOT EXISTS activities_discover ON activities (starts) WHERE cancelled_at IS NULL;

CREATE TABLE IF NOT EXISTS registrations (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    activity_id text NOT NULL REFERENCES activities,
    member_id text NOT NULL REFERENCES members,
    joined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    cancelled_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS registrations_active ON registrations (activity_id, member_id)
    WHERE cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS registrations_member ON registrations (member_id, activity_id);

CREATE TABLE IF NOT EXISTS activity_updates (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    activity_id text NOT NULL REFERENCES activities,
    revision integer NOT NULL,
    title text NOT NULL,
    changes jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (activity_id, revision)
);

CREATE TABLE IF NOT EXISTS update_recipients (
    update_id bigint NOT NULL REFERENCES activity_updates,
    member_id text NOT NULL REFERENCES members,
    read_at timestamptz,
    PRIMARY KEY (update_id, member_id)
);
CREATE INDEX IF NOT EXISTS recipients_member ON update_recipients (member_id, update_id);

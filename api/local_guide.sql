CREATE TABLE IF NOT EXISTS guide_venues (
    id text PRIMARY KEY,
    county_id text NOT NULL REFERENCES counties,
    name text NOT NULL,
    neighborhood text NOT NULL,
    sport text NOT NULL CHECK (sport IN ('badminton', 'basketball', 'tennis', 'pickleball')),
    setting text NOT NULL CHECK (setting IN ('indoor', 'outdoor')),
    description text NOT NULL,
    cost text NOT NULL,
    booking text NOT NULL,
    entrance text NOT NULL,
    facilities text NOT NULL,
    is_sample boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS guide_saves (
    member_id text NOT NULL REFERENCES members,
    venue_id text NOT NULL REFERENCES guide_venues,
    saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (member_id, venue_id)
);

CREATE TABLE IF NOT EXISTS guide_notes (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    venue_id text NOT NULL REFERENCES guide_venues,
    author_id text NOT NULL REFERENCES members,
    topic text NOT NULL CHECK (topic IN ('access', 'cost', 'conditions', 'other')),
    visit_date date NOT NULL,
    body text NOT NULL CHECK (char_length(body) <= 280),
    posted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    request_key uuid,
    UNIQUE (venue_id, author_id, request_key)
);
CREATE INDEX IF NOT EXISTS guide_notes_latest ON guide_notes (venue_id, posted_at DESC, id DESC);

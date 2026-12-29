CREATE TABLE IF NOT EXISTS activity_meetups (
    activity_id text PRIMARY KEY REFERENCES activities,
    meeting_point text NOT NULL DEFAULT '' CHECK (char_length(meeting_point) <= 120),
    recognition text NOT NULL DEFAULT '' CHECK (char_length(recognition) <= 300),
    host_arrived boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS activity_arrivals (
    registration_id bigint PRIMARY KEY REFERENCES registrations
);

CREATE TABLE IF NOT EXISTS activity_venue_photos (
    activity_id text PRIMARY KEY REFERENCES activities,
    version uuid NOT NULL,
    jpeg bytea NOT NULL CHECK (octet_length(jpeg) BETWEEN 1 AND 4194304)
);

CREATE TABLE IF NOT EXISTS states (
    id text PRIMARY KEY,
    name text NOT NULL
);

CREATE TABLE IF NOT EXISTS counties (
    id text PRIMARY KEY,
    state_id text NOT NULL REFERENCES states,
    name text NOT NULL
);

INSERT INTO states (id, name) VALUES ('us-ny', 'New York') ON CONFLICT DO NOTHING;
INSERT INTO counties (id, state_id, name) VALUES
    ('us-ny-queens', 'us-ny', 'Queens County'),
    ('us-ny-kings', 'us-ny', 'Kings County (Brooklyn)'),
    ('us-ny-nassau', 'us-ny', 'Nassau County')
ON CONFLICT DO NOTHING;

ALTER TABLE activities ADD COLUMN IF NOT EXISTS county_id text REFERENCES counties;
CREATE INDEX IF NOT EXISTS activities_by_county ON activities (county_id, starts);

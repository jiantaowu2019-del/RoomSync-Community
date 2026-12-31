INSERT INTO guide_venues
    (id, county_id, name, neighborhood, sport, setting, address, description, cost, booking, entrance, facilities,
     is_sample, public_source_url)
VALUES
    ('pilot-cunningham-tennis', 'us-ny-queens', 'Cunningham Tennis Center', 'Fresh Meadows',
     'tennis', 'indoor', '196-00 Union Turnpike, Fresh Meadows, NY 11366',
     'Tennis at Cunningham Park. NYC Parks lists the center under indoor tennis and describes seasonal outdoor play.',
     '', '', '', '', false, 'https://nycgovparks.org/parks/cunningham-park/facilities/tennis'),
    ('pilot-astoria-tennis', 'us-ny-queens', 'Astoria Park Tennis Courts', 'Astoria',
     'tennis', 'outdoor', '21st Street & Hoyt Avenue, Astoria, NY',
     'Outdoor tennis at Astoria Park.',
     '', '', '', '', false, 'https://nycgovparks.org/parks/astoria-park/facilities/tennis'),
    ('pilot-kissena-basketball', 'us-ny-queens', 'Kissena Park Basketball Courts at 164th Street', 'Flushing',
     'basketball', 'outdoor', '164th Street & Lithonia Avenue, Queens, NY',
     'The Kissena Park basketball courts opposite Lithonia Avenue.',
     '', '', '', '', false, 'https://nycgovparks.org/parks/kissena-park/facilities/basketball')
ON CONFLICT (id) DO NOTHING;

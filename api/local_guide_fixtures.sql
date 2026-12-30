INSERT INTO guide_venues
    (id, county_id, name, neighborhood, sport, setting, description, cost, booking, entrance, facilities, is_sample)
VALUES
    ('queens-shuttle', 'us-ny-queens', 'Queens Shuttle Hall', 'Flushing', 'badminton', 'indoor',
     'A small indoor badminton hall with rental rackets and space for beginner doubles.',
     'Paid court reservation', 'Reserve a court in advance', 'East entrance off the courtyard',
     'Four courts, benches, equipment rentals', true),
    ('astoria-river', 'us-ny-queens', 'Astoria Riverside Courts', 'Astoria', 'basketball', 'outdoor',
     'Open-air courts suited to a casual shootaround or a full pickup game.',
     'Free', 'Walk-up access', 'Use the riverside path', 'Two full courts, water fountain', true),
    ('forest-hills', 'us-ny-queens', 'Forest Hills Tennis Garden', 'Forest Hills', 'tennis', 'outdoor',
     'Three outdoor tennis courts with shaded benches and weekday open play.',
     'Free during weekday open play', 'Weekends by reservation', 'Main gate faces the garden',
     'Three hard courts, shaded seating', true),
    ('brooklyn-fieldhouse', 'us-ny-kings', 'Brooklyn Fieldhouse', 'Sunset Park', 'basketball', 'indoor',
     'Indoor open-gym sessions with a full court and a separate warm-up area.',
     'Drop-in fee', 'Walk-up during open gym', 'Check in at the ground-floor desk', 'One full court, changing rooms', true),
    ('bedford-pickleball', 'us-ny-kings', 'Bedford Pickleball Yard', 'Bedford-Stuyvesant', 'pickleball', 'outdoor',
     'A neighborhood spot for a short game, with markings for two pickleball courts.',
     'Free', 'Walk-up access', 'Gate beside the playground', 'Two courts, bring your own paddles', true),
    ('nassau-racquet', 'us-ny-nassau', 'Nassau Racquet Center', 'Mineola', 'pickleball', 'indoor',
     'Indoor open play with rental paddles and a dedicated beginner session.',
     'Drop-in fee', 'Book an open-play slot', 'Accessible entrance at the west car park', 'Four courts, paddle rentals', true),
    ('hempstead-tennis', 'us-ny-nassau', 'Hempstead Park Tennis Courts', 'Hempstead', 'tennis', 'outdoor',
     'Two outdoor courts near the north entrance, a short walk from the bike racks.',
     'Free', 'Walk-up access', 'Follow the path from the north entrance', 'Two courts, bike racks', true)
ON CONFLICT (id) DO NOTHING;

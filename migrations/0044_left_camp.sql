-- Someone who has left camp and isn't coming back (went home early).
-- Only when: no reason is kept, so nothing about why (illness, family…)
-- is stored. Their scans and bookings stay; they stop being expected at
-- meals from this time, and a scan after it shows a warning.
ALTER TABLE registrations ADD COLUMN left_at TEXT;

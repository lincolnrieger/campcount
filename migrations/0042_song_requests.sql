-- Song requests: participants and leaders ask for songs from their own
-- camp page. The camp switches taking requests on and off; switching it off
-- only hides the Songs tab, the list stays for the managers.
ALTER TABLE events ADD COLUMN song_requests_open INTEGER NOT NULL DEFAULT 0 CHECK (song_requests_open IN (0, 1));

CREATE TABLE song_requests (
  id               TEXT PRIMARY KEY,
  event_id         TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  registration_id  TEXT NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
  title            TEXT NOT NULL,
  artist           TEXT NOT NULL DEFAULT '',
  created_at       TEXT NOT NULL,
  played_at        TEXT
);
CREATE INDEX song_requests_event ON song_requests (event_id, created_at);
CREATE INDEX song_requests_person ON song_requests (registration_id);

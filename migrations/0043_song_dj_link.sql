-- A secret link for the DJ (no account): see the song requests, tick them
-- off as played, take them off. Null: no link. Making a new one ends the old.
ALTER TABLE events ADD COLUMN song_dj_code TEXT;
CREATE UNIQUE INDEX events_song_dj_code ON events (song_dj_code) WHERE song_dj_code IS NOT NULL;

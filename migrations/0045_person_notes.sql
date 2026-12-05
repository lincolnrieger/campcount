-- When someone was withdrawn from the event (for the "Left and withdrawn"
-- report). Cleared when they're restored.
ALTER TABLE registrations ADD COLUMN withdrawn_at TEXT;

-- Notes leaders add about one person while camp runs: an early pickup
-- (who's collecting them and when) or anything else worth remembering
-- ("borrowed a hat from the lost property box"). Shown on the person's page
-- and in Reports. The text is encrypted. Tick a note off when it's sorted
-- (picked up, hat returned). Deleted with the camp's other sensitive data.
CREATE TABLE person_notes (
  id               TEXT PRIMARY KEY,
  event_id         TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  registration_id  TEXT NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
  kind             TEXT NOT NULL CHECK (kind IN ('pickup', 'note')),
  body             TEXT NOT NULL,
  -- Early pickup: when they're being collected (optional).
  due_at           TEXT,
  done_at          TEXT,
  created_by       TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX person_notes_event ON person_notes (event_id, created_at);
CREATE INDEX person_notes_registration ON person_notes (registration_id);

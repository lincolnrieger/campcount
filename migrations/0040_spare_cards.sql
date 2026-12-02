-- Spare cards: lanyards printed before anyone is on them, for people who
-- register on the day or forget their lanyard. An unlinked spare card isn't
-- a credential, so scanners and the lanyard page don't recognise it. Linking
-- it to someone makes it their card (a credential with this card's token and
-- code), and their previous card stops working.
CREATE TABLE spare_cards (
  id                TEXT PRIMARY KEY,
  event_id          TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  -- "Spare 7": counts up per camp.
  number            INTEGER NOT NULL,
  -- The role band printed on it.
  kind              TEXT NOT NULL CHECK (kind IN ('youth', 'adult')),
  token_hash        TEXT NOT NULL UNIQUE,
  token_ciphertext  TEXT NOT NULL,
  -- The printed code, sealed, and its keyed hash (as on credentials).
  short_code        TEXT NOT NULL,
  short_code_key    TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  printed_at        TEXT,
  -- Set once it's linked to someone: the credential it became.
  credential_id     TEXT REFERENCES credentials(id) ON DELETE SET NULL,
  linked_at         TEXT,
  UNIQUE (event_id, number),
  UNIQUE (event_id, short_code_key)
);
CREATE INDEX spare_cards_credential ON spare_cards (credential_id);

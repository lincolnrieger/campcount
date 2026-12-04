-- A role someone holds for the whole camp (Catering, First Aid, Admin…),
-- as opposed to a roster duty at a set time. Free text, so a camp can use
-- its own team names; the app suggests the names already in use.
-- Plain text: it describes a job at camp, not the person.
ALTER TABLE registrations ADD COLUMN weekend_role TEXT NOT NULL DEFAULT '';

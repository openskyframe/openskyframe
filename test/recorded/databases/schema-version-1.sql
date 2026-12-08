-- A household database at schema version 1: the recorded database from before schema versions, as the first
-- migration adopted it. Recorded once, and never recorded again: every later migration is tried on it. It holds a
-- household (administrator password "window garden night lamp", hashed at cost 1024), one paired wall display
-- (cookie value "recorded-wall-display-credential-0123456789"), two single events, a series with a changed and a
-- cancelled occurrence, and one deleted event.
PRAGMA application_id = 1330858822;
PRAGMA user_version = 1;

CREATE TABLE household (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        administrator_hash TEXT NOT NULL,
        administrator_salt TEXT NOT NULL,
        timezone TEXT NOT NULL
      ) STRICT;

CREATE TABLE wall_display (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      credential_hash TEXT NOT NULL UNIQUE,
      pairing_code TEXT UNIQUE,
      pairing_expires_at INTEGER,
      CHECK ((pairing_code IS NULL) = (pairing_expires_at IS NULL))
    ) STRICT;

CREATE TABLE native_calendar (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      visibility TEXT NOT NULL CHECK (visibility IN ('public', 'busy-only', 'hidden')),
      wall_editing INTEGER NOT NULL CHECK (wall_editing IN (0, 1))
    ) STRICT;

CREATE TABLE native_calendar_events (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('timed', 'all-day')),
      starts_at TEXT NOT NULL,
      ends_at TEXT NOT NULL CHECK (ends_at > starts_at),
      title TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT '',
      timezone TEXT,
      revision TEXT NOT NULL DEFAULT 'initial',
      -- A series is an event with a recurrence rule: these four hold it, and a single event's hold nothing.
      -- The weekdays of a weekly series are their English names in lower case, separated by commas.
      recurrence_frequency TEXT CHECK (recurrence_frequency IN ('daily', 'weekly', 'monthly', 'yearly')),
      recurrence_weekdays TEXT,
      recurrence_end_date TEXT,
      recurrence_count INTEGER
    ) STRICT;

CREATE TABLE native_calendar_deleted_events (
      id TEXT PRIMARY KEY
    ) STRICT;

CREATE TABLE native_calendar_recurrence_exceptions (
      series_id TEXT NOT NULL REFERENCES native_calendar_events (id) ON DELETE CASCADE,
      original_date TEXT NOT NULL,
      cancelled INTEGER NOT NULL CHECK (cancelled IN (0, 1)),
      starts_at TEXT,
      ends_at TEXT,
      title TEXT,
      notes TEXT,
      location TEXT,
      PRIMARY KEY (series_id, original_date),
      CHECK (
        (cancelled = 1 AND starts_at IS NULL AND ends_at IS NULL AND title IS NULL AND notes IS NULL AND location IS NULL)
        OR (cancelled = 0 AND starts_at IS NOT NULL AND ends_at > starts_at AND title IS NOT NULL AND notes IS NOT NULL AND location IS NOT NULL)
      )
    ) STRICT, WITHOUT ROWID;

CREATE INDEX native_calendar_changed_occurrences
      ON native_calendar_recurrence_exceptions (ends_at) WHERE cancelled = 0;

INSERT INTO household (singleton, administrator_hash, administrator_salt, timezone) VALUES (1, '63d49878f9996540d79208daac64070b5b7ff9292d129af7eb90be58b009eb5a907c96648dcb7210a3e6525d4108fab3ca7802659564cdcd87d1fe9ab849cf60', '72b3a18c612efd9d1a520cc4c349ba52', 'America/Chicago');
INSERT INTO wall_display (id, credential_hash, pairing_code, pairing_expires_at) VALUES (1, 'c3b09f883f51e1f65ecfb61d1ba7d1f6a3ea23e7c85d1e79c43d099cec961397', NULL, NULL);
INSERT INTO native_calendar (singleton, visibility, wall_editing) VALUES (1, 'public', 1);
INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone, revision, recurrence_frequency, recurrence_weekdays, recurrence_end_date, recurrence_count) VALUES ('5c0e7a52-3d1b-4f86-9a47-6e2f1b0c8d93', 'timed', '2027-06-11T14:30:00.000Z', '2027-06-11T15:15:00.000Z', 'Dentist', 'Bring the forms', 'Main Street', 'America/Chicago', '1efd58ea-3876-4ca1-8b49-62069a7d99c8', NULL, NULL, NULL, NULL);
INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone, revision, recurrence_frequency, recurrence_weekdays, recurrence_end_date, recurrence_count) VALUES ('77777777-7777-4777-8777-777777777771', 'timed', '2027-06-10T21:00:00.000Z', '2027-06-10T22:00:00.000Z', 'Piano lesson', 'Bring the blue book', '', 'America/Chicago', '26144864-776a-4ff0-bfcb-89667932d360', 'weekly', 'monday,thursday', '2027-06-30', NULL);
INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone, revision, recurrence_frequency, recurrence_weekdays, recurrence_end_date, recurrence_count) VALUES ('a84ad401-58aa-41b4-9834-df55a84ca64e', 'all-day', '2027-05-14', '2027-05-15', 'Family picnic', 'Bring a blanket', '', NULL, 'c966636e-c983-4e4a-9fc8-376757020163', NULL, NULL, NULL, NULL);
INSERT INTO native_calendar_deleted_events (id) VALUES ('0b6d2f4e-8a19-4c73-b5e0-9d4a7c1f3e28');
INSERT INTO native_calendar_recurrence_exceptions (series_id, original_date, cancelled, starts_at, ends_at, title, notes, location) VALUES ('77777777-7777-4777-8777-777777777771', '2027-06-14', 0, '2027-06-18T23:30:00.000Z', '2027-06-19T01:00:00.000Z', 'Recital', 'Bring the black folder', 'Town hall');
INSERT INTO native_calendar_recurrence_exceptions (series_id, original_date, cancelled, starts_at, ends_at, title, notes, location) VALUES ('77777777-7777-4777-8777-777777777771', '2027-06-21', 1, NULL, NULL, NULL, NULL, NULL);

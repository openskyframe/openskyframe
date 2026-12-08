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

INSERT INTO native_calendar (singleton, visibility, wall_editing) VALUES (1, 'public', 0);

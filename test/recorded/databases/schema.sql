PRAGMA application_id = 1330858822;
PRAGMA user_version = 27;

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
      pairing_expires_at INTEGER, theme TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark')), effects TEXT NOT NULL DEFAULT 'full' CHECK (effects IN ('full', 'reduced')), when_idle TEXT NOT NULL DEFAULT 'both' CHECK (when_idle IN ('both', 'screensaver', 'dark')), screensaver_after_minutes INTEGER NOT NULL DEFAULT 10 CHECK (screensaver_after_minutes BETWEEN 1 AND 1440), dark_after_minutes INTEGER NOT NULL DEFAULT 360
      CHECK (dark_after_minutes BETWEEN 1 AND 1440 AND (when_idle <> 'both' OR dark_after_minutes > screensaver_after_minutes)), night_from TEXT CHECK (night_from IS NULL OR (night_from GLOB '[0-2][0-9]:[0-5][0-9]' AND night_from < '24:00')), night_to TEXT
      CHECK ((night_from IS NULL) = (night_to IS NULL) AND (night_to IS NULL OR (night_to GLOB '[0-2][0-9]:[0-5][0-9]' AND night_to < '24:00') AND night_to <> night_from)),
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

CREATE TABLE backup_public_key (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      public_key TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      set_up_at INTEGER NOT NULL
    ) STRICT;

CREATE TABLE backup_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL CHECK (kind IN ('scheduled', 'on-demand', 'pre-update')),
      started_at INTEGER NOT NULL,
      ended_at INTEGER CHECK (ended_at >= started_at),
      outcome TEXT NOT NULL CHECK (outcome IN ('running', 'succeeded', 'failed')),
      archive_name TEXT,
      archive_size INTEGER,
      key_fingerprint TEXT,
      failure_reason TEXT CHECK (failure_reason IN (
        'not-set-up', 'destination-unavailable', 'destination-not-confirmed', 'destination-not-writable',
        'copy-failed-integrity-check', 'archive-not-verified', 'interrupted'
      )),
      CHECK ((outcome = 'running') = (ended_at IS NULL)),
      CHECK (
        (outcome = 'running' AND failure_reason IS NULL AND archive_name IS NULL AND archive_size IS NULL)
        OR (outcome = 'succeeded' AND failure_reason IS NULL AND archive_name IS NOT NULL AND archive_size IS NOT NULL AND key_fingerprint IS NOT NULL)
        OR (outcome = 'failed' AND failure_reason IS NOT NULL)
      )
    ) STRICT;

CREATE TABLE backup_manifest (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      application_version TEXT NOT NULL,
      schema_version INTEGER NOT NULL,
      made_at INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('scheduled', 'on-demand', 'pre-update')),
      key_fingerprint TEXT NOT NULL
    ) STRICT;

CREATE TABLE update_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      outcome TEXT NOT NULL CHECK (outcome IN ('not-started', 'completed', 'rolled-back')),
      from_version TEXT NOT NULL,
      from_schema_version INTEGER NOT NULL,
      to_version TEXT,
      to_schema_version INTEGER,
      held_at INTEGER,
      recorded_at INTEGER NOT NULL,
      reason TEXT,
      backup_failure_reason TEXT CHECK (backup_failure_reason IN (
        'not-set-up', 'destination-unavailable', 'destination-not-confirmed', 'destination-not-writable',
        'copy-failed-integrity-check', 'archive-not-verified', 'interrupted'
      )),
      CHECK ((outcome = 'completed') = (reason IS NULL)),
      CHECK (outcome <> 'not-started' OR reason IN (
        'not-enough-free-space', 'database-failed-integrity-check', 'pre-update-backup-failed', 'rollback-copy-not-written',
        'hold-not-written'
      )),
      CHECK ((reason IS 'pre-update-backup-failed') = (backup_failure_reason IS NOT NULL))
    ) STRICT;

CREATE TABLE recovery_key_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      checked_at INTEGER NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN (
        'opens-newest-archive', 'opens-only-older-archives', 'opens-no-archive-held', 'archive-damaged', 'no-archive-yet'
      ))
    ) STRICT;

CREATE TABLE backup_destination_confirmations (
      path TEXT PRIMARY KEY,
      confirmed_at INTEGER NOT NULL
    ) STRICT;

CREATE TABLE restored_household (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      archive_name TEXT NOT NULL,
      archive_made_at INTEGER NOT NULL,
      restored_at INTEGER NOT NULL,
      settings_put_back_at INTEGER,
      dismissed_at INTEGER
    ) STRICT;

CREATE TABLE household_profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      colour TEXT NOT NULL CHECK (colour IN ('sky', 'teal', 'violet', 'rose', 'indigo', 'moss', 'clay', 'slate')),
      position INTEGER NOT NULL UNIQUE
    ) STRICT;

CREATE TABLE native_calendar_event_profiles (
      event_id TEXT NOT NULL REFERENCES native_calendar_events (id) ON DELETE CASCADE,
      profile_id TEXT NOT NULL REFERENCES household_profiles (id) ON DELETE CASCADE,
      PRIMARY KEY (event_id, profile_id)
    ) STRICT, WITHOUT ROWID;

CREATE INDEX native_calendar_events_of_profile ON native_calendar_event_profiles (profile_id);

CREATE TABLE native_calendar_exception_profiles (
      series_id TEXT NOT NULL,
      original_date TEXT NOT NULL,
      profile_id TEXT NOT NULL REFERENCES household_profiles (id) ON DELETE CASCADE,
      PRIMARY KEY (series_id, original_date, profile_id),
      FOREIGN KEY (series_id, original_date)
        REFERENCES native_calendar_recurrence_exceptions (series_id, original_date) ON DELETE CASCADE
    ) STRICT, WITHOUT ROWID;

CREATE INDEX native_calendar_exceptions_of_profile ON native_calendar_exception_profiles (profile_id);

CREATE TABLE wall_display_hidden_profiles (
      display_id INTEGER NOT NULL REFERENCES wall_display (id) ON DELETE CASCADE,
      profile_id TEXT REFERENCES household_profiles (id) ON DELETE CASCADE
    ) STRICT;

CREATE UNIQUE INDEX wall_display_hidden_profiles_once ON wall_display_hidden_profiles (display_id, IFNULL(profile_id, ''));

CREATE INDEX wall_display_hidden_profiles_of_profile ON wall_display_hidden_profiles (profile_id);

CREATE TABLE integration_secrets (
      name TEXT PRIMARY KEY,
      live_credential TEXT,
      setting_to_keep TEXT,
      CHECK (live_credential IS NULL OR setting_to_keep IS NULL)
    ) STRICT;

CREATE TABLE wall_layout (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      navigation_position TEXT NOT NULL CHECK (navigation_position IN ('top', 'bottom')),
      revision TEXT NOT NULL
    , calendar_only INTEGER NOT NULL DEFAULT 0 CHECK (calendar_only IN (0, 1))) STRICT;

CREATE TABLE wall_layout_region (
      region TEXT PRIMARY KEY CHECK (region IN ('top', 'right', 'bottom', 'left')),
      turned_on INTEGER NOT NULL CHECK (turned_on IN (0, 1)),
      size TEXT NOT NULL CHECK (size IN ('narrow', 'medium', 'wide', 'short', 'tall'))
    ) STRICT;

CREATE TABLE wall_widget_placement (
      region TEXT NOT NULL REFERENCES wall_layout_region (region),
      position INTEGER NOT NULL CHECK (position >= 0),
      type TEXT NOT NULL,
      size TEXT NOT NULL CHECK (size IN ('small', 'medium', 'large')),
      options TEXT NOT NULL,
      PRIMARY KEY (region, position)
    ) STRICT;

CREATE TABLE wall_pin (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      pin_hash TEXT NOT NULL,
      pin_salt TEXT NOT NULL
    ) STRICT;

CREATE TABLE shared_lists (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      revision TEXT NOT NULL
    ) STRICT;

CREATE TABLE shared_list_items (
      id TEXT PRIMARY KEY,
      list_id TEXT NOT NULL REFERENCES shared_lists (id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      position INTEGER NOT NULL,
      checked_at INTEGER
    ) STRICT;

CREATE INDEX shared_list_items_in_order ON shared_list_items (list_id, position);

CREATE TABLE meal_slots (
      date TEXT NOT NULL,
      slot TEXT NOT NULL CHECK (slot IN ('breakfast', 'lunch', 'dinner', 'snack')),
      entry TEXT,
      revision TEXT NOT NULL,
      PRIMARY KEY (date, slot)
    ) STRICT;

CREATE TABLE meal_overlay (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      shown INTEGER NOT NULL CHECK (shown IN (0, 1))
    ) STRICT;

CREATE TABLE chore_definitions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      notes TEXT NOT NULL,
      first_date TEXT NOT NULL,
      caught_up_to TEXT,
      revision TEXT NOT NULL
    , schedule TEXT NOT NULL DEFAULT 'daily' CHECK (schedule IN ('once', 'daily', 'weekly')), weekdays TEXT NOT NULL DEFAULT '', archived_on TEXT, profile_id TEXT REFERENCES household_profiles (id), deleted_profile_name TEXT CHECK (deleted_profile_name IS NULL OR profile_id IS NULL)) STRICT;

CREATE TABLE chore_occurrences (
      definition_id TEXT NOT NULL REFERENCES chore_definitions (id),
      due_date TEXT NOT NULL,
      completed_at INTEGER, skipped_at INTEGER CHECK (skipped_at IS NULL OR completed_at IS NULL), profile_id TEXT REFERENCES household_profiles (id), deleted_profile_name TEXT CHECK (deleted_profile_name IS NULL OR profile_id IS NULL),
      PRIMARY KEY (definition_id, due_date)
    ) STRICT;

CREATE TABLE recognized_browser (
      token_hash TEXT PRIMARY KEY CHECK (length(token_hash) = 64),
      issued_at INTEGER NOT NULL
    ) STRICT;

INSERT INTO native_calendar (singleton, visibility, wall_editing) VALUES (1, 'public', 0);

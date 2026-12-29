-- A household database at schema version 27: the recorded database at schema version 26, brought forward by migration
-- 27 (night hours), with the paired wall display then given night hours from 10:00 PM to 6:00 AM. Recorded once, and never recorded again: every later migration is tried on it.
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

INSERT INTO household (singleton, administrator_hash, administrator_salt, timezone) VALUES (1, '63d49878f9996540d79208daac64070b5b7ff9292d129af7eb90be58b009eb5a907c96648dcb7210a3e6525d4108fab3ca7802659564cdcd87d1fe9ab849cf60', '72b3a18c612efd9d1a520cc4c349ba52', 'America/Chicago');
INSERT INTO wall_display (id, credential_hash, pairing_code, pairing_expires_at, theme, effects, when_idle, screensaver_after_minutes, dark_after_minutes, night_from, night_to) VALUES (1, 'c3b09f883f51e1f65ecfb61d1ba7d1f6a3ea23e7c85d1e79c43d099cec961397', NULL, NULL, 'light', 'full', 'dark', 10, 90, '22:00', '06:00');
INSERT INTO native_calendar (singleton, visibility, wall_editing) VALUES (1, 'public', 1);
INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone, revision, recurrence_frequency, recurrence_weekdays, recurrence_end_date, recurrence_count) VALUES ('5c0e7a52-3d1b-4f86-9a47-6e2f1b0c8d93', 'timed', '2027-06-11T14:30:00.000Z', '2027-06-11T15:15:00.000Z', 'Dentist', 'Bring the forms', 'Main Street', 'America/Chicago', '1efd58ea-3876-4ca1-8b49-62069a7d99c8', NULL, NULL, NULL, NULL);
INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone, revision, recurrence_frequency, recurrence_weekdays, recurrence_end_date, recurrence_count) VALUES ('77777777-7777-4777-8777-777777777771', 'timed', '2027-06-10T21:00:00.000Z', '2027-06-10T22:00:00.000Z', 'Piano lesson', 'Bring the blue book', '', 'America/Chicago', '26144864-776a-4ff0-bfcb-89667932d360', 'weekly', 'monday,thursday', '2027-06-30', NULL);
INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone, revision, recurrence_frequency, recurrence_weekdays, recurrence_end_date, recurrence_count) VALUES ('a84ad401-58aa-41b4-9834-df55a84ca64e', 'all-day', '2027-05-14', '2027-05-15', 'Family picnic', 'Bring a blanket', '', NULL, 'c966636e-c983-4e4a-9fc8-376757020163', NULL, NULL, NULL, NULL);
INSERT INTO native_calendar_deleted_events (id) VALUES ('0b6d2f4e-8a19-4c73-b5e0-9d4a7c1f3e28');
INSERT INTO native_calendar_recurrence_exceptions (series_id, original_date, cancelled, starts_at, ends_at, title, notes, location) VALUES ('77777777-7777-4777-8777-777777777771', '2027-06-14', 0, '2027-06-18T23:30:00.000Z', '2027-06-19T01:00:00.000Z', 'Recital', 'Bring the black folder', 'Town hall');
INSERT INTO native_calendar_recurrence_exceptions (series_id, original_date, cancelled, starts_at, ends_at, title, notes, location) VALUES ('77777777-7777-4777-8777-777777777771', '2027-06-21', 1, NULL, NULL, NULL, NULL, NULL);
INSERT INTO backup_public_key (singleton, public_key, fingerprint, set_up_at) VALUES (1, 'age1zvkyg2lqzraa2lnjvqej32nkuu0ues2s82hzrye869xeexvn73equnujwj', '6a80-4773-9828-40fa', 1796000000000);
INSERT INTO backup_runs (id, kind, started_at, ended_at, outcome, archive_name, archive_size, key_fingerprint, failure_reason) VALUES (1, 'on-demand', 1796000100000, 1796000101000, 'succeeded', 'openskyframe-on-demand-2026-12-01T03-35-00.000Z.sqlite3.gz.age', 20480, '6a80-4773-9828-40fa', NULL);
INSERT INTO backup_runs (id, kind, started_at, ended_at, outcome, archive_name, archive_size, key_fingerprint, failure_reason) VALUES (2, 'on-demand', 1796000200000, 1796000200500, 'failed', NULL, NULL, '6a80-4773-9828-40fa', 'destination-not-writable');
INSERT INTO update_records (id, outcome, from_version, from_schema_version, to_version, to_schema_version, held_at, recorded_at, reason, backup_failure_reason) VALUES (1, 'not-started', '0.1.0-dev', 3, NULL, NULL, NULL, 1796000300000, 'pre-update-backup-failed', 'destination-not-writable');
INSERT INTO recovery_key_checks (id, checked_at, outcome) VALUES (1, 1796000400000, 'opens-newest-archive');
INSERT INTO backup_destination_confirmations (path, confirmed_at) VALUES ('/mnt/household-backups', 1796000500000);
INSERT INTO restored_household (singleton, archive_name, archive_made_at, restored_at, settings_put_back_at, dismissed_at) VALUES (1, 'openskyframe-scheduled-2026-11-30T09-00-00.000Z.sqlite3.gz.age', 1796000400000, 1796000600000, 1796000700000, NULL);
INSERT INTO household_profiles (id, name, colour, position) VALUES ('3b7e2c90-5d14-4f6a-9e21-8c0d4a6f1b57', 'Parent', 'teal', 1);
INSERT INTO household_profiles (id, name, colour, position) VALUES ('9f0e1d2c-3b4a-4596-8778-695a4b3c2d1e', 'Grandparent', 'slate', 3);
INSERT INTO household_profiles (id, name, colour, position) VALUES ('c41f8a2e-7b63-4d09-a5e8-2f9d6b0c3e71', 'Teen', 'rose', 2);
INSERT INTO native_calendar_event_profiles (event_id, profile_id) VALUES ('5c0e7a52-3d1b-4f86-9a47-6e2f1b0c8d93', 'c41f8a2e-7b63-4d09-a5e8-2f9d6b0c3e71');
INSERT INTO native_calendar_event_profiles (event_id, profile_id) VALUES ('77777777-7777-4777-8777-777777777771', '3b7e2c90-5d14-4f6a-9e21-8c0d4a6f1b57');
INSERT INTO native_calendar_exception_profiles (series_id, original_date, profile_id) VALUES ('77777777-7777-4777-8777-777777777771', '2027-06-14', 'c41f8a2e-7b63-4d09-a5e8-2f9d6b0c3e71');
INSERT INTO wall_display_hidden_profiles (display_id, profile_id) VALUES (1, '9f0e1d2c-3b4a-4596-8778-695a4b3c2d1e');
INSERT INTO integration_secrets (name, live_credential, setting_to_keep) VALUES ('recorded-integration.client-secret', NULL, 'ln03NSz7JDws3FiXs5dXN7U+15V1l16V83k9ESTfj8n85zyiGuIwA1J/PyvKl4wRm3PQFxi+LS3L/u9te0j/hsDVrGrK4p7fpg==');
INSERT INTO integration_secrets (name, live_credential, setting_to_keep) VALUES ('recorded-integration.token', '1DJe5ft0PzksURN1IoSiYCBnFTSDZV7pz1otsD5Kn6Xky5eNLEyQN9M6QK1l/lRGpMMPd8Ovoam6MuRup2txEiw=', NULL);
INSERT INTO wall_layout (singleton, navigation_position, revision, calendar_only) VALUES (1, 'top', '9d4c1e7a-2f38-4b65-8a90-3e5f7c1b2d64', 1);
INSERT INTO wall_layout_region (region, turned_on, size) VALUES ('bottom', 0, 'medium');
INSERT INTO wall_layout_region (region, turned_on, size) VALUES ('left', 1, 'wide');
INSERT INTO wall_layout_region (region, turned_on, size) VALUES ('right', 0, 'medium');
INSERT INTO wall_layout_region (region, turned_on, size) VALUES ('top', 0, 'medium');
INSERT INTO wall_widget_placement (region, position, type, size, options) VALUES ('left', 0, 'clock', 'medium', '{"tapReturnsToToday":"off"}');
INSERT INTO wall_widget_placement (region, position, type, size, options) VALUES ('left', 1, 'chores', 'small', '{}');
INSERT INTO wall_pin (singleton, pin_hash, pin_salt) VALUES (1, '02240f554e1e64305b9778341b7dea09efdd21a267b61590ede158bab011c549896f479179b3802e7ce0cf05f295395f2b3c61e9eb62be3651c3331f00bd7fa6', '5f1e9a3c7b2d4e6f8a0c1b3d5e7f9a2b');
INSERT INTO shared_lists (id, name, revision) VALUES ('4e8a1c2d-6b3f-4a5e-9d7c-0f1e2a3b4c5d', 'Groceries', '8c2d4e6f-1a3b-4c5d-8e7f-9a0b1c2d3e4f');
INSERT INTO shared_lists (id, name, revision) VALUES ('b5c6d7e8-9f0a-4b1c-8d2e-3f4a5b6c7d8e', 'Packing', 'e1f2a3b4-c5d6-4e7f-8a9b-0c1d2e3f4a5b');
INSERT INTO shared_list_items (id, list_id, text, position, checked_at) VALUES ('0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', '4e8a1c2d-6b3f-4a5e-9d7c-0f1e2a3b4c5d', 'Milk', 1, NULL);
INSERT INTO shared_list_items (id, list_id, text, position, checked_at) VALUES ('1b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e', '4e8a1c2d-6b3f-4a5e-9d7c-0f1e2a3b4c5d', 'Eggs', 2, 1796000800000);
INSERT INTO shared_list_items (id, list_id, text, position, checked_at) VALUES ('2c3d4e5f-6a7b-4c8d-ae9f-1a2b3c4d5e6f', '4e8a1c2d-6b3f-4a5e-9d7c-0f1e2a3b4c5d', 'Bread', 3, NULL);
INSERT INTO meal_slots (date, slot, entry, revision) VALUES ('2027-06-06', 'breakfast', 'Pancakes', '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a');
INSERT INTO meal_slots (date, slot, entry, revision) VALUES ('2027-06-10', 'dinner', 'Tacos, rice and salad', '5f6a7b8c-9d0e-4f1a-9b2c-3d4e5f6a7b8c');
INSERT INTO meal_slots (date, slot, entry, revision) VALUES ('2027-06-10', 'lunch', NULL, '7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e');
INSERT INTO meal_overlay (singleton, shown) VALUES (1, 1);
INSERT INTO chore_definitions (id, title, notes, first_date, caught_up_to, revision, schedule, weekdays, archived_on, profile_id, deleted_profile_name) VALUES ('1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', 'Take the bins out', '', '2027-06-08', '2027-06-10', '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b', 'weekly', 'monday,thursday', '2027-06-10', NULL, 'Lodger');
INSERT INTO chore_definitions (id, title, notes, first_date, caught_up_to, revision, schedule, weekdays, archived_on, profile_id, deleted_profile_name) VALUES ('3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f', 'Tidy the spare room', 'Fresh sheets', '2027-06-13', '2027-06-10', '4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a', 'once', '', NULL, 'c41f8a2e-7b63-4d09-a5e8-2f9d6b0c3e71', NULL);
INSERT INTO chore_definitions (id, title, notes, first_date, caught_up_to, revision, schedule, weekdays, archived_on, profile_id, deleted_profile_name) VALUES ('6d7e8f9a-0b1c-4d2e-8f3a-4b5c6d7e8f9a', 'Feed the cat', 'Half a scoop', '2027-06-08', '2027-06-10', '8f9a0b1c-2d3e-4f4a-9b5c-6d7e8f9a0b1c', 'daily', '', NULL, NULL, NULL);
INSERT INTO chore_occurrences (definition_id, due_date, completed_at, skipped_at, profile_id, deleted_profile_name) VALUES ('1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', '2027-06-10', NULL, NULL, NULL, 'Lodger');
INSERT INTO chore_occurrences (definition_id, due_date, completed_at, skipped_at, profile_id, deleted_profile_name) VALUES ('6d7e8f9a-0b1c-4d2e-8f3a-4b5c6d7e8f9a', '2027-06-08', 1812459600000, NULL, NULL, NULL);
INSERT INTO chore_occurrences (definition_id, due_date, completed_at, skipped_at, profile_id, deleted_profile_name) VALUES ('6d7e8f9a-0b1c-4d2e-8f3a-4b5c6d7e8f9a', '2027-06-09', NULL, 1812636000000, NULL, NULL);
INSERT INTO chore_occurrences (definition_id, due_date, completed_at, skipped_at, profile_id, deleted_profile_name) VALUES ('6d7e8f9a-0b1c-4d2e-8f3a-4b5c6d7e8f9a', '2027-06-10', NULL, NULL, NULL, NULL);
INSERT INTO recognized_browser (token_hash, issued_at) VALUES ('5f1c0b6e93a7d284be40c8f2176d9ae5038b7c41f6e2d9507a13c4e8b60d72f9', 1796000800000);

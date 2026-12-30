import type { DatabaseSync } from "node:sqlite";
import type { DiagnosticsSectionSource } from "./diagnostics-fields.ts";
import { householdDatabaseFile, schemaVersionOf } from "./household-database.ts";
import { noOperationalLog, type OperationalLog } from "./operational-log.ts";

/**
 * The application identifier in the header of a household database file, which marks the file as one: "OSKF" as
 * the field's four bytes. A file keeps it for good, so it never changes.
 */
export const householdApplicationId = 0x4f534b46;

/**
 * One numbered, permanent change that takes the household database from one schema version to the next. It runs
 * inside a transaction that the registry opens and commits, so it neither begins nor commits one. Once it has
 * been merged it never changes: a later change is a migration with the next number.
 *
 * A migration that rebuilds a table another table refers to, which is the only way to change a constraint on it,
 * names the table in `rebuilds` and rebuilds it in the usual way: create the new table under another name, copy
 * the rows, drop the old table, rename the new one to the old name. Foreign keys are enforced while any other
 * migration runs, so dropping the old table would delete its rows first and fire every `ON DELETE CASCADE` on
 * them: dropping the events table that way deletes every recurrence exception, and the foreign key check still
 * passes because no row is left to break one. For a migration that names a table in `rebuilds` the registry
 * switches foreign key enforcement off around the transaction, which cannot be done inside it, so the rows that
 * refer to the table stay. The foreign key check still runs before the transaction commits.
 *
 * A migration that drops a table another table refers to without naming it in `rebuilds` fails. So does one that
 * names a table and leaves it absent, or leaves other tables referring to it than did before: renaming the old
 * table away makes the tables that refer to it follow the new name, so the old table is dropped under its own.
 * While foreign keys are not enforced nothing the migration writes is checked as it is written, in any table;
 * the check before the commit is what finds a row that breaks a foreign key.
 */
export interface Migration {
  number: number;
  name: string;
  /** The tables this migration rebuilds that another table refers to. */
  rebuilds?: readonly string[];
  change(database: DatabaseSync): void;
}

/**
 * Schema version 1: the schema as it was when schema versions arrived. It also adopts a database from before
 * schema versions, which has some of these tables already and may have its events table in an earlier shape:
 * it creates what is absent and adds the columns that are absent, and this is the only place where anything is
 * created or added "if absent". The database keeps the text a table was created with, white space included, so
 * the statements are written exactly as the server wrote them before schema versions, and a new database has the
 * schema, byte for byte, of one that was adopted in the last shape.
 */
function baseline(database: DatabaseSync) {
  database.exec(`
    PRAGMA application_id = ${householdApplicationId};
      CREATE TABLE IF NOT EXISTS household (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        administrator_hash TEXT NOT NULL,
        administrator_salt TEXT NOT NULL,
        timezone TEXT NOT NULL
      ) STRICT;
    CREATE TABLE IF NOT EXISTS wall_display (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      credential_hash TEXT NOT NULL UNIQUE,
      pairing_code TEXT UNIQUE,
      pairing_expires_at INTEGER,
      CHECK ((pairing_code IS NULL) = (pairing_expires_at IS NULL))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS native_calendar (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      visibility TEXT NOT NULL CHECK (visibility IN ('public', 'busy-only', 'hidden')),
      wall_editing INTEGER NOT NULL CHECK (wall_editing IN (0, 1))
    ) STRICT;
    INSERT INTO native_calendar (singleton, visibility, wall_editing)
    VALUES (1, 'public', 0)
    ON CONFLICT (singleton) DO NOTHING;

    -- Events stored before revisions existed carry the revision 'initial' until their first update.
    CREATE TABLE IF NOT EXISTS native_calendar_events (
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
    -- Deleted events are remembered indefinitely and never pruned (#24). A create request's id is the event's id
    -- and create forms never expire, so any finite retention reopens the window in which a delayed create retry
    -- brings a deleted event back. To be revisited when Google sync is designed.
    CREATE TABLE IF NOT EXISTS native_calendar_deleted_events (
      id TEXT PRIMARY KEY
    ) STRICT;
    -- A series' recurrence exceptions: each is one occurrence that was changed or cancelled, kept under its series
    -- and the date that identifies the occurrence, which is its original start date in the event timezone, or the
    -- plain date of an all-day series. A changed occurrence is replaced completely: the row holds its own start
    -- and end, written as its series' are, and its own title, notes and location. Its event type and its event
    -- timezone are its series'. A cancelled occurrence's row holds none of them.
    CREATE TABLE IF NOT EXISTS native_calendar_recurrence_exceptions (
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
    -- The changed occurrences by their own ends, for the period read: a replacement can be anywhere, so the series
    -- that have one in a period are found from the replacements and not from the series.
    CREATE INDEX IF NOT EXISTS native_calendar_changed_occurrences
      ON native_calendar_recurrence_exceptions (ends_at) WHERE cancelled = 0;
  `);
  // The columns an events table from before schema versions may lack, in the order they arrived.
  const eventColumn = database.prepare("SELECT 1 FROM pragma_table_info('native_calendar_events') WHERE name = ?");
  if (!eventColumn.get("timezone")) database.exec("ALTER TABLE native_calendar_events ADD COLUMN timezone TEXT");
  if (!eventColumn.get("revision")) {
    database.exec("ALTER TABLE native_calendar_events ADD COLUMN revision TEXT NOT NULL DEFAULT 'initial'");
  }
  if (!eventColumn.get("recurrence_frequency")) {
    database.exec(`
      ALTER TABLE native_calendar_events
        ADD COLUMN recurrence_frequency TEXT CHECK (recurrence_frequency IN ('daily', 'weekly', 'monthly', 'yearly'));
      ALTER TABLE native_calendar_events ADD COLUMN recurrence_weekdays TEXT;
      ALTER TABLE native_calendar_events ADD COLUMN recurrence_end_date TEXT;
      ALTER TABLE native_calendar_events ADD COLUMN recurrence_count INTEGER;
    `);
  }
}

/**
 * Schema version 2: backups. The backup public key, which the recovery key opens archives encrypted to, with its
 * fingerprint; never the recovery key itself. A record of each backup run, which holds no household content: its
 * kind, times, outcome, archive name and size, the fingerprint of the key it was encrypted to, and on failure one
 * reason from the fixed list. A run is recorded as running when it starts, so that one the server did not live to
 * finish is found and recorded as interrupted. And the manifest, which stays empty in the household database and receives its one
 * row in the copy that goes into a backup archive.
 */
function backups(database: DatabaseSync) {
  database.exec(`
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
  `);
}

/**
 * Schema version 3: the records of updates. Each says how an update ended, with the version and schema version it
 * left: not started, with the reason from a fixed list (and the backup run's own reason when the pre-update backup
 * failed), completed, or rolled back with its reason. An update under way is not recorded here but in the update
 * hold, a file in the data directory, because rolling back replaces this database.
 */
function updates(database: DatabaseSync) {
  database.exec(`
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
  `);
}

/**
 * Schema version 4: the records of recovery key checks. Each holds the time of one check of a recovery key against
 * the backup archives held and its outcome, and nothing of the key.
 */
function recoveryKeyChecks(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE recovery_key_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      checked_at INTEGER NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN (
        'opens-newest-archive', 'opens-only-older-archives', 'opens-no-archive-held', 'archive-damaged', 'no-archive-yet'
      ))
    ) STRICT;
  `);
}

/**
 * Schema version 5: the configured backup destinations the administrator confirmed. Each holds the destination's path
 * and when it was confirmed. A configured destination without a row here has not been confirmed.
 */
function backupDestinationConfirmations(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE backup_destination_confirmations (
      path TEXT PRIMARY KEY,
      confirmed_at INTEGER NOT NULL
    ) STRICT;
  `);
}

/**
 * Schema version 6: the restored record, which says that this household was restored from a backup archive: the
 * archive's name and the time it was made, when it was restored, when the settings to keep that the archive carries
 * were put back into the integration secret store at the first start, and when the administrator dismissed the
 * notice. A household that was never restored has no row.
 */
function restoredHousehold(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE restored_household (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      archive_name TEXT NOT NULL,
      archive_made_at INTEGER NOT NULL,
      restored_at INTEGER NOT NULL,
      settings_put_back_at INTEGER,
      dismissed_at INTEGER
    ) STRICT;
  `);
}

/**
 * Schema version 7: household profiles. Each holds the identity the server drew for it, its name, the key of its
 * colour in the palette and its position in the household's order, which no two share. A household from before has
 * none. The palette keys are stable wire names, written here as they are stored.
 */
function householdProfiles(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE household_profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      colour TEXT NOT NULL CHECK (colour IN ('sky', 'teal', 'violet', 'rose', 'indigo', 'moss', 'clay', 'slate')),
      position INTEGER NOT NULL UNIQUE
    ) STRICT;
  `);
}

/**
 * Schema version 8: the household profiles that events are for. Each row pairs a single event or a series with one
 * profile, and goes when either does. An event from before is for none.
 */
function eventProfiles(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE native_calendar_event_profiles (
      event_id TEXT NOT NULL REFERENCES native_calendar_events (id) ON DELETE CASCADE,
      profile_id TEXT NOT NULL REFERENCES household_profiles (id) ON DELETE CASCADE,
      PRIMARY KEY (event_id, profile_id)
    ) STRICT, WITHOUT ROWID;
    -- The events of one profile, which the deletion of a profile looks for.
    CREATE INDEX native_calendar_events_of_profile ON native_calendar_event_profiles (profile_id);
  `);
}

/**
 * Schema version 9: the household profiles that changed occurrences are for. Each row pairs one recurrence exception
 * with one profile, and goes when either does: a cancelled occurrence has none, and an exception from before is for
 * none.
 */
function occurrenceProfiles(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE native_calendar_exception_profiles (
      series_id TEXT NOT NULL,
      original_date TEXT NOT NULL,
      profile_id TEXT NOT NULL REFERENCES household_profiles (id) ON DELETE CASCADE,
      PRIMARY KEY (series_id, original_date, profile_id),
      FOREIGN KEY (series_id, original_date)
        REFERENCES native_calendar_recurrence_exceptions (series_id, original_date) ON DELETE CASCADE
    ) STRICT, WITHOUT ROWID;
    -- The changed occurrences of one profile, which the deletion of a profile looks for.
    CREATE INDEX native_calendar_exceptions_of_profile ON native_calendar_exception_profiles (profile_id);
  `);
}

/**
 * Schema version 10: each paired wall display's profile filter, as what it hides. A row hides the events of one
 * profile, or with no profile in it the events with no profile, on one wall display, and goes when either the display
 * or the profile does: a revoked display forgets its filter, and a deleted profile leaves no row to repair. A display
 * from before hides nothing.
 */
function profileFilters(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE wall_display_hidden_profiles (
      display_id INTEGER NOT NULL REFERENCES wall_display (id) ON DELETE CASCADE,
      profile_id TEXT REFERENCES household_profiles (id) ON DELETE CASCADE
    ) STRICT;
    -- Each display hides a profile, and the events with no profile, once.
    CREATE UNIQUE INDEX wall_display_hidden_profiles_once ON wall_display_hidden_profiles (display_id, IFNULL(profile_id, ''));
    -- The displays that hide one profile, which the deletion of a profile looks for.
    CREATE INDEX wall_display_hidden_profiles_of_profile ON wall_display_hidden_profiles (profile_id);
  `);
}

/**
 * Schema version 11: the integration secret store. Each secret is kept under its name, encrypted, in the column that
 * says what it is: a live credential or a setting to keep, never both. The key it is encrypted under is not here.
 */
function integrationSecrets(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE integration_secrets (
      name TEXT PRIMARY KEY,
      live_credential TEXT,
      setting_to_keep TEXT,
      CHECK (live_credential IS NULL OR setting_to_keep IS NULL)
    ) STRICT;
  `);
}

/**
 * Schema version 12: each wall display's appearance, beside its pairing: its theme, light or dark, and its effects, full
 * or reduced. A wall display has the light theme and full effects until the administrator changes them, the ones
 * already paired when this arrives among them, and its appearance goes with its row when its pairing is revoked.
 */
function wallDisplayAppearance(database: DatabaseSync) {
  database.exec(`
    ALTER TABLE wall_display ADD COLUMN theme TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark'));
    ALTER TABLE wall_display ADD COLUMN effects TEXT NOT NULL DEFAULT 'full' CHECK (effects IN ('full', 'reduced'));
  `);
}

/**
 * Schema version 13: the household's layout of the wall display, one record beside the household record. So far it
 * holds the navigation bar's position, and the revision every stored change of the layout draws anew. A household
 * from before has none stored, and is shown the default layout.
 */
function wallLayout(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE wall_layout (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      navigation_position TEXT NOT NULL CHECK (navigation_position IN ('top', 'bottom')),
      revision TEXT NOT NULL
    ) STRICT;
  `);
}

/**
 * Schema version 14: the regions of the household's layout. A region record for each of the four regions, on or off
 * with its size, and the widget placements of each region in order, each with its type, its size and its type's
 * options. A household with no region records is shown the default regions, which is how a household from before is
 * shown them, with its navigation bar where it was.
 */
function wallLayoutRegions(database: DatabaseSync) {
  database.exec(`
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
  `);
}

/**
 * Schema version 15: calendar-only mode, held on the layout's record. A household from before has it off, and keeps
 * its arrangement as it was.
 */
function wallLayoutCalendarOnly(database: DatabaseSync) {
  database.exec("ALTER TABLE wall_layout ADD COLUMN calendar_only INTEGER NOT NULL DEFAULT 0 CHECK (calendar_only IN (0, 1))");
}

/**
 * Schema version 16: the wall PIN, one record beside the household record, held as a slow hash with its salt, as the
 * administrator password is. A household from before has none, so the layout cannot be changed at a wall display
 * until the administrator sets one.
 */
function wallPin(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE wall_pin (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      pin_hash TEXT NOT NULL,
      pin_salt TEXT NOT NULL
    ) STRICT;
  `);
}

/**
 * Schema version 17: the household's shared lists. Each list holds the identity it was created with, its name and the
 * one revision that every change to it or to any of its items replaces. Each item belongs to one list, which takes
 * its items with it when it is deleted, and holds its identity, its text, its place in the list's manual order and,
 * when it is checked, the time it was checked. A household from before has no lists.
 */
function sharedLists(database: DatabaseSync) {
  database.exec(`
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
  `);
}

/**
 * Schema version 18: the household's meal plan. One record for each meal slot that has ever been saved, by its
 * calendar date and its slot name, holding its meal entry, or nothing once the slot was cleared, and the revision
 * that every stored change to it replaces. A slot without a record is empty at the initial revision, which is how a
 * household from before is shown every slot.
 */
function mealPlan(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE meal_slots (
      date TEXT NOT NULL,
      slot TEXT NOT NULL CHECK (slot IN ('breakfast', 'lunch', 'dinner', 'snack')),
      entry TEXT,
      revision TEXT NOT NULL,
      PRIMARY KEY (date, slot)
    ) STRICT;
  `);
}

/**
 * Schema version 19: the meal overlay, one record beside the household record that says whether the calendar shows
 * meal entries on their dates. A household from before has none, which is the overlay hidden, and keeps every meal
 * entry it holds.
 */
function mealOverlay(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE meal_overlay (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      shown INTEGER NOT NULL CHECK (shown IN (0, 1))
    ) STRICT;
  `);
}

/**
 * Schema version 20: chores. Each chore definition holds the identity the server drew for it, its title, its notes,
 * the household date its schedule starts on, the last household date its occurrences were created through, or
 * nothing before the first, and its revision. Every definition so far is a shared chore scheduled every day. Each
 * chore occurrence is one definition on one due date, at most one for each pair, holding the time it was completed,
 * or nothing while it is open. A household from before has no chores.
 */
function chores(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE chore_definitions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      notes TEXT NOT NULL,
      first_date TEXT NOT NULL,
      caught_up_to TEXT,
      revision TEXT NOT NULL
    ) STRICT;
    CREATE TABLE chore_occurrences (
      definition_id TEXT NOT NULL REFERENCES chore_definitions (id),
      due_date TEXT NOT NULL,
      completed_at INTEGER,
      PRIMARY KEY (definition_id, due_date)
    ) STRICT;
  `);
}

/**
 * Schema version 21: chore schedules. Each chore definition holds its schedule's kind: once on its first date, every
 * day from it, or every week from it on the weekdays it holds, named and separated by commas as a weekly series'
 * weekdays are, and empty for any other kind. A household from before has only chores scheduled every day.
 */
function choreSchedules(database: DatabaseSync) {
  database.exec(`
    ALTER TABLE chore_definitions ADD COLUMN schedule TEXT NOT NULL DEFAULT 'daily' CHECK (schedule IN ('once', 'daily', 'weekly'));
    ALTER TABLE chore_definitions ADD COLUMN weekdays TEXT NOT NULL DEFAULT '';
  `);
}

/**
 * Schema version 22: chore archival. Each chore definition holds the household date it was archived on, from which
 * it produces no further occurrence, or nothing while it is current. A household from before has no archived chore.
 */
function choreArchival(database: DatabaseSync) {
  database.exec("ALTER TABLE chore_definitions ADD COLUMN archived_on TEXT;");
}

/**
 * Schema version 23: skipped chore occurrences. Each chore occurrence holds the instant the administrator skipped it,
 * or nothing while it is not skipped; a skipped occurrence was open and is never completed as well. A household from
 * before has no skipped occurrence.
 */
function skippedChoreOccurrences(database: DatabaseSync) {
  database.exec("ALTER TABLE chore_occurrences ADD COLUMN skipped_at INTEGER CHECK (skipped_at IS NULL OR completed_at IS NULL);");
}

/**
 * Schema version 24: the recognized browsers, the browsers the administrator has signed in from. Each holds the
 * SHA-256 hash of the token the last sign-in gave the browser, in hexadecimal, and when the token was issued. The
 * token itself is never stored.
 */
function recognizedBrowsers(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE recognized_browser (
      token_hash TEXT PRIMARY KEY CHECK (length(token_hash) = 64),
      issued_at INTEGER NOT NULL
    ) STRICT;
  `);
}

/**
 * Schema version 25: chore assignees. Each chore definition holds the household profile it is assigned to, or nothing
 * for a shared chore, and each chore occurrence the profile it was assigned to on its date, or nothing for a shared
 * one. Once a profile is deleted, what referred to it holds its name as it then was, as text, and refers to no profile:
 * the two are never both held. A household from before has only shared chores.
 */
function choreAssignees(database: DatabaseSync) {
  database.exec(`
    ALTER TABLE chore_definitions ADD COLUMN profile_id TEXT REFERENCES household_profiles (id);
    ALTER TABLE chore_definitions ADD COLUMN deleted_profile_name TEXT CHECK (deleted_profile_name IS NULL OR profile_id IS NULL);
    ALTER TABLE chore_occurrences ADD COLUMN profile_id TEXT REFERENCES household_profiles (id);
    ALTER TABLE chore_occurrences ADD COLUMN deleted_profile_name TEXT CHECK (deleted_profile_name IS NULL OR profile_id IS NULL);
  `);
}

/**
 * Schema version 26: each wall display's idle settings, beside its appearance: what it does when nobody touches it, and
 * after how many minutes. A wall display shows a screensaver after 10 minutes and goes dark after 360 until the
 * administrator changes that, the ones already paired when this arrives among them, and its settings go with its row
 * when its pairing is revoked.
 */
function idleSettings(database: DatabaseSync) {
  database.exec(`
    ALTER TABLE wall_display ADD COLUMN when_idle TEXT NOT NULL DEFAULT 'both' CHECK (when_idle IN ('both', 'screensaver', 'dark'));
    ALTER TABLE wall_display ADD COLUMN screensaver_after_minutes INTEGER NOT NULL DEFAULT 10 CHECK (screensaver_after_minutes BETWEEN 1 AND 1440);
    ALTER TABLE wall_display ADD COLUMN dark_after_minutes INTEGER NOT NULL DEFAULT 360
      CHECK (dark_after_minutes BETWEEN 1 AND 1440 AND (when_idle <> 'both' OR dark_after_minutes > screensaver_after_minutes));
  `);
}

/**
 * Schema version 27: each wall display's night hours, beside its other idle settings: a start and an end as clock times
 * such as 22:00 in the household's timezone, which differ, or neither. No wall display has any until the administrator
 * sets them, the ones already paired when this arrives among them.
 */
function nightHours(database: DatabaseSync) {
  const isTime = (column: string) => `(${column} GLOB '[0-2][0-9]:[0-5][0-9]' AND ${column} < '24:00')`;
  database.exec(`
    ALTER TABLE wall_display ADD COLUMN night_from TEXT CHECK (night_from IS NULL OR ${isTime("night_from")});
    ALTER TABLE wall_display ADD COLUMN night_to TEXT
      CHECK ((night_from IS NULL) = (night_to IS NULL) AND (night_to IS NULL OR ${isTime("night_to")} AND night_to <> night_from));
  `);
}

/**
 * The migration registry: every migration the server holds, in order, numbered from 1 without a gap. A table, a
 * column or a stored setting is added by adding one migration at the end, and nowhere else. A branch takes the
 * next free number when it merges.
 */
export const householdMigrations: readonly Migration[] = [
  { number: 1, name: "baseline", change: baseline },
  { number: 2, name: "backups", change: backups },
  { number: 3, name: "updates", change: updates },
  { number: 4, name: "recovery key checks", change: recoveryKeyChecks },
  { number: 5, name: "backup destination confirmations", change: backupDestinationConfirmations },
  { number: 6, name: "restored household", change: restoredHousehold },
  { number: 7, name: "household profiles", change: householdProfiles },
  { number: 8, name: "event profiles", change: eventProfiles },
  { number: 9, name: "occurrence profiles", change: occurrenceProfiles },
  { number: 10, name: "profile filters", change: profileFilters },
  { number: 11, name: "integration secrets", change: integrationSecrets },
  { number: 12, name: "wall display appearance", change: wallDisplayAppearance },
  { number: 13, name: "wall layout", change: wallLayout },
  { number: 14, name: "wall layout regions", change: wallLayoutRegions },
  { number: 15, name: "calendar-only mode", change: wallLayoutCalendarOnly },
  { number: 16, name: "wall PIN", change: wallPin },
  { number: 17, name: "shared lists", change: sharedLists },
  { number: 18, name: "meal plan", change: mealPlan },
  { number: 19, name: "meal overlay", change: mealOverlay },
  { number: 20, name: "chores", change: chores },
  { number: 21, name: "chore schedules", change: choreSchedules },
  { number: 22, name: "chore archival", change: choreArchival },
  { number: 23, name: "skipped chore occurrences", change: skippedChoreOccurrences },
  { number: 24, name: "recognized browsers", change: recognizedBrowsers },
  { number: 25, name: "chore assignees", change: choreAssignees },
  { number: 26, name: "idle settings", change: idleSettings },
  { number: 27, name: "night hours", change: nightHours },
];

/**
 * The highest schema version the migrations given bring a database to, which is the one a version holding them
 * supports: they are numbered from 1 without a gap.
 */
export function supportedSchemaVersion(migrations: readonly Migration[] = householdMigrations) {
  return migrations.length;
}

/** The migrations a household database has received, for diagnostics, each named as this version names it. */
export const migrationsDiagnostics: DiagnosticsSectionSource = {
  title: "Migrations applied",
  read(_database, { migrations, schemaVersion }) {
    return {
      items: Array.from({ length: Math.max(0, schemaVersion) }, (_, index) => [{
        name: "Migration", value: `${index + 1} ${migrations[index]?.name ?? "unknown to this version"}`,
      }]),
    };
  },
};

function headerField(database: DatabaseSync, field: "application_id" | "foreign_keys") {
  return Number(database.prepare(`PRAGMA ${field}`).get()?.[field]);
}

function holds(database: DatabaseSync, which = "") {
  return database.prepare(`SELECT 1 FROM sqlite_schema ${which} LIMIT 1`).get() !== undefined;
}

/** Each table that another table refers to by a foreign key, with the tables that refer to it, in order. */
function referredTables(database: DatabaseSync) {
  const referred = new Map<string, string[]>();
  for (const { parent, child } of database.prepare(`
    SELECT DISTINCT lower(key."table") AS parent, lower(referring.name) AS child
    FROM sqlite_schema AS referring, pragma_foreign_key_list(referring.name) AS key
    WHERE referring.type = 'table' AND lower(key."table") <> lower(referring.name)
    ORDER BY parent, child
  `).all()) {
    referred.set(String(parent), [...referred.get(String(parent)) ?? [], String(child)]);
  }
  return referred;
}

const guardPrefix = "openskyframe_migration_guard_";

/**
 * Runs a migration's change so that it cannot lose the rows that refer to a table without saying so. Every
 * referred table the migration does not say it rebuilds gets a temporary trigger for as long as the change runs:
 * SQLite drops a table's triggers with the table and keeps them through anything else, so a guard that is gone
 * afterwards means the table was dropped, even when one of the same name and text is there again. A table the
 * migration says it rebuilds has to be there afterwards, with the same tables referring to it.
 */
function changeGuarded(database: DatabaseSync, { rebuilds = [], change }: Migration) {
  const rebuilt = rebuilds.map((table) => table.toLowerCase());
  const before = referredTables(database);
  const guarded = [...before.keys()].filter((table) => !rebuilt.includes(table) && holds(database, `WHERE type = 'table' AND lower(name) = '${table.replaceAll("'", "''")}'`));
  guarded.forEach((table, index) => {
    database.exec(`CREATE TEMP TRIGGER ${guardPrefix}${index} BEFORE DELETE ON main."${table.replaceAll('"', '""')}" BEGIN SELECT 1; END`);
  });

  change(database);

  const guards = database.prepare("SELECT 1 FROM sqlite_temp_schema WHERE type = 'trigger' AND name = ?");
  guarded.forEach((table, index) => {
    if (!guards.get(guardPrefix + index)) {
      throw new Error(`It removes the table ${table}, which another table refers to, without saying that it rebuilds it.`);
    }
    database.exec(`DROP TRIGGER temp.${guardPrefix}${index}`);
  });
  const after = referredTables(database);
  const present = database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND lower(name) = ?");
  for (const table of rebuilt) {
    if (!present.get(table)) throw new Error(`It says that it rebuilds the table ${table}, and the table is not there afterwards.`);
    if ((after.get(table) ?? []).join() !== (before.get(table) ?? []).join()) {
      throw new Error(`It says that it rebuilds the table ${table}, and the tables that refer to it are not the ones that did before.`);
    }
  }
}

function setForeignKeyEnforcement(database: DatabaseSync, enforced: boolean) {
  database.exec(`PRAGMA foreign_keys = ${enforced ? "ON" : "OFF"}`);
  // The setting does nothing inside a transaction, and says nothing either.
  if (Boolean(database.prepare("PRAGMA foreign_keys").get()?.foreign_keys) !== enforced) {
    throw new Error("Foreign key enforcement cannot be switched while a transaction is open.");
  }
}

/**
 * Brings a database to the highest schema version of the migrations given, which are the server's own unless a
 * test stands in for a later build with more. The schema version is the user version of the database file's
 * header. A database is taken for a household database when it carries the application identifier, when it has no
 * version and nothing in it, which is a new one, or when it has no version and the household table, which is one
 * from before schema versions: any other is refused, and so is one at a higher schema version than the
 * migrations reach, or below zero. No refusal writes to the file.
 *
 * Each migration the database lacks runs in an immediate transaction of its own that also sets the schema
 * version, and that commits only when no row breaks a foreign key. One that fails is rolled back, the database
 * stays at the schema version before it, and the error names the migration and carries no row: what was thrown
 * is the error's cause. A transaction that cannot begin, because another connection holds the database past the
 * wait, fails the same way.
 */
export function migrateHouseholdDatabase(
  database: DatabaseSync, migrations: readonly Migration[] = householdMigrations, log: OperationalLog = noOperationalLog,
) {
  if (migrations.some(({ number }, index) => number !== index + 1)) {
    throw new Error("The server's migrations must be numbered from 1 without a gap.");
  }
  const identifier = headerField(database, "application_id");
  const unversioned = identifier === 0 && schemaVersionOf(database) === 0;
  if (identifier !== householdApplicationId
    && !(unversioned && (!holds(database) || holds(database, "WHERE type = 'table' AND name = 'household'")))) {
    throw new Error(`The file ${householdDatabaseFile} in the data directory is not an OpenSkyframe household database.`);
  }

  const supported = supportedSchemaVersion(migrations);
  for (;;) {
    const schemaVersion = schemaVersionOf(database);
    if (schemaVersion < 0) {
      throw new Error(`The household database is at schema version ${schemaVersion}, which no version of OpenSkyframe gives one.`);
    }
    if (schemaVersion > supported) {
      throw new Error(`The household database is at schema version ${schemaVersion}, and this version of OpenSkyframe supports `
        + `schema version ${supported} at most. Start the version of OpenSkyframe that last opened it, or a later one.`);
    }
    if (schemaVersion === supported) return;

    const migration = migrations[schemaVersion];
    const { number, name } = migration;
    // Dropping a table deletes the rows that refer to it by a cascade while foreign keys are enforced, and
    // enforcement can only be switched outside a transaction: so it is off around a migration that rebuilds one.
    const unenforced = Boolean(migration.rebuilds?.length) && headerField(database, "foreign_keys") === 1;
    let applied = false;
    try {
      if (unenforced) setForeignKeyEnforcement(database, false);
      database.exec("BEGIN IMMEDIATE");
      // Another server may have applied it while this one waited for the transaction.
      if (schemaVersionOf(database) === schemaVersion) {
        changeGuarded(database, migration);
        database.exec(`PRAGMA user_version = ${number}`);
        if (database.prepare("PRAGMA foreign_key_check").get()) throw new Error("A row breaks a foreign key.");
        applied = true;
      }
      database.exec("COMMIT");
      if (applied) log({ step: "migration", outcome: "applied", number, name });
    } catch (cause) {
      if (database.isTransaction) database.exec("ROLLBACK");
      log({ step: "migration", outcome: "failed", number, name });
      throw new Error(`Migration ${number} (${name}) failed, and the household database is still at schema version ${schemaVersion}.`, { cause });
    } finally {
      if (unenforced) setForeignKeyEnforcement(database, true);
    }
  }
}

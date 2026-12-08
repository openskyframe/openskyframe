import type { DatabaseSync } from "node:sqlite";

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
 * A migration cannot rebuild a table that other tables refer to in the usual way (create the new table, copy the
 * rows, drop the old table, rename the new one). Foreign keys are enforced while it runs, and
 * `PRAGMA foreign_keys = OFF` does nothing inside a transaction, so dropping the old table deletes its rows first
 * and every `ON DELETE CASCADE` on them fires: dropping the events table that way deletes every recurrence
 * exception, silently, and the foreign key check still passes because no row is left to break one. A migration
 * that needs such a rebuild has to keep the referring rows itself, by copying them aside and writing them back,
 * and its test has to count them before and after.
 */
export interface Migration {
  number: number;
  name: string;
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
 * The migration registry: every migration the server holds, in order, numbered from 1 without a gap. A table, a
 * column or a stored setting is added by adding one migration at the end, and nowhere else. A branch takes the
 * next free number when it merges.
 */
export const householdMigrations: readonly Migration[] = [
  { number: 1, name: "baseline", change: baseline },
];

function headerField(database: DatabaseSync, field: "application_id" | "user_version") {
  return Number(database.prepare(`PRAGMA ${field}`).get()?.[field]);
}

function holds(database: DatabaseSync, which = "") {
  return database.prepare(`SELECT 1 FROM sqlite_schema ${which} LIMIT 1`).get() !== undefined;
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
export function migrateHouseholdDatabase(database: DatabaseSync, migrations: readonly Migration[] = householdMigrations) {
  if (migrations.some(({ number }, index) => number !== index + 1)) {
    throw new Error("The server's migrations must be numbered from 1 without a gap.");
  }
  const identifier = headerField(database, "application_id");
  const unversioned = identifier === 0 && headerField(database, "user_version") === 0;
  if (identifier !== householdApplicationId
    && !(unversioned && (!holds(database) || holds(database, "WHERE type = 'table' AND name = 'household'")))) {
    throw new Error("The file household.sqlite3 in the data directory is not an OpenSkyframe household database.");
  }

  const supported = migrations.length;
  for (;;) {
    const schemaVersion = headerField(database, "user_version");
    if (schemaVersion < 0) {
      throw new Error(`The household database is at schema version ${schemaVersion}, which no version of OpenSkyframe gives one.`);
    }
    if (schemaVersion > supported) {
      throw new Error(`The household database is at schema version ${schemaVersion}, and this version of OpenSkyframe supports `
        + `schema version ${supported} at most. Start the version of OpenSkyframe that last opened it, or a later one.`);
    }
    if (schemaVersion === supported) return;

    const { number, name, change } = migrations[schemaVersion];
    try {
      database.exec("BEGIN IMMEDIATE");
      // Another server may have applied it while this one waited for the transaction.
      if (headerField(database, "user_version") === schemaVersion) {
        change(database);
        database.exec(`PRAGMA user_version = ${number}`);
        if (database.prepare("PRAGMA foreign_key_check").get()) throw new Error("A row breaks a foreign key.");
      }
      database.exec("COMMIT");
    } catch (cause) {
      if (database.isTransaction) database.exec("ROLLBACK");
      throw new Error(`Migration ${number} (${name}) failed, and the household database is still at schema version ${schemaVersion}.`, { cause });
    }
  }
}

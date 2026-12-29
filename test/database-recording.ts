import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openAdministration } from "../src/administration.ts";
import { householdMigrations, migrateHouseholdDatabase, supportedSchemaVersion, type Migration } from "../src/household-migrations.ts";

/** Where the household database is recorded: its schema after every migration, and a database at each past schema version. */
export const recordedDatabases = new URL("./recorded/databases/", import.meta.url);

/** The schema of a new household database after every migration, with the rows the migrations put in it, byte for byte. */
export const recordedSchema = new URL("schema.sql", recordedDatabases);

/** A recorded database: the statements that write it into an empty database file, its header's two numbers first. */
export function recordedDatabase(name: string) {
  return readFileSync(new URL(name + ".sql", recordedDatabases), "utf8");
}

/** The dump of the database a new data directory holds once the application has opened it. */
export function newDatabaseDump() {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  try {
    openAdministration({ directory, origin: "https://192.168.50.20:8443" }).close();
    const database = new DatabaseSync(join(directory, "household.sqlite3"));
    try {
      return databaseDump(database);
    } finally {
      database.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Writes the schema recording when it differs from the dump given. The comparison never writes. */
export function writeSchemaRecording(dump: string) {
  let current: string | undefined;
  try { current = readFileSync(recordedSchema, "utf8"); } catch { current = undefined; }
  if (current !== dump) writeFileSync(recordedSchema, dump);
}

function literal(value: unknown) {
  if (value === null) return "NULL";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
  throw new Error("A household database dump holds text, numbers and nothing else.");
}

/**
 * A database as the statements that write it again: the application identifier and the user version of its header,
 * its tables and indexes in the order they were created, with the text they were created with, and every row of
 * every table in the order of its columns' values.
 */
export function databaseDump(database: DatabaseSync) {
  const header = ["application_id", "user_version"].map((field) =>
    `PRAGMA ${field} = ${Number(Object.values(database.prepare(`PRAGMA ${field}`).get() ?? {})[0])};`);
  const created = database.prepare(`
    SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid
  `).all();
  const rows = created.filter(({ type }) => type === "table").flatMap(({ name }) => {
    const columns = database.prepare("SELECT name FROM pragma_table_info(?) ORDER BY cid").all(String(name)).map((column) => String(column.name));
    const inOrder = columns.map((_, index) => index + 1).join(", ");
    return database.prepare(`SELECT ${columns.join(", ")} FROM ${name} ORDER BY ${inOrder}`).all().map((row) =>
      `INSERT INTO ${name} (${columns.join(", ")}) VALUES (${columns.map((column) => literal(row[column])).join(", ")});`);
  });
  return [...header, "", ...created.map(({ sql }) => `${sql};\n`), ...rows].join("\n").trimEnd() + "\n";
}

/**
 * What the recording at each schema version from 17 holds beyond the recording before it, brought forward by that
 * version's migration: the sentences that say so, which open the recording, and the rows that give the migration's
 * tables something to carry forward. A new migration adds its entry here, and the recording command writes it once.
 */
const versionRecordings: Record<number, { says: string; rows: string }> = {
  17: {
    says: "17 (shared lists), with two lists: Groceries, whose items in the manual order are Milk, Eggs, which is checked, and\n"
      + "-- Bread, and Packing, which has no items.",
    rows: `
      INSERT INTO shared_lists (id, name, revision) VALUES
        ('4e8a1c2d-6b3f-4a5e-9d7c-0f1e2a3b4c5d', 'Groceries', '8c2d4e6f-1a3b-4c5d-8e7f-9a0b1c2d3e4f'),
        ('b5c6d7e8-9f0a-4b1c-8d2e-3f4a5b6c7d8e', 'Packing', 'e1f2a3b4-c5d6-4e7f-8a9b-0c1d2e3f4a5b');
      INSERT INTO shared_list_items (id, list_id, text, position, checked_at) VALUES
        ('0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', '4e8a1c2d-6b3f-4a5e-9d7c-0f1e2a3b4c5d', 'Milk', 1, NULL),
        ('1b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e', '4e8a1c2d-6b3f-4a5e-9d7c-0f1e2a3b4c5d', 'Eggs', 2, 1796000800000),
        ('2c3d4e5f-6a7b-4c8d-ae9f-1a2b3c4d5e6f', '4e8a1c2d-6b3f-4a5e-9d7c-0f1e2a3b4c5d', 'Bread', 3, NULL);
    `,
  },
  18: {
    says: "18 (meal plan), with three saved meal slots in the week of June 6, 2027: breakfast on June 6, Pancakes, dinner on\n"
      + "-- June 10, Tacos, rice and salad, and lunch on June 10, which was filled and then cleared.",
    rows: `
      INSERT INTO meal_slots (date, slot, entry, revision) VALUES
        ('2027-06-06', 'breakfast', 'Pancakes', '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a'),
        ('2027-06-10', 'dinner', 'Tacos, rice and salad', '5f6a7b8c-9d0e-4f1a-9b2c-3d4e5f6a7b8c'),
        ('2027-06-10', 'lunch', NULL, '7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e');
    `,
  },
  19: {
    says: "19 (meal overlay), with the meal overlay shown.",
    rows: `
      INSERT INTO meal_overlay (singleton, shown) VALUES (1, 1);
    `,
  },
  20: {
    says: "20 (chores), with one shared chore, Feed the cat, scheduled every day from June 8, 2027 and caught up to June 10:\n"
      + "-- its occurrence on June 8 was completed at 8:00 AM in America/Chicago, and those on June 9 and June 10 are open.",
    rows: `
      INSERT INTO chore_definitions (id, title, notes, first_date, caught_up_to, revision) VALUES
        ('6d7e8f9a-0b1c-4d2e-8f3a-4b5c6d7e8f9a', 'Feed the cat', 'Half a scoop', '2027-06-08', '2027-06-10', '8f9a0b1c-2d3e-4f4a-9b5c-6d7e8f9a0b1c');
      INSERT INTO chore_occurrences (definition_id, due_date, completed_at) VALUES
        ('6d7e8f9a-0b1c-4d2e-8f3a-4b5c6d7e8f9a', '2027-06-08', 1812459600000),
        ('6d7e8f9a-0b1c-4d2e-8f3a-4b5c6d7e8f9a', '2027-06-09', NULL),
        ('6d7e8f9a-0b1c-4d2e-8f3a-4b5c6d7e8f9a', '2027-06-10', NULL);
    `,
  },
  21: {
    says: "21 (chore schedules), which schedules Feed the cat every day, with two more shared chores caught up to June 10, 2027:\n"
      + "-- Take the bins out, every week on Monday and Thursday from June 8, whose occurrence on June 10 is open, and Tidy the\n"
      + "-- spare room, once on June 13, which has no occurrence yet.",
    rows: `
      INSERT INTO chore_definitions (id, title, notes, first_date, caught_up_to, revision, schedule, weekdays) VALUES
        ('1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', 'Take the bins out', '', '2027-06-08', '2027-06-10', '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e', 'weekly', 'monday,thursday'),
        ('3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f', 'Tidy the spare room', 'Fresh sheets', '2027-06-13', '2027-06-10', '4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a', 'once', '');
      INSERT INTO chore_occurrences (definition_id, due_date, completed_at) VALUES
        ('1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', '2027-06-10', NULL);
    `,
  },
  22: {
    says: "22 (chore archival), which leaves every chore current, with Take the bins out then archived on June 10, 2027,\n"
      + "-- keeping its open occurrence on that date.",
    rows: `
      UPDATE chore_definitions SET archived_on = '2027-06-10', revision = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b'
        WHERE id = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
    `,
  },
  23: {
    says: "23 (skipped chore occurrences), which leaves every occurrence unskipped, with the overdue occurrence of Feed the\n"
      + "-- cat on June 9, 2027 then skipped at 9:00 AM on June 10 in America/Chicago.",
    rows: `
      UPDATE chore_occurrences SET skipped_at = 1812636000000
        WHERE definition_id = '6d7e8f9a-0b1c-4d2e-8f3a-4b5c6d7e8f9a' AND due_date = '2027-06-09';
    `,
  },  24: {
    says: "24 (recognized browsers), with one browser the administrator signed in from.",
    rows: `
      INSERT INTO recognized_browser (token_hash, issued_at) VALUES
        ('5f1c0b6e93a7d284be40c8f2176d9ae5038b7c41f6e2d9507a13c4e8b60d72f9', 1796000800000);
    `,
  },
  25: {
    says: "25 (chore assignees), with the one-time chore assigned to Teen, and the archived chore and its occurrence holding the name of a\n-- profile deleted since, as text.",
    rows: `
      UPDATE chore_definitions SET profile_id = 'c41f8a2e-7b63-4d09-a5e8-2f9d6b0c3e71' WHERE id = '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f';
      UPDATE chore_definitions SET deleted_profile_name = 'Lodger' WHERE id = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
      UPDATE chore_occurrences SET deleted_profile_name = 'Lodger' WHERE definition_id = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
    `,
  },
  26: {
    says: "26 (idle settings), with the paired wall display then set to go dark after 90 minutes, without a screensaver.",
    rows: `
      UPDATE wall_display SET when_idle = 'dark', dark_after_minutes = 90 WHERE id = 1;
    `,
  },
  27: {
    says: "27 (night hours), with the paired wall display then given night hours from 10:00 PM to 6:00 AM.",
    rows: `
      UPDATE wall_display SET night_from = '22:00', night_to = '06:00' WHERE id = 1;
    `,
  },
};

/** A recorded database without the comment that says what it is: the statements that write it. */
export function recordedStatements(recording: string) {
  return recording.replace(/^(?:--.*\n)+/, "");
}

/**
 * The recording of a database at a schema version from 17: the recording at the version before, brought forward by
 * the migration to this one, with the rows `versionRecordings` gives it.
 */
export function versionRecording(version: number) {
  const recording = versionRecordings[version];
  if (!recording) throw new Error(`Say in versionRecordings what the recording at schema version ${version} holds.`);
  const database = new DatabaseSync(":memory:");
  try {
    database.exec(recordedStatements(recordedDatabase(`schema-version-${version - 1}`)));
    migrateHouseholdDatabase(database, householdMigrations.slice(0, version));
    database.exec(recording.rows);
    return `-- A household database at schema version ${version}: the recorded database at schema version ${version - 1}, brought forward by migration\n`
      + `-- ${recording.says} Recorded once, and never recorded again: every later migration is tried on it.\n`
      + databaseDump(database);
  } finally {
    database.close();
  }
}

/**
 * Writes the recording at the current schema version when there is none. A recording that is there is never written
 * again: a migration that has been merged never changes, and every later one is tried on what was recorded.
 */
export function writeVersionRecording(version = supportedSchemaVersion()) {
  const file = new URL(`schema-version-${version}.sql`, recordedDatabases);
  if (!existsSync(file)) writeFileSync(file, versionRecording(version));
}

/**
 * The schema of a database as rows to compare: its header's application identifier and user version, then each
 * table and index with the text it was created with, on one line, in the order they were created. Rows of data are
 * left out, since a recording adds rows of its own.
 */
function schemaRows(database: DatabaseSync) {
  const header = ["application_id", "user_version"].map((field) =>
    `PRAGMA ${field} = ${Number(Object.values(database.prepare(`PRAGMA ${field}`).get() ?? {})[0])}`);
  const created = database.prepare(`
    SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid
  `).all().map(({ type, name, sql }) => `${type} ${name}: ${String(sql).replace(/\s+/g, " ")}`);
  return [...header, ...created];
}

/** What differs between two schemas, line by line, or nothing when they are the same. */
function schemaDifference(found: string[], expected: string[], foundAs: string, expectedAs: string) {
  if (found.join("\n") === expected.join("\n")) return undefined;
  const onlyFound = found.filter((row) => !expected.includes(row)).map((row) => `  only ${foundAs}: ${row}`);
  const onlyExpected = expected.filter((row) => !found.includes(row)).map((row) => `  only ${expectedAs}: ${row}`);
  const rows = [...onlyFound, ...onlyExpected];
  return rows.length > 0 ? rows.join("\n") : `  the same rows in another order:\n    ${found.join("\n    ")}`;
}

/**
 * Every way the recorded databases in a folder fail to hold together with the migrations given, each as a message
 * naming the schema version or file and the schema rows that differ; none when they hold together:
 * - for every schema version N, the recording at N - 1 (from before schema versions for N = 1) brought forward by
 *   migration N has the schema of the recording at N;
 * - every recording migrated to the latest version has a new database's schema;
 * - a new database has the schema recorded in schema.sql.
 */
export function schemaRecordingMismatches(directory: string, migrations: readonly Migration[] = householdMigrations) {
  const mismatches: string[] = [];
  const fileOf = (name: string) => join(directory, `${name}.sql`);
  const recordingAt = (version: number) => version === 0 ? "before-schema-versions" : `schema-version-${version}`;
  function withRecording<T>(name: string, use: (database: DatabaseSync) => T) {
    const database = new DatabaseSync(":memory:");
    try {
      database.exec(readFileSync(fileOf(name), "utf8").replace(/^(?:--.*\n)+/, ""));
      return use(database);
    } finally {
      database.close();
    }
  }
  function migrated(name: string, upTo: readonly Migration[]) {
    return withRecording(name, (database) => {
      migrateHouseholdDatabase(database, upTo);
      return schemaRows(database);
    });
  }

  const fresh = new DatabaseSync(":memory:");
  let latest: string[];
  try {
    migrateHouseholdDatabase(fresh, migrations);
    latest = schemaRows(fresh);
  } finally {
    fresh.close();
  }

  for (const file of readdirSync(directory)) {
    const version = Number(/^schema-version-(\d+)\.sql$/.exec(file)?.[1] ?? 0);
    if (version > migrations.length) {
      mismatches.push(`Schema version ${version}: ${file} is recorded, and there is no migration ${version}.`);
    }
  }

  for (const { number, name } of migrations) {
    const before = recordingAt(number - 1), after = recordingAt(number);
    if (!existsSync(fileOf(after))) {
      mismatches.push(`Schema version ${number}: there is no recording ${after}.sql of the database migration ${number} (${name}) gives.`);
      continue;
    }
    if (existsSync(fileOf(before))) {
      try {
        const difference = schemaDifference(migrated(before, migrations.slice(0, number)), withRecording(after, schemaRows),
          "after migrating", "in the recording");
        if (difference) {
          mismatches.push(`Schema version ${number}: ${before}.sql brought forward by migration ${number} (${name}) does not `
            + `have the schema of ${after}.sql:\n${difference}`);
        }
      } catch (error) {
        mismatches.push(`Schema version ${number}: ${before}.sql could not be brought forward by migration ${number} (${name}): ${(error as Error).message}`);
      }
    }
    try {
      const difference = schemaDifference(migrated(after, migrations), latest, "after migrating", "in a new database");
      if (difference) {
        mismatches.push(`Schema version ${number}: ${after}.sql migrated to schema version ${migrations.length} does not have `
          + `a new database's schema:\n${difference}`);
      }
    } catch (error) {
      mismatches.push(`Schema version ${number}: ${after}.sql could not be migrated to schema version ${migrations.length}: ${(error as Error).message}`);
    }
  }

  const recorded = withRecording("schema", schemaRows);
  const difference = schemaDifference(latest, recorded, "in a new database", "in schema.sql");
  if (difference) mismatches.push(`schema.sql: a new database does not have the schema recorded there:\n${difference}`);
  return mismatches;
}

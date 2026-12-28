import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { householdMigrations, migrateHouseholdDatabase, type Migration } from "../src/household-migrations.ts";
import { requireOnlineBackup } from "../src/household-store.ts";
import {
  databaseDump, newDatabaseDump, recordedDatabase, recordedDatabases, recordedSchema, versionRecording,
} from "./database-recording.ts";
import {
  databaseFile, earlierShapes, privateDataDirectory, recordedPasswordCost, retryDeletedEvent, servedFrom, withDatabase,
  writeDatabase, writeEarlierShape,
} from "./recorded-household.ts";
import { recordCommand } from "./wall-recording.ts";
import { origin } from "./series-fixture.ts";

/** The application identifier of a household database: "OSKF" as the four bytes of the header field. A file keeps it for good. */
const householdApplicationId = 0x4f534b46;
const currentSchemaVersion = householdMigrations.length;
/**
 * What a data directory holds after a server was refused its database: the database, and the file the server's
 * lock on the directory is taken on, which stays. No journal and no copy is left beside them.
 */
const databaseAndLock = ["household.sqlite3", "server.lock"];

function open(directory: string, migrations?: readonly Migration[]) {
  return openAdministration({ directory, origin, passwordCost: recordedPasswordCost, ...(migrations ? { migrations } : {}) });
}

/** The server starts on a data directory and stops again. */
function start(directory: string, migrations?: readonly Migration[]) {
  open(directory, migrations).close();
}

function header(directory: string) {
  const field = (database: DatabaseSync, name: string) => Number(Object.values(database.prepare(`PRAGMA ${name}`).get() ?? {})[0]);
  return withDatabase(directory, (database) => ({
    schemaVersion: field(database, "user_version"), applicationId: field(database, "application_id"),
  }));
}

const dump = (directory: string) => withDatabase(directory, databaseDump);

/** A migration that a later build of the server would hold, after the ones this build holds. */
function laterMigration(after: number, name: string, change: Migration["change"]): Migration {
  return { number: currentSchemaVersion + after, name, change };
}

/** A recorded database without the comment that says what it is: the statements a dump of it gives back. */
function statementsOf(recording: string) {
  return recording.replace(/^(?:--.*\n)+/, "");
}

const singleEvents = {
  signIn: 303,
  wallDisplays: [1],
  may: { status: 200, cards: { "2027-05-14": [{ title: "Family picnic", repeats: false, starts: undefined }] } },
  june: { status: 200, cards: { "2027-06-11": [{ title: "Dentist", repeats: false, starts: "9:30 AM" }] } },
  dentist: { status: 200, words: ["Dentist", "Main Street", "Bring the forms"] },
  dentistEditForm: { status: 200, words: ["Dentist", "Main Street", "Bring the forms"] },
};
const noSeries = { status: 404, words: [] };
const lessonCard = { title: "Piano lesson", repeats: true, starts: "4:00 PM" };

// What the server served from the recorded database from before schema versions, before schema versions: read
// from the server as it was then, by the reading that servedFrom does.
const servedBefore = {
  ...singleEvents,
  june: {
    status: 200,
    cards: {
      "2027-06-10": [lessonCard],
      "2027-06-11": singleEvents.june.cards["2027-06-11"],
      "2027-06-17": [lessonCard],
      "2027-06-18": [{ title: "Recital", repeats: true, starts: "6:30 PM" }],
      "2027-06-24": [lessonCard],
      "2027-06-28": [lessonCard],
    },
  },
  lesson: { status: 200, words: ["Piano lesson", "Bring the blue book"] },
  changedOccurrence: { status: 200, words: ["Recital", "Town hall", "Bring the black folder"] },
  cancelledOccurrence: noSeries,
};
// The same for each earlier shape, which held single events only.
const servedBeforeFromAnEarlierShape = { ...singleEvents, lesson: noSeries, changedOccurrence: noSeries, cancelledOccurrence: noSeries };
const deletedEventStaysDeleted = { status: 409, onTheCalendar: false };

async function assertServed(directory: string, expected: object, t: TestContext) {
  const app = open(directory);
  t.after(() => app.close());
  assert.deepEqual(await servedFrom(app), expected);
  return app;
}

test("a new data directory, once the application has opened it, holds a database at the current schema version with the application identifier set", (t) => {
  const directory = privateDataDirectory(t);

  start(directory);

  assert.ok(currentSchemaVersion >= 1);
  assert.deepEqual(header(directory), { schemaVersion: currentSchemaVersion, applicationId: householdApplicationId });
  assert.equal(statSync(databaseFile(directory)).mode & 0o777, 0o600);
});

test("a database from before schema versions, in the shape it had when they arrived, is at the current schema version after the application opens it, with every row as it was, and its household, paired wall display, single events, series with recurrence exceptions and deleted event are served as before", async (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("before-schema-versions"));
  const before = dump(directory);
  assert.match(before, /^PRAGMA application_id = 0;\nPRAGMA user_version = 0;\n/);

  // The first migration alone adopts it: nothing but the header's two numbers changes.
  withDatabase(directory, (database) => migrateHouseholdDatabase(database, householdMigrations.slice(0, 1)));
  assert.equal(dump(directory), before.replace(/^.*\n.*\n/, `PRAGMA application_id = ${householdApplicationId};\nPRAGMA user_version = 1;\n`));

  const app = await assertServed(directory, servedBefore, t);
  assert.deepEqual(header(directory), { schemaVersion: currentSchemaVersion, applicationId: householdApplicationId });
  assert.deepEqual(await retryDeletedEvent(app), deletedEventStaysDeleted);
});

for (const shape of earlierShapes) {
  test(`a database from before schema versions in the earlier shape ${shape.name} is at the current schema version after the application opens it, with every row as it was, and its household, paired wall display and single events are served as before`, async (t) => {
    const directory = privateDataDirectory(t);
    writeEarlierShape(directory, shape);
    const held = () => withDatabase(directory, (database) => [
      `SELECT ${shape.eventColumns} FROM native_calendar_events ORDER BY id`,
      "SELECT * FROM household", "SELECT id, credential_hash, pairing_code, pairing_expires_at FROM wall_display ORDER BY id", "SELECT * FROM native_calendar",
      ...(shape.absent.some((table) => table === "native_calendar_deleted_events") ? [] : ["SELECT * FROM native_calendar_deleted_events"]),
    ].map((query) => database.prepare(query).all().map((row) => ({ ...row }))));
    const before = held();
    assert.deepEqual(before.map((rows) => rows.length), [2, 1, 1, 1, 1].slice(0, before.length));
    assert.deepEqual(header(directory), { schemaVersion: 0, applicationId: 0 });

    const app = await assertServed(directory, servedBeforeFromAnEarlierShape, t);

    assert.deepEqual(header(directory), { schemaVersion: currentSchemaVersion, applicationId: householdApplicationId });
    assert.deepEqual(held(), before);
    // A shape that remembered deleted events still refuses to bring one back.
    if (before.length === 5) assert.deepEqual(await retryDeletedEvent(app), deletedEventStaysDeleted);
  });
}

test("opening the application on a database whose schema version is higher than the server's highest migration fails with a message naming both versions, and the database file is byte for byte unchanged afterwards", (t) => {
  const directory = privateDataDirectory(t);
  // A later build of the server, which holds one more migration, has opened this household.
  start(directory, [...householdMigrations, laterMigration(1, "add a later table", (database) => {
    database.exec("CREATE TABLE later_table (id INTEGER PRIMARY KEY) STRICT");
  })]);
  const before = readFileSync(databaseFile(directory));

  assert.throws(() => open(directory), (error: Error) =>
    error.message.includes(`schema version ${currentSchemaVersion + 1},`) && error.message.includes(`schema version ${currentSchemaVersion} at most`));

  assert.ok(readFileSync(databaseFile(directory)).equals(before));
  assert.deepEqual(readdirSync(directory), databaseAndLock);
});

for (const [about, statements] of [
  ["has tables but neither the application identifier nor the household table", `
    CREATE TABLE recipes (id INTEGER PRIMARY KEY, title TEXT NOT NULL) STRICT;
    INSERT INTO recipes (title) VALUES ('Lentil soup');
  `],
  ["carries another application's identifier", `
    PRAGMA application_id = 1196444487;
    CREATE TABLE household (singleton INTEGER PRIMARY KEY, name TEXT NOT NULL) STRICT;
    INSERT INTO household (singleton, name) VALUES (1, 'Another application');
  `],
  ["has a schema version but not the application identifier", `
    PRAGMA user_version = 1;
    CREATE TABLE household (singleton INTEGER PRIMARY KEY, name TEXT NOT NULL) STRICT;
  `],
] as const) {
  test(`opening the application on a database file that ${about} fails as not a household database, and the file is unchanged`, (t) => {
    const directory = privateDataDirectory(t);
    writeDatabase(directory, statements);
    const before = readFileSync(databaseFile(directory));

    assert.throws(() => open(directory), /is not an OpenSkyframe household database/);

    assert.ok(readFileSync(databaseFile(directory)).equals(before));
    assert.deepEqual(readdirSync(directory), databaseAndLock);
  });
}

for (const [about, fail] of [
  ["throws", () => { throw new Error("UNIQUE constraint failed: Dentist at Main Street"); }],
  ["leaves a row that breaks a foreign key", (database: DatabaseSync) => {
    database.exec(`
      PRAGMA defer_foreign_keys = ON;
      INSERT INTO native_calendar_recurrence_exceptions (series_id, original_date, cancelled) VALUES ('no-such-series', '2027-06-14', 1);
    `);
  }],
] as const) {
  test(`when a migration ${about} part way, opening the application fails with a message naming that migration and no row, the schema version is what it was before that migration, the tables are as they were, and the household is served again once the migration is gone`, async (t) => {
    const directory = privateDataDirectory(t);
    writeDatabase(directory, recordedDatabase("before-schema-versions"));
    start(directory);
    const before = dump(directory);
    const applied: string[] = [];
    const failing = [
      ...householdMigrations,
      laterMigration(1, "add chores", (database) => {
        database.exec("CREATE TABLE chores (id INTEGER PRIMARY KEY, title TEXT NOT NULL) STRICT");
        applied.push("add chores");
      }),
      laterMigration(2, "add reward points", (database) => {
        database.exec(`
          CREATE TABLE reward_points (id INTEGER PRIMARY KEY, reward TEXT NOT NULL) STRICT;
          INSERT INTO reward_points (reward) VALUES ('dinner');
          ALTER TABLE wall_display ADD COLUMN name TEXT;
          UPDATE native_calendar_events SET title = 'Changed part way';
        `);
        applied.push("add reward points");
        fail(database);
      }),
      laterMigration(3, "after the one that fails", () => { applied.push("after the one that fails"); }),
    ];

    assert.throws(() => open(directory, failing), (error: Error) =>
      error.message.includes(`Migration ${currentSchemaVersion + 2} (add reward points) failed`)
      && error.message.includes(`schema version ${currentSchemaVersion + 1}`) && !/Dentist|Main Street|no-such-series|dinner/.test(error.message));

    // The migration before it stays applied, the one that failed left nothing, and none after it ran.
    assert.deepEqual(applied, ["add chores", "add reward points"]);
    assert.equal(header(directory).schemaVersion, currentSchemaVersion + 1);
    assert.equal(dump(directory), before
      .replace(`PRAGMA user_version = ${currentSchemaVersion};`, `PRAGMA user_version = ${currentSchemaVersion + 1};`)
      .replace("\nINSERT", "\nCREATE TABLE chores (id INTEGER PRIMARY KEY, title TEXT NOT NULL) STRICT;\n\nINSERT"));
    assert.deepEqual(readdirSync(directory), databaseAndLock);

    const app = open(directory, failing.slice(0, -2));
    t.after(() => app.close());
    assert.deepEqual(await servedFrom(app), servedBefore);
  });
}

test("a database from before schema versions that already holds a recurrence exception of no series is refused with the baseline migration named, and the file is unchanged", (t) => {
  const directory = privateDataDirectory(t);
  // Written by another tool, which did not enforce foreign keys: the server always has.
  writeDatabase(directory, `
    PRAGMA foreign_keys = OFF;
    ${statementsOf(recordedDatabase("before-schema-versions"))}
    INSERT INTO native_calendar_recurrence_exceptions (series_id, original_date, cancelled) VALUES ('no-such-series', '2027-06-14', 1);
  `);
  const before = readFileSync(databaseFile(directory));

  assert.throws(() => open(directory), (error: Error) =>
    error.message.includes("Migration 1 (baseline) failed") && error.message.includes("schema version 0") && !error.message.includes("no-such-series"));

  assert.ok(readFileSync(databaseFile(directory)).equals(before));
  assert.deepEqual(readdirSync(directory), databaseAndLock);
});

test("opening the application on a household database whose schema version is below zero fails with a message that says so, and the file is unchanged", (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, `
    ${statementsOf(recordedDatabase("schema-version-1"))}
    PRAGMA user_version = -1;
  `);
  const before = readFileSync(databaseFile(directory));

  assert.throws(() => open(directory), /The household database is at schema version -1, which no version of OpenSkyframe gives one/);

  assert.ok(readFileSync(databaseFile(directory)).equals(before));
  assert.deepEqual(readdirSync(directory), databaseAndLock);
});

test("a start that cannot begin a migration's transaction, because another connection holds the database past the wait, fails with a message naming that migration, and the database is as it was", (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("before-schema-versions"));
  const before = dump(directory);
  const other = new DatabaseSync(databaseFile(directory));
  t.after(() => other.close());
  other.exec("BEGIN IMMEDIATE");

  assert.throws(() => openAdministration({ directory, origin, passwordCost: recordedPasswordCost, databaseWait: 100 }), (error: Error) =>
    error.message.includes("Migration 1 (baseline) failed") && error.message.includes("schema version 0"));

  other.exec("ROLLBACK");
  assert.equal(dump(directory), before);
});

test("a database two or more versions behind reaches the current version in one start, with each migration applied once and in order", async (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("before-schema-versions"));
  start(directory);
  const applied: number[] = [];
  // The second reads what the first wrote, and the third what the second wrote, so any other order fails.
  const later = [
    ...householdMigrations,
    laterMigration(1, "add chores", (database) => {
      database.exec("CREATE TABLE chores (id INTEGER PRIMARY KEY, title TEXT NOT NULL) STRICT; INSERT INTO chores (title) VALUES ('Water the plants')");
      applied.push(1);
    }),
    laterMigration(2, "add chore notes", (database) => {
      database.exec("ALTER TABLE chores ADD COLUMN notes TEXT; UPDATE chores SET notes = title || ', twice a week'");
      applied.push(2);
    }),
    laterMigration(3, "add chore history", (database) => {
      database.exec("CREATE TABLE chore_history (note TEXT NOT NULL) STRICT; INSERT INTO chore_history (note) SELECT notes FROM chores");
      applied.push(3);
    }),
  ];

  start(directory, later);

  assert.deepEqual(applied, [1, 2, 3]);
  assert.equal(header(directory).schemaVersion, currentSchemaVersion + 3);
  assert.deepEqual(withDatabase(directory, (database) => database.prepare("SELECT note FROM chore_history").all().map(({ note }) => note)),
    ["Water the plants, twice a week"]);

  // The next start applies none of them again, and the household is served as it was.
  const app = open(directory, later);
  t.after(() => app.close());
  assert.deepEqual(applied, [1, 2, 3]);
  assert.deepEqual(await servedFrom(app), servedBefore);
});

test("a database with no version and no tables at all receives every migration, as a new one does", (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, "");

  start(directory);

  assert.equal(dump(directory), newDatabaseDump());
});

test("a new household database at schema version 1 has, byte for byte, the tables and the index of the recorded database from before schema versions", (t) => {
  const directory = privateDataDirectory(t);
  const created = (statements: string) => statements.slice(statements.indexOf("CREATE"), statements.indexOf("\nINSERT"));

  writeDatabase(directory, "");
  withDatabase(directory, (database) => migrateHouseholdDatabase(database, householdMigrations.slice(0, 1)));

  assert.equal(created(dump(directory)), created(recordedDatabase("before-schema-versions")));
});

test("the schema of a new household database after all migrations is byte for byte what is recorded", () => {
  assert.equal(newDatabaseDump(), readFileSync(recordedSchema, "utf8"),
    `The schema after all migrations differs from what is recorded. A migration that has been merged never changes: add a migration with the next number, and record the schema again with: ${recordCommand}`);
});

test("a database is recorded at every schema version from 1 to the current one, and each is migrated to the current version and then serves its household, events and wall displays", async (t) => {
  const recordedVersions = readdirSync(recordedDatabases).flatMap((file) => /^schema-version-(\d+)\.sql$/.exec(file)?.[1] ?? []).map(Number).sort((a, b) => a - b);
  assert.deepEqual(recordedVersions, householdMigrations.map(({ number }) => number),
    "Record a database at the schema version a new migration gives, so that the migration after it is tried on it.");

  for (const version of recordedVersions) {
    const directory = privateDataDirectory(t);
    writeDatabase(directory, recordedDatabase(`schema-version-${version}`));
    assert.deepEqual(header(directory), { schemaVersion: version, applicationId: householdApplicationId });

    const app = await assertServed(directory, servedBefore, t);

    assert.equal(header(directory).schemaVersion, currentSchemaVersion);
    assert.deepEqual(await retryDeletedEvent(app), deletedEventStaysDeleted);
  }
});

test("the recorded database at the current schema version is what the recording command builds from the one before, by the migration to it", () => {
  assert.equal(recordedDatabase(`schema-version-${currentSchemaVersion}`), versionRecording(currentSchemaVersion),
    `Record the database at schema version ${currentSchemaVersion} with: ${recordCommand}`);
});

test("a household database from before recognized browsers, at schema version 23, is brought forward with the table of them, empty, and with every row it held unchanged", (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-23"));
  const rows = (statements: string) => statements.slice(statements.indexOf("\nINSERT"));
  const before = dump(directory);

  withDatabase(directory, (database) => migrateHouseholdDatabase(database, householdMigrations.slice(0, 24)));

  assert.equal(rows(dump(directory)), rows(before));
  assert.equal(header(directory).schemaVersion, 24);
  assert.equal(withDatabase(directory, (database) => database.prepare("SELECT COUNT(*) AS count FROM recognized_browser").get()?.count), 0);
});

test("the recorded database at schema version 1 is the recorded database from before schema versions as the first migration adopts it", () => {
  const adopted = statementsOf(recordedDatabase("before-schema-versions"))
    .replace(/^.*\n.*\n/, `PRAGMA application_id = ${householdApplicationId};\nPRAGMA user_version = 1;\n`);

  assert.equal(statementsOf(recordedDatabase("schema-version-1")), adopted);
});

/** The events table with one constraint changed: an event may end at the moment it starts, which the baseline's table refuses. */
const eventsTableRebuilt = `
  CREATE TABLE native_calendar_events_rebuilt (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('timed', 'all-day')),
    starts_at TEXT NOT NULL,
    ends_at TEXT NOT NULL CHECK (ends_at >= starts_at),
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    timezone TEXT,
    revision TEXT NOT NULL DEFAULT 'initial',
    recurrence_frequency TEXT CHECK (recurrence_frequency IN ('daily', 'weekly', 'monthly', 'yearly')),
    recurrence_weekdays TEXT,
    recurrence_end_date TEXT,
    recurrence_count INTEGER
  ) STRICT;
`;

/** Rebuilds the events table in the usual way: create the new table, copy the rows, drop the old table, rename the new one. */
function rebuildEventsTable(database: DatabaseSync, which = "") {
  database.exec(`
    ${eventsTableRebuilt}
    INSERT INTO native_calendar_events_rebuilt SELECT * FROM native_calendar_events ${which};
    DROP TABLE native_calendar_events;
    ALTER TABLE native_calendar_events_rebuilt RENAME TO native_calendar_events;
  `);
}

const rebuildName = "let an event end when it starts";

/** A migration a later build would hold, which says that it rebuilds the events table. */
function rebuildingMigration(change: Migration["change"] = rebuildEventsTable): Migration {
  return { ...laterMigration(1, rebuildName, change), rebuilds: ["native_calendar_events"] };
}

const recurrenceExceptions = (directory: string) => withDatabase(directory, (database) =>
  database.prepare("SELECT * FROM native_calendar_recurrence_exceptions ORDER BY series_id, original_date").all().map((row) => ({ ...row })));

/** Writes an event that ends at the moment it starts, which the baseline's events table refuses. */
function writeEventEndingWhenItStarts(directory: string) {
  withDatabase(directory, (database) => database.exec(`
    INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title)
    VALUES ('2f1d6c3a-0b7e-4d59-8c21-5a9e4b7f6d10', 'timed', '2027-08-12T15:00:00.000Z', '2027-08-12T15:00:00.000Z', 'School bell')
  `));
}

/** A data directory that holds the recorded database at schema version 1, as this build's own migrations leave it. */
function recordedHousehold(t: TestContext) {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-1"));
  start(directory);
  return directory;
}

test("a migration that says it rebuilds the events table, with a changed constraint, keeps every recurrence exception of the recorded database at schema version 1, each changed and each cancelled occurrence is served as before, and the table carries the changed constraint", async (t) => {
  const directory = recordedHousehold(t);
  const exceptions = recurrenceExceptions(directory);
  assert.deepEqual(exceptions.map(({ cancelled }) => cancelled), [0, 1]);
  assert.throws(() => writeEventEndingWhenItStarts(directory), /CHECK constraint failed/);

  const app = open(directory, [...householdMigrations, rebuildingMigration()]);
  t.after(() => app.close());

  assert.deepEqual(await servedFrom(app), servedBefore);
  assert.deepEqual(await retryDeletedEvent(app), deletedEventStaysDeleted);
  assert.equal(header(directory).schemaVersion, currentSchemaVersion + 1);
  assert.deepEqual(recurrenceExceptions(directory), exceptions);
  // The recurrence exceptions still refer to the events table, under its own name.
  assert.deepEqual(withDatabase(directory, (database) =>
    database.prepare("SELECT \"table\" FROM pragma_foreign_key_list('native_calendar_recurrence_exceptions')").all().map((row) => row.table)),
  ["native_calendar_events"]);

  // The old constraint refused this write, and the new one allows it and still refuses an end before the start.
  writeEventEndingWhenItStarts(directory);
  assert.throws(() => withDatabase(directory, (database) =>
    database.exec("UPDATE native_calendar_events SET ends_at = '2027-08-12T14:00:00.000Z' WHERE title = 'School bell'")), /CHECK constraint failed/);
});

for (const [about, change] of [
  ["fails part way, after it has dropped the old table", (database: DatabaseSync) => {
    rebuildEventsTable(database);
    database.exec("UPDATE native_calendar_events SET title = 'Changed part way'");
    throw new Error("UNIQUE constraint failed: Dentist at Main Street");
  }],
  ["leaves a row that breaks a foreign key, by not copying the series", (database: DatabaseSync) => {
    rebuildEventsTable(database, "WHERE recurrence_frequency IS NULL");
  }],
  ["drops the events table and does not put it back", (database: DatabaseSync) => {
    database.exec("DELETE FROM native_calendar_recurrence_exceptions; DROP TABLE native_calendar_events");
  }],
  ["leaves the recurrence exceptions referring to another table, by renaming the old events table away", (database: DatabaseSync) => {
    database.exec(`
      ALTER TABLE native_calendar_events RENAME TO native_calendar_events_before;
      ${eventsTableRebuilt.replace("native_calendar_events_rebuilt", "native_calendar_events")}
      INSERT INTO native_calendar_events SELECT * FROM native_calendar_events_before;
    `);
  }],
] as const) {
  test(`when a migration that says it rebuilds the events table ${about}, opening the application fails with a message naming that migration and no row, the schema version is what it was, and the events, the recurrence exceptions and the tables are as they were`, async (t) => {
    const directory = recordedHousehold(t);
    const before = dump(directory);
    assert.equal(recurrenceExceptions(directory).length, 2);

    assert.throws(() => open(directory, [...householdMigrations, rebuildingMigration(change)]), (error: Error) =>
      error.message.includes(`Migration ${currentSchemaVersion + 1} (${rebuildName}) failed`)
      && error.message.includes(`schema version ${currentSchemaVersion}.`) && !/Dentist|Main Street|Recital|7777/.test(error.message));

    assert.equal(header(directory).schemaVersion, currentSchemaVersion);
    assert.equal(dump(directory), before);
    assert.deepEqual(readdirSync(directory), databaseAndLock);
    await assertServed(directory, servedBefore, t);
  });
}

for (const [about, change] of [
  ["rebuilds it with every row copied", (database: DatabaseSync) => { rebuildEventsTable(database); }],
  ["drops it and creates it again as it was", (database: DatabaseSync) => {
    const created = database.prepare("SELECT sql FROM sqlite_schema WHERE name = 'native_calendar_events'").get()?.sql;
    database.exec(`
      CREATE TABLE events_aside AS SELECT * FROM native_calendar_events;
      DROP TABLE native_calendar_events;
      ${created};
      INSERT INTO native_calendar_events SELECT * FROM events_aside;
      DROP TABLE events_aside;
    `);
  }],
  ["drops it", (database: DatabaseSync) => { database.exec("DROP TABLE native_calendar_events"); }],
] as const) {
  test(`a migration that removes the events table without saying that it rebuilds it, one that ${about}, fails with a message naming the migration, and every recurrence exception is still there afterwards`, async (t) => {
    const directory = recordedHousehold(t);
    const before = dump(directory);
    const exceptions = recurrenceExceptions(directory);
    assert.equal(exceptions.length, 2);
    let cause: unknown;

    assert.throws(() => open(directory, [...householdMigrations, laterMigration(1, rebuildName, change)]), (error: Error) => {
      cause = error.cause;
      return error.message.includes(`Migration ${currentSchemaVersion + 1} (${rebuildName}) failed`)
        && error.message.includes(`schema version ${currentSchemaVersion}.`);
    });

    assert.match(String(cause), /removes the table native_calendar_events, which another table refers to, without saying that it rebuilds it/);
    assert.deepEqual(recurrenceExceptions(directory), exceptions);
    assert.equal(dump(directory), before);
    await assertServed(directory, servedBefore, t);
  });
}

test("once a migration that rebuilds a table has run, whether it was kept or failed, the connection enforces foreign keys again and holds nothing of the migration runner's", (t) => {
  for (const change of [rebuildEventsTable, () => { throw new Error("fails"); }]) {
    const database = new DatabaseSync(":memory:");
    t.after(() => database.close());
    migrateHouseholdDatabase(database);
    database.exec(`
      INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, recurrence_frequency)
      VALUES ('series', 'timed', '2027-06-07T15:00:00.000Z', '2027-06-07T16:00:00.000Z', 'Piano lesson', 'weekly');
      INSERT INTO native_calendar_recurrence_exceptions (series_id, original_date, cancelled) VALUES ('series', '2027-06-14', 1);
    `);

    try {
      migrateHouseholdDatabase(database, [...householdMigrations, rebuildingMigration(change)]);
    } catch {
      // The second change fails, and the connection is left the same.
    }

    assert.equal(database.prepare("PRAGMA foreign_keys").get()?.foreign_keys, 1);
    assert.equal(database.prepare("SELECT count(*) AS held FROM sqlite_temp_schema").get()?.held, 0);
    assert.throws(() => database.exec("INSERT INTO native_calendar_recurrence_exceptions (series_id, original_date, cancelled) VALUES ('no-such-series', '2027-06-14', 1)"),
      /FOREIGN KEY constraint failed/);
    // Deleting the series still removes its recurrence exceptions.
    database.exec("DELETE FROM native_calendar_events WHERE id = 'series'");
    assert.equal(database.prepare("SELECT count(*) AS held FROM native_calendar_recurrence_exceptions").get()?.held, 0);
  }
});

test("the migration numbers are contiguous from 1 and unique, and each migration has a name of its own", () => {
  assert.deepEqual(householdMigrations.map(({ number }) => number), householdMigrations.map((_, index) => index + 1));
  assert.equal(new Set(householdMigrations.map(({ name }) => name)).size, householdMigrations.length);
  assert.ok(householdMigrations.every(({ name }) => /\S/.test(name)));
});

test("a server whose migrations are not numbered from 1 without a gap does not open a household database", (t) => {
  const directory = privateDataDirectory(t);
  const skipped = [...householdMigrations, laterMigration(2, "skips a number", () => {})];

  assert.throws(() => open(directory, skipped), /numbered from 1 without a gap/);
});

test("no table or index is created, altered or dropped outside the migration registry: the modules built on the household store prepare statements only", () => {
  const source = new URL("../src/", import.meta.url);
  const changesSchema = /\b(?:CREATE|ALTER|DROP)\s+(?:UNIQUE\s+|VIRTUAL\s+|TEMP(?:ORARY)?\s+)?(?:TABLE|INDEX|TRIGGER|VIEW)\b/i;
  const files = (readdirSync(source, { recursive: true }) as string[]).filter((file) => file.endsWith(".ts")).sort();
  assert.ok(files.includes("native-calendar.ts") && files.includes("display-pairing.ts") && files.includes("household-store.ts"));

  assert.deepEqual(files.filter((file) => changesSchema.test(readFileSync(new URL(file, source), "utf8"))), ["household-migrations.ts"]);
});

test("a runtime without the database's online backup function is refused in plain words, and this runtime has it", () => {
  assert.throws(() => requireOnlineBackup({}), /does not offer SQLite's online backup function/);
  requireOnlineBackup();
});

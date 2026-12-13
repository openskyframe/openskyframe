import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openAdministration } from "../src/administration.ts";
import { householdMigrations, migrateHouseholdDatabase, type Migration } from "../src/household-migrations.ts";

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

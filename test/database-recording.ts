import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openAdministration } from "../src/administration.ts";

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

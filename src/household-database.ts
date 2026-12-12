// The household database as a file of the data directory, and what is read from any database file whatever reads it:
// its integrity, and its schema version.
import type { DatabaseSync } from "node:sqlite";

/** The household database's file in the data directory. */
export const householdDatabaseFile = "household.sqlite3";

/** The files SQLite may keep beside a database, each named as the database's own name followed by one of these. */
export const besideDatabase = ["-journal", "-wal", "-shm"] as const;

/** A pattern that matches what may follow a database's name in the name of a file SQLite keeps beside it. */
export const besideDatabasePattern = `(${besideDatabase.join("|")})?`;

/**
 * Runs an operation in one transaction of the mode given, committing what it did when it returns and rolling it back
 * when it throws. An immediate transaction takes the write lock at once, for an operation that reads before it writes.
 */
export function transaction<Result>(database: DatabaseSync, mode: "DEFERRED" | "IMMEDIATE", operation: () => Result): Result {
  database.exec(`BEGIN ${mode}`);
  try {
    const result = operation();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

/** Whether a database passes SQLite's full integrity check. Throws when the file is not a database at all. */
export function passesIntegrityCheck(database: DatabaseSync) {
  return database.prepare("PRAGMA integrity_check(1)").get()?.integrity_check === "ok";
}

/** The schema version of a database: the user version of its file's header, read without migrating it. */
export function schemaVersionOf(database: DatabaseSync) {
  return Number(database.prepare("PRAGMA user_version").get()?.user_version);
}

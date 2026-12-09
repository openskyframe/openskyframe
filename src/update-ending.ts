// Ending an update, the second half of the update sequence. Completing runs with the new version, while it serves
// under the update hold: it records the outcome and removes the rollback copy and the hold, and the running server
// accepts changes again on the next write. Rolling back runs with the previous version and the server stopped: it
// puts the rollback copy back as the household database in place of the failed one, records why, and removes the
// hold. Neither happens by itself, and neither needs the recovery key or reads a backup archive.
import { existsSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applicationVersion } from "./application-version.ts";
import { dataDirectoryInUse, lockDataDirectory } from "./directory-lock.ts";
import { householdMigrations, type Migration } from "./household-migrations.ts";
import {
  prepareUpdateRecords, readUpdateHold, rollbackCopyFile, updateHoldFile, type LeftVersion, type UpdateRolledBackReason,
} from "./updates.ts";

const householdFile = "household.sqlite3";

export interface UpdateCompletionOptions {
  directory: string;
  /** The migrations of the installed version. A test brings its own to stand in for a later build. */
  migrations?: readonly Migration[];
  now?: () => number;
}

export type UpdateCompletion =
  /** Refused: nothing in the data directory changed, and an unfinished update is still unfinished. */
  | { outcome: "refused"; why: "no-update" | "hold-unreadable" | "no-household" }
  | { outcome: "refused"; why: "schema-version-differs"; schemaVersion: number; expected: number }
  | { outcome: "completed"; from: LeftVersion; to: LeftVersion };

/** Reads the schema version of a database file without migrating it. */
function schemaVersionOf(database: DatabaseSync) {
  return Number(database.prepare("PRAGMA user_version").get()?.user_version);
}

/**
 * Completes the update held in a data directory, run with the new version, which may be serving the household
 * meanwhile. It refuses, changing nothing, when no update is held and when the household database is not at the
 * schema version the installed version expects. The outcome is recorded before the rollback copy and the hold are
 * removed, the hold last, so that an interrupted completion is still an unfinished update.
 */
export function completeUpdate({ directory, migrations = householdMigrations, now = Date.now }: UpdateCompletionOptions): UpdateCompletion {
  const hold = readUpdateHold(directory);
  if (!hold) return { outcome: "refused", why: "no-update" };
  if (hold.version === undefined || hold.schemaVersion === undefined) return { outcome: "refused", why: "hold-unreadable" };
  const path = join(directory, householdFile);
  if (!existsSync(path)) return { outcome: "refused", why: "no-household" };
  // Opened beside the running server's own connection, and not through the household store, which would migrate it.
  const database = new DatabaseSync(path);
  let to: LeftVersion;
  try {
    database.exec("PRAGMA busy_timeout = 5000");
    const schemaVersion = schemaVersionOf(database);
    const expected = migrations.at(-1)?.number ?? 0;
    if (schemaVersion !== expected) return { outcome: "refused", why: "schema-version-differs", schemaVersion, expected };
    to = { version: applicationVersion, schemaVersion };
    prepareUpdateRecords(database).recordCompleted({ version: hold.version, schemaVersion: hold.schemaVersion }, to, hold.heldAt, now());
  } finally {
    database.close();
  }
  rmSync(join(directory, rollbackCopyFile), { force: true });
  rmSync(join(directory, updateHoldFile), { force: true });
  return { outcome: "completed", from: { version: hold.version, schemaVersion: hold.schemaVersion }, to };
}

export interface UpdateRollBackOptions {
  directory: string;
  /** Why the update is rolled back, as whoever rolls it back gives it. */
  reason: UpdateRolledBackReason;
  now?: () => number;
}

export type UpdateRollBack =
  /** Refused: nothing in the data directory changed. */
  | { outcome: "refused"; why: "no-update" | "server-running" | "no-rollback-copy" | "rollback-copy-damaged" }
  | { outcome: "rolled-back"; to: LeftVersion };

/**
 * Rolls back the update held in a data directory that no server holds, run with the version the update left. The
 * outcome is recorded in the rollback copy, which then takes the place of the household database, and the hold is
 * removed last. The failed database goes with the files SQLite keeps beside it, which would otherwise be applied
 * to the copy put in its place.
 */
export function rollBackUpdate({ directory, reason, now = Date.now }: UpdateRollBackOptions): UpdateRollBack {
  // Read before the lock is taken, so that a directory with nothing to roll back is not touched at all.
  if (!readUpdateHold(directory)) return { outcome: "refused", why: "no-update" };
  let release;
  try {
    release = lockDataDirectory(directory);
  } catch (error) {
    if (error instanceof Error && error.message === dataDirectoryInUse) return { outcome: "refused", why: "server-running" };
    throw error;
  }
  try {
    const hold = readUpdateHold(directory);
    if (!hold) return { outcome: "refused", why: "no-update" };
    const copyPath = join(directory, rollbackCopyFile);
    if (!existsSync(copyPath)) return { outcome: "refused", why: "no-rollback-copy" };
    const copy = new DatabaseSync(copyPath);
    let to: LeftVersion;
    try {
      let intact = false;
      try {
        intact = copy.prepare("PRAGMA integrity_check(1)").get()?.integrity_check === "ok";
      } catch {
        // A file that is not a database is no rollback copy.
      }
      if (!intact) return { outcome: "refused", why: "rollback-copy-damaged" };
      // Run with the version the update left, which is the version to name when the hold cannot say it.
      to = { version: hold.version ?? applicationVersion, schemaVersion: hold.schemaVersion ?? schemaVersionOf(copy) };
      prepareUpdateRecords(copy).recordRolledBack(to, hold.heldAt, now(), reason);
    } finally {
      copy.close();
    }
    const path = join(directory, householdFile);
    for (const beside of ["-journal", "-wal", "-shm"]) rmSync(path + beside, { force: true });
    renameSync(copyPath, path);
    rmSync(join(directory, updateHoldFile), { force: true });
    return { outcome: "rolled-back", to };
  } finally {
    release();
  }
}

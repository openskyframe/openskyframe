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
  prepareUpdateRecords, readUpdateHold, rollbackCopyFile, updateHoldFile, type LeftVersion, type UpdateHold, type UpdateRolledBackReason,
} from "./updates.ts";

const householdFile = "household.sqlite3";

/** The steps of ending an update after which it can be interrupted, by a power cut or, in a test, on purpose. */
export type UpdateEndingStep = "recorded" | "rollback-copy-removed" | "put-back";

export interface UpdateCompletionOptions {
  directory: string;
  /** The migrations of the installed version. A test brings its own to stand in for a later build. */
  migrations?: readonly Migration[];
  /** The version installed. A test brings its own to stand in for a later build. */
  version?: string;
  now?: () => number;
  /** Called after each step. A test throws from it to stand in for a power cut there. */
  interrupt?: (step: UpdateEndingStep) => void;
}

export type UpdateCompletion =
  /** Refused: nothing in the data directory changed, and an unfinished update is still unfinished. */
  | { outcome: "refused"; why: "no-update" | "hold-unreadable" | "no-household" | "rolled-back" }
  | { outcome: "refused"; why: "schema-version-differs"; schemaVersion: number; expected: number }
  | { outcome: "completed"; from: LeftVersion; to: LeftVersion };

/** The update hold, when it says everything it records, by which the update it holds is known. */
function completeHold(hold: Partial<UpdateHold>): UpdateHold | undefined {
  const { version, schemaVersion, heldAt } = hold;
  return version === undefined || schemaVersion === undefined || heldAt === undefined ? undefined : { version, schemaVersion, heldAt };
}

/** Reads the schema version of a database file without migrating it. */
function schemaVersionOf(database: DatabaseSync) {
  return Number(database.prepare("PRAGMA user_version").get()?.user_version);
}

/**
 * Completes the update held in a data directory, run with the new version, which may be serving the household
 * meanwhile. It refuses, changing nothing, when no update is held, when the household database records the held
 * update as rolled back (a rollback interrupted before it removed the hold), and when the database is not at the
 * schema version the installed version expects. The outcome is recorded before the rollback copy and the hold are
 * removed, the hold last, so that an interrupted completion is still an unfinished update, and running it again
 * finishes it without recording it twice.
 */
export function completeUpdate({
  directory, migrations = householdMigrations, version = applicationVersion, now = Date.now, interrupt,
}: UpdateCompletionOptions): UpdateCompletion {
  const read = readUpdateHold(directory);
  if (!read) return { outcome: "refused", why: "no-update" };
  const hold = completeHold(read);
  if (!hold) return { outcome: "refused", why: "hold-unreadable" };
  const path = join(directory, householdFile);
  if (!existsSync(path)) return { outcome: "refused", why: "no-household" };
  // Opened beside the running server's own connection, and not through the household store, which would migrate it.
  const database = new DatabaseSync(path);
  let to: LeftVersion;
  try {
    database.exec("PRAGMA busy_timeout = 5000");
    const schemaVersion = schemaVersionOf(database);
    // Checked before the schema version: the version the update left expects the schema version it left.
    if (prepareUpdateRecords(database).endingOf(hold) === "rolled-back") return { outcome: "refused", why: "rolled-back" };
    const expected = migrations.at(-1)?.number ?? 0;
    if (schemaVersion !== expected) return { outcome: "refused", why: "schema-version-differs", schemaVersion, expected };
    const records = prepareUpdateRecords(database);
    to = { version, schemaVersion };
    if (records.endingOf(hold) !== "completed") records.recordCompleted({ version: hold.version, schemaVersion: hold.schemaVersion }, to, hold.heldAt, now());
  } finally {
    database.close();
  }
  interrupt?.("recorded");
  rmSync(join(directory, rollbackCopyFile), { force: true });
  interrupt?.("rollback-copy-removed");
  rmSync(join(directory, updateHoldFile), { force: true });
  return { outcome: "completed", from: { version: hold.version, schemaVersion: hold.schemaVersion }, to };
}

/** How a database file records the update a hold names as ended, read without migrating it. */
function endingIn(path: string, hold: UpdateHold) {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    return prepareUpdateRecords(database).endingOf(hold);
  } finally {
    database.close();
  }
}

export interface UpdateRollBackOptions {
  directory: string;
  /** Why the update is rolled back, as whoever rolls it back gives it. */
  reason: UpdateRolledBackReason;
  now?: () => number;
  /** Called after each step. A test throws from it to stand in for a power cut there. */
  interrupt?: (step: UpdateEndingStep) => void;
}

export type UpdateRollBack =
  /** Refused: nothing in the data directory changed. */
  | { outcome: "refused"; why: "no-update" | "server-running" | "no-rollback-copy" | "rollback-copy-damaged" }
  | { outcome: "rolled-back"; to: LeftVersion };

/**
 * Rolls back the update held in a data directory that no server holds, run with the version the update left. The
 * outcome is recorded in the rollback copy, which then takes the place of the household database, and the hold is
 * removed last. The failed database goes with the files SQLite keeps beside it, which would otherwise be applied
 * to the copy put in its place. Run again after it was interrupted, it records nothing twice: a copy already
 * recording the held update as rolled back is put back as it is, and with the copy already put back, which the
 * household database then records, it removes the hold.
 */
export function rollBackUpdate({ directory, reason, now = Date.now, interrupt }: UpdateRollBackOptions): UpdateRollBack {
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
    const path = join(directory, householdFile);
    const known = completeHold(hold);
    if (!existsSync(copyPath)) {
      if (!known || !existsSync(path) || endingIn(path, known) !== "rolled-back") return { outcome: "refused", why: "no-rollback-copy" };
      rmSync(join(directory, updateHoldFile), { force: true });
      return { outcome: "rolled-back", to: { version: known.version, schemaVersion: known.schemaVersion } };
    }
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
      const records = prepareUpdateRecords(copy);
      if (!known || records.endingOf(known) !== "rolled-back") records.recordRolledBack(to, hold.heldAt, now(), reason);
    } finally {
      copy.close();
    }
    interrupt?.("recorded");
    for (const beside of ["-journal", "-wal", "-shm"]) rmSync(path + beside, { force: true });
    renameSync(copyPath, path);
    interrupt?.("put-back");
    rmSync(join(directory, updateHoldFile), { force: true });
    return { outcome: "rolled-back", to };
  } finally {
    release();
  }
}

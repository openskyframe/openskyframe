// Preparing an update, with the server stopped and the version being left still installed: the first half of the
// update sequence. It checks free space and the database's integrity, writes the pre-update backup by the same path
// as every backup, keeps the rollback copy and places the update hold, in that order. When a part fails nothing is
// left behind but the record of why the update was not started.
import { closeSync, existsSync, fsyncSync, openSync, renameSync, rmSync, statfsSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applicationVersion } from "./application-version.ts";
import { backupDestinationOf } from "./backup-destination.ts";
import { backUp, type BackupFailureReason } from "./backups.ts";
import type { TableDeclaration } from "./credential-registry.ts";
import { dataDirectoryInUse, lockDataDirectory } from "./directory-lock.ts";
import { credentialRegistry, openHouseholdStore } from "./household-store.ts";
import type { Migration } from "./household-migrations.ts";
import type { OperationalLog } from "./operational-log.ts";
import { rollbackCopyFile, updateHeld, updateHoldFile, type UpdateHold, type UpdateNotStartedReason } from "./updates.ts";

/** The bytes free for this account on the file system that holds a path. */
export function freeSpaceAt(path: string) {
  const { bavail, bsize } = statfsSync(path);
  return bavail * bsize;
}

export interface UpdatePreparationOptions {
  directory: string;
  /** The backup destination the deployment configured, if any, as the server reads it from its settings. */
  backupDestination?: string;
  /** The free space at a path, in bytes. A test brings its own to stand in for a full disk. */
  freeSpace?: (path: string) => number;
  now?: () => number;
  /** Credentials declared beside the household store's own, as the application takes them. */
  credentials?: readonly TableDeclaration[];
  /** The operational log, where the pre-update backup and any migration write their lines. */
  log?: OperationalLog;
  /** The migrations of the version being left. A test brings its own to stand in for another build. */
  migrations?: readonly Migration[];
}

export type UpdatePreparation =
  /** Refused before anything was looked at: nothing in the data directory changed. */
  | { outcome: "refused"; why: "no-household" | "server-running" | "update-unfinished" }
  | { outcome: "not-started"; reason: UpdateNotStartedReason; backupFailureReason?: BackupFailureReason }
  | { outcome: "prepared"; archive: string; hold: UpdateHold };

/**
 * Whether the file systems of the data directory and the backup destination have room for what preparing writes:
 * on the destination's, the pre-update backup archive, and on the data directory's, the copy that goes into the
 * archive and then the rollback copy. Each is at most the household database's size.
 */
function enoughFreeSpace(directory: string, destination: string, freeSpace: (path: string) => number) {
  const size = statSync(join(directory, "household.sqlite3")).size;
  const destinationPath = existsSync(destination) ? destination : directory;
  const needs = new Map<number, { path: string; bytes: number }>();
  for (const path of [directory, destinationPath]) {
    const device = statSync(path).dev;
    const need = needs.get(device) ?? { path, bytes: 0 };
    need.bytes += size;
    needs.set(device, need);
  }
  return [...needs.values()].every(({ path, bytes }) => freeSpace(path) >= bytes);
}

/** Writes a file owner-only under a part-written name, puts it on disk and only then gives it its name. */
function writeInPlace(path: string, write: (partial: string) => void | Promise<void>) {
  const partial = path + ".partial";
  rmSync(partial, { force: true });
  closeSync(openSync(partial, "wx", 0o600));
  return (async () => {
    try {
      await write(partial);
      const handle = openSync(partial, "r+");
      try {
        fsyncSync(handle);
      } finally {
        closeSync(handle);
      }
      renameSync(partial, path);
    } catch (error) {
      rmSync(partial, { force: true });
      rmSync(partial + "-journal", { force: true });
      throw error;
    }
  })();
}

/** The rollback copy: the whole household database, credentials included, checked for integrity. */
async function writeRollbackCopy(store: ReturnType<typeof openHouseholdStore>, directory: string) {
  await writeInPlace(join(directory, rollbackCopyFile), async (partial) => {
    await store.copyDatabase(partial);
    const copy = new DatabaseSync(partial, { readOnly: true });
    try {
      if (copy.prepare("PRAGMA integrity_check(1)").get()?.integrity_check !== "ok") throw new Error("The rollback copy failed its integrity check.");
    } finally {
      copy.close();
    }
  });
}

async function writeHold(directory: string, hold: UpdateHold) {
  await writeInPlace(join(directory, updateHoldFile), (partial) => {
    const handle = openSync(partial, "w");
    try {
      writeSync(handle, JSON.stringify(hold) + "\n");
    } finally {
      closeSync(handle);
    }
  });
}

/**
 * Prepares an update of the household in a data directory that no server holds. It refuses, changing nothing, when
 * there is no household database, when a server holds the directory, and when an update is unfinished.
 */
export async function prepareUpdate({ directory, backupDestination, freeSpace = freeSpaceAt, now = Date.now, credentials = [], log, migrations }: UpdatePreparationOptions): Promise<UpdatePreparation> {
  if (!existsSync(join(directory, "household.sqlite3"))) return { outcome: "refused", why: "no-household" };
  let release;
  try {
    release = lockDataDirectory(directory);
  } catch (error) {
    if (error instanceof Error && error.message === dataDirectoryInUse) return { outcome: "refused", why: "server-running" };
    throw error;
  }
  try {
    // Checked before the household database is opened, which could migrate it.
    if (updateHeld(directory)) return { outcome: "refused", why: "update-unfinished" };
    const store = openHouseholdStore(directory, { migrations, log, credentials: [...credentialRegistry, ...credentials] });
    try {
      const left = { version: applicationVersion, schemaVersion: store.checkedSchemaVersion() };
      const notStarted = (reason: UpdateNotStartedReason, backupFailureReason?: BackupFailureReason): UpdatePreparation => {
        store.updates.recordNotStarted(left, now(), reason, backupFailureReason);
        return { outcome: "not-started", reason, ...(backupFailureReason ? { backupFailureReason } : {}) };
      };
      const destination = backupDestinationOf(directory, backupDestination);
      if (!enoughFreeSpace(directory, destination.path, freeSpace)) return notStarted("not-enough-free-space");
      if (!store.passesIntegrityCheck()) return notStarted("database-failed-integrity-check");
      const run = await backUp({
        source: store, directory, destination, kind: "pre-update", credentials: [...credentialRegistry, ...credentials], now, log,
      });
      if (run.outcome === "failed") return notStarted("pre-update-backup-failed", run.reason);
      try {
        await writeRollbackCopy(store, directory);
      } catch {
        return notStarted("rollback-copy-not-written");
      }
      const hold = { ...left, heldAt: now() };
      try {
        await writeHold(directory, hold);
      } catch {
        rmSync(join(directory, rollbackCopyFile), { force: true });
        return notStarted("hold-not-written");
      }
      return { outcome: "prepared", archive: run.name, hold };
    } finally {
      store.close();
    }
  } finally {
    release();
  }
}

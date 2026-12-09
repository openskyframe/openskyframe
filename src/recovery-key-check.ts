// Checking a recovery key the administrator typed against the backup archives held, with the live household untouched.
// The key's public half is compared with the fingerprints the server keeps of the key each archive was encrypted to,
// and only a key that matches the newest archive opens it: into a temporary owner-only file in the data directory,
// checked for integrity read-only, and removed. The key is held only for the call, and nothing of it is stored.
import { randomBytes } from "node:crypto";
import { lstat, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backupPublicKey, openBackupArchive } from "./backup-archive.ts";
import { keyFingerprint, type BackupArchiveRecord } from "./backups.ts";
import type { TableDeclaration } from "./credential-registry.ts";

/** The record of each recovery key check holds its time and outcome, and no secret. */
export const recoveryKeyCheckTables: readonly TableDeclaration[] = [
  { table: "recovery_key_checks", holds: "no-secret" },
];

export type RecoveryKeyCheckOutcome =
  | "opens-newest-archive" | "opens-only-older-archives" | "opens-no-archive-held" | "archive-damaged" | "no-archive-yet";

export type RecoveryKeyCheck =
  | { outcome: "no-archive-yet" }
  | { outcome: "opens-newest-archive" | "archive-damaged" | "opens-no-archive-held"; newest: BackupArchiveRecord }
  /** The newest archive the key opens is `opened`, older than `newest`. */
  | { outcome: "opens-only-older-archives"; newest: BackupArchiveRecord; opened: BackupArchiveRecord };

export function prepareRecoveryKeyChecks(database: DatabaseSync) {
  const insert = database.prepare("INSERT INTO recovery_key_checks (checked_at, outcome) VALUES (?, ?)");
  return {
    /** Records that a recovery key was checked, when, and with what outcome. */
    record(checkedAt: number, outcome: RecoveryKeyCheckOutcome) {
      insert.run(checkedAt, outcome);
    },
  };
}

async function isFile(path: string) {
  try {
    return (await lstat(path)).isFile();
  } catch {
    return false;
  }
}

/** Whether the archive opens with the recovery key into a database that passes its integrity check. Leaves no file. */
async function opensIntact(archive: string, recoveryKey: string, directory: string) {
  const opened = join(directory, `recovery-key-check-${randomBytes(8).toString("hex")}.sqlite3`);
  try {
    await openBackupArchive({ archive, recoveryKey, to: opened });
    const database = new DatabaseSync(opened, { readOnly: true });
    try {
      return database.prepare("PRAGMA integrity_check(1)").get()?.integrity_check === "ok";
    } finally {
      database.close();
    }
  } catch {
    // The key's public half was the archive's: whatever stops it opening is in the archive.
    return false;
  } finally {
    await rm(opened, { force: true });
  }
}

/**
 * Checks a recovery key against the backup archives held: the archives of successful runs, newest first, that are
 * still in the destination. Throws `MalformedKey` for text that is not a recovery key, before anything is read.
 */
export async function checkRecoveryKey(options: {
  recoveryKey: string;
  archives: readonly BackupArchiveRecord[];
  destination: string;
  /** The data directory, where the archive is opened for the check. */
  directory: string;
}): Promise<RecoveryKeyCheck> {
  const fingerprint = keyFingerprint(backupPublicKey(options.recoveryKey));
  const held: BackupArchiveRecord[] = [];
  for (const archive of options.archives) {
    if (await isFile(join(options.destination, archive.name))) held.push(archive);
  }
  const [newest] = held;
  if (!newest) return { outcome: "no-archive-yet" };
  if (newest.keyFingerprint !== fingerprint) {
    const opened = held.find((archive) => archive.keyFingerprint === fingerprint);
    return opened ? { outcome: "opens-only-older-archives", newest, opened } : { outcome: "opens-no-archive-held", newest };
  }
  const intact = await opensIntact(join(options.destination, newest.name), options.recoveryKey, options.directory);
  return { outcome: intact ? "opens-newest-archive" : "archive-damaged", newest };
}

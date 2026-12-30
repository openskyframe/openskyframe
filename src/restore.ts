// Restoring a backup archive onto a data directory that no server holds: the archive is opened with the recovery key
// into a temporary owner-only file in the data directory (in a private temporary directory when there is no data
// directory yet) and checked whole (it opens, it passes its integrity check,
// it is a household database with its manifest, at a schema version this version supports) before anything else in
// the data directory changes. The temporary file is then migrated, its credentials removed again, the old
// installation's backup and update records cleared, and the restored record written, and only then does it take
// the household database's place. A household database already there is set aside under a dated name. The key file
// of the integration secret store is neither read nor written: the settings to keep the archive carries are put back
// into the store at the first start, under that installation's own key file.
import { randomBytes } from "node:crypto";
import { chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdtempSync, readdirSync, renameSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DamagedBackupArchive, MalformedKey, openBackupArchive, WrongRecoveryKey } from "./backup-archive.ts";
import { clearInstallationRecords, putSettingsIntoStore, removeLiveCredentials, type TableDeclaration } from "./credential-registry.ts";
import { diagnosticsTime, holdsTable, type DiagnosticsSectionSource } from "./diagnostics-fields.ts";
import { lockDataDirectoryUnlessInUse, serverLockFile } from "./directory-lock.ts";
import { besideDatabase, besideDatabasePattern, householdDatabaseFile, passesIntegrityCheck, schemaVersionOf } from "./household-database.ts";
import { householdApplicationId, householdMigrations, migrateHouseholdDatabase, supportedSchemaVersion, type Migration } from "./household-migrations.ts";
import { noOperationalLog, type OperationalLog } from "./operational-log.ts";
import { abandonedPartWrittenFile, partWrittenFor } from "./part-written-file.ts";
import { updateHeld } from "./updates.ts";
import { updateInProgress } from "./update-sequence.ts";
import { deleteSetupCode } from "./setup-code.ts";

/** The restored record holds the archive's name and times, and no secret. */
export const restoredHouseholdTables: readonly TableDeclaration[] = [
  { table: "restored_household", holds: "no-secret", onRestore: "cleared" },
];

/** That this household was restored: from which archive, made when, and when it was restored. */
export interface RestoredRecord {
  archiveName: string;
  archiveMadeAt: number;
  restoredAt: number;
  /** Whether the administrator has dismissed the notice that says so. */
  dismissed: boolean;
}

/**
 * The restored record, which the store offers to other components: `google-calendar-sync` holds pending calendar
 * edits for review when it finds one, and `home-assistant` asks for a fresh token.
 */
export function prepareRestoredRecord(database: DatabaseSync) {
  const read = database.prepare("SELECT archive_name, archive_made_at, restored_at, dismissed_at FROM restored_household WHERE singleton = 1");
  const dismiss = database.prepare("UPDATE restored_household SET dismissed_at = ? WHERE singleton = 1 AND dismissed_at IS NULL");
  const awaitingSettings = database.prepare("SELECT 1 FROM restored_household WHERE singleton = 1 AND settings_put_back_at IS NULL");
  const settingsPutBack = database.prepare("UPDATE restored_household SET settings_put_back_at = ? WHERE singleton = 1");
  return {
    /** That this household was restored, if it was. */
    latest(): RestoredRecord | undefined {
      const row = read.get();
      return row ? {
        archiveName: String(row.archive_name), archiveMadeAt: Number(row.archive_made_at), restoredAt: Number(row.restored_at),
        dismissed: row.dismissed_at !== null,
      } : undefined;
    },
    /** Records that the administrator dismissed the notice that this household was restored. */
    dismiss(at: number) {
      dismiss.run(at);
    },
    /**
     * At the first start after a restore, puts each setting to keep that the archive carried back into the store of
     * the data directory given that keeps it encrypted, under this installation's own key, and records that it did,
     * in one transaction, so that it is done once.
     */
    putSettingsBack(declarations: readonly TableDeclaration[], directory: string, at: number) {
      if (!awaitingSettings.get()) return;
      database.exec("BEGIN IMMEDIATE");
      try {
        if (awaitingSettings.get()) {
          putSettingsIntoStore(database, declarations, directory);
          settingsPutBack.run(at);
        }
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

/** The restore's section of diagnostics. The archive's name is the administrator's own file name, so only the times are shown. */
export const restoreDiagnostics: DiagnosticsSectionSource = {
  title: "Last restore",
  read(database) {
    const restored = holdsTable(database, "restored_household") ? prepareRestoredRecord(database).latest() : undefined;
    return restored
      ? [
        { name: "Outcome", value: "restored" },
        { name: "Restored at", value: diagnosticsTime(restored.restoredAt) },
        { name: "Archive made at", value: diagnosticsTime(restored.archiveMadeAt) },
      ]
      : [{ name: "Outcome", value: "none recorded" }];
  },
};

/** Why a restore was refused: one reason from this fixed list. Nothing in the data directory changed. */
export type RestoreRefusalReason =
  | "archive-part-written" | "archive-missing" | "update-unfinished" | "update-in-progress" | "directory-not-private"
  | "server-running" | "household-exists" | "no-recovery-key" | "not-a-recovery-key" | "wrong-recovery-key" | "archive-damaged"
  | "not-a-household-archive" | "schema-version-newer" | "migration-failed";

export type Restore =
  | { outcome: "refused"; reason: Exclude<RestoreRefusalReason, "update-in-progress" | "schema-version-newer"> }
  /** An update command run is under way, to the version given. */
  | { outcome: "refused"; reason: "update-in-progress"; to?: string }
  | { outcome: "refused"; reason: "schema-version-newer"; archiveSchemaVersion: number; supported: number }
  | {
    outcome: "restored"; archiveName: string; archiveMadeAt: number; archiveSchemaVersion: number; schemaVersion: number;
    /** The name the household database that was there is set aside under, if one was. */
    setAside?: string;
  };

export interface RestoreOptions {
  directory: string;
  /** The backup archive to restore. */
  archive: string;
  /**
   * Asks for the recovery key, once the restore knows it can go ahead; nothing when none was given. The key is held
   * only for the restore, and is never written anywhere.
   */
  askRecoveryKey: () => Promise<string | undefined>;
  /** Whether the administrator confirmed that a household database already in the data directory is replaced. */
  replaceHousehold: boolean;
  /** The migrations of the installed version. A test brings its own to stand in for another build. */
  migrations?: readonly Migration[];
  /** Every table declared to the credential registry, as the installed version declares them. */
  credentials: readonly TableDeclaration[];
  now?: () => number;
  /** Where each migration the archive's database receives writes its line. */
  log?: OperationalLog;
  /**
   * The system's temporary directory, where the archive is opened when there is no data directory yet. A test
   * brings its own.
   */
  temporaryDirectory?: string;
}

/** The private temporary directory a restore opens an archive into when there is no data directory yet. */
const temporaryDirectoryPrefix = "openskyframe-restore-";

/**
 * Whether a private temporary directory of a restore was left by one that was killed: it is this account's, and
 * neither it nor anything in it was written within the hour, so that no restore is opening an archive into it now.
 */
function abandonedTemporaryDirectory(path: string) {
  try {
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.uid !== process.getuid?.()) return false;
    return [path, ...readdirSync(path).map((name) => join(path, name))].every(abandonedPartWrittenFile);
  } catch {
    return false;
  }
}

/**
 * Removes from the system's temporary directory the private temporary directories that killed restores left, each
 * holding an opened household database: those of this account last written more than an hour ago. A younger one may
 * be another restore's, at work now.
 */
function removeAbandonedTemporaryDirectories(temporaryDirectory: string) {
  let names: string[];
  try {
    names = readdirSync(temporaryDirectory);
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(temporaryDirectory, name);
    if (name.startsWith(temporaryDirectoryPrefix) && abandonedTemporaryDirectory(path)) rmSync(path, { recursive: true, force: true });
  }
}

/** A household database a restore set aside, with the files SQLite keeps beside it. */
const setAsidePattern = new RegExp(`^household-set-aside-[0-9TZ.-]+\\.sqlite3${besideDatabasePattern}$`);
/** The database a restore opens an archive into, under a temporary name, and that a recovery key check opens one into. */
const openedRestore = /^restore-[0-9a-f]{16}\.sqlite3$/;
const openedForCheck = /^recovery-key-check-[0-9a-f]{16}\.sqlite3$/;

/**
 * Whether a file is what an interrupted opening of a backup archive into the data directory leaves: a restore's
 * opened database, and the part-written file of a restore or a recovery key check.
 */
function openingLeftover(name: string) {
  const written = partWrittenFor(name);
  return openedRestore.test(name) || (written !== undefined && (openedRestore.test(written) || openedForCheck.test(written)));
}

function isFile(path: string) {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

/** A time as a file name can hold it. */
function dated(at: number) {
  return new Date(at).toISOString().replaceAll(":", "-");
}

/**
 * Checks the opened archive's database, then readies it to be the household database: migrated to this version's
 * schema version, its live credentials removed, the tables of the old installation's own records cleared, as each
 * table declares (its backup runs, update records, recovery key checks, backup destination confirmations, manifest
 * and restored record), and the restored record written.
 */
function readyRestoredDatabase(path: string, { migrations = householdMigrations, credentials, log = noOperationalLog }: RestoreOptions,
  record: { archiveName: string; restoredAt: number }) {
  const database = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  try {
    let intact = false;
    try {
      intact = passesIntegrityCheck(database);
    } catch {
      // What the archive holds is not a database.
    }
    if (!intact) return { outcome: "refused", reason: "archive-damaged" } as const;
    if (database.prepare("PRAGMA application_id").get()?.application_id !== householdApplicationId) {
      return { outcome: "refused", reason: "not-a-household-archive" } as const;
    }
    let manifest;
    try {
      manifest = database.prepare("SELECT made_at FROM backup_manifest WHERE singleton = 1").get();
    } catch {
      manifest = undefined;
    }
    if (!manifest) return { outcome: "refused", reason: "not-a-household-archive" } as const;
    const archiveSchemaVersion = schemaVersionOf(database);
    const supported = supportedSchemaVersion(migrations);
    if (archiveSchemaVersion > supported) {
      return { outcome: "refused", reason: "schema-version-newer", archiveSchemaVersion, supported } as const;
    }
    try {
      migrateHouseholdDatabase(database, migrations, log);
    } catch {
      return { outcome: "refused", reason: "migration-failed" } as const;
    }
    const archiveMadeAt = Number(manifest.made_at);
    database.exec("BEGIN IMMEDIATE");
    try {
      // An archive never holds a live credential, but a restore does not rely on that.
      removeLiveCredentials(database, credentials);
      clearInstallationRecords(database, credentials);
      database.prepare("INSERT INTO restored_household (singleton, archive_name, archive_made_at, restored_at) VALUES (1, ?, ?, ?)")
        .run(record.archiveName, archiveMadeAt, record.restoredAt);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    return { outcome: "ready", archiveMadeAt, archiveSchemaVersion, schemaVersion: supported } as const;
  } finally {
    database.close();
  }
}

/** The refusal of a restore while an update is unfinished or under way, if one is. */
function refusedForUpdate(directory: string): Restore | undefined {
  if (updateHeld(directory)) return { outcome: "refused", reason: "update-unfinished" };
  const progress = updateInProgress(directory);
  return progress && { outcome: "refused", reason: "update-in-progress", ...(progress === "unreadable" ? {} : { to: progress.to }) };
}

/**
 * Restores a backup archive onto the data directory, which no server may hold. It refuses, changing nothing, while
 * an update is unfinished, while a server holds the directory, when a household database is there and replacing it
 * was not confirmed, and when the archive does not open with the recovery key, is damaged, holds no household
 * database or holds one at a newer schema version than this version supports. Until the whole archive has been
 * checked nothing in the data directory changes: it is not made when it is not there, the archive is opened into it
 * under a temporary name that is removed again, or into a private temporary directory when there is no data
 * directory yet, and leftovers of an interrupted opening of an archive are removed only after that, and are never
 * taken for the restored database.
 */
export async function restoreHousehold(options: RestoreOptions): Promise<Restore> {
  const { directory, archive, askRecoveryKey, replaceHousehold, now = Date.now, temporaryDirectory: systemTemporary = tmpdir() } = options;
  removeAbandonedTemporaryDirectories(systemTemporary);
  if (partWrittenFor(basename(archive)) !== undefined) return { outcome: "refused", reason: "archive-part-written" };
  const updating = refusedForUpdate(directory);
  if (updating) return updating;
  const existed = existsSync(directory);
  if (existed) {
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || (stat.mode & 0o077) !== 0) return { outcome: "refused", reason: "directory-not-private" };
  }
  // A directory where no server has taken the lock has had no server: the lock is taken, making its file, only
  // when something is about to change.
  const lockedBefore = existed && existsSync(join(directory, serverLockFile));
  let release = lockedBefore ? lockDataDirectoryUnlessInUse(directory) : undefined;
  if (lockedBefore && !release) return { outcome: "refused", reason: "server-running" };
  const path = join(directory, householdDatabaseFile);
  let opened: string | undefined;
  let temporaryDirectory: string | undefined;
  let restored = false;
  try {
    if (existsSync(path) && !replaceHousehold) return { outcome: "refused", reason: "household-exists" };
    if (!isFile(archive)) return { outcome: "refused", reason: "archive-missing" };
    // The lock stays held while the recovery key is typed: of two restores at once, one would otherwise delete the
    // household the other set aside. The prompt's time limit bounds the wait.
    const recoveryKey = await askRecoveryKey();
    if (!recoveryKey) return { outcome: "refused", reason: "no-recovery-key" };

    // Made owner-only, as the data directory is.
    if (!existed) temporaryDirectory = mkdtempSync(join(systemTemporary, temporaryDirectoryPrefix));
    const openedName = `restore-${randomBytes(8).toString("hex")}.sqlite3`;
    opened = join(temporaryDirectory ?? directory, openedName);
    try {
      await openBackupArchive({ archive, recoveryKey, to: opened });
    } catch (error) {
      if (error instanceof MalformedKey) return { outcome: "refused", reason: "not-a-recovery-key" };
      if (error instanceof WrongRecoveryKey) return { outcome: "refused", reason: "wrong-recovery-key" };
      if (error instanceof DamagedBackupArchive) return { outcome: "refused", reason: "archive-damaged" };
      throw error;
    }
    const restoredAt = now();
    const archiveName = basename(archive);
    const ready = readyRestoredDatabase(opened, options, { archiveName, restoredAt });
    if (ready.outcome === "refused") return ready;

    // Every check of the archive has passed: from here on the data directory changes, made if it is not there.
    release ??= lockDataDirectoryUnlessInUse(directory);
    // An update may have been prepared since the first look, in a directory where no lock was taken then.
    const updatingNow = refusedForUpdate(directory);
    if (updatingNow) return updatingNow;
    if (!release) return { outcome: "refused", reason: "server-running" };
    // A server may have started, made a household database and stopped while the archive was being opened.
    if (existsSync(path) && !replaceHousehold) return { outcome: "refused", reason: "household-exists" };
    for (const name of readdirSync(directory)) {
      const leftover = join(directory, name);
      // A part-written file written to within the hour may be one a recovery key check is writing now.
      if (name !== openedName && openingLeftover(name) && (partWrittenFor(name) === undefined || abandonedPartWrittenFile(leftover))) {
        rmSync(leftover, { force: true });
      }
    }
    if (temporaryDirectory) {
      const inDirectory = join(directory, openedName);
      opened = inDirectory;
      copyFileSync(join(temporaryDirectory, openedName), inDirectory, constants.COPYFILE_EXCL);
      chmodSync(inDirectory, 0o600);
    }
    let setAside: string | undefined;
    if (existsSync(path)) {
      setAside = `household-set-aside-${dated(restoredAt)}.sqlite3`;
      // The files SQLite keeps beside the database go with it, owner-only as it is.
      for (const beside of besideDatabase) {
        if (!existsSync(path + beside)) continue;
        renameSync(path + beside, join(directory, setAside + beside));
        chmodSync(join(directory, setAside + beside), 0o600);
      }
      renameSync(path, join(directory, setAside));
      chmodSync(join(directory, setAside), 0o600);
      // One set-aside database is kept: the one set aside now.
      for (const name of readdirSync(directory)) {
        if (setAsidePattern.test(name) && name !== setAside && !besideDatabase.some((beside) => name === setAside + beside)) {
          rmSync(join(directory, name), { force: true });
        }
      }
    }
    renameSync(opened, path);
    // The restored household is claimed: the setup code of the one it replaced claims nothing any more.
    deleteSetupCode(directory);
    restored = true;
    return {
      outcome: "restored", archiveName, archiveMadeAt: ready.archiveMadeAt, archiveSchemaVersion: ready.archiveSchemaVersion,
      schemaVersion: ready.schemaVersion, ...(setAside ? { setAside } : {}),
    };
  } finally {
    if (opened && !restored) {
      rmSync(opened, { force: true });
      for (const beside of besideDatabase) rmSync(opened + beside, { force: true });
    }
    if (temporaryDirectory) rmSync(temporaryDirectory, { recursive: true, force: true });
    release?.();
    // A data directory the restore made, and left empty, is not left behind.
    if (!existed && !restored) {
      try {
        rmdirSync(directory);
      } catch {
        // It holds something, or was never made.
      }
    }
  }
}

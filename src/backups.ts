// Backups of the household database: the backup public key the server keeps in place of the recovery key, the record
// of each backup run, and the run itself, which writes a backup archive to the backup destination.
import { createHash, randomBytes } from "node:crypto";
import { closeSync, openSync, readdirSync, rmSync, statSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applicationVersion } from "./application-version.ts";
import { UnverifiedBackupArchive, writeBackupArchive } from "./backup-archive.ts";
import { destinationAvailability, type BackupDestination, type prepareBackupDestinations } from "./backup-destination.ts";
import { removeCredentials, type TableDeclaration } from "./credential-registry.ts";
import { noOperationalLog, type OperationalLog } from "./operational-log.ts";

export type BackupKind = "scheduled" | "on-demand" | "pre-update";

/** Why a backup run failed: one reason from this fixed list, in the words administration shows. */
export const backupFailureReasons = {
  "not-set-up": "Backups are not set up.",
  "destination-unavailable": "The backup destination is not available.",
  "destination-not-confirmed": "The backup destination has not been confirmed.",
  "destination-not-writable": "The backup destination cannot be written to, or is full.",
  "copy-failed-integrity-check": "The copy of the household database failed its integrity check.",
  "archive-not-verified": "The backup archive could not be verified after it was written.",
  interrupted: "The backup was interrupted.",
} as const;

export type BackupFailureReason = keyof typeof backupFailureReasons;

/**
 * The backup public key is a setting to keep: a restored household backs up under the same recovery key. The record
 * of backup runs and the manifest hold no secret.
 */
export const backupTables: readonly TableDeclaration[] = [
  {
    table: "backup_public_key", holds: "secrets", columns: {
      singleton: { kind: "not-a-secret" },
      public_key: { kind: "setting-to-keep" },
      fingerprint: { kind: "not-a-secret" },
      set_up_at: { kind: "not-a-secret" },
    },
  },
  { table: "backup_runs", holds: "no-secret" },
  { table: "backup_manifest", holds: "no-secret" },
];

/** How many archives of successful runs retention keeps: scheduled ones, and on-demand and pre-update ones counted apart. */
export const archivesKept = { scheduled: 7, others: 3 } as const;

/** How long the record of a backup run is kept, in milliseconds: ninety days. */
export const runRecordsKeptFor = 90 * 24 * 60 * 60 * 1000;

/** A short fingerprint of a backup public key, which tells the recovery key that opens an archive from another. */
export function keyFingerprint(publicKey: string) {
  return createHash("sha256").update(publicKey).digest("hex").slice(0, 16).match(/.{4}/g)!.join("-");
}

export interface BackupArchiveRecord {
  name: string;
  size: number;
  /** When the archive was written, in milliseconds since the epoch. */
  madeAt: number;
  kind: BackupKind;
  keyFingerprint: string;
}

export interface BackupRunRecord {
  kind: BackupKind;
  startedAt: number;
  endedAt: number;
  outcome: "succeeded" | "failed";
  failureReason?: BackupFailureReason;
}

export function prepareBackups(database: DatabaseSync) {
  const readKey = database.prepare("SELECT public_key, fingerprint FROM backup_public_key WHERE singleton = 1");
  const saveKey = database.prepare(`
    INSERT INTO backup_public_key (singleton, public_key, fingerprint, set_up_at) VALUES (1, ?, ?, ?)
    ON CONFLICT (singleton) DO UPDATE SET public_key = excluded.public_key, fingerprint = excluded.fingerprint, set_up_at = excluded.set_up_at
  `);
  const start = database.prepare("INSERT INTO backup_runs (kind, started_at, outcome, key_fingerprint) VALUES (?, ?, 'running', ?) RETURNING id");
  const finish = database.prepare(`
    UPDATE backup_runs SET ended_at = ?, outcome = ?, archive_name = ?, archive_size = ?, failure_reason = ?
    WHERE id = ? AND outcome = 'running'
  `);
  const interrupted = database.prepare(`
    UPDATE backup_runs SET ended_at = started_at, outcome = 'failed', failure_reason = 'interrupted' WHERE outcome = 'running'
  `);
  const archives = database.prepare(`
    SELECT archive_name, archive_size, ended_at, kind, key_fingerprint FROM backup_runs
    WHERE outcome = 'succeeded' ORDER BY ended_at DESC, id DESC
  `);
  const latest = database.prepare(`
    SELECT kind, started_at, ended_at, outcome, failure_reason FROM backup_runs
    WHERE outcome <> 'running' ORDER BY ended_at DESC, id DESC LIMIT 1
  `);
  const latestScheduled = database.prepare(`
    SELECT kind, started_at, ended_at, outcome, failure_reason FROM backup_runs
    WHERE outcome <> 'running' AND kind = 'scheduled' ORDER BY started_at DESC, id DESC LIMIT 1
  `);
  // Each successful run's place among those of its group, newest first: scheduled ones, and the others counted apart.
  const placed = `
    SELECT id, archive_name, ROW_NUMBER() OVER (PARTITION BY kind = 'scheduled' ORDER BY ended_at DESC, id DESC) AS place,
      CASE WHEN kind = 'scheduled' THEN ${archivesKept.scheduled} ELSE ${archivesKept.others} END AS kept
    FROM backup_runs WHERE outcome = 'succeeded'
  `;
  const beyondKept = database.prepare(`SELECT archive_name FROM (${placed}) WHERE place > kept ORDER BY id`);
  const prune = database.prepare(`
    DELETE FROM backup_runs WHERE ended_at < ? AND id NOT IN (SELECT id FROM (${placed}) WHERE place <= kept)
  `);
  const toRecord = (row: Record<string, unknown>): BackupRunRecord => ({
    kind: row.kind as BackupKind, startedAt: Number(row.started_at), endedAt: Number(row.ended_at),
    outcome: row.outcome as BackupRunRecord["outcome"], failureReason: (row.failure_reason ?? undefined) as BackupFailureReason | undefined,
  });

  return {
    /** The backup public key archives are encrypted to, with its fingerprint, or nothing when backups are not set up. */
    publicKey() {
      const row = readKey.get();
      return row ? { publicKey: String(row.public_key), fingerprint: String(row.fingerprint) } : undefined;
    },
    /** Keeps a backup public key, in place of any earlier one, and nothing of the recovery key it belongs to. */
    savePublicKey(publicKey: string, at: number) {
      saveKey.run(publicKey, keyFingerprint(publicKey), at);
    },
    /** Records a run as running, encrypting to the key with the fingerprint given if any, and gives the record's number. */
    startRun(kind: BackupKind, startedAt: number, fingerprint: string | undefined) {
      return Number(start.get(kind, startedAt, fingerprint ?? null)?.id);
    },
    /** Records how a running run ended: with the archive it wrote, or with the reason it failed. */
    finishRun(id: number, endedAt: number, outcome: { archive: { name: string; size: number } } | { failureReason: BackupFailureReason }) {
      const archive = "archive" in outcome ? outcome.archive : undefined;
      const failureReason = "failureReason" in outcome ? outcome.failureReason : null;
      finish.run(endedAt, archive ? "succeeded" : "failed", archive?.name ?? null, archive?.size ?? null, failureReason, id);
    },
    /**
     * Records every run still recorded as running as interrupted. Called when the server starts, which holds the data
     * directory alone, so no run of its own is running yet.
     */
    recordInterruptedRuns() {
      interrupted.run();
    },
    /** The archives of successful runs, newest first. */
    archives(): BackupArchiveRecord[] {
      return archives.all().map((row) => ({
        name: String(row.archive_name), size: Number(row.archive_size), madeAt: Number(row.ended_at),
        kind: row.kind as BackupKind, keyFingerprint: String(row.key_fingerprint),
      }));
    },
    /** The most recent run, if any has been recorded. */
    latestRun(): BackupRunRecord | undefined {
      const row = latest.get();
      return row ? toRecord(row) : undefined;
    },
    /** The scheduled run started most recently, of those that have ended. */
    latestScheduledRun(): BackupRunRecord | undefined {
      const row = latestScheduled.get();
      return row ? toRecord(row) : undefined;
    },
    /**
     * The names of the archives of successful runs beyond those retention keeps: the seven most recent scheduled ones
     * and, counted apart, the three most recent on-demand and pre-update ones.
     */
    archivesBeyondKept() {
      return beyondKept.all().map((row) => String(row.archive_name));
    },
    /**
     * Removes the records of runs that ended before the moment given, except those of the archives retention keeps,
     * which stay recorded so that the server still knows it wrote them.
     */
    pruneRuns(endedBefore: number) {
      prune.run(endedBefore);
    },
  };
}

/**
 * Retention, which applies after a successful scheduled backup and only then: removes from the destination the
 * archives of successful runs beyond those kept. It removes only files the server recorded writing, by the names it
 * recorded, and leaves every other file in the destination where it is.
 */
export async function removeArchivesBeyondKept(backups: ReturnType<typeof prepareBackups>, destination: string) {
  for (const name of backups.archivesBeyondKept()) {
    if (basename(name) === name) await rm(join(destination, name), { force: true });
  }
}

/** What a backup run needs of the household store. */
export interface BackupSource {
  backups: ReturnType<typeof prepareBackups>;
  /** The configured backup destinations the administrator confirmed. */
  backupDestinations: ReturnType<typeof prepareBackupDestinations>;
  /** Copies the household database with its online backup facility, through the server's own connection. */
  copyDatabase(to: string): Promise<unknown>;
}

/** The name of a backup archive, which says why and when it was made: its kind and the UTC time. */
function archiveName(kind: BackupKind, at: number) {
  return `openskyframe-${kind}-${new Date(at).toISOString().replaceAll(":", "-")}.sqlite3.gz.age`;
}

/** The temporary copy a run makes in the data directory, and the files SQLite keeps beside it. */
const temporaryCopy = /^backup-copy-[0-9a-f]{16}\.sqlite3(-journal|-wal|-shm)?$/;

/**
 * Removes from the data directory the temporary copies of the household database that runs left when the server
 * stopped mid-run: such a copy may still hold live credentials. Called when the server starts and as each run
 * begins, by what holds the data directory's lock and runs one backup at a time, so none of them is in use.
 */
export function removeTemporaryCopies(directory: string) {
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    return;
  }
  for (const name of names) if (temporaryCopy.test(name)) rmSync(join(directory, name), { force: true });
}

/** The part-written file of an archive that a run left when it was interrupted: never a backup archive. */
const partWrittenArchive = /^openskyframe-(scheduled|on-demand|pre-update)-[0-9TZ.-]+\.sqlite3\.gz\.age\.[0-9a-f]{16}\.partial$/;

/** How long ago a part-written file was last written before it is taken for one an interrupted run left: an hour. */
const partWrittenAbandonedAfter = 60 * 60 * 1000;

/**
 * Whether a part-written file was last written more than an hour ago, so that nothing is writing it now. Another
 * installation may share a backup destination, and its file in progress is written to all the time. Compared with
 * the system clock, which gave the file its time.
 */
export function abandonedPartWrittenFile(path: string) {
  try {
    return Date.now() - statSync(path).mtimeMs > partWrittenAbandonedAfter;
  } catch {
    return false;
  }
}

/**
 * Removes from the destination the part-written archives that interrupted runs left, as the next run begins: those
 * last written more than an hour ago, since another installation sharing the destination may be writing the others.
 */
async function removePartWrittenArchives(destination: string) {
  let names: string[];
  try {
    names = await readdir(destination);
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(destination, name);
    if (partWrittenArchive.test(name) && abandonedPartWrittenFile(path)) await rm(path, { force: true });
  }
}

class RunFailure extends Error {
  readonly reason: BackupFailureReason;
  constructor(reason: BackupFailureReason) {
    super(backupFailureReasons[reason]);
    this.reason = reason;
  }
}

/**
 * Makes the copy that goes into an archive: taken through the server's own connection while household writes go on,
 * checked for integrity, given its manifest row and stripped of credentials. Removed rows are overwritten and the
 * copy is rebuilt, so nothing removed is left in its free pages.
 */
async function preparedCopy(source: BackupSource, copy: string, run: { kind: BackupKind; at: number; fingerprint: string },
  credentials: readonly TableDeclaration[]) {
  // The online backup facility makes a file that others may read; this one is the server's account's alone from the start.
  closeSync(openSync(copy, "wx", 0o600));
  await source.copyDatabase(copy);
  const database = new DatabaseSync(copy);
  try {
    const { integrity_check: found } = database.prepare("PRAGMA integrity_check(1)").get() ?? {};
    if (found !== "ok") throw new RunFailure("copy-failed-integrity-check");
    database.exec("PRAGMA secure_delete = ON; BEGIN IMMEDIATE");
    removeCredentials(database, credentials);
    const schemaVersion = Number(database.prepare("PRAGMA user_version").get()?.user_version);
    database.prepare(`
      INSERT INTO backup_manifest (singleton, application_version, schema_version, made_at, kind, key_fingerprint) VALUES (1, ?, ?, ?, ?, ?)
    `).run(applicationVersion, schemaVersion, run.at, run.kind, run.fingerprint);
    database.exec("COMMIT; VACUUM");
  } catch (error) {
    if (database.isTransaction) database.exec("ROLLBACK");
    throw error instanceof RunFailure ? error : new RunFailure("copy-failed-integrity-check");
  } finally {
    database.close();
  }
}

/**
 * Runs one backup: writes a backup archive of the household database to the destination and records the run, with
 * its reason when it fails. The archive is the database copy and nothing else: no other file of the data directory
 * goes into it or to the destination. A run that fails leaves no file under an archive name.
 */
export async function backUp(options: {
  source: BackupSource;
  /** The data directory, where the copy is made before it is encrypted. */
  directory: string;
  destination: BackupDestination;
  kind: BackupKind;
  credentials: readonly TableDeclaration[];
  now?: () => number;
  /** Where the run's line goes: its kind, its outcome and, when it fails, the reason. */
  log?: OperationalLog;
}) {
  const { source, directory, destination, kind, credentials, now = Date.now, log = noOperationalLog } = options;
  const startedAt = now();
  const key = source.backups.publicKey();
  const run = source.backups.startRun(kind, startedAt, key?.fingerprint);
  const end = (outcome: Parameters<typeof source.backups.finishRun>[2]) => source.backups.finishRun(run, Math.max(now(), startedAt), outcome);
  const copy = join(directory, `backup-copy-${randomBytes(8).toString("hex")}.sqlite3`);
  try {
    removeTemporaryCopies(directory);
    if (!key) throw new RunFailure("not-set-up");
    const availability = destinationAvailability(source.backupDestinations, destination);
    if (availability === "not-confirmed") throw new RunFailure("destination-not-confirmed");
    if (availability === "unavailable") throw new RunFailure("destination-unavailable");
    // Only the default destination is made: a configured one exists while it is mounted, and is never made beneath it.
    try {
      if (!destination.configured) await mkdir(destination.path, { recursive: true, mode: 0o700 });
    } catch {
      throw new RunFailure("destination-not-writable");
    }
    await removePartWrittenArchives(destination.path);
    await preparedCopy(source, copy, { kind, at: startedAt, fingerprint: key.fingerprint }, credentials);
    const name = archiveName(kind, startedAt);
    let size;
    try {
      ({ size } = await writeBackupArchive({ from: copy, archive: join(destination.path, name), publicKey: key.publicKey }));
    } catch (error) {
      throw new RunFailure(error instanceof UnverifiedBackupArchive ? "archive-not-verified" : "destination-not-writable");
    }
    end({ archive: { name, size } });
    log({ step: "backup", outcome: "succeeded", kind });
    return { outcome: "succeeded", name } as const;
  } catch (error) {
    const reason = error instanceof RunFailure ? error.reason : "copy-failed-integrity-check";
    end({ failureReason: reason });
    log({ step: "backup", outcome: "failed", kind, reason });
    return { outcome: "failed", reason } as const;
  } finally {
    await rm(copy, { force: true });
    await rm(copy + "-journal", { force: true });
  }
}

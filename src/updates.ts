// Updates of the server: the update hold, which puts the server in a write pause while an update is under way, the
// rollback copy kept beside it, and the records of how updates ended, kept in the household database.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { BackupFailureReason } from "./backups.ts";
import type { TableDeclaration } from "./credential-registry.ts";

/**
 * The update hold: a small file in the data directory, written last when an update is prepared, that names the
 * version and schema version being left and the time. While it is there the server is in a write pause. It is a
 * file and not a row because rolling back replaces the household database.
 */
export const updateHoldFile = "update-hold.json";

/**
 * The rollback copy: the household database as it was when the update was prepared, credentials included, kept in
 * the data directory with owner-only permissions until the update is completed or rolled back.
 */
export const rollbackCopyFile = "rollback-copy.sqlite3";

/** The commands that end an unfinished update. */
export const updateEndingCommands = { complete: "complete-update", rollBack: "roll-back-update" } as const;

/** The records of how updates ended hold no secret: versions, times and reasons. */
export const updateTables: readonly TableDeclaration[] = [
  { table: "update_records", holds: "no-secret" },
];

/** What a change refused during a write pause is told. */
export const writePauseMessage = "The household is being updated. Nothing was changed. Try again in a few minutes.";

/** Why an update was not started: one reason from this fixed list, in the words administration shows. */
export const updateNotStartedReasons = {
  "not-enough-free-space": "There was not enough free space for the pre-update backup and the rollback copy.",
  "database-failed-integrity-check": "The household database failed its integrity check.",
  "pre-update-backup-failed": "The pre-update backup failed.",
  "rollback-copy-not-written": "The rollback copy could not be written.",
  "hold-not-written": "The update hold could not be written.",
} as const;

export type UpdateNotStartedReason = keyof typeof updateNotStartedReasons;

/** The version and schema version an update leaves. */
export interface LeftVersion {
  version: string;
  schemaVersion: number;
}

/** What the update hold records: the version and schema version being left, and when the hold was placed. */
export interface UpdateHold extends LeftVersion {
  heldAt: number;
}

/** Whether the update hold is in the data directory, which is what puts the server in a write pause. */
export function updateHeld(directory: string) {
  return existsSync(join(directory, updateHoldFile));
}

/**
 * What the update hold of a data directory records, or nothing when there is none. A hold that cannot be read is
 * still a hold: it is given with nothing known of it.
 */
export function readUpdateHold(directory: string): Partial<UpdateHold> | undefined {
  let text;
  try {
    text = readFileSync(join(directory, updateHoldFile), "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    return {};
  }
  try {
    const { version, schemaVersion, heldAt } = JSON.parse(text) as Record<string, unknown>;
    return {
      ...(typeof version === "string" ? { version } : {}),
      ...(typeof schemaVersion === "number" ? { schemaVersion } : {}),
      ...(typeof heldAt === "number" ? { heldAt } : {}),
    };
  } catch {
    return {};
  }
}

/** The record of how the last update ended. */
export type UpdateRecord = {
  from: LeftVersion;
  recordedAt: number;
} & (
  | { outcome: "not-started"; reason: UpdateNotStartedReason; backupFailureReason?: BackupFailureReason }
  | { outcome: "completed" | "rolled-back" }
);

export function prepareUpdateRecords(database: DatabaseSync) {
  const notStarted = database.prepare(`
    INSERT INTO update_records (outcome, from_version, from_schema_version, recorded_at, reason, backup_failure_reason)
    VALUES ('not-started', ?, ?, ?, ?, ?)
  `);
  const latest = database.prepare(`
    SELECT outcome, from_version, from_schema_version, recorded_at, reason, backup_failure_reason
    FROM update_records ORDER BY id DESC LIMIT 1
  `);
  return {
    /** Records that an update was not started, and why. */
    recordNotStarted(from: LeftVersion, at: number, reason: UpdateNotStartedReason, backupFailureReason?: BackupFailureReason) {
      notStarted.run(from.version, from.schemaVersion, at, reason, backupFailureReason ?? null);
    },
    /** How the last update ended, if any has been recorded. */
    latest(): UpdateRecord | undefined {
      const row = latest.get();
      if (!row) return undefined;
      const from = { version: String(row.from_version), schemaVersion: Number(row.from_schema_version) };
      const recordedAt = Number(row.recorded_at);
      if (row.outcome === "not-started") {
        return {
          outcome: "not-started", from, recordedAt, reason: row.reason as UpdateNotStartedReason,
          ...(row.backup_failure_reason ? { backupFailureReason: row.backup_failure_reason as BackupFailureReason } : {}),
        };
      }
      return { outcome: row.outcome as "completed" | "rolled-back", from, recordedAt };
    },
  };
}

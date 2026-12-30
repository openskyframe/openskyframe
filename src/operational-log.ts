// The operational log: one line on standard output for each start, stop, migration, backup run, recovery key check,
// backup destination confirmation, restore, reset of the administrator password and update step, and for each failed write
// to the recognized browsers and each failed request. Every line is written through `operationalLog`, which takes named
// fields whose values come from fixed lists, numbers and versions, so that no free text from the household, and no
// key, password, credential or pairing code, can reach the log. Collecting and rotating the output is the service
// manager's or the container runtime's job.
import type { PasswordResetRefusalReason } from "./administrator-password-reset.ts";
import type { BackupFailureReason, BackupKind } from "./backups.ts";
import type { RecoveryKeyCheckOutcome } from "./recovery-key-check.ts";
import type { RestoreRefusalReason } from "./restore.ts";
import type { UpdateNotStartedReason, UpdateRolledBackReason } from "./updates.ts";
import type { InstallStepPartName } from "./update-sequence.ts";

/** Why a server could not start: one reason from this fixed list. */
export type StartFailureReason = "another-server-running" | "household-database-not-opened";

/**
 * Why a check of the backup scheduler failed unexpectedly: before it ran a backup, reading what the schedule needs,
 * or while running one and what follows a successful one.
 */
export type ScheduledBackupCheckFailureReason = "schedule-not-read" | "scheduled-run-not-finished";

/** Why "Use this destination" did not confirm the configured backup destination. */
export type DestinationNotConfirmedReason = "default-destination" | "destination-missing" | "destination-not-writable";

/** Why an update command was refused before it changed anything. */
export type UpdateRefusalReason =
  | "no-household" | "server-running" | "update-unfinished" | "household-database-not-opened"
  | "no-update" | "hold-unreadable" | "rolled-back" | "schema-version-differs"
  | "no-rollback-copy" | "rollback-copy-damaged" | "rollback-copy-not-put-back";

/**
 * Why a restore did not restore: a refusal before anything changed, the recovery key given as an argument, or a
 * failure the restore did not expect.
 */
export type RestoreFailureReason = RestoreRefusalReason | "recovery-key-as-argument" | "not-restored";

/** Why the administrator password was not reset, with an argument given to the command among the reasons. */
export type PasswordResetFailureReason = PasswordResetRefusalReason | "argument-given" | "household-database-not-opened";

/** One line of the operational log: its step, its outcome, and the named fields of that step. */
export type LogEntry =
  | { step: "start"; outcome: "started"; version: string; schemaVersion: number }
  | { step: "start"; outcome: "failed"; reason: StartFailureReason }
  | { step: "stop"; outcome: "stopped" }
  | { step: "migration"; outcome: "applied" | "failed"; number: number; name: string }
  | { step: "backup"; outcome: "succeeded"; kind: BackupKind }
  | { step: "backup"; outcome: "failed"; kind: BackupKind; reason: BackupFailureReason }
  | { step: "scheduled-backup-check"; outcome: "failed"; reason: ScheduledBackupCheckFailureReason }
  | { step: "recovery-key-check"; outcome: RecoveryKeyCheckOutcome | "not-a-recovery-key" }
  | { step: "destination-confirmation"; outcome: "confirmed" }
  | { step: "destination-confirmation"; outcome: "not-confirmed"; reason: DestinationNotConfirmedReason }
  | { step: "prepare-update"; outcome: "prepared"; version: string; schemaVersion: number }
  | { step: "prepare-update"; outcome: "not-started"; reason: UpdateNotStartedReason; backupReason?: BackupFailureReason }
  | { step: "prepare-update" | "complete-update" | "roll-back-update"; outcome: "refused"; reason: UpdateRefusalReason }
  | { step: "complete-update"; outcome: "completed"; version: string; schemaVersion: number }
  /** A part of the update the caller of the update command performed, as it told the command. */
  | { step: "update-part"; outcome: "succeeded" | "failed"; part: InstallStepPartName }
  /** The update command finished the update, completed or not, or stopped with it unfinished, to be run again. */
  | { step: "update"; outcome: "completed" | "not-completed" | "stopped-unfinished" }
  | { step: "roll-back-update"; outcome: "rolled-back"; reason: UpdateRolledBackReason; version: string; schemaVersion: number }
  /** A restore, with the schema version of the archive restored and the one the household is at now. */
  | { step: "restore"; outcome: "restored"; archiveSchemaVersion: number; schemaVersion: number }
  | { step: "restore"; outcome: "refused"; reason: RestoreFailureReason }
  | { step: "reset-administrator-password"; outcome: "reset" }
  | { step: "reset-administrator-password"; outcome: "refused"; reason: PasswordResetFailureReason }
  /**
   * A write to the recognized browsers failed: a sign-in succeeded without making the browser recognized, or the
   * token a presented one replaced was not withdrawn and stays valid until it expires or a later presentation
   * withdraws it.
   */
  | { step: "recognized-browser"; outcome: "not-recognized" | "replaced-token-not-withdrawn" }
  /**
   * A request answered with status 500, or whose reply broke off after it had begun. Its path is one of the server's own
   * (`loggedPath`), never with its query, and its error the kind of error (`errorName`), never the error's message.
   */
  | { step: "request"; outcome: "failed" | "cut-short"; path: string; status: number; error?: string }
  /** So many requests failed within a counted minute that those after them are not logged until it is over. */
  | { step: "request"; outcome: "more-not-logged" }
  /** A widget whose rendering failed, by its registered type, and nothing of its content. */
  | { step: "widget"; outcome: "failed"; type: string };

/** Writes one line of the operational log. */
export type OperationalLog = (entry: LogEntry) => void;

/** A value as the log shows it: as it is when it holds only the characters of a name or a number, and quoted otherwise. */
function shown(value: string | number) {
  const text = String(value);
  return /^[A-Za-z0-9._:+/-]+$/.test(text) ? text : JSON.stringify(text);
}

/**
 * The operational log that writes each line it is given to `write`: the time in UTC, then the step, the outcome and
 * the step's other fields, each as name=value.
 */
export function operationalLog(write: (line: string) => void, now: () => number = Date.now): OperationalLog {
  return (entry) => {
    const { step, outcome, ...fields } = entry;
    const named = Object.entries({ step, outcome, ...fields }).filter(([, value]) => value !== undefined)
      .map(([name, value]) => `${name}=${shown(value as string | number)}`);
    write(`${new Date(now()).toISOString()} ${named.join(" ")}`);
  };
}

/** The server's and the commands' operational log: standard output. */
export const standardOutputLog = operationalLog((line) => process.stdout.write(line + "\n"));

/** The log of a caller that keeps none, such as a test that does not look at it. */
export const noOperationalLog: OperationalLog = () => {};

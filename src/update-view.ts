// What the administration page says about updates: that one is unfinished while the update hold is in place, and
// otherwise how the last one ended: completed, rolled back, or not started, and why.
import { escapeHtml } from "./admin-view.ts";
import { time } from "./backup-view.ts";
import { backupFailureReasons } from "./backups.ts";
import {
  updateEndingCommands, updateNotStartedReasons, updateRolledBackReasons, type UpdateHold, type UpdateRecord,
} from "./updates.ts";

function left({ version, schemaVersion }: Partial<UpdateHold>) {
  if (version === undefined) return "";
  return ` from version ${escapeHtml(version)}${schemaVersion === undefined ? "" : ` at schema version ${schemaVersion}`}`;
}

/** The Updates notice of the administration page, or nothing when no update is unfinished and none has been recorded. */
export function updatesSection(hold: Partial<UpdateHold> | undefined, latest: UpdateRecord | undefined, timezone: string) {
  if (hold) {
    const since = hold.heldAt === undefined ? "" : `, prepared at ${time(hold.heldAt, timezone)}`;
    return `
    <h2>Updates</h2>
    <p class="error" role="alert">An update is unfinished${left(hold)}${since}. Changes to the household are paused until it is
      ended on the server with <code>${updateEndingCommands.complete}</code> or <code>${updateEndingCommands.rollBack}</code>.</p>`;
  }
  if (!latest) return "";
  if (latest.outcome === "completed") {
    return `
    <h2>Updates</h2>
    <p>An update${left(latest.from)} to version ${escapeHtml(latest.to.version)} at schema version ${latest.to.schemaVersion} was completed,
      at ${time(latest.recordedAt, timezone)}.</p>`;
  }
  if (latest.outcome === "rolled-back") {
    return `
    <h2>Updates</h2>
    <p class="error" role="alert">An update${left(latest.from)} was rolled back, at ${time(latest.recordedAt, timezone)}.
      ${escapeHtml(updateRolledBackReasons[latest.reason])}</p>`;
  }
  const backupReason = latest.backupFailureReason ? ` ${escapeHtml(backupFailureReasons[latest.backupFailureReason])}` : "";
  return `
    <h2>Updates</h2>
    <p class="error" role="alert">An update${left(latest.from)} was not started, at ${time(latest.recordedAt, timezone)}.
      ${escapeHtml(updateNotStartedReasons[latest.reason])}${backupReason}</p>`;
}

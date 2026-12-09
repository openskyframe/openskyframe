// What the administration page says about updates: that one is unfinished while the update hold is in place, and
// otherwise how the last one ended.
import { escapeHtml } from "./admin-view.ts";
import { time } from "./backup-view.ts";
import { backupFailureReasons } from "./backups.ts";
import { updateEndingCommands, updateNotStartedReasons, type UpdateHold, type UpdateRecord } from "./updates.ts";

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
  if (latest?.outcome !== "not-started") return "";
  const backupReason = latest.backupFailureReason ? ` ${escapeHtml(backupFailureReasons[latest.backupFailureReason])}` : "";
  return `
    <h2>Updates</h2>
    <p class="error" role="alert">An update${left(latest.from)} was not started, at ${time(latest.recordedAt, timezone)}.
      ${escapeHtml(updateNotStartedReasons[latest.reason])}${backupReason}</p>`;
}

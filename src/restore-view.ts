// What the administration page says about a restored household: that it was restored, from which backup archive and
// when, until the administrator dismisses it.
import { escapeHtml } from "./admin-view.ts";
import { time } from "./backup-view.ts";
import type { RestoredRecord } from "./restore.ts";

export const restoredPaths = {
  /** Dismisses the notice that the household was restored. */
  dismiss: "/admin/restored/dismiss",
} as const;

/** The notice that this household was restored, or nothing when it was not or the administrator dismissed it. */
export function restoredSection(record: RestoredRecord | undefined, timezone: string) {
  if (!record || record.dismissed) return "";
  return `
    <h2>Restored household</h2>
    <p role="status">This household was restored at ${time(record.restoredAt, timezone)} from the backup archive
      <code>${escapeHtml(record.archiveName)}</code>, made at ${time(record.archiveMadeAt, timezone)}. Each wall display must be
      paired again, and each integration authorized again.</p>
    <form method="post" action="${restoredPaths.dismiss}">
      <button type="submit" aria-label="Dismiss the notice that this household was restored">Dismiss</button>
    </form>`;
}

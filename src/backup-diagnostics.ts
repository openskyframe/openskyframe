// The sections backups give diagnostics: whether backups work, where they go and the last recovery key check, and the
// most recent backup runs, each read only from tables the household database's schema version has.
import { backupDestinationOf, destinationAvailability, prepareBackupDestinations } from "./backup-destination.ts";
import { prepareBackups } from "./backups.ts";
import { diagnosticsTime, holdsTable, type DiagnosticsField, type DiagnosticsSectionSource } from "./diagnostics-fields.ts";
import { prepareRecoveryKeyChecks } from "./recovery-key-check.ts";

/** How many of the most recent backup runs diagnostics lists. */
const recentRunsListed = 10;

/** Whether backups are set up and working, where they go, when the last one succeeded, and the last recovery key check. */
export const backupDiagnostics: DiagnosticsSectionSource = {
  title: "Backups",
  read(database, { directory, backupDestination }) {
    const fields: DiagnosticsField[] = [];
    if (holdsTable(database, "backup_runs") && holdsTable(database, "backup_public_key")) {
      const backups = prepareBackups(database);
      const latest = backups.latestRun();
      fields.push({ name: "Backups", value: !backups.publicKey() ? "not-set-up" : latest?.outcome === "failed" ? "failing" : "working" });
      const destination = backupDestinationOf(directory, backupDestination);
      fields.push({ name: "Backup destination", value: destination.configured ? "configured" : "default" });
      if (destination.configured && holdsTable(database, "backup_destination_confirmations")) {
        fields.push({ name: "Backup destination availability", value: destinationAvailability(prepareBackupDestinations(database), destination) });
      }
      const lastArchive = backups.archives()[0];
      fields.push({ name: "Last successful backup", value: lastArchive ? diagnosticsTime(lastArchive.madeAt) : "none" });
    } else {
      fields.push({ name: "Backups", value: "not-set-up" });
    }
    const lastCheck = holdsTable(database, "recovery_key_checks") ? prepareRecoveryKeyChecks(database).latest() : undefined;
    fields.push(...lastCheck
      ? [{ name: "Last recovery key check at", value: diagnosticsTime(lastCheck.checkedAt) }, { name: "Last recovery key check outcome", value: lastCheck.outcome }]
      : [{ name: "Last recovery key check at", value: "none" }]);
    return fields;
  },
};

/** The most recent backup runs, newest first: kind, times, outcome and, for a failed one, the reason. */
export const recentBackupRunsDiagnostics: DiagnosticsSectionSource = {
  title: "Recent backup runs",
  read(database) {
    if (!holdsTable(database, "backup_runs") || !holdsTable(database, "backup_public_key")) return { items: [] };
    return {
      items: database.prepare(`
        SELECT kind, started_at, ended_at, outcome, failure_reason FROM backup_runs ORDER BY started_at DESC, id DESC LIMIT ${recentRunsListed}
      `).all().map((row) => [
        { name: "Kind", value: String(row.kind) },
        { name: "Started at", value: diagnosticsTime(Number(row.started_at)) },
        ...(row.ended_at === null ? [] : [{ name: "Ended at", value: diagnosticsTime(Number(row.ended_at)) }]),
        { name: "Outcome", value: String(row.outcome) },
        ...(row.failure_reason === null ? [] : [{ name: "Reason", value: String(row.failure_reason) }]),
      ]),
    };
  },
};

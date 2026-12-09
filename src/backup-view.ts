// The administrator's pages about backups: the Backups section of the administration page and the two pages of
// setting up the recovery key.
import { adminPage, errorMessage, escapeHtml } from "./admin-view.ts";
import { backupFailureReasons, type BackupArchiveRecord, type BackupRunRecord } from "./backups.ts";

export const backupPaths = {
  /** Shows a new recovery key, once. */
  recoveryKey: "/admin/backups/recovery-key",
  /** Keeps the backup public key of the recovery key typed back, when it is the one shown. */
  confirmRecoveryKey: "/admin/backups/recovery-key/confirm",
  backUpNow: "/admin/backups",
} as const;

export interface BackupsState {
  /** The fingerprint of the backup public key, or nothing when backups are not set up. */
  keyFingerprint?: string;
  archives: readonly BackupArchiveRecord[];
  /** When the last successful backup was written, of any kind, if one has been. */
  lastSucceededAt?: number;
  latestRun?: BackupRunRecord;
}

function size(bytes: number) {
  if (bytes < 1024) return `${bytes} bytes`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

/** A moment as administration shows it, in the household timezone. */
export function time(at: number, timezone: string) {
  const shown = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(at);
  return `<time datetime="${new Date(at).toISOString()}">${escapeHtml(shown)}</time>`;
}

/** The Backups section of the administration page. */
export function backupsSection(state: BackupsState, timezone: string, notice?: "set-up" | "made") {
  const failure = state.latestRun?.outcome === "failed" && state.latestRun.failureReason
    ? `<p class="error" role="alert">The last backup, at ${time(state.latestRun.endedAt, timezone)}, failed. ${escapeHtml(backupFailureReasons[state.latestRun.failureReason])}</p>`
    : "";
  const shownNotice = notice === "set-up" ? '<p role="status">Backups are set up. New backup archives are encrypted to your recovery key.</p>'
    : notice === "made" ? '<p role="status">The backup archive was written.</p>' : "";
  const setUp = (label: string) => `<form method="post" action="${backupPaths.recoveryKey}">
      <button type="submit">${label}</button>
    </form>`;
  if (!state.keyFingerprint) {
    return `
    <h2>Backups</h2>
    ${failure}
    <p>Backups are not set up. Set up a recovery key so that the household's data is written to encrypted backup archives.</p>
    ${setUp("Set up backups")}`;
  }
  const archives = state.archives.length === 0 ? "<p>No backup archive has been written yet.</p>"
    : `<ul class="archives">${state.archives.map((archive) => `
      <li><span class="archive-name">${escapeHtml(archive.name)}</span>
        <span>${time(archive.madeAt, timezone)} · ${size(archive.size)} · opened by the recovery key with fingerprint <code>${escapeHtml(archive.keyFingerprint)}</code></span></li>`).join("")}</ul>`;
  return `
    <h2>Backups</h2>
    ${shownNotice}
    ${failure}
    <p>Backups are set up. Recovery key fingerprint: <code>${escapeHtml(state.keyFingerprint)}</code></p>
    ${state.lastSucceededAt === undefined ? "" : `<p class="last-backup">The last successful backup was written at ${time(state.lastSucceededAt, timezone)}.</p>`}
    <form method="post" action="${backupPaths.backUpNow}">
      <button type="submit">Back up now</button>
    </form>
    <h3>Backup archives</h3>
    ${archives}
    ${setUp("Replace recovery key")}`;
}

function confirmationForm(error?: string) {
  return `
    ${errorMessage(error)}
    <form method="post" action="${backupPaths.confirmRecoveryKey}">
      <label>Type the recovery key<input name="recoveryKey" required autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="recovery-key-help"></label>
      <div id="recovery-key-help" class="help">Type it from where you saved it, to show that it was saved correctly.</div>
      <button type="submit">Confirm recovery key</button>
    </form>
    <p class="actions"><a href="/admin">Return to administration</a></p>`;
}

/** The page that shows a new recovery key. It is shown on this page once, and never again. */
export function recoveryKeyPage(recoveryKey: string, fingerprint: string) {
  return adminPage("Save your recovery key", `
    <p>This is your recovery key. Copy it and save it somewhere off this server, such as a password manager or a printed
      page kept at home. It is shown only now: OpenSkyframe keeps only its public half, which can write backup archives but
      cannot open them.</p>
    <output><code class="recovery-key">${escapeHtml(recoveryKey)}</code></output>
    <p>Its fingerprint is <code>${escapeHtml(fingerprint)}</code>. Each backup archive is listed with the fingerprint of the key that opens it.</p>
    <p>Without this recovery key no backup archive can be opened. Nothing is stored until you type it back below.</p>
    ${confirmationForm()}`);
}

/** The confirmation of a recovery key typed back that is not the one shown. The key shown is not shown again. */
export function recoveryKeyNotConfirmedPage(error: string) {
  return adminPage("Confirm your recovery key", confirmationForm(error));
}

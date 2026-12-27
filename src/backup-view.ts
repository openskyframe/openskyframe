// The administrator's pages about backups: the Backups section of the administration page and the two pages of
// setting up the recovery key.
import { adminPage, errorMessage, escapeHtml, fieldErrorAttributes, type PageError, time } from "./admin-view.ts";
import type { BackupDestination, DestinationAvailability } from "./backup-destination.ts";
import { backupFailureReasons, type BackupArchiveRecord, type BackupRunRecord } from "./backups.ts";
import { recoveryKeyCheckOutcomes, type RecoveryKeyCheck, type RecoveryKeyCheckRecord } from "./recovery-key-check.ts";

export const backupPaths = {
  /** Shows a new recovery key, once. */
  recoveryKey: "/admin/backups/recovery-key",
  /** Keeps the backup public key of the recovery key typed back, when it is the one shown. */
  confirmRecoveryKey: "/admin/backups/recovery-key/confirm",
  backUpNow: "/admin/backups",
  /** Checks a recovery key typed in against the backup archives held. */
  checkRecoveryKey: "/admin/backups/recovery-key/check",
  /** Confirms the configured backup destination: "Use this destination". */
  useDestination: "/admin/backups/destination",
} as const;

const backupNotices = ["set-up", "made", "destination-confirmed"] as const;

/** What the Backups section says once, after backups were set up, a backup was made or the destination confirmed. */
export type BackupNotice = typeof backupNotices[number];

/** The query parameter of the administration page that names the Backups section's notice. */
const backupNoticeParameter = "backups";

/** The administration page showing a notice of the Backups section. */
export function backupNoticePath(notice: BackupNotice) {
  return `/admin?${backupNoticeParameter}=${notice}`;
}

/** The notice of the Backups section the administration page's address names, if it names one. */
export function readBackupNotice(parameters: URLSearchParams): BackupNotice | undefined {
  const named = parameters.get(backupNoticeParameter);
  return backupNotices.find((notice) => notice === named);
}

export interface BackupsState {
  /** The fingerprint of the backup public key, or nothing when backups are not set up. */
  keyFingerprint?: string;
  archives: readonly BackupArchiveRecord[];
  /** When the last successful backup was written, of any kind, if one has been. */
  lastSucceededAt?: number;
  latestRun?: BackupRunRecord;
  /** The last check of the recovery key, if one has been made. */
  lastCheck?: RecoveryKeyCheckRecord;
  destination: BackupDestination & { availability: DestinationAvailability };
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

/** Where backups go and whether that place is available now, with "Use this destination" while it is not confirmed. */
function destinationState({ path, configured, availability }: BackupsState["destination"]) {
  const shown = `<code>${escapeHtml(path)}</code>`;
  if (!configured) {
    return `<p class="destination">Backups are written to ${shown}, the default backup destination inside the data directory.
      The backup archives are on the same disk as the household data, so they do not survive the loss of that disk.
      To keep them elsewhere, configure a backup destination on a mounted drive or share.</p>`;
  }
  if (availability === "available") return `<p class="destination">Backups are written to ${shown}, which is available.</p>`;
  if (availability === "unavailable") {
    return `<p class="destination error" role="alert">The backup destination ${shown} is not available: its marker is missing, as it is
      while the drive or share is not mounted. Nothing is written until it returns, and backups are tried again every 15 minutes.</p>`;
  }
  return `<p class="destination">The backup destination is configured as ${shown}, and has not been confirmed. While the drive or
      share is mounted, use this destination: a marker is written there, and backups run only while it is present.</p>
    <form method="post" action="${backupPaths.useDestination}">
      <button type="submit">Use this destination</button>
    </form>`;
}

/** That the most recent backup run failed, when it did: when, and why. Nothing once a later run has succeeded. */
function lastRunFailure(latestRun: BackupRunRecord | undefined, timezone: string) {
  return latestRun?.outcome === "failed" && latestRun.failureReason
    ? `<p class="error" role="alert">The last backup, at ${time(latestRun.endedAt, timezone)}, failed. ${escapeHtml(backupFailureReasons[latestRun.failureReason])}</p>`
    : "";
}

/**
 * The notice at the top of the administration page that the most recent backup run failed, until a later run
 * succeeds. The Backups section says so too, beside what to do about it.
 */
export function backupFailureNotice(latestRun: BackupRunRecord | undefined, timezone: string) {
  const failure = lastRunFailure(latestRun, timezone);
  return failure && `
    <h2>Backup failed</h2>
    ${failure}`;
}

/** The Backups section of the administration page. */
export function backupsSection(state: BackupsState, timezone: string, notice?: BackupNotice) {
  const failure = lastRunFailure(state.latestRun, timezone);
  const shownNotice = notice === "set-up" ? '<p role="status">Backups are set up. New backup archives are encrypted to your recovery key.</p>'
    : notice === "made" ? '<p role="status">The backup archive was written.</p>'
    : notice === "destination-confirmed" ? '<p role="status">The backup destination is confirmed. Backups are written there from now on.</p>' : "";
  const setUp = (label: string) => `<form method="post" action="${backupPaths.recoveryKey}">
      <button type="submit">${label}</button>
    </form>`;
  if (!state.keyFingerprint) {
    return `
    <h2>Backups</h2>
    ${shownNotice}
    ${failure}
    <p>Backups are not set up. Set up a recovery key so that the household's data is written to encrypted backup archives.</p>
    ${destinationState(state.destination)}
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
    ${destinationState(state.destination)}
    ${state.lastSucceededAt === undefined ? "" : `<p class="last-backup">The last successful backup was written at ${time(state.lastSucceededAt, timezone)}.</p>`}
    <form method="post" action="${backupPaths.backUpNow}">
      <button type="submit">Back up now</button>
    </form>
    <h3>Backup archives</h3>
    ${archives}
    ${state.lastCheck === undefined ? "" : `<p class="last-check">The recovery key was last checked at ${time(state.lastCheck.checkedAt, timezone)}: ${
      escapeHtml(recoveryKeyCheckOutcomes[state.lastCheck.outcome])}</p>`}
    ${checkForm()}
    ${setUp("Replace recovery key")}`;
}

/** The field a recovery key is typed into, which an error about what was typed is about. */
type RecoveryKeyField = "recoveryKey";

// The form the recovery key shown is typed back into. The error marks the field when it is about what was typed.
function confirmationForm(error?: PageError<RecoveryKeyField>) {
  return `
    ${errorMessage(error?.message)}
    <form method="post" action="${backupPaths.confirmRecoveryKey}">
      <label>Type the recovery key<input name="recoveryKey" required autocomplete="off" autocapitalize="none" spellcheck="false"${fieldErrorAttributes(error?.field === "recoveryKey", "recovery-key-help")}></label>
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

/**
 * The confirmation of a recovery key typed back that is not the one shown, with the field in error when what was
 * typed is what is wrong. The key shown is not shown again.
 */
export function recoveryKeyNotConfirmedPage(error: PageError<RecoveryKeyField>) {
  return adminPage("Confirm your recovery key", confirmationForm(error));
}

/**
 * The form that checks a recovery key typed in against the backup archives held. The page shows the error above the
 * form, in the place of a check's outcome; the form marks the field it is about.
 */
function checkForm(error?: PageError<RecoveryKeyField>) {
  return `<form method="post" action="${backupPaths.checkRecoveryKey}">
      <label>Check your recovery key<input name="recoveryKey" required autocomplete="off" autocapitalize="none" spellcheck="false"${fieldErrorAttributes(error?.field === "recoveryKey", "check-recovery-key-help")}></label>
      <div id="check-recovery-key-help" class="help">Type it from where you saved it. It is checked against the newest backup archive and is not kept.</div>
      <button type="submit">Check recovery key</button>
    </form>`;
}

function archiveNamed(archive: BackupArchiveRecord, timezone: string) {
  return `<span class="archive-name">${escapeHtml(archive.name)}</span>, written ${time(archive.madeAt, timezone)}`;
}

/** What a check of the recovery key found, in the words administration shows. */
function checkResult(check: RecoveryKeyCheck, timezone: string) {
  switch (check.outcome) {
    case "opens-newest-archive":
      return `<p role="status">The recovery key opens the newest backup archive, ${archiveNamed(check.newest, timezone)}. A restore from it would work.</p>`;
    case "opens-only-older-archives":
      return `<p class="error" role="alert">The recovery key opens only older backup archives. The newest it opens is ${archiveNamed(check.opened, timezone)}.
        The newest backup archive, ${archiveNamed(check.newest, timezone)}, is opened by the recovery key with fingerprint
        <code>${escapeHtml(check.newest.keyFingerprint)}</code>. Keep this key for as long as the older archives are held.</p>`;
    case "opens-no-archive-held":
      return `<p class="error" role="alert">That is the wrong recovery key: it opens no backup archive held. The newest backup archive,
        ${archiveNamed(check.newest, timezone)}, is opened by the recovery key with fingerprint <code>${escapeHtml(check.newest.keyFingerprint)}</code>.</p>`;
    case "archive-damaged":
      return `<p class="error" role="alert">The recovery key is the right one, but the newest backup archive, ${archiveNamed(check.newest, timezone)},
        is damaged: it does not open into an intact database. Back up now to write a new one.</p>`;
    case "no-archive-yet":
      return '<p role="status">There is nothing to check yet: no backup archive is held. Back up now, then check the recovery key.</p>';
  }
}

/** The outcome of a check of the recovery key, or the reason a key typed in could not be checked. Never the key. */
export function recoveryKeyCheckPage(timezone: string, result: { check: RecoveryKeyCheck } | { error: PageError<RecoveryKeyField> }) {
  return adminPage("Check your recovery key", `
    ${"check" in result ? checkResult(result.check, timezone) : errorMessage(result.error.message)}
    ${checkForm("error" in result ? result.error : undefined)}
    <p class="actions"><a href="/admin">Return to administration</a></p>`);
}

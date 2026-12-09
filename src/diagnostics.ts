// Diagnostics: the redacted account of an installation that the Diagnostics page of administration shows, the
// Diagnostics report downloads, and the diagnostics command prints when the server will not start. All three come from
// one reading of the data directory, made of named fields only: versions, counts, times, outcomes and reasons from
// fixed lists. No event content, no password or its hash, no wall display credential or pairing code, no key and
// nothing of the integration secret store is read into it, so none can appear in it.
import { existsSync } from "node:fs";
import { release } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { adminPage, escapeHtml } from "./admin-view.ts";
import { applicationVersion } from "./application-version.ts";
import { backupDestinationOf, destinationAvailability, prepareBackupDestinations } from "./backup-destination.ts";
import { prepareBackups } from "./backups.ts";
import { householdDatabaseFile, schemaVersionOf } from "./household-database.ts";
import { householdMigrations, supportedSchemaVersion, type Migration } from "./household-migrations.ts";
import { prepareRecoveryKeyChecks } from "./recovery-key-check.ts";
import { prepareRestoredRecord } from "./restore.ts";
import { prepareUpdateRecords, readUpdateHold } from "./updates.ts";
import { updateInProgress, versionPattern } from "./update-sequence.ts";

export const diagnosticsPaths = { page: "/admin/diagnostics", report: "/admin/diagnostics/report" } as const;

/** One named field: a name the code gives, and a value that is a version, a count, a time, an outcome or a reason. */
export interface DiagnosticsField {
  name: string;
  value: string | number;
}

/** A section of diagnostics: named fields, or a list of items each made of named fields, such as backup runs. */
export interface DiagnosticsSection {
  title: string;
  fields?: readonly DiagnosticsField[];
  items?: readonly (readonly DiagnosticsField[])[];
}

/**
 * The one interface through which a component adds its own section to diagnostics: a title and the named fields it
 * reads from the household database, opened read-only. A component lists its source in `diagnosticsSections`.
 */
export interface DiagnosticsSectionSource {
  title: string;
  read(database: DatabaseSync): readonly DiagnosticsField[];
}

/** The sections components register. `google-calendar-sync` and `home-assistant` add theirs here. */
export const diagnosticsSections: readonly DiagnosticsSectionSource[] = [];

export interface Diagnostics {
  /** Said at the top when the household database is newer than this version supports. */
  notice?: string;
  sections: readonly DiagnosticsSection[];
}

/** How many of the most recent backup runs diagnostics lists. */
const recentRunsListed = 10;

const iso = (at: number) => new Date(at).toISOString();

function holdsTable(database: DatabaseSync, table: string) {
  return database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table) !== undefined;
}

function count(database: DatabaseSync, statement: string) {
  return Number(database.prepare(statement).get()?.count ?? 0);
}

/** The household database's own sections, each read only from tables its schema version has. */
function householdSections(database: DatabaseSync, directory: string, configuredDestination: string | undefined) {
  const has = (table: string) => holdsTable(database, table);
  const timezone = has("household") ? database.prepare("SELECT timezone FROM household WHERE singleton = 1").get()?.timezone : undefined;
  const household: DiagnosticsSection = {
    title: "Household",
    fields: [
      { name: "Household timezone", value: typeof timezone === "string" ? timezone : "not claimed" },
      { name: "Events", value: has("native_calendar_events") ? count(database, "SELECT COUNT(*) AS count FROM native_calendar_events WHERE recurrence_frequency IS NULL") : 0 },
      { name: "Series", value: has("native_calendar_events") ? count(database, "SELECT COUNT(*) AS count FROM native_calendar_events WHERE recurrence_frequency IS NOT NULL") : 0 },
      { name: "Paired wall displays", value: has("wall_display") ? count(database, "SELECT COUNT(*) AS count FROM wall_display WHERE pairing_code IS NULL") : 0 },
    ],
  };

  const backupFields: DiagnosticsField[] = [];
  const runs: DiagnosticsField[][] = [];
  if (has("backup_runs") && has("backup_public_key")) {
    const backups = prepareBackups(database);
    const latest = backups.latestRun();
    backupFields.push({ name: "Backups", value: !backups.publicKey() ? "not-set-up" : latest?.outcome === "failed" ? "failing" : "working" });
    const destination = backupDestinationOf(directory, configuredDestination);
    backupFields.push({ name: "Backup destination", value: destination.configured ? "configured" : "default" });
    if (destination.configured && has("backup_destination_confirmations")) {
      backupFields.push({ name: "Backup destination availability", value: destinationAvailability(prepareBackupDestinations(database), destination) });
    }
    const lastArchive = backups.archives()[0];
    backupFields.push({ name: "Last successful backup", value: lastArchive ? iso(lastArchive.madeAt) : "none" });
    for (const row of database.prepare(`
      SELECT kind, started_at, ended_at, outcome, failure_reason FROM backup_runs ORDER BY started_at DESC, id DESC LIMIT ${recentRunsListed}
    `).all()) {
      runs.push([
        { name: "Kind", value: String(row.kind) },
        { name: "Started at", value: iso(Number(row.started_at)) },
        ...(row.ended_at === null ? [] : [{ name: "Ended at", value: iso(Number(row.ended_at)) }]),
        { name: "Outcome", value: String(row.outcome) },
        ...(row.failure_reason === null ? [] : [{ name: "Reason", value: String(row.failure_reason) }]),
      ]);
    }
  } else {
    backupFields.push({ name: "Backups", value: "not-set-up" });
  }
  const lastCheck = has("recovery_key_checks") ? prepareRecoveryKeyChecks(database).latest() : undefined;
  backupFields.push(...lastCheck
    ? [{ name: "Last recovery key check at", value: iso(lastCheck.checkedAt) }, { name: "Last recovery key check outcome", value: lastCheck.outcome }]
    : [{ name: "Last recovery key check at", value: "none" }]);

  const hold = readUpdateHold(directory);
  const updateFields: DiagnosticsField[] = [{ name: "Unfinished update", value: hold ? "yes" : "no" }];
  const progress = updateInProgress(directory);
  updateFields.push({ name: "Update in progress", value: progress === undefined ? "no" : progress === "unreadable" ? "yes, unreadable" : "yes" });
  if (progress !== undefined && progress !== "unreadable") {
    updateFields.push(
      { name: "Update in progress stage", value: progress.stage },
      { name: "Update in progress to version", value: versionPattern.test(progress.to) ? progress.to : "not a version" },
    );
  }
  const last = has("update_records") ? prepareUpdateRecords(database).latest() : undefined;
  if (last) {
    updateFields.push(
      { name: "Outcome", value: last.outcome },
      { name: "From version", value: last.from.version },
      { name: "From schema version", value: last.from.schemaVersion },
      ...(last.outcome === "completed" ? [{ name: "To version", value: last.to.version }, { name: "To schema version", value: last.to.schemaVersion }] : []),
      { name: "Recorded at", value: iso(last.recordedAt) },
      ...(last.outcome === "completed" ? [] : [{ name: "Reason", value: last.reason }]),
      ...(last.outcome === "not-started" && last.backupFailureReason ? [{ name: "Backup failure reason", value: last.backupFailureReason }] : []),
    );
  } else {
    updateFields.push({ name: "Outcome", value: "none recorded" });
  }

  // The archive's name is the administrator's own file name, so only the times are shown.
  const restored = has("restored_household") ? prepareRestoredRecord(database).latest() : undefined;
  const restoreFields: DiagnosticsField[] = restored
    ? [
      { name: "Outcome", value: "restored" },
      { name: "Restored at", value: iso(restored.restoredAt) },
      { name: "Archive made at", value: iso(restored.archiveMadeAt) },
    ]
    : [{ name: "Outcome", value: "none recorded" }];

  return [
    household,
    { title: "Backups", fields: backupFields },
    { title: "Recent backup runs", items: runs },
    { title: "Last update", fields: updateFields },
    { title: "Last restore", fields: restoreFields },
  ];
}

/** Diagnostics are read from a household database, and the data directory holds none. */
export class NoHouseholdDatabase extends Error {
  constructor() {
    super("There is no household database in the data directory.");
    this.name = "NoHouseholdDatabase";
  }
}

export interface DiagnosticsReading {
  directory: string;
  /** The migrations of this version, which name the migrations a database has received. */
  migrations?: readonly Migration[];
  /** The backup destination the deployment configured, if any. Only whether one is configured is shown, never its path. */
  backupDestination?: string;
  /** The version this build reports. A test brings its own to stand in for another build. */
  version?: string;
  buildIdentity?: string;
  /** How long the server has run, in milliseconds, when a running server reads its diagnostics; the command has none. */
  runningFor?: number;
  /** Sections registered beside the components' own: a test brings its own. */
  sections?: readonly DiagnosticsSectionSource[];
}

/**
 * Reads diagnostics from a data directory that holds a household database, without changing it: the database is
 * opened read-only and is never migrated, so a database newer than this version is read as far as this version knows
 * its tables. Throws when there is no household database.
 */
export function readDiagnostics({
  directory, migrations = householdMigrations, backupDestination, version = applicationVersion, buildIdentity, runningFor, sections = [],
}: DiagnosticsReading): Diagnostics & { newerThanSupported: boolean } {
  const path = join(directory, householdDatabaseFile);
  if (!existsSync(path)) throw new NoHouseholdDatabase();
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    const schemaVersion = schemaVersionOf(database);
    const supported = supportedSchemaVersion(migrations);
    const newerThanSupported = schemaVersion > supported;
    const installation: DiagnosticsSection = {
      title: "Installation",
      fields: [
        { name: "Application version", value: version },
        { name: "Build identity", value: buildIdentity ?? "not supplied" },
        { name: "Schema version", value: schemaVersion },
        { name: "Schema version supported", value: supported },
        { name: "Runtime version", value: `Node.js ${process.version}` },
        { name: "Operating system", value: `${process.platform} ${release()}` },
        { name: "Architecture", value: process.arch },
        { name: "Time since start", value: runningFor === undefined ? "not running" : `${Math.floor(runningFor / 1000)} s` },
      ],
    };
    const applied: DiagnosticsSection = {
      title: "Migrations applied",
      items: Array.from({ length: Math.max(0, schemaVersion) }, (_, index) => [{
        name: "Migration", value: `${index + 1} ${migrations[index]?.name ?? "unknown to this version"}`,
      }]),
    };
    const registered = [...diagnosticsSections, ...sections].map(({ title, read }): DiagnosticsSection => {
      try {
        return { title, fields: read(database) };
      } catch {
        return { title, fields: [{ name: "Status", value: "could not be read" }] };
      }
    });
    return {
      newerThanSupported,
      notice: newerThanSupported
        ? `The household database is at schema version ${schemaVersion}, newer than this version of OpenSkyframe supports (${supported}).`
        : undefined,
      sections: [installation, ...householdSections(database, directory, backupDestination), applied, ...registered],
    };
  } finally {
    database.close();
  }
}

/** A value on one line, whatever a registered section gave. */
function oneLine(value: string | number) {
  return String(value).replace(/[\u0000-\u001f\u007f]+/g, " ");
}

/** The Diagnostics report: plain text, a heading for each section and one line for each named field. */
export function diagnosticsReport({ notice, sections }: Diagnostics) {
  const lines = ["OpenSkyframe diagnostics report", ""];
  if (notice) lines.push(notice, "");
  for (const { title, fields = [], items } of sections) {
    lines.push(`== ${oneLine(title)} ==`);
    for (const { name, value } of fields) lines.push(`  ${oneLine(name)}: ${oneLine(value)}`);
    if (items?.length === 0) lines.push("  none");
    for (const item of items ?? []) item.forEach(({ name, value }, index) => lines.push(`${index === 0 ? "- " : "  "}${oneLine(name)}: ${oneLine(value)}`));
    lines.push("");
  }
  return lines.join("\n");
}

function fieldList(fields: readonly DiagnosticsField[]) {
  return `<dl>${fields.map(({ name, value }) => `
      <dt>${escapeHtml(oneLine(name))}</dt>
      <dd>${escapeHtml(oneLine(value))}</dd>`).join("")}
    </dl>`;
}

/** The Diagnostics page: the same sections and fields as the report, with the report to download. */
export function diagnosticsPage({ notice, sections }: Diagnostics) {
  return adminPage("Diagnostics", `
    <p>What this installation is running and has been doing, without household content or secrets.
      <a href="${diagnosticsPaths.report}">Download the diagnostics report</a> to attach it to a problem report.</p>
    ${notice ? `<p class="error" role="alert">${escapeHtml(notice)}</p>` : ""}
    ${sections.map(({ title, fields, items }) => `
    <h2>${escapeHtml(oneLine(title))}</h2>
    ${fields ? fieldList(fields) : ""}
    ${items?.length === 0 ? "<p>None.</p>" : ""}
    ${items?.length ? `<ul class="diagnostics-items">${items.map((item) => `<li>${fieldList(item)}</li>`).join("")}</ul>` : ""}`).join("")}
    <p class="actions"><a href="/admin">Return to administration</a></p>`);
}

// Diagnostics: the redacted account of an installation that the Diagnostics page of administration shows, the
// Diagnostics report downloads, and the diagnostics command prints when the server will not start. All three come from
// one reading of the data directory, made of named fields only: versions, counts, times, outcomes and reasons from
// fixed lists. No event content, no password or its hash, no wall display credential or pairing code, no key and
// nothing of the integration secret store is read into it, so none can appear in it. Diagnostics give the
// installation's own section; every other section is a component's, read through its section source.
import { existsSync } from "node:fs";
import { release } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applicationVersion } from "./application-version.ts";
import { backupDiagnostics, recentBackupRunsDiagnostics } from "./backup-diagnostics.ts";
import type { DiagnosticsSection, DiagnosticsSectionSource } from "./diagnostics-fields.ts";
import { householdDatabaseFile, schemaVersionOf } from "./household-database.ts";
import { householdMigrations, migrationsDiagnostics, supportedSchemaVersion, type Migration } from "./household-migrations.ts";
import { householdDiagnostics } from "./household-store.ts";
import { restoreDiagnostics } from "./restore.ts";
import { updateDiagnostics } from "./update-sequence.ts";

export type { DiagnosticsField, DiagnosticsSection, DiagnosticsSectionSource } from "./diagnostics-fields.ts";

export const diagnosticsPaths = { page: "/admin/diagnostics", report: "/admin/diagnostics/report" } as const;

/**
 * The sections components register, in the order they are shown, after the installation's own. `google-calendar-sync`
 * and `home-assistant` add theirs here.
 */
export const diagnosticsSections: readonly DiagnosticsSectionSource[] = [
  householdDiagnostics, backupDiagnostics, recentBackupRunsDiagnostics, updateDiagnostics, restoreDiagnostics, migrationsDiagnostics,
];

export interface Diagnostics {
  /** Said at the top when the household database is newer than this version supports. */
  notice?: string;
  sections: readonly DiagnosticsSection[];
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
    const read = { directory, backupDestination, migrations, schemaVersion };
    const registered = [...diagnosticsSections, ...sections].map(({ title, read: readSection }): DiagnosticsSection => {
      try {
        const section = readSection(database, read);
        return "items" in section ? { title, items: section.items } : { title, fields: section };
      } catch {
        return { title, fields: [{ name: "Status", value: "could not be read" }] };
      }
    });
    return {
      newerThanSupported,
      notice: newerThanSupported
        ? `The household database is at schema version ${schemaVersion}, newer than this version of OpenSkyframe supports (${supported}).`
        : undefined,
      sections: [installation, ...registered],
    };
  } finally {
    database.close();
  }
}

/** A value on one line, whatever a registered section gave. */
export function oneLine(value: string | number) {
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

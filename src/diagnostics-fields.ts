// What a component gives diagnostics: its own section, read from the household database opened read-only, in named
// fields whose values are versions, counts, times, outcomes and reasons from fixed lists. Each component declares its
// section source beside its own code, and `diagnosticsSections` in `src/diagnostics.ts` lists them. The addresses of
// the Diagnostics page and report are declared here too, so that the pages linking to them load nothing of
// `src/diagnostics.ts`, which loads every component's section source: the household store among them, whose wall PIN
// page is drawn with the administration page's view.
import type { DatabaseSync } from "node:sqlite";
import type { Migration } from "./household-migrations.ts";

export const diagnosticsPaths = { page: "/admin/diagnostics", report: "/admin/diagnostics/report" } as const;

/** One named field: a name the code gives, and a value that is a version, a count, a time, an outcome or a reason. */
export interface DiagnosticsField {
  name: string;
  value: string | number;
}

/** The items of a section that lists them, such as backup runs: each made of named fields. */
export interface DiagnosticsItems {
  items: readonly (readonly DiagnosticsField[])[];
}

/** A section of diagnostics: named fields, or a list of items each made of named fields, such as backup runs. */
export interface DiagnosticsSection {
  title: string;
  fields?: readonly DiagnosticsField[];
  items?: DiagnosticsItems["items"];
}

/** What a section is read with, beside the household database: the installation as diagnostics finds it. */
export interface DiagnosticsInstallation {
  /** The data directory, which holds the household database. */
  directory: string;
  /** The backup destination the deployment configured, if any. Only whether one is configured is shown, never its path. */
  backupDestination?: string;
  /** The migrations of this version, which name the migrations a database has received. */
  migrations: readonly Migration[];
  /** The household database's schema version, which may be newer than this version supports. */
  schemaVersion: number;
}

/**
 * The one interface through which a component adds its own section to diagnostics: a title, and the named fields or
 * the items it reads from the household database, opened read-only and never migrated, so that it reads only from
 * tables the database's schema version has. A section that cannot be read says so, and the others are still shown.
 */
export interface DiagnosticsSectionSource {
  title: string;
  read(database: DatabaseSync, installation: DiagnosticsInstallation): readonly DiagnosticsField[] | DiagnosticsItems;
}

/** A time as diagnostics show it: in UTC, to the millisecond. */
export function diagnosticsTime(at: number) {
  return new Date(at).toISOString();
}

/** Whether the household database has a table: one from before the migration that adds it does not. */
export function holdsTable(database: DatabaseSync, table: string) {
  return database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table) !== undefined;
}

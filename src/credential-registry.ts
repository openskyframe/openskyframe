// The credential registry: every table of the household database is declared here by the component that owns it, in
// the same change that adds the table or a column, as holding no secret or as holding secrets, and a table holding
// secrets classifies every one of its columns as a live credential, a setting to keep or not a secret. Each table
// also says whether a restore clears it: a table of the installation's own records, which say what this installation
// did and not what the household holds, is cleared, and the restored household starts without them. A backup
// archive is made from a copy of the household database that has had every live credential removed and every setting
// to keep written into it as the setting itself, so that an archive and its recovery key together never give live
// access to a wall display or an integration. A column's name has no effect on what an archive holds.
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

/**
 * Where a setting kept in a store is: the data directory, whose key file the store keeps it under, and every column
 * of its row, such as the name the store bound the setting to.
 */
export interface StoredSettingPlace {
  directory: string;
  row: Readonly<Record<string, SQLOutputValue>>;
}

export type ColumnClassification =
  /**
   * A credential that grants access now, such as a wall display's credential or an integration's token, or one that
   * grants no access but must never leave the installation that issued it, such as the hash of a recognized
   * browser's token: an archive holds no recognized browser, so after a restore every browser signs in from the
   * shared count of wrong passwords until it is recognized again. It is
   * removed from the copy: with its row when the row means nothing without it, or as a value set to null.
   */
  | { kind: "live-credential"; removal: "row" | "value" }
  /**
   * A setting that is kept, such as the administrator password hash or the household's own client secret. When the
   * column holds it encrypted under a key that is never in an archive, as the integration secret store does,
   * `readThroughStore` gives the setting from what is stored, and the copy holds the setting, protected there by
   * the recovery key alone. `putIntoStore` does the reverse at the first start after a restore: it gives what the
   * store keeps for the setting, encrypted under the restored installation's own key. Each is given where the value
   * is, and gives nothing when the store cannot read the setting, which leaves the copy with no value there. A table
   * with a column that has them has row identities: it is not a table without rowid.
   */
  | {
    kind: "setting-to-keep";
    readThroughStore?: (stored: string, place: StoredSettingPlace) => string | undefined;
    putIntoStore?: (setting: string, place: StoredSettingPlace) => string | undefined;
  }
  /** A column that is copied as it is. */
  | { kind: "not-a-secret" };

/**
 * What a restore does with a table of the archive's database: keeps its rows, or clears it, for a table of the old
 * installation's own records, such as its backup runs, which are not the restored installation's.
 */
export type RestoreTreatment = "kept" | "cleared";

export type TableDeclaration = { table: string; onRestore: RestoreTreatment } & (
  | { holds: "no-secret" }
  | { holds: "secrets"; columns: Readonly<Record<string, ColumnClassification>> }
);

function quoted(name: string) {
  return `"${name.replaceAll('"', '""')}"`;
}

/** Each column of the tables declared as holding secrets, quoted, with its table, its own name and its classification. */
function classifiedColumns(declarations: readonly TableDeclaration[]) {
  return declarations.flatMap((declaration) => declaration.holds === "no-secret" ? [] : Object.entries(declaration.columns)
    .map(([name, classification]) => ({ table: quoted(declaration.table), column: quoted(name), name, classification })));
}

/**
 * Writes each value of a column again, row by row, as what `change` gives for it and its place, or as null when it
 * gives nothing.
 */
function rewriteColumn(database: DatabaseSync, directory: string, { table, column, name }: { table: string; column: string; name: string },
  change: (value: string, place: StoredSettingPlace) => string | undefined) {
  const write = database.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`);
  for (const row of database.prepare(`SELECT *, rowid AS "openskyframe row" FROM ${table} WHERE ${column} IS NOT NULL`).all()) {
    const { "openskyframe row": rowid, ...columns } = row;
    write.run(change(String(columns[name]), { directory, row: columns }) ?? null, rowid);
  }
}

/** Takes every live credential out of a household database, as each table declares them, and leaves the rest. */
export function removeLiveCredentials(database: DatabaseSync, declarations: readonly TableDeclaration[]) {
  for (const { table, column, classification } of classifiedColumns(declarations)) {
    if (classification.kind !== "live-credential") continue;
    database.exec(classification.removal === "row"
      ? `DELETE FROM ${table} WHERE ${column} IS NOT NULL`
      : `UPDATE ${table} SET ${column} = NULL WHERE ${column} IS NOT NULL`);
  }
}

/**
 * Takes the credentials out of a copy of the household database, as each table declares them: a live credential is
 * removed, and a setting to keep that is stored encrypted is written into the copy as the setting, read through the
 * store of the data directory given.
 */
export function removeCredentials(copy: DatabaseSync, declarations: readonly TableDeclaration[], directory: string) {
  removeLiveCredentials(copy, declarations);
  for (const { classification, ...column } of classifiedColumns(declarations)) {
    if (classification.kind === "setting-to-keep" && classification.readThroughStore) {
      rewriteColumn(copy, directory, column, classification.readThroughStore);
    }
  }
}

/** Clears every table that a restore clears, as each table declares it, in a database being restored. */
export function clearInstallationRecords(database: DatabaseSync, declarations: readonly TableDeclaration[]) {
  for (const { table } of declarations.filter(({ onRestore }) => onRestore === "cleared")) database.exec(`DELETE FROM ${quoted(table)}`);
}

/**
 * Puts each setting to keep that a restored household database holds as the setting itself back into the store of the
 * data directory given that keeps it encrypted, as each table declares it: the reverse of what `removeCredentials`
 * does to a copy.
 */
export function putSettingsIntoStore(database: DatabaseSync, declarations: readonly TableDeclaration[], directory: string) {
  for (const { classification, ...column } of classifiedColumns(declarations)) {
    if (classification.kind === "setting-to-keep" && classification.putIntoStore) {
      rewriteColumn(database, directory, column, classification.putIntoStore);
    }
  }
}

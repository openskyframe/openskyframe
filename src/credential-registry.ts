// The credential registry: every table of the household database is declared here by the component that owns it, in
// the same change that adds the table or a column, as holding no secret or as holding secrets, and a table holding
// secrets classifies every one of its columns as a live credential, a setting to keep or not a secret. A backup
// archive is made from a copy of the household database that has had every live credential removed and every setting
// to keep written into it as the setting itself, so that an archive and its recovery key together never give live
// access to a wall display or an integration. A column's name has no effect on what an archive holds.
import type { DatabaseSync } from "node:sqlite";

export type ColumnClassification =
  /**
   * A credential that grants access now, such as a wall display's credential or an integration's token. It is
   * removed from the copy: with its row when the row means nothing without it, or as a value set to null.
   */
  | { kind: "live-credential"; removal: "row" | "value" }
  /**
   * A setting that is kept, such as the administrator password hash or the household's own client secret. When the
   * column holds it encrypted under a key that is never in an archive, as the integration secret store does,
   * `readThroughStore` gives the setting from what is stored, and the copy holds the setting, protected there by
   * the recovery key alone.
   */
  | { kind: "setting-to-keep"; readThroughStore?: (stored: string) => string }
  /** A column that is copied as it is. */
  | { kind: "not-a-secret" };

export type TableDeclaration =
  | { table: string; holds: "no-secret" }
  | { table: string; holds: "secrets"; columns: Readonly<Record<string, ColumnClassification>> };

function quoted(name: string) {
  return `"${name.replaceAll('"', '""')}"`;
}

/**
 * Takes the credentials out of a copy of the household database, as each table declares them: a live credential is
 * removed, and a setting to keep that is stored encrypted is written into the copy as the setting.
 */
export function removeCredentials(copy: DatabaseSync, declarations: readonly TableDeclaration[]) {
  for (const declaration of declarations) {
    if (declaration.holds === "no-secret") continue;
    const table = quoted(declaration.table);
    for (const [name, classification] of Object.entries(declaration.columns)) {
      const column = quoted(name);
      if (classification.kind === "live-credential") {
        copy.exec(classification.removal === "row"
          ? `DELETE FROM ${table} WHERE ${column} IS NOT NULL`
          : `UPDATE ${table} SET ${column} = NULL WHERE ${column} IS NOT NULL`);
        continue;
      }
      const read = classification.kind === "setting-to-keep" ? classification.readThroughStore : undefined;
      if (!read) continue;
      const write = copy.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`);
      for (const { stored } of copy.prepare(`SELECT DISTINCT ${column} AS stored FROM ${table} WHERE ${column} IS NOT NULL`).all()) {
        write.run(read(String(stored)), String(stored));
      }
    }
  }
}

// The credential registry: each component that stores a credential declares it here, in the same change that adds
// it, as a live credential or as a setting to keep. A backup archive is made from a copy of the household database
// that has had every live credential removed and every setting to keep written into it as the setting itself, so
// that an archive and its recovery key together never give live access to a wall display or an integration.
import type { DatabaseSync } from "node:sqlite";

export type CredentialDeclaration =
  /**
   * A credential that grants access now, such as a wall display's credential or an integration's token. It is
   * removed from the copy: with its row when the row means nothing without it, or as a value set to null.
   */
  | { table: string; column: string; kind: "live-credential"; removal: "row" | "value" }
  /**
   * A setting that is kept, such as the administrator password hash or the household's own client secret. When the
   * column holds it encrypted under a key that is never in an archive, as the integration secret store does,
   * `readThroughStore` gives the setting from what is stored, and the copy holds the setting, protected there by
   * the recovery key alone.
   */
  | { table: string; column: string; kind: "setting-to-keep"; readThroughStore?: (stored: string) => string };

/** A column name that marks the column as a credential: one of these must be declared, either way. */
export const credentialColumnName = /credential|secret|token|password|hash|pairing_code|(?:^|_)key$/i;

function quoted(name: string) {
  return `"${name.replaceAll('"', '""')}"`;
}

/**
 * Takes the credentials out of a copy of the household database, as they are declared: a live credential is
 * removed, and a setting to keep that is stored encrypted is written into the copy as the setting.
 */
export function removeCredentials(copy: DatabaseSync, declarations: readonly CredentialDeclaration[]) {
  for (const declaration of declarations) {
    const table = quoted(declaration.table);
    const column = quoted(declaration.column);
    if (declaration.kind === "live-credential") {
      copy.exec(declaration.removal === "row"
        ? `DELETE FROM ${table} WHERE ${column} IS NOT NULL`
        : `UPDATE ${table} SET ${column} = NULL WHERE ${column} IS NOT NULL`);
      continue;
    }
    const read = declaration.readThroughStore;
    if (!read) continue;
    const write = copy.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`);
    for (const { stored } of copy.prepare(`SELECT DISTINCT ${column} AS stored FROM ${table} WHERE ${column} IS NOT NULL`).all()) {
      write.run(read(String(stored)), String(stored));
    }
  }
}

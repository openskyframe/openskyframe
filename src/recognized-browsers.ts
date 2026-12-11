import type { DatabaseSync } from "node:sqlite";
import type { TableDeclaration } from "./credential-registry.ts";

/** How long a browser stays recognized after the administrator's last sign-in from it, in days. */
export const recognitionDays = 365;

/**
 * The hash of a recognized browser's token is a live credential, though the token opens nothing: a backup archive
 * holds none, and after a restore every browser counts as one the administrator has not signed in from. A row means
 * nothing without it, so it goes with it.
 */
export const recognizedBrowserTables: readonly TableDeclaration[] = [{
  table: "recognized_browser", holds: "secrets", onRestore: "kept", columns: {
    token_hash: { kind: "live-credential", removal: "row" },
    issued_at: { kind: "not-a-secret" },
  },
}];

/**
 * The browsers the administrator has signed in from, each by the hash of the token its last sign-in gave it. The
 * token itself is never stored. Being recognized grants no access.
 */
export function prepareRecognizedBrowsers(database: DatabaseSync, now: () => number) {
  const find = database.prepare("SELECT 1 FROM recognized_browser WHERE token_hash = ? AND issued_at > ?");
  const remove = database.prepare("DELETE FROM recognized_browser WHERE token_hash = ? OR issued_at <= ?");
  const insert = database.prepare("INSERT INTO recognized_browser (token_hash, issued_at) VALUES (?, ?)");
  // A token issued at this time or before it is no longer valid.
  const expired = () => now() - recognitionDays * 24 * 60 * 60_000;

  return {
    /** Whether a hash is that of a token that is valid now. */
    recognizes(tokenHash: string) {
      return find.get(tokenHash, expired()) !== undefined;
    },
    /**
     * Stores the hash of a token issued now, and removes the one it replaces, if there is one, and every expired
     * one. The caller has a transaction open.
     */
    replace(tokenHash: string, replaced: string | undefined) {
      remove.run(replaced ?? "", expired());
      insert.run(tokenHash, now());
    },
  };
}

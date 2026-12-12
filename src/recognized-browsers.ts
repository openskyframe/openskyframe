import { createHash, randomBytes } from "node:crypto";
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
 * A recognized browser's token, as its cookie carries it: a random secret, then the browser's lineage, a random name
 * that every token issued to the browser in turn carries, and, for a token issued in place of another, the hash of
 * that other token. Only the hash of the whole token is stored, so a lineage or a replaced token's hash written into
 * a made-up token matches no stored hash: what a valid token says about its lineage and the token it replaced is
 * what the server issued.
 */
export type RecognizedBrowserToken = {
  /** The token as the cookie carries it. */
  value: string;
  /** The hash under which the token is stored. */
  hash: string;
  /** The name shared by every token issued to the same browser, one after another. */
  lineage: string;
  /** The hash of the token this one was issued in place of, if any. */
  replaces: string | undefined;
};

const tokenShape = /^([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{22})(?:\.([0-9a-f]{64}))?$/;

function tokenHash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

/** The token a recognized-browser cookie's value holds, if it has a token's shape, valid or not. */
export function readRecognizedBrowserToken(value: string | undefined): RecognizedBrowserToken | undefined {
  const parts = value === undefined ? null : tokenShape.exec(value);
  if (!value || !parts) return undefined;
  return { value, hash: tokenHash(value), lineage: parts[2], replaces: parts[3] };
}

/**
 * A new token: for a browser recognized for the first time, in a lineage of its own, and in place of a valid token
 * it presented, in that token's lineage, naming it as the token it replaces.
 */
export function newRecognizedBrowserToken(presented: RecognizedBrowserToken | undefined): RecognizedBrowserToken {
  const lineage = presented?.lineage ?? randomBytes(16).toString("base64url");
  const value = [randomBytes(32).toString("base64url"), lineage, ...presented ? [presented.hash] : []].join(".");
  return { value, hash: tokenHash(value), lineage, replaces: presented?.hash };
}

/**
 * The browsers the administrator has signed in from, each by the hash of each token it holds or may hold. The token
 * itself is never stored. Being recognized grants no access.
 */
export function prepareRecognizedBrowsers(database: DatabaseSync, now: () => number) {
  const find = database.prepare("SELECT 1 FROM recognized_browser WHERE token_hash = ? AND issued_at > ?");
  const removeExpired = database.prepare("DELETE FROM recognized_browser WHERE issued_at <= ?");
  const remove = database.prepare("DELETE FROM recognized_browser WHERE token_hash = ?");
  const insert = database.prepare("INSERT INTO recognized_browser (token_hash, issued_at) VALUES (?, ?)");
  // A token issued at this time or before it is no longer valid.
  const expired = () => now() - recognitionDays * 24 * 60 * 60_000;

  return {
    /** Whether a hash is that of a token that is valid now. */
    recognizes(hash: string) {
      return find.get(hash, expired()) !== undefined;
    },
    /**
     * Stores the hash of a token issued now, and removes every expired one. The token it replaces stays valid until
     * this one is first presented. The caller has a transaction open.
     */
    store(hash: string) {
      removeExpired.run(expired());
      insert.run(hash, now());
    },
    /** Removes a token's hash, once the token issued in its place has been presented. */
    remove(hash: string) {
      remove.run(hash);
    },
  };
}

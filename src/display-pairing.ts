import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export const pairingDurationMinutes = 5;

export function prepareDisplayPairing(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS wall_display (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      credential_hash TEXT NOT NULL UNIQUE,
      pairing_code TEXT UNIQUE,
      pairing_expires_at INTEGER,
      CHECK ((pairing_code IS NULL) = (pairing_expires_at IS NULL))
    ) STRICT;
  `);
  const prune = database.prepare("DELETE FROM wall_display WHERE pairing_expires_at <= ?");
  const insert = database.prepare(`
    INSERT INTO wall_display (credential_hash, pairing_code, pairing_expires_at)
    VALUES (?, ?, ?) ON CONFLICT (pairing_code) DO NOTHING
  `);
  const pending = database.prepare(`
    SELECT pairing_code FROM wall_display WHERE credential_hash = ? AND pairing_expires_at > ?
  `);
  const approve = database.prepare(`
    UPDATE wall_display SET pairing_code = NULL, pairing_expires_at = NULL
    WHERE pairing_code = ? AND pairing_expires_at > ?
  `);
  const paired = database.prepare("SELECT id FROM wall_display WHERE credential_hash = ? AND pairing_code IS NULL");
  const list = database.prepare("SELECT id FROM wall_display WHERE pairing_code IS NULL ORDER BY id");
  const revoke = database.prepare("DELETE FROM wall_display WHERE id = ? AND pairing_code IS NULL");

  return {
    request(credentialHash: string) {
      const now = Date.now();
      prune.run(now);
      for (;;) {
        const code = randomBytes(6).toString("hex").toUpperCase();
        if (insert.run(credentialHash, code, now + pairingDurationMinutes * 60_000).changes === 1) return;
      }
    },
    pendingCode(credentialHash: string) {
      const code = pending.get(credentialHash, Date.now())?.pairing_code;
      return typeof code === "string" ? code : undefined;
    },
    paired(credentialHash: string) {
      return paired.get(credentialHash) !== undefined;
    },
    approve(submittedCode: string) {
      const code = submittedCode.toUpperCase().replace(/[\s-]/g, "");
      return /^[A-F0-9]{12}$/.test(code) && approve.run(code, Date.now()).changes === 1;
    },
    list() {
      return list.all().map(({ id }) => Number(id));
    },
    revoke(id: number) {
      revoke.run(id);
    },
  };
}

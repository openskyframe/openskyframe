import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isAppearanceEffects, isAppearanceTheme, type Appearance } from "./browser/appearance.ts";
import { isIdleSettings, type IdleSettings } from "./browser/idle-settings.ts";
import type { TableDeclaration } from "./credential-registry.ts";
import { holdsTable } from "./diagnostics-fields.ts";

export const pairingDurationMinutes = 5;

/** How many waiting wall displays are listed, however many wait: anyone who can reach the server can add to them. */
export const listedWaitingDisplays = 10;

/** A wall display that shows its pairing code and waits for an administrator to approve it. */
export interface WaitingDisplay {
  code: string;
  askedAt: number;
}

/** The waiting wall displays that are listed, and whether more are waiting than those. */
export interface WaitingDisplays {
  listed: WaitingDisplay[];
  more: boolean;
}

/** A pairing code as people read it, in groups of four, on the wall display and in Household administration alike. */
export function shownPairingCode(code: string) {
  return `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`;
}

/**
 * A wall display's credential and a pending pairing code grant access now: a backup archive holds neither, and every
 * wall display is paired again after a restore. A row means nothing without its credential, so it goes with it, and
 * the display's appearance and idle settings with it.
 */
export const displayPairingTables: readonly TableDeclaration[] = [{
  table: "wall_display", holds: "secrets", onRestore: "kept", columns: {
    id: { kind: "not-a-secret" },
    credential_hash: { kind: "live-credential", removal: "row" },
    pairing_code: { kind: "live-credential", removal: "row" },
    pairing_expires_at: { kind: "not-a-secret" },
    theme: { kind: "not-a-secret" },
    effects: { kind: "not-a-secret" },
    when_idle: { kind: "not-a-secret" },
    screensaver_after_minutes: { kind: "not-a-secret" },
    dark_after_minutes: { kind: "not-a-secret" },
    night_from: { kind: "not-a-secret" },
    night_to: { kind: "not-a-secret" },
  },
}];

/** How many wall displays are paired, for diagnostics: none before there is a table of them. */
export function pairedDisplayCount(database: DatabaseSync) {
  if (!holdsTable(database, "wall_display")) return 0;
  return Number(database.prepare("SELECT COUNT(*) AS count FROM wall_display WHERE pairing_code IS NULL").get()?.count ?? 0);
}

export function prepareDisplayPairing(database: DatabaseSync, now: () => number) {
  const prune = database.prepare("DELETE FROM wall_display WHERE pairing_expires_at <= ?");
  const insert = database.prepare(`
    INSERT INTO wall_display (credential_hash, pairing_code, pairing_expires_at)
    VALUES (?, ?, ?) ON CONFLICT (pairing_code) DO NOTHING
  `);
  const pending = database.prepare(`
    SELECT pairing_code FROM wall_display WHERE credential_hash = ? AND pairing_expires_at > ?
  `);
  const waiting = database.prepare(`
    SELECT pairing_code, pairing_expires_at FROM wall_display WHERE pairing_expires_at > ? ORDER BY id LIMIT ?
  `);
  const approve = database.prepare(`
    UPDATE wall_display SET pairing_code = NULL, pairing_expires_at = NULL
    WHERE pairing_code = ? AND pairing_expires_at > ? RETURNING id
  `);
  const paired = database.prepare("SELECT id FROM wall_display WHERE credential_hash = ? AND pairing_code IS NULL");
  const idleColumns = "when_idle, screensaver_after_minutes, dark_after_minutes, night_from, night_to, (SELECT timezone FROM household) AS timezone";
  const list = database.prepare(`SELECT id, theme, effects, ${idleColumns} FROM wall_display WHERE pairing_code IS NULL ORDER BY id`);
  const revoke = database.prepare("DELETE FROM wall_display WHERE id = ? AND pairing_code IS NULL");
  const appearanceOf = database.prepare("SELECT theme, effects FROM wall_display WHERE credential_hash = ? AND pairing_code IS NULL");
  const setAppearance = database.prepare("UPDATE wall_display SET theme = ?, effects = ? WHERE id = ? AND pairing_code IS NULL");
  const idleSettingsOf = database.prepare(`SELECT ${idleColumns} FROM wall_display WHERE credential_hash = ? AND pairing_code IS NULL`);
  const setIdleSettings = database.prepare(`
    UPDATE wall_display SET when_idle = ?, screensaver_after_minutes = ?, dark_after_minutes = ?, night_from = ?, night_to = ?
    WHERE id = ? AND pairing_code IS NULL
  `);

  function appearance(row: Record<string, unknown>): Appearance {
    const { theme, effects } = row;
    if (!isAppearanceTheme(theme) || !isAppearanceEffects(effects)) throw new Error("A wall display's stored appearance is invalid.");
    return { theme, effects };
  }

  function idleSettings(row: Record<string, unknown>): IdleSettings {
    const settings = {
      whenIdle: row.when_idle, screensaverAfterMinutes: row.screensaver_after_minutes, darkAfterMinutes: row.dark_after_minutes,
      ...row.night_from !== null && { nightHours: { from: row.night_from, to: row.night_to, timezone: row.timezone } },
    };
    if (!isIdleSettings(settings)) throw new Error("A wall display's stored idle settings are invalid.");
    return settings;
  }

  return {
    request(credentialHash: string) {
      const requestedAt = now();
      prune.run(requestedAt);
      for (;;) {
        const code = randomBytes(6).toString("hex").toUpperCase();
        if (insert.run(credentialHash, code, requestedAt + pairingDurationMinutes * 60_000).changes === 1) return;
      }
    },
    pendingCode(credentialHash: string) {
      const code = pending.get(credentialHash, now())?.pairing_code;
      return typeof code === "string" ? code : undefined;
    },
    /** The first wall displays to ask whose pairing codes can still be approved, in that order. It grants them nothing. */
    waiting(): WaitingDisplays {
      const rows = waiting.all(now(), listedWaitingDisplays + 1);
      return {
        listed: rows.slice(0, listedWaitingDisplays).map((row) => ({
          code: String(row.pairing_code), askedAt: Number(row.pairing_expires_at) - pairingDurationMinutes * 60_000,
        })),
        more: rows.length > listedWaitingDisplays,
      };
    },
    paired(credentialHash: string) {
      return paired.get(credentialHash) !== undefined;
    },
    /** The identity of the paired wall display that holds the credential, or nothing when none is paired with it. */
    pairedId(credentialHash: string) {
      const id = paired.get(credentialHash)?.id;
      return typeof id === "number" ? id : undefined;
    },
    /** Pairs the waiting wall display with this code and gives its id, or nothing when none can be approved by it. */
    approve(submittedCode: string) {
      const code = submittedCode.toUpperCase().replace(/[\s-]/g, "");
      if (!/^[A-F0-9]{12}$/.test(code)) return undefined;
      const id = approve.all(code, now())[0]?.id;
      return typeof id === "number" ? id : undefined;
    },
    /** Every paired wall display, with its appearance and its idle settings, in the order they were paired. */
    list() {
      return list.all().map((row) => ({ id: Number(row.id), appearance: appearance(row), idleSettings: idleSettings(row) }));
    },
    revoke(id: number) {
      revoke.run(id);
    },
    /** The appearance of the paired wall display with this credential, or nothing when it is not paired. */
    appearance(credentialHash: string) {
      const row = appearanceOf.get(credentialHash);
      return row ? appearance(row) : undefined;
    },
    /** Stores a paired wall display's appearance. False when no paired wall display has the id, and nothing is stored. */
    setAppearance(id: number, { theme, effects }: Appearance) {
      return setAppearance.run(theme, effects, id).changes === 1;
    },
    /** The idle settings of the paired wall display with this credential, or nothing when it is not paired. */
    idleSettings(credentialHash: string) {
      const row = idleSettingsOf.get(credentialHash);
      return row ? idleSettings(row) : undefined;
    },
    /** Stores a paired wall display's idle settings, its night hours without their timezone, which is the household's. False when no paired wall display has the id, and nothing is stored. */
    setIdleSettings(id: number, { whenIdle, screensaverAfterMinutes, darkAfterMinutes, nightHours }: IdleSettings) {
      return setIdleSettings.run(whenIdle, screensaverAfterMinutes, darkAfterMinutes, nightHours?.from ?? null, nightHours?.to ?? null, id).changes === 1;
    },
  };
}

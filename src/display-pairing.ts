import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isAppearanceEffects, isAppearanceTheme, type Appearance } from "./browser/appearance.ts";
import { isIdleSettings, type IdleSettings } from "./browser/idle-settings.ts";
import type { TableDeclaration } from "./credential-registry.ts";
import { holdsTable } from "./diagnostics-fields.ts";

export const pairingDurationMinutes = 5;

/** How many waiting wall displays are listed, however many wait: anyone who can reach the server can add to them. */
export const listedWaitingDisplays = 10;

/**
 * How many wall displays may wait at once from one address, so that whoever asks from one cannot fill the list. There
 * is no limit in all, which a stranger could use to keep the household's own display from getting a code (ADR-0005).
 */
export const waitingDisplaysPerAddress = 5;

/**
 * How many wall displays whose pairing code expired are kept, the latest: each can still ask for a new code without the
 * server address. The others are forgotten, so that whoever asks for codes without end does not fill the database.
 */
export const keptExpiredDisplays = 100;

/** A wall display that shows its pairing code and waits for an administrator to approve it. */
export interface WaitingDisplay {
  code: string;
  askedAt: number;
}

/** The waiting wall displays that are listed, and how many more are waiting than those. */
export interface WaitingDisplays {
  listed: WaitingDisplay[];
  more: number;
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

/**
 * The places that waiting wall displays take, counted by the address each asked from and named by the display's
 * credential hash. They are held in memory alone and only while a display waits, so that no address reaches the
 * household database or a backup archive. A restart clears them: a display that was waiting then keeps its code and
 * takes no place any more.
 */
export function addressPlaces(now: () => number) {
  type Place = { expiresAt: number; timer?: NodeJS.Timeout };
  const places = new Map<string, Map<string, Place>>();
  const addresses = new Map<string, string>();
  // An IPv4 address has a second form, which a listener on IPv6 reports it in.
  const counted = (address: string) => address.toLowerCase().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, "");

  function free(credentialHash: string) {
    const address = addresses.get(credentialHash);
    if (address === undefined) return;
    addresses.delete(credentialHash);
    const taken = places.get(address);
    clearTimeout(taken?.get(credentialHash)?.timer);
    taken?.delete(credentialHash);
    if (!taken?.size) places.delete(address);
  }

  /**
   * Frees a place once its pairing code has expired by the clock, though nobody asks again. The timer runs by the time
   * that passes, so after the clock was set back it waits again, for five minutes at most at a time: a place has one
   * timer, which ends as the place is freed.
   */
  function freeWhenExpired(credentialHash: string) {
    const place = places.get(addresses.get(credentialHash) ?? "")?.get(credentialHash);
    if (place === undefined) return;
    const left = place.expiresAt - now();
    if (left <= 0) free(credentialHash);
    else place.timer = setTimeout(freeWhenExpired, Math.min(left, pairingDurationMinutes * 60_000), credentialHash).unref();
  }

  function take(credentialHash: string, address: string, expiresAt: number) {
    const from = counted(address);
    free(credentialHash);
    addresses.set(credentialHash, from);
    places.set(from, (places.get(from) ?? new Map<string, Place>()).set(credentialHash, { expiresAt }));
    freeWhenExpired(credentialHash);
  }

  return {
    free,
    /** Whether an address has a place left. A place whose pairing code expired is free, by the clock the code expires by. */
    hasFree(address: string) {
      for (const [credentialHash, { expiresAt }] of places.get(counted(address)) ?? []) if (expiresAt <= now()) free(credentialHash);
      return (places.get(counted(address))?.size ?? 0) < waitingDisplaysPerAddress;
    },
    /** Takes a place until it is freed or the wall display's pairing code expires. A display has one place at most. */
    take,
    /** The address under which a waiting wall display has its place, or nothing when it has none. */
    placeOf(credentialHash: string) {
      const address = addresses.get(credentialHash) ?? "";
      return (places.get(address)?.get(credentialHash)?.expiresAt ?? 0) > now() ? address : undefined;
    },
    /** How many addresses are held, which nothing but a test asks. */
    addressesHeld: () => places.size,
  };
}

/** How many wall displays are paired, for diagnostics: none before there is a table of them. */
export function pairedDisplayCount(database: DatabaseSync) {
  if (!holdsTable(database, "wall_display")) return 0;
  return Number(database.prepare("SELECT COUNT(*) AS count FROM wall_display WHERE pairing_code IS NULL").get()?.count ?? 0);
}

export function prepareDisplayPairing(database: DatabaseSync, now: () => number) {
  const prune = database.prepare(`
    DELETE FROM wall_display WHERE pairing_expires_at <= :requestedAt AND id NOT IN (
      SELECT id FROM wall_display WHERE pairing_expires_at <= :requestedAt ORDER BY pairing_expires_at DESC, id DESC LIMIT :kept
    )
  `);
  const insert = database.prepare(`
    INSERT INTO wall_display (credential_hash, pairing_code, pairing_expires_at)
    VALUES (?, ?, ?) ON CONFLICT (pairing_code) DO NOTHING
  `);
  // Of a display that is not paired, in one statement with the new code: one that was approved meanwhile stays paired.
  const replace = database.prepare(`
    UPDATE OR IGNORE wall_display SET pairing_code = :code, pairing_expires_at = :expiresAt
    WHERE credential_hash = :credentialHash AND pairing_code IS NOT NULL AND pairing_code <> :code
  `);
  const unpaired = database.prepare(`
    SELECT pairing_code, pairing_expires_at FROM wall_display WHERE credential_hash = ? AND pairing_code IS NOT NULL
  `);
  const waiting = database.prepare(`
    SELECT pairing_code, pairing_expires_at, COUNT(*) OVER () AS waiting FROM wall_display WHERE pairing_expires_at > ? ORDER BY pairing_expires_at, id LIMIT ?
  `);
  const approve = database.prepare(`
    UPDATE wall_display SET pairing_code = NULL, pairing_expires_at = NULL
    WHERE pairing_code = ? AND pairing_expires_at > ? RETURNING id, credential_hash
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

  const places = addressPlaces(now);

  /** Has `store` store a new random code. It tells whether it did: not when another wall display has the same one. */
  function giveCode(store: (code: string) => boolean) {
    while (!store(randomBytes(6).toString("hex").toUpperCase()));
  }

  /** The code of a wall display that is not paired and how long it still lasts, 0 or less once it has expired. */
  function unpairedCode(credentialHash: string) {
    const row = unpaired.get(credentialHash);
    return row && { code: String(row.pairing_code), left: Number(row.pairing_expires_at) - now() };
  }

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
    /**
     * Gives the wall display with this credential a pairing code to wait with. False when as many as may already wait
     * from its address, or when its connection told no address to count it under, and nothing is stored. The place is looked for and taken in one go, with nothing awaited
     * between, so that two requests at the same moment cannot both take the last one.
     */
    request(credentialHash: string, address: string | null) {
      if (address === null || !places.hasFree(address)) return false;
      const requestedAt = now();
      const expiresAt = requestedAt + pairingDurationMinutes * 60_000;
      prune.run({ requestedAt, kept: keptExpiredDisplays });
      giveCode((code) => insert.run(credentialHash, code, expiresAt).changes === 1);
      places.take(credentialHash, address, expiresAt);
      return true;
    },
    /**
     * Gives the wall display with this credential a new code in place of its own, which approves nothing from then on,
     * whether it had expired or not: "replaced". A display that waits keeps its one place, and one without takes one.
     * Where none is free, or the connection told no address, nothing changes: "refused". A display that is paired, was
     * revoked or never asked has no code to replace: "nothing". Nothing is awaited between looking and storing, so that
     * of two presses, or a press and an approval, one comes first and the other finds what it left.
     */
    replaceCode(credentialHash: string, address: string | null): "replaced" | "refused" | "nothing" {
      if (!unpairedCode(credentialHash)) return "nothing";
      if (address === null) return "refused";
      const place = places.placeOf(credentialHash);
      if (place === undefined && !places.hasFree(address)) return "refused";
      const expiresAt = now() + pairingDurationMinutes * 60_000;
      // A display that another process took out of the database meanwhile gets none.
      giveCode((code) => replace.run({ code, expiresAt, credentialHash }).changes === 1 || !unpairedCode(credentialHash));
      places.take(credentialHash, place ?? address, expiresAt);
      return "replaced";
    },
    unpairedCode,
    pendingCode(credentialHash: string) {
      const shown = unpairedCode(credentialHash);
      return shown && shown.left > 0 ? shown.code : undefined;
    },
    /** The wall displays whose pairing codes can still be approved, those that asked for theirs first, in that order. It grants them nothing. */
    waiting(): WaitingDisplays {
      const rows = waiting.all(now(), listedWaitingDisplays);
      return {
        listed: rows.map((row) => ({
          code: String(row.pairing_code), askedAt: Number(row.pairing_expires_at) - pairingDurationMinutes * 60_000,
        })),
        more: Number(rows[0]?.waiting ?? 0) - rows.length,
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
      const approved = approve.all(code, now())[0];
      if (typeof approved?.id !== "number") return undefined;
      places.free(String(approved.credential_hash));
      return approved.id;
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

import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { prepareDisplayPairing } from "./display-pairing.ts";
import { prepareNativeCalendar, type NativeEvent } from "./native-calendar.ts";

interface Household {
  administrator: { passwordHash: string; salt: string };
  timezone: string;
}

export function openHouseholdStore(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const dataDirectory = lstatSync(directory);
  if (!dataDirectory.isDirectory() || (dataDirectory.mode & 0o077) !== 0) {
    throw new Error("Use a private data directory with permissions 0700.");
  }

  const path = join(directory, "household.sqlite3");
  const handle = openSync(path, constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try {
    const file = fstatSync(handle);
    if (!file.isFile() || (file.mode & 0o077) !== 0) {
      throw new Error("Use a regular household database file with permissions 0600.");
    }
  } finally {
    closeSync(handle);
  }

  const database = new DatabaseSync(path);
  try {
    database.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS household (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        administrator_hash TEXT NOT NULL,
        administrator_salt TEXT NOT NULL,
        timezone TEXT NOT NULL
      ) STRICT;
    `);
    const read = database.prepare("SELECT administrator_hash, administrator_salt, timezone FROM household WHERE singleton = 1");
    const claim = database.prepare(`
      INSERT INTO household (singleton, administrator_hash, administrator_salt, timezone)
      VALUES (1, ?, ?, ?)
      ON CONFLICT (singleton) DO NOTHING
    `);

    const displays = prepareDisplayPairing(database);
    const nativeCalendar = prepareNativeCalendar(database);
    return {
      displays,
      nativeCalendar,
      createWallEvent(display: string, event: NativeEvent) {
        // Keep permission checks and insertion together if another server uses this datastore.
        database.exec("BEGIN IMMEDIATE");
        try {
          const result = !displays.paired(display) || !nativeCalendar.wallCanEdit()
            ? "denied"
            : nativeCalendar.createEvent(event) ? "saved" : "conflict";
          database.exec("COMMIT");
          return result;
        } catch (error) {
          database.exec("ROLLBACK");
          throw error;
        }
      },
      household(): Household | undefined {
        const row = read.get();
        if (!row) return undefined;
        const { administrator_hash: passwordHash, administrator_salt: salt, timezone } = row;
        if (typeof passwordHash !== "string" || typeof salt !== "string" || typeof timezone !== "string") {
          throw new Error("The household administrator record is invalid.");
        }
        return { administrator: { passwordHash, salt }, timezone };
      },
      claim({ administrator, timezone }: Household) {
        return claim.run(administrator.passwordHash, administrator.salt, timezone).changes === 1;
      },
      close() { database.close(); },
    };
  } catch (error) {
    database.close();
    throw error;
  }
}

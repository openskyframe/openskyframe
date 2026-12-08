import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { prepareDisplayPairing } from "./display-pairing.ts";
import type { Period } from "./event-timing.ts";
import { prepareNativeCalendar, type NativeEvent, type NativeRecurrenceException, type SavedNativeEvent } from "./native-calendar.ts";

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

  // Foreign keys are enforced, and said to be: deleting a series removes its recurrence exceptions by the cascade
  // the native calendar declares on them, which a database that does not enforce foreign keys would leave behind.
  const database = new DatabaseSync(path, { enableForeignKeyConstraints: true });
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

    function transaction<Result>(mode: "DEFERRED" | "IMMEDIATE", operation: () => Result): Result {
      database.exec(`BEGIN ${mode}`);
      try {
        const result = operation();
        database.exec("COMMIT");
        return result;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    }

    /**
     * The event as a paired wall display may see it. The caller has found the display paired, in the same
     * transaction. A series is read with the recurrence exception of the occurrence asked about, when it has one:
     * the date is the one that identifies the occurrence.
     */
    function readEventForPairedDisplay(id: string, occurrenceDate?: string | null) {
      const policy = nativeCalendar.settings();
      if (policy.visibility !== "public") return { status: "restricted" } as const;
      const canEdit = nativeCalendar.wallCanEdit(policy);
      const stored = nativeCalendar.findEvent(id);
      if (!stored) return { status: "missing", canEdit } as const;
      const exception = stored.recurrence && occurrenceDate ? nativeCalendar.findException(id, occurrenceDate) : undefined;
      const event: SavedNativeEvent = exception ? { ...stored, exceptions: [exception] } : stored;
      return { status: "visible", event, canEdit } as const;
    }

    function readWallEvent(display: string, id: string, occurrenceDate?: string | null) {
      return displays.paired(display) ? readEventForPairedDisplay(id, occurrenceDate) : { status: "unpaired" } as const;
    }

    function changeWallEvent(display: string, id: string, applyChange: () => boolean) {
      // Pairing, permissions and the revision check stay in the same transaction as the change.
      return transaction("IMMEDIATE", () => {
        const access = readWallEvent(display, id);
        if (access.status === "unpaired" || access.status === "restricted" || !access.canEdit) {
          return { status: "denied" } as const;
        }
        if (access.status === "missing") return access;
        return applyChange() ? { status: "applied" } as const : { status: "stale", event: access.event } as const;
      });
    }

    return {
      displays,
      nativeCalendar,
      readWallCalendar(display: string, period: Period, eventId: string | null, occurrenceDate: string | null) {
        return transaction("DEFERRED", () => {
          if (!displays.paired(display)) return undefined;
          return {
            calendar: nativeCalendar.wallView(period),
            event: eventId === null ? undefined : readEventForPairedDisplay(eventId, occurrenceDate),
          };
        });
      },
      readWallEvent(display: string, id: string, occurrenceDate: string | null) {
        return transaction("DEFERRED", () => readWallEvent(display, id, occurrenceDate));
      },
      createWallEvent(display: string, event: NativeEvent) {
        // Keep permission checks and insertion together if another server uses this datastore.
        return transaction("IMMEDIATE", () =>
          !displays.paired(display) || !nativeCalendar.wallCanEdit()
            ? "denied"
            : nativeCalendar.createEvent(event) ? "saved" : "conflict",
        );
      },
      updateWallEvent(display: string, event: NativeEvent, revision: string) {
        return changeWallEvent(display, event.id, () => nativeCalendar.updateEvent(event, revision));
      },
      deleteWallEvent(display: string, id: string, revision: string) {
        return changeWallEvent(display, id, () => nativeCalendar.deleteEvent(id, revision));
      },
      /**
       * Changes or cancels one occurrence of a series that is at the revision given. The caller found the
       * occurrence in the series at that revision, and a series has one revision for itself and every occurrence,
       * so the occurrence is still there when the revision is.
       */
      changeWallOccurrence(display: string, seriesId: string, revision: string, exception: NativeRecurrenceException) {
        return changeWallEvent(display, seriesId, () => nativeCalendar.saveException(seriesId, revision, exception));
      },
      /**
       * Stores a series edit of an event that is at the revision given, and removes the recurrence exceptions on
       * the dates the edit left unmatched. The caller found them at that revision, and a series has one revision
       * for itself and every occurrence, so they are still what the edit leaves unmatched when the revision is.
       */
      editWallSeries(display: string, event: NativeEvent, revision: string, unmatchedDates: readonly string[]) {
        return changeWallEvent(display, event.id, () => nativeCalendar.saveSeriesEdit(event, revision, unmatchedDates));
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

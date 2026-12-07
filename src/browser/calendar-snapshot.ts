// The rules for keeping, reading and clearing the disconnected calendar snapshot on a wall display.
// Browser source (ADR-0013): the server links this into the wall scripts, and Node tests import it.
import { calendarMonthPattern } from "./calendar-month.ts";

export const snapshotKey = "openskyframe.disconnectedCalendar";
export const invalidationKey = snapshotKey + ".invalidatedAt";
const disconnectedKey = snapshotKey + ".disconnected";
export const snapshotLifetime = 24 * 60 * 60 * 1000;

export type CalendarSnapshot = {
  version: 1;
  title: string;
  month?: string;
  calendarHtml: string;
  /** The server's clock, shown to the household as the time of the last refresh. */
  refreshedAt: number;
  expiresAt: number;
};

/** A kept snapshot. Its lifetime is measured on the wall display's own clock, from the start of its request. */
export type KeptSnapshot = CalendarSnapshot & { requestedAt: number; checkedAt: number };

export type SnapshotStoreDependencies = {
  storage: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
  };
  /** Runs the action while no other page of this wall display runs one under the same name. */
  lock<T>(name: string, action: () => T): Promise<T>;
  /** The wall display's clock, in milliseconds. */
  now(): number;
};

function validSnapshot(value: unknown): value is CalendarSnapshot {
  const snapshot = value as Partial<Record<keyof CalendarSnapshot, unknown>> | null | undefined;
  return snapshot?.version === 1 && typeof snapshot.title === "string" && typeof snapshot.calendarHtml === "string"
    && (snapshot.month === undefined || (typeof snapshot.month === "string" && calendarMonthPattern.test(snapshot.month)))
    && typeof snapshot.refreshedAt === "number" && Number.isSafeInteger(snapshot.refreshedAt) && snapshot.refreshedAt > 0
    && typeof snapshot.expiresAt === "number" && Number.isSafeInteger(snapshot.expiresAt)
    && snapshot.expiresAt - snapshot.refreshedAt === snapshotLifetime;
}

export function snapshotStore({ storage, lock, now }: SnapshotStoreDependencies) {
  function withLock<T>(action: () => T) {
    return lock(snapshotKey, action);
  }

  function invalidatedAt() {
    return Number(storage.getItem(invalidationKey)) || 0;
  }

  /** The snapshot as it was kept, whatever the time is now. */
  function lastKept(): KeptSnapshot | undefined {
    try {
      const value: unknown = JSON.parse(storage.getItem(snapshotKey) ?? "null");
      if (!validSnapshot(value)) return undefined;
      const kept = value as KeptSnapshot; // Its two times are untrusted until checked here.
      if (Number.isSafeInteger(kept.requestedAt) && kept.requestedAt > invalidatedAt()
        && Number.isSafeInteger(kept.checkedAt) && kept.checkedAt >= kept.requestedAt
        && kept.checkedAt - kept.requestedAt < snapshotLifetime) return kept;
    } catch {
      // A display with unavailable or corrupt storage has no usable snapshot.
    }
    return undefined;
  }

  /** The kept snapshot, while the wall display's clock says it may still be shown. */
  function read() {
    const snapshot = lastKept();
    const time = now();
    return snapshot && time >= snapshot.checkedAt && time - snapshot.requestedAt < snapshotLifetime ? snapshot : undefined;
  }

  function clear() {
    try { storage.removeItem(snapshotKey); } catch { /* Storage can be disabled. */ }
  }

  function invalidate(cutoff = now()) {
    try {
      storage.setItem(invalidationKey, String(Math.max(cutoff, invalidatedAt())));
      storage.removeItem(disconnectedKey);
    } catch { /* Storage can be disabled. */ }
    clear();
  }

  function markDisconnected() {
    try { storage.setItem(disconnectedKey, String(now())); } catch { /* Storage can be disabled. */ }
  }

  function wasDisconnected() {
    try { return storage.getItem(disconnectedKey) !== null; } catch { return false; }
  }

  /** Clears the snapshot of a display that was marked disconnected, or of any display when `always`. */
  function clearDisconnected(always = false) {
    return withLock(() => {
      if (!always && !wasDisconnected()) return false;
      invalidate();
      return true;
    }).catch(() => false);
  }

  /** Resolves to false when the snapshot was refused. `requestedAt` is the display's clock at the start of the request. */
  function keep(snapshot: unknown, requestedAt: number, authorizedRefresh = false) {
    return withLock(() => {
      const time = now();
      if (!validSnapshot(snapshot) || time < requestedAt || time - requestedAt >= snapshotLifetime) return false;
      try {
        if (requestedAt <= invalidatedAt()) return false;
        const previous = lastKept();
        if (previous && time < previous.checkedAt) {
          clear();
          return false;
        }
        if (previous && requestedAt < previous.requestedAt) return false;
        const disconnectedAt = storage.getItem(disconnectedKey);
        if (disconnectedAt !== null) {
          if (!authorizedRefresh || requestedAt <= Number(disconnectedAt)) return false;
          // Purge the disconnected view and retain the fresh authorization in the same storage lock.
          invalidate(requestedAt - 1);
        }

        // The server's clock labels the refresh. The browser measures its lifetime from request start.
        const { version, title, month, calendarHtml, refreshedAt, expiresAt } = snapshot;
        const kept: KeptSnapshot = { version, title, month, calendarHtml, refreshedAt, expiresAt, requestedAt, checkedAt: time };
        storage.setItem(snapshotKey, JSON.stringify(kept));
      } catch { /* The live calendar remains usable if snapshots cannot be stored. */ }
      return true;
    });
  }

  return { keep, read, lastKept, clear, clearDisconnected, markDisconnected, wasDisconnected, withLock };
}

/** The disconnected calendar snapshot as one wall display keeps it. */
export type SnapshotStore = ReturnType<typeof snapshotStore>;

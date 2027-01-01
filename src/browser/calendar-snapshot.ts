// The rules for keeping, reading and clearing the disconnected calendar snapshot on a wall display.
// Browser source (ADR-0013): the server links this into the wall scripts, and Node tests import it.
import { isAppearance } from "./appearance.ts";
import type { Appearance } from "./appearance.ts";
import type { IdleSettings } from "./idle-settings.ts";
import { calendarMonthPattern } from "./calendar-month.ts";
import { isIdleSettings } from "./idle-settings.ts";
import { calendarViewNamed } from "./wall-addresses.ts";

export const snapshotKey = "openskyframe.disconnectedCalendar";
export const invalidationKey = snapshotKey + ".invalidatedAt";
const disconnectedKey = snapshotKey + ".disconnected";
export const snapshotLifetime = 24 * 60 * 60 * 1000;
/**
 * How far the wall display's clock may read behind what is known of it before it counts as set back: behind the last
 * check of the snapshot, or behind the time that has passed on the disconnected calendar page. Two pages of one
 * display can read clocks a millisecond apart, so a check must not take the other page's for a clock set back.
 */
export const clockTolerance = 1000;
/**
 * How far before the clearing on reconnect the start of the live page the display returns to may read. The page reads
 * its start from two clocks the browser gives to the whole millisecond, as Firefox does, and the clearing reads one: a
 * page that starts in the millisecond of the clearing, or the next, can read as if it started up to 3 milliseconds
 * before it. A request that started within that much of the clearing was sent to a server that was already back.
 */
export const reconnectTolerance = 4;

export type CalendarSnapshot = {
  version: 1;
  title: string;
  /**
   * The calendar view the snapshot shows, named as a snapshot request names it (`calendarViewParameters`): the month
   * view by `month` (YYYY-MM) alone, and every other view by `view` and `date` (YYYY-MM-DD) and no `month`. A
   * snapshot kept before there were other views has a month and no view.
   */
  month?: string;
  view?: string;
  date?: string;
  calendarHtml: string;
  /** The server's clock, shown to the household as the time of the last refresh. */
  refreshedAt: number;
  expiresAt: number;
  /**
   * The regions around the calendar as the disconnected calendar page shows them (kept-regions.ts). Absent from a
   * snapshot kept before the regions were, which is shown with the calendar alone; empty when no region is on.
   */
  perimeterHtml?: string;
  /**
   * The household timezone, which a picture of the snapshot on the disconnected calendar page tells the time in. A
   * snapshot kept before it was carried has none, and its picture has no time and no date.
   */
  householdTimezone?: string;
  /** The wall display's appearance. A snapshot kept before it was carried has none: light theme, full effects. */
  appearance?: Appearance;
  /** The wall display's idle settings. A snapshot kept before they were carried has none: the default ones. */
  idleSettings?: IdleSettings;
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

/** Whether the snapshot names its calendar view as a wall display can show it, or names a month or nothing as one kept before views were named. */
function namesItsView({ month, view, date }: Partial<Record<keyof CalendarSnapshot, unknown>>) {
  if (view === undefined && date === undefined) {
    return month === undefined || (typeof month === "string" && calendarMonthPattern.test(month));
  }
  return month === undefined && typeof view === "string" && typeof date === "string"
    && calendarViewNamed({ view, date })?.kind === view;
}

function validSnapshot(value: unknown): value is CalendarSnapshot {
  const snapshot = value as Partial<Record<keyof CalendarSnapshot, unknown>> | null | undefined;
  return snapshot?.version === 1 && typeof snapshot.title === "string" && typeof snapshot.calendarHtml === "string"
    && namesItsView(snapshot)
    && typeof snapshot.refreshedAt === "number" && Number.isSafeInteger(snapshot.refreshedAt) && snapshot.refreshedAt > 0
    && typeof snapshot.expiresAt === "number" && Number.isSafeInteger(snapshot.expiresAt)
    && snapshot.expiresAt - snapshot.refreshedAt === snapshotLifetime
    && (snapshot.perimeterHtml === undefined || typeof snapshot.perimeterHtml === "string")
    && (snapshot.householdTimezone === undefined || typeof snapshot.householdTimezone === "string")
    && (snapshot.appearance === undefined || isAppearance(snapshot.appearance))
    && (snapshot.idleSettings === undefined || isIdleSettings(snapshot.idleSettings));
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

  /** A clock that was set back would keep the snapshot past its 24 hours. */
  function clockWentBack(time: number, snapshot: KeptSnapshot) {
    return time + clockTolerance < snapshot.checkedAt;
  }

  /**
   * Records a look at the snapshot at `time`. The latest look stays on record when this clock reads a little
   * behind it, so that a clock set back a little at a time is still found out.
   */
  function checked(snapshot: KeptSnapshot, time: number) {
    storage.setItem(snapshotKey, JSON.stringify({ ...snapshot, checkedAt: Math.max(time, snapshot.checkedAt) }));
  }

  /** The kept snapshot, while the wall display's clock says it may still be shown. */
  function read() {
    const snapshot = lastKept();
    const time = now();
    return snapshot && !clockWentBack(time, snapshot) && time - snapshot.requestedAt < snapshotLifetime ? snapshot : undefined;
  }

  /**
   * Whether the calendar of a reply that was asked for at `requestedAt` may still be shown: a snapshot is kept that may
   * be, and what was kept has not been cleared since then, as it is when any page of this display learns that its
   * pairing was revoked.
   */
  function mayShowReplyOf(requestedAt: number) {
    return read() !== undefined && requestedAt > invalidatedAt();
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

  /**
   * Clears the snapshot as the server answers that the display is still paired. The live page the display returns to
   * starts after this, and keeps its own calendar as it opens, before it has asked the server anything: what was asked
   * for up to `reconnectTolerance` before this is not refused, so that it does so also when the page's start reads
   * earlier than it was (#411). A revoked pairing clears with `clearDisconnected` instead, which refuses what was asked
   * for in this millisecond as well.
   */
  function clearOnReconnect() {
    return withLock(() => invalidate(now() - reconnectTolerance)).catch(() => undefined);
  }

  /** Clears the kept snapshot if it may not be shown any more, and records this look at it otherwise. */
  function clearExpired() {
    return withLock(() => {
      const kept = read();
      if (kept) checked(kept, now());
      else clear();
    }).catch(clear);
  }

  /**
   * Resolves to false when the snapshot was refused. `requestedAt` is the display's clock at the start of the request, and
   * `isWanted` says, once the lock is there, whether the snapshot is still to be kept.
   */
  function keep(snapshot: unknown, requestedAt: number, authorizedRefresh = false, isWanted = () => true) {
    return withLock(() => {
      if (!isWanted()) return false;
      const time = now();
      if (!validSnapshot(snapshot) || time < requestedAt || time - requestedAt >= snapshotLifetime) return false;
      try {
        if (requestedAt <= invalidatedAt()) return false;
        const previous = lastKept();
        if (previous && clockWentBack(time, previous)) {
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
        const { version, title, month, view, date, calendarHtml, refreshedAt, expiresAt, perimeterHtml, householdTimezone, appearance, idleSettings } = snapshot;
        const checkedAt = Math.max(time, previous?.checkedAt ?? time);
        const kept: KeptSnapshot = {
          version, title, month, view, date, calendarHtml, refreshedAt, expiresAt, perimeterHtml, householdTimezone, appearance, idleSettings,
          requestedAt, checkedAt,
        };
        storage.setItem(snapshotKey, JSON.stringify(kept));
      } catch { /* The live calendar remains usable if snapshots cannot be stored. */ }
      return true;
    });
  }

  return { keep, read, mayShowReplyOf, checked, lastKept, clear, clearExpired, clearDisconnected, clearOnReconnect, markDisconnected, wasDisconnected, withLock };
}

/** The disconnected calendar snapshot as one wall display keeps it. */
export type SnapshotStore = ReturnType<typeof snapshotStore>;

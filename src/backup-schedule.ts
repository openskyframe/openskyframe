// The schedule of scheduled backups: when one is due, and the scheduler that checks whether the most recent due
// moment has a successful scheduled backup and runs one when it has not.
import { calendarDateFormat } from "./calendar-date.ts";
import type { BackupRunRecord } from "./backups.ts";
import { noOperationalLog, type OperationalLog } from "./operational-log.ts";

const second = 1000;
const minute = 60 * second;
const hour = 60 * minute;
const day = 24 * hour;

/** The clock time, on each date in the household timezone, at which a scheduled backup is due. Fixed in v0.1. */
const dueTimeOfDay = 3 * hour;
/** How often the scheduler checks. */
const checkInterval = minute;
/** How long after a failed scheduled backup the scheduler tries again, until the next one is due. */
const retryAfterFailure = 15 * minute;

/**
 * Runs the scheduler's next check once the milliseconds given have passed, unless the function it returns was called
 * first. A test brings its own, and runs the check, to its end, when it chooses.
 */
export type BackupScheduleTimer = (check: () => Promise<void>, milliseconds: number) => () => void;

/** Runs the scheduler's checks on the system clock. It does not keep a server that is stopping alive. */
export function systemBackupScheduleTimer(check: () => Promise<void>, milliseconds: number) {
  const timer = setTimeout(() => void check(), milliseconds);
  timer.unref();
  return () => clearTimeout(timer);
}

/**
 * A timezone's clock: the date and clock time it shows at an instant, as the milliseconds a UTC clock showing the
 * same would count.
 */
function zoneClock(timeZone: string) {
  const format = new Intl.DateTimeFormat("sv-SE", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  return (instant: number) => {
    const part = Object.fromEntries(format.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
    return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second) + (((instant % second) + second) % second);
  };
}

/**
 * The moment a scheduled backup is due on the date with the day count given: when the clock shows 03:00 on that
 * date, the first time it does, or the first moment after it when the clock skips 03:00 that date.
 */
function dueMomentOn(dayCount: number, localTime: (instant: number) => number) {
  const due = dayCount * day + dueTimeOfDay;
  // No timezone is more than fourteen hours from UTC: the instant is one the clock's offset on either side gives.
  const shown = [-36, 0, 36].map((hours) => {
    const probe = due + hours * hour;
    return due - (localTime(probe) - probe);
  }).filter((instant) => localTime(instant) === due);
  if (shown.length > 0) return Math.min(...shown);
  // The clock skips 03:00: the first instant at which it shows a later time.
  let before = due - 15 * hour;
  let from = due + 15 * hour;
  while (from - before > 1) {
    const middle = Math.floor((before + from) / 2);
    if (localTime(middle) >= due) from = middle;
    else before = middle;
  }
  return from;
}

/** The most recent moment, at or before the instant given, at which a scheduled backup was due in a timezone. */
export function latestDueMoment(at: number, timeZone: string) {
  const localTime = zoneClock(timeZone);
  const today = Math.floor(Date.parse(calendarDateFormat(timeZone).format(at)) / day);
  const dueToday = dueMomentOn(today, localTime);
  return dueToday <= at ? dueToday : dueMomentOn(today - 1, localTime);
}

/** What the scheduler needs of the household store. */
export interface ScheduledBackupSource {
  household(): { timezone: string } | undefined;
  writesPaused(): boolean;
  backups: {
    publicKey(): unknown;
    latestScheduledRun(): BackupRunRecord | undefined;
  };
}

/**
 * Starts the scheduler. It checks at start and once a minute whether the most recent due moment has a successful
 * scheduled backup, and runs one when it has not: that one rule gives the scheduled backup and a single catch-up
 * backup after any number of missed due moments. After a failed run it waits fifteen minutes before trying again,
 * until a run succeeds or the next due moment arrives. It runs nothing before the household is claimed, before
 * backups are set up, or during a write pause; those checks record nothing.
 */
export function startBackupScheduler({ source, now, timer, runScheduledBackup, log = noOperationalLog }: {
  source: ScheduledBackupSource;
  now: () => number;
  timer: BackupScheduleTimer;
  /** Runs one scheduled backup, with what follows a successful one. */
  runScheduledBackup: () => Promise<unknown>;
  /** Where a check that fails unexpectedly is logged. A run logs its own outcome. */
  log?: OperationalLog;
}) {
  let stopped = false;
  let cancel: () => void;

  async function check() {
    let running = false;
    try {
      if (stopped) return;
      const household = source.household();
      if (!household || !source.backups.publicKey() || source.writesPaused()) return;
      const at = now();
      const due = latestDueMoment(at, household.timezone);
      const last = source.backups.latestScheduledRun();
      if (last && last.startedAt >= due && (last.outcome === "succeeded" || at < last.endedAt + retryAfterFailure)) return;
      running = true;
      await runScheduledBackup();
    } catch {
      // A check that could not be made is made again at the next one. A run records its own failure; this is
      // what failed around it, or before it, and nothing of the error is logged.
      log({ step: "scheduled-backup-check", outcome: "failed", reason: running ? "scheduled-run-not-finished" : "schedule-not-read" });
    } finally {
      if (!stopped) cancel = timer(check, checkInterval);
    }
  }

  cancel = timer(check, 0);
  return {
    /** Stops the scheduler: no check runs after this. */
    stop() {
      stopped = true;
      cancel();
    },
  };
}

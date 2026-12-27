// How many consecutive wrong passwords start no refusal period, and how long the refusal period lasts that the
// next one starts, and each one that follows: the last of these again from then on.
const consecutiveFailuresAllowed = 4;
const refusalMinutes = [1, 2, 4, 8, 15];

/**
 * The limit on wrong passwords: a count of consecutive wrong passwords for whatever the caller names, and the
 * refusal period that the fifth one starts and each one after it starts again, longer. The caller says what a count
 * is kept for, so it can keep more than one count for one thing by naming them apart. What is refused during a
 * period, and what the refused are told, is the caller's.
 *
 * The counts are held in memory, only for what a wrong password was counted for, and run on the clock given, in
 * milliseconds.
 */
export function wrongPasswordLimit(now: () => number) {
  const counts = new Map<string, { consecutive: number; refusedUntil: number; period: number }>();
  return {
    /**
     * How much is left of the refusal period that is running for this count, in milliseconds: none when none runs.
     * Never more than the period's own length: after the clock steps back, the period ends at most its length after
     * it is next asked about, so a step back never lengthens it.
     */
    refusalPeriodLeft(countedFor: string) {
      const count = counts.get(countedFor);
      if (!count) return 0;
      if (count.refusedUntil - now() > count.period) count.refusedUntil = now() + count.period;
      return Math.max(0, count.refusedUntil - now());
    },
    /** Counts a wrong password. The caller asks first whether a refusal period is running, and counts nothing in one. */
    countWrongPassword(countedFor: string) {
      const consecutive = (counts.get(countedFor)?.consecutive ?? 0) + 1;
      const minutes = refusalMinutes[Math.min(consecutive - consecutiveFailuresAllowed, refusalMinutes.length) - 1];
      const period = minutes === undefined ? 0 : minutes * 60_000;
      counts.set(countedFor, { consecutive, refusedUntil: period === 0 ? 0 : now() + period, period });
    },
    /** Forgets the count, and with it how long the next refusal period would be. */
    clear(countedFor: string) {
      counts.delete(countedFor);
    },
  };
}

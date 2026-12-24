// What an idle wall display shows, and when to look again: one function of times that reads no clock, so that each
// rule is one row of a table (idle-timing.test.ts).
// Browser source (ADR-0013). Part of the idle module (idle-display.ts).

/** How long nobody has touched a wall display before its screensaver starts. */
export const screensaverAfter = 10 * 60 * 1000;

export type IdleShows = "calendar" | "screensaver";

/**
 * What a wall display shows at `now` when it was last touched at `lastTouch`, both on its own clock, and how long
 * until that can change with nobody touching it: undefined when it cannot. A last touch later than the clock, which
 * a clock set back leaves behind, counts as now. A page that is hidden starts nothing.
 */
export function idleShows({ now, lastTouch, hidden }: { now: number; lastTouch: number; hidden: boolean }): { shows: IdleShows; lookAgainIn?: number } {
  if (hidden) return { shows: "calendar" };
  const idle = Math.max(0, now - lastTouch);
  return idle < screensaverAfter ? { shows: "calendar", lookAgainIn: screensaverAfter - idle } : { shows: "screensaver" };
}

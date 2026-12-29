// What an idle wall display shows, and when to look again: one function of times that reads no clock, so that each
// rule is one row of a table (idle-timing.test.ts).
// Browser source (ADR-0013). Part of the idle module (idle-display.ts).

import type { IdleSettings } from "./idle-settings.ts";

const minute = 60_000;

export type IdleShows = "calendar" | "screensaver" | "dark";

/**
 * What a wall display with these idle settings shows at `now` when it was last touched at `lastTouch`, both on its own
 * clock, and how long until that can change with nobody touching it: undefined when it cannot. Both times count from the
 * last touch, dark too, which does not wait for the screensaver's start. A last touch later than the clock, which a clock
 * set back leaves behind, counts as now. A page that is hidden starts nothing.
 */
export function idleShows({ now, lastTouch, hidden, settings }: { now: number; lastTouch: number; hidden: boolean; settings: IdleSettings }): { shows: IdleShows; lookAgainIn?: number } {
  if (hidden) return { shows: "calendar" };
  const { whenIdle, screensaverAfterMinutes, darkAfterMinutes } = settings;
  const idle = Math.max(0, now - lastTouch);
  const untilScreensaver = whenIdle === "dark" ? Infinity : screensaverAfterMinutes * minute - idle;
  const untilDark = whenIdle === "screensaver" ? Infinity : darkAfterMinutes * minute - idle;
  if (untilDark <= 0) return { shows: "dark" };
  if (untilScreensaver > 0) return { shows: "calendar", lookAgainIn: Math.min(untilScreensaver, untilDark) };
  return untilDark === Infinity ? { shows: "screensaver" } : { shows: "screensaver", lookAgainIn: untilDark };
}

// What an idle wall display shows, and when to look again: one function of times that reads no clock, so that each
// rule is one row of a table (idle-timing.test.ts, and night-timing.test.ts for the night hours).
// Browser source (ADR-0013). Part of the idle module (idle-display.ts).
import { nightsAround } from "./night-hours.ts";
import type { IdleSettings } from "./idle-settings.ts";

const minute = 60_000;

/** How long nobody has touched a display before it goes dark in its night hours. One that goes dark sooner by day does so at night. */
const nightDarkAfter = 2 * minute;

export type IdleShows = "calendar" | "screensaver" | "dark";

/** When an idle display was, or is to be, touched, by its own clock, and what it goes by. */
export type IdleMoment = {
  now: number;
  lastTouch: number;
  hidden: boolean;
  settings: IdleSettings;
  /** How far the server's clock, which the night hours follow, is ahead of the display's own. */
  serverAhead?: number;
};

/**
 * What a wall display with these idle settings shows at `now` when it was last touched at `lastTouch`, both on its own
 * clock, and how long until that can change with nobody touching it: undefined when it cannot. Both times count from the
 * last touch, dark too, which does not wait for the screensaver's start. A last touch later than the clock, which a clock
 * set back leaves behind, counts as now.
 *
 * In its night hours a display starts no screensaver and is dark after two idle minutes, and one whose screensaver runs as
 * they begin is dark at once. As they end the calendar shows, and both times count from then, or from a later touch.
 *
 * A page that is hidden starts nothing, and looks again only as its night ends.
 */
export function idleShows({ now, lastTouch, hidden, settings, serverAhead = 0 }: IdleMoment): { shows: IdleShows; lookAgainIn?: number } {
  const { whenIdle, screensaverAfterMinutes, darkAfterMinutes, nightHours } = settings;
  const nights = nightHours ? nightsAround(now + serverAhead, nightHours).map(({ begins, ends }) => ({ begins: begins - serverAhead, ends: ends - serverAhead })) : [];
  /** The night it is, or the next one. */
  const night = nights.find(({ ends }) => ends > now) ?? { begins: Infinity, ends: Infinity };
  const until = (...times: number[]) => {
    const next = Math.min(...times.filter((time) => time > now));
    return next === Infinity ? {} : { lookAgainIn: next - now };
  };
  if (hidden) return { shows: "calendar", ...until(night.ends) };

  const idleSince = Math.max(Math.min(lastTouch, now), ...nights.map(({ ends }) => ends).filter((ends) => ends <= now));
  const startsAt = whenIdle === "dark" ? Infinity : idleSince + screensaverAfterMinutes * minute;
  // Inside the night none starts, and one that started before it ends as it begins.
  const screensaverAt = startsAt < night.begins ? startsAt : Infinity;
  const darkAtNight = screensaverAt < Infinity ? night.begins : Math.max(night.begins, idleSince + nightDarkAfter);
  const darkAt = Math.min(whenIdle === "screensaver" ? Infinity : idleSince + darkAfterMinutes * minute, darkAtNight);
  if (darkAt <= now) return { shows: "dark", ...until(night.ends) };
  return { shows: screensaverAt <= now ? "screensaver" : "calendar", ...until(screensaverAt, darkAt, night.ends) };
}

/** Whether it is within the display's night hours, by the server's clock. */
export function isNight({ nightHours }: Pick<IdleSettings, "nightHours">, now: number) {
  return nightHours !== undefined && nightsAround(now, nightHours).some(({ begins, ends }) => begins <= now && now < ends);
}

/** Whether a night of the display ended after one time and by another, both by the server's clock. */
export function nightEnded({ nightHours }: IdleSettings, after: number, by: number) {
  return nightHours !== undefined && nightsAround(by, nightHours).some(({ ends }) => after < ends && ends <= by);
}

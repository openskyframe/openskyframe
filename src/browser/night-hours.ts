// When a wall display's night hours (#367) begin and end: clock times in the household's timezone turned into instants.
// Browser source (ADR-0013). Calculation alone: it reads no clock. Part of the idle module (idle-display.ts).
import type { NightHours } from "./idle-settings.ts";

export type Night = { begins: number; ends: number };

const nightDay = 24 * 60 * 60_000;

/** What reads the clock of the timezone that was asked for last. Making it takes hundreds of times as long as reading with it. */
let zone: { timezone: string; format: Intl.DateTimeFormat } | undefined;

/** The date and time that a timezone's clock shows at an instant, as the milliseconds a UTC clock showing the same would count. */
function wallClockAt(instant: number, timezone: string) {
  if (zone?.timezone !== timezone) {
    zone = {
      timezone,
      format: new Intl.DateTimeFormat("sv-SE", {
        timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
      }),
    };
  }
  const part = Object.fromEntries(zone.format.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second) + ((instant % 1000) + 1000) % 1000;
}

/**
 * The first instant at which the clock shows this date and time, or a later one where it skips over that. A time that is
 * shown twice as the clocks go back is taken as it is shown first.
 */
function firstShown(wallClock: number, timezone: string) {
  const shownWith = [-nightDay, nightDay].map((away) => wallClock - (wallClockAt(wallClock + away, timezone) - (wallClock + away)));
  // Before the earlier of the two the clock shows less, whichever way it changes, and at the later one at least this much.
  let [before, reached] = [Math.min(...shownWith), Math.max(...shownWith)];
  if (wallClockAt(before, timezone) >= wallClock) return before;
  while (reached - before > 1) {
    const middle = Math.floor((before + reached) / 2);
    if (wallClockAt(middle, timezone) >= wallClock) reached = middle;
    else before = middle;
  }
  return reached;
}

/**
 * The nights around an instant, in order: the one that ended last, the one it is in or the next one, and more on either
 * side. None where the browser does not know the timezone. A start and an end that the clocks skip together leave no night
 * on that date.
 */
export function nightsAround(instant: number, { from, to, timezone }: NightHours): Night[] {
  const timeOf = (time: string) => (Number(time.slice(0, 2)) * 60 + Number(time.slice(3))) * 60_000;
  try {
    const date = Math.floor(wallClockAt(instant, timezone) / nightDay) * nightDay;
    return [-2, -1, 0, 1, 2].map((days) => {
      const evening = date + days * nightDay;
      return {
        begins: firstShown(evening + timeOf(from), timezone),
        ends: firstShown(evening + timeOf(to) + (to < from ? nightDay : 0), timezone),
      };
    }).filter(({ begins, ends }) => begins < ends);
  } catch {
    return [];
  }
}

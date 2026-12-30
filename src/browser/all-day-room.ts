// How the all-day events of a day or a week share the height with its hours (#473). They stay in place above the hours
// while they take at most half of it, and scroll away with the hours when they would take more, so that the hours
// always have half of it or can be given all of it. Also where such a view is scrolled to as it opens.
// Browser source (ADR-0013). Calculation alone: the browser adapters (wall-connection-browser.ts) measure the page.

/** Heights in px: what the all-day events take, and what they and the hours share, under the view's dates and clear of the navigation bar. */
export type AllDayRoom = { allDay: number; shared: number };

/**
 * Whether the all-day events scroll away with the hours. Neither height depends on the answer, so the view never
 * changes back and forth where the two are close.
 */
export function allDayScrollsAway({ allDay, shared }: AllDayRoom) {
  return allDay > shared / 2;
}

/**
 * How far a view is scrolled as it opens. While the all-day events stay in place it opens at its first hour. When they
 * scroll away it opens with the hours in half of the height, the last of the all-day events in sight above them, or
 * further on where the current hour would lie below that: `currentHourFoot` is how far that hour's foot lies under
 * the top of all that scrolls, on a view that shows it.
 */
export function openingPlace(room: AllDayRoom, currentHourFoot?: number) {
  if (!allDayScrollsAway(room)) return 0;
  return Math.max(room.allDay - room.shared / 2, (currentHourFoot ?? 0) - room.shared);
}

/** The household date and the clock hour, 0 to 23, at an instant. Undefined where the browser knows no such timezone. */
export function householdHour(instant: number, householdTimezone: string): { date: string; hour: number } | undefined {
  try {
    const written = new Intl.DateTimeFormat("sv-SE", {
      timeZone: householdTimezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
    }).format(instant);
    return { date: written.slice(0, 10), hour: Number(written.slice(11, 13)) };
  } catch {
    return undefined;
  }
}

// The clock widget's browser behaviour: it shows the time and the date in the household timezone, following the
// server's clock. The difference between the server's clock and the wall display's is learned at the page's refresh
// and applied to the wall display's clock, so a wall display whose own clock is wrong still shows the right time.
// The server writes the date and no time: without the script, the page shows the date and never a stopped clock.
// Browser source (ADR-0013). Node tests import it; the server writes the date with `householdClockReading` too.

/** What writes the time and the dates of the timezone that was asked for last. Making it takes hundreds of times as long as writing with it. */
let formats: { householdTimezone: string; time: Intl.DateTimeFormat; date: Intl.DateTimeFormat; isoDate: Intl.DateTimeFormat } | undefined;

/** What the clock shows at an instant: the household's time, as the month view writes times, and its date. */
export function householdClockReading(instant: number, householdTimezone: string) {
  if (formats?.householdTimezone !== householdTimezone) {
    formats = {
      householdTimezone,
      time: new Intl.DateTimeFormat("en-US", { timeZone: householdTimezone, hour: "numeric", minute: "2-digit" }),
      date: new Intl.DateTimeFormat("en-US", { timeZone: householdTimezone, weekday: "long", month: "long", day: "numeric" }),
      isoDate: new Intl.DateTimeFormat("sv-SE", { timeZone: householdTimezone, year: "numeric", month: "2-digit", day: "2-digit" }),
    };
  }
  return { time: formats.time.format(instant), date: formats.date.format(instant), isoDate: formats.isoDate.format(instant) };
}

/**
 * The clock at a display time: the server's time at the refresh, moved on by as much as the display's clock has moved
 * since the display time at that refresh. Also how long until the next minute begins, when the clock next changes.
 */
export function serverClockAt(serverTime: number, displayTimeAtRefresh: number, displayTime: number, householdTimezone: string) {
  const instant = serverTime + (displayTime - displayTimeAtRefresh);
  const minute = 60 * 1000;
  return { ...householdClockReading(instant, householdTimezone), untilNextMinute: minute - (((instant % minute) + minute) % minute) };
}

type ClockText = { textContent: string | null; hidden: boolean };
type ClockDate = { textContent: string | null; dateTime: string };

/**
 * Runs one clock: shows its time and date now, and again as each minute begins. The server's time at the refresh is
 * what the page was rendered with, and the display's time at the refresh is the display's clock when the script began.
 */
export function runWallClock({ time, date, householdTimezone, serverTime, displayTimeAtRefresh, displayTime, later }: {
  time: ClockText;
  date: ClockDate | null;
  householdTimezone: string;
  serverTime: number;
  displayTimeAtRefresh: number;
  displayTime: () => number;
  later: (action: () => void, delay: number) => void;
}) {
  function show() {
    const reading = serverClockAt(serverTime, displayTimeAtRefresh, displayTime(), householdTimezone);
    time.textContent = reading.time;
    time.hidden = false;
    if (date) {
      date.textContent = reading.date;
      date.dateTime = reading.isoDate;
    }
    later(show, reading.untilNextMinute);
  }
  show();
}

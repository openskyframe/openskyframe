// The time a screensaver is told, read from what the wall page states: the server's clock and the household timezone.
// A page that does not state both gives no time and no date, since another timezone's would look right and be wrong.
// Browser source (ADR-0013). Calculation alone.
import { serverClockAt } from "./wall-clock.ts";
import type { ScreensaverNow } from "./screensaver.ts";

/** The household's time at a time of the display's clock, and how long until the next minute begins. */
export function screensaverNow({ householdTimezone, serverTime, displayTimeAtRefresh, displayTime }: {
  householdTimezone: string | undefined;
  /** The server's clock as it rendered the page. */
  serverTime: number | undefined;
  displayTimeAtRefresh: number;
  displayTime: number;
}): { now: ScreensaverNow; untilNextMinute: number } {
  const instant = (serverTime ?? displayTimeAtRefresh) + displayTime - displayTimeAtRefresh;
  if (householdTimezone && serverTime !== undefined) {
    try {
      const { time, date, untilNextMinute } = serverClockAt(serverTime, displayTimeAtRefresh, displayTime, householdTimezone);
      return { now: { instant, time, date }, untilNextMinute };
    } catch {
      // The browser knows no such timezone.
    }
  }
  return { now: { instant, time: "", date: "" }, untilNextMinute: 60_000 };
}

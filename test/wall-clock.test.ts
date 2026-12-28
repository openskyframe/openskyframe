// The clock widget's browser behaviour at its own interface: a server time, the display's time at that refresh and
// a later display time in, the time shown out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runWallClock, serverClockAt } from "../src/browser/wall-clock.ts";

const chicago = "America/Chicago";
// A wall display whose own clock is a long way out: it reads a day and some hours behind the server.
const displayAtRefresh = Date.UTC(2027, 0, 1, 3, 17, 42);
const minute = 60 * 1000;

/** Intl writes a narrow no-break space before AM and PM; it is a plain space here. */
const shown = (reading: { time: string; date: string }) => ({ time: reading.time.replace(/\s/g, " "), date: reading.date });

test("the clock gives the time in the household timezone, corrected by the difference between the server's clock and the display's", () => {
  const server = Date.UTC(2027, 5, 10, 17, 5, 30);

  assert.deepEqual(shown(serverClockAt(server, displayAtRefresh, displayAtRefresh, chicago)), { time: "12:05 PM", date: "Thursday, June 10" });
  assert.deepEqual(shown(serverClockAt(server, displayAtRefresh, displayAtRefresh + 40 * minute, chicago)), { time: "12:45 PM", date: "Thursday, June 10" });
  // A household elsewhere has its own time, right after, and so has the first one again.
  assert.deepEqual(shown(serverClockAt(server, displayAtRefresh, displayAtRefresh, "Asia/Tokyo")), { time: "2:05 AM", date: "Friday, June 11" });
  assert.deepEqual(shown(serverClockAt(server, displayAtRefresh, displayAtRefresh, chicago)), { time: "12:05 PM", date: "Thursday, June 10" });
});

test("the clock moves to the next household date across a household midnight", () => {
  // 23:59:30 on June 9 in Chicago.
  const server = Date.UTC(2027, 5, 10, 4, 59, 30);

  assert.deepEqual(shown(serverClockAt(server, displayAtRefresh, displayAtRefresh, chicago)), { time: "11:59 PM", date: "Wednesday, June 9" });
  const after = serverClockAt(server, displayAtRefresh, displayAtRefresh + 45 * 1000, chicago);
  assert.deepEqual(shown(after), { time: "12:00 AM", date: "Thursday, June 10" });
  assert.equal(after.isoDate, "2027-06-10");
});

test("the clock follows the household's clock change: two minutes after 1:59 AM on the day the clocks go forward is 3:01 AM", () => {
  // 1:59 AM central standard time on March 14, 2027, a minute before the clocks go forward.
  const server = Date.UTC(2027, 2, 14, 7, 59);

  assert.equal(shown(serverClockAt(server, displayAtRefresh, displayAtRefresh, chicago)).time, "1:59 AM");
  assert.equal(shown(serverClockAt(server, displayAtRefresh, displayAtRefresh + 2 * minute, chicago)).time, "3:01 AM");
});

test("the clock follows the household's clock change back: an hour after 1:30 AM on the day the clocks go back is 1:30 AM again", () => {
  // 1:30 AM central daylight time on November 7, 2027.
  const server = Date.UTC(2027, 10, 7, 6, 30);

  assert.equal(shown(serverClockAt(server, displayAtRefresh, displayAtRefresh, chicago)).time, "1:30 AM");
  assert.equal(shown(serverClockAt(server, displayAtRefresh, displayAtRefresh + 60 * minute, chicago)).time, "1:30 AM");
  assert.equal(shown(serverClockAt(server, displayAtRefresh, displayAtRefresh + 90 * minute, chicago)).time, "2:00 AM");
});

test("a running clock shows its time, which was hidden, at once and again as each minute begins", () => {
  const time = { textContent: null as string | null, hidden: true };
  const date = { textContent: "Thursday, June 10", dateTime: "2027-06-10" };
  const waits: number[] = [];
  let next: (() => void) | undefined;
  let displayTime = displayAtRefresh + 1000;

  runWallClock({
    time, date, householdTimezone: chicago, serverTime: Date.UTC(2027, 5, 10, 4, 59, 15), displayTimeAtRefresh: displayAtRefresh,
    displayTime: () => displayTime,
    later: (action, delay) => { next = action; waits.push(delay); },
  });

  assert.equal(time.hidden, false);
  assert.equal(time.textContent?.replace(/\s/g, " "), "11:59 PM");
  assert.deepEqual(waits, [44 * 1000]);
  displayTime += 44 * 1000;
  next?.();
  assert.equal(time.textContent?.replace(/\s/g, " "), "12:00 AM");
  assert.deepEqual(date, { textContent: "Thursday, June 10", dateTime: "2027-06-10" });
  assert.deepEqual(waits, [44 * 1000, minute]);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { idleShows } from "../src/browser/idle-timing.ts";

const minute = 60_000;
const noon = Date.UTC(2027, 5, 10, 17);

const cases = [
  { when: "touched just now", idle: 0, expected: { shows: "calendar", lookAgainIn: 10 * minute } },
  { when: "touched four minutes ago", idle: 4 * minute, expected: { shows: "calendar", lookAgainIn: 6 * minute } },
  { when: "one millisecond before ten idle minutes", idle: 10 * minute - 1, expected: { shows: "calendar", lookAgainIn: 1 } },
  { when: "at ten idle minutes", idle: 10 * minute, expected: { shows: "screensaver" } },
  { when: "a day after the last touch", idle: 24 * 60 * minute, expected: { shows: "screensaver" } },
  { when: "a last touch one millisecond later than the clock", idle: -1, expected: { shows: "calendar", lookAgainIn: 10 * minute } },
  { when: "a last touch an hour later than the clock, which was set back", idle: -60 * minute, expected: { shows: "calendar", lookAgainIn: 10 * minute } },
  { when: "a hidden page before ten idle minutes", idle: 4 * minute, hidden: true, expected: { shows: "calendar" } },
  { when: "a hidden page long after ten idle minutes", idle: 60 * minute, hidden: true, expected: { shows: "calendar" } },
];

for (const { when, idle, hidden = false, expected } of cases) {
  test(`what an idle wall display shows, and when it looks again: ${when}`, () => {
    assert.deepEqual(idleShows({ now: noon, lastTouch: noon - idle, hidden }), expected);
  });
}

import assert from "node:assert/strict";
import { test } from "node:test";
import { idleShows } from "../src/browser/idle-timing.ts";

const minute = 60_000;
const noon = Date.UTC(2027, 5, 10, 17);

const cases = [
  { when: "touched just now", idle: 0, expected: { shows: "calendar", lookAgainIn: 10 * minute } },
  { when: "touched four minutes ago", idle: 4 * minute, expected: { shows: "calendar", lookAgainIn: 6 * minute } },
  { when: "one millisecond before ten idle minutes", idle: 10 * minute - 1, expected: { shows: "calendar", lookAgainIn: 1 } },
  { when: "at ten idle minutes, with dark still counted from the last touch", idle: 10 * minute, expected: { shows: "screensaver", lookAgainIn: 350 * minute } },
  { when: "one millisecond before 360 idle minutes", idle: 360 * minute - 1, expected: { shows: "screensaver", lookAgainIn: 1 } },
  { when: "at 360 idle minutes", idle: 360 * minute, expected: { shows: "dark" } },
  { when: "360 minutes after a screensaver started", idle: 370 * minute, expected: { shows: "dark" } },
  { when: "a week after the last touch", idle: 7 * 24 * 60 * minute, expected: { shows: "dark" } },
  { when: "a last touch one millisecond later than the clock", idle: -1, expected: { shows: "calendar", lookAgainIn: 10 * minute } },
  { when: "a last touch seven hours later than the clock, which was set back", idle: -420 * minute, expected: { shows: "calendar", lookAgainIn: 10 * minute } },
  { when: "a hidden page before ten idle minutes", idle: 4 * minute, hidden: true, expected: { shows: "calendar" } },
  { when: "a hidden page after ten idle minutes", idle: 60 * minute, hidden: true, expected: { shows: "calendar" } },
  { when: "a hidden page after 360 idle minutes", idle: 400 * minute, hidden: true, expected: { shows: "calendar" } },
];

for (const { when, idle, hidden = false, expected } of cases) {
  test(`what an idle wall display shows, and when it looks again: ${when}`, () => {
    assert.deepEqual(idleShows({ now: noon, lastTouch: noon - idle, hidden }), expected);
  });
}

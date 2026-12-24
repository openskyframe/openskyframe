// The time a screensaver is told: the household's, by the server's clock, or none at all when the page does not name the
// household timezone. Another timezone's time would be wrong and look right.
import assert from "node:assert/strict";
import { test } from "node:test";
import { screensaverNow } from "../src/browser/screensaver-now.ts";

/** 2:19:30 PM on Thursday, June 10 in Chicago, which is Friday morning in Tokyo. */
const rendered = Date.UTC(2027, 5, 10, 19, 19, 30);
const hour = 60 * 60 * 1000;

for (const [name, householdTimezone, serverTime, expected] of [
  ["the household timezone", "America/Chicago", rendered, { time: "2:20 PM", date: "Thursday, June 10" }],
  ["another household's", "Asia/Tokyo", rendered, { time: "4:20 AM", date: "Friday, June 11" }],
  ["no timezone", undefined, rendered, { time: "", date: "" }],
  ["an empty one", "", rendered, { time: "", date: "" }],
  ["one that does not exist", "America/Springfield", rendered, { time: "", date: "" }],
  ["no time of the server's", "America/Chicago", undefined, { time: "", date: "" }],
] as const) {
  test(`a page that states ${name} gives a screensaver ${expected.time ? `${expected.time} on ${expected.date}` : "no time and no date"}`, () => {
    // The display's own clock is hours out, and 45 seconds have passed.
    const { now, untilNextMinute } = screensaverNow({ householdTimezone, serverTime, displayTimeAtRefresh: rendered - 7 * hour, displayTime: rendered - 7 * hour + 45_000 });
    assert.deepEqual({ time: now.time, date: now.date }, expected);
    assert.ok(untilNextMinute > 0 && untilNextMinute <= 60_000);
    if (expected.time) assert.equal(untilNextMinute, 45_000);
  });
}

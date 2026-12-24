import assert from "node:assert/strict";
import { test } from "node:test";
import { eventInProgressAt } from "./browser/walk-event-hours.ts";

// The walk's household is in America/Chicago, six hours behind UTC in December and five in March from the 14th.
const rows: { name: string; instant: string; expected: ReturnType<typeof eventInProgressAt> }[] = [
  { name: "at noon, an hour either side", instant: "2026-12-24T18:00:00.000Z",
    expected: { startsAt: "2026-12-24T17:00:00.000Z", endsAt: "2026-12-24T19:00:00.000Z" } },
  { name: "within an hour of midnight, shifted earlier to end at midnight", instant: "2026-12-25T05:30:00.000Z",
    expected: { startsAt: "2026-12-25T04:00:00.000Z", endsAt: "2026-12-25T06:00:00.000Z" } },
  { name: "within an hour after midnight, starting at midnight", instant: "2026-12-24T06:20:00.000Z",
    expected: { startsAt: "2026-12-24T06:00:00.000Z", endsAt: "2026-12-24T07:20:00.000Z" } },
  { name: "within two minutes of midnight, not before midnight, so that the event is not over while the walk measures it",
    instant: "2026-12-25T05:59:00.000Z", expected: { notBefore: "2026-12-25T06:00:00.000Z" } },
  { name: "on the evening before the clocks go forward, ending at a midnight still six hours behind UTC", instant: "2027-03-14T05:45:00.000Z",
    expected: { startsAt: "2027-03-14T04:00:00.000Z", endsAt: "2027-03-14T06:00:00.000Z" } },
];

for (const { name, instant, expected } of rows) {
  test(`the walk's event for the widget profile labels is in progress and inside the household's date: ${name}`, () => {
    assert.deepEqual(eventInProgressAt(Date.parse(instant), "America/Chicago"), expected);
  });
}

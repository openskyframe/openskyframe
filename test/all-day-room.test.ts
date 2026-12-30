import assert from "node:assert/strict";
import { test } from "node:test";
import { allDayScrollsAway, householdHour, openingPlace } from "../src/browser/all-day-room.ts";

test("the all-day events scroll away with the hours only when they take more than half of the height the two share", () => {
  for (const [allDay, shared, scrolls] of [[0, 800, false], [399, 800, false], [400, 800, false], [400.5, 800, true], [900, 800, true]] as const) {
    assert.equal(allDayScrollsAway({ allDay, shared }), scrolls, `${allDay} of ${shared} px`);
  }
});

test("a view opens at its first hour while its all-day events stay in place, and otherwise with the hours in half of the height, or as much further on as brings the current hour into sight", () => {
  for (const [says, room, currentHourFoot, place] of [
    ["the all-day events stay, whatever the hour", { allDay: 300, shared: 800 }, 1500, 0],
    ["they scroll away, on another date", { allDay: 600, shared: 800 }, undefined, 200],
    ["the current hour is in the hours' half", { allDay: 600, shared: 800 }, 1000, 200],
    ["the current hour lies just below it", { allDay: 600, shared: 800 }, 1001, 201],
    ["the current hour is the last", { allDay: 600, shared: 800 }, 1496, 696],
  ] as const) assert.equal(openingPlace(room, currentHourFoot), place, says);
});

test("the household date and clock hour at an instant are the household timezone's, at midnight and across a clock change too", () => {
  for (const [instant, timezone, date, hour] of [
    ["2027-06-23T05:00:00.000Z", "America/Chicago", "2027-06-23", 0],
    ["2027-06-23T04:59:59.000Z", "America/Chicago", "2027-06-22", 23],
    ["2027-03-14T08:00:00.000Z", "America/Chicago", "2027-03-14", 3],
    ["2027-06-23T18:45:00.000Z", "Asia/Kolkata", "2027-06-24", 0],
  ] as const) assert.deepEqual(householdHour(Date.parse(instant), timezone), { date, hour }, `${instant} in ${timezone}`);
  assert.equal(householdHour(0, "Nowhere/Known"), undefined);
});

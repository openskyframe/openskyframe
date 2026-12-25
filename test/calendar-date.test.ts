import assert from "node:assert/strict";
import { test } from "node:test";
import { dateOf, dayOf, placedDays, type DatePattern } from "../src/calendar-date.ts";

interface PlacementRow {
  name: string;
  pattern: DatePattern;
  firstDate: string;
  range: [from: string, to: string];
  placed: string[];
}

function june(...days: number[]) {
  return days.map((dayOfMonth) => `2027-06-${String(dayOfMonth).padStart(2, "0")}`);
}

const everyDay: DatePattern = { frequency: "daily", weekdays: [] };

function weekly(...weekdays: DatePattern["weekdays"]): DatePattern {
  return { frequency: "weekly", weekdays };
}

// June 2, 2027 is a Wednesday and June 7, 2027 a Monday.
const placementRows: PlacementRow[] = [
  { name: "every day", pattern: everyDay, firstDate: "2027-06-07", range: ["2027-06-07", "2027-06-10"], placed: june(7, 8, 9, 10) },
  {
    name: "every week on one selected weekday", pattern: weekly("wednesday"), firstDate: "2027-06-02",
    range: ["2027-06-01", "2027-06-30"], placed: june(2, 9, 16, 23, 30),
  },
  {
    name: "every week on several selected weekdays", pattern: weekly("monday", "wednesday", "friday"), firstDate: "2027-06-07",
    range: ["2027-06-07", "2027-06-20"], placed: june(7, 9, 11, 14, 16, 18),
  },
  {
    name: "a first date that is not a selected weekday is not placed", pattern: weekly("wednesday"), firstDate: "2027-06-07",
    range: ["2027-06-07", "2027-06-20"], placed: june(9, 16),
  },
  {
    name: "a weekly pattern with the selected weekdays alone does not place the first date's weekday",
    pattern: weekly("wednesday", "friday"), firstDate: "2027-06-07", range: ["2027-06-01", "2027-06-30"],
    placed: june(9, 11, 16, 18, 23, 25, 30),
  },
  {
    name: "every day, in a range that begins before the first date", pattern: everyDay, firstDate: "2027-06-10",
    range: ["2027-06-01", "2027-06-12"], placed: june(10, 11, 12),
  },
  {
    name: "every week, in a range that begins before the first date", pattern: weekly("monday"), firstDate: "2027-06-14",
    range: ["2027-06-01", "2027-06-30"], placed: june(14, 21, 28),
  },
  {
    name: "a range that ends before the first date places nothing", pattern: everyDay, firstDate: "2027-06-10",
    range: ["2027-06-01", "2027-06-09"], placed: [],
  },
  { name: "a range of a single date the pattern falls on", pattern: weekly("wednesday"), firstDate: "2027-06-02", range: ["2027-06-16", "2027-06-16"], placed: june(16) },
  { name: "a range of a single date the pattern does not fall on", pattern: weekly("wednesday"), firstDate: "2027-06-02", range: ["2027-06-17", "2027-06-17"], placed: [] },
  { name: "every day, in a range of a single date", pattern: everyDay, firstDate: "2027-06-02", range: ["2027-06-17", "2027-06-17"], placed: june(17) },
  {
    name: "every day, in a range across a year boundary", pattern: everyDay, firstDate: "2027-12-01",
    range: ["2027-12-30", "2028-01-02"], placed: ["2027-12-30", "2027-12-31", "2028-01-01", "2028-01-02"],
  },
  {
    name: "every week, in a range across a year boundary", pattern: weekly("friday"), firstDate: "2027-12-03",
    range: ["2027-12-20", "2028-01-10"], placed: ["2027-12-24", "2027-12-31", "2028-01-07"],
  },
  {
    name: "every month on the first date's day of the month, skipping a month without it", pattern: { frequency: "monthly", weekdays: [] },
    firstDate: "2027-01-31", range: ["2027-01-01", "2027-05-31"], placed: ["2027-01-31", "2027-03-31", "2027-05-31"],
  },
  {
    name: "every year on the first date's month and day, skipping a year without it", pattern: { frequency: "yearly", weekdays: [] },
    firstDate: "2028-02-29", range: ["2028-01-01", "2032-12-31"], placed: ["2028-02-29", "2032-02-29"],
  },
];

for (const row of placementRows) {
  test(`dates placed by a pattern: ${row.name}`, () => {
    const [from, to] = row.range;
    const placed = [...placedDays(row.pattern, dayOf(row.firstDate), { from: dayOf(from), to: dayOf(to) })].map(dateOf);
    assert.deepEqual(placed, row.placed);
  });
}

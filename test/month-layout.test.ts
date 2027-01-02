// How many entries each date of a painted month draws, against what #399 measured on the page itself in Firefox.
import assert from "node:assert/strict";
import { test } from "node:test";
import { besideFigures, entriesFrom, monthLayout, monthSizes, moreBesideNumberFrom, numberHeight, type MonthRoom } from "../src/browser/month-layout.ts";
import { sizes } from "../src/design-tokens.ts";

test("the sizes are those of the design tokens, which a browser's script does not carry", () => {
  assert.deepEqual([monthSizes.touch, moreBesideNumberFrom], [sizes.touch, sizes.monthMoreBesideNumber]);
  for (const space of [monthSizes.padding, monthSizes.gap]) assert.ok((sizes.space as readonly number[]).includes(space));
});

/** A date of each count of entries on a month of so many weeks. */
const drawnOf = (counts: number[], weeks: number, room: MonthRoom) => monthLayout(counts.map((entries) => ({ entries, more: 0 })), weeks, room)?.dates;
/** The room under the weekday headings of the wall display's month with its default right region, wide and upright. */
const wide: MonthRoom = { width: 1576, weeks: 806, rem: 18 };
const upright: MonthRoom = { width: 1032, weeks: 1502.02, rem: 18 };

for (const [name, room, most] of [
  ["wide, where \"+N more\" stands beside the date's number", wide, { 4: 2, 5: 1, 6: 1 }],
  ["upright, where \"+N more\" stands under it", upright, { 4: 4, 5: 3, 6: 2 }],
] as const) {
  test(`on a wall display that is ${name}, a crowded date draws as many entries as the page does, in a month of four, five and six weeks`, () => {
    for (const [weeks, entries] of Object.entries(most)) {
      assert.deepEqual(drawnOf([12], Number(weeks), room), [{ entries, more: 12 - entries }], `${weeks} weeks`);
    }
  });
}

test("each week has the same share of the room, and a date that its week holds draws all it has and no \"+N more\"", () => {
  const month = monthLayout([{ entries: 0, more: 0 }, { entries: 3, more: 0 }, { entries: 4, more: 0 }, { entries: 5, more: 0 }], 5, upright);
  assert.equal(month?.week, 300.4);
  // Four entries are 268 px tall with the number, and three with "+N more" as tall; five are 320 px.
  assert.deepEqual(month?.dates, [{ entries: 0, more: 0 }, { entries: 3, more: 0 }, { entries: 4, more: 0 }, { entries: 3, more: 2 }]);
});

test("a date's number is a touch area tall until its figures' line outgrows that, and then has more room beside them and its first line lower", () => {
  for (const rem of [18, 27]) assert.deepEqual([numberHeight(rem), entriesFrom({ rem })], [48, 60]);
  assert.deepEqual([besideFigures(18), besideFigures(36)], [8, 13.5]);
  assert.equal(numberHeight(36), sizes.type.numeral * 36);
  assert.deepEqual([numberHeight(36), entriesFrom({ rem: 36 })], [63, 75]);
});

test("a date that counted some already counts those that it cannot draw with them", () => {
  assert.deepEqual(monthLayout([{ entries: 3, more: 2 }], 5, wide)?.dates, [{ entries: 1, more: 4 }]);
});

test("with larger text a date draws no more than what the page has measured leaves room for: its number's row and its \"+N more\" are taller", () => {
  // At twice the text size: 1032 px of calendar, in 5 weeks of 260 px. The number's row ends 67.4 px down, and "+4 more" takes two lines.
  const enlarged: MonthRoom = { width: 1032, weeks: 1300, rem: 36 };
  assert.deepEqual(monthLayout([{ entries: 6, more: 0 }], 5, enlarged)?.dates, [{ entries: 2, more: 4 }]);
  assert.deepEqual(monthLayout([{ entries: 6, more: 0 }], 5, { ...enlarged, entries: 67.4, more: 95.6 })?.dates, [{ entries: 1, more: 5 }]);
});

test("where a week cannot hold a date's number and its \"+N more\" there is no such layout", () => {
  // Under the number it takes 116 px, and beside it no more than the number.
  assert.equal(monthLayout([{ entries: 9, more: 0 }], 5, { ...upright, weeks: 5 * 115 }), undefined);
  assert.deepEqual(monthLayout([{ entries: 9, more: 0 }], 5, { ...upright, weeks: 5 * 117 })?.dates, [{ entries: 0, more: 9 }]);
  assert.deepEqual(monthLayout([{ entries: 9, more: 0 }], 5, { ...wide, weeks: 5 * 70 })?.dates, [{ entries: 0, more: 9 }]);
});

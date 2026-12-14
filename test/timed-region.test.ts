// Table tests of the arrangement of a household date's blocks in the timed region (#131): each part's drawn extent
// in steps of a quarter of an hour, the columns of blocks that overlap, the "N more" entry of a group that needs more
// columns than may be drawn, and the hours the region shows.
import assert from "node:assert/strict";
import { test } from "node:test";
import { arrangedBlocks, drawnExtent, hoursShown } from "../src/timed-region.ts";

/** A clock time in minutes from midnight, written as the household reads it. */
function at(time: string) {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

function part(start: string, end: string) {
  return { start: at(start), end: at(end) };
}

const drawnRows: { name: string; part: { start: number; end: number }; extent: { start: number; end: number } }[] = [
  { name: "a part on the steps is drawn on them", part: part("9:00", "11:00"), extent: { start: 36, end: 44 } },
  { name: "a start between steps is drawn at the step before it, and an end at the step after it", part: part("9:10", "10:50"), extent: { start: 36, end: 44 } },
  { name: "a part shorter than an hour is drawn one hour tall", part: part("9:10", "9:50"), extent: { start: 36, end: 40 } },
  { name: "a part from the first to the second 1:30 of the hour the clocks show twice is drawn one hour tall", part: part("1:30", "1:30"), extent: { start: 6, end: 10 } },
  { name: "a part over the hour the clocks skip is drawn through it", part: part("1:30", "3:30"), extent: { start: 6, end: 14 } },
  { name: "a part too near midnight to be one hour tall ends at midnight", part: part("23:40", "24:00"), extent: { start: 92, end: 96 } },
  { name: "a part continuing from the day before starts at midnight", part: part("0:00", "2:00"), extent: { start: 0, end: 8 } },
];

for (const row of drawnRows) {
  test(`the drawn extent of a part: ${row.name}`, () => {
    assert.deepEqual(drawnExtent(row.part), row.extent);
  });
}

type Row = { name: string; parts: { start: number; end: number }[]; mostColumns?: number; arranged: object[] };

const arrangementRows: Row[] = [
  {
    name: "two blocks that do not touch are each in one column",
    parts: [part("9:00", "10:00"), part("13:00", "14:00")],
    arranged: [{ part: 0, start: 36, end: 40, column: 0, columns: 1 }, { part: 1, start: 52, end: 56, column: 0, columns: 1 }],
  },
  {
    name: "a block that starts as another ends does not overlap it",
    parts: [part("9:00", "10:00"), part("10:00", "11:00")],
    arranged: [{ part: 0, start: 36, end: 40, column: 0, columns: 1 }, { part: 1, start: 40, end: 44, column: 0, columns: 1 }],
  },
  {
    name: "two blocks that overlap are side by side, each half the width",
    parts: [part("9:00", "11:00"), part("10:00", "12:00")],
    arranged: [{ part: 0, start: 36, end: 44, column: 0, columns: 2 }, { part: 1, start: 40, end: 48, column: 1, columns: 2 }],
  },
  {
    name: "three blocks that chain without all overlapping are one group of two columns, the third taking the first column again",
    parts: [part("9:00", "11:00"), part("10:00", "12:00"), part("11:00", "13:00")],
    arranged: [
      { part: 0, start: 36, end: 44, column: 0, columns: 2 },
      { part: 1, start: 40, end: 48, column: 1, columns: 2 },
      { part: 2, start: 44, end: 52, column: 0, columns: 2 },
    ],
  },
  {
    name: "a short block is given the minimum extent, and so sits beside the block that follows it",
    parts: [part("9:00", "9:10"), part("9:30", "10:30")],
    arranged: [{ part: 0, start: 36, end: 40, column: 0, columns: 2 }, { part: 1, start: 38, end: 42, column: 1, columns: 2 }],
  },
  {
    name: "of two blocks with the same start the longer comes first, whatever the order they were given in",
    parts: [part("9:00", "10:00"), part("9:00", "12:00")],
    arranged: [{ part: 1, start: 36, end: 48, column: 0, columns: 2 }, { part: 0, start: 36, end: 40, column: 1, columns: 2 }],
  },
  {
    name: "blocks are taken in order of start whatever order they were given in, and two of the same extent in that order",
    parts: [part("11:00", "12:00"), part("9:00", "10:00"), part("9:00", "10:00")],
    arranged: [
      { part: 1, start: 36, end: 40, column: 0, columns: 2 },
      { part: 2, start: 36, end: 40, column: 1, columns: 2 },
      { part: 0, start: 44, end: 48, column: 0, columns: 1 },
    ],
  },
  {
    name: "with a limit of six, eight overlapping blocks give five drawn blocks and one \"N more\" entry counting three, spanning the group's extent",
    parts: Array.from({ length: 8 }, (_, index) => part(`${9 + index}:00`, "18:00")),
    mostColumns: 6,
    arranged: [
      ...Array.from({ length: 5 }, (_, index) => ({ part: index, start: 36 + 4 * index, end: 72, column: index, columns: 6 })),
      { more: 3, start: 36, end: 72, column: 5, columns: 6 },
    ],
  },
  {
    name: "with a limit of six, six overlapping blocks are all drawn",
    parts: Array.from({ length: 6 }, () => part("9:00", "10:00")),
    mostColumns: 6,
    arranged: Array.from({ length: 6 }, (_, index) => ({ part: index, start: 36, end: 40, column: index, columns: 6 })),
  },
  {
    name: "with a limit of two, a group that needs three columns keeps its first and gives its second to \"N more\"; a later group is drawn whole",
    parts: [part("9:00", "11:00"), part("9:30", "11:00"), part("10:00", "11:00"), part("14:00", "15:00")],
    mostColumns: 2,
    arranged: [
      { part: 0, start: 36, end: 44, column: 0, columns: 2 },
      { more: 2, start: 36, end: 44, column: 1, columns: 2 },
      { part: 3, start: 56, end: 60, column: 0, columns: 1 },
    ],
  },
];

for (const row of arrangementRows) {
  test(`the arrangement of a date's blocks: ${row.name}`, () => {
    assert.deepEqual(arrangedBlocks(row.parts, row.mostColumns ?? 6), row.arranged);
  });
}

const hourRows: { name: string; extents: { start: number; end: number }[]; hours: { first: number; last: number } }[] = [
  { name: "a date with no block shows 7:00 to 21:00", extents: [], hours: { first: 7, last: 21 } },
  { name: "a block at 9:00 keeps 7:00 to 21:00", extents: [drawnExtent(part("9:00", "10:00"))], hours: { first: 7, last: 21 } },
  { name: "a block from 5:30 and one ending at 23:15 widen it to 5:00 and 24:00", extents: [drawnExtent(part("5:30", "6:00")), drawnExtent(part("22:00", "23:15"))], hours: { first: 5, last: 24 } },
  { name: "a block from midnight widens it to 0:00", extents: [drawnExtent(part("0:00", "1:00"))], hours: { first: 0, last: 21 } },
];

for (const row of hourRows) {
  test(`the hours the timed region shows: ${row.name}`, () => {
    assert.deepEqual(hoursShown(row.extents), row.hours);
  });
}

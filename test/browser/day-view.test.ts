import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

const minimumTarget = 48;

test("a day with four overlapping occurrences draws no two blocks over each other at 1920 x 1080, every block and control is touch sized, and tabbing visits the blocks in order of start", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t);
  // Four events on Wednesday June 23, 2027 that all overlap, stored out of their order of start (America/Chicago, UTC-5).
  const database = new DatabaseSync(join(dataDirectory, "household.sqlite3"));
  try {
    database.exec(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES
      ('2b3c4d5e-0003-4f60-8a9b-1c2d3e4f5a63', 'timed', '2027-06-23T14:45:00.000Z', '2027-06-23T15:45:00.000Z', 'Call with school', '', '', 'America/Chicago'),
      ('2b3c4d5e-0001-4f60-8a9b-1c2d3e4f5a61', 'timed', '2027-06-23T14:00:00.000Z', '2027-06-23T16:00:00.000Z', 'Swimming', '', 'Pool', 'America/Chicago'),
      ('2b3c4d5e-0004-4f60-8a9b-1c2d3e4f5a64', 'timed', '2027-06-23T15:00:00.000Z', '2027-06-23T15:10:00.000Z', 'Pick up parcel', '', '', 'America/Chicago'),
      ('2b3c4d5e-0002-4f60-8a9b-1c2d3e4f5a62', 'timed', '2027-06-23T14:30:00.000Z', '2027-06-23T16:30:00.000Z', 'Optician', '', 'Main Street', 'America/Chicago')`);
  } finally {
    database.close();
  }
  // The paired page is a live calendar view, so the day opens in a new page (see replaceWithNewPage).
  const wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.goto(origin + "/wall/calendar?view=day&date=2027-06-23");
  await wall.getByRole("heading", { name: "Wednesday, June 23, 2027" }).waitFor();

  const blocks = await wall.locator(".blocks > li").evaluateAll((items) => items.map((item) => {
    const { left, top, right, bottom } = item.getBoundingClientRect();
    return { title: item.querySelector("strong")?.textContent ?? "", left, top, right, bottom };
  }));
  assert.deepEqual(blocks.map(({ title }) => title), ["Swimming", "Optician", "Call with school", "Pick up parcel"]);
  for (const [index, one] of blocks.entries()) {
    assert.ok(one.right - one.left >= minimumTarget && one.bottom - one.top >= minimumTarget, `${one.title} is ${one.right - one.left} x ${one.bottom - one.top}`);
    for (const other of blocks.slice(index + 1)) {
      const overlap = one.left < other.right && other.left < one.right && one.top < other.bottom && other.top < one.bottom;
      assert.equal(overlap, false, `${one.title} and ${other.title} overlap`);
    }
  }
  // Every control on the day view, a block's link included, is touch sized.
  const tooSmall = await wall.evaluate((least) => [...document.querySelectorAll<HTMLElement>("a[href], button, summary")]
    .filter((element) => element.checkVisibility())
    .map((element) => ({ name: element.textContent?.trim(), ...element.getBoundingClientRect().toJSON() }))
    .filter(({ width, height }) => width < least || height < least), minimumTarget);
  assert.deepEqual(tooSmall, []);

  // From Add event, the links tabbing visits next are the blocks', in order of start. Firefox also stops on the
  // timed region itself, which scrolls.
  await wall.getByRole("link", { name: "Add event" }).focus();
  const visited: string[] = [];
  for (let stop = 0; stop < 5; stop++) {
    await wall.keyboard.press("Tab");
    const focused = await wall.evaluate(() => document.activeElement?.localName === "a" ? document.activeElement.textContent ?? "" : undefined);
    if (focused !== undefined) visited.push(focused);
  }
  assert.deepEqual(visited.slice(0, 4), ["Swimming", "Optician", "Call with school", "Pick up parcel"]);
});

test("a day's number in the month view is a touch target apart from the event links in its cell, opens that date's day view, and Month there leads back to its month", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t);
  // Two events on Wednesday June 23, 2027, the first with notes, which the month leaves to its details (#134).
  const database = new DatabaseSync(join(dataDirectory, "household.sqlite3"));
  try {
    database.exec(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES
      ('3c4d5e6f-0001-4f60-8a9b-1c2d3e4f5a61', 'timed', '2027-06-23T14:00:00.000Z', '2027-06-23T15:00:00.000Z', 'Swimming', 'Bring a towel', 'Pool', 'America/Chicago'),
      ('3c4d5e6f-0002-4f60-8a9b-1c2d3e4f5a62', 'timed', '2027-06-23T17:00:00.000Z', '2027-06-23T18:00:00.000Z', 'Optician', '', '', 'America/Chicago')`);
  } finally {
    database.close();
  }
  const wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.goto(origin + "/wall/calendar?month=2027-06");
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();

  const dayNumber = wall.getByRole("link", { name: "Wednesday, June 23, 2027", exact: true });
  const cell = wall.getByRole("cell").filter({ has: wall.locator('time.day-number[datetime="2027-06-23"]') });
  const numberBox = await dayNumber.boundingBox();
  assert.ok(numberBox);
  assert.ok(numberBox.width >= minimumTarget && numberBox.height >= minimumTarget, `The day's number is ${numberBox.width} x ${numberBox.height}`);
  assert.equal(await cell.locator("summary").count(), 0, "Expected no disclosure in the cell");
  // What the cell draws: as many entries as its week holds, one at 1920 by 1080, and "+N more" for the rest, which
  // stands beside the number and is read first.
  const others = await cell.locator(".events a").evaluateAll((controls) => controls.filter((control) => control.checkVisibility()).map((control) => {
    const { left, top, right, bottom } = control.getBoundingClientRect();
    return { name: control.getAttribute("aria-label") ?? control.textContent?.trim() ?? "", left, top, right, bottom };
  }));
  assert.deepEqual(others.map(({ name }) => name), ["+1 more: 1 event, Wednesday, June 23", "Swimming, Wednesday, June 23, starting 9:00 AM"]);
  for (const other of others) {
    const overlap: boolean = numberBox.x < other.right && other.left < numberBox.x + numberBox.width
      && numberBox.y < other.bottom && other.top < numberBox.y + numberBox.height;
    assert.equal(overlap, false, `The day's number and ${other.name} overlap`);
  }

  await dayNumber.click();
  await wall.getByRole("heading", { name: "Wednesday, June 23, 2027" }).waitFor();
  assert.equal(new URL(wall.url()).search, "?view=day&date=2027-06-23");
  await wall.getByRole("link", { name: "Month", exact: true }).click();
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();
  assert.equal(await wall.getByRole("link", { name: "Wednesday, June 23, 2027", exact: true }).count(), 1);
});

test("\"+N more\" on a crowded date of the month view is a touch target apart from the day's number and event links, opens that date's day view, and keeps its week row no taller than one whose fullest date has three", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t);
  // Three events on Wednesday June 9, 2027 and seven on Wednesday June 23, each half an hour from 8:00 AM in
  // America/Chicago (UTC-5), stored from the last so that the calendar answers them in another order than their start.
  const database = new DatabaseSync(join(dataDirectory, "household.sqlite3"));
  try {
    const insert = database.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
      VALUES (?, 'timed', ?, ?, ?, '', '', 'America/Chicago')`);
    for (const [date, count] of [["2027-06-09", 3], ["2027-06-23", 7]] as const) {
      for (let index = count - 1; index >= 0; index--) {
        const hour = 13 + index;
        insert.run(`5e6f7a8b-${date.slice(8)}0${index}-4f60-8a9b-1c2d3e4f5a6b`, `${date}T${hour}:00:00.000Z`, `${date}T${hour}:30:00.000Z`, `Errand ${index + 1}`);
      }
    }
  } finally {
    database.close();
  }
  const wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.goto(origin + "/wall/calendar?month=2027-06");
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();
  // The row heights are compared with the meal overlay hidden, as a new household has it: meal lines sit outside a
  // date's capped entries and would make a row taller (owner's ruling on the spec #86 flow-down; calendar-view-sizes).
  await wall.getByRole("button", { name: "Meals on the calendar", exact: true, pressed: false }).waitFor();

  const box = async (locator: ReturnType<typeof wall.locator>) => {
    const found = await locator.boundingBox();
    assert.ok(found);
    return found;
  };
  // The date draws as many of its entries as its week holds (#134), one at 1920 by 1080, and counts the rest.
  const more = wall.getByRole("link", { name: /^\+\d more: \d events?, Wednesday, June 23$/ });
  const hidden = Number((await more.getAttribute("aria-label"))?.match(/\d/)?.[0]);
  assert.ok(hidden >= 1 && hidden <= 6, `Expected "+N more" to count what June 23 hides, got ${hidden}`);
  assert.equal(await more.innerText(), `+${hidden} more`);
  const moreBox = await box(more);
  assert.ok(moreBox.width >= minimumTarget && moreBox.height >= minimumTarget, `"+${hidden} more" is ${moreBox.width} x ${moreBox.height}`);
  const cell = wall.getByRole("cell").filter({ has: wall.locator('time.day-number[datetime="2027-06-23"]') });
  const others = await cell.locator("a").filter({ hasNotText: `+${hidden} more` }).evaluateAll((links) => links.filter((link) => link.checkVisibility()).map((link) => {
    const { left, top, right, bottom } = link.getBoundingClientRect();
    return { name: link.getAttribute("aria-label") ?? "", left, top, right, bottom };
  }));
  assert.deepEqual(others.map(({ name }) => name), ["Wednesday, June 23, 2027",
    ...Array.from({ length: 7 - hidden }, (_, index) => `Errand ${index + 1}, Wednesday, June 23, starting ${8 + index}:00 AM`)]);
  for (const other of others) {
    const overlap = moreBox.x < other.right && other.left < moreBox.x + moreBox.width && moreBox.y < other.bottom && other.top < moreBox.y + moreBox.height;
    assert.equal(overlap, false, `"+${hidden} more" and ${other.name} overlap`);
  }
  // The week row of June 23, whose date has seven occurrences, against that of June 9, whose fullest date has three.
  const rowOf = (date: string) => box(wall.getByRole("row").filter({ has: wall.locator(`time.day-number[datetime="${date}"]`) }));
  const [crowded, three] = [await rowOf("2027-06-23"), await rowOf("2027-06-09")];
  assert.ok(crowded.height <= three.height, `The row with seven occurrences is ${crowded.height}px high, the row with three ${three.height}px`);
  assert.equal(await wall.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);

  await more.click();
  await wall.getByRole("heading", { name: "Wednesday, June 23, 2027" }).waitFor();
  assert.equal(new URL(wall.url()).search, "?view=day&date=2027-06-23");
  const titles = await wall.locator(".blocks .event-title").allInnerTexts();
  assert.deepEqual(titles.sort(), ["Errand 1", "Errand 2", "Errand 3", "Errand 4", "Errand 5", "Errand 6", "Errand 7"]);
});

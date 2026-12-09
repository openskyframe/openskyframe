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

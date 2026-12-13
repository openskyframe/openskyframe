import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

const minimumTarget = 48;

test("a week at 1920 x 1080 draws no two blocks of one date over each other, draws a three-date bar over those three columns alone, has every control touch sized, and is still shown disconnected after a browser restart", { timeout: 60_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  // On Wednesday June 23, 2027 three timed events overlap two by two, and a visit lasts from Tuesday to Thursday
  // (America/Chicago, UTC-5).
  const database = new DatabaseSync(join(household.dataDirectory, "household.sqlite3"));
  try {
    database.exec(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES
      ('3c4d5e6f-0001-4f60-8a9b-1c2d3e4f5a71', 'timed', '2027-06-23T14:00:00.000Z', '2027-06-23T16:00:00.000Z', 'Swimming', '', 'Pool', 'America/Chicago'),
      ('3c4d5e6f-0002-4f60-8a9b-1c2d3e4f5a72', 'timed', '2027-06-23T15:00:00.000Z', '2027-06-23T17:00:00.000Z', 'Optician', '', '', 'America/Chicago'),
      ('3c4d5e6f-0003-4f60-8a9b-1c2d3e4f5a73', 'timed', '2027-06-23T16:30:00.000Z', '2027-06-23T17:30:00.000Z', 'Call with school', '', '', 'America/Chicago'),
      ('3c4d5e6f-0004-4f60-8a9b-1c2d3e4f5a74', 'all-day', '2027-06-22', '2027-06-25', 'Grandparents visit', '', '', NULL)`);
  } finally {
    database.close();
  }
  // The paired page is a live calendar view, so the week opens in a new page (see replaceWithNewPage).
  const wall = await replaceWithNewPage(household.wall);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.goto(household.origin + "/wall/calendar?view=week&date=2027-06-23");
  await wall.getByRole("heading", { name: "June 20 – 26, 2027" }).waitFor();

  const blocks = await wall.locator("[data-day-of-week='3'] > .blocks > li").evaluateAll((items) => items.map((item) => {
    const { left, top, right, bottom } = item.getBoundingClientRect();
    return { title: item.querySelector("strong")?.textContent ?? "", left, top, right, bottom };
  }));
  assert.deepEqual(blocks.map(({ title }) => title), ["Swimming", "Optician", "Call with school"]);
  for (const [index, one] of blocks.entries()) {
    for (const other of blocks.slice(index + 1)) {
      const overlap = one.left < other.right && other.left < one.right && one.top < other.bottom && other.top < one.bottom;
      assert.equal(overlap, false, `${one.title} and ${other.title} overlap`);
    }
  }

  // The visit's bar lies across the columns of Tuesday, Wednesday and Thursday, and over no part of Monday or Friday.
  const { bar, columns } = await wall.evaluate(() => {
    const box = (element: Element | null) => element ? element.getBoundingClientRect().toJSON() as DOMRect : undefined;
    return {
      bar: box(document.querySelector(".lanes > li")),
      columns: [1, 2, 3, 4, 5].map((day) => box(document.querySelector(`[data-day-of-week='${day}'] > h2`))),
    };
  });
  assert.ok(bar && columns.every(Boolean));
  const [monday, tuesday, , thursday, friday] = columns as DOMRect[];
  assert.ok(bar.left >= monday.right - 0.5 && bar.left <= tuesday.left + 4, `the bar starts at ${bar.left}, Tuesday at ${tuesday.left}`);
  assert.ok(bar.right <= friday.left + 0.5 && bar.right >= thursday.right - 4, `the bar ends at ${bar.right}, Thursday at ${thursday.right}`);

  // Every control on the week view, the blocks', the bar's and the "N more" links included, is touch sized.
  const tooSmall = await wall.evaluate((least) => [...document.querySelectorAll<HTMLElement>("a[href], button, summary")]
    .filter((element) => element.checkVisibility())
    .map((element) => ({ name: element.textContent?.trim(), ...element.getBoundingClientRect().toJSON() }))
    .filter(({ width, height }) => width < least || height < least), minimumTarget);
  assert.deepEqual(tooSmall, []);

  // The week is kept as the disconnected calendar snapshot, and is what the wall display shows after the server has
  // gone and the browser has started again.
  await wall.waitForFunction(() => (localStorage.getItem("openskyframe.disconnectedCalendar") ?? "").includes("Grandparents visit"));
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  await household.stopServer();
  const restarted = await household.restartWallBrowser();
  await restarted.goto(household.origin);
  await restarted.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor();
  await restarted.getByRole("heading", { name: "June 20 – 26, 2027" }).waitFor();
  await restarted.getByText("Grandparents visit", { exact: true }).waitFor();
});

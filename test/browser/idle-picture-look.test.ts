// The picture of an idle wall display begins as the page that it covers, in Firefox: with the same events and counts, and
// with the same wash, glass and entries in both themes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { withDatabase } from "../recorded-household.ts";
import { householdNow } from "./household-clock.ts";
import { differences, idleWall, jump, minutes, replaced, run, runningPicture, showsReadOnly, throughOpening } from "./idle-wall.ts";
import { setWallAppearance } from "./support.ts";

test("the picture draws the events that the page draws, and the same count of the rest: as it starts, and after a change that brings a date more than its week holds", { timeout: 120_000 }, async (t) => {
  const { wall, dataDirectory, nextCheck, afterOpening, written, assertSamePicture } = await runningPicture(t);
  const titles = ["Dentist", "Choir practice", "Bin day", "Swimming gala", "Book club", "Eye test"];
  /** Of each date that has any, the titles the page draws and the words of its "+N more". */
  const onPage = () => wall.evaluate(() => Array.from(document.querySelectorAll("main:not([hidden]) td .events > li:not([hidden])"), (entry) =>
    (entry.querySelector(".event-title") ?? entry).textContent?.trim() ?? ""));
  const ofTheEvents = (words: string[]) => [...new Set(words.filter((each) => titles.includes(each) || /^\+\d+ more$/.test(each)))].sort();
  const first = ofTheEvents(await onPage());
  assert.ok(first.includes("Dentist"));
  assert.deepEqual(ofTheEvents(await written()), first);

  withDatabase(dataDirectory, (database) => {
    const { starts_at: starts, ends_at: ends } = database.prepare("SELECT starts_at, ends_at FROM native_calendar_events WHERE title = 'Bin day'").get() as { starts_at: string; ends_at: string };
    for (const title of titles.slice(3)) {
      database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, 'timed', ?, ?, ?, '', '', 'America/Chicago')").run(title, starts, ends, title);
    }
  });
  await wall.evaluate(() => { (globalThis as unknown as { written: string[] }).written.length = 0; });
  await nextCheck();
  await afterOpening();
  await showsReadOnly(wall);
  await wall.waitForFunction(() => (globalThis as unknown as { written: string[] }).written.some((words) => /^\+[45] more$/.test(words)));
  const drawn = await written();
  await assertSamePicture();
  await wall.touchscreen.tap(960, 540);
  await run(wall, 1000);
  await replaced(wall);
  const now = ofTheEvents(await onPage());
  assert.notDeepEqual(now, first);
  // The picture had the month before until the change was over.
  assert.deepEqual(ofTheEvents(drawn).filter((words) => !first.includes(words)), now.filter((words) => !first.includes(words)));
});

for (const theme of ["light", "dark"] as const) {
  test(`before anything moves, the picture is the page that it covers, ${theme}: its wash, the glass of its heading, and every date and entry where it was, in the same colours`, { timeout: 120_000 }, async (t) => {
    const { wall, admin, canvas, dataDirectory } = await idleWall(t);
    withDatabase(dataDirectory, (database) => {
      const now = new Date(householdNow());
      for (const [day, title] of [[4, "Clarinet"], [9, "Swimming lesson"], [17, "Lake day"], [23, "Parents' evening"]] as const) {
        const starts = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), day, 21, 30));
        database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, 'timed', ?, ?, ?, '', '', 'America/Chicago')")
          .run(title, starts.toISOString(), new Date(+starts + 3_600_000).toISOString(), title);
      }
    });
    await setWallAppearance(admin, 1, { theme });
    await wall.reload();
    await wall.getByRole("link", { name: "Clarinet" }).first().waitFor();
    assert.equal(await wall.evaluate(() => document.documentElement.dataset.theme), theme);
    const page = await wall.screenshot();
    const entries = await wall.evaluate(() => Array.from(document.querySelectorAll(".calendar li:has(a)"), (entry) => {
      const { x, y, width, height } = entry.getBoundingClientRect();
      return { x, y, width, height };
    }));
    assert.ok(entries.length > 3);
    const boxes = await wall.evaluate(() => {
      const boxOf = (selector: string) => {
        const { x, y, width, height } = document.querySelector(selector)?.getBoundingClientRect() ?? new DOMRect();
        return { x, y, width, height };
      };
      const [calendar, heading] = [boxOf(".calendar"), boxOf("header > :has(h1)")];
      // How wide the navigation bar is depends on the font. The wash is bare to the left of it, up to the shadow that it casts.
      const clearOfBar = boxOf(".navigation-bar").x - 40;
      return { calendar, heading, "wash at the left": { x: 0, y: 130, width: 18, height: 800 }, "wash at the foot": { x: 4, y: 1000, width: clearOfBar - 4, height: 76 }, "wash at the right": { x: 1660, y: 870, width: 250, height: 200 } };
    });
    await jump(wall, 10 * minutes);
    await canvas.waitFor();
    // The picture has covered the page in less than a second, and holds still for another.
    await run(wall, 1000);
    const found = await differences(admin, [page, await wall.screenshot()], boxes);
    t.diagnostic(JSON.stringify(found));
    for (const [name, { differ, most }] of Object.entries(found)) {
      if (name.startsWith("wash")) assert.ok(most <= 8, `${name}: ${most}`);
      // The edges of its letters, which a canvas sets on other fractions of a px, and in the heading, which has little else, those of its lens.
      else assert.ok(differ < (name === "calendar" ? 0.015 : 0.09), `${name}: ${differ}`);
    }
    // It neither moves nor gets another size as the picture opens: only its entries take on other colours.
    await throughOpening(wall);
    const { calendar: { differ } } = await differences(admin, [page, await wall.screenshot()], { calendar: boxes.calendar }, entries);
    t.diagnostic(`${differ} of the calendar differs after the opening`);
    assert.ok(differ < 0.01, `after the opening: ${differ}`);
  });
}

test("over a page without its wash, as a browser that asks for less transparency has it, the picture stands on the plain background too", { timeout: 60_000 }, async (t) => {
  const { wall, admin, canvas } = await idleWall(t);
  await wall.evaluate(() => document.documentElement.style.setProperty("--wash", "none"));
  const page = await wall.screenshot();
  const left = { x: 0, y: 130, width: 18, height: 800 };
  const [upper, lower] = [{ ...left, height: 40 }, { ...left, y: 890, height: 40 }];
  await jump(wall, 10 * minutes);
  await canvas.waitFor();
  await run(wall, 1000);
  const found = await differences(admin, [page, await wall.screenshot()], { upper, lower });
  assert.ok(found.upper.most <= 1 && found.lower.most <= 1, JSON.stringify(found));
});

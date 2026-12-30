// The picture of an idle wall display has the page's month as the page itself lays it out, in Firefox: at larger text,
// whose lines the page alone can measure, and with meals, which take room from the dates' events. As it starts, and after
// a change, whose calendar the page lays out for the picture without showing it (calendarLaidOut).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { withDatabase } from "../recorded-household.ts";
import { householdNow } from "./household-clock.ts";
import { prepareWallLayout, defaultRegions, type RegionLayout } from "../../src/wall-layout.ts";
import { answered, holdClock, idleWall, jump, minutes, run, runningPicture, showsReadOnly } from "./idle-wall.ts";
import { replaceWithNewPage } from "./support.ts";

/** Some words that a canvas was given: how large it draws, how far down, and how wide it is. */
type Line = [words: string, scale: number, y: number, canvasWidth: number];
type DrawnDate = { day: string; entries: number; more: string };
type DateOnPage = DrawnDate & { number: number; lines: number[] };

/** What is in sight of each date of the month on screen, with how far down the window the middle of its number and of each entry is. A date whose number is under the window's foot is not. */
const datesOnPage = (wall: Page) => wall.evaluate(() => {
  const middle = (element: Element) => { const { top, bottom } = element.getBoundingClientRect(); return (top + bottom) / 2; };
  const calendar = document.querySelector("main:not([hidden]) .calendar") as HTMLElement;
  const foot = Math.min(innerHeight, (calendar.closest("main") as Element).getBoundingClientRect().bottom);
  const inSight = (element: Element) => foot - element.getBoundingClientRect().top >= 1;
  return {
    top: calendar.getBoundingClientRect().top, width: calendar.getBoundingClientRect().width, rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
    dates: Array.from(calendar.querySelectorAll("td:not(.outside)")).filter((cell) => inSight(cell.querySelector(".day-number") as Element)).map((cell): DateOnPage => {
      const drawn = Array.from(cell.querySelectorAll(".events > li:not([hidden])")).filter(inSight);
      const entries = drawn.filter((entry) => entry.querySelector(".event-title"));
      const number = cell.querySelector(".day-number") as Element;
      return {
        day: number.textContent?.trim() ?? "", number: middle(number), entries: entries.length, lines: entries.map(middle),
        more: drawn.find((entry) => !entry.querySelector(".event-title"))?.textContent?.trim() ?? "",
      };
    }),
  };
});

/** What a picture of the month draws of each date, from what was written on it. */
function datesWritten(lines: Line[]) {
  // The weekdays come first, and then each date: its number, its count, and the time and the title of each entry on a
  // line, either cut as short as a narrow date has it.
  const words = lines.slice(lines.findLastIndex(([each]) => each === "Sat") + 1);
  const dates: (DrawnDate & { number: number; lines: number[] })[] = [];
  for (const [each, , y] of words) {
    const last = dates.at(-1);
    if (/^\d{1,2}$/.test(each)) {
      // The same picture again, or another.
      if (Number(each) <= Number(last?.day)) break;
      dates.push({ day: each, entries: 0, more: "", number: y, lines: [] });
    } else if (last && /^\+\d/.test(each)) last.more = each;
    // "+6 more" can take two lines, or three, with "more" broken in two.
    else if (last?.more && !last.more.endsWith(" more")) last.more += (last.more.includes(" ") ? "" : " ") + each;
    // The month's name comes after the last date.
    else if (/ \d{4}$/.test(each)) break;
    else if (last && !(Math.abs((last.lines.at(-1) ?? NaN) - y) < 10)) {
      last.entries++;
      last.lines.push(y);
    }
  }
  return dates;
}
const drawnOf = (dates: DrawnDate[]) => dates.map(({ day, entries, more }) => `${day}: ${entries} ${more}`);

for (const textSize of [100, 150, 200]) {
  test(`at a text size of ${textSize}%${textSize === 100 ? ", with meals under the events" : ""}, wide and upright, the picture has every date, its entries and its count where the page has them; one with a new event draws as many as the page would, and a reply that says nothing new changes nothing`, { timeout: 170_000 }, async (t) => {
    const { wall: first, display, origin, dataDirectory } = await idleWall(t, { hasTouch: true, textSize });
    const now = new Date(householdNow());
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const add = (day: number, which: number | string) => withDatabase(dataDirectory, (database) => {
      // All day, so that no time of day it is run at puts one on another date.
      database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, 'all-day', ?, ?, ?, '', '', NULL)")
        .run(`${day} ${which}`, `${month}-${String(day).padStart(2, "0")}`, `${month}-${String(day + 1).padStart(2, "0")}`, `Visit ${which}`);
    });
    withDatabase(dataDirectory, (database) => {
      database.exec("DELETE FROM native_calendar_events");
      // Somebody to filter by: the bar for that takes room from the month.
      database.exec("INSERT INTO household_profiles (id, name, colour, position) VALUES ('3b7e2c90-5d14-4f6a-9e21-8c0d4a6f1b57', 'Parent', 'teal', 1)");
      if (textSize > 100) return;
      database.exec("INSERT INTO meal_overlay (singleton, shown) VALUES (1, 1)");
      for (let day = 2; day <= 26; day += 3) {
        database.prepare("INSERT INTO meal_slots (date, slot, entry, revision) VALUES (?, 'dinner', ?, ?)")
          .run(`${month}-${String(day).padStart(2, "0")}`, ["Soup", "Leftover vegetable curry", "Homemade pepperoni pizza night"][day % 9 % 3], `9a8b7c6d-00${String(day).padStart(2, "0")}-4e5f-8a9b-0c1d2e3f4a5b`);
      }
    });
    for (let day = 1; day <= 27; day++) for (let which = 0; which < [0, 1, 2, 3, 4, 6][day * 5 % 6]; which++) add(day, which);
    await display.addInitScript(() => {
      const lines: Line[] = [];
      Object.assign(globalThis, { lines });
      for (const { prototype } of [OffscreenCanvasRenderingContext2D, CanvasRenderingContext2D]) {
        const { fillText } = prototype;
        prototype.fillText = function (this: typeof prototype, ...line: Parameters<typeof fillText>) {
          const { a, d, f } = this.getTransform();
          lines.push([line[0], a, f + d * line[2], this.canvas.width]);
          fillText.apply(this, line);
        };
      }
    });
    const linesOf = (page: Page) => page.evaluate(() => (globalThis as unknown as { lines: Line[] }).lines);

    let wall = first;
    for (const [width, height] of [[1920, 1080], [1080, 1920]] as const) {
      const screen = `${width} by ${height}`;
      wall = await replaceWithNewPage(wall);
      await wall.setViewportSize({ width, height });
      await wall.clock.install({ time: householdNow() });
      await wall.goto(origin + "/wall/calendar");
      // An entry or a "+N more": how many entries a week has room for depends on the font, and at large text it can be none.
      await wall.locator("td .events > li:not([hidden])").first().waitFor();
      await holdClock(wall);
      const page = await datesOnPage(wall);
      t.diagnostic(`${screen}: ${drawnOf(page.dates).join(", ")}`);
      await jump(wall, 10 * minutes);
      await wall.locator("canvas").waitFor();
      await run(wall, 1000);

      // The picture of the page's own size, which is laid over the calendar with the title's row above it.
      const atStart = (await linesOf(wall)).filter(([, scale, , across]) => Math.abs(scale - 1) < 1e-6 && Math.abs(across - page.width) < 1.5);
      const painted = datesWritten(atStart);
      assert.deepEqual(drawnOf(painted), drawnOf(page.dates), `${screen}, as it starts`);
      const { rem, top } = page;
      for (const [index, date] of page.dates.entries()) {
        const down = (y: number) => y - 5.1 * rem + top;
        // An entry's time is a little smaller than its title, and stands a little higher.
        const off = [down(painted[index].number) - (date.number + 0.36 * 1.75 * rem), ...date.lines.map((line, at) => down(painted[index].lines[at]) - (line + 0.355 * rem))];
        // Today's number is a little taller than the others on the page, and its entries stand that much lower.
        assert.ok(off.every((by) => Math.abs(by) < Math.max(2.5, rem / 10)), `${screen}: ${date.day} is off by ${off.map((by) => by.toFixed(1))} px`);
      }

      // The first reply says what the page does, and is measured the same: no change comes of it.
      const written = async (since: number) => (await linesOf(wall)).slice(since);
      await run(wall, 20_000);
      await answered(wall);
      const untilChange = (await linesOf(wall)).length;
      await run(wall, 32_000);
      assert.deepEqual((await written(untilChange)).filter(([words]) => words === "Sun"), [], `${screen}: a picture of the same month is painted anew`);

      // Dates that are full get one more, and so does one that had none.
      const before = (await linesOf(wall)).length;
      for (const day of [6, 13, 24]) add(day, `new ${width}`);
      const changed = async () => (await written(before)).some(([words]) => words === "Sun");
      for (let seconds = 0; !await changed(); seconds += 5) {
        assert.ok(seconds < 180, `${screen}: the change does not come`);
        await run(wall, 5000);
        await answered(wall);
      }
      const lines = await written(before);
      const month = datesWritten(lines.slice(lines.findIndex(([words]) => words === "Sun")));
      await wall.touchscreen.tap(width / 2, height / 2);
      await showsReadOnly(wall);
      assert.deepEqual(drawnOf(month), drawnOf((await datesOnPage(wall)).dates), `${screen}, after a change`);
    }
  });
}

// On a wall display's screen a month never scrolls (#443): the lower its weeks are, the closer together its dates have what
// they draw, down to the number and "+N more" on one row, with smaller text on a date whose meals need the room.
test("in weeks of every height that a layout leaves the month, the picture has each number, its count beside it and its entries where the page has them, in letters of the same size, and an empty month's words over no number", { timeout: 170_000 }, async (t) => {
  const { wall: first, display, origin, dataDirectory } = await idleWall(t);
  const now = new Date(householdNow());
  const date = (day: number) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const on = (size: RegionLayout["size"]): RegionLayout => ({ on: true, size, placements: [] });
  const off: RegionLayout = { on: false, size: "medium", placements: [] };
  const fill = (events: boolean) => withDatabase(dataDirectory, (database) => {
    database.exec("DELETE FROM native_calendar_events; DELETE FROM meal_slots; DELETE FROM meal_overlay; INSERT INTO meal_overlay (singleton, shown) VALUES (1, 1)");
    if (!events) return;
    for (const [day, held, meals] of [[3, 1, 0], [6, 14, 0], [11, 2, 3], [17, 1, 1], [20, 3, 0], [26, 0, 2]]) {
      for (let which = 0; which < held; which++) database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, 'all-day', ?, ?, ?, '', '', NULL)")
        .run(`${day} ${which}`, date(day), date(day + 1), `Visit ${which}`);
      for (let which = 0; which < meals; which++) database.prepare("INSERT INTO meal_slots (date, slot, entry, revision) VALUES (?, ?, 'Soup', ?)")
        .run(date(day), ["breakfast", "lunch", "dinner"][which], `9a8b7c6d-${String(day * 10 + which).padStart(4, "0")}-4e5f-8a9b-0c1d2e3f4a5b`);
    }
  });
  // Firefox tells the size of a canvas's letters rounded, 19 for 19.125 px.
  type Written = { words: string; x: number; y: number; size: number; scale: number; across: number };
  await display.addInitScript(() => {
    const lines: Written[] = [];
    Object.assign(globalThis, { lines });
    for (const { prototype } of [OffscreenCanvasRenderingContext2D, CanvasRenderingContext2D]) {
      const { fillText } = prototype;
      prototype.fillText = function (this: typeof prototype, ...[words, x, y, ...rest]: Parameters<typeof fillText>) {
        const { a, d, e, f } = this.getTransform();
        const wide = this.measureText(words).width;
        const middle = x + (this.textAlign === "center" ? 0 : this.textAlign === "right" ? -wide / 2 : wide / 2);
        const [, size] = / ([\d.]+)px /.exec(` ${this.font} `) ?? [];
        lines.push({ words, x: e + a * middle, y: f + d * y, size: Number(size), scale: a, across: this.canvas.width });
        fillText.apply(this, [words, x, y, ...rest]);
      };
    }
  });

  let wall = first;
  const rooms = new Set<string | null>();
  const titleSizes = new Set<number>();
  for (const [layout, regions, holds] of [
    ["the default layout", defaultRegions, true],
    ["both side regions at their widest", { top: off, right: on("wide"), bottom: off, left: on("wide") }, true],
    ["the top and the bottom region at their tallest", { top: on("tall"), right: off, bottom: on("tall"), left: off }, true],
    ["the top and the right region", { top: on("medium"), right: on("wide"), bottom: on("medium"), left: off }, true],
    ["all four regions at their largest", { top: on("tall"), right: on("wide"), bottom: on("tall"), left: on("wide") }, true],
    ["all four regions at their largest, and an empty month", { top: on("tall"), right: on("wide"), bottom: on("tall"), left: on("wide") }, false],
  ] as const) {
    fill(holds);
    withDatabase(dataDirectory, (database) => { prepareWallLayout(database).storeRegions(regions); });
    wall = await replaceWithNewPage(wall);
    await wall.setViewportSize({ width: 1920, height: 1080 });
    await wall.clock.install({ time: householdNow() });
    await wall.goto(origin + "/wall/calendar");
    await wall.locator("[data-paired-calendar] tbody").waitFor();
    await holdClock(wall);
    const page = await wall.evaluate(() => {
      const calendar = document.querySelector("main:not([hidden]) .calendar") as HTMLElement;
      const corner = calendar.getBoundingClientRect();
      // The middle of some words as they are written, from the calendar's corner.
      const wordsOf = (element: Element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const { left, right, top, bottom } = range.getBoundingClientRect();
        return { words: element.textContent?.trim() ?? "", x: (left + right) / 2 - corner.left, y: (top + bottom) / 2 - corner.top, size: parseFloat(getComputedStyle(element).fontSize) };
      };
      const shown = (selector: string) => Array.from(calendar.querySelectorAll(selector)).filter((element) => element.checkVisibility()).map(wordsOf);
      return {
        width: corner.width, rem: parseFloat(getComputedStyle(document.documentElement).fontSize), room: calendar.getAttribute("data-month-room"),
        week: calendar.querySelector("tbody tr")?.getBoundingClientRect().height,
        numbers: shown("td .day-number"), counts: shown("[data-more-on-date] span"), titles: shown("td .events .event-title"), empty: shown("p.empty"),
      };
    });
    rooms.add(page.room);
    for (const { size } of page.titles) titleSizes.add(size);
    t.diagnostic(`${layout}: weeks of ${page.week} px, ${page.room}; ${page.counts.length} counts, ${page.titles.length} titles`);
    await jump(wall, 10 * minutes);
    await wall.locator("canvas").waitFor();
    await run(wall, 1000);
    const lines = (await wall.evaluate(() => (globalThis as unknown as { lines: Written[] }).lines))
      .filter(({ scale, across }) => Math.abs(scale - 1) < 1e-6 && Math.abs(across - page.width) < 1.5);
    const near = (y: number) => y + 5.1 * page.rem;
    for (const part of ["numbers", "counts", "titles"] as const) for (const { words, x, y, size } of page[part]) {
      const drawn = lines.filter((line) => Math.abs(line.x - x) < (part === "titles" ? 90 : 4) && Math.abs(line.y - 0.355 * line.size - near(y)) < 2.5 && (part === "counts" ? /^\+\d+ more$/ : /./).test(line.words)
        && (part === "titles" ? words.startsWith(line.words.replace("…", "")) : part === "counts" || line.words === words));
      assert.ok(drawn.length > 0, `${layout}: "${words}" of the ${part} is not at ${x.toFixed(1)}, ${near(y).toFixed(1)}: ${JSON.stringify(lines.filter((line) => Math.abs(line.x - x) < 120 && Math.abs(line.y - near(y)) < 60))}`);
      assert.ok(drawn.every((line) => Math.abs(line.size - size) < 0.6), `${layout}: "${words}" is ${size} px on the page and ${JSON.stringify(drawn)}`);
    }
    assert.equal(page.empty.length, holds ? 0 : 1);
    for (const { x, y, size } of page.empty) {
      const drawn = lines.filter((line) => /events|month/.test(line.words));
      assert.ok(drawn.length > 0 && drawn.every((line) => Math.abs(line.x - x) < 4 && Math.abs(line.y - near(y)) < 1.5 * size && Math.abs(line.size - size) < 0.6), `${layout}: ${JSON.stringify([page.empty, drawn])}`);
    }
  }
  assert.deepEqual([...rooms].sort(), ["beside", "close", "numbers"]);
  assert.equal(titleSizes.size, 2, `Titles of the usual size and smaller ones: ${[...titleSizes].join()}`);
});

test("the page lays out a changed reply for the picture before the browser can draw anything of it: as that is done its own calendar is as it was, with its focus and its scroll place; a title that is removed is nowhere in the page after the next check; and a reply that says the same is not laid out", { timeout: 120_000 }, async (t) => {
  const { wall, dataDirectory, nextCheck, afterOpening } = await runningPicture(t);
  await afterOpening();
  await wall.setViewportSize({ width: 1280, height: 420 });
  await run(wall, 1000);
  await wall.evaluate(() => {
    const main = document.querySelector("main") as HTMLElement;
    // A month that is scrolled to its end, in the window and in the centre of its regions, with a link in it that has the focus.
    // The centre is too low for the month to fit: in a higher one the page would fit it anew, and lay the picture's out again.
    Object.assign(main.style, { flex: "none", height: "600px", overflow: "auto" });
    (main.querySelector(".calendar") as HTMLElement).style.height = "auto";
    (Array.from(main.querySelectorAll("td a")).at(-1) as HTMLElement).focus({ preventScroll: true });
    for (const scroller of [document.documentElement, main]) scroller.scrollTop = 10_000;
    const state = () => ({ html: main.outerHTML, focused: document.activeElement?.outerHTML, down: [scrollY, main.scrollTop] });
    const seen = { before: state(), after: [] as (ReturnType<typeof state> & { calendars: number; focus: string[] })[] };
    Object.assign(globalThis, { seen });
    const focus: string[] = [];
    for (const type of ["focusin", "focusout", "blur"]) document.addEventListener(type, () => focus.push(type), { capture: true });
    // It is told as soon as the script that laid the reply out waits for something, which is before the browser draws.
    // The page shows the reply itself later, once it has been told of the lists too (#383).
    new MutationObserver((changes) => {
      if (!changes.some(({ addedNodes }) => Array.from(addedNodes).some((node) => node instanceof Element && node.matches(".calendar")))) return;
      seen.after.push({ ...state(), calendars: document.querySelectorAll(".calendar").length, focus: [...focus] });
    }).observe(document.documentElement, { childList: true, subtree: true });
  });
  type State = { html: string; focused?: string; down: number[] };
  const seen = () => wall.evaluate(() => (globalThis as unknown as { seen: { before: State; after: (State & { calendars: number; focus: string[] })[] } }).seen);
  // Laid out again for a window that says it has another size, the reply moves nothing that the page is told of.
  const scrolled = await wall.evaluate(async () => {
    // The browser's own frames, which go on while the test holds the clock.
    const { requestAnimationFrame: frame } = (globalThis as unknown as { __pwClock: { builtins: { requestAnimationFrame(then: () => void): void } } }).__pwClock.builtins;
    const threeFrames = () => new Promise<void>((shown) => { frame(() => frame(() => frame(shown))); });
    // The page is told of this test's own scroll a frame after it.
    await threeFrames();
    const scrolls: string[] = [];
    document.addEventListener("scroll", ({ target }) => scrolls.push((target as Node).nodeName), { capture: true });
    dispatchEvent(new Event("resize"));
    await threeFrames();
    return scrolls;
  });
  assert.deepEqual([(await seen()).after.length, scrolled], [1, []]);

  withDatabase(dataDirectory, (database) => {
    const { starts_at: starts, ends_at: ends } = database.prepare("SELECT starts_at, ends_at FROM native_calendar_events WHERE title = 'Dentist'").get() as { starts_at: string; ends_at: string };
    // Before the others, so that its date draws it.
    database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES ('gala', 'timed', ?, ?, 'Swimming gala', '', '', 'America/Chicago')")
      .run(new Date(Date.parse(starts) - minutes).toISOString(), ends);
  });
  await nextCheck();
  await answered(wall);
  await run(wall, 5000);
  const { before, after } = await seen();
  assert.ok(before.down.every((top) => top > 0) && before.focused?.startsWith("<a"), JSON.stringify([before.down, before.focused]));
  // Laid out as it came, and once more where showing it gave the page's calendar another size.
  assert.ok(after.length === 2 || after.length === 3, String(after.length));
  assert.ok(after.slice(0, 2).every(({ html }) => html === before.html), "The page's own calendar is not as it was");
  for (const { focused, down, calendars, focus } of after.slice(0, 2)) assert.deepEqual([focused, down, calendars, focus], [before.focused, before.down, 1, []]);

  // The next checks bring the same, and the page lays nothing out.
  await nextCheck();
  await nextCheck();
  await answered(wall);
  assert.equal((await seen()).after.length, after.length);

  withDatabase(dataDirectory, (database) => { database.prepare("DELETE FROM native_calendar_events WHERE id = 'gala'").run(); });
  await nextCheck();
  await answered(wall);
  assert.ok((await seen()).after.length > after.length);
  assert.equal(await wall.evaluate(() => document.documentElement.outerHTML.includes("Swimming gala")), false);
});

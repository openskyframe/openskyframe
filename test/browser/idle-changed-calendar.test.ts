// What a touch shows on an idle wall display whose calendar changed meanwhile (#383): the calendar of the last reply, at
// once and for reading only, until the page is replaced, which nobody is to see.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Server } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Page } from "playwright-core";
import { wallCalendarPath } from "../../src/browser/wall-addresses.ts";
import { weekHeadingProperty } from "../../src/browser/wall-markup.ts";
import { sizes } from "../../src/design-tokens.ts";
import { stylesheetPath } from "../../src/stylesheet.ts";
import { defaultRegions, prepareWallLayout } from "../../src/wall-layout.ts";
import { withDatabase } from "../recorded-household.ts";
import { householdNow, stopHouseholdClock } from "./household-clock.ts";
import { drawnIn } from "./all-day-view.ts";
import { answered, dark, holdClock, idleWall, jump, minutes, readable, replaced, run, showsReadOnly, untilDark } from "./idle-wall.ts";
import { fingersOn, setWallAppearance } from "./support.ts";
import { widgetFonts } from "./widget-layout.ts";

/**
 * Nobody touches the wall display for six hours, and it goes dark. The mouse, where a test has clicked with it, is taken
 * off the calendar before: the page that comes would underline a link that happens to lie under it, and the hour decides
 * where the events lie.
 */
async function goesDark(wall: Page) {
  await wall.mouse.move(0, 0);
  await untilDark(wall);
  await wall.locator(dark).waitFor();
  await answered(wall);
}

/** Where two pictures of the window differ by more than a trace: how many pixels, and the box around them. The page of `reader` reads them. */
async function difference(one: Buffer, other: Buffer, reader: Page) {
  return reader.evaluate(async (pictures) => {
    const [a, b] = await Promise.all(pictures.map(async (base64) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0))]));
      const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
      context?.drawImage(image, 0, 0);
      return context?.getImageData(0, 0, image.width, image.height) as ImageData;
    }));
    let [pixels, left, top, right, bottom] = [0, Infinity, Infinity, -1, -1];
    for (let index = 0; index < a.data.length; index += 4) {
      if ([0, 1, 2].every((part) => Math.abs(a.data[index + part] - b.data[index + part]) <= 8)) continue;
      const [x, y] = [index / 4 % a.width, Math.floor(index / 4 / a.width)];
      pixels++;
      [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
    }
    return { sameSize: a.width === b.width && a.height === b.height, pixels, box: pixels ? [left, top, right, bottom].join(" ") : "" };
  }, [one, other].map((picture) => picture.toString("base64")));
}

const profiles = { parent: "3b7e2c90-5d14-4f6a-9e21-8c0d4a6f1b57", teen: "c41f8a2e-7b63-4d09-a5e8-2f9d6b0c3e71" };

/** Events of every kind the views draw, for profiles and for none, with a full date, meals and a list. */
function fillHousehold(dataDirectory: string, now: number) {
  withDatabase(dataDirectory, (database) => {
    const insert = database.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone, recurrence_frequency)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'America/Chicago', ?)`);
    const at = (days: number, hours = 0) => new Date(now + (days * 24 + hours) * 60 * minutes).toISOString();
    const [today, tomorrow, later] = [at(0, -6), at(1, -6), at(3, -6)].map((time) => time.slice(0, 10));
    insert.run("series", "timed", at(-9, 1), at(-9, 2), "Piano lesson", "Bring the blue book", "Main Street 4", "daily");
    insert.run("trip", "all-day", today, later, "Trip to the lake with everybody", "", "", null);
    insert.run("birthday", "all-day", tomorrow, later, "Birthday", "Cake", "", null);
    for (let index = 0; index < 4; index++) insert.run(`errand-${index}`, "timed", at(1, index / 2), at(1, index / 2 + 1), `Errand ${index + 1}`, "", index ? "" : "Town hall", null);
    database.exec(`INSERT INTO household_profiles (id, name, colour, position) VALUES ('${profiles.parent}', 'Parent', 'teal', 1), ('${profiles.teen}', 'Teen', 'rose', 2);
      INSERT INTO native_calendar_event_profiles (event_id, profile_id) VALUES ('trip', '${profiles.parent}'), ('trip', '${profiles.teen}'), ('errand-1', '${profiles.teen}');
      INSERT INTO meal_slots (date, slot, entry, revision) VALUES ('${today}', 'dinner', 'Tacos, rice and salad', '9a8b7c6d-0001-4e5f-8a9b-0c1d2e3f4a5b');
      INSERT INTO meal_overlay (singleton, shown) VALUES (1, 1)`);
  });
}

const rename = (title: string) => (dataDirectory: string) => {
  withDatabase(dataDirectory, (database) => { database.prepare("UPDATE native_calendar_events SET title = ? WHERE id IN ('series', 'Dentist')").run(title); });
};

/** Where everything that scrolls on the page is scrolled to. */
const places = (wall: Page) => wall.evaluate(() =>
  [document.scrollingElement, ...document.querySelectorAll("main, .week-view, .meals-and-hours, .timed-region:not(.meals-and-hours *)")].map((each) => each?.scrollTop));

/** The clock on the page tells the server's time: no minute is to begin between two pictures of it. */
async function noMinuteBegins() {
  const untilNextMinute = minutes - householdNow() % minutes;
  if (untilNextMinute < 8000) await new Promise((resolve) => { setTimeout(resolve, untilNextMinute); });
}

/**
 * Changes something about a dark wall display and touches it: what the calendar shown for reading only says, and where
 * its picture differs from that of the page that replaces it. Both are scrolled to `at`. `held` is done while the
 * changed calendar is held in the dark.
 */
async function wakesToOnePicture(wall: Page, reader: Page, change: () => void, at: Awaited<ReturnType<typeof places>>, held?: () => Promise<void>) {
  await noMinuteBegins();
  change();
  await jump(wall, 16_000);
  await showsReadOnly(wall);
  await held?.();
  const fingers = fingersOn(wall);
  const { width, height } = wall.viewportSize() ?? { width: 0, height: 0 };
  await fingers.press([width / 2, height / 2]);
  const [shown, words, heading, row, scrolled] = [await wall.screenshot(), await readable(wall), await headingShown(wall), await headingRow(wall), await places(wall)];
  await fingers.lift([width / 2, height / 2]);
  await wall.clock.runFor(400);
  await replaced(wall);
  await answered(wall);
  assert.deepEqual([scrolled, await places(wall)], [at, at]);
  return { words, heading, headingRow: row, differs: await difference(shown, await wall.screenshot(), reader) };
}

/** The height that the script asks for the week view's row of date headings, on what holds that view. */
const headingRow = (wall: Page) => wall.evaluate((property) => (document.querySelector(".hours-room") as HTMLElement | null)?.style.getPropertyValue(property), weekHeadingProperty);

/** The form of the calendar's heading that is on screen, and its name. */
const headingShown = (wall: Page) => wall.locator("main h1").evaluate((heading) => ({ form: (heading as HTMLElement).innerText, name: heading.getAttribute("aria-label") }));

test("in every view the calendar shown on wake and the page that replaces it are one picture, at the same place, whatever changed", { timeout: 180_000 }, async (t) => {
  const { wall, admin, origin, dataDirectory } = await idleWall(t, { hasTouch: true });
  fillHousehold(dataDirectory, householdNow());
  const otherRegions = (directory: string) => withDatabase(directory, (database) => prepareWallLayout(database).storeRegions({
    ...defaultRegions, right: { ...defaultRegions.right, placements: defaultRegions.right.placements.slice(0, 1) },
    bottom: { on: true, size: "medium", placements: defaultRegions.right.placements.slice(1, 2) },
  }));
  const busyOnly = (directory: string) => withDatabase(directory, (database) => { database.exec("UPDATE native_calendar SET visibility = 'busy-only'"); });
  const meals = (sql: string) => (directory: string) => withDatabase(directory, (database) => { database.exec(sql); });
  for (const [name, view, [width, height], scrolled, change, before] of [
    ["month", "month", [1920, 1080], 0, rename("Recorder")],
    ["month in a low window", "month", [1280, 420], 150, rename("Judo")],
    ["month in a narrow window", "month", [600, 1080], 100, rename("Chess")],
    ["week", "week", [1920, 1080], 120, rename("Football")],
    ["day", "day", [1920, 1080], 120, rename("Ballet")],
    // With meals the day's hours scroll together with them, and without meals on their own.
    ["day whose last meal goes", "day", [1920, 1080], 120, meals("DELETE FROM meal_slots")],
    ["day whose first meal comes", "day", [1920, 1080], 120, meals(`INSERT INTO meal_slots (date, slot, entry, revision)
      SELECT date(starts_at), 'dinner', 'Soup', '9a8b7c6d-0002-4e5f-8a9b-0c1d2e3f4a5b' FROM native_calendar_events WHERE id = 'trip'`)],
    ["agenda", "agenda", [1920, 1080], 60, rename("Drawing")],
    ["month with forced colours", "month", [1920, 1080], 0, rename("Violin"), () => wall.emulateMedia({ forcedColors: "active" })],
    ["dark month whose regions change", "month", [1920, 1080], 0, otherRegions, async () => {
      await wall.emulateMedia({ forcedColors: null });
      await setWallAppearance(admin, 1, { theme: "dark" });
    }],
    ["month whose titles are hidden", "month", [1920, 1080], 0, busyOnly],
    ["week of a busy-only calendar", "week", [1920, 1080], 0, (directory: string) => withDatabase(directory, (database) => { database.exec("DELETE FROM native_calendar_events WHERE id = 'series'"); })],
  ] as [string, string, [number, number], number, (dataDirectory: string) => void, (() => Promise<void>)?][]) {
    await before?.();
    await wall.setViewportSize({ width, height });
    await wall.goto(`${origin}${wallCalendarPath}?view=${view}`);
    await wall.locator("[data-paired-calendar]").waitFor();
    await answered(wall);
    await wall.evaluate((top) => {
      for (const each of [document.scrollingElement, ...document.querySelectorAll("main, .week-view, .meals-and-hours, .timed-region:not(.meals-and-hours *)")]) if (each && top) each.scrollTop = top;
    }, scrolled);
    const left = await places(wall);
    if (scrolled) assert.ok(left.some((top) => Number(top) > 0), `${name}: nothing scrolls`);
    await goesDark(wall);
    const { words, differs } = await wakesToOnePicture(wall, admin, () => change(dataDirectory), left);
    if (change === busyOnly) {
      assert.match(words, /Busy/);
      assert.doesNotMatch(words, /Dentist|Drawing|Violin|Errand|Birthday|Trip/);
    // Hiding the titles takes the profile filter and "Add event" from the page's bars, which only the new page knows.
    } else assert.deepEqual(differs, { sameSize: true, pixels: 0, box: "" }, name);
  }
});

/** What the dates of the month on the page draw: how many entries, and their "+N more". */
const drawnOn = (wall: Page) => wall.evaluate(() => [...document.querySelectorAll("[data-paired-calendar] tbody td")].map((cell) => {
  const drawn = [...cell.querySelectorAll(".events > li")].filter((entry) => entry.checkVisibility());
  const more = drawn.find((entry) => entry.matches("[data-more-on-date]"));
  return `${cell.querySelector("time")?.dateTime ?? ""}: ${drawn.length - (more ? 1 : 0)} ${more?.textContent?.trim() ?? ""}`;
}));

for (const font of widgetFonts) test(`a busy month shown on wake draws as many entries of each date as the page that replaces it, wide and tall, after a later change and after the window changed its size, in ${font}`, { timeout: 150_000 }, async (t) => {
  const { wall, admin, origin, dataDirectory } = await idleWall(t, { hasTouch: true });
  await drawnIn(wall, font);
  fillHousehold(dataDirectory, householdNow());
  // On the first six days of the month, so that they are there whatever the day: one entry on the first, six on the sixth.
  const add = (count: number, title: string) => withDatabase(dataDirectory, (database) => {
    const month = new Date(householdNow() - 6 * 60 * minutes).toISOString().slice(0, 7);
    for (let day = 1; day <= 6; day++) for (let index = 0; index < Math.min(day, count); index++) {
      database.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
        VALUES (?, 'timed', ?, ?, ?, '', '', 'America/Chicago')`).run(`${title}-${day}-${index}`, `${month}-0${day}T${15 + index}:00:00.000Z`, `${month}-0${day}T${16 + index}:00:00.000Z`, `${title} ${index + 1}`);
    }
  });
  const [wide, tall] = [{ width: 1920, height: 1080 }, { width: 1080, height: 1920 }];
  const drawn: string[][] = [];
  for (const [index, [opened, later]] of [[wide, wide], [tall, tall], [wide, tall], [tall, wide]].entries()) {
    const name = `${opened.width} by ${opened.height}, then ${later.width} by ${later.height}`;
    await wall.setViewportSize(opened);
    await wall.goto(origin + wallCalendarPath);
    await wall.locator("[data-paired-calendar] a").first().waitFor();
    await answered(wall);
    const [at, before] = [await places(wall), await drawnOn(wall)];
    await goesDark(wall);
    let shown: string[] = [];
    const { differs } = await wakesToOnePicture(wall, admin, () => add(index + 1, `Rehearsal ${index}`), at, async () => {
      const first = await drawnOn(wall);
      assert.notDeepEqual(first, before, `${name}: the first change`);
      add(index + 2, `Concert ${index}`);
      await jump(wall, 16_000);
      await wall.waitForFunction((title) => document.querySelector("[data-paired-calendar]")?.textContent?.includes(title), `Concert ${index}`);
      await answered(wall);
      if (later !== opened) await wall.setViewportSize(later);
      shown = await drawnOn(wall);
      assert.notDeepEqual(shown, first, `${name}: the later change`);
    });
    assert.deepEqual([shown, differs], [await drawnOn(wall), { sameSize: true, pixels: 0, box: "" }], name);
    drawn.push(shown);
  }
  // Tall weeks have room for more entries than wide ones.
  assert.ok(drawn.every((dates) => dates.some((date) => /\+\d+ more$/.test(date))));
  assert.notDeepEqual(drawn[1], drawn[3]);
});

test("as a new day begins, the heading shown on wake is that of the page that replaces it, in the form that has room, and so is all else, in every view, wide and tall", { timeout: 240_000 }, async (t) => {
  const { wall, admin, origin, dataDirectory } = await idleWall(t, { hasTouch: true });
  const forms = new Set<string>();
  // The server's clock alone: a Saturday that ends a month, and a day from which four weeks reach into the next year.
  for (const [day, views] of [["2026-10-31", ["month", "week", "day", "agenda"]], ["2026-12-04", ["day", "agenda"]]] as const) {
    const morning = Date.parse(`${day}T15:00:00Z`);
    stopHouseholdClock(morning);
    if (day === "2026-10-31") fillHousehold(dataDirectory, householdNow());
    for (const view of views) for (const [width, height] of [[1920, 1080], [1080, 1920]]) {
      const name = `${view}, ${width} by ${height}, after ${day}`;
      stopHouseholdClock(morning);
      await wall.setViewportSize({ width, height });
      await wall.goto(`${origin}${wallCalendarPath}?view=${view}`);
      await wall.locator("[data-paired-calendar] a").first().waitFor();
      await answered(wall);
      const [before, at] = [await headingShown(wall), await places(wall)];
      await goesDark(wall);
      const { heading, differs } = await wakesToOnePicture(wall, admin, () => stopHouseholdClock(morning + 24 * 60 * minutes), at);
      assert.notEqual(heading.name, before.name, name);
      assert.deepEqual([heading, differs], [await headingShown(wall), { sameSize: true, pixels: 0, box: "" }], name);
      forms.add(heading.form === heading.name ? "full" : /^\d/.test(heading.form) ? "in figures" : "short");
    }
  }
  assert.deepEqual([...forms].sort(), ["full", "in figures", "short"]);
});

test("a receipt, a week whose date headings need more room, regions that do not fit, and a widget that the reply says nothing of are shown on wake as on the page that replaces it", { timeout: 120_000 }, async (t) => {
  const { wall, admin, origin, dataDirectory } = await idleWall(t, { hasTouch: true });
  fillHousehold(dataDirectory, householdNow());
  const same = { sameSize: true, pixels: 0, box: "" };
  const off = { on: false, size: "wide", placements: [] } as const;
  const store = (regions: Partial<Parameters<ReturnType<typeof prepareWallLayout>["storeRegions"]>[0]>) =>
    withDatabase(dataDirectory, (database) => prepareWallLayout(database).storeRegions({
      top: { on: false, size: "short", placements: [] }, bottom: { on: false, size: "short", placements: [] },
      right: { ...off, placements: [] }, left: { ...off, placements: [] }, ...regions,
    }));

  await wall.goto(origin + wallCalendarPath);
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").fill("Swimming gala");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByText("Event saved.").waitFor();
  await answered(wall);
  let at = await places(wall);
  await goesDark(wall);
  const saved = await wakesToOnePicture(wall, admin, () => rename("Recorder")(dataDirectory), at);
  assert.doesNotMatch(saved.words, /Event saved/);
  assert.deepEqual(saved.differs, same);

  // The lists are not in the reply: their widget has its title, and does not say that the server is lost.
  store({ right: { on: true, size: "medium", placements: [{ type: "lists", size: "medium", options: {} }] } });
  await wall.goto(origin + wallCalendarPath);
  await wall.locator('[data-region="right"]').waitFor();
  await answered(wall);
  at = await places(wall);
  await goesDark(wall);
  const { words } = await wakesToOnePicture(wall, admin, () => rename("Football")(dataDirectory), at);
  assert.match(words, /Football/);
  assert.match(words, /Lists/);
  assert.doesNotMatch(words, /Unavailable/);

  // So narrow, the navigation bar wraps, and the script rather than the stylesheet hides the region.
  store({});
  await wall.setViewportSize({ width: 600, height: 1080 });
  await wall.goto(origin + wallCalendarPath);
  await wall.locator("[data-paired-calendar] a").first().waitFor();
  await answered(wall);
  const { margin, gap, calendar, endRegion, navigationBar } = sizes.frame;
  const bar = (await wall.getByRole("navigation", { name: "Navigation bar" }).boundingBox())?.height ?? 0;
  assert.ok(bar > navigationBar);
  await wall.setViewportSize({ width: 600, height: Math.ceil(calendar.height + 2 * margin + bar + gap + endRegion.short + gap) - 1 });
  at = await places(wall);
  await goesDark(wall);
  const tooLow = await wakesToOnePicture(wall, admin, () => store({ top: { on: true, size: "short", placements: [] } }), at);
  assert.deepEqual([await wall.locator('[data-region="top"]').count(), tooLow.differs], [1, same]);

  // Narrow, with "Wednesday, September 30" in the week. The row's height is asked for too: the fonts decide whether it shows.
  store({});
  await wall.setViewportSize({ width: 800, height: 1080 });
  await wall.goto(`${origin}${wallCalendarPath}?view=week&date=2027-09-29`);
  await wall.locator(".week-view a").first().waitFor();
  await answered(wall);
  at = await places(wall);
  await goesDark(wall);
  const week = await wakesToOnePicture(wall, admin, () => rename("Judo")(dataDirectory), at);
  assert.match(week.headingRow ?? "", /^[1-9][0-9.]*px$/);
  assert.deepEqual([week.headingRow, week.differs], [await headingRow(wall), same]);
});

test("a week whose date headings need more room is at its place from the moment the page that replaces it is seen, and one that is scrolled while that page still waits to keep its calendar stays there", { timeout: 60_000 }, async (t) => {
  const { wall, display, origin, dataDirectory } = await idleWall(t, { hasTouch: true });
  fillHousehold(dataDirectory, householdNow());
  // The page keeps its calendar under the browser's lock, which is not to be had from the touch until the test lets go of
  // it. A page notes every place its week is scrolled to.
  let lock = Promise.resolve();
  await display.exposeFunction("lockFree", () => lock);
  await display.addInitScript(() => {
    const { request } = LockManager.prototype as unknown as { request: (...asked: unknown[]) => Promise<unknown> };
    Object.assign(LockManager.prototype, {
      async request(...asked: unknown[]) {
        await (globalThis as unknown as { lockFree(): Promise<void> }).lockFree();
        return Reflect.apply(request, this, asked);
      },
    });
    // The dates are set so high that they need more room than the stylesheet gives them, whatever the fonts.
    const high = new CSSStyleSheet();
    high.replaceSync(".week h2 > :first-child { min-block-size: 130px }");
    document.adoptedStyleSheets = [high];
    const scrolledTo: number[] = [];
    Object.assign(globalThis, { scrolledTo });
    document.addEventListener("scroll", ({ target }) => { if ((target as Element).matches?.(".week-view")) scrolledTo.push((target as Element).scrollTop); }, true);
  });
  await wall.setViewportSize({ width: 800, height: 800 });
  await wall.goto(`${origin}${wallCalendarPath}?view=week&date=2027-09-29`);
  await wall.locator(".week-view a").first().waitFor();
  await answered(wall);
  const [fitted, least] = await wall.evaluate((property) => {
    const [heading, view] = [document.querySelector(".week h2"), document.querySelector<HTMLElement>(".hours-room")];
    if (!heading || !view) return [0, 0];
    const height = heading.getBoundingClientRect().height;
    const needed = view.style.getPropertyValue(property);
    view.style.removeProperty(property);
    const without = heading.getBoundingClientRect().height;
    view.style.setProperty(property, needed);
    return [height, without];
  }, weekHeadingProperty);
  assert.ok(fitted > least + 1, `${fitted} px, ${least} px without the script`);
  await wall.evaluate(() => { const view = document.querySelector(".week-view"); if (view) view.scrollTop = 100; });
  await goesDark(wall);
  await noMinuteBegins();
  rename("Judo")(dataDirectory);
  await jump(wall, 16_000);
  await showsReadOnly(wall);
  await answered(wall);
  let letGo = () => {};
  lock = new Promise((resolve) => { letGo = resolve; });
  await wall.touchscreen.tap(400, 400);
  await wall.clock.runFor(400);
  await replaced(wall);
  await wall.locator(".week-view a").first().waitFor();
  await wall.waitForTimeout(500);
  const scrolledTo = await wall.evaluate(() => (globalThis as unknown as { scrolledTo: number[] }).scrolledTo);
  assert.ok(scrolledTo.length > 0);
  assert.deepEqual(scrolledTo.filter((top) => Math.abs(top - 100) >= 1), []);
  // Nor does it move later: Firefox may put off what it moves the week by until the hours are laid out again.
  const laidOutAgain = await wall.evaluate(() => {
    const [view, hours] = [document.querySelector(".week-view"), document.querySelector<HTMLElement>(".week-view > .hours")];
    if (hours) hours.style.paddingBottom = "1px";
    return view?.scrollTop ?? 0;
  });
  assert.ok(Math.abs(laidOutAgain - 100) < 1, `${laidOutAgain} px`);

  // The household scrolls it before the page has kept its calendar. It asks the server only once it has.
  await wall.evaluate(() => { const view = document.querySelector(".week-view"); if (view) view.scrollTop = 40; });
  assert.equal(await wall.evaluate(() => (globalThis as unknown as { asked: { times: number } }).asked.times), 0);
  letGo();
  await answered(wall);
  const top = await wall.evaluate(() => document.querySelector(".week-view")?.scrollTop ?? 0);
  assert.ok(Math.abs(top - 40) < 1, `${top} px`);
});

/**
 * Has the server take its time over each calendar page that is asked for from here on: `until` says how long. The
 * browser's own routes do not see what a page with a service worker asks. The page's script, which is nearly all of it,
 * comes as long as `untilScript` says after the rest. Returns how many pages were asked for.
 */
function holdCalendarPages(t: TestContext, until: () => Promise<unknown>, untilScript?: () => Promise<unknown>) {
  let asked = 0;
  const { emit } = Server.prototype;
  t.mock.method(Server.prototype, "emit", function (this: Server, event: string, ...given: unknown[]) {
    if (event !== "request" || (given[0] as IncomingMessage).url?.split("?")[0] !== wallCalendarPath) return Reflect.apply(emit, this, [event, ...given]);
    asked++;
    void until().then(() => {
      if (untilScript) holdScript(given[1] as ServerResponse, untilScript);
      Reflect.apply(emit, this, [event, ...given]);
    });
    return true;
  });
  return () => asked;
}

function holdScript(response: ServerResponse, until: () => Promise<unknown>) {
  const { write, end } = response;
  let sent: Promise<unknown> = Promise.resolve();
  Object.assign(response, {
    write(body: Uint8Array, ...given: unknown[]) {
      const page = Buffer.from(body);
      const script = page.lastIndexOf("<script>");
      const before = script < 0 ? page.length : script;
      sent = sent.then(() => Reflect.apply(write, response, [page.subarray(0, before)]));
      if (before < page.length) sent = sent.then(until).then(() => Reflect.apply(write, response, [page.subarray(before)]));
      for (const each of given) if (typeof each === "function") each();
      return true;
    },
    end(...given: unknown[]) {
      void sent.then(() => Reflect.apply(end, response, given));
      return response;
    },
  });
}

/**
 * The most frames for which one half-drawn picture is excused: about half a second, as the player that counts them skips
 * some. The longest that one was seen to stay was seven frames of the recording. A black part that stays longer than the
 * limit counts as the page's own.
 */
const longestHalfDrawn = 12;

/**
 * The frames of a recorded page, each as the share of the window, or of a part of it at its full size, whose pixels are
 * those of none of `pictures`, or "black". The page of `reader` plays the recording. The recorder takes a picture of the
 * window every 40 ms without waiting for Firefox to finish drawing it, so it can have one half drawn, and repeats that
 * until it has the next: for two frames, and on a busy computer for more. As one page follows another, such a picture
 * has parts of both, so each pixel may be either's. What is black in the first two frames after the black is not
 * counted, nor in those that repeat the second, up to `longestHalfDrawn` in all. `leftBlack` is the most of it in one of
 * them, and `halfDrawn` how many frames had any.
 */
async function framesOf(video: string, pictures: Buffer[], reader: Page, part?: { x: number; y: number; width: number; height: number }) {
  return reader.evaluate(async ({ files: [recording, ...shown], part, longestHalfDrawn }) => {
    const { width, height } = part ?? { width: 640, height: 360 };
    const context = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("No canvas");
    const bytes = (base64: string) => Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
    const pixels = (source: CanvasImageSource) => {
      if (part) context.drawImage(source, part.x, part.y, width, height, 0, 0, width, height);
      else context.drawImage(source, 0, 0, width, height);
      return context.getImageData(0, 0, width, height).data;
    };
    const expected = await Promise.all(shown.map(async (picture) => pixels(await createImageBitmap(new Blob([bytes(picture)])))));
    const player = document.createElement("video");
    player.muted = true;
    // Of each frame, the box around what is counted, in the window's own pixels: from the left, from the top, its width and height.
    const boxes: string[] = [];
    const frames: ("black" | number)[] = [];
    let [leftBlack, halfDrawn] = [0, 0];
    let torn: Uint8ClampedArray | undefined;
    /** Whether a frame shows the picture of the one before it: the recording changes a pixel by a little at most. */
    const repeats = (frame: Uint8ClampedArray, before?: Uint8ClampedArray) => {
      let changed = 0;
      for (let index = 0; before && index < frame.length; index += 4) {
        if ([0, 1, 2].some((part) => Math.abs(frame[index + part] - before[index + part]) > 48)) changed++;
      }
      return before !== undefined && changed / (width * height) < 0.0005;
    };
    const look = () => {
      const frame = pixels(player);
      const black = (index: number) => [0, 1, 2].every((part) => frame[index + part] < 40);
      if (frame.every((_, index) => index % 4 !== 0 || black(index))) frames.push("black");
      else {
        const since = frames.length - 1 - frames.lastIndexOf("black");
        const mayBeTorn = frames.includes("black") && (since < 2 || since < longestHalfDrawn && repeats(frame, torn));
        const counts = [0, 0];
        let [left, top, right, bottom] = [width, height, 0, 0];
        for (let index = 0; index < frame.length; index += 4) {
          if (!expected.every((picture) => [0, 1, 2].some((part) => Math.abs(frame[index + part] - picture[index + part]) > 48))) continue;
          const excused = mayBeTorn && black(index);
          counts[excused ? 1 : 0]++;
          if (excused) continue;
          const [x, y] = [index / 4 % width, Math.floor(index / 4 / width)];
          [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x + 1), Math.max(bottom, y + 1)];
        }
        const scale = part ? 1 : player.videoWidth / width;
        boxes[frames.length] = [(part?.x ?? 0) + left * scale, (part?.y ?? 0) + top * scale, (right - left) * scale, (bottom - top) * scale].join(" ");
        const [differs, stillBlack] = counts.map((pixels) => pixels / (width * height));
        frames.push(differs);
        // A black that comes later begins anew.
        if (since === 0) [leftBlack, halfDrawn] = [0, 0];
        leftBlack = Math.max(leftBlack, stillBlack);
        if (stillBlack > 0) halfDrawn++;
        torn = mayBeTorn && stillBlack > 0 ? frame : undefined;
      }
      player.requestVideoFrameCallback(look);
    };
    player.requestVideoFrameCallback(look);
    const ended = new Promise((resolve, reject) => { player.onended = resolve; player.onerror = () => reject(new Error(player.error?.message)); });
    player.src = URL.createObjectURL(new Blob([bytes(recording)], { type: "video/webm" }));
    await player.play();
    await ended;
    return { frames, boxes, leftBlack, halfDrawn };
  }, { files: [readFileSync(video), ...pictures].map((bytes) => bytes.toString("base64")), part, longestHalfDrawn });
}

/** Says of each frame since the black that differs in more than `most` which it is, in how much, and where. */
function reportWrong(t: TestContext, what: string, { frames, boxes }: Pick<Awaited<ReturnType<typeof framesOf>>, "frames" | "boxes">, most: number) {
  const first = frames.lastIndexOf("black") + 1;
  const wrong = frames.flatMap((share, at) => at >= first && Number(share) > most ? [`${at - first + 1}: ${share} in the box ${boxes[at]}`] : []);
  if (wrong.length > 0) t.diagnostic(`${what} that differ by too much, counted from the black: ${wrong.join(", ")}`);
}

for (const [what, then, server] of [
  ["the changed calendar", "the page that replaces it", "answers"], ["the changed calendar", "the disconnected calendar", "is gone"],
  ["the calendar of a new day", "the page that replaces it", "answers"],
] as const) {
  test(`frame by frame, a touch shows ${what} as the black goes, and nothing but that until ${then} is there`, { timeout: 240_000 }, async (t) => {
    const recordings = mkdtempSync(join(tmpdir(), "openskyframe-recording-"));
    t.after(() => rmSync(recordings, { recursive: true, force: true }));
    const size = { width: 1920, height: 1080 };
    const { wall: first, admin, display, origin, dataDirectory, stopServer, restartServer } = await idleWall(t, { hasTouch: true, recordVideo: { dir: recordings, size } });
    await first.evaluate(async () => { await navigator.serviceWorker.ready; });
    // Four weeks from the next day reach into the next year, and their heading has room for its shorter form alone.
    const [newDay, morning, started] = [what !== "the changed calendar", Date.parse("2026-12-04T15:00:00Z"), householdNow()];
    if (newDay) stopHouseholdClock(morning);
    fillHousehold(dataDirectory, householdNow());
    const reader = await admin.context().newPage();

    // From each touch on the server, the network, and the browser's storage lock are slow, as on a slow computer. The page's
    // own clock stands still.
    let slow = false;
    const wait = (time: number) => new Promise<void>((resolve) => { setTimeout(resolve, slow ? time : 0); });
    await display.exposeFunction("slowly", () => wait(400));
    await display.addInitScript(() => {
      const { request } = LockManager.prototype as unknown as { request: (...asked: unknown[]) => Promise<unknown> };
      Object.assign(LockManager.prototype, {
        async request(...asked: unknown[]) {
          await (globalThis as unknown as { slowly(): Promise<void> }).slowly();
          return Reflect.apply(request, this, asked);
        },
      });
    });
    if (server === "answers") holdCalendarPages(t, () => wait(700), () => wait(300));

    /** Has the display go dark and wakes it, and checks every frame. Returns how much of the window a half-drawn picture left black. */
    async function wake(wall: Page) {
      const fingers = fingersOn(wall);
      await wall.goto(origin + wallCalendarPath + (newDay ? "?view=agenda" : ""));
      // Not the disconnected calendar, which has no links and can come first after the server was gone.
      // The event that is held daily is there on every date: the month's last day shows none of the next day's.
      await wall.locator(".calendar a[href]", { hasText: /Piano lesson|Dentist/ }).first().waitFor();
      await holdClock(wall);
      // The month fits the screen. The agenda is scrolled.
      if (newDay) await wall.evaluate(() => { for (const each of [document.scrollingElement, document.querySelector("main")]) if (each) each.scrollTop = 180; });
      const [at, left] = [[960, 540] as const, await places(wall)];
      if (newDay) assert.ok(left.includes(180));
      await goesDark(wall);
      await noMinuteBegins();
      rename("Orthodontist")(dataDirectory);
      if (newDay) stopHouseholdClock(morning + 24 * 60 * minutes);
      await jump(wall, 16_000);
      await showsReadOnly(wall);
      await answered(wall);
      // The black is in the recording, and so is the time that a slow computer takes for the next page.
      await wall.waitForTimeout(500);
      if (server === "is gone") await stopServer();
      slow = true;
      await fingers.press(at);
      // What is there for the first few frames alone is not in the picture that they are compared with.
      await wall.waitForTimeout(300);
      const shown = await wall.screenshot();
      assert.match(await readable(wall), /Orthodontist/);
      assert.doesNotMatch(await readable(wall), /Dentist/);
      await fingers.lift(at);
      await wall.clock.runFor(400);
      if (server === "answers") {
        await replaced(wall);
        assert.deepEqual(await places(wall), left);
      } else await wall.locator("[data-snapshot-calendar]", { hasText: "Orthodontist" }).waitFor();
      await wall.waitForTimeout(700);
      const last = await wall.screenshot();
      const heading = await wall.locator("h1").boundingBox();
      const video = await wall.video()?.path();
      assert.ok(video && heading);
      await wall.close();
      slow = false;

      const { frames, boxes, leftBlack, halfDrawn } = await framesOf(video, [shown, last], reader);
      const since = frames.slice(frames.lastIndexOf("black") + 1);
      const furthest = Math.max(...since.map(Number));
      const which = since.indexOf(furthest);
      t.diagnostic(`${since.length} frames since the black, of ${frames.length}; the furthest, frame ${which + 1}, differs in ${furthest} in the box ${boxes[frames.length - since.length + which]}, and ${leftBlack} of the window was still black in ${halfDrawn} frames after it`);
      // A month without its calendar differs in little more than a hundredth of the window. The agenda moves by more.
      const most = newDay ? 0.03 : 0.01;
      reportWrong(t, "the frames", { frames, boxes }, most);
      assert.ok(frames.includes("black"));
      assert.ok(since.length > (server === "answers" ? 25 : 10), `${since.length} frames`);
      assert.deepEqual(since.filter((share) => Number(share) > most), []);
      // Both pictures are one, so no frame shows what either lacks. The disconnected calendar says that it is one.
      if (server === "answers") assert.deepEqual(await difference(shown, last, reader), { sameSize: true, pixels: 0, box: "" });
      if (!newDay) return leftBlack;
      // The heading is too small a part of the window to tell by that.
      const part = { x: Math.round(heading.x), y: Math.round(heading.y), width: Math.round(heading.width), height: Math.round(heading.height) };
      const { frames: parts, boxes: partBoxes } = await framesOf(video, [shown, last], reader, part);
      const headings = parts.slice(parts.lastIndexOf("black") + 1);
      assert.ok(headings.length > 25, `${headings.length} frames of the heading`);
      t.diagnostic(`the heading differs in ${Math.max(...headings.map(Number))} at most`);
      reportWrong(t, "the frames of the heading", { frames: parts, boxes: partBoxes }, 0.15);
      // Neither the day before's heading nor a longer form of the new one.
      assert.deepEqual(headings.filter((share) => Number(share) > 0.15), []);
      return leftBlack;
    }

    // About one wake in five is recorded half drawn. A black part that the page itself draws is there in every wake.
    const [wakes, whole] = [6, 0.002];
    let leftBlack = await wake(first);
    for (let time = 1; time < wakes && leftBlack > whole; time++) {
      if (server === "is gone") await restartServer();
      if (newDay) stopHouseholdClock(morning);
      rename("Dentist")(dataDirectory);
      const wall = await display.newPage();
      // Later than the last touch of the page before it.
      await wall.clock.install({ time: started + time * 24 * 60 * minutes });
      leftBlack = await wake(wall);
    }
    assert.ok(leftBlack <= whole, `Part of the window stayed black in each of ${wakes} wakes, ${leftBlack} of it in the last`);
  });
}

// With its body there, the page could be painted as the stylesheet arrives, before its script has shown the calendar.
test("a calendar page has no body until its stylesheet has arrived", { timeout: 60_000 }, async (t) => {
  const { wall } = await idleWall(t);
  let letGo = () => {};
  const held = new Promise<void>((resolve) => { letGo = resolve; });
  let isAsked = () => {};
  const asked = new Promise<void>((resolve) => { isAsked = resolve; });
  const { emit } = Server.prototype;
  t.mock.method(Server.prototype, "emit", function (this: Server, event: string, ...given: unknown[]) {
    if (event !== "request" || (given[0] as IncomingMessage).url !== stylesheetPath) return Reflect.apply(emit, this, [event, ...given]);
    isAsked();
    void held.then(() => Reflect.apply(emit, this, [event, ...given]));
    return true;
  });
  await wall.reload({ waitUntil: "commit" });
  await asked;
  // The page has got as far as the script in its head, and no further.
  await wall.waitForFunction(() => document.querySelector('head > link[rel="stylesheet"] ~ script') !== null);
  assert.equal(await wall.evaluate(() => {
    const parsed = document.querySelectorAll("*");
    return parsed[parsed.length - 1].matches("head > script");
  }), true);
  letGo();
  await wall.locator(".calendar").waitFor();
});

test("a wall display that lost the server and has it back while it is dark opens the live calendar where it was scrolled to", { timeout: 90_000 }, async (t) => {
  const { wall, origin, dataDirectory, stopServer, restartServer } = await idleWall(t, { hasTouch: true });
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  await wall.goto(origin + wallCalendarPath + "?view=week");
  await wall.locator(".week-view").waitFor();
  // The hours of today's events decide how far the week scrolls: 122 px at the least.
  await wall.evaluate(() => { const view = document.querySelector(".week-view"); if (view) view.scrollTop = 100; });
  const left = await places(wall);
  assert.ok(left.includes(100));
  await goesDark(wall);
  await stopServer();
  await jump(wall, 16_000);
  await showsReadOnly(wall);
  rename("Orthodontist")(dataDirectory);
  await restartServer();
  for (let check = 0; check < 2; check++) await jump(wall, 16_000);
  await answered(wall);
  await wall.touchscreen.tap(960, 540);
  assert.match(await readable(wall), /Orthodontist/);
  assert.deepEqual(await places(wall), left);
  await wall.clock.runFor(400);
  await replaced(wall);
  assert.deepEqual(await places(wall), left);
});

test("a touch shows nothing of a held calendar once another window of the wall display has learned that its pairing was revoked", { timeout: 90_000 }, async (t) => {
  const { wall, display, origin, dataDirectory } = await idleWall(t, { hasTouch: true });
  await goesDark(wall);
  rename("Orthodontist")(dataDirectory);
  await jump(wall, 16_000);
  await showsReadOnly(wall);
  await answered(wall);
  const other = await display.newPage();
  await other.goto(origin + wallCalendarPath);
  await other.locator("[data-paired-calendar] a").first().waitFor();
  withDatabase(dataDirectory, (database) => { database.exec("DELETE FROM wall_display"); });
  await other.reload();
  await other.waitForFunction(() => localStorage.getItem("openskyframe.disconnectedCalendar") === null);

  const at = [960, 540] as const;
  const fingers = fingersOn(wall);
  await fingers.press(at);
  assert.equal(await wall.locator(dark).evaluateAll((layers) => layers.every((layer) => getComputedStyle(layer).opacity === "0")), true);
  assert.deepEqual([await wall.locator("main").isVisible(), await wall.locator("[data-region]:visible").count()], [false, 0]);
  assert.doesNotMatch(await readable(wall), /Orthodontist|Dentist|Choir practice/);
  await fingers.lift(at);
  await wall.clock.runFor(400);
  await wall.getByRole("heading", { name: "Connect this wall display" }).waitFor();
});

test("until the page is replaced, a tap, a drag and a key reach nothing on the calendar shown for reading only, nothing on it can be used or is announced as a control, and none of it is carried over", { timeout: 90_000 }, async (t) => {
  const { wall, dataDirectory, eventAt, told } = await idleWall(t, { hasTouch: true });
  const fingers = fingersOn(wall);
  const at = await eventAt();
  await goesDark(wall);
  rename("Orthodontist")(dataDirectory);
  await jump(wall, 16_000);
  await showsReadOnly(wall);
  await wall.evaluate(() => { (globalThis as unknown as { told: string[] }).told.length = 0; });

  let arrives = () => {};
  const waits = new Promise<void>((resolve) => { arrives = resolve; });
  const asked = holdCalendarPages(t, () => waits);
  await fingers.press(at);
  const semantics = await wall.locator("body").ariaSnapshot();
  assert.match(semantics, /Orthodontist/);
  // Playwright's own reading of the page leaves inert out of account.
  assert.deepEqual(await wall.locator("a[href], button, input:not([type=hidden]), select, textarea, summary").evaluateAll((controls) => controls.filter((control) => {
    (control as HTMLElement).focus();
    return !control.matches("[inert]") || document.activeElement === control;
  }).length), 0);
  const place = await places(wall);
  await fingers.lift(at);
  await wall.clock.runFor(400);
  // The browser waits 4 seconds for the page.
  while (asked() === 0) await new Promise((resolve) => { setTimeout(resolve, 20); });
  await fingers.press(at);
  await fingers.lift(at);
  await fingers.press(at);
  await fingers.move([at[0], at[1] - 200]);
  await fingers.lift([at[0], at[1] - 200]);
  for (const key of ["Tab", "Enter", "PageDown", "End"]) await wall.keyboard.press(key);
  await wall.mouse.click(at[0], at[1]);
  await wall.keyboard.down("Enter");
  assert.deepEqual([await told(), await places(wall)], [[], place]);
  assert.equal(await wall.evaluate(() => document.activeElement?.localName), "body");

  arrives();
  await replaced(wall);
  await wall.keyboard.up("Enter");
  await run(wall, 1000);
  assert.equal(asked(), 1);
  assert.equal(new URL(wall.url()).pathname, wallCalendarPath);
  assert.deepEqual([await places(wall), await wall.evaluate(() => document.activeElement?.localName)], [place, "body"]);
  assert.equal(await wall.locator(".idle-layer").count(), 0);
  await wall.getByRole("link", { name: "Orthodontist" }).first().tap();
  await wall.getByRole("heading", { name: "Orthodontist" }).waitFor();
});

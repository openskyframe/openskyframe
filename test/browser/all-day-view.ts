// A wall display on a day view or a week view with all-day events, for the browser tests of where such a view is
// scrolled to (#473): what it takes to open one, and what is measured on it.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { Page } from "playwright-core";
import { withDatabase } from "../recorded-household.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

export const date = "2027-06-23";
export const wide = { width: 1920, height: 1080 };
export const narrow = { width: 600, height: 1000 };
export const day = `/wall/calendar?view=day&date=${date}`;

export function addAllDay(dataDirectory: string, from: number, to: number, on = date) {
  const after = new Date(Date.parse(on) + 86_400_000).toISOString().slice(0, 10);
  withDatabase(dataDirectory, (database) => {
    const add = database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, 'all-day', ?, ?, ?, '', '', NULL)");
    for (let index = from; index <= to; index++) add.run(`8b9c0d1e-00${String(index).padStart(2, "0")}-4f60-8a9b-1c2d3e4f5a6b`, on, after, `Whole day ${index}`);
  });
}

export function removeAllDay(dataDirectory: string, from: number) {
  withDatabase(dataDirectory, (database) => { database.prepare("DELETE FROM native_calendar_events WHERE kind = 'all-day' AND CAST(substr(title, 11) AS INTEGER) >= ?").run(from); });
}

/** Every meal slot of the date filled, with the meal overlay shown. */
export function addMeals(dataDirectory: string) {
  withDatabase(dataDirectory, (database) => {
    const add = database.prepare("INSERT INTO meal_slots (date, slot, entry, revision) VALUES (?, ?, ?, ?)");
    for (const [index, [slot, entry]] of [["breakfast", "Pancakes and fruit"], ["lunch", "Leftover soup"], ["dinner", "Tacos, rice and salad"], ["snack", "Apples"]].entries()) {
      add.run(date, slot, entry, `9a8b7c6d-000${index}-4e5f-8a9b-0c1d2e3f4a5b`);
    }
    database.exec("INSERT INTO meal_overlay (singleton, shown) VALUES (1, 1)");
  });
}

export const settled = (page: Page) => page.evaluate(async () => { for (let frame = 0; frame < 6; frame++) await new Promise(requestAnimationFrame); });

export async function household(t: TestContext, viewport: { width: number; height: number }) {
  const { wall: paired, origin, dataDirectory, setTime } = await pairedEditingWall(t, { viewport: wide });
  const wall = await replaceWithNewPage(paired);
  await wall.setViewportSize(viewport);
  return { wall, origin, dataDirectory, setTime, open: async (address: string) => { await wall.goto(origin + address); await shown(wall); } };
}

export async function shown(wall: Page) {
  await wall.waitForFunction(() => document.querySelector("main")?.checkVisibility() && document.querySelector(".day-view, .week-view"));
  await settled(wall);
}

/** The view once it has that many all-day events, on a page that replaced the one before or on the same. */
export async function shows(wall: Page, count: number) {
  await wall.waitForFunction((count) => document.querySelectorAll(".all-day-region li").length === count && document.querySelector("main")?.checkVisibility(), count, { timeout: 30_000 });
  await settled(wall);
  return measured(wall);
}

export const measured = (page: Page) => page.evaluate(() => {
  const view = document.querySelector(".day-view, .week-view")!;
  const scroller = view.matches(".week-view") ? view : view.querySelector(".meals-and-hours")!;
  const datesFoot = view.querySelector("h2")!.getBoundingClientRect().bottom;
  const bar = document.querySelector("nav.navigation-bar")!.getBoundingClientRect().top;
  const foot = Math.min(scroller.getBoundingClientRect().bottom, bar);
  const hours = view.querySelector(".hours > li")!.getBoundingClientRect().top;
  return { scrollTop: scroller.scrollTop, shared: foot - datesFoot, room: foot - hours, hoursUnderDates: Math.round(hours - datesFoot) };
});

export const scrollTo = async (page: Page, top: number) => {
  await page.evaluate((top) => { (document.querySelector(".meals-and-hours, .week-view") as HTMLElement).scrollTop = top; }, top);
  await settled(page);
};

/** The hours have half of the height, as in a view that opens with more all-day events than fit in the other half. */
export const opensAtHalf = ({ shared, room }: Awaited<ReturnType<typeof measured>>, says: string) =>
  assert.ok(Math.abs(room - shared / 2) <= 4, `${says}: ${Math.round(room)} of ${Math.round(shared)} px for the hours`);

/** Has every page from now on drawn in this font, which is named first so that the machine's own does not matter. */
export async function drawnIn(page: Page, font: string) {
  await page.context().addInitScript((font) => {
    const name = () => { document.documentElement.style.fontFamily = `"${font}"`; };
    if (document.documentElement) name();
    else new MutationObserver((_, observer) => { if (document.documentElement) { name(); observer.disconnect(); } }).observe(document, { childList: true });
  }, font);
}

/** Whether the machine has the font, and the dates, or what is named instead, are drawn in it: as wide whichever font stands behind it. */
export const isDrawnIn = (page: Page, font: string, drawn = ".calendar") => page.evaluate(([font, drawn]) => {
  const brush = document.createElement("canvas").getContext("2d")!;
  const width = (family: string) => { brush.font = `600 18px ${family}`; return brush.measureText("Wednesday, September 30").width; };
  return width(`"${font}", monospace`) === width(`"${font}", serif`) && getComputedStyle(document.querySelector(drawn)!).fontFamily.includes(font);
}, [font, drawn]);

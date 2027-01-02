// With forced colours, as in a high-contrast mode, a month shows the same events by title as without them (#566), however
// low its weeks are: what forced colours draw round an event, a date's number and "+N more" lies inside the height that
// each has without them, and so takes no room from a week. Each keeps that boundary on all four sides (WCAG 1.4.11), on
// the live page and on the disconnected calendar, and each link stays touch sized.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { monthRoomAttribute, wallHooks } from "../../src/browser/wall-markup.ts";
import { defaultRegions, layoutProblems, prepareWallLayout, type RegionLayout, type RegionName } from "../../src/wall-layout.ts";
import { withDatabase } from "../recorded-household.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";
import { widgetFonts } from "./widget-layout.ts";

const on = (size: RegionLayout["size"]): RegionLayout => ({ on: true, size, placements: [] });
const [left, top, bottom] = [{ left: on("medium") }, { top: on("short") }, { bottom: on("short") }];
const layouts: Record<string, Partial<Record<RegionName, RegionLayout>>> = {
  "right": {},
  "left and right": left,
  "top and right": top,
  "left, top and right": { ...left, ...top },
  "all four": { ...left, ...top, ...bottom },
};

/** A day in the last week of June, for the server and the wall display alike. */
const householdNow = () => Date.parse("2027-06-30T17:00:00Z");
/** Six weeks and five: a date of each with one event, one with three, one with nine, and one in its last week, which is drawn as today. */
const months = {
  "2027-01": { weeks: 6, one: "2027-01-13", three: "2027-01-20", nine: "2027-01-07", today: "2027-01-31" },
  "2027-06": { weeks: 5, one: "2027-06-09", three: "2027-06-16", nine: "2027-06-24", today: "2027-06-30" },
} as const;

function fillMonths(dataDirectory: string) {
  withDatabase(dataDirectory, (database) => {
    const insert = database.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
      VALUES (?, 'timed', ?, ?, ?, '', '', 'America/Chicago')`);
    let id = 0;
    for (const { one, three, nine, today } of Object.values(months)) {
      for (const [date, count] of [[one, 1], [three, 3], [nine, 9], [today, 1]] as const) {
        for (let hour = 13; hour < 13 + count; hour++) {
          insert.run(`7a8b9c0d-${String(id++).padStart(4, "0")}-4f60-8a9b-1c2d3e4f5a6b`, `${date}T${hour}:00:00.000Z`, `${date}T${hour}:30:00.000Z`, `Practice ${hour - 12}`);
        }
      }
    }
  });
}

/**
 * What each date of the month draws in the font given, fitted anew with the colours the page has now: how many events by
 * title, its "+N more", and what is wrong with the boundaries and the touch sizes of what it draws. `links` is false for the
 * disconnected calendar, which has none, and where the lines of the grid alone are a date's boundary.
 */
function drawnMonth(wall: Page, { font, today, links }: { font: string; today: string; links: boolean }) {
  return wall.evaluate(async ({ font, today, links, moreHook, roomAttribute }) => {
    const calendar = document.querySelector<HTMLElement>(".calendar:has(> table)")!;
    const frames = async () => { for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame); };
    for (const was of calendar.querySelectorAll("[aria-current]")) was.removeAttribute("aria-current");
    calendar.querySelector(`.day-number[datetime="${today}"]`)!.setAttribute("aria-current", "date");
    document.documentElement.style.fontFamily = `"${font}"`;
    // The script fits the month as its calendar changes size, which other colours and another font alone do not do.
    calendar.style.width = "90%";
    await frames();
    calendar.style.width = "";
    await frames();

    const problems: string[] = [];
    const brush = document.createElement("canvas").getContext("2d")!;
    const width = (behind: string) => { brush.font = `600 18px "${font}", ${behind}`; return brush.measureText("Wednesday, September 30").width; };
    if (width("monospace") !== width("serif") || !getComputedStyle(calendar).fontFamily.includes(font)) problems.push(`${font} is not the font drawn`);
    const centre = document.querySelector("main")!;
    if (centre.scrollHeight > centre.clientHeight) problems.push(`the month scrolls by ${centre.scrollHeight - centre.clientHeight} px`);

    const sides = ["Top", "Right", "Bottom", "Left"] as const;
    const hasSide = (element: Element | null | undefined, side: typeof sides[number]) => {
      if (!element) return false;
      const style = getComputedStyle(element);
      return style[`border${side}Style`] !== "none" && parseFloat(style[`border${side}Width`]) >= 1;
    };
    const forced = matchMedia("(forced-colors: active)").matches;
    const rows = [...calendar.querySelectorAll("tbody > tr")];
    const dates = Object.fromEntries([...calendar.querySelectorAll<HTMLTableCellElement>("tbody td:not(.outside)")].map((cell) => {
      const date = cell.querySelector("time")!.getAttribute("datetime")!;
      const drawn = [...cell.querySelectorAll(".events > li")].filter((line) => line.checkVisibility());
      const more = drawn.find((line) => line.hasAttribute(moreHook));
      const number = cell.querySelector(".day-number")!;
      // An event, and "+N more", has its boundary on itself or on what it holds, as wide as it is.
      const bounded = drawn.map((line) => [line, line === more ? line.firstElementChild! : line.querySelector(":scope > strong > a") ?? line.querySelector(":scope > strong")!]);
      if (links) bounded.push([cell.firstElementChild!, number]);
      for (const [outer, inner] of bounded) {
        const says = `${date}, "${outer.textContent!.replace(/\s+/g, " ").trim()}"`;
        const without = sides.filter((side) => !hasSide(outer, side) && !hasSide(inner, side));
        if (forced && without.length) problems.push(`${says} has no boundary on its ${without.join(", ").toLowerCase()}`);
        const link = outer.matches("a") ? outer : outer.querySelector("a");
        if (Boolean(link) !== links) problems.push(`${says} is ${link ? "a link" : "no link"}`);
        const touch = link?.getBoundingClientRect();
        if (touch && (touch.height < 48 - 0.02 || touch.width < 48 - 0.02)) problems.push(`the link of ${says} is ${touch.width} x ${touch.height} px`);
        if (outer.getBoundingClientRect().bottom > cell.getBoundingClientRect().bottom + 0.1) problems.push(`${says} runs out of its date`);
      }
      // A date itself has the lines of the grid: its own, those of the dates beside and under it, or the calendar's edge.
      const row = rows.indexOf(cell.parentElement!);
      const beside = { Top: null, Left: null, Right: cell.nextElementSibling ?? calendar, Bottom: rows[row + 1]?.children[cell.cellIndex] ?? calendar };
      const opposite = { Top: "Bottom", Left: "Right", Right: "Left", Bottom: "Top" } as const;
      for (const side of sides) {
        const other = side === "Left" && cell.cellIndex === 0 ? calendar : beside[side];
        if (!hasSide(cell, side) && !hasSide(other, other === calendar ? side : opposite[side])) problems.push(`${date} has no line on its ${side.toLowerCase()}`);
      }
      return [date, `${drawn.length - (more ? 1 : 0)}${more ? ` ${more.textContent!.trim()}` : ""}`];
    }));
    return { dates, problems, spacing: calendar.getAttribute(roomAttribute), week: Math.round(rows[0].getBoundingClientRect().height * 100) / 100 };
  }, { font, today, links, moreHook: wallHooks.moreOnDate, roomAttribute: monthRoomAttribute });
}

async function addProfiles(admin: Page, origin: string) {
  await admin.goto(origin + "/admin/profiles");
  for (const name of ["Parent", "Teen"]) {
    await admin.getByLabel("Name", { exact: true }).fill(name);
    await admin.getByRole("button", { name: "Add profile" }).click();
    await admin.getByRole("link", { name: `Edit ${name}` }).waitFor();
  }
}

test("a month shows as many events by title on each date with forced colours as without, in weeks of every height, with a boundary on all four sides of each event, date and \"+N more\"", { timeout: 200_000 }, async (t) => {
  const { admin, origin, dataDirectory, wall: paired } = await pairedEditingWall(t, { now: householdNow });
  fillMonths(dataDirectory);
  let wall = paired;
  const problems: string[] = [];
  const titles: Record<string, string> = {};
  for (const filter of ["no filter", "the filter"]) {
    if (filter === "the filter") await addProfiles(admin, origin);
    for (const [layout, regions] of Object.entries(layouts)) {
      const stored = { ...defaultRegions, ...regions };
      assert.deepEqual(layoutProblems({ regions: stored }, []), [], `The layout editor accepts ${layout}`);
      withDatabase(dataDirectory, (database) => { prepareWallLayout(database).storeRegions(stored); });
      wall = await replaceWithNewPage(wall);
      for (const [month, { weeks, one, today }] of Object.entries(months)) {
        await wall.goto(`${origin}/wall/calendar?month=${month}`);
        await wall.locator("[data-paired-calendar] tbody").waitFor();
        assert.equal(await wall.locator("tbody > tr").count(), weeks);
        assert.equal(await wall.getByRole("form", { name: "Profile filter" }).count(), filter === "the filter" ? 1 : 0);
        for (const height of [1080, 1200]) {
          await wall.setViewportSize({ width: 1920, height });
          for (const font of widgetFonts) {
            const label = `${layout}, ${filter}, ${weeks} weeks, ${height} px high`;
            const look = { font, today, links: true };
            const without = await drawnMonth(wall, look);
            await wall.emulateMedia({ forcedColors: "active" });
            const forced = await drawnMonth(wall, look);
            await wall.emulateMedia({ forcedColors: "none" });
            problems.push(...[...without.problems, ...forced.problems].map((problem) => `${label}, ${font}: ${problem}`));
            for (const [date, drew] of Object.entries(without.dates)) {
              if (forced.dates[date] !== drew) problems.push(`${label}, ${font}: ${date} draws ${forced.dates[date]} with forced colours and ${drew} without`);
            }
            titles[label] = forced.dates[one];
            t.diagnostic(`${label}, ${font}: weeks of ${without.week} px, ${without.spacing}; one event ${without.dates[one]}`);
          }
        }
      }
    }
  }
  assert.deepEqual(problems, [], `${problems.length} problems`);
  // Two of the layouts where the weeks have room for one line and no more.
  assert.equal(titles["left and right, the filter, 6 weeks, 1080 px high"], "1");
  assert.equal(titles["left, top and right, the filter, 5 weeks, 1080 px high"], "1");
});

test("the disconnected calendar shows a month's events by title with forced colours as without, with a boundary on all four sides of each event, date and \"+N more\"", { timeout: 90_000 }, async (t) => {
  const household = await pairedEditingWall(t, { now: householdNow });
  const { admin, origin, dataDirectory } = household;
  fillMonths(dataDirectory);
  await addProfiles(admin, origin);
  withDatabase(dataDirectory, (database) => { prepareWallLayout(database).storeRegions({ ...defaultRegions, ...layouts["all four"] }); });
  const wall = await replaceWithNewPage(household.wall);
  // So high that a week has room for one line and no more, without the live page's filter and navigation bar.
  await wall.setViewportSize({ width: 1920, height: 1090 });
  await wall.goto(`${origin}/wall/calendar?month=2027-01`);
  await wall.waitForFunction(() => (localStorage.getItem("openskyframe.disconnectedCalendar") ?? "").includes("Practice"));
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  await household.stopServer();
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor({ timeout: 25_000 });
  await wall.locator("td .day-number").first().waitFor();
  const { one, nine, today } = months["2027-01"];
  for (const font of widgetFonts) {
    const look = { font, today, links: false };
    const without = await drawnMonth(wall, look);
    await wall.emulateMedia({ forcedColors: "active" });
    const forced = await drawnMonth(wall, look);
    await wall.emulateMedia({ forcedColors: "none" });
    assert.deepEqual([without.problems, forced.problems], [[], []], font);
    assert.deepEqual(forced.dates, without.dates, font);
    assert.equal(forced.spacing, "close", font);
    assert.equal(forced.dates[one], "1", font);
    assert.match(forced.dates[nine], /\+\d more$/, font);
    t.diagnostic(`${font}: weeks of ${forced.week} px, ${forced.spacing}`);
  }
});

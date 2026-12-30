// The month view fits the wall display's screen (#134): at 1920 x 1080 its weeks share the room between the toolbar,
// or the profile filter bar, and the navigation bar that floats over the foot of the centre, and the centre never
// scrolls. Each date draws as many entries as its week holds and "+N more" for the rest, with five weeks and six, with
// and without the filter bar, with a profile hidden, with nothing in the month at all, and with the calendar alone.
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { prepareWallLayout } from "../../src/wall-layout.ts";
import { withDatabase } from "../recorded-household.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

/** The gap the centre keeps above the navigation bar, as DESIGN.md's frame gap. */
const gap = 16;

type Fit = {
  centreScrolls: number;
  room: number;
  calendarBottom: number;
  rows: number[];
  dates: {
    date: string; entries: number; drawn: number; more: string | null; moreName: string | null; moreHeight: number; inside: boolean; clear: boolean;
    lines: { height: number; lines: number }[];
  }[];
  empty: { top: number; bottom: number; numbersBottom: number } | null;
};

/** How the month is laid out: the room for it, each week's height and what each date draws. */
async function fitOf(wall: Page): Promise<Fit> {
  await wall.locator("[data-paired-calendar] tbody").waitFor();
  // The script fits the month as the page loads, and again once the fonts have laid it out.
  await wall.evaluate(() => document.fonts.ready);
  await wall.waitForTimeout(200);
  return await wall.evaluate((gap) => {
    const centre = document.querySelector("main")!;
    const calendar = document.querySelector<HTMLElement>("[data-paired-calendar]")!;
    const bar = document.querySelector("main ~ .navigation-bar")!;
    const top = calendar.getBoundingClientRect().top;
    const rows = [...calendar.querySelectorAll("tbody > tr")].map((row) => row.getBoundingClientRect().height);
    const drawn = (element: Element) => element.checkVisibility();
    const dates = [...calendar.querySelectorAll<HTMLElement>("tbody td:not(.outside)")].map((cell) => {
      const box = cell.getBoundingClientRect();
      const entries = [...cell.querySelectorAll(".events > li:not([data-more-on-date])")];
      const more = cell.querySelector("[data-more-on-date]");
      const shown = more && drawn(more) ? more : null;
      const shownEntries = [...cell.querySelectorAll(".events > li")].filter(drawn).map((entry) => entry.getBoundingClientRect());
      const inside = shownEntries.every((entry) => entry.bottom <= box.bottom + 0.5 && entry.right <= box.right + 0.5);
      // Nothing it draws lies over another, or over its number.
      const parts = [cell.querySelector(".day-number")!.getBoundingClientRect(), ...shownEntries];
      const clear = parts.every((one, at) => parts.slice(at + 1).every((other) =>
        one.right <= other.left || other.right <= one.left || one.bottom <= other.top || other.bottom <= one.top));
      return {
        date: cell.querySelector("time")!.getAttribute("datetime")!,
        entries: entries.length,
        drawn: entries.filter(drawn).length,
        more: shown?.textContent?.trim() ?? null,
        moreName: shown?.querySelector("a")?.getAttribute("aria-label") ?? null,
        moreHeight: shown?.getBoundingClientRect().height ?? 0,
        inside,
        clear,
        // Each entry it draws, as tall as it is and as many lines as its words take.
        lines: entries.filter(drawn).map((entry) => {
          const words = document.createRange();
          words.selectNodeContents(entry.querySelector("strong")!);
          // A line starts where a piece of the words lies wholly under the line before it.
          const pieces = [...words.getClientRects()].filter((piece) => piece.width > 0).sort((one, other) => one.top - other.top);
          let lines = 0;
          let bottom = -Infinity;
          for (const piece of pieces) {
            if (piece.top >= bottom - 1) lines++;
            bottom = Math.max(bottom, piece.bottom);
          }
          return { height: entry.getBoundingClientRect().height, lines };
        }),
      };
    });
    const empty = calendar.querySelector(".empty");
    const lastWeek = [...calendar.querySelectorAll("tbody > tr:last-child .day-number")];
    return {
      centreScrolls: centre.scrollHeight - centre.clientHeight,
      room: bar.getBoundingClientRect().top - gap - top,
      calendarBottom: calendar.getBoundingClientRect().bottom - top,
      rows,
      dates,
      empty: empty && {
        top: empty.getBoundingClientRect().top - top,
        bottom: empty.getBoundingClientRect().bottom - top,
        numbersBottom: Math.max(...lastWeek.map((number) => number.getBoundingClientRect().bottom)) - top,
      },
    };
  }, gap);
}

/** The month fits: the centre does not scroll, the weeks share the room, and every date's hidden entries are counted. */
function assertFits(fit: Fit, label: string, weeks: number) {
  assert.ok(fit.centreScrolls <= 0, `${label}: the centre scrolls by ${fit.centreScrolls} px`);
  assert.equal(fit.rows.length, weeks, label);
  assert.ok(Math.abs(fit.calendarBottom - fit.room) <= 1, `${label}: the calendar ends at ${fit.calendarBottom} px, the room at ${fit.room} px`);
  assert.ok(Math.max(...fit.rows) - Math.min(...fit.rows) <= 1, `${label}: the weeks are ${fit.rows.join(", ")} px tall`);
  for (const date of fit.dates) {
    assert.ok(date.inside, `${label}: ${date.date} draws past its week`);
    assert.ok(date.clear, `${label}: ${date.date} draws one thing over another`);
    // An entry is one line, touch tall, whatever the length of its title (#134).
    for (const line of date.lines) assert.deepEqual(line, { height: 48, lines: 1 }, `${label}: ${date.date}'s entry`);
    const hidden = date.entries - date.drawn;
    if (hidden === 0) {
      assert.equal(date.more, null, `${label}: ${date.date}`);
      continue;
    }
    assert.equal(date.more, `+${hidden} more`, `${label}: ${date.date}`);
    assert.match(date.moreName ?? "", new RegExp(`^\\+${hidden} more: ${hidden} events?, `), `${label}: ${date.date}`);
    assert.ok(date.moreHeight >= 48, `${label}: ${date.date}'s "+N more" is ${date.moreHeight} px tall`);
  }
}

/** Adds four timed events, and two all-day ones, to a date of each week of May and June 2027. */
function crowd(dataDirectory: string) {
  const database = new DatabaseSync(join(dataDirectory, "household.sqlite3"));
  try {
    const insert = database.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
      VALUES (?, ?, ?, ?, ?, '', '', ?)`);
    let id = 0;
    const next = () => `7a8b9c0d-${String(id++).padStart(4, "0")}-4f60-8a9b-1c2d3e4f5a6b`;
    for (const day of ["2027-05-01", "2027-05-05", "2027-05-12", "2027-05-19", "2027-05-26", "2027-05-31",
      "2027-06-02", "2027-06-09", "2027-06-16", "2027-06-23", "2027-06-30"]) {
      for (const [hour, title] of [["14", "Swimming"], ["16", "Optician"], ["18", "Football practice"], ["20", "Choir"]]) {
        insert.run(next(), "timed", `${day}T${hour}:00:00.000Z`, `${day}T${hour}:45:00.000Z`, title, "America/Chicago");
      }
      const following = new Date(`${day}T00:00:00Z`);
      following.setUTCDate(following.getUTCDate() + 1);
      for (const title of ["School trip", "Grandparents visit"]) insert.run(next(), "all-day", day, following.toISOString().slice(0, 10), title, null);
    }
    // One date with a single entry, which its week holds whole.
    insert.run(next(), "timed", "2027-06-10T15:00:00.000Z", "2027-06-10T16:00:00.000Z", "Dentist", "America/Chicago");
  } finally {
    database.close();
  }
}

async function addProfiles(admin: Page, origin: string) {
  await admin.goto(origin + "/admin/profiles");
  for (const name of ["Parent", "Teen"]) {
    await admin.getByLabel("Name", { exact: true }).fill(name);
    await admin.getByRole("button", { name: "Add profile" }).click();
    await admin.getByRole("link", { name: `Edit ${name}` }).waitFor();
  }
}

const may = "/wall/calendar?month=2027-05";
const june = "/wall/calendar?month=2027-06";

test("an empty month of five weeks and of six fits the screen, with and without the filter bar and with a profile hidden, and says it has nothing inside its grid", { timeout: 120_000 }, async (t) => {
  const { admin, origin, wall: paired } = await pairedEditingWall(t);
  let wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 1920, height: 1080 });

  const check = async (label: string) => {
    for (const [address, weeks] of [[may, 6], [june, 5]] as const) {
      await wall.goto(origin + address);
      const fit = await fitOf(wall);
      assertFits(fit, `${label}, ${weeks} weeks`, weeks);
      // The line that says so lies at the foot of the last week, under its dates' numbers.
      assert.ok(fit.empty, `${label}, ${weeks} weeks: the month says it has nothing`);
      assert.ok(fit.empty.top >= fit.empty.numbersBottom, `${label}, ${weeks} weeks: the line covers the last week's numbers`);
      assert.ok(fit.empty.bottom <= fit.calendarBottom, `${label}, ${weeks} weeks: the line is outside the grid`);
    }
  };
  await check("no profiles");

  await addProfiles(admin, origin);
  wall = await replaceWithNewPage(wall, origin + june);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.getByRole("form", { name: "Profile filter" }).waitFor();
  await check("filter bar");

  await wall.goto(origin + june);
  await wall.getByRole("button", { name: "Hide events for Teen" }).click();
  await wall.getByText("Hidden: events for Teen.", { exact: true }).waitFor();
  await check("a profile hidden");
});

test("a busy month of five weeks and of six fits the screen, with and without the filter bar and with a profile hidden: each date draws what its week holds and \"+N more\" for the rest", { timeout: 120_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  const { admin, origin } = household;
  crowd(household.dataDirectory);
  let wall = await replaceWithNewPage(household.wall);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  const drawnPerWeek: Record<string, number[]> = {};

  const check = async (label: string) => {
    for (const [address, weeks] of [[may, 6], [june, 5]] as const) {
      await wall.goto(origin + address);
      const fit = await fitOf(wall);
      assertFits(fit, `${label}, ${weeks} weeks`, weeks);
      const crowded = fit.dates.filter(({ entries }) => entries === 6);
      assert.ok(crowded.length >= 5, `${label}, ${weeks} weeks`);
      // A crowded date hides some of its six entries and counts them.
      for (const date of crowded) assert.ok(date.drawn < 6 && date.more !== null, `${label}, ${weeks} weeks: ${date.date}`);
      drawnPerWeek[`${label}, ${weeks} weeks`] = crowded.map(({ drawn }) => drawn);
      // The date with one entry draws it.
      if (address === june) assert.equal(fit.dates.find(({ date }) => date === "2027-06-10")?.drawn, 1, label);
    }
  };
  await check("no profiles");

  await addProfiles(admin, origin);
  wall = await replaceWithNewPage(wall, origin + june);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.getByRole("form", { name: "Profile filter" }).waitFor();
  await check("filter bar");

  await wall.goto(origin + june);
  await wall.getByRole("button", { name: "Hide events for Teen" }).click();
  await wall.getByText("Hidden: events for Teen.", { exact: true }).waitFor();
  await check("a profile hidden");

  // With the calendar alone, which scrolls the window and not the centre, the month fits the window as it fits the centre.
  withDatabase(household.dataDirectory, (database) => { prepareWallLayout(database).switchCalendarOnly(true); });
  wall = await replaceWithNewPage(wall, origin + may);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  const alone = await fitOf(wall);
  assertFits(alone, "the calendar alone, 6 weeks", 6);
  assert.ok(await wall.evaluate(() => document.documentElement.scrollHeight <= innerHeight), "the calendar alone: the window scrolls");

  // A taller week draws at least as much as a lower one.
  assert.ok(drawnPerWeek["no profiles, 5 weeks"][0] >= drawnPerWeek["filter bar, 6 weeks"][0]);
  t.diagnostic(`entries a crowded date draws: ${JSON.stringify(drawnPerWeek)}`);
});

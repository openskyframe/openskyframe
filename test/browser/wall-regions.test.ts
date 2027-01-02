// The regions and the clock where only a browser can show them: laid out at the reference frame's size beside the
// calendar and the navigation bar, gone on a smaller screen, and the clock running on the wall display's script.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { sizes } from "../../src/design-tokens.ts";
import { defaultRegions, prepareWallLayout, type RegionSize } from "../../src/wall-layout.ts";
import { withDatabase } from "../recorded-household.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

type Box = { x: number; y: number; width: number; height: number };

function intersect(one: Box, other: Box) {
  return one.x < other.x + other.width && other.x < one.x + one.width && one.y < other.y + other.height && other.y < one.y + one.height;
}

/**
 * Every region shown, the navigation bar and the calendar's centre, each by name with its box as Firefox laid it out.
 * The centre is taken as what it draws of the calendar and its toolbar inside its own padding, which ends a gap above a
 * navigation bar that floats over its foot.
 */
async function boxes(wall: Page) {
  const named: [string, Box | null][] = [
    ["navigation bar", await wall.getByRole("navigation", { name: "Navigation bar" }).boundingBox()],
    ["calendar", await wall.locator("main").evaluate((centre) => {
      const box = centre.getBoundingClientRect();
      const style = getComputedStyle(centre);
      const [x, y] = [box.left + parseFloat(style.paddingLeft), box.top + parseFloat(style.paddingTop)];
      const bar = centre.parentElement!.querySelector("main ~ .navigation-bar");
      return { x, y, width: box.right - parseFloat(style.paddingRight) - x, height: (bar ? bar.getBoundingClientRect().top - 16 : box.bottom) - y };
    })],
  ];
  for (const region of await wall.getByRole("complementary").all()) {
    if (await region.isVisible()) named.push([String(await region.getAttribute("aria-label")), await region.boundingBox()]);
  }
  return named.map(([name, box]) => {
    assert.ok(box, `Expected the ${name} to be laid out`);
    return { name, box };
  });
}

test("at 1920 by 1080 with all four regions on at their largest, no two of the navigation bar, the regions and the calendar intersect in either navigation position, and the calendar keeps at least 1,120 by 620", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t);
  withDatabase(dataDirectory, (database) => prepareWallLayout(database).storeRegions({
    top: { on: true, size: "tall", placements: [] },
    right: { on: true, size: "wide", placements: defaultRegions.right.placements },
    bottom: { on: true, size: "tall", placements: [] },
    left: { on: true, size: "wide", placements: [] },
  }));
  let wall = paired;

  for (const position of ["Bottom", "Top"] as const) {
    // Stored directly, as the regions are: the layout editor would refuse a right region that needs more than the
    // five units tall top and bottom regions leave it, and the widgets clipped there are no part of this test.
    withDatabase(dataDirectory, (database) => database.prepare("UPDATE wall_layout SET navigation_position = ?, revision = ?")
      .run(position.toLowerCase(), `moved-${position}`));
    wall = await replaceWithNewPage(wall);
    await wall.setViewportSize({ width: 1920, height: 1080 });
    await wall.goto(origin + "/wall/calendar?month=2027-06");
    await wall.locator("[data-paired-calendar]").waitFor();

    const laidOut = await boxes(wall);
    assert.deepEqual(laidOut.map(({ name }) => name).sort(),
      ["Bottom region", "Left region", "Right region", "Top region", "calendar", "navigation bar"], position);
    for (const [index, one] of laidOut.entries()) {
      for (const other of laidOut.slice(index + 1)) {
        assert.equal(intersect(one.box, other.box), false, `${position}: the ${one.name} ${JSON.stringify(one.box)} meets the ${other.name} ${JSON.stringify(other.box)}`);
      }
    }
    const calendar = laidOut.find(({ name }) => name === "calendar")?.box;
    assert.ok(calendar && calendar.width >= 1120 && calendar.height >= 620, `${position}: the calendar is ${JSON.stringify(calendar)}`);
    for (const { name, box } of laidOut) {
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 1920 && box.y + box.height <= 1080, `${position}: the ${name} ${JSON.stringify(box)} leaves the frame`);
    }
  }
});

test("at 1920 by 1080 in calendar-only mode, switched on from the navigation bar, the calendar is wider than with the default layout and does not intersect the navigation bar", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.goto(origin + "/wall/calendar?month=2027-06");
  await wall.locator("[data-paired-calendar]").waitFor();
  const withRegions = (await boxes(wall)).find(({ name }) => name === "calendar")?.box;
  assert.ok(withRegions, "Expected the calendar to be laid out");
  assert.equal(await wall.getByRole("complementary", { name: "Right region" }).isVisible(), true);

  await wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("button", { name: "Hide widgets" }).click();
  await wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("button", { name: "Show widgets" }).waitFor();

  assert.equal(new URL(wall.url()).search, "?month=2027-06");
  assert.equal(await wall.getByRole("complementary").count(), 0);
  const laidOut = await boxes(wall);
  assert.deepEqual(laidOut.map(({ name }) => name), ["navigation bar", "calendar"]);
  const [bar, calendar] = laidOut.map(({ box }) => box);
  assert.ok(calendar.width > withRegions.width, `Expected the calendar wider than ${withRegions.width}px, it is ${calendar.width}px`);
  assert.equal(intersect(bar, calendar), false, `The navigation bar ${JSON.stringify(bar)} meets the calendar ${JSON.stringify(calendar)}`);
});

test("at a viewport of 1280 by 720 no region is displayed, and the calendar and the navigation bar are", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 1280, height: 720 });
  await wall.goto(origin + "/wall/calendar?month=2027-06");
  await wall.locator("[data-paired-calendar]").waitFor();

  assert.equal(await wall.locator("[data-region]").count(), 1, "Expected the default right region in the page");
  assert.equal(await wall.locator("[data-region]").isVisible(), false);
  assert.equal(await wall.locator("[data-paired-calendar]").isVisible(), true);
  assert.equal(await wall.getByRole("navigation", { name: "Navigation bar" }).isVisible(), true);
});

// The height a window needs to show the top and bottom regions that are on beside the calendar's least height: the
// frame's margins, the navigation bar as tall as it is drawn, the gap above it, and each region's height and gap.
function endRegionsBreakpoint(bar: number, ...regions: (keyof typeof sizes.frame.endRegion)[]) {
  const { margin, gap, calendar, endRegion } = sizes.frame;
  return calendar.height + 2 * margin + bar + gap + regions.reduce((total, size) => total + endRegion[size] + gap, 0);
}

test("the navigation bar is drawn as tall as the frame counts it, and a top or bottom region is shown from the height that leaves the calendar its least height, and hidden 1 px below it", { timeout: 120_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t);
  let wall = paired;
  const combinations: [string, (keyof typeof sizes.frame.endRegion)[], { on: boolean; size: RegionSize }, { on: boolean; size: RegionSize }][] = [
    ["a short top region", ["short"], { on: true, size: "short" }, { on: false, size: "tall" }],
    ["a medium bottom region", ["medium"], { on: false, size: "tall" }, { on: true, size: "medium" }],
    ["a tall top region and a short bottom region", ["tall", "short"], { on: true, size: "tall" }, { on: true, size: "short" }],
  ];
  for (const [named, shown, top, bottom] of combinations) {
    withDatabase(dataDirectory, (database) => prepareWallLayout(database).storeRegions({
      top: { ...top, placements: [] }, bottom: { ...bottom, placements: [] },
      right: { on: false, size: "wide", placements: [] }, left: { on: false, size: "wide", placements: [] },
    }));
    wall = await replaceWithNewPage(wall);
    await wall.setViewportSize({ width: 1920, height: 1080 });
    await wall.goto(origin + "/wall/calendar?month=2027-06");
    await wall.locator("[data-paired-calendar]").waitFor();
    const bar = await wall.getByRole("navigation", { name: "Navigation bar" }).boundingBox();
    assert.equal(bar?.height, sizes.frame.navigationBar, `${named}: the navigation bar is drawn ${bar?.height} px tall`);

    const breakpoint = endRegionsBreakpoint(sizes.frame.navigationBar, ...shown);
    await wall.setViewportSize({ width: 1920, height: breakpoint - 1 });
    await wall.waitForFunction(() => [...document.querySelectorAll("[data-region]")].every((region) => getComputedStyle(region).display === "none"));
    await wall.setViewportSize({ width: 1920, height: breakpoint });
    await wall.getByRole("complementary").first().waitFor();
    const laidOut = await boxes(wall);
    assert.equal(laidOut.filter(({ name }) => name.endsWith("region")).length, shown.length, `${named} at ${breakpoint} px`);
    const calendar = laidOut.find(({ name }) => name === "calendar")?.box;
    assert.ok(calendar && calendar.height >= sizes.frame.calendar.height, `${named} at ${breakpoint} px: the calendar is ${JSON.stringify(calendar)}`);
  }
});

// In a narrow window the navigation bar wraps its links onto more rows, and a region is shown only from the height
// that leaves the calendar its least height under the bar as tall as it is drawn.
test("in a window 600 px wide, where the navigation bar wraps onto more rows, a short top region is shown from the height that leaves the calendar its least height under the bar as drawn, and hidden 1 px below it", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t);
  withDatabase(dataDirectory, (database) => prepareWallLayout(database).storeRegions({
    top: { on: true, size: "short", placements: [] }, bottom: { on: false, size: "tall", placements: [] },
    right: { on: false, size: "wide", placements: [] }, left: { on: false, size: "wide", placements: [] },
  }));
  const wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 600, height: 1080 });
  await wall.goto(origin + "/wall/calendar?month=2027-06");
  await wall.locator("[data-paired-calendar]").waitFor();
  const drawn = (await wall.getByRole("navigation", { name: "Navigation bar" }).boundingBox())?.height ?? 0;
  assert.ok(drawn > sizes.frame.navigationBar, `Expected the navigation bar to wrap at 600 px wide, it is ${drawn} px tall`);
  const breakpoint = Math.ceil(endRegionsBreakpoint(drawn, "short"));
  const top = wall.getByRole("complementary", { name: "Top region" });

  // Below it, and above the breakpoint the bar's one row would give.
  await wall.setViewportSize({ width: 600, height: breakpoint - 1 });
  await top.waitFor({ state: "hidden" });
  await wall.setViewportSize({ width: 600, height: breakpoint });
  await top.waitFor();
  const calendar = (await boxes(wall)).find(({ name }) => name === "calendar")?.box;
  assert.ok(calendar && calendar.height >= sizes.frame.calendar.height, `At ${breakpoint} px: the calendar is ${JSON.stringify(calendar)}`);
});

test("the clock shows the time the server's household clock gives, on a wall display whose own clock is hours out, and advances to the next minute", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin, now } = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  // The wall display's clock reads seven hours and some seconds behind the server's.
  await wall.clock.install({ time: now() - 7 * 60 * 60 * 1000 - 23_456 });
  const opened = now();
  await wall.goto(origin + "/wall/calendar");
  const time = wall.locator("[data-clock-time]");
  await time.waitFor();
  const shown = (await time.innerText()).replace(/\s/g, " ");

  const household = (instant: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" })
    .format(instant).replace(/\s/g, " ");
  const possible = [household(opened - 60_000), household(opened), household(now())];
  assert.ok(possible.includes(shown), `The clock shows ${shown}; the server's household time was ${possible.join(" to ")}`);

  // The minutes around the load, in order, as the household reads them.
  const minutes = Array.from({ length: 8 }, (_, index) => household(opened + (index - 3) * 60_000));
  const next = minutes[minutes.indexOf(shown) + 1];
  await wall.clock.fastForward(60_000);
  await wall.waitForFunction((before) => document.querySelector("[data-clock-time]")?.textContent?.replace(/\s/g, " ") !== before, shown);
  assert.equal((await time.innerText()).replace(/\s/g, " "), next);
});

test("with the server stopped, the disconnected calendar page shows the right region with nothing to tap, the clock advances, and an entry whose end has passed is no longer shown", { timeout: 90_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory, stopServer, now: householdTime } = await pairedEditingWall(t);
  const minute = 60_000;
  const now = householdTime();
  // One event that ends in two minutes, and one in an hour.
  const ending = new Date(now + 2 * minute).toISOString();
  withDatabase(dataDirectory, (database) => database.exec(`
    INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES
      ('ending', 'timed', '${new Date(now - 10 * minute).toISOString()}', '${ending}', 'Short call', '', '', 'America/Chicago'),
      ('later', 'timed', '${new Date(now + 60 * minute).toISOString()}', '${new Date(now + 90 * minute).toISOString()}', 'Long walk', '', '', 'America/Chicago');`));
  const wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.clock.install({ time: now });
  await wall.goto(origin + "/wall/calendar");
  await wall.locator("[data-paired-calendar]").waitFor();
  await wall.waitForFunction(() => localStorage.getItem("openskyframe.disconnectedCalendar")?.includes("data-region"));

  await stopServer();
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor({ timeout: 25_000 });

  const region = wall.getByRole("complementary", { name: "Right region" });
  await region.waitFor();
  assert.deepEqual(await region.locator("[data-widget]").evaluateAll((widgets) => widgets.map((widget) => widget.getAttribute("data-widget"))),
    ["clock", "upcoming", "agenda"]);
  assert.equal(await region.locator("a, form, button, input").count(), 0);
  const upNext = (endsAt: number) => region.locator(`[data-widget="upcoming"] [data-entry][data-entry-ends-at="${endsAt}"]`);
  assert.equal(await upNext(Date.parse(ending)).isVisible(), true);
  const time = region.locator("[data-clock-time]");
  await wall.waitForFunction(() => document.querySelector("[data-clock-time]")?.textContent !== "");
  const before = await time.innerText();

  await wall.clock.fastForward(3 * minute);
  await wall.waitForFunction((shown) => document.querySelector("[data-clock-time]")?.textContent !== shown, before);
  await upNext(Date.parse(ending)).waitFor({ state: "hidden" });
  assert.equal(await upNext(now + 90 * minute).isVisible(), true);
});

// The skip link takes a place of its own at the top of the frame while it has focus, so the centre, which scrolls
// what it holds when the frame holds regions, is shorter then by the skip link's height. A calendar that is taller
// than the centre only while the skip link shows lets the centre scroll only until Tab has left the skip link (#306).
// The calendar is the agenda's, whose height is its own: the month's weeks share whatever height the centre has (#134).
test("Tab from the skip link reaches the centre's first control and focus stays there, when the centre scrolls only while the skip link shows", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.goto(origin + "/wall/calendar?view=agenda&date=2027-06-01");
  await wall.locator("[data-paired-calendar]").waitFor();

  // The calendar's own height depends on the fonts, and with some it is taller than the centre at 1080 high, so the
  // window is made tall enough that the centre, with the skip link in its place, still holds the calendar.
  const room = await wall.evaluate(() => {
    const centre = document.querySelector("main")!;
    const skipLink = document.querySelector<HTMLElement>(".skip-link")!;
    const filler = centre.appendChild(document.createElement("div"));
    filler.style.height = "5000px";
    const calendar = centre.scrollHeight - 5000;
    filler.remove();
    skipLink.focus();
    const withSkipLink = centre.clientHeight;
    skipLink.blur();
    return withSkipLink - calendar;
  });
  if (room < 0) await wall.setViewportSize({ width: 1920, height: 1080 - room });

  // Content added to the end of the centre makes the calendar exactly as tall as halfway between the centre's height
  // with the skip link in its place and without it.
  const heights = await wall.evaluate(() => {
    const centre = document.querySelector("main")!;
    const skipLink = document.querySelector<HTMLElement>(".skip-link")!;
    const without = centre.clientHeight;
    skipLink.focus();
    const withSkipLink = centre.clientHeight;
    skipLink.blur();
    const filler = centre.appendChild(document.createElement("div"));
    filler.style.height = "5000px";
    const rest = centre.scrollHeight - 5000;
    filler.style.height = `${Math.round((without + withSkipLink) / 2 - rest)}px`;
    const scrollsWithout = centre.scrollHeight > centre.clientHeight;
    skipLink.focus();
    const scrollsWithSkipLink = centre.scrollHeight > centre.clientHeight;
    skipLink.blur();
    return { without, withSkipLink, scrollsWithout, scrollsWithSkipLink };
  });
  assert.ok(heights.withSkipLink < heights.without, `Expected the skip link to shorten the centre: ${JSON.stringify(heights)}`);
  assert.deepEqual([heights.scrollsWithout, heights.scrollsWithSkipLink], [false, true], `Expected the centre to scroll only while the skip link shows: ${JSON.stringify(heights)}`);

  const focused = () => wall.evaluate(() => new Promise<string>((resolve) => {
    // Read once Firefox has laid the page out again after the move of focus.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const element = document.activeElement;
      resolve(!element || element === document.body ? "nothing" : `${element.localName} "${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim()}"`);
    }));
  }));
  await wall.evaluate(() => {
    const start = document.body.insertBefore(document.createElement("span"), document.body.firstChild);
    start.tabIndex = 0;
    start.focus();
  });
  await wall.keyboard.press("Tab");
  assert.equal(await focused(), 'a "Skip to main content"');
  await wall.keyboard.press("Tab");
  assert.equal(await focused(), 'a "Month"');
});

// The regions and the clock where only a browser can show them: laid out at the reference frame's size beside the
// calendar and the navigation bar, gone on a smaller screen, and the clock running on the wall display's script.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { defaultRegions, prepareWallLayout } from "../../src/wall-layout.ts";
import { withDatabase } from "../recorded-household.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

type Box = { x: number; y: number; width: number; height: number };

function intersect(one: Box, other: Box) {
  return one.x < other.x + other.width && other.x < one.x + one.width && one.y < other.y + other.height && other.y < one.y + one.height;
}

/** Every region shown, the navigation bar and the calendar's centre, each by name with its box as Firefox laid it out. */
async function boxes(wall: Page) {
  const named: [string, Box | null][] = [
    ["navigation bar", await wall.getByRole("navigation", { name: "Navigation bar" }).boundingBox()],
    ["calendar", await wall.locator("main").boundingBox()],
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
  const { admin, wall: paired, origin, dataDirectory } = await pairedEditingWall(t);
  withDatabase(dataDirectory, (database) => prepareWallLayout(database).storeRegions({
    top: { on: true, size: "tall", placements: [] },
    right: { on: true, size: "wide", placements: defaultRegions.right.placements },
    bottom: { on: true, size: "tall", placements: [] },
    left: { on: true, size: "wide", placements: [] },
  }));
  let wall = paired;

  for (const position of ["Bottom", "Top"] as const) {
    await admin.getByLabel("Navigation bar position").selectOption({ label: position });
    await admin.getByRole("button", { name: "Save wall layout" }).click();
    await admin.getByRole("status").filter({ hasText: "Wall layout saved." }).waitFor();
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

test("the clock shows the time the server's household clock gives, on a wall display whose own clock is hours out, and advances to the next minute", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  // The wall display's clock reads seven hours and some seconds behind the server's.
  await wall.clock.install({ time: Date.now() - 7 * 60 * 60 * 1000 - 23_456 });
  const opened = Date.now();
  await wall.goto(origin + "/wall/calendar");
  const time = wall.locator("[data-clock-time]");
  await time.waitFor();
  const shown = (await time.innerText()).replace(/\s/g, " ");

  const household = (instant: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" })
    .format(instant).replace(/\s/g, " ");
  const possible = [household(opened - 60_000), household(opened), household(Date.now())];
  assert.ok(possible.includes(shown), `The clock shows ${shown}; the server's household time was ${possible.join(" to ")}`);

  // The minutes around the load, in order, as the household reads them.
  const minutes = Array.from({ length: 8 }, (_, index) => household(opened + (index - 3) * 60_000));
  const next = minutes[minutes.indexOf(shown) + 1];
  await wall.clock.fastForward(60_000);
  await wall.waitForFunction((before) => document.querySelector("[data-clock-time]")?.textContent?.replace(/\s/g, " ") !== before, shown);
  assert.equal((await time.innerText()).replace(/\s/g, " "), next);
});

// The skip link takes a place of its own at the top of the frame while it has focus, so the centre, which scrolls
// what it holds when the frame holds regions, is shorter then by the skip link's height. A calendar that is taller
// than the centre only while the skip link shows lets the centre scroll only until Tab has left the skip link (#306).
test("Tab from the skip link reaches the centre's first control and focus stays there, when the centre scrolls only while the skip link shows", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.goto(origin + "/wall/calendar?month=2027-06");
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

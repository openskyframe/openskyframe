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

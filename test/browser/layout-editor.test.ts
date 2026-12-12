// The layout editor in administration, where only a browser can show it: driven by the keyboard alone, its widgets
// dragged by touch and with a mouse, and seen from a paired wall display.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

/** The accessible name of the focused control: its aria-label, or the text of the label it is in. */
function focusedName(page: Page) {
  return page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    if (!element || element === document.body) return "";
    const label = "labels" in element ? (element as HTMLSelectElement).labels?.[0]?.firstChild?.textContent : undefined;
    return (element.getAttribute("aria-label") ?? label ?? element.textContent ?? "").trim();
  });
}

/** Presses Tab until the control with the accessible name given has the focus. */
async function tabTo(page: Page, name: string) {
  for (let presses = 0; presses < 60; presses += 1) {
    await page.keyboard.press("Tab");
    if (await focusedName(page) === name) return;
  }
  assert.fail(`Tab never reached “${name}”`);
}

test("a layout is built and saved with the keyboard alone, and a paired wall display shows it within one check on the month it was showing", { timeout: 60_000 }, async (t) => {
  const { admin, wall: paired, origin } = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.clock.install();
  await wall.goto(origin + "/wall/calendar?month=2027-07");
  await wall.locator("[data-paired-calendar]").waitFor();
  assert.equal(await wall.locator('[data-region="left"]').count(), 0);

  await admin.goto(origin + "/admin/layout");
  await tabTo(admin, "Turn on the left region");
  await admin.keyboard.press("Enter");
  await admin.getByRole("button", { name: "Turn off the left region" }).waitFor();
  await tabTo(admin, "Remove Up next from the right region");
  await admin.keyboard.press("Enter");
  await admin.getByRole("button", { name: "Add widget to the left region" }).waitFor();
  // Up next is the one widget the left region offers now, so the choice already holds it.
  await tabTo(admin, "Add widget to the left region");
  await admin.keyboard.press("Enter");
  await admin.getByRole("button", { name: "Remove Up next from the left region" }).waitFor();
  await tabTo(admin, "Navigation bar position");
  await admin.keyboard.type("T");
  assert.equal(await admin.getByLabel("Navigation bar position").inputValue(), "top");
  await tabTo(admin, "Save wall layout");
  await admin.keyboard.press("Enter");
  await admin.getByRole("status").filter({ hasText: "Wall layout saved." }).waitFor();

  await wall.clock.fastForward(15_000);
  await wall.locator('[data-region="left"] [data-widget="upcoming"]').waitFor();
  assert.equal(new URL(wall.url()).searchParams.get("month"), "2027-07");
  assert.equal(await wall.locator('[data-region="right"] [data-widget="upcoming"]').count(), 0);
  const [bar, calendar] = [await wall.getByRole("navigation", { name: "Navigation bar" }).boundingBox(), await wall.locator("[data-paired-calendar]").boundingBox()];
  assert.ok(bar && calendar && bar.y + bar.height <= calendar.y, "Expected the navigation bar above the calendar");
});

/** The names of the widgets the editor lists in the region given, in the draft's order. */
function draftOrder(page: Page, region: string) {
  return page.locator(`[data-layout-region="${region}"] [data-layout-widget]`).evaluateAll((items) => items.map((item) => item.getAttribute("data-layout-widget")));
}

/** The types of the widgets a wall display, opened afresh on the calendar, shows in the right region, in order. */
async function wallOrder(wall: Page, origin: string) {
  const opened = await replaceWithNewPage(wall, origin + "/wall/calendar");
  const types = await opened.locator('[data-region="right"] [data-widget]').evaluateAll((items) => items.map((item) => item.getAttribute("data-widget")));
  return { page: opened, types };
}

/** The middle of an element, and a point just inside its top edge, where the page shows it. */
async function pointsOf(page: Page, selector: string) {
  const element = page.locator(selector);
  await element.scrollIntoViewIfNeeded();
  const box = await element.boundingBox();
  assert.ok(box, `Expected ${selector} to be shown`);
  return { middle: { x: box.x + box.width / 2, y: box.y + box.height / 2 }, top: { x: box.x + box.width / 2, y: box.y + 4 } };
}

/** A touch on the handle given, moved to the point given and lifted there: the pointer events a touch screen sends. */
async function dragByTouch(page: Page, handle: string, to: { x: number; y: number }) {
  const from = (await pointsOf(page, handle)).middle;
  const touch = { pointerId: 7, pointerType: "touch", isPrimary: true, button: 0, bubbles: true, cancelable: true, composed: true };
  await page.locator(handle).dispatchEvent("pointerdown", { ...touch, clientX: from.x, clientY: from.y, buttons: 1 });
  await page.locator(handle).dispatchEvent("pointermove", { ...touch, clientX: to.x, clientY: to.y, buttons: 1 });
  await page.locator(handle).dispatchEvent("pointerup", { ...touch, clientX: to.x, clientY: to.y, buttons: 0 });
}

async function dragByMouse(page: Page, handle: string, to: { x: number; y: number }) {
  const from = (await pointsOf(page, handle)).middle;
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
}

test("dragging a widget's handle by touch or with a mouse reorders the draft, which is stored only by Save, refuses a region its type does not allow, and without JavaScript there is no handle and the move buttons work", { timeout: 90_000 }, async (t) => {
  const home = await pairedEditingWall(t);
  const { admin, origin } = home;
  // Tall enough to show the whole editor, so that a drag needs no scrolling.
  await admin.setViewportSize({ width: 1920, height: 3600 });
  await admin.goto(origin + "/admin/layout");

  // Each handle is touch sized and named for its widget.
  for (const name of ["Clock", "Up next", "Today"]) {
    const handle = admin.getByRole("button", { name: `Drag ${name} in the right region`, exact: true });
    const box = await handle.boundingBox();
    assert.ok(box && box.width >= 48 && box.height >= 48, `Expected the handle of ${name} to be at least 48 by 48, got ${JSON.stringify(box)}`);
  }

  const todayHandle = '[data-layout-widget="Today"] .layout-drag-handle';
  const aboveClock = async () => (await pointsOf(admin, '[data-layout-region="right"] [data-layout-widget="Clock"]')).top;
  await dragByTouch(admin, todayHandle, await aboveClock());
  await admin.waitForFunction(() => document.querySelector("[data-layout-widget]")?.getAttribute("data-layout-widget") === "Today");
  assert.deepEqual(await draftOrder(admin, "right"), ["Today", "Clock", "Up next"]);
  const afterTouch = await wallOrder(home.wall, origin);
  assert.deepEqual(afterTouch.types, ["clock", "upcoming", "agenda"], "Expected nothing stored before Save");

  await admin.goto(origin + "/admin/layout");
  assert.deepEqual(await draftOrder(admin, "right"), ["Clock", "Up next", "Today"]);
  await dragByMouse(admin, todayHandle, await aboveClock());
  await admin.waitForFunction(() => document.querySelector("[data-layout-widget]")?.getAttribute("data-layout-widget") === "Today");
  assert.deepEqual(await draftOrder(admin, "right"), ["Today", "Clock", "Up next"]);
  const beforeSave = await wallOrder(afterTouch.page, origin);
  assert.deepEqual(beforeSave.types, ["clock", "upcoming", "agenda"], "Expected nothing stored before Save");
  await admin.getByRole("button", { name: "Save wall layout" }).click();
  await admin.getByRole("status").filter({ hasText: "Wall layout saved." }).waitFor();
  const afterSave = await wallOrder(beforeSave.page, origin);
  assert.deepEqual(afterSave.types, ["agenda", "clock", "upcoming"]);

  // The agenda declares no size in a row: dropped on the top region, it leaves the draft as it was and says why.
  const opened = admin.url();
  await dragByMouse(admin, todayHandle, (await pointsOf(admin, '[data-layout-region="top"]')).middle);
  await admin.getByRole("status").filter({ hasText: "Today cannot be placed in the top region." }).waitFor();
  assert.equal(admin.url(), opened);
  assert.deepEqual(await draftOrder(admin, "right"), ["Today", "Clock", "Up next"]);
  assert.deepEqual(await draftOrder(admin, "top"), []);

  const withoutScript = await home.adminWithoutJavaScript();
  await withoutScript.goto(origin + "/admin/layout");
  assert.equal(await withoutScript.getByRole("button", { name: /^Drag / }).count(), 0);
  await withoutScript.getByRole("button", { name: "Move later: Today in the right region" }).click();
  await withoutScript.getByRole("button", { name: "Move earlier: Today in the right region" }).waitFor();
  assert.deepEqual(await draftOrder(withoutScript, "right"), ["Clock", "Today", "Up next"]);
});

test("at a paired wall display a widget is removed and saved with the wall PIN, and the calendar that follows shows the change", { timeout: 60_000 }, async (t) => {
  const { admin, wall: paired, origin } = await pairedEditingWall(t);
  await admin.goto(origin + "/admin");
  await admin.getByLabel("Wall PIN", { exact: true }).fill("2468");
  await admin.getByRole("button", { name: "Set wall PIN" }).click();
  await admin.getByRole("status").filter({ hasText: "Wall PIN saved." }).waitFor();

  const wall = await replaceWithNewPage(paired, origin + "/wall/calendar");
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.locator('[data-region="right"] [data-widget="upcoming"]').waitFor();
  await wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Edit layout" }).click();
  await wall.getByRole("heading", { name: "Wall layout", exact: true, level: 1 }).waitFor();
  await wall.getByRole("button", { name: "Remove Up next from the right region" }).click();
  await wall.getByRole("button", { name: "Add widget to the right region" }).waitFor();
  await wall.getByLabel("Wall PIN", { exact: true }).fill("2468");
  await wall.getByRole("button", { name: "Save wall layout" }).click();

  await wall.locator("[data-paired-calendar]").waitFor();
  assert.equal(new URL(wall.url()).pathname, "/wall/calendar");
  await wall.locator('[data-region="right"] [data-widget="clock"]').waitFor();
  assert.equal(await wall.locator('[data-widget="upcoming"]').count(), 0);
  // The PIN authorized that one save: the wall display holds no session, and the editor asks for it again.
  assert.deepEqual((await wall.context().cookies()).map(({ name }) => name), ["__Host-openskyframe-wall"]);
});

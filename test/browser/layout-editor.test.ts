// The layout editor in administration, where only a browser can show it: driven by the keyboard alone, its widgets
// dragged by touch and with a mouse, and seen from a paired wall display.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Page } from "playwright-core";
import { pairedEditingWall, replaceWithNewPage, type HouseholdOptions } from "./support.ts";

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

/** A paired wall display on its calendar, with a wall PIN set, and every error its pages raise from here on. */
async function wallWithPin(t: TestContext, options: HouseholdOptions = {}) {
  const household = await pairedEditingWall(t, options);
  const { admin, origin } = household;
  await admin.goto(origin + "/admin");
  await admin.getByLabel("Wall PIN", { exact: true }).fill("2468");
  await admin.getByRole("button", { name: "Set wall PIN" }).click();
  await admin.getByRole("status").filter({ hasText: "Wall PIN saved." }).waitFor();

  const wall = await replaceWithNewPage(household.wall);
  const errors: string[] = [];
  wall.on("pageerror", (error) => errors.push(error.message));
  await wall.goto(origin + "/wall/calendar");
  await wall.locator("[data-paired-calendar]").waitFor();
  return { ...household, wall, errors };
}

/** Opens the layout editor from the navigation bar of a wall display's calendar. */
async function openWallEditor(wall: Page) {
  await wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Edit layout" }).click();
  await wall.getByRole("heading", { name: "Wall layout", exact: true, level: 1 }).waitFor();
}

/** Saves the draft at a wall display with the wall PIN, and waits for the calendar that follows. */
async function saveAtWall(wall: Page) {
  await wall.getByLabel("Wall PIN", { exact: true }).fill("2468");
  await wall.getByRole("button", { name: "Save wall layout" }).click();
  await wall.locator("[data-paired-calendar]").waitFor();
  assert.equal(new URL(wall.url()).pathname, "/wall/calendar");
}

test("at a paired wall display each widget has a handle named for it, dragging one reorders the draft, which is stored only by Save with the wall PIN, and a drop on a region its type does not allow changes nothing and says why", { timeout: 60_000 }, async (t) => {
  const { admin, wall, origin, errors } = await wallWithPin(t);
  // Tall enough to show the whole editor, so that a drag needs no scrolling.
  await wall.setViewportSize({ width: 1920, height: 3600 });
  await openWallEditor(wall);
  assert.deepEqual(await draftOrder(wall, "right"), ["Clock", "Up next", "Today"]);
  // The last script of the page has run once the page has loaded.
  await wall.waitForLoadState("load");
  assert.deepEqual(errors, []);
  for (const name of ["Clock", "Up next", "Today"]) {
    const handle = wall.getByRole("button", { name: `Drag ${name} in the right region`, exact: true });
    assert.equal(await handle.count(), 1, `Expected a handle for ${name}`);
    const box = await handle.boundingBox();
    assert.ok(box && box.width >= 48 && box.height >= 48, `Expected the handle of ${name} to be at least 48 by 48, got ${JSON.stringify(box)}`);
  }

  const todayHandle = '[data-layout-widget="Today"] .layout-drag-handle';
  await dragByMouse(wall, todayHandle, (await pointsOf(wall, '[data-layout-region="right"] [data-layout-widget="Clock"]')).top);
  await wall.waitForFunction(() => document.querySelector("[data-layout-widget]")?.getAttribute("data-layout-widget") === "Today");
  assert.deepEqual(await draftOrder(wall, "right"), ["Today", "Clock", "Up next"]);
  await admin.goto(origin + "/admin/layout");
  assert.deepEqual(await draftOrder(admin, "right"), ["Clock", "Up next", "Today"], "Expected nothing stored before Save");

  const opened = wall.url();
  await dragByMouse(wall, todayHandle, (await pointsOf(wall, '[data-layout-region="top"]')).middle);
  await wall.getByRole("status").filter({ hasText: "Today cannot be placed in the top region." }).waitFor();
  assert.equal(wall.url(), opened);
  assert.deepEqual(await draftOrder(wall, "right"), ["Today", "Clock", "Up next"]);
  assert.deepEqual(await draftOrder(wall, "top"), []);

  await saveAtWall(wall);
  await wall.locator('[data-region="right"] [data-widget="agenda"]').waitFor();
  assert.deepEqual(await wall.locator('[data-region="right"] [data-widget]').evaluateAll((items) => items.map((item) => item.getAttribute("data-widget"))),
    ["agenda", "clock", "upcoming"]);
  assert.deepEqual(errors, []);
});

/**
 * Presses the handle and moves the pointer to the part of an element that `at` names, by way of the edge of the window
 * for as long as that part is out of view, which scrolls the page. Lifts it there.
 */
async function dragOutOfView(wall: Page, handle: string, target: string, at: "top" | "middle") {
  const from = (await pointsOf(wall, handle)).middle;
  await wall.mouse.move(from.x, from.y);
  await wall.mouse.down();
  const { height } = wall.viewportSize()!;
  const to = async () => {
    const box = await wall.locator(target).boundingBox();
    assert.ok(box, `Expected ${target} to be shown`);
    return { x: box.x + box.width / 2, y: at === "top" ? box.y + 4 : box.y + box.height / 2 };
  };
  let place = await to();
  for (let moves = 0; place.y < 70 || place.y > height - 70; moves += 1) {
    assert.ok(moves < 300, `Expected the drag to scroll to ${target}`);
    // A finger is never quite still.
    await wall.mouse.move(place.x, place.y < 70 ? 10 + moves % 2 : height - 10 - moves % 2);
    place = await to();
  }
  await wall.mouse.move(place.x, place.y, { steps: 4 });
  await wall.mouse.up();
}

for (const { width, height, textSize } of [{ width: 1920, height: 1080, textSize: 100 }, { width: 400, height: 900, textSize: 200 }]) {
  test(`at a wall display ${width} by ${height} with text at ${textSize}%, each handle holds its whole label, a drag scrolls to a place out of view, and the reason of a refused drop is in view`, { timeout: 90_000 }, async (t) => {
    const { wall, origin } = await wallWithPin(t, { viewport: { width, height }, textSize });
    await wall.goto(origin + "/wall/layout");
    const todayHandle = '[data-layout-widget="Today"] .layout-drag-handle';
    await wall.locator(todayHandle).waitFor();
    for (const font of ["Liberation Sans", "DejaVu Sans"]) {
      const room = await wall.evaluate((font) => {
        document.documentElement.style.fontFamily = `"${font}"`;
        return Array.from(document.querySelectorAll<HTMLElement>(".layout-drag-handle"), (handle) => {
          const label = document.createRange();
          label.selectNodeContents(handle);
          const [text, box] = [label.getBoundingClientRect(), handle.getBoundingClientRect()];
          return Math.min(text.left - box.left, box.right - text.right, text.top - box.top, box.bottom - text.bottom);
        });
      }, font);
      assert.equal(room.length, 3);
      assert.ok(Math.min(...room) >= 4, `Expected every label inside its handle in ${font}, got ${room.join(", ")} px around it`);
    }

    await dragOutOfView(wall, todayHandle, '[data-layout-region="right"] [data-layout-widget="Clock"]', "top");
    await wall.waitForFunction(() => document.querySelector("[data-layout-widget]")?.getAttribute("data-layout-widget") === "Today");
    assert.deepEqual(await draftOrder(wall, "right"), ["Today", "Clock", "Up next"]);

    await wall.locator(todayHandle).waitFor();
    await dragOutOfView(wall, todayHandle, '[data-layout-region="top"]', "middle");
    const reason = wall.getByRole("status").filter({ hasText: "Today cannot be placed in the top region." });
    await reason.waitFor();
    const box = await reason.boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= height, `Expected the reason in view, got ${JSON.stringify(box)}`);
  });
}

test("at a paired wall display a widget is removed and saved with the wall PIN, and the calendar that follows shows the change", { timeout: 60_000 }, async (t) => {
  const { wall } = await wallWithPin(t, { viewport: { width: 1920, height: 1080 } });
  await wall.locator('[data-region="right"] [data-widget="upcoming"]').waitFor();
  await openWallEditor(wall);
  await wall.getByRole("button", { name: "Remove Up next from the right region" }).click();
  await wall.getByRole("button", { name: "Add widget to the right region" }).waitFor();
  await saveAtWall(wall);

  await wall.locator('[data-region="right"] [data-widget="clock"]').waitFor();
  assert.equal(await wall.locator('[data-widget="upcoming"]').count(), 0);
  // The PIN authorized that one save: the wall display holds no session, and the editor asks for it again.
  assert.deepEqual((await wall.context().cookies()).map(({ name }) => name), ["__Host-openskyframe-wall"]);
});

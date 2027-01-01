// The layout editor at a wall display with a changed draft, pressed while the server is lost (#472). No press ends on
// the browser's own error page, and the wall PIN stays off everything the browser keeps. The series review and the
// confirmation that deletes a list are in lost-server-passwords.test.ts.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Page } from "playwright-core";
import {
  assertNoErrorPage, firstCheck, focusedName, keptBy, pairedEditingWall, postsOf, pressInPage, whileWaiting, replaceWithNewPage, serverSilentAfterPress, serverSlowToAnswer, tabTo,
} from "./support.ts";

const pin = "86420975";
const connectionLost = "Calendar connection lost. Saving is paused until the server answers. The draft is kept.";
const waiting = "Waiting for the server to answer.";
const stepNotMade = "The server did not answer, so the last step was not made.";
const maySaved = "The server did not answer. The change may not have been saved. Type the wall PIN again to save.";

/** The names of the widgets the editor lists in the right region, in the draft's order. */
function draftOrder(wall: Page) {
  return wall.locator('[data-layout-region="right"] [data-layout-widget]').evaluateAll((items) => items.map((item) => item.getAttribute("data-layout-widget")));
}

/** Drags the widget Today with the mouse to just above the widget Clock. */
async function dragTodayAboveClock(wall: Page) {
  await dragAt(wall, await dragPlaces(wall));
}

async function dragPlaces(wall: Page) {
  const handle = await wall.locator('[data-layout-widget="Today"] .layout-drag-handle').boundingBox();
  const clock = await wall.locator('[data-layout-region="right"] [data-layout-widget="Clock"]').boundingBox();
  assert.ok(handle && clock);
  return { handle, clock };
}

async function dragAt(wall: Page, { handle, clock }: Awaited<ReturnType<typeof dragPlaces>>) {
  await wall.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await wall.mouse.down();
  await wall.mouse.move(clock.x + clock.width / 2, clock.y + 4, { steps: 4 });
  await wall.mouse.up();
}

/**
 * The layout editor at a wall display with a changed draft: Up next is removed, and Clock and Today are left. The page's
 * first question to the server is answered, so that whatever follows within 15 seconds comes before the next.
 */
async function editorWithDraft(t: TestContext) {
  const household = await pairedEditingWall(t);
  const { admin, origin } = household;
  await admin.goto(origin + "/admin");
  await admin.getByLabel("Wall PIN", { exact: true }).fill(pin);
  await admin.getByRole("button", { name: "Set wall PIN" }).click();
  await admin.getByRole("status").filter({ hasText: "Wall PIN saved." }).waitFor();
  const wall = await replaceWithNewPage(household.wall);
  // Tall enough to show the whole editor, so that a drag needs no scrolling.
  await wall.setViewportSize({ width: 1920, height: 3600 });
  await wall.goto(origin + "/wall/layout");
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  const checked = wall.waitForResponse((response) => new URL(response.url()).pathname === "/wall/layout").then(() => firstCheck(wall));
  await wall.getByRole("button", { name: "Remove Up next from the right region" }).click();
  await wall.getByRole("button", { name: "Add widget to the right region" }).waitFor();
  await (await checked).finished();
  assert.deepEqual(await draftOrder(wall), ["Clock", "Today"]);
  return { ...household, wall };
}

/**
 * Gives the editor its drag handles. At a wall display the editor's own script does not start: a page has one scope for
 * all its scripts, and the wall script before it has declared the same names. So it is run here in a scope of its own.
 */
async function addDragHandles(wall: Page) {
  const script = await wall.evaluate(async () => (await fetch("/layout-editor.js")).text());
  if (await wall.locator(".layout-drag-handle").count() === 0) await wall.evaluate("(() => {" + script + "})()");
  await wall.locator('[data-layout-widget="Today"] .layout-drag-handle').waitFor();
}

/** The names of the editor's buttons that can be pressed, as the browser tells a screen reader. */
function pressable(wall: Page) {
  return wall.locator("form.layout-editor button").evaluateAll((buttons) => buttons
    .filter((button) => !(button as HTMLButtonElement).disabled && button.getAttribute("aria-disabled") !== "true").map((button) => button.getAttribute("aria-label")));
}

for (const press of ["a drag", "a step"] as const) {
  test(`in the layout editor with a changed draft, ${press} made after the server stopped and before the editor says so leaves it on screen with its draft, then no button can be pressed and nothing dragged, and once the server is back a step and a Save with the wall PIN store that draft`, { timeout: 120_000 }, async (t) => {
    const { wall, stopServer, restartServer } = await editorWithDraft(t);
    await addDragHandles(wall);
    const status = wall.getByRole("status").filter({ hasText: connectionLost });
    const moveToday = wall.getByRole("button", { name: "Move earlier: Today in the right region" });
    const all = await pressable(wall);
    assert.ok(all.length > 20);
    const pinField = wall.getByLabel("Wall PIN", { exact: true });
    await tabTo(wall, moveToday);
    await pinField.fill(pin);
    await moveToday.focus();
    const posts = postsOf(wall);

    await stopServer();
    if (press === "a drag") await dragTodayAboveClock(wall);
    else await wall.keyboard.press("Enter");

    // Not only after its next check, which can be 15 seconds away.
    await status.waitFor({ timeout: 5_000 });
    await assertNoErrorPage(wall, press);
    assert.equal(await status.innerText(), stepNotMade + " It can be made again. The wall PIN has to be typed again. " + connectionLost);
    assert.equal(await pinField.inputValue(), "", "the wall PIN stays typed");
    assert.deepEqual(await draftOrder(wall), ["Clock", "Today"]);
    assert.deepEqual(posts, ["/wall/layout"]);

    // Every button, the drag handles among them, and the focus stays where it was.
    assert.deepEqual(await pressable(wall), []);
    const boundaries = await wall.locator("form.layout-editor button").evaluateAll((buttons) => buttons.map((button) => getComputedStyle(button).borderTopStyle));
    assert.deepEqual([...new Set(boundaries)], ["dashed"], "Expected every button to look as one that cannot be pressed");
    if (press === "a step") assert.equal(await focusedName(wall), "Move earlier: Today in the right region");
    await moveToday.focus();
    await wall.keyboard.press("Enter");
    await wall.getByRole("button", { name: "Remove Clock from the right region" }).click({ force: true });
    await wall.getByLabel("Wall PIN", { exact: true }).fill(pin);
    await wall.keyboard.press("Enter");
    await wall.getByRole("button", { name: "Save wall layout" }).click({ force: true });
    await dragTodayAboveClock(wall);
    await wall.waitForTimeout(500);
    assert.deepEqual(posts, ["/wall/layout"], "Expected no post while the editor is paused");
    assert.deepEqual(await draftOrder(wall), ["Clock", "Today"]);
    assert.equal(await status.isVisible(), true);
    await moveToday.focus();

    await restartServer();
    await status.waitFor({ state: "hidden", timeout: 15_000 });
    await wall.getByRole("status").filter({ hasText: stepNotMade }).waitFor();
    assert.deepEqual(await pressable(wall), all);
    assert.equal(await focusedName(wall), "Move earlier: Today in the right region");
    // Nothing was sent by itself.
    await wall.waitForTimeout(1_000);
    assert.deepEqual(posts, ["/wall/layout"]);
    assert.deepEqual(await draftOrder(wall), ["Clock", "Today"]);

    await wall.keyboard.press("Enter");
    await wall.getByRole("button", { name: "Move earlier: Clock in the right region" }).waitFor();
    assert.deepEqual(await draftOrder(wall), ["Today", "Clock"]);
    await wall.getByLabel("Wall PIN", { exact: true }).fill(pin);
    await wall.getByRole("button", { name: "Save wall layout" }).click();
    await wall.locator("[data-paired-calendar]").waitFor();
    assert.deepEqual(await wall.locator('[data-region="right"] [data-widget]').evaluateAll((items) => items.map((item) => item.getAttribute("data-widget"))),
      ["agenda", "clock"]);
    assert.equal((await keptBy(wall)).includes(pin), false);
  });
}

test("a Save with the wall PIN that the server stores and then answers nothing leaves the layout editor on screen, which does not say that nothing was changed, and once the server answers a second Save finds the draft stored", { timeout: 120_000 }, async (t) => {
  const server = serverSilentAfterPress(t, "/wall/layout");
  const { wall } = await editorWithDraft(t);
  await addDragHandles(wall);
  const places = await dragPlaces(wall);
  await wall.getByLabel("Wall PIN", { exact: true }).fill(pin);

  const withheld = server.fallSilentAtPress();
  await wall.getByRole("button", { name: "Save wall layout" }).focus();
  await pressInPage(wall, "Save wall layout");
  assert.equal(await withheld, 303);
  // While the page waits it says so, keeps the focus, and takes neither a step nor a drag for another post.
  const held = await whileWaiting(wall, waiting);
  assert.deepEqual(held.buttons.filter((button) => button.told !== "true"), []);
  assert.equal(held.focused, "Save wall layout");
  await pressInPage(wall, "Move earlier: Today in the right region");
  await dragAt(wall, places);
  await wall.getByRole("status").filter({ hasText: maySaved }).waitFor({ timeout: 20_000 });
  await wall.getByRole("status").filter({ hasText: connectionLost }).waitFor({ timeout: 10_000 });
  await assertNoErrorPage(wall, "a Save that got no answer");
  assert.deepEqual(await draftOrder(wall), ["Clock", "Today"]);
  assert.doesNotMatch(await wall.locator("main").innerText(), /nothing (was|has been) (changed|saved|stored)|not saved/i);
  assert.equal((await keptBy(wall)).includes(pin), false);

  server.answerAgain();
  await wall.getByRole("status").filter({ hasText: connectionLost }).waitFor({ state: "hidden", timeout: 20_000 });
  assert.deepEqual(server.posts, ["/wall/layout"]);
  assert.equal(await wall.getByText(maySaved).isVisible(), true);
  assert.equal(await wall.getByLabel("Wall PIN", { exact: true }).inputValue(), "");
  // A step and a Save: the layout that changed is this display's own.
  await wall.getByRole("button", { name: "Move earlier: Today in the right region" }).click();
  await wall.getByRole("button", { name: "Move earlier: Clock in the right region" }).waitFor();
  await wall.getByLabel("Wall PIN", { exact: true }).fill(pin);
  await wall.getByRole("button", { name: "Save wall layout" }).click();
  await wall.getByRole("alert").filter({ hasText: "The change may be the save that got no answer." }).waitFor();
  assert.equal(await wall.getByText("elsewhere").count(), 0);
  await wall.getByRole("button", { name: "Move later: Today in the right region" }).click();
  await wall.getByRole("button", { name: "Move earlier: Today in the right region" }).waitFor();
  await wall.getByRole("button", { name: "Save wall layout" }).click();
  await wall.getByRole("status").filter({ hasText: "Nothing to save: the draft is the stored wall layout." }).waitFor();
  assert.equal((await keptBy(wall)).includes(pin), false);
});

test("a Save that a working server takes 5 seconds to answer leads where a quick one does: a wrong wall PIN to its refusal, and the right one to the calendar", { timeout: 120_000 }, async (t) => {
  const slow = serverSlowToAnswer(t, "/wall/layout", 5_000);
  const { wall } = await editorWithDraft(t);
  slow.start();

  await wall.getByLabel("Wall PIN", { exact: true }).fill("11112222");
  await wall.getByRole("button", { name: "Save wall layout" }).click();
  await wall.getByText("The wall PIN is incorrect").waitFor({ timeout: 12_000 });
  assert.equal(await wall.getByText("did not answer").count(), 0);

  await wall.getByLabel("Wall PIN", { exact: true }).fill(pin);
  await wall.getByRole("button", { name: "Save wall layout" }).click();
  await wall.locator("[data-paired-calendar]").waitFor({ timeout: 12_000 });
});

test("going back to a layout editor that refused a wrong wall PIN sends neither the draft nor the PIN a second time and leads to the calendar", { timeout: 90_000 }, async (t) => {
  const server = serverSilentAfterPress(t, "/no press here");
  const { wall, origin } = await editorWithDraft(t);
  await wall.getByLabel("Wall PIN", { exact: true }).fill("11112222");
  await wall.getByRole("button", { name: "Save wall layout" }).click();
  await wall.getByText("The wall PIN is incorrect", { exact: false }).waitFor();
  await wall.goto(origin + "/wall/calendar");
  await wall.locator("[data-paired-calendar]").waitFor();

  // Counts what the server receives from here on. It withholds no answer.
  void server.fallSilentAtPress();
  const wentBack = wall.waitForEvent("framenavigated", (frame) => new URL(frame.url()).pathname === "/wall/layout");
  // The page may have led on before Playwright takes it for loaded.
  await wall.goBack({ waitUntil: "commit" });
  await wentBack;
  await wall.waitForURL((url) => url.pathname === "/wall/calendar" && !url.searchParams.has("disconnected"), { timeout: 25_000 });
  await wall.locator("[data-paired-calendar]").waitFor();
  await assertNoErrorPage(wall, "going back");

  assert.deepEqual(server.posts, []);
});

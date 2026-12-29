// The spec's flow of a list's items at the wall display (#86): items added, checked off, unchecked and put in order,
// once with a keyboard alone and once by touch alone; and the rename and item forms refused as the wall display's script
// sends them (#412), in Firefox.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { listFormFields } from "../../src/browser/wall-markup.ts";
import { itemTextLength, listNameLength } from "../../src/shared-lists.ts";
import { updateHoldFile } from "../../src/updates.ts";
import { claimAndPairWall, tabTo, unclaimedHousehold } from "./support.ts";

/** The list page's unchecked items and its checked items, in the order shown, once the page has settled on `expected`. */
async function itemsSettleOn(wall: Page, expected: { unchecked: string[]; checked: string[] }) {
  const read = () => wall.evaluate(() => ({
    unchecked: Array.from(document.querySelectorAll("ol.list-items:not(.checked-items) .item-text"), (item) => item.textContent ?? ""),
    checked: Array.from(document.querySelectorAll("ol.checked-items .item-text"), (item) => item.textContent ?? ""),
  }));
  let shown: Awaited<ReturnType<typeof read>> | undefined;
  for (let attempt = 0; attempt < 100; attempt++) {
    // The page is replaced by the server's answer to each press, which a read in between may meet.
    shown = await read().catch(() => undefined);
    if (shown && JSON.stringify(shown) === JSON.stringify(expected)) return;
    await wall.waitForTimeout(100);
  }
  assert.deepEqual(shown, expected);
}

/** Counts every press of a pointer and every touch in the wall display's pages from now on, across the pages it opens. */
async function countPresses(wall: Page) {
  const presses: string[] = [];
  await wall.context().exposeFunction("reportPress", (what: string) => presses.push(what));
  await wall.context().addInitScript(() => {
    for (const type of ["pointerdown", "mousedown", "touchstart"]) {
      addEventListener(type, (event) => (globalThis as unknown as { reportPress(what: string): void }).reportPress(type), true);
    }
  });
  return presses;
}

test("at the wall display items are added, checked off, unchecked and moved up and down with a keyboard alone, then by touch alone (#86)", { timeout: 120_000 }, async (t) => {
  const { admin, wall, origin, setupCode } = await unclaimedHousehold(t, { hasTouch: true });
  await claimAndPairWall(admin, wall, origin, setupCode);
  const presses = await countPresses(wall);

  // A keyboard alone: the list is created, and its items added, checked off, unchecked and moved.
  await wall.goto(origin + "/wall/lists");
  await tabTo(wall, wall.getByLabel("List name"));
  await wall.keyboard.type("Groceries");
  await wall.keyboard.press("Enter");
  await wall.getByRole("heading", { name: "Groceries" }).waitFor();
  for (const [text, shown] of [["Milk", ["Milk"]], ["Bread", ["Milk", "Bread"]], ["Eggs", ["Milk", "Bread", "Eggs"]]] as const) {
    await tabTo(wall, wall.getByLabel("Item", { exact: true }));
    await wall.keyboard.type(text);
    await wall.keyboard.press("Enter");
    await itemsSettleOn(wall, { unchecked: [...shown], checked: [] });
  }
  await tabTo(wall, wall.getByRole("button", { name: "Check off Bread" }));
  await wall.keyboard.press("Enter");
  await itemsSettleOn(wall, { unchecked: ["Milk", "Eggs"], checked: ["Bread"] });
  await tabTo(wall, wall.getByRole("button", { name: "Move up Eggs" }));
  await wall.keyboard.press("Space");
  await itemsSettleOn(wall, { unchecked: ["Eggs", "Milk"], checked: ["Bread"] });
  // Unchecked, Bread is back in its place in the manual order, after the items it was after.
  await tabTo(wall, wall.getByRole("button", { name: "Uncheck Bread" }));
  await wall.keyboard.press("Enter");
  await itemsSettleOn(wall, { unchecked: ["Eggs", "Milk", "Bread"], checked: [] });
  await tabTo(wall, wall.getByRole("button", { name: "Move down Eggs" }));
  await wall.keyboard.press("Enter");
  await itemsSettleOn(wall, { unchecked: ["Milk", "Eggs", "Bread"], checked: [] });
  assert.equal(presses.length, 0, `Expected no pointer press and no touch, got ${presses.join(", ")}`);

  // Touch alone: an item is added from the on-screen keyboard, which types as a keyboard does, and every control is tapped.
  await wall.getByLabel("Item", { exact: true }).tap();
  await wall.keyboard.insertText("Tea");
  await wall.getByRole("button", { name: "Add item" }).tap();
  await itemsSettleOn(wall, { unchecked: ["Milk", "Eggs", "Bread", "Tea"], checked: [] });
  await wall.getByRole("button", { name: "Check off Eggs" }).tap();
  await itemsSettleOn(wall, { unchecked: ["Milk", "Bread", "Tea"], checked: ["Eggs"] });
  await wall.getByRole("button", { name: "Move up Tea" }).tap();
  await itemsSettleOn(wall, { unchecked: ["Milk", "Tea", "Bread"], checked: ["Eggs"] });
  await wall.getByRole("button", { name: "Move down Milk" }).tap();
  await itemsSettleOn(wall, { unchecked: ["Tea", "Milk", "Bread"], checked: ["Eggs"] });
  await wall.getByRole("button", { name: "Uncheck Eggs" }).tap();
  await itemsSettleOn(wall, { unchecked: ["Eggs", "Tea", "Milk", "Bread"], checked: [] });
  assert.ok(presses.includes("touchstart"), "Expected the controls to be touched");
});

/** Presses the button of a form that the script sends as JSON, and waits until the server has answered with `status`. */
async function sentByTheScript(wall: Page, button: string, status: number) {
  const answered = wall.waitForResponse((response) => response.request().method() === "POST");
  await wall.getByRole("button", { name: button }).click();
  const response = await answered;
  assert.equal(response.request().headers().accept, "application/json");
  assert.equal(response.status(), status);
}

/** What the field says of an error, and whether it has focus. */
const fieldState = (wall: Page, name: string) => wall.locator(`input[name="${name}"]`).evaluate((field) => ({
  describedBy: field.getAttribute("aria-describedby"), invalid: field.getAttribute("aria-invalid"), focused: document.activeElement === field,
}));

for (const [form, { link, button, field, help, longest, refusal }] of Object.entries({
  rename: {
    link: "Rename list", button: "Save name", field: listFormFields.name, help: "list-name-help", longest: listNameLength.max,
    refusal: `Enter a list name of ${listNameLength.min} to ${listNameLength.max} characters.`,
  },
  item: {
    link: "Edit Milk", button: "Save item", field: listFormFields.text, help: "item-text-help", longest: itemTextLength.max,
    refusal: `Enter an item of ${itemTextLength.min} to ${itemTextLength.max} characters.`,
  },
})) {
  test(`on a wall display, a draft of the ${form} form that is refused as the script sends it leaves its field described by the error before its help, invalid and with focus, and a save refused while writes are paused leaves it its help alone (#412)`, { timeout: 90_000 }, async (t) => {
    const { admin, wall, origin, setupCode, dataDirectory } = await unclaimedHousehold(t);
    await claimAndPairWall(admin, wall, origin, setupCode);
    await wall.goto(origin + "/wall/lists");
    await wall.getByLabel("List name").fill("Groceries");
    await wall.getByRole("button", { name: "Create list" }).click();
    await wall.getByRole("heading", { name: "Groceries" }).waitFor();
    await wall.getByLabel("Item", { exact: true }).fill("Milk");
    await wall.getByRole("button", { name: "Add item" }).click();
    // The list's page is replaced by the server's answer, and a link pressed meanwhile on the page before it is not followed.
    await wall.getByRole("listitem").filter({ hasText: "Milk" }).waitFor();
    await wall.getByRole("link", { name: link }).click();
    await wall.getByRole("button", { name: button }).waitFor();
    assert.deepEqual(await fieldState(wall, field), { describedBy: help, invalid: null, focused: false });
    const inError = { describedBy: `page-error ${help}`, invalid: "true", focused: true };
    const draft = "n".repeat(longest + 1);
    const alert = (text: string) => wall.getByRole("alert").filter({ hasText: text });
    const paused = "The household is being updated.";
    const hold = join(dataDirectory, updateHoldFile);
    const pauseWrites = () => writeFileSync(hold, JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });

    await wall.locator(`input[name="${field}"]`).fill(draft);
    await sentByTheScript(wall, button, 400);
    await alert(refusal).waitFor();
    assert.deepEqual(await fieldState(wall, field), inError);
    assert.equal(await wall.locator(`input[name="${field}"]`).inputValue(), draft);

    pauseWrites();
    await sentByTheScript(wall, button, 503);
    await alert(paused).waitFor();
    assert.deepEqual(await fieldState(wall, field), { describedBy: help, invalid: null, focused: false });
    rmSync(hold);

    // The page the server answers with when the browser posts the form itself opens with the field in error, and the
    // script takes that mark off too once the draft is sent again.
    await wall.locator("form:has(button[type=submit])").evaluate((form: HTMLFormElement) => HTMLFormElement.prototype.submit.call(form));
    await alert(refusal).waitFor();
    await wall.getByRole("button", { name: button }).waitFor();
    assert.deepEqual(await fieldState(wall, field), inError);
    pauseWrites();
    await sentByTheScript(wall, button, 503);
    await alert(paused).waitFor();
    assert.deepEqual(await fieldState(wall, field), { describedBy: help, invalid: null, focused: false });
  });
}

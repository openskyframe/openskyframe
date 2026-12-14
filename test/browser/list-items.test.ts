// The spec's flow of a list's items at the wall display (#86): items added, checked off, unchecked and put in order,
// once with a keyboard alone and once by touch alone, in Firefox.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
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

import assert from "node:assert/strict";
import { test } from "node:test";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { testAdministratorPassword, unclaimedHousehold } from "./support.ts";

/**
 * Counts every press of a pointer in the pages of a browser, across the pages it opens. A key that activates a link
 * or a button makes a click, but no pointer press.
 */
async function countPointerPresses(context: BrowserContext) {
  const presses: string[] = [];
  await context.exposeFunction("reportPointerPress", (what: string) => presses.push(what));
  await context.addInitScript(() => {
    for (const type of ["pointerdown", "mousedown", "touchstart"]) {
      addEventListener(type, (event) => (globalThis as unknown as { reportPointerPress(what: string): void })
        .reportPointerPress(`${type} on ${(event.target as Element | null)?.localName}`), true);
    }
  });
  return presses;
}

/**
 * Presses Tab until `control` has focus, as a person with a keyboard does, from wherever focus is. Fails when Tab
 * goes round the whole page without reaching it.
 */
async function tabTo(page: Page, control: Locator) {
  await control.waitFor();
  for (let step = 0; step < 120; step++) {
    if (await control.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  assert.fail(`Tab did not reach ${control}`);
}

test("a keyboard alone, with no pointer, claims the installation, signs in, approves a wall display, adds an event at the wall, edits it, and deletes its series with the administrator password", { timeout: 120_000 }, async (t) => {
  const { admin, wall, origin, setupCode, display } = await unclaimedHousehold(t, { viewport: { width: 1920, height: 1080 } });
  const presses = await countPointerPresses(admin.context());
  const wallPresses = await countPointerPresses(display);

  // Claim, then sign in. An address is typed into the browser, not pressed.
  await admin.goto(origin);
  await tabTo(admin, admin.getByLabel("Setup code"));
  await admin.keyboard.type(setupCode);
  await tabTo(admin, admin.getByLabel("Administrator password"));
  await admin.keyboard.type(testAdministratorPassword);
  const timezone = admin.getByLabel("Household timezone");
  await tabTo(admin, timezone);
  await admin.keyboard.type("America/Chicago");
  assert.equal(await timezone.inputValue(), "America/Chicago");
  await tabTo(admin, admin.getByRole("button", { name: "Create administrator" }));
  await admin.keyboard.press("Enter");
  await admin.getByRole("heading", { name: "Administrator sign-in" }).waitFor();
  await tabTo(admin, admin.getByLabel("Administrator password"));
  await admin.keyboard.type(testAdministratorPassword);
  await admin.keyboard.press("Enter");
  await admin.getByRole("heading", { name: "Household administration" }).waitFor();

  // The wall display asks to be paired, and the administrator approves it and lets it edit the calendar.
  await wall.goto(origin + "/wall");
  await tabTo(wall, wall.getByLabel("Server URL"));
  await wall.keyboard.press("Control+a");
  await wall.keyboard.type(origin);
  await wall.keyboard.press("Enter");
  await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor();
  const code = (await wall.locator("code").innerText()).trim();
  await tabTo(admin, admin.getByLabel("Pairing code"));
  await admin.keyboard.type(code);
  await admin.keyboard.press("Enter");
  await admin.getByRole("status").filter({ hasText: "Wall display approved." }).waitFor();
  await tabTo(admin, admin.getByRole("checkbox", { name: "Allow wall editing" }));
  await admin.keyboard.press("Space");
  await tabTo(admin, admin.getByRole("button", { name: "Save calendar settings" }));
  await admin.keyboard.press("Enter");
  await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();

  // The wall display opens the month view once it is approved, and shows Add event once it may edit.
  const addEvent = wall.getByRole("link", { name: "Add event" });
  await wall.locator("[data-paired-calendar]").waitFor();
  await addEvent.waitFor({ timeout: 20_000 });
  await tabTo(wall, addEvent);
  await wall.keyboard.press("Enter");
  await tabTo(wall, wall.getByLabel("Title"));
  await wall.keyboard.type("Chess club");
  const repeats = wall.getByRole("combobox", { name: "Repeats", exact: true });
  await tabTo(wall, repeats);
  await wall.keyboard.type("Da");
  assert.equal(await repeats.inputValue(), "daily");
  await tabTo(wall, wall.getByRole("button", { name: "Save event" }));
  await wall.keyboard.press("Enter");
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();

  // Its first occurrence, edited on its own.
  await tabTo(wall, wall.getByRole("link", { name: "Chess club" }).first());
  await wall.keyboard.press("Enter");
  await tabTo(wall, wall.getByRole("link", { name: "Edit this occurrence" }));
  await wall.keyboard.press("Enter");
  await tabTo(wall, wall.getByLabel("Title"));
  await wall.keyboard.press("Control+a");
  await wall.keyboard.type("Chess club final");
  await tabTo(wall, wall.getByRole("button", { name: "Save occurrence" }));
  await wall.keyboard.press("Enter");
  await wall.getByRole("status").filter({ hasText: "Occurrence saved." }).waitFor();

  // The series, deleted from that occurrence with the administrator password.
  // The month's entry, which comes first: an occurrence today is also an entry of the right region's widgets.
  await tabTo(wall, wall.getByRole("link", { name: "Chess club final" }).first());
  await wall.keyboard.press("Enter");
  await tabTo(wall, wall.getByRole("link", { name: "Delete entire series" }));
  await wall.keyboard.press("Enter");
  await tabTo(wall, wall.getByLabel("Administrator password"));
  await wall.keyboard.type(testAdministratorPassword);
  await tabTo(wall, wall.getByRole("button", { name: "Delete series" }));
  await wall.keyboard.press("Enter");
  await wall.getByRole("status").filter({ hasText: "Series deleted." }).waitFor();
  assert.equal(await wall.getByRole("link", { name: "Chess club" }).count(), 0);

  assert.deepEqual([...presses, ...wallPresses], [], "Expected no pointer to have been pressed");
});

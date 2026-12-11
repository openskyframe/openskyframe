// A wall display's appearance as Firefox draws it: the theme and effects the administrator saved for the display,
// whatever the kiosk browser prefers, on the next page the display opens.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { themes, type Theme } from "../../src/design-tokens.ts";
import { pairedEditingWall, replaceWithNewPage, setWallAppearance } from "./support.ts";
import { effectsShown, movingParts, referenceScreen } from "./touch-target-walk.ts";

const rgb = (hex: string) => `rgb(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;

/** The theme a page is drawn in: its background and text, and the scheme its fields are drawn in. */
async function drawnTheme(page: Page) {
  const drawn = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    const fields = [...document.querySelectorAll("input:not([type=hidden]), select, textarea")].filter((field) => field.checkVisibility());
    return { background: style.backgroundColor, text: style.color, fields: [...new Set(fields.map((field) => getComputedStyle(field).colorScheme))] };
  });
  const theme = (["light", "dark"] as Theme[]).find((theme) =>
    drawn.background === rgb(themes[theme]["color.background"]) && drawn.text === rgb(themes[theme]["color.text.primary"]));
  return { theme: theme ?? `neither: ${drawn.background} with ${drawn.text}`, fields: drawn.fields };
}

for (const [preferred, chosen] of [["light", "dark"], ["dark", "light"]] as const) {
  test(`a wall display set to ${chosen} is drawn ${chosen} in a browser that prefers ${preferred}, on the month view and the add form with its fields, while Household administration follows the administrator's browser`, { timeout: 120_000 }, async (t) => {
    const { admin, wall: paired, origin } = await pairedEditingWall(t, { colorScheme: preferred, viewport: referenceScreen });

    await setWallAppearance(admin, 1, { theme: chosen });

    // The next page the wall display opens is drawn in its appearance.
    const wall = await replaceWithNewPage(paired, origin + "/wall/calendar?month=2027-06");
    await wall.getByRole("heading", { name: "June 2027" }).waitFor();
    assert.deepEqual((await drawnTheme(wall)).theme, chosen);
    await wall.getByRole("link", { name: "Add event" }).click();
    await wall.getByLabel("Title").waitFor();
    assert.deepEqual(await drawnTheme(wall), { theme: chosen, fields: [chosen] });
    assert.deepEqual((await drawnTheme(admin)).theme, preferred);
  });
}

test("each wall display's appearance controls in Household administration have names that tell its controls from another display's, and are touch sized", { timeout: 120_000 }, async (t) => {
  const household = await pairedEditingWall(t, { viewport: referenceScreen });
  await household.pairAnotherWall();
  const { admin } = household;

  const sizes = await admin.locator(".displays select, .displays button").evaluateAll((controls) => controls.map((control) => {
    const { width, height } = control.getBoundingClientRect();
    return { width, height };
  }));
  assert.equal(sizes.length, 8);
  for (const { width, height } of sizes) assert.ok(width >= 48 && height >= 48, `Expected a control at least 48 x 48, got ${width} x ${height}`);
  for (const display of [1, 2]) {
    for (const [role, name] of [["combobox", "Theme"], ["combobox", "Effects"], ["button", "Save appearance"], ["button", "Revoke"]] as const) {
      const control = admin.getByRole(role, { name: name === "Revoke" ? `Revoke wall display ${display}` : `${name} of wall display ${display}`, exact: true });
      assert.equal(await control.count(), 1, `${name} of wall display ${display}`);
    }
  }
  // Changing one wall display's appearance leaves the other's as it was.
  await setWallAppearance(admin, 2, { theme: "dark", effects: "reduced" });
  assert.deepEqual(await admin.locator(".displays select").evaluateAll((selects) => selects.map((select) => (select as HTMLSelectElement).value)),
    ["light", "full", "dark", "reduced"]);
});

test("a wall display in reduced-effects mode has no backdrop filter, translucent surface or transition on any element, and with full effects in a browser that asks for reduced motion it still has no transition", { timeout: 120_000 }, async (t) => {
  const { admin, wall: paired, origin } = await pairedEditingWall(t, { viewport: referenceScreen });
  const moving = async (page: Page) => (await movingParts(page)).map(({ part, durations }) => `${part} moves for ${durations.join(", ")} ms`);

  await setWallAppearance(admin, 1, { effects: "reduced" });
  let wall = await replaceWithNewPage(paired, origin + "/wall/calendar?month=2027-06");
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();
  assert.deepEqual(await effectsShown(wall), [], "month view in reduced-effects mode");
  assert.deepEqual(await moving(wall), [], "month view in reduced-effects mode");
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").waitFor();
  assert.deepEqual(await effectsShown(wall), [], "add form in reduced-effects mode");
  assert.deepEqual(await moving(wall), [], "add form in reduced-effects mode");

  await setWallAppearance(admin, 1, { effects: "full" });
  wall = await replaceWithNewPage(wall, origin + "/wall/calendar?month=2027-06");
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();
  // With full effects the toolbar is glass and the controls answer a press with a transition.
  assert.notDeepEqual(await effectsShown(wall), [], "month view with full effects");
  assert.notDeepEqual(await moving(wall), [], "month view with full effects");
  await wall.emulateMedia({ reducedMotion: "reduce" });
  assert.deepEqual(await moving(wall), [], "month view with full effects in a browser that asks for reduced motion");
});

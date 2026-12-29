// A wall display's appearance as Firefox draws it: the theme and effects the administrator saved for the display,
// whatever the kiosk browser prefers, on the next page the display opens, on the page it already has open, and on the
// disconnected calendar page.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { wallHooks } from "../../src/browser/wall-markup.ts";
import { themes, type Theme } from "../../src/design-tokens.ts";
import { assertKeyboardReachesEveryControl } from "./page-semantics.ts";
import { holdAttribute, pairedEditingWall, replaceWithNewPage, setWallAppearance } from "./support.ts";
import { assertEveryControlIsTouchSized, effectsShown, movingParts, referenceScreen } from "./touch-target-walk.ts";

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

  const sizes = await admin.locator(".displays form.appearance select, .displays button:not(form.idle button)").evaluateAll((controls) => controls.map((control) => {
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
  assert.deepEqual(await admin.locator(".displays form.appearance select").evaluateAll((selects) => selects.map((select) => (select as HTMLSelectElement).value)),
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

/** The wall display's calendar with one event, whose notes open from a disclosure. */
async function monthWithAnEvent(paired: Page, origin: string, month: string) {
  const wall = await replaceWithNewPage(paired, origin + `/wall/calendar?month=${month}`);
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").fill("Picnic");
  await wall.getByLabel("Notes").fill("Bring a blanket");
  await wall.getByLabel("Start", { exact: true }).fill(`${month}-19T12:00`);
  await wall.getByLabel("End", { exact: true }).fill(`${month}-19T14:00`);
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("link", { name: "Picnic" }).waitFor();
  return wall;
}

/** Waits until the page's root element states the appearance, or none. */
async function waitForAppearance(page: Page, theme: Theme | undefined, effects: string | undefined) {
  await page.waitForFunction(([theme, effects]) => document.documentElement.dataset.theme === theme
    && document.documentElement.dataset.effects === effects, [theme, effects], { timeout: 25_000 });
}

test("reduced effects that a test holds on a wall page stay through a check with the server, which puts back what a test only sets, on the month view and on an open event panel", { timeout: 120_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t, { viewport: referenceScreen });
  const wall = await replaceWithNewPage(paired, origin + "/wall/calendar?month=2027-06");
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();
  const effects = () => wall.evaluate(() => document.documentElement.dataset.effects);
  const assertHeld = async (screen: string) => {
    const release = await holdAttribute(wall.locator(":root"), wallHooks.appearanceEffects, "reduced");
    assert.equal(await effects(), "reduced", screen);
    // A theme that no household has is only set, so the next reply puts the household's back, and its effects with it.
    await wall.evaluate(() => { document.documentElement.dataset.theme = "only set"; });
    await wall.waitForFunction(() => document.documentElement.dataset.theme === "light", undefined, { timeout: 25_000 });
    assert.equal(await effects(), "reduced", `${screen}, after a reply`);
    assert.deepEqual(await movingParts(wall), [], `${screen}, after a reply`);
    assert.deepEqual(await effectsShown(wall), [], `${screen}, after a reply`);
    await release();
    assert.equal(await effects(), "full", `${screen}, let go of`);
  };
  await assertHeld("month view");
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByRole("dialog", { name: "Add event" }).waitFor();
  await assertHeld("add form");
});

test("an appearance saved in Household administration appears on an open month view of the wall display without a reload, and again when it is changed back", { timeout: 120_000 }, async (t) => {
  const { admin, wall: paired, origin } = await pairedEditingWall(t, { viewport: referenceScreen });
  const wall = await replaceWithNewPage(paired, origin + "/wall/calendar?month=2027-06");
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();
  assert.equal((await drawnTheme(wall)).theme, "light");
  assert.notDeepEqual(await effectsShown(wall), []);
  // A reload would lose this.
  await wall.evaluate(() => { (window as unknown as { stayed?: boolean }).stayed = true; });
  const stayed = () => wall.evaluate(() => (window as unknown as { stayed?: boolean }).stayed === true);

  await setWallAppearance(admin, 1, { theme: "dark", effects: "reduced" });
  await waitForAppearance(wall, "dark", "reduced");
  assert.equal((await drawnTheme(wall)).theme, "dark");
  assert.deepEqual(await effectsShown(wall), []);
  assert.deepEqual(await movingParts(wall), []);
  assert.equal(await stayed(), true);

  await setWallAppearance(admin, 1, { theme: "light", effects: "full" });
  await waitForAppearance(wall, "light", "full");
  assert.equal((await drawnTheme(wall)).theme, "light");
  assert.notDeepEqual(await effectsShown(wall), []);
  assert.equal(await wall.getByRole("heading", { name: "June 2027" }).isVisible(), true);
  assert.equal(await stayed(), true);
});

test("with the server stopped, the disconnected calendar of a wall display set to dark with reduced effects is dark, opaque and still in a browser that prefers light, with touch-sized controls that show focus, and once its snapshot is cleared it follows the browser", { timeout: 120_000 }, async (t) => {
  const { admin, wall: paired, origin, display, stopServer } = await pairedEditingWall(t, { colorScheme: "light", viewport: referenceScreen });
  // February 2026 has four weeks, each tall enough at the reference screen for the event's entry (#134).
  const wall = await monthWithAnEvent(paired, origin, "2026-02");
  await setWallAppearance(admin, 1, { theme: "dark", effects: "reduced" });
  await waitForAppearance(wall, "dark", "reduced");

  await stopServer();
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor({ timeout: 25_000 });
  await wall.getByText("Picnic", { exact: true }).waitFor();
  const screen = "disconnected calendar page";
  const assertDarkOpaqueAndStill = async (page: Page) => {
    assert.equal((await drawnTheme(page)).theme, "dark");
    assert.deepEqual(await effectsShown(page), []);
    assert.deepEqual(await movingParts(page), []);
  };
  await assertDarkOpaqueAndStill(wall);
  // The month leaves the event's disclosure to its details (#134): Try again is the page's control.
  assert.ok(await wall.locator("a[href], summary").count() >= 1, "Expected Try again");
  await assertEveryControlIsTouchSized(wall, screen);
  await assertKeyboardReachesEveryControl(wall, screen);

  // A page the display opens afresh while the server is stopped has the appearance too. It then clears the snapshot.
  const other = await display.newPage();
  await other.goto(origin + "/wall/calendar?month=2026-02");
  await other.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor();
  await assertDarkOpaqueAndStill(other);
  await other.evaluate(() => localStorage.clear());

  await wall.getByRole("heading", { name: "Connection lost" }).waitFor();
  await waitForAppearance(wall, undefined, undefined);
  assert.equal((await drawnTheme(wall)).theme, "light");
  assert.notDeepEqual(await effectsShown(wall), []);
  await wall.emulateMedia({ colorScheme: "dark" });
  assert.equal((await drawnTheme(wall)).theme, "dark");
});

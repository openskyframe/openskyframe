// A wall display's idle settings in Firefox (#366): the administrator's controls for them, and an open wall display that
// follows what was saved with nobody touching it, also on the disconnected calendar page.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { answered, dark, idleWall, jump, lit, minutes, run } from "./idle-wall.ts";
import { idleControls, pairedEditingWall, setWallAppearance, setWallIdleSettings } from "./support.ts";

const disconnected = "Disconnected · Calendar read-only";
/** The next check with the server, and its answer. */
async function nextCheck(wall: Page) {
  await jump(wall, 16_000);
  await answered(wall);
}
const covers = (wall: Page) => wall.evaluate((dark) => [document.querySelectorAll("canvas.idle-layer").length, document.querySelectorAll(dark).length], dark);

test("idle settings saved in administration take effect on an open wall display at its next check, without a touch there or a page loaded: a screensaver starts, goes for Dark only, and the window goes black, until Screensaver only brings a picture back", { timeout: 120_000 }, async (t) => {
  const { wall, admin, canvas, told, event } = await idleWall(t);
  const page = await wall.evaluateHandle(() => document);
  await jump(wall, 4 * minutes);
  assert.deepEqual(await covers(wall), [0, 0]);

  await setWallIdleSettings(admin, 1, { screensaverAfterMinutes: 3 });
  assert.deepEqual(await covers(wall), [0, 0]);
  await nextCheck(wall);
  await canvas.waitFor();
  assert.deepEqual(await covers(wall), [1, 0]);

  await setWallIdleSettings(admin, 1, { whenIdle: "dark" });
  await nextCheck(wall);
  await canvas.waitFor({ state: "detached" });
  assert.deepEqual(await covers(wall), [0, 0]);
  assert.equal(await event.isVisible(), true);

  await setWallIdleSettings(admin, 1, { darkAfterMinutes: 5 });
  await nextCheck(wall);
  await wall.locator(dark).waitFor();
  assert.equal((await lit(wall, admin)).pixels, 0);

  await setWallIdleSettings(admin, 1, { whenIdle: "screensaver" });
  await nextCheck(wall);
  await canvas.waitFor();
  assert.deepEqual(await covers(wall), [1, 0]);
  await jump(wall, 400 * minutes);
  assert.deepEqual(await covers(wall), [1, 0]);

  assert.equal(await page.evaluate((shown) => shown === document), true);
  assert.deepEqual((await told()).filter((type) => type !== "scroll"), []);
});

test("with the server stopped the disconnected calendar page keeps the display's own times: its screensaver after 3 minutes and dark after 5, both from the last touch, also when it is loaded again", { timeout: 120_000 }, async (t) => {
  const { wall, admin, stopServer } = await idleWall(t, { hasTouch: true });
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  await setWallIdleSettings(admin, 1, { screensaverAfterMinutes: 3, darkAfterMinutes: 5 });
  await nextCheck(wall);
  await stopServer();
  await jump(wall, 16_000);
  await wall.getByText(disconnected, { exact: true }).waitFor();
  await answered(wall);
  for (const loadedAgain of [false, true]) {
    if (loadedAgain) {
      await wall.reload();
      await wall.getByText(disconnected, { exact: true }).waitFor();
      await answered(wall);
    } else await wall.touchscreen.tap(5, 5);
    const left = (after: number) => wall.evaluate((after) => after - (Date.now() - Number(localStorage.getItem("openskyframe.lastTouch"))), after);
    await jump(wall, await left(3 * minutes) - 1000);
    assert.deepEqual(await covers(wall), [0, 0]);
    await jump(wall, 1000);
    await wall.locator("canvas.idle-layer").waitFor();
    await jump(wall, await left(5 * minutes) - 1000);
    assert.deepEqual(await covers(wall), [1, 0]);
    await jump(wall, 1000);
    await wall.locator(dark).waitFor();
    assert.equal((await lit(wall, admin)).pixels, 0);
    await wall.touchscreen.tap(960, 540);
    await run(wall, 1000);
    await wall.getByText(disconnected, { exact: true }).waitFor();
  }
});

test("each wall display's idle controls have names that tell them from another display's, are touch sized and stay in the window, light and dark, wide and narrow; \"When idle\" is described by what dark is in an ordinary browser, and one display's change leaves the other's", { timeout: 120_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  await household.pairAnotherWall();
  const { admin } = household;
  await setWallAppearance(admin, 1, { theme: "light" });
  await setWallIdleSettings(admin, 2, { whenIdle: "dark", screensaverAfterMinutes: 7, darkAfterMinutes: 1440 });
  for (const colorScheme of ["light", "dark"] as const) {
    await admin.emulateMedia({ colorScheme });
    for (const width of [1280, 768, 390, 320]) {
      await admin.setViewportSize({ width, height: 900 });
      for (const display of [1, 2]) {
        for (const [name, control] of Object.entries(idleControls(admin, display))) {
          assert.equal(await control.count(), 1, `${name} of ${display}`);
          const box = await control.boundingBox();
          assert.ok(box && box.width >= 48 && box.height >= 48 && box.x >= 0 && box.x + box.width <= width, `${name} of ${display}, ${width} px ${colorScheme}: ${JSON.stringify(box)}`);
        }
      }
      assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${width} px`);
    }
  }
  for (const [display, values] of [[1, ["both", "10", "360"]], [2, ["dark", "7", "1440"]]] as const) {
    const { whenIdle, screensaverAfter, darkAfter } = idleControls(admin, display);
    assert.deepEqual(await Promise.all([whenIdle, screensaverAfter, darkAfter].map((control) => control.inputValue())), values);
    assert.equal(await whenIdle.evaluate((control) => control.getAttribute("aria-describedby")?.split(" ").map((id) => document.getElementById(id)?.textContent).join(" ")),
      "In an ordinary browser, dark is a black page and the screen stays powered.");
    assert.deepEqual(await whenIdle.locator("option").allTextContents(), ["Screensaver, then dark", "Screensaver only", "Dark only"]);
  }
});

test("refused idle settings say why directly above the field they are about, both in the window, light and dark, wide and narrow", { timeout: 120_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  await household.pairAnotherWall();
  const { admin } = household;
  for (const colorScheme of ["light", "dark"] as const) {
    await admin.emulateMedia({ colorScheme });
    for (const width of [1280, 390, 360, 320]) {
      await admin.setViewportSize({ width, height: 700 });
      await admin.goto(new URL("/admin", admin.url()).href);
      const { screensaverAfter, darkAfter, save } = idleControls(admin, 2);
      await screensaverAfter.fill("360");
      await save.click();
      const error = admin.getByRole("alert").filter({ hasText: "The display must go dark later than its screensaver starts." });
      await error.waitFor();
      await admin.waitForFunction(() => document.activeElement?.getAttribute("name") === "darkAfter");
      // The browser scrolls to the field in a frame of its own.
      await admin.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))));
      const [message, label, field] = [await error.boundingBox(), await darkAfter.locator("xpath=..").boundingBox(), await darkAfter.boundingBox()];
      const at = `${width} px ${colorScheme}: ${JSON.stringify({ message, label, field })}`;
      assert.ok(message && label && field && message.y >= 0 && field.y + field.height <= 700, at);
      // Nothing but the field's own label is between them, however wide or tall the font's words are.
      const gap = label.y - (message.y + message.height);
      assert.ok(gap >= 0 && gap <= 24, at);
    }
  }
});

test("the closed \"When idle\" has the whole width of its form, so that its longest choice is read whole wherever the font leaves room for it, and ends in an ellipsis where not", { timeout: 60_000 }, async (t) => {
  const { admin } = await pairedEditingWall(t);
  const { whenIdle } = idleControls(admin, 1);
  for (const width of [1280, 768, 390, 375, 360, 320]) {
    await admin.setViewportSize({ width, height: 700 });
    const { room, words, overflow, unused } = await whenIdle.evaluate((control) => {
      const style = getComputedStyle(control);
      const text = document.createElement("span");
      text.textContent = (control as HTMLSelectElement).selectedOptions[0].textContent;
      Object.assign(text.style, { font: style.font, position: "absolute", whiteSpace: "nowrap" });
      document.body.append(text);
      const words = text.getBoundingClientRect().width;
      text.remove();
      return { room: control.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), words, overflow: style.textOverflow, unused: control.closest("form")!.clientWidth - (control as HTMLSelectElement).offsetWidth };
    });
    t.diagnostic(`${width} px: ${room} px for ${words} px`);
    if (width >= 768) assert.ok(room >= words, `${width} px: ${room} px for ${words} px`);
    assert.deepEqual([overflow, unused], ["ellipsis", 0], `${width} px`);
  }
});

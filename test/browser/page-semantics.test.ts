import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startAdministrationServer } from "../../src/server.ts";
import { assertControlsAreNamed, assertErrorLeadsToItsField, assertKeyboardReachesEveryControl, assertPageStructure } from "./page-semantics.ts";
import { launchTrustedFirefox, testCertificates } from "./support.ts";

/** What a failed check found, one finding per item. */
async function findings(check: Promise<unknown>) {
  const error = await check.then(() => undefined, (error: unknown) => error);
  assert.ok(error instanceof assert.AssertionError, "Expected the check to fail");
  return error.actual as string[];
}

test("the keyboard, focus and name checks fail a control without a name or with another's, a field without a label, a message without its role, a password field closed to a password manager, an error away from its field, and focus that is hidden, covered or out of reading order", { timeout: 60_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-semantics-browser-"));
  const certificates = testCertificates(directory);
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  let browser: Awaited<ReturnType<typeof launchTrustedFirefox>> | undefined;
  t.after(async () => {
    await browser?.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  server = await startAdministrationServer({ directory: join(directory, "data"), host: "127.0.0.1", port: 0, ...certificates });
  browser = await launchTrustedFirefox(join(directory, "firefox"), certificates.caPath, { viewport: { width: 1920, height: 1080 } });
  const page = await browser.newPage();
  await page.goto(server.origin);
  await page.getByRole("heading", { name: "Claim this installation" }).waitFor();
  await assertErrorLeadsToItsField(page, "claim");
  await assertPageStructure(page, "claim");
  await assertControlsAreNamed(page, "claim");
  await assertKeyboardReachesEveryControl(page, "claim");

  // What the page's own markup and style objects can do wrong, which its policy allows a script to do.
  await page.evaluate(() => {
    const form = document.querySelector("form")!;
    form.insertAdjacentHTML("beforeend", `<button type="button"></button>
      <a href="/one">Help</a><a href="/two">Help</a>
      <input name="unlabelled"><fieldset><input name="grouped"></fieldset>
      <p class="error">Something went wrong.</p>`);
    document.querySelector<HTMLInputElement>("input[type=password]")!.setAttribute("autocomplete", "off");
    // The setup code shows no outline, and a bar painted above the page lies over the top of the timezone field.
    document.querySelector<HTMLElement>("input[name=setupCode]")!.style.outlineStyle = "none";
    const timezone = document.querySelector("select")!.getBoundingClientRect();
    const bar = document.createElement("div");
    Object.assign(bar.style, { position: "fixed", zIndex: "5", left: "0", width: "100%", top: `${timezone.top - 8}px`, height: "6px" });
    document.body.append(bar);
    // Create administrator is moved to the top left of the page, so that it reads before the fields it follows.
    Object.assign(document.querySelector<HTMLElement>("button[type=submit]")!.style, { position: "absolute", top: "0", left: "0" });
  });
  assert.deepEqual(await findings(assertPageStructure(page, "claim")), [
    'claim: input[name=unlabelled] "" has no label',
    'claim: input[name=grouped] "" has no label',
    'claim: a group of fields has no legend: fieldset ""',
    'claim: the message p "Something went wrong." is not exposed with the alert role',
    'claim: input[name=password] "" does not tell a password manager whether it holds the current password or a new one',
  ]);
  assert.deepEqual(await findings(assertControlsAreNamed(page, "claim")), [
    'claim: button "" (button) has no name',
    'claim: input[name=unlabelled] (textbox) has no name',
    'claim: input[name=grouped] (textbox) has no name',
    'claim: 2 controls are named "help": a "Help", a "Help"',
  ]);
  assert.deepEqual(await findings(assertKeyboardReachesEveryControl(page, "claim")), [
    'claim: input[name=setupCode] has a 3px none outline, needs 3px',
    'claim: select[name=timezone]: its top side is under div',
    'claim: button "Create administrator" comes after select[name=timezone] but reads before it',
  ]);

  // An error placed after the controls it is about no field of; and one said to be about a field it does not mark.
  await page.evaluate(() => document.querySelector("main")!.insertAdjacentHTML("beforeend", '<p class="error" role="alert" id="late">Try again.</p>'));
  assert.deepEqual(await findings(assertErrorLeadsToItsField(page, "claim")), ["claim: the error comes after 9 control(s) and is about no field"]);
  assert.deepEqual(await findings(assertErrorLeadsToItsField(page, "claim", "setupCode")), [
    "claim: expected the field setupCode to be the first in error, found undefined",
    "claim: the error comes after 9 control(s) and is about no field",
  ]);
});

test("the keyboard check lets a focused control's foot run on under the navigation bar only when the control is taller than the room between the header and the bar and its start is in sight", { timeout: 60_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-semantics-browser-"));
  const certificates = testCertificates(directory);
  const browser = await launchTrustedFirefox(join(directory, "firefox"), certificates.caPath, { viewport: { width: 1920, height: 1080 } });
  t.after(async () => {
    await browser.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const page = await browser.newPage();
  // A header 100 px tall and a bar 100 px tall over a window of 1080 px: 880 px of room between them.
  const checked = async (top: number, height: number) => {
    await page.setContent(`<body class="wall-calendar"><main>
      <header style="position: fixed; z-index: 2; inset: 0 0 auto; height: 100px; background: white"></header>
      <a href="/event" style="position: fixed; left: 100px; width: 300px; top: ${top}px; height: ${height}px; outline-offset: 3px">Event</a></main>
      <nav class="navigation-bar" style="position: fixed; z-index: 2; inset: auto 0 0; height: 100px; background: white"></nav>
      <style>:focus-visible { outline: 3px solid black }</style></body>`);
    return assertKeyboardReachesEveryControl(page, "wall");
  };
  await checked(150, 800);
  await checked(130, 900);
  assert.deepEqual(await findings(checked(220, 800)), ['wall: a "Event": its bottom side is under nav.navigation-bar'], "It fits the room, so it must be clear of the bar");
  assert.deepEqual(await findings(checked(50, 1000)), ['wall: a "Event": its top side is under header', 'wall: a "Event": its start is not in sight under the header']);
  assert.deepEqual(await findings(checked(-50, 1200)), ['wall: a "Event": its start is not in sight under the header'], "Its start is above the window");
});

test("the keyboard check reads a page from its start though the check before it left a field further down about to be scrolled to with the next frame", { timeout: 60_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-semantics-browser-"));
  const certificates = testCertificates(directory);
  // A frame lasts long enough for the next check to begin within it, as now and then on a slow runner (run 52186581723).
  const browser = await launchTrustedFirefox(join(directory, "firefox"), certificates.caPath, { viewport: { width: 1920, height: 1080 }, frameRate: 5 });
  t.after(async () => {
    await browser.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const page = await browser.newPage();
  // Without the wait for that frame, about one round in four passes.
  for (let round = 0; round < 5; round += 1) {
    await page.setContent(`<!doctype html><html lang="en"><title>Wall PIN · OpenSkyframe</title><main><h1>Wall PIN</h1>
      <a href="https://openskyframe.test/">Start</a><form action="https://openskyframe.test/admin/pin" style="margin: 2500px 0"><input type="text" autocomplete="username" hidden>
      <label>Wall PIN<input type="password" name="pin" maxlength="8" autocomplete="new-password"></label></form></main>
      <style>:focus-visible { outline: 3px solid black }</style></html>`);
    // It pastes into the password field, to which Firefox then scrolls.
    await assertPageStructure(page, "wall PIN");
    await assertKeyboardReachesEveryControl(page, "wall PIN");
  }
});

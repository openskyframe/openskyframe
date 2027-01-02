// A wall display's pairing code near and past its end, in Firefox (#310): the warning comes into the page's status
// message without taking the focus, one press of Show a new code shows another code, and a code that expired is
// replaced in the same way, without the server address. In a browser without scripts the server says the same.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { wallHooks } from "../../src/browser/wall-markup.ts";
import { isDrawnIn } from "./all-day-view.ts";
import { approveShownPairingCode, claimHousehold, launchTrustedFirefox, pairingCodesLast, unclaimedHousehold } from "./support.ts";
import { widgetFonts } from "./widget-layout.ts";

const shownCode = async (wall: Page) => (await wall.locator("output code").innerText()).trim();
const warningOf = (wall: Page) => wall.locator(`[${wallHooks.pairingCodeWarning}]`);
const newCodeButton = (wall: Page) => wall.getByRole("button", { name: "Show a new code", exact: true });

async function connect(wall: Page, origin: string) {
  await wall.goto(origin + "/wall");
  await wall.getByLabel("Server URL").fill(origin);
  await wall.getByRole("button", { name: "Connect display" }).click();
  await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor();
}

test("a pairing code page warns at least 20 seconds before the code expires without taking the focus, and one press of Show a new code shows another code, which is approved where the old one is refused", { timeout: 90_000 }, async (t) => {
  const { admin, wall, origin, setupCode } = await unclaimedHousehold(t);
  await claimHousehold(admin, origin, setupCode);
  await wall.clock.install();
  await connect(wall, origin);
  const old = await shownCode(wall);
  const status = warningOf(wall);
  assert.equal(await status.getAttribute("role"), "status");
  assert.equal(await status.innerText(), "");
  const check = wall.getByRole("link", { name: "Check approval" });
  await check.focus();

  await wall.clock.fastForward(4 * 60_000 + 1_000);

  await status.filter({ hasText: "This code expires in less than 1 minute. To go on, choose Show a new code." }).waitFor();
  assert.ok(await check.evaluate((link) => link === document.activeElement), "Expected the focus where it was");
  assert.equal(await shownCode(wall), old);

  await newCodeButton(wall).click();
  await wall.locator("output code").filter({ hasNotText: old }).waitFor();
  assert.equal(await status.innerText(), "");
  assert.equal(await wall.getByLabel("Server URL").count(), 0);
  await admin.getByLabel("Pairing code").fill(old);
  await admin.getByRole("button", { name: "Approve display" }).click();
  await admin.getByRole("alert").filter({ hasText: "That pairing code is invalid, expired, or already used." }).waitFor();
  await approveShownPairingCode(admin, wall);
});

test("two quick presses of Show a new code leave the wall display with the one code that its page shows, and a page whose code expired offers a new one in place of the server address form", { timeout: 90_000 }, async (t) => {
  const { admin, wall, origin, setupCode, dataDirectory, now } = await unclaimedHousehold(t);
  await claimHousehold(admin, origin, setupCode);
  await connect(wall, origin);
  const old = await shownCode(wall);
  await newCodeButton(wall).dblclick();
  await wall.locator("output code").filter({ hasNotText: old }).waitFor();
  await wall.waitForLoadState("networkidle");
  await admin.reload();
  const listed = admin.getByRole("button", { name: /^Approve the wall display showing / });
  assert.equal(await listed.count(), 1);
  const code = await shownCode(wall);
  assert.equal(await listed.getAttribute("aria-label"), `Approve the wall display showing ${code}`);

  pairingCodesLast(dataDirectory, 0, now());
  await wall.getByRole("heading", { name: "Pairing code expired" }).waitFor({ timeout: 15_000 });
  assert.equal(await wall.getByLabel("Server URL").count(), 0);
  // It waits for a press: it is not the packaged client's browser.
  await wall.waitForTimeout(4_000);
  await newCodeButton(wall).click();
  await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor();
  assert.notEqual(await shownCode(wall), code);
  await approveShownPairingCode(admin, wall);
});

test("a press of Show a new code is not lost when the page learns at the same moment that the code expired", { timeout: 60_000 }, async (t) => {
  const { admin, wall, origin, setupCode, dataDirectory, now } = await unclaimedHousehold(t);
  await claimHousehold(admin, origin, setupCode);
  // The page's checks are answered when the test says so: that the code is gone, right behind the press.
  await wall.addInitScript(() => {
    const page = window as unknown as { answerChecks: () => void };
    const checked = new Promise<void>((resolve) => { page.answerChecks = resolve; });
    const ask = window.fetch.bind(window);
    window.fetch = async (...request) => {
      if (request[0] !== "/wall/pairing-status") return ask(...request);
      await checked;
      return new Response(null, { status: 410 });
    };
  });
  await connect(wall, origin);
  const old = await shownCode(wall);
  pairingCodesLast(dataDirectory, 0, now());
  await newCodeButton(wall).evaluate((button: HTMLElement) => {
    button.click();
    (window as unknown as { answerChecks: () => void }).answerChecks();
  });

  await wall.locator("output code").filter({ hasNotText: old }).waitFor({ timeout: 15_000 });
  assert.equal(await wall.getByRole("heading", { name: "Pairing code expired" }).count(), 0);
});

test("in a browser without scripts, Check approval shows the warning in the code's last minute, and Show a new code replaces a code that lasts and one that expired", { timeout: 90_000 }, async (t) => {
  const { admin, origin, setupCode, dataDirectory, certificates, now } = await unclaimedHousehold(t);
  await claimHousehold(admin, origin, setupCode);
  const context = await launchTrustedFirefox(join(dataDirectory, "..", "without-scripts"), certificates.caPath, { javaScriptEnabled: false });
  try {
    const wall = await context.newPage();
    await connect(wall, origin);
    const first = await shownCode(wall);
    await wall.getByText("If it does not, choose Check approval.").waitFor();
    pairingCodesLast(dataDirectory, 55_000, now());
    await wall.getByRole("link", { name: "Check approval" }).click();
    await wall.getByRole("status").filter({ hasText: "This code expires in less than 1 minute." }).waitFor();
    await newCodeButton(wall).click();
    await wall.locator("output code").filter({ hasNotText: first }).waitFor();
    const second = await shownCode(wall);
    pairingCodesLast(dataDirectory, 0, now());
    await wall.getByRole("link", { name: "Check approval" }).click();
    await wall.getByRole("heading", { name: "Pairing code expired" }).waitFor();
    await newCodeButton(wall).click();
    await wall.locator("output code").filter({ hasNotText: second }).waitFor();
  } finally {
    await context.close();
  }
});

test("at doubled text size in a window 320 CSS px wide, in both fonts a wall display is most often drawn in, the pairing code page with its warning and the page of an expired code keep everything of the sheet in the window and the text of each button inside it", { timeout: 60_000 }, async (t) => {
  const { admin, wall, origin, setupCode, dataDirectory, now } = await unclaimedHousehold(t, { viewport: { width: 320, height: 640 }, textSize: 200 });
  await claimHousehold(admin, origin, setupCode);
  await connect(wall, origin);
  const assertFits = async (screen: string) => {
    for (const font of widgetFonts) {
      await wall.evaluate((font) => { document.documentElement.style.fontFamily = `"${font}"`; }, font);
      assert.ok(await isDrawnIn(wall, font, "main section button"), `${font} is not the font drawn`);
      // A word too long for its line runs out of its element without making it wider, so the words are measured too.
      const beyond = await wall.evaluate(() => [...document.querySelectorAll("main section, main section *")]
        .filter((element) => {
          const words = document.createRange();
          words.selectNodeContents(element);
          const { right } = element.getBoundingClientRect();
          return right > 320.5 || words.getBoundingClientRect().right > right + 0.5 || (element.matches("button, a") && element.scrollWidth > element.clientWidth);
        })
        .map((element) => `${element.localName} "${(element.textContent ?? "").trim().slice(0, 30)}"`));
      assert.deepEqual(beyond, [], `${screen}, ${font}`);
    }
  };
  await assertFits("pairing code");
  pairingCodesLast(dataDirectory, 58_000, now());
  await wall.reload();
  await wall.getByRole("status").filter({ hasText: "This code expires in less than 1 minute." }).waitFor();
  await assertFits("pairing code about to expire");
  pairingCodesLast(dataDirectory, 0, now());
  await wall.getByRole("heading", { name: "Pairing code expired" }).waitFor({ timeout: 15_000 });
  await assertFits("pairing code expired");
});

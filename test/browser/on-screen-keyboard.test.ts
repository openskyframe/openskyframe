import assert from "node:assert/strict";
import { test } from "node:test";
import type { Locator, Page, Response } from "playwright-core";
import { claimHousehold, pairedEditingWall, replaceWithNewPage, unclaimedHousehold } from "./support.ts";

// The reference wall display keeps Firefox's window maximised, and its on-screen keyboard, a layer-shell surface,
// shrinks that window to the space above it: a 1920 x 1080 page becomes 1920 x 540 above a 540 px keyboard. These
// tests make the same change by resizing the viewport, as no on-screen keyboard runs here.
const fullScreen = { width: 1920, height: 1080 };
const aboveTheKeyboard = { width: 1920, height: 540 };
// A field in the lower half of the page, which the keyboard covers.
const fieldTop = 810;

/**
 * Moves the field down the page by a margin of its own, until its top is `top` px from the top of the viewport. A page
 * that centres its content moves the field by only part of the margin, so the margin is corrected until it fits.
 */
async function placeFieldAt(field: Locator, top: number) {
  await field.evaluate((element: HTMLElement, wanted) => {
    for (let attempt = 0; attempt < 20 && Math.round(element.getBoundingClientRect().top) !== wanted; attempt += 1) {
      const margin = parseFloat(getComputedStyle(element).marginTop) || 0;
      element.style.marginTop = `${margin + wanted - element.getBoundingClientRect().top}px`;
    }
  }, top);
  assert.equal(Math.round(await field.evaluate((element) => element.getBoundingClientRect().top)), top);
}

/** Lets the browser lay the page out and run what the resize started, without scrolling anything itself. */
async function settle(page: Page) {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

async function assertWhollyInView(field: Locator, name: string) {
  const { box, viewport } = await field.evaluate((element) => ({
    box: element.getBoundingClientRect().toJSON() as { top: number; bottom: number; left: number; right: number },
    viewport: { width: window.innerWidth, height: window.innerHeight },
  }));
  assert.ok(box.top >= 0 && box.left >= 0 && box.bottom <= viewport.height && box.right <= viewport.width,
    `${name} lies at ${JSON.stringify(box)}, outside the visible ${viewport.width} x ${viewport.height} viewport`);
}

/** The page's script sources: served from its own address or named by hash, never inline script as such. */
function assertNoInlineScript(response: Response | null, name: string) {
  assert.ok(response, name);
  const policy = response.headers()["content-security-policy"] ?? "";
  const sources = /(?:^|; )script-src ([^;]*)/.exec(policy)?.[1].split(" ") ?? [];
  assert.ok(sources.length > 0, `${name}: ${policy}`);
  for (const source of sources) assert.match(source, /^(?:'self'|'sha256-[A-Za-z0-9+/]+=*')$/, `${name}: ${policy}`);
  assert.doesNotMatch(policy, /script-src-(?:elem|attr)/, name);
}

async function keyboardOpensUnder(page: Page, field: Locator, name: string) {
  await page.setViewportSize(fullScreen);
  await placeFieldAt(field, fieldTop);
  await field.focus();
  await page.setViewportSize(aboveTheKeyboard);
  await settle(page);
  await assertWhollyInView(field, name);
}

test("when the on-screen keyboard shrinks the wall page, the focused field of the server connection form is scrolled into view, under a policy that allows no inline script", { timeout: 60_000 }, async (t) => {
  const { admin, wall, origin, setupCode } = await unclaimedHousehold(t, { viewport: fullScreen });
  await claimHousehold(admin, origin, setupCode);
  assertNoInlineScript(await wall.goto(origin + "/wall"), "The server connection form");
  await keyboardOpensUnder(wall, wall.getByLabel("Server URL"), "The Server URL field");
});

test("when the on-screen keyboard shrinks the wall page, the focused field of the event editor is scrolled into view, under a policy that allows no inline script", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t, { viewport: fullScreen });
  const wall = await replaceWithNewPage(paired);
  assertNoInlineScript(await wall.goto(origin + "/wall/events/new?month=2027-06"), "The event editor");
  await wall.getByRole("heading", { name: "Add event" }).waitFor();
  await keyboardOpensUnder(wall, wall.getByLabel("Title"), "The Title field");
});

test("a resize of the wall page with no form field focused leaves its scroll position where it was", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t, { viewport: fullScreen });
  const wall = await replaceWithNewPage(paired, origin + "/wall/events/new?month=2027-06");
  await wall.getByRole("heading", { name: "Add event" }).waitFor();
  const title = wall.getByLabel("Title");
  // The page is made taller than the viewport, scrolled part of the way down, and nothing on it has focus.
  await placeFieldAt(title, 2 * fullScreen.height);
  const scrolled = await title.evaluate((element) => {
    (document.activeElement as HTMLElement | null)?.blur();
    const scroller = document.scrollingElement ?? document.documentElement;
    scroller.scrollTop = 300;
    return { scrollTop: scroller.scrollTop, focused: document.activeElement === document.body };
  });
  assert.deepEqual(scrolled, { scrollTop: 300, focused: true });

  await wall.setViewportSize(aboveTheKeyboard);
  await settle(wall);
  assert.equal(await wall.evaluate(() => (document.scrollingElement ?? document.documentElement).scrollTop), 300);
});

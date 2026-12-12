import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { contrast, materialExtremes, materials, themes } from "../../src/design-tokens.ts";
import { startAdministrationServer } from "../../src/server.ts";
import { wallHooks } from "../../src/browser/wall-markup.ts";
import { describeShortContrast, measureContrast } from "./rendered-contrast.ts";
import { launchTrustedFirefox, testCertificates } from "./support.ts";
import { referenceScreen, walkEveryEntry } from "./touch-target-walk.ts";

// The same walk in a dark colour scheme is touch-targets-dark.test.ts, in another group of the Firefox suite.
test("every page and state the walk opens, wall and administration, has touch-sized controls, text at its role's size, no sideways scrolling, the contrast WCAG 2.2 AA asks of what the browser drew, named controls, a whole focus outline on each control Tab reaches in reading order and no WCAG 2.2 A or AA violation the automated audit finds, with full effects and in reduced-effects mode", { timeout: 300_000 }, async (t) => {
  await walkEveryEntry(t, {});
});

test("the measurement of rendered contrast fails a text or a boundary drawn below its ratio, with text on glass measured over the darkest backdrop the material declares", { timeout: 60_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-contrast-browser-"));
  const certificates = testCertificates(directory);
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  let browser: Awaited<ReturnType<typeof launchTrustedFirefox>> | undefined;
  t.after(async () => {
    await browser?.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  server = await startAdministrationServer({ directory: join(directory, "data"), host: "127.0.0.1", port: 0, ...certificates });
  browser = await launchTrustedFirefox(join(directory, "firefox"), certificates.caPath, { viewport: referenceScreen });
  const page = await browser.newPage();
  await page.goto(server.origin);
  await page.getByRole("heading", { name: "Claim this installation" }).waitFor();
  assert.deepEqual((await measureContrast(page)).short, []);

  // Rules no pairing declares, set through the page's own style object, which its policy allows: help text in the
  // divider colour, a field bounded by the divider colour, and the brand mark on glass in the accent colour, which
  // reaches 4.5:1 over the lightest backdrop glass declares but not over the darkest.
  await page.evaluate(() => {
    document.querySelector<HTMLElement>(".help")!.style.color = "var(--color-border)";
    document.querySelector<HTMLElement>("input[name=setupCode]")!.style.borderColor = "var(--color-border)";
    document.querySelector<HTMLElement>(".brand")!.style.color = "var(--color-accent)";
  });
  const { short } = await measureContrast(page);
  assert.deepEqual(short.map(({ element, what, needs }) => ({ element, what, needs })), [
    { element: 'p.brand "OpenSkyframe"', what: "text", needs: 4.5 },
    { element: 'div.help "Use at least 15 characters."', what: "text", needs: 4.5 },
    { element: 'input "Setup code"', what: "boundary", needs: 3 },
  ]);
  // Over the darkest backdrop, as the declaration computes it; over what lies under the mark here it would pass.
  const overDarkest = contrast(themes.light["color.accent"], materialExtremes("glass", "light")[1]);
  assert.ok(Math.abs(short[0].ratio - overDarkest) < 0.05, `Expected ${overDarkest.toFixed(2)}:1, got ${short[0].ratio}:1`);
  assert.ok(short[1].ratio < 1.5, `Expected the divider colour far below 4.5:1, got ${short[1].ratio}`);
  assert.ok(short[2].ratio < 1.5, `Expected the divider colour far below 3:1, got ${short[2].ratio}`);
  assert.deepEqual(describeShortContrast("claim", short.slice(0, 1)), [`claim: the text of p.brand "OpenSkyframe" is ${short[0].ratio}:1, needs 4.5:1`]);
});

test("the frosted surface, which no page draws yet, is drawn translucent and blurred as declared, its text reaches its contrast, and reduced motion and reduced-effects mode draw it opaque and unblurred", { timeout: 60_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-frosted-browser-"));
  const certificates = testCertificates(directory);
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  let browser: Awaited<ReturnType<typeof launchTrustedFirefox>> | undefined;
  t.after(async () => {
    await browser?.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  server = await startAdministrationServer({ directory: join(directory, "data"), host: "127.0.0.1", port: 0, ...certificates });
  browser = await launchTrustedFirefox(join(directory, "firefox"), certificates.caPath, { viewport: referenceScreen });
  const page = await browser.newPage();
  await page.goto(server.origin);
  await page.getByRole("heading", { name: "Claim this installation" }).waitFor();
  // A widget as a later component would add one: a frosted surface with a heading and a secondary line.
  await page.evaluate(() => {
    const widget = document.querySelector("main")!.appendChild(document.createElement("div"));
    widget.className = "frosted";
    widget.innerHTML = "<h2>Weather</h2><p class=\"help\">Updated a minute ago</p>";
  });
  const surface = () => page.locator(".frosted").evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, backdrop: style.backdropFilter };
  });
  const { surface: declared, opacity, blur } = materials.frosted;
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(themes.light[declared].slice(at, at + 2), 16));

  assert.deepEqual(await surface(), { background: `rgba(${r}, ${g}, ${b}, ${opacity})`, backdrop: `blur(${blur}px) saturate(1.4)` });
  assert.deepEqual(describeShortContrast("frosted surface", (await measureContrast(page)).short), []);
  const opaque = { background: `rgb(${r}, ${g}, ${b})`, backdrop: "none" };
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.deepEqual(await surface(), opaque);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate((hook) => document.documentElement.setAttribute(hook, "reduced"), wallHooks.appearanceEffects);
  assert.deepEqual(await surface(), opaque);
  assert.deepEqual(describeShortContrast("frosted surface in reduced-effects mode", (await measureContrast(page)).short), []);
});

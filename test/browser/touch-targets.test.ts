import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Locator, Page } from "playwright-core";
import { contrast, materialExtremes, materials, themes } from "../../src/design-tokens.ts";
import { startAdministrationServer } from "../../src/server.ts";
import { wallHooks } from "../../src/browser/wall-markup.ts";
import { householdDateAt } from "../../src/browser/widget-entries.ts";
import { householdPeriod } from "../../src/event-timing.ts";
import { defaultRegions, prepareWallLayout } from "../../src/wall-layout.ts";
import { withDatabase } from "../recorded-household.ts";
import { describeShortContrast, measureContrast } from "./rendered-contrast.ts";
import { launchTrustedFirefox, pairedEditingWall, replaceWithNewPage, testCertificates } from "./support.ts";
import { assertEveryControlIsTouchSized, assertTouchSized, referenceScreen, target, walkEveryEntry } from "./touch-target-walk.ts";

// The walk's second and third parts are touch-targets-continued.test.ts and touch-targets-last.test.ts, and the walk in
// a dark colour scheme is touch-targets-dark.test.ts, touch-targets-dark-continued.test.ts and
// touch-targets-dark-last.test.ts, each in a group of its own of the Firefox suite (#409).
test("in the walk's first part, every page and state the walk opens, wall and administration, has touch-sized controls, text at its role's size, no sideways scrolling, the contrast WCAG 2.2 AA asks of what the browser drew, named controls, a whole focus outline on each control Tab reaches in reading order and no WCAG 2.2 A or AA violation the automated audit finds, with full effects and in reduced-effects mode", { timeout: 450_000 }, async (t) => {
  await walkEveryEntry(t, {}, "first");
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
  // divider colour, a field bounded by the divider colour, and text on glass in the accent colour, which
  // reaches 4.5:1 over the lightest backdrop glass declares but not over the darkest.
  await page.evaluate(() => {
    document.querySelector<HTMLElement>(".help")!.style.color = "var(--color-border)";
    document.querySelector<HTMLElement>("input[name=setupCode]")!.style.borderColor = "var(--color-border)";
    const bar = document.querySelector("main")!.appendChild(document.createElement("div"));
    bar.className = "navigation-bar";
    bar.innerHTML = "<p>Calendar read-only</p>";
    bar.querySelector("p")!.style.color = "var(--color-accent)";
  });
  const { short } = await measureContrast(page);
  assert.deepEqual(short.map(({ element, what, needs }) => ({ element, what, needs })), [
    { element: 'div.help "Use at least 15 characters."', what: "text", needs: 4.5 },
    { element: 'p "Calendar read-only"', what: "text", needs: 4.5 },
    { element: 'input "Setup code"', what: "boundary", needs: 3 },
  ]);
  // Over the darkest backdrop, as the declaration computes it; over what lies under the mark here it would pass.
  const overDarkest = contrast(themes.light["color.accent"], materialExtremes("glass", "light")[1]);
  assert.ok(Math.abs(short[1].ratio - overDarkest) < 0.05, `Expected ${overDarkest.toFixed(2)}:1, got ${short[1].ratio}:1`);
  assert.ok(short[0].ratio < 1.5, `Expected the divider colour far below 4.5:1, got ${short[0].ratio}`);
  assert.ok(short[2].ratio < 1.5, `Expected the divider colour far below 3:1, got ${short[2].ratio}`);
  assert.deepEqual(describeShortContrast("claim", short.slice(0, 1)), [`claim: the text of div.help "Use at least 15 characters." is ${short[0].ratio}:1, needs 4.5:1`]);
});

test("a widget's frosted surface is drawn translucent and blurred as declared, its text reaches its contrast, and reduced motion and reduced-effects mode draw it opaque and unblurred", { timeout: 60_000 }, async (t) => {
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
  // A widget with a heading and a secondary line.
  await page.evaluate(() => {
    const widget = document.querySelector("main")!.appendChild(document.createElement("div"));
    widget.className = "widget";
    widget.innerHTML = "<h2>Weather</h2><p class=\"help\">Updated a minute ago</p>";
  });
  const surface = () => page.locator(".widget").evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, backdrop: style.backdropFilter };
  });
  const { surface: declared, opacity, blur, saturation } = materials.frosted;
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(themes.light[declared].slice(at, at + 2), 16));

  assert.deepEqual(await surface(), { background: `rgba(${r}, ${g}, ${b}, ${opacity.light})`, backdrop: `blur(${blur}px) saturate(${saturation / 100})` });
  assert.deepEqual(describeShortContrast("frosted surface", (await measureContrast(page)).short), []);
  const opaque = { background: `rgb(${r}, ${g}, ${b})`, backdrop: "none" };
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.deepEqual(await surface(), opaque);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate((hook) => document.documentElement.setAttribute(hook, "reduced"), wallHooks.appearanceEffects);
  assert.deepEqual(await surface(), opaque);
  assert.deepEqual(describeShortContrast("frosted surface in reduced-effects mode", (await measureContrast(page)).short), []);
});

// A control the keyboard reaches draws its focus outline: the widgets' links, beside the walk's check of every control.
async function assertKeyboardFocusIsVisible(control: Locator) {
  await control.focus();
  const focus = await control.evaluate((element) => {
    const style = getComputedStyle(element);
    return { focused: element.matches(":focus-visible"), outline: style.outlineStyle, width: parseFloat(style.outlineWidth) };
  });
  assert.equal(focus.focused, true);
  assert.notEqual(focus.outline, "none");
  assert.ok(focus.width >= 2, `Expected a visible focus outline, got ${focus.width}px`);
}

test("each entry of Up next is a touch-sized link, in the default right region and in a top region at its shortest", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t);
  const hour = 60 * 60 * 1000;
  const at = (offset: number) => new Date(Date.now() + offset).toISOString();
  // An event in progress, one later today or tomorrow, and a daily series: Up next shows them by the server's clock.
  withDatabase(dataDirectory, (database) => database.exec(`
    INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
    VALUES ('swim', 'timed', '${at(-hour)}', '${at(hour)}', 'Swim practice', '', '', 'America/Chicago'),
           ('dentist', 'timed', '${at(3 * hour)}', '${at(4 * hour)}', 'Dentist', 'Bring forms', '', 'America/Chicago');
    INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone,
      recurrence_frequency, recurrence_weekdays, recurrence_end_date, recurrence_count)
    VALUES ('reading', 'timed', '${at(2 * hour)}', '${at(2 * hour + hour / 2)}', 'Reading time', '', '', 'America/Chicago', 'daily', NULL, NULL, NULL);
  `));
  const entries = async (wall: Page, count: number) => {
    const links = wall.locator("[data-widget=upcoming] a.entry");
    await links.first().waitFor();
    const visible = await links.filter({ visible: true }).all();
    assert.equal(visible.length, count);
    for (const link of visible) assertTouchSized(await target(link));
  };

  let wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.goto(origin + "/wall/calendar");
  await entries(wall, 4);
  await assertEveryControlIsTouchSized(wall, "calendar with Up next");
  await assertKeyboardFocusIsVisible(wall.locator("[data-widget=upcoming] a.entry").first());

  withDatabase(dataDirectory, (database) => prepareWallLayout(database).storeRegions({
    ...defaultRegions,
    top: { on: true, size: "short", placements: [{ type: "upcoming", size: "small", options: {} }] },
    right: { on: false, size: "medium", placements: [] },
  }));
  wall = await replaceWithNewPage(wall, origin + "/wall/calendar");
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await entries(wall, 1);
  await assertEveryControlIsTouchSized(wall, "calendar with Up next in a short top region");
});

test("the agenda's title, each of its four entries and its last line are touch-sized links inside the widget, in the default right region", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t);
  const hour = 60 * 60 * 1000;
  // The clock of the server, and so of the wall display, stands at noon of the household's date, so that the six
  // events fall within its day at whatever time the test is run: from a few minutes before midnight some fell on the
  // next date, and no last line was drawn.
  const today = householdDateAt(Date.now(), "America/Chicago");
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(householdPeriod(today, today, "America/Chicago").startsAt) + 12 * hour });
  const at = (offset: number) => new Date(Date.now() + offset).toISOString();
  // Six events, one starting each minute from now, all today's: four are shown and the last line counts two more.
  withDatabase(dataDirectory, (database) => database.exec(`
    INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES
    ${Array.from({ length: 6 }, (_, index) => `('agenda-${index}', 'timed', '${at(index * 60_000)}', '${at(index * 60_000 + hour)}',
      'Agenda event ${index}', '', '', 'America/Chicago')`).join(",")};
  `));
  const wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.goto(origin + "/wall/calendar");
  const agenda = wall.locator("[data-widget=agenda]");
  await agenda.waitFor();
  const widget = await target(agenda);
  const inside = (box: Awaited<ReturnType<typeof target>>, name: string) => assert.ok(box.y >= widget.y && box.y + box.height <= widget.y + widget.height + 0.5,
    `Expected the ${name} ${JSON.stringify(box)} inside the agenda ${JSON.stringify(widget)}`);

  const shown = await agenda.locator("a.entry").filter({ visible: true }).all();
  assert.equal(shown.length, 4);
  const links: [string, Locator][] = [["title", agenda.getByRole("link", { name: "Today in the calendar" })],
    ...shown.map((link, index): [string, Locator] => [`entry ${index}`, link]),
    ["last line", agenda.getByRole("link", { name: "2 more today" })]];
  for (const [name, link] of links) {
    const box = await target(link);
    assertTouchSized(box);
    inside(box, name);
  }
  await assertEveryControlIsTouchSized(wall, "calendar with the agenda");
  await assertKeyboardFocusIsVisible(agenda.getByRole("link", { name: "Today in the calendar" }));
});

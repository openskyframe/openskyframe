// A wall display six hours after the last touch, when any page of it is dark, and what counts as a touch. Before that, and
// what wakes it, are in idle-month-view.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { sizes } from "../../src/design-tokens.ts";
import { prepareWallLayout } from "../../src/wall-layout.ts";
import { withDatabase } from "../recorded-household.ts";
import { answered, dark, idleWall, jump, lit, minutes, readable, replaced, run, runningPicture, scrolledToFocus, showsReadOnly, turn, untilDark } from "./idle-wall.ts";
import { fingersOn, setWallAppearance } from "./support.ts";

/** The forms a page sends from here on, and what the browser asks, which is answered so. */
function watchForms(wall: Page, accept: boolean) {
  const [posted, asked]: string[][] = [[], []];
  wall.on("request", (request) => { if (request.method() === "POST") posted.push(new URL(request.url()).pathname); });
  wall.on("dialog", (dialog) => {
    asked.push(dialog.type());
    void (accept ? dialog.accept() : dialog.dismiss());
  });
  return { posted, asked };
}

test("six hours after the last touch the picture ends and the whole window is black, with no scroll bar, focus outline, pointer or frame drawn; a touch over a link shows the calendar and does not follow it, and a second one does", { timeout: 90_000 }, async (t) => {
  const { wall, admin, event, canvas, told, eventAt, settle } = await idleWall(t, { hasTouch: true });
  // A window as low as this scrolls.
  await wall.setViewportSize({ width: 1280, height: 420 });
  await event.focus();
  await wall.keyboard.press("Shift");
  await scrolledToFocus(wall);
  const state = () => wall.evaluate(() => ({
    address: location.href, focused: document.activeElement?.textContent ?? "", outlined: getComputedStyle(document.activeElement as Element).outlineStyle,
    scrolled: document.scrollingElement?.scrollTop, scrollBar: getComputedStyle(document.documentElement).scrollbarColor,
  }));
  const before = await state();
  assert.ok(before.scrolled);
  assert.notEqual(before.outlined, "none");
  const at = await eventAt();

  await untilDark(wall, { shortBy: 1000 });
  await canvas.waitFor();
  assert.equal(await wall.locator(dark).count(), 0);
  await jump(wall, 1000);
  await wall.locator(dark).waitFor();
  assert.equal(await canvas.count(), 0);
  assert.deepEqual(await lit(wall, admin), { of: 1280 * 420, pixels: 0 });
  assert.deepEqual(await wall.locator(dark).evaluate((layer) => {
    const { x, y, right, bottom } = layer.getBoundingClientRect();
    return {
      covers: x === 0 && y === 0 && right >= document.documentElement.clientWidth && bottom === innerHeight, onTop: document.elementFromPoint(640, 210) === layer,
      pointer: getComputedStyle(layer).cursor, styled: layer.hasAttribute("style"), hidden: layer.getAttribute("aria-hidden"), children: layer.childElementCount,
    };
  }), { covers: true, onTop: true, pointer: "none", styled: false, hidden: "true", children: 0 });
  // Playwright's Firefox draws no scroll bar. One that does would draw it beside the layer, in this colour.
  assert.equal((await state()).scrollBar, "rgb(0, 0, 0) rgb(0, 0, 0)");
  // Through a minute of the household's clock and the checks in it, no frame is asked for and nothing lights up.
  await wall.evaluate(() => {
    const frames = { asked: 0 };
    const { requestAnimationFrame } = globalThis;
    Object.assign(globalThis, { frames, requestAnimationFrame: (draw: FrameRequestCallback) => { frames.asked++; return requestAnimationFrame(draw); } });
  });
  await wall.mouse.move(300, 200, { steps: 3 });
  await run(wall, 61_000);
  assert.equal(await wall.evaluate(() => (globalThis as unknown as { frames: { asked: number } }).frames.asked), 0);
  assert.deepEqual(await lit(wall, admin), { of: 1280 * 420, pixels: 0 });

  await wall.evaluate(() => { (globalThis as unknown as { told: string[] }).told.length = 0; });
  await wall.touchscreen.tap(...at);
  assert.ok((await lit(wall, admin)).pixels > 1280 * 420 / 2, "Expected the calendar on screen at once");
  assert.deepEqual(await told(), []);
  await settle();
  assert.equal(await wall.locator(dark).count(), 0);
  assert.deepEqual(await told(), []);
  assert.deepEqual(await state(), before);

  await wall.touchscreen.tap(...at);
  await wall.getByRole("heading", { name: "Dentist" }).waitFor();
  assert.notEqual(wall.url(), before.address);
});

test("with reduced effects the display is dark at the same time, and one that was hidden meanwhile is awake when it is shown again, without a touch", { timeout: 60_000 }, async (t) => {
  const { wall, admin, canvas } = await idleWall(t);
  await wall.emulateMedia({ reducedMotion: "reduce" });
  await untilDark(wall, { shortBy: 1000 });
  await canvas.waitFor();
  assert.equal(await wall.locator(dark).count(), 0);
  assert.ok((await lit(wall, admin)).pixels > 0);
  await jump(wall, 1000);
  await wall.locator(dark).waitFor();
  assert.deepEqual([await canvas.count(), (await lit(wall, admin)).pixels], [0, 0]);
  // A browser that draws every page in a person's own colours does not light it.
  await wall.emulateMedia({ forcedColors: "active" });
  assert.equal((await lit(wall, admin)).pixels, 0);
  await wall.emulateMedia({ forcedColors: "none" });

  await turn(wall, true);
  await jump(wall, 60 * minutes);
  await turn(wall, false);
  assert.equal(await wall.locator(dark).count(), 0);
  assert.ok((await lit(wall, admin)).pixels > 0);
  await untilDark(wall, { shortBy: 1000 });
  assert.equal(await wall.locator(dark).count(), 0);
  await jump(wall, 1000);
  await wall.locator(dark).waitFor();
});

test("titles that are hidden and a server that is lost while the display is dark do not light it: a touch then shows the calendar as it is now, with no hidden title, and once more the disconnected calendar", { timeout: 120_000 }, async (t) => {
  const { wall, admin, display, nextCheck, stopServer } = await runningPicture(t);
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  await untilDark(wall);
  await wall.locator(dark).waitFor();
  await admin.getByLabel("Calendar visibility").selectOption({ label: "Busy only" });
  await admin.getByRole("button", { name: "Save calendar settings" }).click();
  await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
  await setWallAppearance(admin, 1, { theme: "dark" });
  await nextCheck();
  await showsReadOnly(wall);
  assert.equal(await wall.locator("html").getAttribute("data-theme"), "dark");
  assert.equal((await lit(wall, admin)).pixels, 0);
  // Every page of the display is looked at from here on.
  const watch = () => {
    const seen = (globalThis as unknown as { sawTitle?: string[] }).sawTitle ??= [];
    new MutationObserver(() => {
      if (/Dentist|Choir practice|Bin day/.test(document.body?.innerText ?? "")) seen.push(document.body.innerText);
    }).observe(document, { childList: true, subtree: true, attributes: true });
  };
  await display.addInitScript(watch);
  await wall.evaluate(watch);
  const sawTitle = () => wall.evaluate(() => (globalThis as unknown as { sawTitle: string[] }).sawTitle);
  await wall.touchscreen.tap(960, 540);
  assert.deepEqual(await sawTitle(), []);
  await run(wall, 1000);
  await replaced(wall);
  await wall.locator("td .event-title", { hasText: "Busy" }).first().waitFor();
  assert.deepEqual(await sawTitle(), []);
  assert.equal(await wall.locator(dark).count(), 0);

  await untilDark(wall);
  await wall.locator(dark).waitFor();
  await nextCheck();
  await stopServer();
  // Several checks find nobody.
  for (let check = 0; check < 3; check++) await jump(wall, 16_000);
  await showsReadOnly(wall);
  assert.equal(await wall.locator(dark).count(), 1);
  assert.equal((await lit(wall, admin)).pixels, 0);
  await wall.touchscreen.tap(960, 540);
  await wall.clock.runFor(400);
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor();
  assert.match(await readable(wall), /Busy/);
});

test("a pairing revoked while the display is dark leaves for the pairing page without a touch, and that page does not go dark", { timeout: 90_000 }, async (t) => {
  const { wall, admin, origin, nextCheck } = await runningPicture(t);
  await untilDark(wall);
  await wall.locator(dark).waitFor();
  await nextCheck();
  await admin.getByRole("button", { name: "Revoke wall display 1" }).click();
  await admin.getByRole("button", { name: "Revoke wall display 1" }).waitFor({ state: "detached" });
  await jump(wall, 16_000);
  await wall.getByRole("heading", { name: "Connect this wall display" }).waitFor();
  assert.equal(wall.url(), origin + "/wall");
  assert.equal(await wall.evaluate(() => localStorage.getItem("openskyframe.disconnectedCalendar")), null);
  await wall.clock.fastForward(400 * minutes);
  assert.equal(await wall.locator(dark).count(), 0);
  assert.ok((await lit(wall, admin)).pixels > 0);
});

test("a half-written form gets no picture, though a month is behind its panel, and goes dark: it has no focus meanwhile, and a touch over its button, a press beside its panel or Escape leaves it as it was, open, and sends nothing", { timeout: 90_000 }, async (t) => {
  const { wall, admin, origin } = await idleWall(t, { hasTouch: true });
  await wall.goto(origin + "/wall/calendar");
  await wall.getByRole("link", { name: "Add event" }).click();
  const title = wall.getByLabel("Title");
  await title.fill("Swimming gala");
  await wall.keyboard.press("ArrowLeft");
  const written = () => title.evaluate((field: HTMLInputElement) => [field.value, field.selectionStart, document.activeElement === field]);
  assert.deepEqual(await written(), ["Swimming gala", 12, true]);
  const save = wall.getByRole("button", { name: "Save event" });
  await save.scrollIntoViewIfNeeded();
  const box = await save.boundingBox();
  assert.ok(box);
  const address = wall.url();
  const sent: string[] = [];
  wall.on("request", (request) => { if (request.method() !== "GET") sent.push(request.url()); });

  assert.equal(await wall.locator(".calendar > table").count(), 1);
  await jump(wall, 11 * minutes);
  await run(wall, 1000);
  assert.equal(await wall.locator(".idle-layer").count(), 0);
  assert.deepEqual(await written(), ["Swimming gala", 12, true]);

  await untilDark(wall);
  await wall.locator(dark).waitFor();
  assert.equal((await lit(wall, admin)).pixels, 0);
  assert.deepEqual(await written(), ["Swimming gala", 12, false]);
  await wall.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await run(wall, 1000);
  assert.equal(await wall.locator(dark).count(), 0);
  assert.deepEqual(await written(), ["Swimming gala", 12, true]);
  assert.deepEqual([wall.url(), sent], [address, []]);

  // On the panel's own page these two would close it.
  const panel = await wall.locator(".sheet section").boundingBox();
  assert.ok(panel && panel.x > 40, JSON.stringify(panel));
  for (const wake of [() => wall.touchscreen.tap(20, 500), () => wall.keyboard.press("Escape")]) {
    await untilDark(wall);
    await wall.locator(dark).waitFor();
    await wake();
    await run(wall, 1000);
    assert.equal(await wall.locator(dark).count(), 0);
    assert.deepEqual(await written(), ["Swimming gala", 12, true]);
    assert.deepEqual([wall.url(), sent], [address, []]);
  }
  // Awake, the same key closes it.
  await wall.keyboard.press("Escape");
  await wall.waitForURL((url) => url.href !== address);
});

test("the answer to a refused form is never sent again by a dark display that wakes: after a lost server that is back it opens the calendar", { timeout: 90_000 }, async (t) => {
  const { wall, origin, dataDirectory, stopServer, restartServer } = await idleWall(t, { hasTouch: true });
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  // Whoever is asked whether to send the form again says yes.
  const { posted, asked } = watchForms(wall, true);
  await wall.goto(origin + "/wall/lists");
  await wall.getByLabel("List name").fill("Groceries");
  await wall.getByRole("button", { name: "Create list" }).click();
  await wall.getByRole("link", { name: "Delete list" }).click();
  await wall.getByLabel("Administrator password").fill("not the password");
  posted.length = 0;
  await wall.getByRole("button", { name: "Delete list" }).click();
  await wall.getByText("The administrator password is incorrect.").waitFor();
  assert.deepEqual(posted, ["/wall/lists/delete"]);
  await untilDark(wall);
  await wall.locator(dark).waitFor();
  await answered(wall);
  await stopServer();
  await jump(wall, 16_000);
  await wall.locator("main").waitFor({ state: "hidden" });
  await restartServer();
  for (let check = 0; check < 2; check++) await jump(wall, 16_000);
  await answered(wall);
  assert.equal(await wall.locator(dark).count(), 1);
  await wall.touchscreen.tap(960, 540);
  await wall.clock.runFor(400);
  await wall.getByRole("link", { name: "Dentist" }).first().waitFor();
  assert.deepEqual([new URL(wall.url()).pathname, posted, asked], ["/wall/calendar", ["/wall/lists/delete"], []]);
  assert.deepEqual(withDatabase(dataDirectory, (database) => database.prepare("SELECT name FROM shared_lists").all().map((list) => (list as { name: string }).name)), ["Groceries"]);
});

for (const accept of [true, false]) {
  test(`a removal refused because the list changed is not sent again as a dark display wakes, whoever would ${accept ? "accept" : "decline"}, and the list is where it was scrolled to`, { timeout: 90_000 }, async (t) => {
    const { wall, origin, dataDirectory } = await idleWall(t, { hasTouch: true });
    const id = (kind: number, index: number) => `7a8b9c0d-${kind}${String(index).padStart(3, "0")}-4f60-8a9b-1c2d3e4f5a6b`;
    const change = (what: string) => withDatabase(dataDirectory, (database) => { database.exec("UPDATE shared_lists SET " + what); });
    const items = () => withDatabase(dataDirectory, (database) => database.prepare("SELECT id FROM shared_list_items").all().length);
    withDatabase(dataDirectory, (database) => {
      database.prepare("INSERT INTO shared_lists VALUES (?, 'Packing', 'as stored')").run(id(1, 0));
      for (let index = 0; index < 40; index++) database.prepare("INSERT INTO shared_list_items VALUES (?, ?, ?, ?, NULL)").run(id(2, index), id(1, 0), `Item ${index + 1}`, index);
    });
    const { posted, asked } = watchForms(wall, accept);
    /** Opens a page of the lists and waits for the end of its first check, which asks the server twice. */
    const opens = async (open: () => Promise<unknown>) => {
      const listsReply = wall.waitForResponse((response) => response.url().includes("/wall/lists/reply"));
      await open();
      await (await listsReply).finished();
      await answered(wall);
    };
    await opens(() => wall.goto(origin + "/wall/lists/view?list=" + id(1, 0)));
    change("revision = 'changed once'");
    await opens(() => wall.getByRole("button", { name: /^Remove Item 1(?![0-9])/ }).click());
    await wall.getByText("nothing was moved or removed").waitFor();
    assert.deepEqual(posted, ["/wall/lists/items/remove"]);
    await wall.mouse.wheel(0, 700);
    await wall.waitForFunction(() => scrollY === 700);

    await untilDark(wall);
    await wall.locator(dark).waitFor();
    change("name = 'Holiday', revision = 'changed twice'");
    await jump(wall, 16_000);
    await wall.locator("main").waitFor({ state: "hidden" });
    assert.equal(await wall.locator(dark).count(), 1);
    await wall.touchscreen.tap(960, 540);
    await wall.clock.runFor(400);
    await wall.getByRole("heading", { name: "Holiday" }).waitFor();
    await wall.waitForFunction(() => scrollY === 700);
    assert.deepEqual([new URL(wall.url()).pathname, posted, asked, items()], ["/wall/lists/view", ["/wall/lists/items/remove"], [], 40]);
    // Nor by the wait for a page that the browser does not leave.
    await jump(wall, 40_000);
    await answered(wall);
    assert.deepEqual([posted.length, asked, await wall.getByRole("main").isVisible()], [1, [], true]);
  });
}

test("a wall page that is opened, loaded again or opened in a new window more than six hours after the last touch shows the calendar, and starts its picture ten minutes later and goes dark six hours later", { timeout: 90_000 }, async (t) => {
  const { wall, admin, origin, canvas } = await idleWall(t);
  const openings: [string, () => Promise<Page>][] = [
    ["opened", async () => { await wall.goto(origin + "/wall/calendar"); return wall; }],
    ["loaded again", async () => { await wall.reload(); return wall; }],
    ["a new window", async () => {
      const window = await wall.context().newPage();
      await window.clock.install({ time: await wall.evaluate(() => Date.now()) });
      await window.goto(origin + "/wall/calendar");
      return window;
    }],
  ];
  for (const [name, open] of openings) {
    await untilDark(wall);
    await wall.locator(dark).waitFor();
    await jump(wall, 60 * minutes);
    const opened = await open();
    await opened.getByRole("link", { name: "Dentist" }).first().waitFor();
    await answered(opened);
    assert.equal(await opened.locator(".idle-layer").count(), 0, name);
    assert.ok((await lit(opened, admin)).pixels > 0, name);
    if (opened !== wall) await opened.close();
  }
  await wall.goto(origin + "/wall/calendar");
  await jump(wall, 10 * minutes - 5000);
  assert.equal(await canvas.count(), 0);
  await jump(wall, 5000);
  await canvas.waitFor();
  await untilDark(wall);
  await wall.locator(dark).waitFor();
});

test("a page the wall display replaces by itself, for a changed calendar, a lost server and one that is back, does not count as a touch: the display is dark six hours after the last one", { timeout: 120_000 }, async (t) => {
  const { wall, admin, dataDirectory, stopServer, restartServer } = await idleWall(t);
  // All of it before the ten minutes are over: under a picture the page would be held.
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  const lastTouch = () => wall.evaluate(() => localStorage.getItem("openskyframe.lastTouch"));
  const touched = await lastTouch();
  await jump(wall, 5 * minutes);
  await answered(wall);
  withDatabase(dataDirectory, (database) => { database.exec("UPDATE native_calendar_events SET title = 'Orthodontist' WHERE title = 'Dentist'"); });
  await jump(wall, 16_000);
  await wall.getByRole("link", { name: "Orthodontist" }).first().waitFor();
  assert.equal(await lastTouch(), touched);
  await answered(wall);
  await stopServer();
  await jump(wall, 16_000);
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor();
  assert.equal(await lastTouch(), touched);
  await answered(wall);
  await restartServer();
  await run(wall, 4000);
  await wall.getByRole("link", { name: "Orthodontist" }).first().waitFor();
  assert.equal(await lastTouch(), touched);
  // One more check, whose calendar is kept: one that is asked for just as the display is back is not (#411).
  await jump(wall, 16_000);
  await wall.waitForFunction(() => localStorage.getItem("openskyframe.disconnectedCalendar") !== null);
  await answered(wall);
  await stopServer();
  await jump(wall, 16_000);
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor();
  // The disconnected calendar page goes dark as the others do, and a server that is back does not light it.
  await untilDark(wall, { shortBy: 1000 });
  assert.equal(await wall.locator(dark).count(), 0);
  await jump(wall, 1000);
  await wall.locator(dark).waitFor();
  await answered(wall);
  await restartServer();
  await run(wall, 20_000);
  assert.equal((await lit(wall, admin)).pixels, 0);
  assert.equal(new URL(wall.url()).search.includes("disconnected"), true);
  assert.equal(await lastTouch(), touched);
  await wall.mouse.click(400, 400);
  await run(wall, 1000);
  await wall.getByRole("link", { name: "Orthodontist" }).first().waitFor();
  assert.equal(await wall.locator(dark).count(), 0);
});

test("a disconnected calendar page that is shown again after seven hours counts that as a touch: the calendar the wall display returns to is lit, and dark six hours later", { timeout: 90_000 }, async (t) => {
  const { wall, admin, event, stopServer, restartServer } = await idleWall(t);
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  await stopServer();
  await jump(wall, 16_000);
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor();
  await turn(wall, true);
  await jump(wall, 420 * minutes);
  await turn(wall, false);
  await answered(wall);
  await restartServer();
  await jump(wall, 16_000);
  await event.waitFor({ timeout: 25_000 });
  await answered(wall);
  assert.equal(await wall.locator(dark).count(), 0);
  assert.ok((await lit(wall, admin)).pixels > 0);
  await untilDark(wall);
  await wall.locator(dark).waitFor();
});

test("a dark display stays wholly black as its window gets another size, and a form that wakes as the on-screen keyboard comes back is not left covered and is told nothing of the touch", { timeout: 60_000 }, async (t) => {
  const { wall, admin, origin } = await idleWall(t, { hasTouch: true });
  await wall.setViewportSize({ width: 1280, height: 360 });
  await wall.goto(origin + "/wall/calendar");
  await wall.getByRole("link", { name: "Add event" }).click();
  const title = wall.getByLabel("Title");
  await title.fill("Swimming gala");
  const address = wall.url();
  await untilDark(wall);
  await wall.locator(dark).waitFor();
  // The keyboard took half the window, and goes as the field loses focus.
  for (const height of [720, 500, 720]) {
    await wall.setViewportSize({ width: 1280, height });
    await wall.waitForFunction((height) => innerHeight === height, height);
    assert.deepEqual(await lit(wall, admin), { of: 1280 * height, pixels: 0 });
  }
  await jump(wall, 30 * minutes);
  assert.equal((await lit(wall, admin)).pixels, 0);

  const sent: string[] = [];
  wall.on("request", (request) => { if (request.method() !== "GET") sent.push(request.url()); });
  const save = wall.getByRole("button", { name: "Save event" });
  await save.scrollIntoViewIfNeeded();
  await wall.setViewportSize({ width: 1280, height: 720 });
  const fingers = await fingersOn(wall);
  await fingers.press([640, 180]);
  assert.equal(await title.evaluate((field) => field === document.activeElement), true);
  await wall.setViewportSize({ width: 1280, height: 360 });
  await wall.waitForFunction(() => innerHeight === 360);
  assert.equal(await wall.locator(dark).evaluateAll((layers) => layers.every((layer) => getComputedStyle(layer).opacity === "0")), true);
  await fingers.lift([640, 180]);
  await run(wall, 1000);
  assert.equal(await wall.locator(".idle-layer").count(), 0);
  assert.deepEqual([wall.url(), sent, await title.inputValue()], [address, [], "Swimming gala"]);
});

test("a window that gets another size while the display is dark has its top region fitted by the time it wakes, and so has one whose calendar changed meanwhile", { timeout: 90_000 }, async (t) => {
  const { wall, admin, origin, dataDirectory, event, settle } = await idleWall(t, { hasTouch: true });
  const off = { on: false, size: "wide", placements: [] } as const;
  withDatabase(dataDirectory, (database) => prepareWallLayout(database).storeRegions({
    top: { on: true, size: "short", placements: [] }, bottom: { on: false, size: "tall", placements: [] },
    right: { ...off, placements: [] }, left: { ...off, placements: [] },
  }));
  // So narrow, the navigation bar wraps, and the script rather than the stylesheet hides the region.
  await wall.setViewportSize({ width: 600, height: 1080 });
  await wall.goto(origin + "/wall/calendar");
  const top = wall.getByRole("complementary", { name: "Top region" });
  await top.waitFor();
  const { margin, gap, calendar, endRegion, navigationBar } = sizes.frame;
  const bar = (await wall.getByRole("navigation", { name: "Navigation bar" }).boundingBox())?.height ?? 0;
  assert.ok(bar > navigationBar);
  const tooLow = Math.ceil(calendar.height + 2 * margin + bar + gap + endRegion.short + gap) - 1;
  const region = wall.locator('[data-region="top"]');
  const displayed = () => region.evaluate((region) => getComputedStyle(region).display !== "none");
  /** The window gets another height, the script has told the region whether it fits, and the window is still black. */
  const resizedInTheDark = async (height: number, fits: "shown" | "hidden") => {
    await wall.setViewportSize({ width: 600, height });
    await wall.locator(`[data-end-regions="${fits}"]`).waitFor();
    assert.deepEqual(await lit(wall, admin), { of: 600 * height, pixels: 0 });
  };

  await untilDark(wall);
  await wall.locator(dark).waitFor();
  assert.equal(await displayed(), true);
  await resizedInTheDark(tooLow, "hidden");
  await wall.touchscreen.tap(300, 400);
  assert.equal(await displayed(), false);
  await settle();
  assert.equal(await event.isVisible(), true);

  await untilDark(wall);
  await wall.locator(dark).waitFor();
  await answered(wall);
  withDatabase(dataDirectory, (database) => { database.exec("UPDATE native_calendar_events SET title = 'Orthodontist' WHERE title = 'Dentist'"); });
  await jump(wall, 16_000);
  await showsReadOnly(wall);
  await resizedInTheDark(1080, "shown");
  await wall.touchscreen.tap(300, 400);
  // The region of the last reply, for reading only.
  assert.equal(await displayed(), true);
  await showsReadOnly(wall);
  await run(wall, 1000);
  await wall.getByRole("link", { name: "Orthodontist" }).first().waitFor();
  await top.waitFor();
});

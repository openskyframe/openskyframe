// The screensaver of a month view that nobody touches (idle-display-browser.ts), where only a browser can show it: real
// input of each kind wakes it and reaches nothing on the page, and what the server says meanwhile reaches the picture.
// With reduced effects that picture is a still calendar. What the same display does six hours after the last touch is in
// idle-dark.test.ts.
import assert from "node:assert/strict";
import { createServer, type Socket } from "node:net";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { withDatabase } from "../recorded-household.ts";
import { answered, idleWall, jump, minutes, readable, replaced, run, runningPicture, scrolledToFocus, showsReadOnly } from "./idle-wall.ts";
import { fingersOn, replaceWithNewPage, setWallAppearance } from "./support.ts";

test("a month view nobody touches for ten minutes is covered by a picture, and the touch that ends it, however it is made, follows no link and tells the page nothing; the next touch follows the link", { timeout: 90_000 }, async (t) => {
  const { wall, event, canvas, told, leaveAlone, eventAt, assertAwake, settle } = await idleWall(t, { hasTouch: true });
  const address = wall.url();
  // The page as it is: its widgets alone follow the clock.
  const markup = () => wall.evaluate(() => [document.documentElement.cloneNode(false), document.body.cloneNode(false), document.querySelector("main")]
    .map((element) => (element as Element | null)?.outerHTML));
  // Five seconds short of ten minutes from when the page itself says it was last touched.
  const untouchedFor = () => wall.evaluate(() => Date.now() - Number(localStorage.getItem("openskyframe.lastTouch")));
  await jump(wall, 10 * minutes - 5000 - await untouchedFor());
  assert.equal(await untouchedFor(), 10 * minutes - 5000);
  assert.equal(await canvas.count(), 0);
  const before = await markup();
  await jump(wall, 5000);
  await canvas.waitFor();
  await wall.keyboard.press("Escape");
  await canvas.waitFor({ state: "detached" });

  await leaveAlone();
  assert.deepEqual(await canvas.evaluate((layer) => {
    const { x, y, width, height } = layer.getBoundingClientRect();
    return { x, y, width, height, styled: layer.hasAttribute("style"), hidden: layer.getAttribute("aria-hidden"), focusable: layer.tabIndex >= 0, children: layer.childElementCount, onTop: document.elementFromPoint(960, 540) === layer };
  }), { x: 0, y: 0, width: 1920, height: 1080, styled: false, hidden: "true", focusable: false, children: 0, onTop: true });
  // The picture arrives over the page in its first second, and then nothing of the page shows through.
  await run(wall, 1500);
  assert.deepEqual(await canvas.evaluate((layer) => {
    const { width, height } = layer as HTMLCanvasElement;
    const { data } = (layer as HTMLCanvasElement).getContext("2d")?.getImageData(0, 0, width, height) ?? { data: [] };
    let clear = 0;
    for (let index = 3; index < data.length; index += 4) if (data[index] < 255) clear++;
    return { pixels: data.length / 4, clear };
  }), { pixels: 1920 * 1080, clear: 0 });

  const [x, y] = await eventAt();
  const { mouse, touchscreen, keyboard } = wall;
  const pressed = async () => { await mouse.move(x, y); await mouse.down(); };
  for (const [kind, wake, finish] of [
    ["a tap", () => touchscreen.tap(x, y)],
    ["two quick taps", () => touchscreen.tap(x, y), () => touchscreen.tap(x, y)],
    ["a click", () => mouse.click(x, y)],
    ["a double click", () => mouse.dblclick(x, y)],
    ["a click of the right button", () => mouse.click(x, y, { button: "right" })],
    ["a long press", pressed, async () => { await run(wall, 5000); await mouse.up(); }],
    ["a drag along the link", pressed, async () => { await mouse.move(x + 60, y, { steps: 5 }); await mouse.up(); }],
    ["a drag across the page", pressed, async () => { await mouse.move(x - 300, y - 200, { steps: 5 }); await run(wall, 2000); await mouse.move(x, y, { steps: 5 }); await mouse.up(); }],
    ["a wheel turn", async () => { await mouse.move(x, y); await mouse.wheel(0, 400); }, () => mouse.wheel(0, 400)],
  ] as [string, () => Promise<void>, (() => Promise<void>)?][]) {
    await leaveAlone();
    await wake();
    await assertAwake(kind);
    await finish?.();
    await assertAwake(kind);
    await settle();
    assert.equal(wall.url(), address, kind);
    assert.deepEqual(await markup(), before, kind);
    assert.equal(await wall.evaluate(() => String(getSelection())), "", kind);
  }

  // A mouse that only moves leaves the picture where it is, and the page is not told.
  await leaveAlone();
  await mouse.move(x + 5, y + 5, { steps: 5 });
  assert.equal(await canvas.evaluate((layer) => getComputedStyle(layer).opacity), "1");
  assert.deepEqual(await told(), []);
  await keyboard.press("Escape");
  await canvas.waitFor({ state: "detached" });

  await leaveAlone();
  await touchscreen.tap(x, y);
  await settle();
  await touchscreen.tap(x, y);
  await wall.getByRole("heading", { name: "Dentist" }).waitFor();
  assert.notEqual(wall.url(), address);
  assert.equal(await event.count(), 0);
});

test("fingers that end the picture, tapping, held, dragging, two at once or taken off by the browser, follow no link and tell the page nothing; the next tap follows the link", { timeout: 120_000 }, async (t) => {
  const { wall, told, leaveAlone, eventAt, assertAwake, settle } = await idleWall(t, { hasTouch: true });
  const address = wall.url();
  const fingers = fingersOn(wall);
  const at = await eventAt();
  const [x, y] = at;
  const beside = [x + 200, y] as const;
  // Without a picture the page is told of all this, so that what follows is not silence of the harness.
  await fingers.press(at);
  await fingers.move([x, y - 40]);
  await fingers.cancel([x, y - 40]);
  assert.deepEqual([...new Set(await told())], ["pointerdown", "touchstart", "pointermove", "touchmove", "pointercancel", "touchcancel"]);

  for (const [kind, finish, both] of [
    ["a tap", () => fingers.lift(at)],
    ["a long press", async () => { await run(wall, 5000); await fingers.lift(at); }],
    ["a drag", async () => {
      for (let step = 1; step <= 10; step++) { await fingers.move([x, y - step * 30]); await wall.clock.runFor(100); }
      await fingers.lift([x, y - 300]);
    }],
    ["a drag that the browser takes over", async () => { await fingers.move([x, y - 30]); await fingers.cancel([x, y - 30]); }],
    ["two fingers", async () => { await run(wall, 1000); await fingers.lift(at, beside); }, [at, beside]],
  ] as [string, () => Promise<unknown>, (typeof beside)[]?][]) {
    await leaveAlone();
    await fingers.press(...(both ?? [at]));
    await assertAwake(kind);
    await finish();
    await assertAwake(kind);
    await settle();
    assert.deepEqual(await told(), [], kind);
    assert.equal(wall.url(), address, kind);
  }

  // Held for longer than the page stays covered for it: the page is still not told of the lift, nor of a click.
  await leaveAlone();
  await fingers.press(at);
  await jump(wall, 31_000);
  assert.equal(await wall.locator("canvas").count(), 0);
  await fingers.lift(at);
  await wall.waitForTimeout(300);
  assert.deepEqual((await told()).filter((type) => ["pointerup", "click"].includes(type)), []);
  await leaveAlone();
  await wall.mouse.move(x, y);
  await wall.mouse.down();
  await jump(wall, 31_000);
  await wall.mouse.up();
  await wall.waitForTimeout(300);
  assert.deepEqual((await told()).filter((type) => ["pointerup", "click"].includes(type)), [], "a mouse button held");
  assert.equal(wall.url(), address);

  await fingers.press(at);
  await fingers.lift(at);
  await wall.getByRole("heading", { name: "Dentist" }).waitFor();
});

test("a wall display whose browser is in another timezone, with its widgets hidden, shows the household's time and date over the heap", { timeout: 60_000 }, async (t) => {
  const { wall: opened, origin, display } = await idleWall(t, { timezoneId: "Asia/Tokyo" });
  await opened.getByRole("button", { name: "Hide widgets" }).click();
  await opened.getByRole("button", { name: "Show widgets" }).waitFor();
  assert.equal(await opened.locator("[data-region]").count(), 0);
  // What is written on any canvas, from before the page's script runs.
  await display.addInitScript(() => {
    const written: string[] = [];
    Object.assign(globalThis, { written });
    const { prototype } = OffscreenCanvasRenderingContext2D;
    const { fillText } = prototype;
    prototype.fillText = function (...line) { written.push(line[0]); fillText.apply(this, line); };
  });
  const wall = await replaceWithNewPage(opened);
  const now = Date.now();
  await wall.clock.install({ time: now });
  await wall.goto(origin + "/wall/calendar");
  await wall.getByRole("link", { name: "Dentist" }).first().waitFor();
  assert.equal(await wall.evaluate(() => new Intl.DateTimeFormat().resolvedOptions().timeZone), "Asia/Tokyo");
  await jump(wall, 10 * minutes);
  await wall.locator("canvas").waitFor();
  const written = await wall.evaluate(() => (globalThis as unknown as { written: string[] }).written.map((words) => words.replace(/\s/g, " ")));
  const reads = (timezone: string) => [9, 10, 11, 12].flatMap((after) => [{ hour: "numeric", minute: "2-digit" }, { weekday: "long", month: "long", day: "numeric" }]
    .map((parts) => new Intl.DateTimeFormat("en-US", { timeZone: timezone, ...parts as Intl.DateTimeFormatOptions }).format(now + after * minutes).replace(/\s/g, " ")));
  const [household, browsers] = [reads("America/Chicago"), reads("Asia/Tokyo")];
  assert.equal(written.filter((words) => household.includes(words)).length > 1, true, written.slice(0, 5).join(", "));
  assert.deepEqual(written.filter((words) => browsers.includes(words) && !household.includes(words)), []);
});

test("an event added on another wall display while the picture runs is drawn in it after one check, without a new start, and is in the calendar after a touch, which reaches nothing", { timeout: 120_000 }, async (t) => {
  const { wall, nextCheck, afterOpening, written, told, assertSamePicture, pairAnotherWall } = await runningPicture(t);
  const address = wall.url();
  const other = await pairAnotherWall();
  await other.getByRole("link", { name: "Add event" }).click();
  await other.getByLabel("Title").fill("Gala");
  await other.getByLabel("Event type").selectOption("all-day");
  // Another date of the month than today, whose three events leave room for few more.
  const today = await other.getByLabel("First day", { exact: true }).inputValue();
  const date = today.slice(0, 8) + (today.endsWith("-15") ? "16" : "15");
  await other.getByLabel("Last day", { exact: true }).fill(date);
  await other.getByLabel("First day", { exact: true }).fill(date);
  await other.getByLabel("Last day", { exact: true }).fill(date);
  await other.getByRole("button", { name: "Save event" }).click();
  await other.getByRole("status").filter({ hasText: "Event saved." }).waitFor();

  assert.equal((await written()).includes("Gala"), false);
  await nextCheck();
  await afterOpening();
  await wall.waitForFunction(() => (globalThis as unknown as { written: string[] }).written.includes("Gala"));
  await assertSamePicture();
  await showsReadOnly(wall);
  assert.match(await readable(wall), /Gala/);
  // Its card is painted once more on its own as it comes loose, long after the checks that follow.
  // Checks that bring nothing new leave it as it is.
  const drawn = (await written()).filter((words) => words === "Gala").length;
  for (let check = 0; check < 3; check++) await nextCheck();
  assert.equal((await written()).filter((words) => words === "Gala").length, drawn);
  await assertSamePicture();

  const fingers = fingersOn(wall);
  await fingers.press([960, 540]);
  // Held down for a while: the changed calendar is there at once, and its page is not replaced under the finger.
  await run(wall, 2000);
  assert.equal(await wall.locator("canvas").evaluate((layer) => getComputedStyle(layer).opacity), "0");
  assert.match(await readable(wall), /Gala/);
  assert.deepEqual(await told(), []);
  await fingers.lift([960, 540]);
  assert.deepEqual(await told(), []);
  await run(wall, 1000);
  await wall.getByRole("link", { name: "Gala" }).first().waitFor();
  await wall.getByRole("link", { name: "Dentist" }).first().waitFor();
  assert.deepEqual(await told(), []);
  assert.equal(await wall.locator("canvas").count(), 0);
  assert.equal(wall.url(), address);
});

test("the picture draws the events that the page draws, and the same count of the rest: as it starts, and after a change that brings a date more than its week holds", { timeout: 120_000 }, async (t) => {
  const { wall, dataDirectory, nextCheck, afterOpening, written, assertSamePicture } = await runningPicture(t);
  const titles = ["Dentist", "Choir practice", "Bin day", "Swimming gala", "Book club", "Eye test"];
  /** Of each date that has any, the titles the page draws and the words of its "+N more". */
  const onPage = () => wall.evaluate(() => Array.from(document.querySelectorAll("main:not([hidden]) td .events > li:not([hidden])"), (entry) =>
    (entry.querySelector(".event-title") ?? entry).textContent?.trim() ?? ""));
  const ofTheEvents = (words: string[]) => [...new Set(words.filter((each) => titles.includes(each) || /^\+\d+ more$/.test(each)))].sort();
  const first = ofTheEvents(await onPage());
  assert.ok(first.includes("Dentist"));
  assert.deepEqual(ofTheEvents(await written()), first);

  withDatabase(dataDirectory, (database) => {
    const { starts_at: starts, ends_at: ends } = database.prepare("SELECT starts_at, ends_at FROM native_calendar_events WHERE title = 'Bin day'").get() as { starts_at: string; ends_at: string };
    for (const title of titles.slice(3)) {
      database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, 'timed', ?, ?, ?, '', '', 'America/Chicago')").run(title, starts, ends, title);
    }
  });
  await wall.evaluate(() => { (globalThis as unknown as { written: string[] }).written.length = 0; });
  await nextCheck();
  await afterOpening();
  await showsReadOnly(wall);
  await wall.waitForFunction(() => (globalThis as unknown as { written: string[] }).written.some((words) => /^\+[45] more$/.test(words)));
  const drawn = await written();
  await assertSamePicture();
  await wall.touchscreen.tap(960, 540);
  await run(wall, 1000);
  await replaced(wall);
  const now = ofTheEvents(await onPage());
  assert.notDeepEqual(now, first);
  // The picture had the month before until the change was over.
  assert.deepEqual(ofTheEvents(drawn).filter((words) => !first.includes(words)), now.filter((words) => !first.includes(words)));
});

test("titles the administrator hides, and a new appearance, reach a running picture at the next check without a new start; on wake no hidden title is on the page at any moment", { timeout: 120_000 }, async (t) => {
  const { wall, admin, display, nextCheck, afterOpening, written, assertSamePicture } = await runningPicture(t);
  assert.match((await written()).join(" "), /Dentist/);
  await admin.getByLabel("Calendar visibility").selectOption({ label: "Busy only" });
  await admin.getByRole("button", { name: "Save calendar settings" }).click();
  await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
  await setWallAppearance(admin, 1, { theme: "dark" });
  await wall.evaluate(() => { (globalThis as unknown as { written: string[] }).written.length = 0; });

  await nextCheck();
  await run(wall, 100);
  // At once no picture has the titles any more: every one that is painted from now on is without them.
  assert.doesNotMatch((await written()).join(" "), /Dentist|Choir practice|Bin day/);
  await afterOpening();
  await wall.waitForFunction(() => (globalThis as unknown as { written: string[] }).written.includes("Busy"));
  assert.doesNotMatch((await written()).join(" "), /Dentist|Choir practice|Bin day/);
  await assertSamePicture();
  assert.equal(await wall.locator("html").getAttribute("data-theme"), "dark");
  // The new appearance comes slowly from the top down, so that the picture does not flash.
  const ground = (share: number) => wall.locator("canvas").evaluate((layer, down) => {
    const { height } = layer as HTMLCanvasElement;
    return Array.from((layer as HTMLCanvasElement).getContext("2d")?.getImageData(2, Math.floor(height * down), 1, 1).data ?? []).slice(0, 3);
  }, share);
  const lightOf = (colour: number[]) => colour.reduce((sum, part) => sum + part, 0);
  await run(wall, 10_000);
  await assertSamePicture();
  const [top, bottom] = [await ground(0), await ground(0.9)];
  assert.ok(lightOf(top) < 200, `The picture's ground is ${top} at the top after a while`);
  assert.ok(lightOf(bottom) > 450, `The picture's ground is ${bottom} at the bottom after a while`);

  // From the touch on, every frame of every page of the display is looked at.
  const watch = () => {
    const seen = (globalThis as unknown as { sawTitle?: string[] }).sawTitle ??= [];
    const look = () => {
      const text = document.body?.innerText ?? "";
      if (/Dentist|Choir practice|Bin day/.test(text)) seen.push(text);
    };
    new MutationObserver(look).observe(document, { childList: true, subtree: true, attributes: true });
    look();
  };
  await display.addInitScript(watch);
  await wall.evaluate(watch);
  await wall.touchscreen.tap(960, 540);
  const sawTitle = () => wall.evaluate(() => (globalThis as unknown as { sawTitle: string[] }).sawTitle);
  assert.deepEqual(await sawTitle(), []);
  await run(wall, 1000);
  await replaced(wall);
  await wall.locator("td .event-title", { hasText: "Busy" }).first().waitFor();
  assert.deepEqual(await sawTitle(), []);
});

test("a pairing revoked while the picture runs ends it at the next check, with no touch: the pairing page shows and nothing of the calendar is kept", { timeout: 90_000 }, async (t) => {
  const { wall, admin, origin, nextCheck } = await runningPicture(t);
  // A check that was under way as the clock jumped ahead is too old to keep: the next one is kept.
  await nextCheck();
  await wall.waitForFunction(() => localStorage.getItem("openskyframe.disconnectedCalendar") !== null);
  await admin.getByRole("button", { name: "Revoke wall display 1" }).click();
  await admin.getByRole("button", { name: "Revoke wall display 1" }).waitFor({ state: "detached" });
  await jump(wall, 16_000);
  await wall.getByRole("heading", { name: "Connect this wall display" }).waitFor();
  assert.equal(wall.url(), origin + "/wall");
  assert.equal(await wall.locator("canvas").count(), 0);
  assert.equal(await wall.evaluate(() => localStorage.getItem("openskyframe.disconnectedCalendar")), null);
});

for (const how of ["refuses", "takes connections and never answers"]) {
  test(`a server that ${how} when a picture over a changed calendar ends: the wall goes to the disconnected calendar with the change, and never shows the old one`, { timeout: 120_000 }, async (t) => {
    const { wall, nextCheck, dataDirectory, origin, stopServer } = await runningPicture(t);
    await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
    withDatabase(dataDirectory, (database) => { database.prepare("UPDATE native_calendar_events SET title = 'Orthodontist' WHERE title = 'Dentist'").run(); });
    await nextCheck();
    await wall.waitForFunction(() => (localStorage.getItem("openskyframe.disconnectedCalendar") ?? "").includes("Orthodontist"));
    await showsReadOnly(wall);
    await stopServer();
    if (how !== "refuses") {
      const taken = new Set<Socket>();
      const silent = createServer((socket) => { taken.add(socket.on("error", () => {})); });
      await new Promise<void>((resolve) => { silent.listen(Number(new URL(origin).port), new URL(origin).hostname, resolve); });
      t.after(() => { for (const socket of taken) socket.destroy(); silent.close(); });
    }
    await wall.touchscreen.tap(960, 540);
    const touched = performance.now();
    await wall.clock.runFor(400);
    await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor();
    t.diagnostic(`${Math.round(performance.now() - touched)} ms from the touch to the disconnected calendar`);
    assert.match(await readable(wall), /Orthodontist/);
    assert.doesNotMatch(await readable(wall), /Dentist/);
  });
}

test("a touch while the server is lost counts: the month view the wall display returns to is not covered at once, but ten minutes after that touch", { timeout: 90_000 }, async (t) => {
  const { wall, event, canvas, stopServer, restartServer } = await idleWall(t);
  // The display finds out for itself that the server is lost and is back, and four minutes are to spare below.
  await wall.clock.resume();
  await wall.waitForFunction(() => localStorage.getItem("openskyframe.disconnectedCalendar") !== null);
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  await stopServer();
  await wall.clock.fastForward(20_000);
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor({ timeout: 25_000 });
  await wall.clock.fastForward(8 * minutes);
  await wall.mouse.click(400, 400);
  await wall.clock.fastForward(5 * minutes);
  await restartServer();
  await wall.clock.fastForward(minutes);
  await event.waitFor({ timeout: 25_000 });
  await run(wall, 1000);
  assert.equal(await canvas.count(), 0);
  await jump(wall, 5 * minutes);
  await canvas.waitFor();
});

test("a key ends the picture and does nothing else: the address, the scroll position, the focused link and a half-written field stay as they were", { timeout: 60_000 }, async (t) => {
  const { wall, event, canvas, leaveAlone, assertAwake } = await idleWall(t);
  // A window as low as this scrolls, to bring the focused link clear of the bars. The page is told of it a frame later.
  await wall.setViewportSize({ width: 1280, height: 420 });
  await event.focus();
  // The page is told of that scroll only after the focus: until it has been, it would be taken for the first key's.
  await scrolledToFocus(wall);
  const state = () => wall.evaluate(() => ({
    address: location.href, length: history.length, focused: document.activeElement?.textContent ?? "",
    scrolled: [document.scrollingElement, ...document.querySelectorAll("main, body, .calendar")].map((element) => element?.scrollTop),
  }));
  const before = await state();
  assert.match(before.focused, /Dentist/);
  assert.ok(before.scrolled.some((top) => top), "Expected the page to be scrolled");
  for (const key of ["Enter", "Space", "PageDown", "Tab", "ArrowDown", "a", "Shift+Tab"]) {
    await leaveAlone();
    await wall.keyboard.press(key);
    await assertAwake(key);
    assert.equal(await canvas.count(), 0, key);
    assert.deepEqual(await state(), before, key);
  }

  // No month view has a field today, and a screensaver must be safe over one: this one is the test's own.
  await wall.evaluate(() => {
    const field = document.createElement("input");
    field.id = "field";
    document.querySelector("main")?.append(field);
  });
  const field = wall.locator("#field");
  await field.pressSequentially("Buy milk");
  for (let step = 0; step < 4; step++) await wall.keyboard.press("ArrowLeft");
  const written = () => field.evaluate((element: HTMLInputElement) => [element.value, element.selectionStart, element.selectionEnd, document.activeElement === element]);
  assert.deepEqual(await written(), ["Buy milk", 4, 4, true]);
  await jump(wall, 10 * minutes);
  await canvas.waitFor();
  // Without focus on a field, an on-screen keyboard is not over the picture.
  assert.deepEqual(await written(), ["Buy milk", 4, 4, false]);
  await wall.keyboard.press("x");
  assert.deepEqual(await written(), ["Buy milk", 4, 4, true]);
  await wall.keyboard.press("y");
  assert.deepEqual(await written(), ["Buy ymilk", 5, 5, true]);
});

/** The household's time as the wall page's clock widget shows it, which the picture over it is to show too. */
const clockReads = (wall: Page) => wall.evaluate(() => document.querySelector("[data-clock-time]")?.textContent ?? "");

test("the still calendar: Reduced effects put it in place of a running picture at the next check, with the month's events and the time; it is the same picture for a whole minute, and Full effects bring the screensaver back", { timeout: 120_000 }, async (t) => {
  const { wall, admin, nextCheck, written } = await runningPicture(t);
  const forget = () => wall.evaluate(() => { (globalThis as unknown as { written: string[] }).written.length = 0; });
  await wall.evaluate(() => {
    const frames = { asked: 0 };
    const { requestAnimationFrame } = globalThis;
    Object.assign(globalThis, { frames, requestAnimationFrame: (draw: FrameRequestCallback) => { frames.asked++; return requestAnimationFrame(draw); } });
  });
  const asked = () => wall.evaluate(() => (globalThis as unknown as { frames: { asked: number } }).frames.asked);
  await setWallAppearance(admin, 1, { effects: "reduced" });
  await forget();
  await nextCheck();
  await wall.waitForFunction(() => document.documentElement.dataset.effects === "reduced" && document.querySelectorAll("canvas").length === 1);
  const first = await written();
  for (const words of ["Dentist", await clockReads(wall)]) assert.ok(first.includes(words), `${words} is not among ${first.join(", ")}`);
  // The others are counted, as many as the page has no room for.
  const shown = await wall.evaluate(() => Array.from(document.querySelectorAll("td .events > li:not([hidden]) .event-title"), (title) => title.textContent));
  for (const title of ["Choir practice", "Bin day"]) assert.equal(first.includes(title), shown.includes(title), title);
  assert.ok(first.some((words) => words === `+${3 - shown.length} more`), first.join(", "));

  // To the beginning of the next minute, when only the heading is written anew: the month is there already.
  await forget();
  for (let second = 0; (await written()).length === 0; second++) {
    assert.ok(second < 61, "Expected the still calendar to be drawn again as a minute begins");
    await jump(wall, 1000);
  }
  const drawn = await written();
  assert.deepEqual([drawn.length, drawn.filter((words) => words === "Dentist").length], [3, 0]);
  assert.ok(drawn.includes(await clockReads(wall)));
  const before = await asked();
  const pictures = [await wall.screenshot()];
  await run(wall, 30_000);
  await answered(wall);
  pictures.push(await wall.screenshot());
  assert.ok(pictures[0].equals(pictures[1]), "Expected the same picture 30 seconds later");
  assert.deepEqual([(await written()).length, await asked()], [3, before]);
  await jump(wall, 31_000);
  await answered(wall);
  pictures.push(await wall.screenshot());
  assert.equal(pictures[1].equals(pictures[2]), false, "Expected another picture in the next minute");
  assert.deepEqual([(await written()).length, await asked()], [6, before]);

  // Titles that are hidden are in no picture from the next check on.
  await admin.getByLabel("Calendar visibility").selectOption({ label: "Busy only" });
  await admin.getByRole("button", { name: "Save calendar settings" }).click();
  await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
  await forget();
  await nextCheck();
  await wall.waitForFunction(() => (globalThis as unknown as { written: string[] }).written.includes("Busy"));
  assert.doesNotMatch((await written()).join(" "), /Dentist|Choir practice|Bin day/);

  await setWallAppearance(admin, 1, { effects: "full" });
  await nextCheck();
  await wall.waitForFunction(() => document.documentElement.dataset.effects === "full" && document.querySelectorAll("canvas").length === 1);
  await run(wall, 1000);
  assert.ok(await asked() > before + 10, "Expected the screensaver to ask for frames");
  assert.doesNotMatch((await written()).join(" "), /Dentist|Choir practice|Bin day/);
});

/** The share of the pixels, one in 7 looked at, whose light goes one way by a tenth or more and back, in pictures taken one after another. The page of `reader` reads them. */
async function thereAndBack(pictures: Buffer[], reader: Page) {
  return reader.evaluate(async (taken) => {
    const lights = [];
    for (const base64 of taken) {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0))]));
      const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
      context?.drawImage(image, 0, 0);
      const { data } = context?.getImageData(0, 0, image.width, image.height) ?? { data: [] };
      const linear = (value: number) => value <= 0.04045 * 255 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4;
      const light = [];
      for (let index = 0; index < data.length; index += 28) light.push(0.2126 * linear(data[index]) + 0.7152 * linear(data[index + 1]) + 0.0722 * linear(data[index + 2]));
      lights.push(light);
    }
    let there = 0;
    for (let pixel = 0; pixel < lights[0].length; pixel++) {
      let [low, high, rose, fell] = [lights[0][pixel], lights[0][pixel], false, false];
      for (const light of lights) {
        if (light[pixel] - low >= 0.1 && low < 0.8) rose = true;
        if (high - light[pixel] >= 0.1 && light[pixel] < 0.8) fell = true;
        [low, high] = [Math.min(low, light[pixel]), Math.max(high, light[pixel])];
      }
      if (rose && fell) there++;
    }
    return there / lights[0].length;
  }, pictures.map((picture) => picture.toString("base64")));
}

test("as effects go back to full, the screensaver takes the place of the still calendar without the page showing between them, whether the page is held or not, in either theme: no part of the screen goes one way and back", { timeout: 120_000 }, async (t) => {
  const { wall, admin, dataDirectory, nextCheck } = await runningPicture(t);
  const change = async (theme: "light" | "dark") => {
    await setWallAppearance(admin, 1, { theme });
    await nextCheck();
    await wall.waitForFunction((theme) => document.documentElement.dataset.theme === theme, theme);
  };
  for (const [theme, held] of [["light", false], ["dark", false], ["dark", true], ["light", true]] as const) {
    const name = `${theme}, ${held ? "held" : "not held"}`;
    await wall.emulateMedia({ reducedMotion: "reduce" });
    await change(theme);
    if (held) {
      withDatabase(dataDirectory, (database) => { database.exec("UPDATE native_calendar_events SET title = 'Orthodontist' WHERE title = 'Dentist'"); });
      await nextCheck();
      await showsReadOnly(wall);
    }
    assert.equal(await wall.locator("main [inert]").count() > 0, held, name);
    const pictures = [await wall.screenshot()];
    await wall.emulateMedia({ reducedMotion: "no-preference" });
    await wall.waitForFunction(() => !matchMedia("(prefers-reduced-motion: reduce)").matches);
    for (const time of [0, 100, 200, 300, 300, 300]) {
      await wall.clock.runFor(time);
      pictures.push(await wall.screenshot());
      assert.equal(await wall.locator("canvas").count(), 1, name);
    }
    assert.equal(pictures[0].equals(pictures[6]), false, `${name}: expected the screensaver`);
    const share = await thereAndBack(pictures, admin);
    t.diagnostic(`${name}: ${(100 * share).toFixed(2)}% of the screen`);
    assert.ok(share < 0.001, `${name}: ${share} of the screen goes there and back`);
  }
});

test("in a browser that asks for less motion, ten minutes without a touch bring a still calendar over the whole window; a finger over a link ends it at once and does nothing else, also when the server answers while it is down, and the next tap follows the link", { timeout: 90_000 }, async (t) => {
  const { wall, canvas, told, leaveAlone, eventAt, assertAwake, settle } = await idleWall(t, { hasTouch: true });
  const address = wall.url();
  await wall.emulateMedia({ reducedMotion: "reduce" });
  await leaveAlone();
  // Whole from the start: it does not arrive over the page as a screensaver does.
  const clear = () => canvas.evaluate((layer) => {
    const { width, height } = layer as HTMLCanvasElement;
    const { data } = (layer as HTMLCanvasElement).getContext("2d")?.getImageData(0, 0, width, height) ?? { data: [] };
    let pixels = 0;
    for (let index = 3; index < data.length; index += 4) if (data[index] < 255) pixels++;
    return { of: data.length / 4, pixels, hidden: layer.getAttribute("aria-hidden"), styled: layer.hasAttribute("style") };
  });
  assert.deepEqual(await clear(), { of: 1920 * 1080, pixels: 0, hidden: "true", styled: false });
  await wall.setViewportSize({ width: 1080, height: 1920 });
  await wall.waitForFunction(() => document.querySelector("canvas")?.width === 1080);
  assert.deepEqual(await clear(), { of: 1080 * 1920, pixels: 0, hidden: "true", styled: false });
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.waitForFunction(() => document.querySelector("canvas")?.width === 1920);

  const fingers = fingersOn(wall);
  const at = await eventAt();
  await fingers.press(at);
  await assertAwake("a finger");
  // The check in this time states the appearance again.
  await run(wall, 17_000);
  await answered(wall);
  await assertAwake("a finger that is still down");
  assert.equal(await canvas.count(), 1);
  await fingers.lift(at);
  await settle();
  assert.deepEqual([await told(), wall.url()], [[], address]);
  await wall.touchscreen.tap(...at);
  await wall.getByRole("heading", { name: "Dentist" }).waitFor();
});

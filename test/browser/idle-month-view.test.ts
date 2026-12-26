// The screensaver of a month view that nobody touches (idle-display-browser.ts), where only a browser can show it: real
// input of each kind wakes it and reaches nothing on the page, and what the server says meanwhile reaches the picture.
// With reduced effects that picture is a still calendar. Then the same display six hours after the last touch, when any
// page of it is dark, and what counts as a touch.
import assert from "node:assert/strict";
import { createServer, type Socket } from "node:net";
import { test } from "node:test";
import type { BrowserContext, Page } from "playwright-core";
import { wallSnapshotPath } from "../../src/browser/wall-addresses.ts";
import { sizes } from "../../src/design-tokens.ts";
import { prepareWallLayout } from "../../src/wall-layout.ts";
import { withDatabase } from "../recorded-household.ts";
import { fingersOn, pairedEditingWall, replaceWithNewPage, setWallAppearance, type HouseholdOptions } from "./support.ts";

const minutes = 60_000;
/** Everything a browser tells a page of a pointer or a key. */
const inputEvents = [
  "pointerdown", "pointermove", "pointerup", "pointercancel", "mousedown", "mousemove", "mouseup", "touchstart", "touchmove", "touchend", "touchcancel",
  "click", "auxclick", "dblclick", "contextmenu", "wheel", "scroll", "dragstart", "selectstart", "focusin", "input", "keydown", "keypress", "keyup",
];

/**
 * Holds the wall display's clock still from here on, so that it moves only as the test moves it: an installed clock
 * runs on by itself, and on a slow machine what a test does between two steps would take up the time it is to measure.
 * It is held a minute ahead, since a clock cannot be held at a time that has passed.
 */
async function holdClock(wall: Page) {
  await answered(wall);
  await wall.clock.pauseAt(await wall.evaluate(() => Date.now()) + minutes);
}

/** `snapshotLast` is whether the latest answer was a snapshot, after which a page of the lists asks once more. */
type Asked = { times: number; waiting: number; snapshotLast: boolean };

/** Has every page of a wall display that opens from here on count what it asks the server and has no whole answer to. */
async function countAsked(display: BrowserContext) {
  await display.addInitScript((snapshotPath) => {
    const asked = { times: 0, waiting: 0, snapshotLast: false };
    const { fetch } = globalThis;
    Object.assign(globalThis, {
      asked,
      fetch: async (...what: Parameters<typeof fetch>) => {
        asked.times++;
        asked.waiting++;
        asked.snapshotLast = false;
        try {
          const reply = await fetch(...what);
          await reply.clone().arrayBuffer();
          asked.snapshotLast = reply.ok && new URL(String(what[0]), location.href).pathname === snapshotPath;
          return reply;
        } finally {
          asked.waiting--;
        }
      },
    });
  }, wallSnapshotPath);
}

/** The server has answered all that the page has asked, its first check among that. */
async function answered(wall: Page) {
  await wall.waitForFunction(() => {
    const { times, waiting, snapshotLast } = (globalThis as unknown as { asked: Asked }).asked;
    // Between the two requests of one check nothing is waited for either, and a jump then would cut off the second.
    if (snapshotLast && document.querySelector("[data-lists-revision]")) return false;
    // The page of a wall display that is not paired asks nothing.
    return waiting === 0 && (times > 0 || !document.querySelector(".calendar"));
  });
}

/**
 * Has the clock jump ahead. The time a page gives the server is by the same clock, which stands in for
 * `AbortSignal.timeout` too: were a check under way, the page would take the server for lost after four seconds that
 * never passed, and leave for the disconnected calendar.
 */
async function jump(wall: Page, time: number) {
  await answered(wall);
  await wall.clock.fastForward(time);
}

/** Has the clock run, with every frame in between, and a check that falls in that time answered as above. */
async function run(wall: Page, time: number) {
  const atOnce = 2000;
  for (let left = time; left > 0; left -= atOnce) {
    await answered(wall);
    await wall.clock.runFor(Math.min(left, atOnce));
  }
}

/** A month view with three events today, on a wall display whose clock the test alone moves. */
async function idleWall(t: Parameters<typeof pairedEditingWall>[0], options: HouseholdOptions = {}) {
  const household = await pairedEditingWall(t, { ...options, viewport: { width: 1920, height: 1080 } });
  const now = Date.now();
  // Still to end by the server's clock as the test ends: an event that ends has the page opened anew.
  withDatabase(household.dataDirectory, (database) => {
    for (const title of ["Dentist", "Choir practice", "Bin day"]) {
      database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, 'timed', ?, ?, ?, '', '', 'America/Chicago')")
        .run(title, new Date(now).toISOString(), new Date(now + 60 * minutes).toISOString(), title);
    }
  });
  await countAsked(household.display);
  const wall = await replaceWithNewPage(household.wall);
  await wall.clock.install({ time: now });
  await wall.goto(household.origin + "/wall/calendar");
  const event = wall.getByRole("link", { name: "Dentist" }).first();
  await event.waitFor();
  await holdClock(wall);
  const canvas = wall.locator("canvas");
  /** Everything the page is told of from now on, before any part of it is. */
  const told = async () => wall.evaluate(() => (globalThis as unknown as { told: string[] }).told);
  await wall.evaluate((types) => {
    const told: string[] = [];
    Object.assign(globalThis, { told });
    for (const type of types) document.addEventListener(type, () => told.push(type), { capture: true });
  }, inputEvents);
  return {
    ...household, wall, event, canvas, told,
    /** Nobody touches the wall display for ten minutes. */
    async leaveAlone() {
      await wall.evaluate(() => { (globalThis as unknown as { told: string[] }).told.length = 0; });
      await jump(wall, 10 * minutes);
      await canvas.waitFor();
    },
    /** The middle of the event's link, on the page or under the picture. */
    async eventAt() {
      const box = await event.boundingBox();
      assert.ok(box);
      return [box.x + box.width / 2, box.y + box.height / 2] as const;
    },
    /** The calendar is on screen at once, whatever is still held down, and nothing of the touch has reached the page. */
    async assertAwake(kind: string) {
      assert.equal(await canvas.evaluateAll((layers) => layers.every((layer) => getComputedStyle(layer).opacity === "0")), true, `${kind}: the picture is still on screen`);
      assert.deepEqual(await told(), [], kind);
    },
    /** The touch is over, and the page takes the next one. */
    async settle() {
      await run(wall, 1000);
      await canvas.waitFor({ state: "detached" });
    },
  };
}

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

/** A calendar view shows the calendar of a reply for reading only, on screen or under what covers it. */
const showsReadOnly = (wall: Page) => wall.locator("main:not([hidden]) [inert]").first().waitFor({ state: "attached" });
/** The page that replaces it is there. */
const replaced = (wall: Page) => wall.waitForFunction(() => document.querySelector("main:not([hidden]) .calendar") && document.querySelector("[inert]") === null);

/** What the page itself shows to be read now, whatever lies over it. */
const readable = (page: Page) => page.evaluate(() => document.body.innerText);

/** A month view under its picture, on a page that notes every word any canvas is given and everything done to each of its documents. */
async function runningPicture(t: Parameters<typeof pairedEditingWall>[0]) {
  const household = await idleWall(t, { hasTouch: true });
  await household.display.addInitScript((types) => {
    const [written, told]: string[][] = [[], []];
    Object.assign(globalThis, { written, told });
    for (const type of types) document.addEventListener(type, () => told.push(type), { capture: true });
    for (const { prototype } of [OffscreenCanvasRenderingContext2D, CanvasRenderingContext2D]) {
      const { fillText } = prototype;
      prototype.fillText = function (this: typeof prototype, ...line: Parameters<typeof fillText>) { written.push(line[0]); fillText.apply(this, line); };
    }
  }, inputEvents);
  const wall = await replaceWithNewPage(household.wall);
  await wall.clock.install({ time: Date.now() });
  await wall.goto(household.origin + "/wall/calendar");
  await wall.getByRole("link", { name: "Dentist" }).first().waitFor();
  await holdClock(wall);
  await jump(wall, 10 * minutes);
  await wall.locator("canvas").waitFor();
  const [picture, page] = [await wall.locator("canvas").elementHandle(), await wall.evaluateHandle(() => document)];
  return {
    ...household, wall,
    /** The next check with the server, and its answer. */
    async nextCheck() {
      const isCheck = (sent: { url(): string }) => new URL(sent.url()).pathname === "/wall/snapshot";
      let asked = false;
      const answered = wall.waitForResponse(isCheck);
      void wall.waitForRequest(isCheck).then(() => { asked = true; });
      // The page waits for its next check only once it is done with the last one, however long that takes.
      while (!asked) await jump(wall, 1000);
      await (await answered).finished();
    },
    /** Lets the opening pass, frame by frame: a clock that jumps ahead takes the picture no further than one frame. What was told in it begins to come after it. */
    afterOpening: () => run(wall, 13_000),
    written: () => wall.evaluate(() => (globalThis as unknown as { written: string[] }).written),
    told: () => wall.evaluate(() => (globalThis as unknown as { told: string[] }).told),
    /** The same canvas on the same page: a picture that starts has a canvas of its own. */
    assertSamePicture: async () => assert.equal(await wall.evaluate(([canvas, document_]) =>
      document_ === document && document.querySelectorAll("canvas").length === 1 && canvas === document.querySelector("canvas"), [picture, page] as const), true),
  };
}

test("an event added on another wall display while the picture runs is drawn in it after one check, without a new start, and is in the calendar after a touch, which reaches nothing", { timeout: 120_000 }, async (t) => {
  const { wall, nextCheck, afterOpening, written, told, assertSamePicture, pairAnotherWall } = await runningPicture(t);
  const address = wall.url();
  const other = await pairAnotherWall();
  await other.getByRole("link", { name: "Add event" }).click();
  await other.getByLabel("Title").fill("Swimming gala");
  await other.getByLabel("Event type").selectOption("all-day");
  // Another date of the month than today, whose three events leave room for few more.
  const today = await other.getByLabel("First day", { exact: true }).inputValue();
  const date = today.slice(0, 8) + (today.endsWith("-15") ? "16" : "15");
  await other.getByLabel("Last day", { exact: true }).fill(date);
  await other.getByLabel("First day", { exact: true }).fill(date);
  await other.getByLabel("Last day", { exact: true }).fill(date);
  await other.getByRole("button", { name: "Save event" }).click();
  await other.getByRole("status").filter({ hasText: "Event saved." }).waitFor();

  assert.equal((await written()).includes("Swimming gala"), false);
  await nextCheck();
  await afterOpening();
  await wall.waitForFunction(() => (globalThis as unknown as { written: string[] }).written.includes("Swimming gala"));
  await assertSamePicture();
  await showsReadOnly(wall);
  assert.match(await readable(wall), /Swimming gala/);
  // Its card is painted once more on its own as it comes loose, long after the checks that follow.
  // Checks that bring nothing new leave it as it is.
  const drawn = (await written()).filter((words) => words === "Swimming gala").length;
  for (let check = 0; check < 3; check++) await nextCheck();
  assert.equal((await written()).filter((words) => words === "Swimming gala").length, drawn);
  await assertSamePicture();

  const fingers = fingersOn(wall);
  await fingers.press([960, 540]);
  // Held down for a while: the changed calendar is there at once, and its page is not replaced under the finger.
  await run(wall, 2000);
  assert.equal(await wall.locator("canvas").evaluate((layer) => getComputedStyle(layer).opacity), "0");
  assert.match(await readable(wall), /Swimming gala/);
  assert.deepEqual(await told(), []);
  await fingers.lift([960, 540]);
  assert.deepEqual(await told(), []);
  await run(wall, 1000);
  await wall.getByRole("link", { name: "Swimming gala" }).first().waitFor();
  await wall.getByRole("link", { name: "Dentist" }).first().waitFor();
  assert.deepEqual(await told(), []);
  assert.equal(await wall.locator("canvas").count(), 0);
  assert.equal(wall.url(), address);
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
  await wall.waitForFunction(() => (globalThis as unknown as { told: string[] }).told.includes("scroll"));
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
  for (const words of ["Dentist", "Choir practice", "Bin day", await clockReads(wall)]) assert.ok(first.includes(words), `${words} is not among ${first.join(", ")}`);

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
  pictures.push(await wall.screenshot());
  assert.ok(pictures[0].equals(pictures[1]), "Expected the same picture 30 seconds later");
  assert.deepEqual([(await written()).length, await asked()], [3, before]);
  await jump(wall, 31_000);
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
  await assertAwake("a finger that is still down");
  assert.equal(await canvas.count(), 1);
  await fingers.lift(at);
  await settle();
  assert.deepEqual([await told(), wall.url()], [[], address]);
  await wall.touchscreen.tap(...at);
  await wall.getByRole("heading", { name: "Dentist" }).waitFor();
});

/** How much of the window is anything but black, as Firefox draws it, its scroll bars among that. The page of `reader` reads the picture of it. */
async function lit(wall: Page, reader: Page) {
  const picture = (await wall.screenshot()).toString("base64");
  return reader.evaluate(async (base64) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0))]));
    const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
    context?.drawImage(image, 0, 0);
    const { data } = context?.getImageData(0, 0, image.width, image.height) ?? { data: [] };
    let pixels = 0;
    for (let index = 0; index < data.length; index += 4) if (data[index] + data[index + 1] + data[index + 2] > 0) pixels++;
    return { of: image.width * image.height, pixels };
  }, picture);
}

const dark = ".idle-dark";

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

/** Playwright cannot hide a page: the page is told what it is told as its window is minimized and shown again. */
const turn = (wall: Page, hidden: boolean) => wall.evaluate((now) => {
  Object.defineProperty(document, "hidden", { value: now, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}, hidden);

/** Lets time pass until six hours after the last touch, as the page itself keeps that. */
async function untilDark(wall: Page, { shortBy = 0 } = {}) {
  await jump(wall, 360 * minutes - shortBy - await wall.evaluate(() => Date.now() - Number(localStorage.getItem("openskyframe.lastTouch"))));
}

test("six hours after the last touch the picture ends and the whole window is black, with no scroll bar, focus outline, pointer or frame drawn; a touch over a link shows the calendar and does not follow it, and a second one does", { timeout: 90_000 }, async (t) => {
  const { wall, admin, event, canvas, told, eventAt, settle } = await idleWall(t, { hasTouch: true });
  // A window as low as this scrolls.
  await wall.setViewportSize({ width: 1280, height: 420 });
  await event.focus();
  await wall.keyboard.press("Shift");
  await wall.waitForFunction(() => (globalThis as unknown as { told: string[] }).told.includes("scroll"));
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

test("a half-written form goes dark too: it has no focus meanwhile, and a touch over its button leaves it as it was and sends nothing", { timeout: 60_000 }, async (t) => {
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

  await untilDark(wall);
  await wall.locator(dark).waitFor();
  assert.equal((await lit(wall, admin)).pixels, 0);
  assert.deepEqual(await written(), ["Swimming gala", 12, false]);
  await wall.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await run(wall, 1000);
  assert.equal(await wall.locator(dark).count(), 0);
  assert.deepEqual(await written(), ["Swimming gala", 12, true]);
  assert.deepEqual([wall.url(), sent], [address, []]);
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
  const { wall, dataDirectory, stopServer, restartServer } = await idleWall(t);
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
  // The kept calendar is shown there, lit, until the server is back.
  await wall.clock.fastForward(400 * minutes);
  await restartServer();
  await wall.clock.runFor(4000);
  await wall.locator(dark).waitFor({ timeout: 25_000 });
  assert.equal(new URL(wall.url()).search.includes("disconnected"), false);
  assert.equal(await lastTouch(), touched);
});

test("a disconnected calendar page that is shown again after seven hours counts that as a touch: the calendar the wall display returns to is lit, and dark six hours later", { timeout: 90_000 }, async (t) => {
  const { wall, admin, event, stopServer, restartServer } = await idleWall(t);
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  await stopServer();
  await jump(wall, 16_000);
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor();
  await turn(wall, true);
  await wall.clock.fastForward(420 * minutes);
  await turn(wall, false);
  await restartServer();
  await wall.clock.fastForward(16_000);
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

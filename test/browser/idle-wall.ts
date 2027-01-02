// A wall display that nobody touches, for the Firefox tests of what covers its page: its clock moves only as the test moves
// it, and never while the server owes the page an answer.
import assert from "node:assert/strict";
import type { BrowserContext, Page } from "playwright-core";
import { wallSnapshotPath } from "../../src/browser/wall-addresses.ts";
import { withDatabase } from "../recorded-household.ts";
import { householdNow, runHouseholdClock } from "./household-clock.ts";
import { pairedEditingWall, replaceWithNewPage, type HouseholdOptions } from "./support.ts";

export const minutes = 60_000;
/** Everything a browser tells a page of a pointer or a key. */
const inputEvents = [
  "pointerdown", "pointermove", "pointerup", "pointercancel", "mousedown", "mousemove", "mouseup", "touchstart", "touchmove", "touchend", "touchcancel",
  "click", "auxclick", "dblclick", "contextmenu", "wheel", "scroll", "dragstart", "selectstart", "focusin", "input", "keydown", "keypress", "keyup",
];

/**
 * Holds the wall display's clock still from here on, so that it moves only as the test moves it: an installed clock
 * runs on by itself, and on a slow machine what a test does between two steps would take up the time it is to measure.
 * It is held a minute ahead, since a clock cannot be held at a time that has passed. A check with the server falls in
 * that minute. It is waited for too: were its answer to come after a change that the test makes next, the page would
 * replace itself just as the test opens another.
 */
export async function holdClock(wall: Page) {
  await answered(wall);
  await wall.clock.pauseAt(await wall.evaluate(() => Date.now()) + minutes);
  await answered(wall);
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
        // What the page tells the packaged client is no question to the server.
        if (new URL(String(what[0]), location.href).origin !== location.origin) return fetch(...what);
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

/** The server has answered or refused all that the page has asked, its first check among that. */
export async function answered(wall: Page) {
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
 * never passed, and leave for the disconnected calendar. The disconnected calendar asks again 3 seconds after the lost
 * server refused it, by this clock: were that refusal still to come, those seconds would begin once the clock stands
 * still, and never pass.
 */
export async function jump(wall: Page, time: number) {
  await answered(wall);
  await wall.clock.fastForward(time);
}

/** Has the clock run, with every frame in between, and a check that falls in that time answered as above. */
export async function run(wall: Page, time: number) {
  const atOnce = 2000;
  for (let left = time; left > 0; left -= atOnce) {
    await answered(wall);
    await wall.clock.runFor(Math.min(left, atOnce));
  }
}

/**
 * A month view with three events today, about noon unless `now` is brought, on a wall display whose clock the test alone
 * moves, and which is `slow` by so much.
 */
export async function idleWall(t: Parameters<typeof pairedEditingWall>[0], options: HouseholdOptions = {}) {
  runHouseholdClock();
  const time = options.now ?? householdNow;
  const household = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 }, ...options, now: time });
  const now = time();
  // Still to end by the server's clock as the test ends: an event that ends has the page opened anew. The dentist
  // starts a minute before the others, so that it is the date's first entry and drawn when its week holds only one
  // (#134).
  withDatabase(household.dataDirectory, (database) => {
    for (const title of ["Dentist", "Choir practice", "Bin day"]) {
      const starts = now - (title === "Dentist" ? minutes : 0);
      database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, 'timed', ?, ?, ?, '', '', 'America/Chicago')")
        .run(title, new Date(starts).toISOString(), new Date(now + 60 * minutes).toISOString(), title);
    }
  });
  await countAsked(household.display);
  const wall = await replaceWithNewPage(household.wall);
  await wall.clock.install({ time: now - (options.slow ?? 0) });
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

/** What the page itself shows to be read now, whatever lies over it. */
/**
 * The page has been told of the scroll that brought the focused link into view, and of no more of it. That scroll
 * can take two steps, as where the link is brought clear of the toolbar after it is brought into view, each told on
 * its own: until it is over, it would be taken for the first key's or touch's.
 */
export async function scrolledToFocus(wall: Page) {
  await wall.waitForFunction(() => (globalThis as unknown as { told: string[] }).told.includes("scroll"));
  const toldSoFar = () => wall.evaluate(() => (globalThis as unknown as { told: string[] }).told.length);
  for (let before = await toldSoFar(); ;) {
    await wall.waitForTimeout(300);
    const after = await toldSoFar();
    if (after === before) return;
    before = after;
  }
}

export const readable = (page: Page) => page.evaluate(() => document.body.innerText);

/** A calendar view shows the calendar of a reply for reading only, on screen or under what covers it. */
export const showsReadOnly = (wall: Page) => wall.locator("main:not([hidden]) [inert]").first().waitFor({ state: "attached" });
/** The page that replaces it is there, with a real link in its calendar: every view has one for each date, on a busy-only calendar too. */
export const replaced = (wall: Page) => wall.waitForFunction(() =>
  document.querySelector("main:not([hidden]) .calendar a[href]") && document.querySelector("[inert]") === null);

/** A month view under its picture, on a page that notes every word any canvas is given and everything done to each of its documents. */
export async function runningPicture(t: Parameters<typeof pairedEditingWall>[0]) {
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
  await wall.clock.install({ time: householdNow() });
  await wall.goto(household.origin + "/wall/calendar");
  await wall.getByRole("link", { name: "Dentist" }).first().waitFor();
  await holdClock(wall);
  await jump(wall, 10 * minutes);
  await wall.locator("canvas").waitFor();
  // The jump set off a check. Its answer is not to come after a change that the test makes next.
  await answered(wall);
  const [picture, page] = [await wall.locator("canvas").elementHandle(), await wall.evaluateHandle(() => document)];
  return {
    ...household, wall,
    /** The next check with the server, and its answer. */
    async nextCheck() {
      // Not the answer to the check before it.
      await answered(wall);
      const isCheck = (sent: { url(): string }) => new URL(sent.url()).pathname === "/wall/snapshot";
      let asked = false;
      const reply = wall.waitForResponse(isCheck);
      void wall.waitForRequest(isCheck).then(() => { asked = true; });
      // The page waits for its next check only once it is done with the last one, however long that takes.
      while (!asked) await jump(wall, 1000);
      await (await reply).finished();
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

/** How much of the window is anything but black, as Firefox draws it, its scroll bars among that. The page of `reader` reads the picture of it. */
export async function lit(wall: Page, reader: Page) {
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

export const dark = ".idle-dark";

/** Playwright cannot hide a page: the page is told what it is told as its window is minimized and shown again. */
export const turn = (wall: Page, hidden: boolean) => wall.evaluate((now) => {
  Object.defineProperty(document, "hidden", { value: now, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}, hidden);

/** Lets time pass until six hours after the last touch, as the page itself keeps that. */
export async function untilDark(wall: Page, { shortBy = 0 } = {}) {
  await jump(wall, 360 * minutes - shortBy - await wall.evaluate(() => Date.now() - Number(localStorage.getItem("openskyframe.lastTouch"))));
}

export type Box = { x: number; y: number; width: number; height: number };

/** Of each box, the share of its pixels whose colour is another in the two pictures, by more than 24 of 255 in a channel, and the most that any differs. What is in one of `leftOut` counts as the same in both. The page of `reader` reads them. */
export async function differences(reader: Page, pictures: [Buffer, Buffer], boxes: Record<string, Box>, leftOut: Box[] = []) {
  return reader.evaluate(async ([taken, places, leftOut]) => {
    const drawn: OffscreenCanvasRenderingContext2D[] = [];
    for (const base64 of taken) {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0))]));
      const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
      if (!context) throw new Error("no canvas");
      context.drawImage(image, 0, 0);
      for (const { x, y, width, height } of leftOut) context.fillRect(Math.floor(x) - 1, Math.floor(y) - 1, Math.ceil(width) + 3, Math.ceil(height) + 3);
      drawn.push(context);
    }
    return Object.fromEntries(Object.entries(places).map(([name, { x, y, width, height }]) => {
      const [one, other] = drawn.map((context) => context.getImageData(Math.round(x), Math.round(y), Math.round(width), Math.round(height)).data);
      let [differ, most] = [0, 0];
      for (let index = 0; index < one.length; index += 4) {
        const by = Math.max(...[0, 1, 2].map((channel) => Math.abs(one[index + channel] - other[index + channel])));
        if (by > 24) differ++;
        most = Math.max(most, by);
      }
      return [name, { differ: differ / (one.length / 4), most }];
    }));
  }, [pictures.map((picture) => picture.toString("base64")), boxes, leftOut] as const);
}

/** Lets the opening of Falling pieces pass, until all of the calendar is still in its place but in the colours of the picture. */
export const throughOpening = (wall: Page) => run(wall, 12_000);

/** Of each box, the share of its pixels that stand out from its most common colour, which its words do, in each of the two pictures. */
export async function written(reader: Page, pictures: [Buffer, Buffer], boxes: Record<string, Box>) {
  return reader.evaluate(async ([taken, places]) => {
    const drawn: OffscreenCanvasRenderingContext2D[] = [];
    for (const base64 of taken) {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0))]));
      const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
      if (!context) throw new Error("no canvas");
      context.drawImage(image, 0, 0);
      drawn.push(context);
    }
    return Object.fromEntries(Object.entries(places).map(([name, { x, y, width, height }]) => [name, drawn.map((context) => {
      const { data } = context.getImageData(Math.round(x), Math.round(y), Math.round(width), Math.round(height));
      const lights = Array.from({ length: data.length / 4 }, (_, index) => Math.round((data[index * 4] + data[index * 4 + 1] + data[index * 4 + 2]) / 3));
      const counts = new Array<number>(256).fill(0);
      for (const light of lights) counts[light]++;
      const ground = counts.indexOf(Math.max(...counts));
      return lights.filter((light) => Math.abs(light - ground) > 60).length / lights.length;
    })]));
  }, [pictures.map((picture) => picture.toString("base64")), boxes] as const);
}

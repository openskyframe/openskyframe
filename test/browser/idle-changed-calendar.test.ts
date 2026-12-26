// What a touch shows on an idle wall display whose calendar changed meanwhile (#383): the calendar of the last reply, at
// once and for reading only, until the page is replaced, which nobody is to see.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { Server } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { BrowserContext, Page } from "playwright-core";
import { wallCalendarPath, wallSnapshotPath } from "../../src/browser/wall-addresses.ts";
import { defaultRegions, prepareWallLayout } from "../../src/wall-layout.ts";
import { withDatabase } from "../recorded-household.ts";
import { fingersOn, pairedEditingWall, replaceWithNewPage, setWallAppearance, type HouseholdOptions } from "./support.ts";

const minutes = 60_000;

/**
 * Holds the wall display's clock still from here on, so that it moves only as the test moves it: an installed clock
 * runs on by itself, and on a slow machine what a test does between two steps would take up the time it is to measure.
 * It is held a minute ahead, since a clock cannot be held at a time that has passed.
 */
async function holdClock(wall: Page) {
  await answered(wall);
  await wall.clock.pauseAt(await wall.evaluate(() => Date.now()) + minutes);
}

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

/** What the page itself shows to be read now, whatever lies over it. */
const readable = (page: Page) => page.evaluate(() => document.body.innerText);

/** A calendar view shows the calendar of a reply for reading only, on screen or under what covers it. */
const showsReadOnly = (wall: Page) => wall.locator("main:not([hidden]) [inert]").first().waitFor({ state: "attached" });

/** A month view with three events today, on a wall display whose clock the test alone moves. */
async function idleWall(t: TestContext, options: HouseholdOptions = {}) {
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
  await wall.goto(household.origin + wallCalendarPath);
  const event = wall.getByRole("link", { name: "Dentist" }).first();
  await event.waitFor();
  await holdClock(wall);
  return {
    ...household, wall,
    /** The middle of the event's link. */
    async eventAt() {
      const box = await event.boundingBox();
      assert.ok(box);
      return [box.x + box.width / 2, box.y + box.height / 2] as const;
    },
    /** Nobody touches the wall display for six hours, and it goes dark. */
    async untilDark() {
      await jump(wall, 360 * minutes - await wall.evaluate(() => Date.now() - Number(localStorage.getItem("openskyframe.lastTouch"))));
      await wall.locator(".idle-dark").waitFor();
      await answered(wall);
    },
  };
}

/** Where two pictures of the window differ by more than a trace: how many pixels, and the box around them. The page of `reader` reads them. */
async function difference(one: Buffer, other: Buffer, reader: Page) {
  return reader.evaluate(async (pictures) => {
    const [a, b] = await Promise.all(pictures.map(async (base64) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0))]));
      const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
      context?.drawImage(image, 0, 0);
      return context?.getImageData(0, 0, image.width, image.height) as ImageData;
    }));
    let [pixels, left, top, right, bottom] = [0, Infinity, Infinity, -1, -1];
    for (let index = 0; index < a.data.length; index += 4) {
      if ([0, 1, 2].every((part) => Math.abs(a.data[index + part] - b.data[index + part]) <= 8)) continue;
      const [x, y] = [index / 4 % a.width, Math.floor(index / 4 / a.width)];
      pixels++;
      [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
    }
    return { sameSize: a.width === b.width && a.height === b.height, pixels, box: pixels ? [left, top, right, bottom].join(" ") : "" };
  }, [one, other].map((picture) => picture.toString("base64")));
}

const profiles = { parent: "3b7e2c90-5d14-4f6a-9e21-8c0d4a6f1b57", teen: "c41f8a2e-7b63-4d09-a5e8-2f9d6b0c3e71" };

/** Events of every kind the views draw, for profiles and for none, with a full date, meals and a list. */
function fillHousehold(dataDirectory: string, now: number) {
  withDatabase(dataDirectory, (database) => {
    const insert = database.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone, recurrence_frequency)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'America/Chicago', ?)`);
    const at = (days: number, hours = 0) => new Date(now + (days * 24 + hours) * 60 * minutes).toISOString();
    const [today, tomorrow, later] = [at(0, -6), at(1, -6), at(3, -6)].map((time) => time.slice(0, 10));
    insert.run("series", "timed", at(-9, 1), at(-9, 2), "Piano lesson", "Bring the blue book", "Main Street 4", "daily");
    insert.run("trip", "all-day", today, later, "Trip to the lake with everybody", "", "", null);
    insert.run("birthday", "all-day", tomorrow, later, "Birthday", "Cake", "", null);
    for (let index = 0; index < 4; index++) insert.run(`errand-${index}`, "timed", at(1, index / 2), at(1, index / 2 + 1), `Errand ${index + 1}`, "", index ? "" : "Town hall", null);
    database.exec(`INSERT INTO household_profiles (id, name, colour, position) VALUES ('${profiles.parent}', 'Parent', 'teal', 1), ('${profiles.teen}', 'Teen', 'rose', 2);
      INSERT INTO native_calendar_event_profiles (event_id, profile_id) VALUES ('trip', '${profiles.parent}'), ('trip', '${profiles.teen}'), ('errand-1', '${profiles.teen}');
      INSERT INTO meal_slots (date, slot, entry, revision) VALUES ('${today}', 'dinner', 'Tacos, rice and salad', '9a8b7c6d-0001-4e5f-8a9b-0c1d2e3f4a5b');
      INSERT INTO meal_overlay (singleton, shown) VALUES (1, 1)`);
  });
}

const rename = (title: string) => (dataDirectory: string) => {
  withDatabase(dataDirectory, (database) => { database.prepare("UPDATE native_calendar_events SET title = ? WHERE id IN ('series', 'Dentist')").run(title); });
};

/** The page that replaces it is there. */
const replaced = (wall: Page) => wall.waitForFunction(() => document.querySelector("main [inert]") === null && document.querySelector("main:not([hidden]) .calendar a[href]"));

/** Where everything that scrolls on the page is scrolled to. */
const places = (wall: Page) => wall.evaluate(() =>
  [document.scrollingElement, ...document.querySelectorAll("main, .week-view, .timed-region")].map((each) => each?.scrollTop));

test("in every view the calendar shown on wake and the page that replaces it are one picture, at the same place, whatever changed", { timeout: 180_000 }, async (t) => {
  const { wall, admin, origin, dataDirectory, untilDark } = await idleWall(t, { hasTouch: true });
  fillHousehold(dataDirectory, Date.now());
  const fingers = fingersOn(wall);
  const otherRegions = (directory: string) => withDatabase(directory, (database) => prepareWallLayout(database).storeRegions({
    ...defaultRegions, right: { ...defaultRegions.right, placements: defaultRegions.right.placements.slice(0, 1) },
    bottom: { on: true, size: "medium", placements: defaultRegions.right.placements.slice(1, 2) },
  }));
  const busyOnly = (directory: string) => withDatabase(directory, (database) => { database.exec("UPDATE native_calendar SET visibility = 'busy-only'"); });
  for (const [name, view, [width, height], scrolled, change, before] of [
    ["month", "month", [1920, 1080], 0, rename("Recorder")],
    ["scrolled month", "month", [1920, 1080], 180, rename("Swimming")],
    ["month in a low window", "month", [1280, 420], 150, rename("Judo")],
    ["month in a narrow window", "month", [600, 1080], 100, rename("Chess")],
    ["week", "week", [1920, 1080], 120, rename("Football")],
    ["day", "day", [1920, 1080], 120, rename("Ballet")],
    ["agenda", "agenda", [1920, 1080], 60, rename("Drawing")],
    ["month with forced colours", "month", [1920, 1080], 0, rename("Violin"), () => wall.emulateMedia({ forcedColors: "active" })],
    ["dark month whose regions change", "month", [1920, 1080], 0, otherRegions, async () => {
      await wall.emulateMedia({ forcedColors: null });
      await setWallAppearance(admin, 1, { theme: "dark" });
    }],
    ["month whose titles are hidden", "month", [1920, 1080], 0, busyOnly],
    ["week of a busy-only calendar", "week", [1920, 1080], 0, (directory: string) => withDatabase(directory, (database) => { database.exec("DELETE FROM native_calendar_events WHERE id = 'errand-2'"); })],
  ] as [string, string, [number, number], number, (dataDirectory: string) => void, (() => Promise<void>)?][]) {
    await before?.();
    await wall.setViewportSize({ width, height });
    await wall.goto(`${origin}${wallCalendarPath}?view=${view}`);
    await wall.locator("[data-paired-calendar]").waitFor();
    await answered(wall);
    await wall.evaluate((top) => {
      for (const each of [document.scrollingElement, ...document.querySelectorAll("main, .week-view, .timed-region")]) if (each && top) each.scrollTop = top;
    }, scrolled);
    const left = await places(wall);
    if (scrolled) assert.ok(left.some((top) => Number(top) > 0), `${name}: nothing scrolls`);
    await untilDark();
    // The clock on the page tells the server's time: no minute is to begin between the two pictures.
    const untilNextMinute = 60_000 - Date.now() % 60_000;
    if (untilNextMinute < 8000) await new Promise((resolve) => { setTimeout(resolve, untilNextMinute); });
    change(dataDirectory);
    await jump(wall, 16_000);
    await showsReadOnly(wall);

    await fingers.press([width / 2, height / 2]);
    const [shown, words, at] = [await wall.screenshot(), await readable(wall), await places(wall)];
    if (change === busyOnly) {
      assert.match(words, /Busy/);
      assert.doesNotMatch(words, /Dentist|Drawing|Violin|Errand|Birthday|Trip/);
    }
    await fingers.lift([width / 2, height / 2]);
    await wall.clock.runFor(400);
    await replaced(wall);
    await answered(wall);
    assert.deepEqual([at, await places(wall)], [left, left], name);
    // Hiding the titles takes the profile filter and "Add event" from the page's bars, which only the new page knows.
    if (change === busyOnly) continue;
    assert.deepEqual(await difference(shown, await wall.screenshot(), admin), { sameSize: true, pixels: 0, box: "" }, name);
  }
});

/**
 * Has the server take its time over each calendar page that is asked for from here on: `until` says how long. The
 * browser's own routes do not see what a page with a service worker asks. Returns how many pages were asked for.
 */
function holdCalendarPages(t: TestContext, until: () => Promise<unknown>) {
  let asked = 0;
  const { emit } = Server.prototype;
  t.mock.method(Server.prototype, "emit", function (this: Server, event: string, ...given: unknown[]) {
    if (event !== "request" || (given[0] as IncomingMessage).url !== wallCalendarPath) return Reflect.apply(emit, this, [event, ...given]);
    asked++;
    void until().then(() => Reflect.apply(emit, this, [event, ...given]));
    return true;
  });
  return () => asked;
}

/**
 * The frames of a recorded page, each as the share of the window in which it differs from every one of `pictures`, or
 * "black". The page of `reader` plays the recording.
 */
async function framesOf(video: string, pictures: Buffer[], reader: Page) {
  return reader.evaluate(async ([recording, ...shown]) => {
    const [width, height] = [640, 360];
    const context = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("No canvas");
    const bytes = (base64: string) => Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
    const pixels = (source: CanvasImageSource) => {
      context.drawImage(source, 0, 0, width, height);
      return context.getImageData(0, 0, width, height).data;
    };
    const expected = await Promise.all(shown.map(async (picture) => pixels(await createImageBitmap(new Blob([bytes(picture)])))));
    const player = document.createElement("video");
    player.muted = true;
    const frames: ("black" | number)[] = [];
    const look = () => {
      const frame = pixels(player);
      if (frame.every((value, index) => index % 4 === 3 || value < 40)) frames.push("black");
      else {
        frames.push(Math.min(...expected.map((picture) => {
          let differs = 0;
          for (let index = 0; index < frame.length; index += 4) if ([0, 1, 2].some((part) => Math.abs(frame[index + part] - picture[index + part]) > 48)) differs++;
          return differs / (width * height);
        })));
      }
      player.requestVideoFrameCallback(look);
    };
    player.requestVideoFrameCallback(look);
    const ended = new Promise((resolve, reject) => { player.onended = resolve; player.onerror = () => reject(new Error(player.error?.message)); });
    player.src = URL.createObjectURL(new Blob([bytes(recording)], { type: "video/webm" }));
    await player.play();
    await ended;
    return frames;
  }, [readFileSync(video), ...pictures].map((bytes) => bytes.toString("base64")));
}

for (const [then, server] of [["the page that replaces it", "answers"], ["the disconnected calendar", "is gone"]] as const) {
  test(`frame by frame, a touch shows the changed calendar as the black goes, and nothing but that until ${then} is there`, { timeout: 120_000 }, async (t) => {
    const recordings = mkdtempSync(join(tmpdir(), "openskyframe-recording-"));
    t.after(() => rmSync(recordings, { recursive: true, force: true }));
    const size = { width: 1920, height: 1080 };
    const { wall, admin, display, origin, dataDirectory, untilDark, stopServer } = await idleWall(t, { hasTouch: true, recordVideo: { dir: recordings, size } });
    const fingers = fingersOn(wall);
    await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
    fillHousehold(dataDirectory, Date.now());
    await wall.goto(origin + wallCalendarPath);
    await wall.locator(".calendar", { hasText: "Birthday" }).waitFor();
    await wall.evaluate(() => { for (const each of [document.scrollingElement, document.querySelector("main")]) if (each) each.scrollTop = 180; });
    const [at, left] = [[960, 540] as const, await places(wall)];
    assert.ok(left.includes(180));
    // From the next page on the browser's storage lock is slow, as on a slow computer. The page's own clock stands still.
    await display.exposeFunction("slowly", () => new Promise((resolve) => { setTimeout(resolve, 400); }));
    await display.addInitScript(() => {
      const { request } = LockManager.prototype as unknown as { request: (...asked: unknown[]) => Promise<unknown> };
      Object.assign(LockManager.prototype, {
        async request(...asked: unknown[]) {
          await (globalThis as unknown as { slowly(): Promise<void> }).slowly();
          return Reflect.apply(request, this, asked);
        },
      });
    });
    await untilDark();
    rename("Orthodontist")(dataDirectory);
    await jump(wall, 16_000);
    await showsReadOnly(wall);
    await answered(wall);
    // The black is in the recording, and so is the time that a slow computer takes for the next page.
    await wall.waitForTimeout(500);
    if (server === "is gone") await stopServer();
    else holdCalendarPages(t, () => new Promise((resolve) => { setTimeout(resolve, 700); }));
    await fingers.press(at);
    const shown = await wall.screenshot();
    assert.match(await readable(wall), /Orthodontist/);
    assert.doesNotMatch(await readable(wall), /Dentist/);
    await fingers.lift(at);
    await wall.clock.runFor(400);
    if (server === "answers") {
      await replaced(wall);
      assert.deepEqual(await places(wall), left);
    } else await wall.locator("[data-snapshot-calendar]", { hasText: "Orthodontist" }).waitFor();
    await wall.waitForTimeout(700);
    const last = await wall.screenshot();
    const video = await wall.video()?.path();
    assert.ok(video);
    await wall.close();

    const reader = await admin.context().newPage();
    const frames = await framesOf(video, [shown, last], reader);
    const since = frames.slice(frames.lastIndexOf("black") + 1);
    t.diagnostic(`${since.length} frames since the black, of ${frames.length}; the furthest differs in ${Math.max(...since.map(Number))}`);
    assert.ok(frames.includes("black"));
    assert.ok(since.length > (server === "answers" ? 25 : 10), `${since.length} frames`);
    assert.deepEqual(since.filter((share) => Number(share) > 0.03), []);
  });
}

test("a wall display that lost the server and has it back while it is dark opens the live calendar where it was scrolled to", { timeout: 90_000 }, async (t) => {
  const { wall, origin, dataDirectory, untilDark, stopServer, restartServer } = await idleWall(t, { hasTouch: true });
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  await wall.goto(origin + wallCalendarPath + "?view=week");
  await wall.locator(".week-view").waitFor();
  await wall.evaluate(() => { const view = document.querySelector(".week-view"); if (view) view.scrollTop = 130; });
  const left = await places(wall);
  assert.ok(left.includes(130));
  await untilDark();
  await stopServer();
  await jump(wall, 16_000);
  await showsReadOnly(wall);
  rename("Orthodontist")(dataDirectory);
  await restartServer();
  for (let check = 0; check < 2; check++) await jump(wall, 16_000);
  await answered(wall);
  await wall.touchscreen.tap(960, 540);
  assert.match(await readable(wall), /Orthodontist/);
  assert.deepEqual(await places(wall), left);
  await wall.clock.runFor(400);
  await replaced(wall);
  assert.deepEqual(await places(wall), left);
});

test("until the page is replaced, a tap, a drag and a key reach nothing on the calendar shown for reading only, nothing on it can be used or is announced as a control, and none of it is carried over", { timeout: 90_000 }, async (t) => {
  const { wall, dataDirectory, eventAt, untilDark } = await idleWall(t, { hasTouch: true });
  const fingers = fingersOn(wall);
  const at = await eventAt();
  await untilDark();
  rename("Orthodontist")(dataDirectory);
  await jump(wall, 16_000);
  await showsReadOnly(wall);
  await wall.evaluate((types) => {
    const told: string[] = [];
    Object.assign(globalThis, { told });
    for (const type of types) document.addEventListener(type, () => told.push(type), { capture: true });
  }, ["pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchmove", "touchend", "click", "keydown", "keyup", "wheel", "contextmenu"]);
  const told = () => wall.evaluate(() => (globalThis as unknown as { told: string[] }).told);

  let arrives = () => {};
  const waits = new Promise<void>((resolve) => { arrives = resolve; });
  const asked = holdCalendarPages(t, () => waits);
  await fingers.press(at);
  const semantics = await wall.locator("body").ariaSnapshot();
  assert.match(semantics, /Orthodontist/);
  // Playwright's own reading of the page leaves inert out of account.
  assert.deepEqual(await wall.locator("a[href], button, input:not([type=hidden]), select, textarea, summary").evaluateAll((controls) => controls.filter((control) => {
    (control as HTMLElement).focus();
    return !control.matches("[inert]") || document.activeElement === control;
  }).length), 0);
  const place = await places(wall);
  await fingers.lift(at);
  await wall.clock.runFor(400);
  // The browser waits 4 seconds for the page.
  while (asked() === 0) await new Promise((resolve) => { setTimeout(resolve, 20); });
  await fingers.press(at);
  await fingers.lift(at);
  await fingers.press(at);
  await fingers.move([at[0], at[1] - 200]);
  await fingers.lift([at[0], at[1] - 200]);
  for (const key of ["Tab", "Enter", "PageDown", "End"]) await wall.keyboard.press(key);
  await wall.mouse.click(at[0], at[1]);
  await wall.keyboard.down("Enter");
  assert.deepEqual([await told(), await places(wall)], [[], place]);
  assert.equal(await wall.evaluate(() => document.activeElement?.localName), "body");

  arrives();
  await replaced(wall);
  await wall.keyboard.up("Enter");
  await run(wall, 1000);
  assert.equal(asked(), 1);
  assert.equal(new URL(wall.url()).pathname, wallCalendarPath);
  assert.deepEqual([await places(wall), await wall.evaluate(() => document.activeElement?.localName)], [place, "body"]);
  assert.equal(await wall.locator(".idle-layer").count(), 0);
  await wall.getByRole("link", { name: "Orthodontist" }).first().tap();
  await wall.getByRole("heading", { name: "Orthodontist" }).waitFor();
});

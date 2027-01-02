// A calendar view whose wall script fails before it shows the calendar (#468), in Firefox: the page says that the
// calendar is not shown and offers to open it again, and has nothing of the calendar on it.
import assert from "node:assert/strict";
import { ServerResponse } from "node:http";
import { test, type TestContext } from "node:test";
import type { Page } from "playwright-core";
import { withDatabase } from "../recorded-household.ts";
import { defaultIdleSettings } from "../../src/browser/idle-settings.ts";
import { calendarRetryInterval } from "../../src/browser/wall-connection-timing.ts";
import { assertAuditedInEveryAppearance } from "./accessibility-audit.ts";
import { householdNow } from "./household-clock.ts";
import { pairedEditingWall, replaceWithNewPage, tabTo, type HouseholdOptions } from "./support.ts";
import { assertEveryControlIsTouchSized } from "./touch-target-walk.ts";

const views = {
  month: "/wall/calendar?month=2027-06",
  week: "/wall/calendar?view=week&date=2027-06-09",
  day: "/wall/calendar?view=day&date=2027-06-09",
  agenda: "/wall/calendar?view=agenda&date=2027-06-09",
};
const snapshotKey = "openskyframe.disconnectedCalendar";
const throwsKey = "test.throws";
const refusesLockKey = "test.refusesLock";
/** Set once any page of the display has said that the calendar is not shown. */
const saidKey = "test.said";

const notShown = (wall: Page) => wall.getByRole("heading", { name: "Calendar not shown", exact: true });
const openAgain = (wall: Page) => wall.getByRole("link", { name: "Open the calendar again", exact: true });
const dentist = (wall: Page) => wall.getByText("Dentist").first();
const soup = (wall: Page) => wall.getByRole("link", { name: /^Dinner, Soup/ }).first();
const setMark = (wall: Page, key: string, on: boolean) => wall.evaluate(({ key, on }) => {
  if (on) localStorage.setItem(key, String(Date.now()));
  else localStorage.removeItem(key);
}, { key, on });
const isMarked = (wall: Page, key: string) => wall.evaluate((key) => localStorage.getItem(key) !== null, key);

/**
 * A wall display with a visit to the dentist and soup for dinner on June 9, 2027, on a blank page. Each calendar view it opens notes whether
 * it ever said that the calendar is not shown, and while the display is marked with `throwsKey` its script throws as it
 * opens the page, before it has asked to keep the calendar. While it is marked with `refusesLockKey` the browser refuses
 * the lock under which the calendar is kept, as it says so: with a rejected promise.
 */
async function wallWithDentist(t: TestContext, options: HouseholdOptions = {}) {
  const { wall: paired, origin, display, dataDirectory, stopServer, restartServer } = await pairedEditingWall(t, options);
  withDatabase(dataDirectory, (database) => {
    database.exec("INSERT INTO meal_overlay (singleton, shown) VALUES (1, 1)");
    database.exec("INSERT INTO meal_slots (date, slot, entry, revision) VALUES ('2027-06-09', 'dinner', 'Soup', '9a8b7c6d-0001-4e5f-8a9b-0c1d2e3f4a5b')");
  });
  const adding = await replaceWithNewPage(paired, origin + views.month);
  await adding.getByRole("link", { name: "Add event" }).click();
  await adding.getByLabel("Title").fill("Dentist");
  await adding.getByLabel("Start", { exact: true }).fill("2027-06-09T09:00");
  await adding.getByLabel("End", { exact: true }).fill("2027-06-09T10:00");
  await adding.getByRole("button", { name: "Save event" }).click();
  await adding.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  const wall = await replaceWithNewPage(adding);
  await wall.addInitScript(({ throwsKey, refusesLockKey, saidKey }) => {
    if (location.pathname !== "/wall/calendar") return;
    const noted = { notShown: false };
    Object.assign(globalThis, { noted });
    new MutationObserver(() => {
      if (document.querySelector("h1")?.textContent === "Calendar not shown") {
        noted.notShown = true;
        localStorage.setItem(saidKey, "");
      }
    }).observe(document, { childList: true, subtree: true, attributes: true });
    if (localStorage.getItem(refusesLockKey) !== null) {
      navigator.locks.request = () => Promise.reject(new DOMException("made to refuse", "InvalidStateError"));
    }
    if (localStorage.getItem(throwsKey) === null) return;
    Object.defineProperty(navigator, "serviceWorker", { get() { throw new Error("made to throw"); } });
  }, { throwsKey, refusesLockKey, saidKey });
  // A page of the display on which no wall script runs, to set and read what the display keeps.
  const other = await display.newPage();
  await other.goto(origin + "/styles.css");
  return { wall, other, origin, stopServer, restartServer };
}

const everSaidNotShown = (wall: Page) => wall.evaluate(() => (globalThis as unknown as { noted: { notShown: boolean } }).noted.notShown);

/** The page has the message in place of its calendar, and nothing of the calendar, its events, its meals or its regions. */
async function assertCalendarNotShown(wall: Page, what: string) {
  await notShown(wall).waitFor({ timeout: 5_000 });
  assert.equal(await wall.getByRole("main").getByRole("status").innerText(), "This page did not load completely.", what);
  assert.equal(await openAgain(wall).isVisible(), true, what);
  assert.equal(await wall.title(), "Calendar not shown · OpenSkyframe", what);
  assert.deepEqual(await wall.evaluate(() => ({
    events: document.body.textContent?.includes("Dentist"),
    meals: document.body.textContent?.includes("Soup"),
    calendars: document.querySelectorAll("[data-paired-calendar], main table, main ol, main ul").length,
    regions: document.querySelectorAll("[data-region]").length,
  })), { events: false, meals: false, calendars: 0, regions: 0 }, what);
}

/** Has every answer of a calendar view stop where `stopAt` is found in it: for good, or until `release` is called. */
function stopCalendarAnswers(t: TestContext, stopAt: string, then: "close" | "hold") {
  type Write = (chunk: Uint8Array | string, ...rest: unknown[]) => boolean;
  const own = ServerResponse.prototype.write as Write;
  let release = (): void => undefined;
  const released = new Promise<void>((resolve) => { release = resolve; });
  let stopped = 0;
  const restore = () => { ServerResponse.prototype.write = own as typeof ServerResponse.prototype.write; };
  t.after(restore);
  ServerResponse.prototype.write = function (this: ServerResponse, chunk: Uint8Array | string, ...rest: unknown[]) {
    const text = Buffer.from(chunk as Uint8Array).toString("utf8");
    const at = this.req.url?.startsWith("/wall/calendar") ? text.indexOf(stopAt) : -1;
    if (at === -1) return own.call(this, chunk, ...rest);
    stopped += 1;
    const before = text.slice(0, at + stopAt.length);
    if (then === "close") {
      own.call(this, before, () => { this.socket?.end(); });
      return false;
    }
    own.call(this, before);
    // The server ends the reply once it has handed over all of it, which it has now.
    const { end } = this;
    this.end = (() => {
      void released.then(() => Reflect.apply(end, this, []));
      return this;
    }) as typeof this.end;
    void released.then(() => own.call(this, text.slice(before.length), ...rest));
    return false;
  } as typeof ServerResponse.prototype.write;
  return { stopped: () => stopped, release: () => release(), restore };
}

/** The service worker hands over only whole pages. A display that has none yet is given a page as it arrives. */
const removeServiceWorker = (other: Page) => other.evaluate(async () => {
  for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
});

test("a calendar view whose script throws before it shows the calendar says that the calendar is not shown, in the month, week, day and agenda views, with nothing of it on the page, and its button opens the same view again", { timeout: 150_000 }, async (t) => {
  const { wall, other, origin } = await wallWithDentist(t);
  const errors: string[] = [];
  wall.on("pageerror", (error) => errors.push(error.message));
  const sent: string[] = [];
  wall.on("request", (request) => sent.push(request.method() + " " + new URL(request.url()).pathname));
  for (const [view, address] of Object.entries(views)) {
    await setMark(other, throwsKey, true);
    errors.length = 0;
    await wall.goto(origin + address, { waitUntil: "load" });
    await assertCalendarNotShown(wall, view);
    assert.deepEqual(errors, ["made to throw"], view);
    await setMark(other, throwsKey, false);
    await openAgain(wall).click();
    await dentist(wall).waitFor();
    await soup(wall).waitFor();
    assert.equal(wall.url(), origin + address, view);
    assert.equal(await everSaidNotShown(wall), false, view);
  }

  // A page older than a disconnection: its calendar may no longer be shown, and what the display keeps is left for a
  // script that runs to clear.
  await setMark(other, throwsKey, true);
  await wall.goto("about:blank");
  await setMark(other, snapshotKey + ".disconnected", true);
  sent.length = 0;
  await wall.goto(origin + views.month, { waitUntil: "load" });
  await assertCalendarNotShown(wall, "after a disconnection");
  await wall.waitForTimeout(1_500);
  assert.deepEqual(sent.filter((request) => request !== "GET /styles.css"), ["GET /wall/calendar"], "the page asks for nothing by itself");
  assert.equal(await isMarked(other, snapshotKey + ".disconnected"), true);
  await tabTo(wall, openAgain(wall));
  await assertAuditedInEveryAppearance(wall, "a calendar view whose script failed");
  await setMark(other, throwsKey, false);
  await wall.keyboard.press("Enter");
  await dentist(wall).waitFor();
  assert.equal(await isMarked(other, snapshotKey + ".disconnected"), false);
});

test("a calendar view that arrives only in part says that the calendar is not shown, wherever it was cut short", { timeout: 120_000 }, async (t) => {
  const { wall, other, origin } = await wallWithDentist(t);
  for (const [where, stopAt] of [["in the wall script", "function startWallPage("], ["in the calendar", "Dentist"], ["before its centre", "Skip to main content</a>"]]) {
    await wall.goto("about:blank");
    await removeServiceWorker(other);
    const cut = stopCalendarAnswers(t, stopAt, "close");
    // Firefox shows what arrived of the page, and reports the navigation as failed.
    await assert.rejects(wall.goto(origin + views.week), /NS_ERROR_NET_PARTIAL_TRANSFER/, where);
    await assertCalendarNotShown(wall, where);
    assert.equal(cut.stopped(), 1, where);
    await tabTo(wall, wall.getByRole("link", { name: "Skip to main content" }));
    await wall.keyboard.press("Enter");
    assert.equal(await wall.evaluate(() => document.activeElement?.localName), "main", `${where}: the skip link leads to the message`);
    cut.restore();
  }
  await openAgain(wall).click();
  await dentist(wall).waitFor();
});

test("a calendar view whose script arrives late, or waits for its turn to keep the calendar, never says that the calendar is not shown, nor does one whose script throws once the calendar is shown", { timeout: 120_000 }, async (t) => {
  const { wall, other, origin } = await wallWithDentist(t);
  await removeServiceWorker(other);
  /** Holds the lock under which a page keeps its calendar. */
  const holdLock = () => other.evaluate((key) => new Promise<void>((held) => {
    void navigator.locks.request(key, () => {
      held();
      return new Promise<void>((release) => { Object.assign(globalThis, { release }); });
    });
  }), snapshotKey);
  const letGoOfLock = () => other.evaluate(() => (globalThis as unknown as { release(): void }).release());
  await holdLock();
  // Only a page of a display that was disconnected waits for the lock before its calendar is shown (#466).
  await setMark(other, `${snapshotKey}.disconnected`, true);
  const nothingYet = async (when: string) => assert.deepEqual(
    [await wall.locator("main").isVisible(), await everSaidNotShown(wall)], [false, false], when);

  const late = stopCalendarAnswers(t, "function startWallPage(", "hold");
  await wall.goto(origin + views.month, { waitUntil: "commit" });
  await wall.locator("main").waitFor({ state: "attached" });
  await wall.waitForTimeout(3_000);
  await nothingYet("while the script is still arriving");
  assert.equal(late.stopped(), 1);
  late.release();
  late.restore();
  await wall.waitForFunction(() => document.readyState === "complete");
  await wall.waitForTimeout(1_000);
  await nothingYet("while the script waits to keep the calendar");
  await letGoOfLock();
  await dentist(wall).waitFor();

  await holdLock();
  await wall.goto(origin + views.month);
  await wall.waitForTimeout(1_000);
  assert.deepEqual([await dentist(wall).isVisible(), await everSaidNotShown(wall)], [true, false], "on screen while the script waits to keep the calendar");
  await letGoOfLock();

  const thrown = wall.waitForEvent("pageerror");
  await wall.evaluate(() => { setTimeout(() => { throw new Error("made to throw"); }); });
  await thrown;
  assert.equal(await dentist(wall).isVisible(), true);
  assert.equal(await everSaidNotShown(wall), false);
});

test("a calendar view that is left or loaded again while it is still arriving, or while its script waits for the lock, does not say that the calendar is not shown", { timeout: 120_000 }, async (t) => {
  const { wall, other, origin } = await wallWithDentist(t);
  // The next page takes its time, and the one before it stays on screen meanwhile.
  await wall.route("**/wall/lists*", async (route) => {
    await wall.waitForTimeout(2_000);
    await route.continue();
  });
  const pressLists = () => wall.locator(".navigation-bar").getByRole("link", { name: "Lists" }).click({ noWaitAfter: true });
  const listsShown = () => wall.getByRole("heading", { name: "Lists", exact: true }).waitFor();
  const ways = {
    "a link pressed": { leave: pressLists, arrived: listsShown },
    "loaded again": { leave: () => wall.evaluate(() => { setTimeout(() => location.reload()); }), arrived: () => dentist(wall).waitFor() },
  };
  for (const [way, { leave, arrived }] of Object.entries(ways)) {
    await wall.goto("about:blank");
    await removeServiceWorker(other);
    const held = stopCalendarAnswers(t, "function startWallPage(", "hold");
    await wall.goto(origin + views.month, { waitUntil: "commit" });
    await wall.locator(".navigation-bar").waitFor();
    assert.equal(held.stopped(), 1, way);
    held.restore();
    await leave();
    await arrived();
    held.release();
    assert.equal(await isMarked(other, saidKey), false, way);
  }

  await wall.goto("about:blank");
  await other.evaluate((key) => new Promise<void>((held) => {
    void navigator.locks.request(key, () => {
      held();
      return new Promise<void>((release) => { Object.assign(globalThis, { release }); });
    });
  }), snapshotKey);
  await wall.goto(origin + views.month);
  await pressLists();
  await listsShown();
  await other.evaluate(() => (globalThis as unknown as { release(): void }).release());
  assert.equal(await isMarked(other, saidKey), false, "waiting for the lock");
});

test("a calendar view whose browser refuses the lock to keep the calendar says that the calendar is not shown, also when the calendar was on screen already, and asks for nothing by itself", { timeout: 90_000 }, async (t) => {
  const { wall, other, origin } = await wallWithDentist(t);
  await setMark(other, refusesLockKey, true);
  // On a display that was disconnected the calendar waits for the lock; on any other it is shown from the start (#466).
  await setMark(other, `${snapshotKey}.disconnected`, true);
  await wall.goto(origin + views.month);
  await assertCalendarNotShown(wall, "hidden until then");
  await setMark(other, `${snapshotKey}.disconnected`, false);

  // This page, too, comes in place of one that showed the calendar for reading only.
  await wall.evaluate((url) => sessionStorage.setItem("openskyframe.wall.place", JSON.stringify({ url, top: 0, readOnly: true })), views.month);
  const asked: string[] = [];
  wall.on("request", (request) => { if (new URL(request.url()).pathname === "/wall/snapshot") asked.push(request.url()); });
  await openAgain(wall).click();
  await wall.waitForLoadState();
  await assertCalendarNotShown(wall, "on screen already");
  await wall.waitForTimeout(1_000);
  assert.deepEqual(asked, []);
  await assertEveryControlIsTouchSized(wall, "a calendar view whose browser refuses the lock");

  await setMark(other, refusesLockKey, false);
  await openAgain(wall).click();
  await dentist(wall).waitFor();
});

/** Marks the page that is open, and tells later whether it is still the same one. */
const markPage = (wall: Page) => wall.evaluate(() => { Object.assign(globalThis, { marked: true }); });
const isMarkedPage = (wall: Page) => wall.evaluate(() => "marked" in globalThis);
const anotherPage = (wall: Page) => wall.waitForFunction(() => document.readyState === "complete" && !("marked" in globalThis));

test("a calendar view that says that the calendar is not shown opens it again by itself about once a minute, until it shows, and stays as it is while the server is lost", { timeout: 150_000 }, async (t) => {
  const { wall, other, origin, stopServer, restartServer } = await wallWithDentist(t, { now: householdNow });
  const said = () => wall.getByText("This page did not load completely.");

  await setMark(other, throwsKey, true);
  await wall.goto(origin + views.week);
  await assertCalendarNotShown(wall, "at first");
  await markPage(wall);
  await wall.clock.fastForward(calendarRetryInterval - 5_000);
  await wall.waitForTimeout(500);
  assert.equal(await isMarkedPage(wall), true, "not before a minute has passed");
  await wall.clock.fastForward(5_000);
  await anotherPage(wall);
  await notShown(wall).waitFor();
  assert.deepEqual([await said().isVisible(), await wall.getByRole("main").getByRole("status").count()], [true, 0], "said again, but not to a screen reader");
  await setMark(other, throwsKey, false);
  await markPage(wall);
  await wall.clock.fastForward(calendarRetryInterval);
  await anotherPage(wall);
  await dentist(wall).waitFor();
  assert.equal(wall.url(), origin + views.week);
  await markPage(wall);
  await wall.clock.fastForward(3 * calendarRetryInterval);
  await wall.waitForTimeout(500);
  assert.equal(await isMarkedPage(wall), true, "a calendar that shows is left alone");

  // The wall script says it here, and the calendar comes back once the browser gives the lock.
  await setMark(other, refusesLockKey, true);
  await wall.goto(origin + views.month);
  await assertCalendarNotShown(wall, "lock refused");
  await setMark(other, refusesLockKey, false);
  await wall.clock.fastForward(calendarRetryInterval);
  await dentist(wall).waitFor();

  // Without the service worker the browser would show a page of its own for an address that it cannot open.
  await setMark(other, throwsKey, true);
  await wall.goto("about:blank");
  await removeServiceWorker(other);
  await wall.goto(origin + views.day);
  await assertCalendarNotShown(wall, "before the server is lost");
  await markPage(wall);
  await stopServer();
  for (const _ of [1, 2]) {
    const failed = wall.waitForEvent("requestfailed");
    await wall.clock.fastForward(calendarRetryInterval);
    await failed;
    await wall.waitForTimeout(500);
    assert.deepEqual([await isMarkedPage(wall), await said().isVisible(), wall.url()], [true, true, origin + views.day], "while the server is lost");
  }
  await setMark(other, throwsKey, false);
  await restartServer();
  await wall.clock.fastForward(calendarRetryInterval);
  await anotherPage(wall);
  await dentist(wall).waitFor();
  assert.equal(wall.url(), origin + views.day);
});

test("a link that is pressed while a calendar view tries to open its calendar again opens its own page", { timeout: 90_000 }, async (t) => {
  const { wall, other, origin } = await wallWithDentist(t, { now: householdNow });
  await setMark(other, throwsKey, true);
  await wall.goto("about:blank");
  await removeServiceWorker(other);
  await wall.goto(origin + views.month);
  await assertCalendarNotShown(wall, "before the try");
  let answer = (): void => undefined;
  const answered = new Promise<void>((resolve) => { answer = resolve; });
  const opened: string[] = [];
  await wall.route("**/wall/calendar*", async (route) => {
    if (route.request().isNavigationRequest()) opened.push(route.request().url());
    else await answered;
    await route.continue().catch(() => undefined);
  });
  const asked = wall.waitForRequest((request) => !request.isNavigationRequest() && new URL(request.url()).pathname === "/wall/calendar");
  await wall.clock.fastForward(calendarRetryInterval);
  await asked;
  // The try is answered while the link is held down. Once the browser leaves, Firefox ends the try by itself.
  await wall.locator(".navigation-bar").getByRole("link", { name: "Lists" }).hover();
  await wall.mouse.down();
  answer();
  await wall.waitForTimeout(1_000);
  await wall.mouse.up();
  await wall.getByRole("heading", { name: "Lists", exact: true }).waitFor();
  assert.deepEqual(opened, []);
});

test("a display that says that the calendar is not shown goes dark six hours after the last touch although it opens its calendar again each minute, stays dark while the calendar could show again, and shows it after a touch", { timeout: 120_000 }, async (t) => {
  const { wall, other, origin } = await wallWithDentist(t, { now: householdNow });
  const minute = 60_000;
  const dark = wall.locator(".idle-dark");
  // The idle display runs on such a page: it is the lock that the browser refuses.
  await setMark(other, refusesLockKey, true);
  await wall.goto(origin + views.month);
  await assertCalendarNotShown(wall, "at first");
  // Two pages that the display opened by itself, the second a minute before it is dark.
  for (const wait of [minute, 358 * minute]) {
    await markPage(wall);
    await wall.clock.fastForward(wait);
    await anotherPage(wall);
    await notShown(wall).waitFor();
    assert.equal(await dark.count(), 0);
  }
  await markPage(wall);
  await wall.clock.fastForward(minute - 1_000);
  await wall.clock.fastForward(1_000);
  // The minute is that of the next try too: a page that it opened goes dark as it starts.
  await dark.waitFor();
  await wall.waitForTimeout(1_000);
  await dark.waitFor();

  await markPage(wall);
  await setMark(other, refusesLockKey, false);
  for (const _ of [1, 2, 3]) {
    await wall.clock.fastForward(minute);
    await wall.waitForTimeout(500);
    assert.deepEqual([await isMarkedPage(wall), await dark.count()], [true, 1], "nothing is loaded while it is dark");
  }
  await wall.mouse.click(960, 540);
  // The clock is not moved: the touch that wakes the display has it try at once.
  await dentist(wall).waitFor({ timeout: 10_000 });
  assert.equal(await isMarkedPage(wall), false);
});

test("a link that is pressed right after the touch that wakes a dark display opens its own page, while the try that the touch began is still answered and while it loads", { timeout: 120_000 }, async (t) => {
  const { wall, other, origin } = await wallWithDentist(t, { now: householdNow });
  let release = (): void => undefined;
  let hold: "answer" | "load" | undefined;
  await wall.route("**/wall/calendar*", async (route) => {
    if (hold === (route.request().isNavigationRequest() ? "load" : "answer")) await new Promise<void>((resolve) => { release = resolve; });
    await route.continue().catch(() => undefined);
  });
  for (const held of ["answer", "load"] as const) {
    hold = undefined;
    await setMark(other, refusesLockKey, true);
    await wall.goto("about:blank");
    // Without it the test sees the page being loaded.
    await removeServiceWorker(other);
    await wall.goto(origin + views.month);
    await assertCalendarNotShown(wall, held);
    // No try is answered before the display is dark.
    await wall.clock.fastForward(360 * 60_000);
    await wall.locator(".idle-dark").waitFor();
    hold = held;
    const begun = wall.waitForRequest((request) => new URL(request.url()).pathname === "/wall/calendar" && request.isNavigationRequest() === (held === "load"));
    await wall.mouse.click(960, 540);
    await begun;
    await wall.locator(".navigation-bar").getByRole("link", { name: "Lists" }).click({ noWaitAfter: true });
    release();
    await wall.getByRole("heading", { name: "Lists", exact: true }).waitFor();
    await wall.waitForTimeout(1_000);
    assert.equal(new URL(wall.url()).pathname, "/wall/lists", held);
  }
});

test("no screensaver begins on a month, week, day or agenda view that says that its calendar is not shown, and one does once the calendar shows", { timeout: 120_000 }, async (t) => {
  const { wall, other, origin } = await wallWithDentist(t, { now: householdNow });
  const errors: string[] = [];
  wall.on("pageerror", (error) => errors.push(error.message));
  const pastTheScreensaver = (defaultIdleSettings.screensaverAfterMinutes + 1) * 60_000;
  await setMark(other, refusesLockKey, true);
  for (const [view, address] of Object.entries(views)) {
    await wall.goto(origin + address);
    // The wall script runs on, and with it the idle display.
    await assertCalendarNotShown(wall, view);
    await markPage(wall);
    await wall.clock.fastForward(pastTheScreensaver);
    // The page opens itself again meanwhile, and the one that comes is as long untouched.
    await anotherPage(wall);
    await notShown(wall).waitFor();
    await wall.waitForTimeout(500);
    assert.deepEqual([await wall.locator(".idle-layer").count(), await notShown(wall).isVisible()], [0, true], view);
  }
  assert.deepEqual(errors, []);
  await setMark(other, refusesLockKey, false);
  await openAgain(wall).click();
  await dentist(wall).waitFor();
  await wall.clock.fastForward(pastTheScreensaver);
  await wall.locator("canvas.idle-layer").waitFor();
});

test("the message of a calendar view whose script failed stays whole at 200% text, with every control touch sized", { timeout: 90_000 }, async (t) => {
  const { wall, other, origin } = await wallWithDentist(t, { textSize: 200 });
  await setMark(other, throwsKey, true);
  for (const viewport of [{ width: 1920, height: 1080 }, { width: 1080, height: 1920 }, { width: 800, height: 600 }]) {
    const size = `${viewport.width} x ${viewport.height}`;
    await wall.setViewportSize(viewport);
    await wall.goto(origin + views.month);
    await assertCalendarNotShown(wall, size);
    assert.equal(await openAgain(wall).evaluate((link) => parseFloat(getComputedStyle(link).fontSize)), 36, `${size}: twice the 18 px of a button`);
    await assertEveryControlIsTouchSized(wall, `a calendar view whose script failed, ${size}`);
    assert.deepEqual(await wall.evaluate(() => {
      const reaching = Array.from(document.querySelectorAll("main h1, main p, main a")).filter((element) => {
        const { left, right } = element.getBoundingClientRect();
        return left < 0 || right > innerWidth || element.scrollWidth > element.clientWidth + 1;
      });
      return { reaching: reaching.map((element) => element.textContent), sideways: document.documentElement.scrollWidth > innerWidth };
    }), { reaching: [], sideways: false }, size);
  }
});

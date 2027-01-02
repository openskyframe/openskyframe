import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Server } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { firefox, type BrowserContext, type Page } from "playwright-core";
import { wallCalendarPath, wallSnapshotWorkerPath } from "../../src/browser/wall-addresses.ts";
import { startAdministrationServer } from "../../src/server.ts";
import { answered, idleWall, jump } from "./idle-wall.ts";
import { giveTime, ordinaryClock } from "./household-clock.ts";
import { claimAndPairWall, launchTrustedFirefox, pairedEditingWall, replaceWithNewPage, testCertificates } from "./support.ts";

const storageKey = "openskyframe.disconnectedCalendar";
const eventTitle = "Planning session";
const eventNotes = "Bring the household budget";
const eventLocation = "West meeting room";
const eventStart = "2027-05-14T15:00:00.000Z";

async function storedSnapshot(page: Page, content: string) {
  await page.waitForFunction(({ key, content }) => {
    const raw = localStorage.getItem(key);
    return raw !== null && raw.includes(content);
  }, { key: storageKey, content });
  const raw = await page.evaluate((key) => localStorage.getItem(key), storageKey);
  assert.ok(raw);
  const { refreshedAt, expiresAt, requestedAt } = JSON.parse(raw);
  assert.equal(typeof refreshedAt, "number");
  assert.equal(typeof expiresAt, "number");
  assert.equal(typeof requestedAt, "number");
  return { raw, refreshedAt, expiresAt, requestedAt };
}

test("a paired display keeps its month view without links, shows it when the server stops answering, and still has it after a browser restart until it expires", { timeout: 90_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-disconnected-"));
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  let administrator: BrowserContext | undefined;
  let display: BrowserContext | undefined;
  t.after(async () => {
    await display?.close();
    await administrator?.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const dataDirectory = join(directory, "data");
  const certificates = testCertificates(directory);
  const { now } = ordinaryClock();
  server = await startAdministrationServer({ directory: dataDirectory, host: "127.0.0.1", port: 0, ...certificates, now });
  const { origin, setupCode } = server;
  assert.ok(setupCode);
  const wallProfile = join(directory, "wall-firefox");
  administrator = await launchTrustedFirefox(join(directory, "admin-firefox"), certificates.caPath);
  display = await launchTrustedFirefox(wallProfile, certificates.caPath);
  const admin = await administrator.newPage();
  let wall = await display.newPage();
  const displayClock = () => new Date(now() - 60 * 60 * 1000);
  await wall.clock.install({ time: displayClock() });
  await claimAndPairWall(admin, wall, origin, setupCode);

  const database = new DatabaseSync(join(dataDirectory, "household.sqlite3"));
  try {
    database.prepare(`
      INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location)
      VALUES ('private-snapshot-id', 'timed', ?, ?, ?, ?, ?)
    `).run(eventStart, "2027-05-14T16:00:00.000Z", eventTitle, eventNotes, eventLocation);
  } finally {
    database.close();
  }

  const monthUrl = origin + "/wall/calendar?month=2027-05";
  await admin.getByRole("checkbox", { name: "Allow wall editing" }).check();
  await admin.getByLabel("Calendar visibility").selectOption({ label: "Full details" });
  await admin.getByRole("button", { name: "Save calendar settings" }).click();
  await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
  // Pairing left a live month view open, so the month opens in a new page (see replaceWithNewPage).
  wall = await replaceWithNewPage(wall, monthUrl);
  // The live month view links to the event and to the add form. What it keeps for a disconnection does not.
  await wall.getByRole("link", { name: "Add event" }).waitFor();
  await wall.getByRole("link", { name: eventTitle }).waitFor();
  const full = await storedSnapshot(wall, eventTitle);
  // The display's clock is an hour behind the server's: the snapshot's request time is the display's own.
  assert.ok(full.refreshedAt - full.requestedAt > 59 * 60 * 1000);
  // It keeps the month as it is drawn: the event's one line, its location and notes left to its details (#134).
  assert.doesNotMatch(full.raw, /Add event|\/wall\/events|private-snapshot-id/);
  assert.ok(!full.raw.includes(eventLocation) && !full.raw.includes(eventNotes));

  await server.close();
  server = undefined;
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor({ timeout: 25_000 });
  await wall.getByRole("heading", { name: "May 2027" }).waitFor();
  await wall.getByText(eventTitle, { exact: true }).waitFor();
  assert.equal(await wall.getByRole("link", { name: "Add event" }).count(), 0);
  assert.equal(await wall.locator("form").count(), 0);
  const beforeRestart = await storedSnapshot(wall, eventTitle);
  assert.equal(beforeRestart.expiresAt - beforeRestart.refreshedAt, 24 * 60 * 60 * 1000);
  const refreshedAt = new Date(beforeRestart.refreshedAt).toISOString();
  assert.equal(await wall.locator("[data-refresh] time").getAttribute("datetime"), refreshedAt);

  await display.close();
  display = undefined;
  display = await firefox.launchPersistentContext(wallProfile, { ignoreHTTPSErrors: false });
  const restartedWall = await display.newPage();
  const localDeadline = beforeRestart.requestedAt + (beforeRestart.expiresAt - beforeRestart.refreshedAt);
  await restartedWall.clock.install({ time: new Date(localDeadline - 60_000) });
  await restartedWall.clock.pauseAt(new Date(localDeadline - 30_000));
  await restartedWall.goto(origin);
  await restartedWall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor();
  await restartedWall.getByText(eventTitle, { exact: true }).waitFor();
  const afterRestart = await storedSnapshot(restartedWall, eventTitle);
  assert.equal(afterRestart.refreshedAt, beforeRestart.refreshedAt);
  assert.equal(afterRestart.expiresAt, beforeRestart.expiresAt);
  assert.equal(afterRestart.requestedAt, beforeRestart.requestedAt);

  await restartedWall.clock.fastForward(30_000);
  await restartedWall.getByRole("heading", { name: "Connection lost" }).waitFor();
  assert.equal(await restartedWall.getByText(eventTitle, { exact: true }).count(), 0);
  assert.equal(await restartedWall.evaluate((key) => localStorage.getItem(key), storageKey), null);
});

// #129: the snapshot is of whichever calendar view the display last showed live.
test("a paired display showing the agenda keeps it without links, shows it when the server stops answering, still has it after a browser restart, and opens the live agenda at the same date when the server returns", { timeout: 90_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-disconnected-agenda-"));
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  let administrator: BrowserContext | undefined;
  let display: BrowserContext | undefined;
  t.after(async () => {
    await display?.close();
    await administrator?.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const dataDirectory = join(directory, "data");
  const certificates = testCertificates(directory);
  const { now } = ordinaryClock();
  const configuration = { directory: dataDirectory, host: "127.0.0.1", ...certificates, now };
  server = await startAdministrationServer({ ...configuration, port: 0 });
  const { origin, setupCode } = server;
  assert.ok(setupCode);
  const wallProfile = join(directory, "wall-firefox");
  administrator = await launchTrustedFirefox(join(directory, "admin-firefox"), certificates.caPath);
  display = await launchTrustedFirefox(wallProfile, certificates.caPath);
  await giveTime(display, now);
  const admin = await administrator.newPage();
  let wall = await display.newPage();
  await claimAndPairWall(admin, wall, origin, setupCode);

  const database = new DatabaseSync(join(dataDirectory, "household.sqlite3"));
  try {
    database.prepare(`
      INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location)
      VALUES ('private-snapshot-id', 'timed', ?, ?, ?, ?, ?)
    `).run(eventStart, "2027-05-14T16:00:00.000Z", eventTitle, eventNotes, eventLocation);
  } finally {
    database.close();
  }

  const agendaUrl = origin + "/wall/calendar?view=agenda&date=2027-05-10";
  const agendaHeading = "May 10 – June 6, 2027";
  // Pairing left a live month view open, so the agenda opens in a new page (see replaceWithNewPage).
  wall = await replaceWithNewPage(wall, agendaUrl);
  await wall.getByRole("heading", { name: agendaHeading }).waitFor();
  await wall.getByRole("link", { name: eventTitle }).waitFor();
  const kept = await storedSnapshot(wall, eventTitle);
  const { view, date, month } = JSON.parse(kept.raw);
  assert.deepEqual([view, date, month], ["agenda", "2027-05-10", undefined]);
  assert.doesNotMatch(kept.raw, /\/wall\/events|private-snapshot-id/);

  await server.close();
  server = undefined;
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor({ timeout: 25_000 });
  assert.equal(new URL(wall.url()).search, "?disconnected=1&view=agenda&date=2027-05-10");
  await wall.getByRole("heading", { name: agendaHeading }).waitFor();
  await wall.getByText(eventTitle, { exact: true }).waitFor();
  assert.equal(await wall.getByRole("link", { name: eventTitle }).count(), 0);
  assert.equal(await wall.getByRole("navigation", { name: "Calendar navigation" }).count(), 0);

  await display.close();
  display = undefined;
  display = await firefox.launchPersistentContext(wallProfile, { ignoreHTTPSErrors: false });
  await giveTime(display, now);
  const restartedWall = await display.newPage();
  await restartedWall.goto(origin);
  await restartedWall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor();
  await restartedWall.getByRole("heading", { name: agendaHeading }).waitFor();
  await restartedWall.getByText(eventTitle, { exact: true }).waitFor();

  server = await startAdministrationServer({ ...configuration, port: Number(new URL(origin).port) });
  await restartedWall.waitForURL(agendaUrl, { timeout: 20_000 });
  await restartedWall.getByRole("heading", { name: agendaHeading }).waitFor();
  await restartedWall.getByRole("link", { name: eventTitle }).waitFor();
});

for (const [view, width] of [["month", 600], ["week", 1920]] as const) {
  test(`the ${view} on the disconnected calendar page stays where it was scrolled to as "Try again" has it drawn anew`, { timeout: 60_000 }, async (t) => {
    const { wall, origin, stopServer } = await idleWall(t, { hasTouch: true });
    await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
    await wall.setViewportSize({ width, height: 800 });
    await wall.goto(`${origin}${wallCalendarPath}?view=${view}`);
    await wall.locator("[data-paired-calendar] a").first().waitFor();
    // A month's snapshot names no view.
    await wall.waitForFunction(({ key, view }) => {
      const kept = JSON.parse(localStorage.getItem(key) ?? "null");
      return kept && (kept.view ?? "month") === view;
    }, { key: storageKey, view });
    await answered(wall);
    await stopServer();
    await jump(wall, 16_000);
    await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor();
    await answered(wall);
    const places = () => wall.evaluate(() => [document.scrollingElement, ...document.querySelectorAll("main, .week-view")].map((each) => each?.scrollTop));
    // In so low a window both scroll further than this at every hour of the day.
    await wall.evaluate(() => { for (const each of document.querySelectorAll("main, .week-view")) each.scrollTop = 60; });
    const left = await places();
    assert.ok(left.includes(60), String(left));
    await wall.evaluate(() => {
      const drawn: (string | null | undefined)[] = [];
      Object.assign(globalThis, { drawn });
      new MutationObserver(() => drawn.push(document.querySelector("[data-connection-message]")?.textContent))
        .observe(document.querySelector("[data-snapshot-calendar]")!, { childList: true });
    });
    await wall.getByRole("link", { name: "Try again" }).click();
    await wall.waitForFunction(() => (globalThis as unknown as { drawn: string[] }).drawn.length >= 2);
    await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor();
    assert.deepEqual(await places(), left);
  });
}

/** Sends a reply's body in four parts, and does what `between` says before each part but the first. */
function sendInParts(response: ServerResponse, between: () => Promise<unknown>) {
  const { write, end } = response;
  let sent: Promise<unknown> = Promise.resolve();
  Object.assign(response, {
    write(body: Uint8Array, ...given: unknown[]) {
      const bytes = Buffer.from(body);
      const length = Math.ceil(bytes.length / 4);
      for (let from = 0; from < bytes.length; from += length) {
        if (from > 0) sent = sent.then(between);
        sent = sent.then(() => { if (!response.destroyed) Reflect.apply(write, response, [bytes.subarray(from, from + length)]); });
      }
      for (const each of given) if (typeof each === "function") each();
      return true;
    },
    end(...given: unknown[]) {
      void sent.then(() => { if (!response.destroyed) Reflect.apply(end, response, given); });
      return response;
    },
  });
}

test("a calendar page that takes longer than 4 seconds over a slow network replaces the one before it without the disconnected calendar, and one that stops arriving is followed by the disconnected calendar and then by the live one", { timeout: 90_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t);
  const monthUrl = origin + "/wall/calendar?month=2027-06";
  const wall = await replaceWithNewPage(paired, monthUrl);
  await storedSnapshot(wall, "June 2027");
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  let between: (() => Promise<unknown>) | undefined;
  // Only the disconnected calendar page asks whether the display is still paired.
  const asked: string[] = [];
  const { emit } = Server.prototype;
  t.mock.method(Server.prototype, "emit", function (this: Server, event: string, ...given: unknown[]) {
    if (event === "request") {
      const path = (given[0] as IncomingMessage).url?.split("?")[0] ?? "";
      if (path === wallCalendarPath || path === "/wall/pairing-status") asked.push(path);
      if (path === wallCalendarPath && between) sendInParts(given[1] as ServerResponse, between);
      if (path === wallCalendarPath) between = undefined;
    }
    return Reflect.apply(emit, this, [event, ...given]);
  });
  /** Has the page load itself again, and waits for the page that comes. Whether the page before it had its calendar until then. */
  async function reloads() {
    await wall.evaluate(() => { Object.assign(globalThis, { before: true }); setTimeout(() => location.reload(), 0); });
    let whole = true;
    for (;;) {
      const seen = await wall.evaluate(() => (globalThis as unknown as { before?: true }).before
        ? document.querySelector(".calendar")?.checkVisibility() ?? false : undefined).catch(() => undefined);
      if (seen === undefined) return whole;
      whole &&= seen;
      await wall.waitForTimeout(100);
    }
  }
  const live = () => wall.locator("main:not([hidden]) .calendar a[href]").first().waitFor({ timeout: 20_000 });
  await live();

  // Three waits of 1.8 seconds: more than 4 in all, and none of them as long.
  between = () => new Promise((resolve) => { setTimeout(resolve, 1800); });
  const began = Date.now();
  assert.equal(await reloads(), true);
  assert.ok(Date.now() - began > 5000, `${Date.now() - began} ms`);
  await live();
  assert.deepEqual(asked, [wallCalendarPath]);

  asked.length = 0;
  between = () => new Promise(() => {});
  assert.equal(await reloads(), true);
  await live();
  assert.deepEqual(asked, [wallCalendarPath, "/wall/pairing-status", wallCalendarPath]);
  assert.equal(wall.url(), monthUrl);
});

// A lock given to a page that Firefox then freezes in its back-forward cache stays taken, and the live page after it
// waits for the lock, hidden. The Firefox of these tests keeps no page there, so what is asserted is the asking.
test("a disconnected calendar page that is left for the live one asks for no lock once it is put away, when Firefox also says that its visibility changed", { timeout: 60_000 }, async (t) => {
  const { wall: paired, display, origin } = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(paired, origin + wallCalendarPath);
  await wall.getByRole("link", { name: "Add event" }).waitFor();
  await wall.addInitScript(() => {
    if (!location.search.includes("disconnected")) return;
    const seen: string[] = [];
    const note = (what: string) => {
      seen.push(what);
      sessionStorage.setItem("seen-while-leaving", JSON.stringify(seen));
    };
    const request = navigator.locks.request.bind(navigator.locks) as (...asked: unknown[]) => Promise<unknown>;
    navigator.locks.request = ((...asked: unknown[]) => {
      note("asks for a lock");
      return request(...asked);
    }) as typeof navigator.locks.request;
    addEventListener("pagehide", () => note("put away"));
    document.addEventListener("visibilitychange", () => note("visibility changed"));
  });
  await display.setOffline(true);
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor({ timeout: 25_000 });
  await display.setOffline(false);
  await wall.getByRole("link", { name: "Add event" }).waitFor({ timeout: 25_000 });

  const seen: string[] = JSON.parse(await wall.evaluate(() => sessionStorage.getItem("seen-while-leaving")) ?? "[]");
  assert.ok(seen.includes("asks for a lock"), "it asked while it was shown");
  assert.deepEqual(seen.slice(seen.indexOf("put away")), ["put away", "visibility changed"]);
});

/** The service worker as the server hands it out: not at all, unchanged, or with a mark on the page it delivers. */
type ServedWorker = "none" | "unchanged" | "changed";

/** Has the server hand out its service worker as `served` says at the time. */
function serveWorker(t: TestContext, served: () => ServedWorker) {
  const { emit } = Server.prototype;
  t.mock.method(Server.prototype, "emit", function (this: Server, event: string, ...given: unknown[]) {
    if (event === "request" && (given[0] as IncomingMessage).url === wallSnapshotWorkerPath && served() !== "unchanged") {
      const response = given[1] as ServerResponse;
      if (served() === "none") {
        response.writeHead(503).end();
        return true;
      }
      const { write } = response;
      response.write = ((body: Uint8Array, ...rest: unknown[]) => {
        const text = Buffer.from(body).toString();
        assert.ok(text.includes("<title>"));
        return Reflect.apply(write, response, [text.replace("<title>", "<meta name=changed-worker><title>"), ...rest]);
      }) as typeof write;
    }
    return Reflect.apply(emit, this, [event, ...given]);
  });
}

/**
 * Has the calendar opened as `open` does it, and waits for the end of its opening check with the server. The page's clock
 * stands still from before it opens, so that it never comes to another check: when the server stops, it cannot notice, and
 * it leaves only as the test has it leave.
 */
async function openToStay(wall: Page, now: () => number, open: () => Promise<unknown>) {
  await wall.clock.install();
  await wall.clock.pauseAt(now() + 1000);
  const openingCheck = wall.waitForResponse((response) => new URL(response.url()).pathname === "/wall/snapshot");
  await open();
  await (await openingCheck).finished();
  await storedSnapshot(wall, "calendar");
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
}

/** Presses the link to the lists, whose address is then answered with the disconnected calendar. */
async function openListsDisconnected(wall: Page) {
  assert.equal(new URL(wall.url()).pathname, wallCalendarPath);
  await wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Lists" }).click();
  await wall.waitForURL((url) => url.pathname === "/wall/lists");
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor();
  assert.equal(new URL(wall.url()).pathname, "/wall/lists");
}

// The worker claims no open page (#538), so the page that brings the first one is in no worker's charge.
test("a display that has just been paired, on the page that brings its first service worker, opens the disconnected calendar when the server stops answering and its next page is opened", { timeout: 60_000 }, async (t) => {
  let served: ServedWorker = "none";
  serveWorker(t, () => served);
  // The pairing page asks for the worker too, and gets none.
  const { wall, stopServer, now } = await pairedEditingWall(t);
  served = "unchanged";
  await openToStay(wall, now, () => wall.reload());
  assert.equal(await wall.evaluate(() => navigator.serviceWorker.controller), null);

  await stopServer();
  await openListsDisconnected(wall);
});

test("a service worker that changed on the server while a wall page is open answers the next page that is opened", { timeout: 60_000 }, async (t) => {
  let served: ServedWorker = "unchanged";
  serveWorker(t, () => served);
  const { wall: paired, origin, stopServer, now } = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(paired);
  await openToStay(wall, now, () => wall.goto(origin + wallCalendarPath));

  served = "changed";
  // The page stays open while the browser looks for a changed worker and puts it in place of the one before.
  await wall.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    Object.assign(globalThis, { registration, before: registration.active });
    await registration.update();
  });
  await wall.waitForFunction(() => {
    const { registration, before } = globalThis as unknown as { registration: ServiceWorkerRegistration; before: ServiceWorker };
    return registration.active !== before && registration.active?.state === "activated";
  });

  await stopServer();
  await openListsDisconnected(wall);
  assert.equal(await wall.locator("meta[name=changed-worker]").count(), 1);
});

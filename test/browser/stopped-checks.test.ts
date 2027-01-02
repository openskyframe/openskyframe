// A wall page whose checks with the server would have stopped (#556), in Firefox: another window holds the lock on what the
// display keeps, or the browser refuses the service worker. The page does not stand there as current, and comes back by itself.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Page } from "playwright-core";
import { stylesheetPath } from "../../src/stylesheet.ts";
import { withDatabase } from "../recorded-household.ts";
import { assertAuditedInEveryAppearance } from "./accessibility-audit.ts";
import { householdNow } from "./household-clock.ts";
import { firstCheck, pairedEditingWall, replaceWithNewPage } from "./support.ts";
import { assertKeyboardReachesEveryControl, assertPageStructure } from "./page-semantics.ts";
import { assertEveryControlIsTouchSized, assertReflows } from "./touch-target-walk.ts";

const snapshotKey = "openskyframe.disconnectedCalendar";
const month = "/wall/calendar?month=2027-06";
const eventId = "5d1c7a90-3b2e-4f68-8a47-0c9e1d2b3f64";

/** A wall display with a visit to the dentist on June 9, 2027, and what another wall display can make of its title. */
async function wallWithDentist(t: TestContext) {
  const household = await pairedEditingWall(t, { now: householdNow, hasTouch: true });
  const { dataDirectory, wall: paired, display, origin } = household;
  withDatabase(dataDirectory, (database) => {
    database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, 'timed', ?, ?, 'Dentist', '', '', 'America/Chicago')")
      .run(eventId, "2027-06-09T14:00:00.000Z", "2027-06-09T15:00:00.000Z");
  });
  const rename = (title: string) => withDatabase(dataDirectory, (database) => {
    database.prepare("UPDATE native_calendar_events SET title = ?, revision = ? WHERE id = ?").run(title, `named ${title}`, eventId);
  });
  // A page of the display on which no wall script runs.
  const other = await display.newPage();
  await other.goto(origin + stylesheetPath);
  return { ...household, wall: await replaceWithNewPage(paired), other, rename };
}

const event = (wall: Page, title: string) => wall.locator("main td").getByText(title, { exact: true });
const notShown = (wall: Page) => wall.getByRole("heading", { name: "Calendar not shown", exact: true });
const connectionLost = (wall: Page) => wall.getByRole("heading", { name: "Connection lost", exact: true });

/** The next check with the server, which the clock brings on, has been answered. */
async function nextCheck(wall: Page) {
  const checked = firstCheck(wall);
  await wall.clock.runFor(15_000);
  await (await checked).finished();
}

/** Has the wall display's browser refuse the service worker from now on, and forget the one it has: in this window, or in every one of `windows`. */
async function refuseServiceWorker(wall: Page, other: Page, windows: Pick<Page, "addInitScript"> = wall) {
  await wall.goto("about:blank");
  await other.evaluate(async () => {
    for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
  });
  await windows.addInitScript(() => {
    // The test's clock counts from before the page, and the page tells by this when it was asked for.
    const [now, opened] = [performance.now.bind(performance), performance.now()];
    performance.now = () => now() - opened;
    Object.defineProperty(navigator.serviceWorker, "register", { value: () => Promise.reject(new DOMException("made to refuse", "SecurityError")) });
  });
}

test("a month view whose lock another window takes after its first check says that its calendar is not shown, and shows a changed event by itself once the lock is free", { timeout: 90_000 }, async (t) => {
  const { wall, other, origin, rename } = await wallWithDentist(t);
  const checked = firstCheck(wall);
  await wall.goto(origin + month);
  await (await checked).finished();
  await event(wall, "Dentist").waitFor();
  await other.evaluate((key) => new Promise<void>((holds) => {
    void navigator.locks.request(key, () => {
      holds();
      return new Promise<void>((release) => { Object.assign(globalThis, { release }); });
    });
  }), snapshotKey);
  await nextCheck(wall);
  rename("Dentist, 4 pm");
  await wall.clock.runFor(100_000);
  assert.deepEqual([await event(wall, "Dentist").isVisible(), await notShown(wall).isVisible()], [true, false]);
  await wall.clock.runFor(25_000);
  await notShown(wall).waitFor();
  assert.equal(await event(wall, "Dentist").count(), 0);

  await other.evaluate(() => (globalThis as unknown as { release(): void }).release());
  // Just past the try a minute later: the server has 10 seconds by the same clock to answer it.
  await wall.clock.runFor(61_000);
  await event(wall, "Dentist, 4 pm").waitFor();
  assert.equal(await notShown(wall).count(), 0);
});

test("with its service worker refused a month view shows an event that was changed on the server, without a touch, and a page that loses the server says so in place of what it showed, until the server answers", { timeout: 150_000 }, async (t) => {
  const { admin, wall, other, origin, rename, stopServer, restartServer } = await wallWithDentist(t);
  // Without a wall PIN there is no layout editor at the wall display.
  await admin.goto(origin + "/admin");
  await admin.getByLabel("Wall PIN", { exact: true }).fill("86420975");
  await admin.getByRole("button", { name: "Set wall PIN" }).click();
  await admin.getByRole("status").filter({ hasText: "Wall PIN saved." }).waitFor();
  await refuseServiceWorker(wall, other);
  const begun = firstCheck(wall);
  await wall.goto(origin + month);
  await (await begun).finished();
  await event(wall, "Dentist").waitFor();
  rename("Dentist, 4 pm");
  await nextCheck(wall);
  await event(wall, "Dentist, 4 pm").waitFor();

  const details = new URL((await wall.getByRole("link", { name: "Dentist, 4 pm" }).first().getAttribute("href"))!, origin).href;
  // The frame's pages keep their bar of glass with the heading, and the navigation bar. The others are sheets, with nothing to press.
  for (const [address, shown, frame] of [
    [details, wall.getByRole("main").getByText("Dentist, 4 pm", { exact: true }), false],
    [origin + "/wall/lists", wall.getByRole("heading", { name: "Lists", exact: true }), true],
    [origin + "/wall/chores", wall.getByRole("heading", { name: "Chores", exact: true }), true],
    [origin + "/wall/meals", wall.getByRole("heading", { name: /^Meals/ }), true],
    [origin + "/wall/layout", wall.getByRole("button", { name: "Add widget to the right region" }), false],
  ] as const) {
    const checked = firstCheck(wall);
    await wall.goto(address);
    await (await checked).finished();
    await shown.waitFor();
    // What the page asks besides is answered too.
    await wall.waitForLoadState("networkidle");
    await stopServer();
    await wall.clock.runFor(16_000);
    await connectionLost(wall).waitFor();
    assert.equal(await wall.getByRole("main").getByRole("status").innerText(), "The local server is unreachable.", address);
    assert.deepEqual([wall.url(), await wall.title(), await shown.count()], [address, "Connection lost · OpenSkyframe", 0]);
    assert.equal(await wall.getByText("Dentist").filter({ visible: true }).count(), 0, address);
    assert.deepEqual(await wall.evaluate(() => [...document.querySelector("main")!.children].filter((part) => !part.matches(".brand")).map((part) => part.localName)),
      [frame ? "header" : "section"], address);
    const screen = `${address} with the connection lost`;
    await assertAuditedInEveryAppearance(wall, "a page with the connection lost", screen);
    await assertPageStructure(wall, screen);
    await assertReflows(wall, screen);
    if (frame) {
      await assertEveryControlIsTouchSized(wall, screen);
      await assertKeyboardReachesEveryControl(wall, screen);
    }
    await restartServer();
    await wall.clock.runFor(4_000);
    await shown.waitFor();
    assert.deepEqual([wall.url(), await connectionLost(wall).count()], [address, 0]);
  }

  const checked = firstCheck(wall);
  await wall.goto(origin + month);
  await (await checked).finished();
  await event(wall, "Dentist, 4 pm").waitFor();
  await stopServer();
  await wall.clock.runFor(16_000);
  await notShown(wall).waitFor();
  assert.equal(wall.url(), origin + month);
  await restartServer();
  await wall.clock.runFor(61_000);
  await event(wall, "Dentist, 4 pm").waitFor();
});

test("with its service worker refused and the server stopped a pressed link, and a closed event panel, leave the wall display on its page, which says that the server is unreachable and comes back by itself", { timeout: 150_000 }, async (t) => {
  const { wall, other, origin, stopServer, restartServer } = await wallWithDentist(t);
  await refuseServiceWorker(wall, other);
  const open = async (address: string) => {
    const checked = firstCheck(wall);
    await wall.goto(origin + address);
    await (await checked).finished();
    await wall.waitForLoadState("networkidle");
  };
  const link = (name: string) => wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name, exact: true });
  const status = wall.getByRole("main").getByRole("status");
  const unreachable = "The local server is unreachable.";
  const ring = (name: string) => link(name).evaluate((element) => [element.getAttribute("aria-busy"), getComputedStyle(element).outlineStyle]);

  // While the server is there a press opens the page, and is in the browser's history as any is. The link shows that it is tried.
  await open("/wall/lists");
  const held: (() => void)[] = [];
  await wall.route("**/wall/chores*", async (route) => {
    await new Promise<void>((resolve) => { held.push(resolve); });
    await route.continue();
  }, { times: 1 });
  await link("Chores").tap();
  await wall.waitForFunction(() => document.querySelector("a[aria-busy]") !== null);
  assert.deepEqual([await ring("Chores"), await ring("Calendar")], [["true", "dashed"], [null, "none"]]);
  held[0]();
  await wall.getByRole("heading", { name: "Chores", exact: true }).waitFor();
  await wall.goBack();
  await wall.getByRole("heading", { name: "Lists", exact: true }).waitFor();
  assert.equal(await wall.locator("a[aria-busy]").count(), 0, "the page that comes back shows nothing of the press");

  // "Connection lost" on the lists: what the ticket was found with.
  await open("/wall/lists");
  await stopServer();
  await wall.clock.runFor(16_000);
  await connectionLost(wall).waitFor();
  await wall.evaluate(() => {
    const told: string[] = [];
    Object.assign(globalThis, { told });
    new MutationObserver(() => told.push(document.querySelector("main [role=status]")!.textContent!)).observe(document.querySelector("main")!, { childList: true, subtree: true });
  });
  await link("Chores").tap();
  await wall.waitForFunction(() => (globalThis as unknown as { told: string[] }).told.length > 0);
  assert.deepEqual([await wall.evaluate(() => (globalThis as unknown as { told: string[] }).told), wall.url(), await ring("Chores")], [[unreachable], origin + "/wall/lists", [null, "none"]]);
  // The heading keeps its bar of glass.
  assert.deepEqual(await wall.evaluate(() => [...document.querySelector("main")!.children].map((part) => part.localName)), ["header"]);
  assert.notEqual(await wall.locator("main > header > div").evaluate((heading) => getComputedStyle(heading).backdropFilter), "none");
  await restartServer();
  await wall.clock.runFor(4_000);
  await wall.getByRole("heading", { name: "Lists", exact: true }).waitFor();

  // The month, which has not noticed the loss yet, and then the bar and the button of "Calendar not shown".
  await open(month);
  await event(wall, "Dentist").waitFor();
  await stopServer();
  await link("Chores").tap();
  await notShown(wall).waitFor();
  assert.deepEqual([await status.innerText(), await event(wall, "Dentist").count(), wall.url()], [unreachable, 0, origin + month]);
  for (const pressed of [link("Lists"), wall.getByRole("link", { name: "Open the calendar again", exact: true })]) {
    await pressed.tap();
    await wall.waitForFunction(() => document.querySelector("a[aria-busy]") === null);
    assert.deepEqual([await notShown(wall).count(), await status.innerText(), wall.url()], [1, unreachable, origin + month]);
  }
  await restartServer();
  // Just past the try a minute later: the server has 10 seconds by the same clock to answer it.
  await wall.clock.runFor(61_000);
  await event(wall, "Dentist").waitFor();

  // An edit form with something typed in it, closed with Escape, by a press outside it and with Cancel.
  const edit = new URL((await wall.getByRole("link", { name: "Dentist" }).first().getAttribute("href"))!, origin);
  await wall.goto(edit.href);
  const checked = firstCheck(wall);
  await wall.getByRole("link", { name: "Edit", exact: true }).tap();
  await (await checked).finished();
  await wall.waitForLoadState("networkidle");
  await wall.getByLabel("Title").fill("Dentist, 4 pm");
  const form = wall.url();
  await stopServer();
  const viewport = wall.viewportSize()!;
  for (const close of [
    () => wall.keyboard.press("Escape"),
    () => wall.touchscreen.tap(viewport.width - 8, viewport.height - 8),
    () => wall.getByRole("link", { name: "Cancel", exact: true }).tap(),
  ]) {
    await close();
    await wall.getByText("Calendar connection lost. Saving is unavailable.", { exact: true }).waitFor();
    await wall.waitForFunction(() => document.querySelector("a[aria-busy]") === null);
    assert.deepEqual([wall.url(), await wall.getByLabel("Title").inputValue(), await wall.getByLabel("Title").isVisible()], [form, "Dentist, 4 pm", true]);
  }
  await restartServer();
  await wall.keyboard.press("Escape");
  await event(wall, "Dentist").waitFor();
});

test("with its service worker refused and the server stopped an event form opened from the week says as it is closed that the connection is lost, and has what was typed again once the server is back", { timeout: 120_000 }, async (t) => {
  const { wall, other, origin, stopServer, restartServer } = await wallWithDentist(t);
  await refuseServiceWorker(wall, other);
  const week = "/wall/calendar?view=week&date=2027-06-09";
  const viewport = wall.viewportSize()!;
  const typed = "Dentist, 4 pm";
  const title = wall.getByLabel("Title");
  for (const [what, close] of Object.entries({
    Escape: () => wall.keyboard.press("Escape"),
    "a press outside": () => wall.touchscreen.tap(viewport.width - 8, viewport.height - 8),
    Cancel: () => wall.getByRole("link", { name: "Cancel", exact: true }).tap(),
  })) {
    await wall.goto(origin + week);
    await wall.locator("main").getByRole("link", { name: /Dentist/ }).first().tap();
    const checked = firstCheck(wall);
    await wall.getByRole("link", { name: "Edit", exact: true }).tap();
    await (await checked).finished();
    await wall.waitForLoadState("networkidle");
    assert.equal(new URL(wall.url()).searchParams.get("view"), "week", "the form was opened from the week");
    assert.equal(await title.inputValue(), "Dentist", what);
    await title.fill(typed);

    await stopServer();
    await close();
    await connectionLost(wall).waitFor();
    assert.equal(await wall.getByRole("main").getByRole("status").innerText(), "The local server is unreachable.", what);
    assert.equal(await title.count(), 0, what);

    await restartServer();
    await wall.clock.runFor(4_000);
    await wall.getByText("What you typed before is back.").waitFor();
    assert.deepEqual([await title.inputValue(), await title.isVisible()], [typed, true], what);
    // With the server there Cancel discards it, so that the next round begins with the event as it is.
    await wall.getByRole("link", { name: "Cancel", exact: true }).tap();
    await wall.waitForURL(origin + week);
  }
});

test("with its service worker refused View calendar in another tab opens another tab, with the server there or stopped, and the form keeps what was typed; each press that gets no answer is told", { timeout: 120_000 }, async (t) => {
  const { wall, other, display, origin, rename, stopServer } = await wallWithDentist(t);
  await refuseServiceWorker(wall, other, display);
  const checked = firstCheck(wall);
  await wall.goto(origin + month);
  await (await checked).finished();
  await wall.locator("main").getByRole("link", { name: "Dentist" }).first().tap();
  const formChecked = firstCheck(wall);
  await wall.getByRole("link", { name: "Edit", exact: true }).tap();
  await (await formChecked).finished();
  await wall.waitForLoadState("networkidle");
  const title = wall.getByLabel("Title");
  await title.fill("Typed");
  const form = wall.url();
  rename("Dentist, 4 pm");
  await nextCheck(wall);
  await wall.getByText("Another wall display changed this event.", { exact: true }).waitFor();
  const stays = async (when: string) => assert.deepEqual([wall.url(), await title.inputValue(), await title.isVisible(), await wall.locator("a[aria-busy]").count()],
    [form, "Typed", true, 0], when);
  const openOther = async () => {
    const opened = display.waitForEvent("page");
    await wall.getByRole("link", { name: "View calendar in another tab", exact: true }).tap();
    return opened;
  };

  const calendar = await openOther();
  await calendar.waitForURL(origin + month);
  await event(calendar, "Dentist, 4 pm").waitFor();
  await stays("with the server there");
  await calendar.close();

  await stopServer();
  await (await openOther()).close();
  await stays("with the server stopped");

  // The line has the same words after each try, and is put there anew for a screen reader.
  await wall.evaluate(() => {
    const told: string[] = [];
    Object.assign(globalThis, { told });
    const status = document.querySelector("main [role=status]")!;
    new MutationObserver(() => told.push(status.querySelector("span")!.textContent!)).observe(status, { childList: true, characterData: true, subtree: true });
  });
  for (let tries = 1; tries <= 2; tries++) {
    await wall.keyboard.press("Escape");
    await wall.waitForFunction((count) => (globalThis as unknown as { told: string[] }).told.length === count, tries);
    await stays(`after try ${tries}`);
  }
  assert.deepEqual(await wall.evaluate(() => (globalThis as unknown as { told: string[] }).told), Array(2).fill("Calendar connection lost. Saving is unavailable."));
});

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
  const household = await pairedEditingWall(t, { now: householdNow });
  const { dataDirectory, wall: paired, display, origin } = household;
  withDatabase(dataDirectory, (database) => {
    database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, 'timed', ?, ?, 'Dentist', '', '', 'America/Chicago')")
      .run(eventId, "2027-06-09T14:00:00.000Z", "2027-06-09T15:00:00.000Z");
  });
  const rename = (title: string) => withDatabase(dataDirectory, (database) => {
    database.prepare("UPDATE native_calendar_events SET title = ? WHERE id = ?").run(title, eventId);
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
  await wall.goto("about:blank");
  await other.evaluate(async () => {
    for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
  });
  await wall.addInitScript(() => {
    // The test's clock counts from before the page, and the page tells by this when it was asked for.
    const [now, opened] = [performance.now.bind(performance), performance.now()];
    performance.now = () => now() - opened;
    Object.defineProperty(navigator.serviceWorker, "register", { value: () => Promise.reject(new DOMException("made to refuse", "SecurityError")) });
  });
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
    await assertAuditedInEveryAppearance(wall, "a page with the connection lost");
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

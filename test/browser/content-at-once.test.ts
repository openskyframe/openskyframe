// A page that opens shows its content with the first thing it paints, in Firefox (#466): an event page has nothing to
// paint before its stylesheet is there, and an event form and a calendar view do not wait for the browser to grant the
// lock on what the display keeps, unless the display was disconnected.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { stylesheetPath } from "../../src/stylesheet.ts";
import { withDatabase } from "../recorded-household.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

const snapshotKey = "openskyframe.disconnectedCalendar";
const month = "/wall/calendar?month=2027-06";
const eventId = "5d1c7a90-3b2e-4f68-8a47-0c9e1d2b3f64";
const storeDentist = (dataDirectory: string) => withDatabase(dataDirectory, (database) => {
  database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, 'timed', ?, ?, 'Dentist', '', '', 'America/Chicago')")
    .run(eventId, "2027-06-09T14:00:00.000Z", "2027-06-09T15:00:00.000Z");
});

/** The addresses of the event's pages, as the links that lead to them have them. */
async function addressesOf(wall: Page, origin: string) {
  const hrefs = async (names: Record<string, string>) => {
    const found: Record<string, string> = {};
    for (const [page, name] of Object.entries(names)) {
      found[page] = new URL((await wall.getByRole("link", { name, exact: name !== "Dentist" }).first().getAttribute("href"))!, origin).href;
    }
    return found;
  };
  await wall.goto(origin + month);
  const onCalendar = await hrefs({ "the add form": "Add event", "the event's details": "Dentist" });
  await wall.goto(onCalendar["the event's details"]);
  return { ...onCalendar, ...await hrefs({ "the edit form": "Edit", "the delete confirmation": "Delete" }) };
}

/** Has another page of the display hold the lock on what it keeps, which can mark the display disconnected first. */
const holdLock = (other: Page, disconnected = false) => other.evaluate(({ key, disconnected }) => new Promise<void>((holds) => {
  if (disconnected) localStorage.setItem(`${key}.disconnected`, String(Date.now()));
  void navigator.locks.request(key, () => {
    holds();
    return new Promise<void>((release) => { Object.assign(globalThis, { release }); });
  });
}), { key: snapshotKey, disconnected });
const letGoOfLock = (other: Page) => other.evaluate(() => (globalThis as unknown as { release(): void }).release());

/** What is on screen of a page: its form or, on a calendar view, the event in its month. */
const contentOf = (wall: Page, page: string) => page.includes("calendar") ? wall.locator("main td").getByText("Dentist") : wall.locator("form[data-event-mutation]");

test("an event page has no body while its stylesheet has not arrived, and shows its content once it has", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t);
  storeDentist(dataDirectory);
  const wall = await replaceWithNewPage(paired);
  const addresses = await addressesOf(wall, origin);
  assert.equal(Object.keys(addresses).length, 4);
  for (const [page, address] of Object.entries(addresses)) {
    await wall.goto("about:blank");
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const asked = wall.waitForRequest((request) => new URL(request.url()).pathname === stylesheetPath);
    await wall.route(`**${stylesheetPath}`, async (route) => {
      await held;
      await route.continue();
    });
    const arrived = wall.waitForResponse(address).then((response) => response.finished());
    await wall.goto(address, { waitUntil: "commit" });
    await Promise.all([asked, arrived]);
    // Long enough for the browser to read on, were there nothing to wait for.
    await wall.waitForTimeout(500);
    assert.deepEqual(await wall.evaluate(() => [document.head !== null, document.body === null]), [true, true], page);
    release();
    await wall.getByRole("dialog").waitFor();
    await wall.unroute(`**${stylesheetPath}`);
  }
});

test("an event form and a calendar view show their content while another window of the display holds the lock on what it keeps, and on a display that was disconnected only once that is let go", { timeout: 90_000 }, async (t) => {
  const { wall: paired, origin, display, dataDirectory } = await pairedEditingWall(t);
  storeDentist(dataDirectory);
  const wall = await replaceWithNewPage(paired);
  const { "the event's details": _, ...forms } = await addressesOf(wall, origin);
  // A page of the display on which no wall script runs.
  const other = await display.newPage();
  await other.goto(origin + stylesheetPath);
  for (const disconnected of [false, true]) {
    for (const [page, address] of Object.entries({ ...forms, "the calendar": origin + month })) {
      const which = `${page}, ${disconnected ? "" : "not "}disconnected`;
      await wall.goto("about:blank");
      await holdLock(other, disconnected);
      await wall.goto(address);
      const content = contentOf(wall, page);
      if (disconnected) {
        await wall.waitForTimeout(300);
        assert.equal(await content.isVisible(), false, which);
      } else assert.equal(await content.isVisible(), true, which);
      await letGoOfLock(other);
      await content.waitFor();
      assert.equal(await other.evaluate((key) => localStorage.getItem(`${key}.disconnected`), snapshotKey), null, which);
    }
  }
});

test("a month on screen whose lock another window never lets go of says after two minutes that the calendar is not shown, and shows it again by itself once the lock is free", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin, display, dataDirectory } = await pairedEditingWall(t);
  storeDentist(dataDirectory);
  const wall = await replaceWithNewPage(paired);
  const other = await display.newPage();
  await other.goto(origin + stylesheetPath);
  await holdLock(other);
  await wall.clock.install();
  await wall.goto(origin + month);
  const dentist = contentOf(wall, "the calendar");
  const notShown = wall.getByRole("heading", { name: "Calendar not shown", exact: true });
  await wall.clock.runFor(100_000);
  assert.deepEqual([await dentist.isVisible(), await notShown.isVisible()], [true, false]);
  await wall.clock.runFor(30_000);
  await notShown.waitFor();
  assert.equal(await dentist.count(), 0);
  await letGoOfLock(other);
  // Just past the try a minute later: the server has 10 seconds by the same clock to answer it.
  await wall.clock.runFor(51_000);
  await dentist.waitFor();
  assert.equal(await notShown.count(), 0);
});

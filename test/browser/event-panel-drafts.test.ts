// What the panel an event is added or edited in keeps of an unfinished event (#353), in Firefox: as it is closed, as the
// server is lost and as the event changes elsewhere, and when it is gone. The panel itself is in event-panel.test.ts.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Page } from "playwright-core";
import { addEvent, calendarShown, dialog, june, keepTyped, openAdd, storedDrafts, wallScreen } from "./event-panel-steps.ts";
import { pairedEditingWall, replaceWithNewPage, tabTo } from "./support.ts";

async function openEdit(wall: Page, title: string) {
  await wall.getByRole("link", { name: title }).click();
  await wall.getByRole("link", { name: "Edit", exact: true }).click();
  await wall.getByLabel("Title").waitFor();
}

test("Escape or a press outside the panel closes it and keeps what was typed, a press that began or ended in it does not close it, and Cancel discards it", { timeout: 90_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t, { viewport: wallScreen });
  const wall = await replaceWithNewPage(paired, origin + june);
  const title = wall.getByLabel("Title");
  await openAdd(wall);
  await title.fill("Swim class");
  await wall.getByLabel("Event type").selectOption("all-day");
  await wall.getByLabel("Repeats").selectOption("weekly");
  await wall.keyboard.press("Escape");
  await calendarShown(wall);
  assert.equal(wall.url(), origin + june);

  await openAdd(wall);
  assert.equal(await title.inputValue(), "Swim class");
  assert.equal(await wall.getByLabel("Event type").inputValue(), "all-day");
  // The fields that belong to what was chosen are there with it.
  await wall.getByLabel("First day", { exact: true }).waitFor();
  await wall.locator('select[name="ends"]').waitFor();
  const box = await wall.getByRole("heading", { name: "Add event" }).boundingBox();
  assert.ok(box);
  const heading: [number, number] = [box.x + 20, box.y + box.height / 2];
  const beside: [number, number] = [40, 500];
  for (const [from, to] of [[heading, beside], [beside, heading]]) {
    await wall.mouse.move(...from);
    await wall.mouse.down();
    await wall.mouse.move(...to);
    await wall.mouse.up();
    await wall.waitForTimeout(500);
    assert.ok(await title.isVisible(), `a press from ${from} to ${to}`);
  }
  await title.fill("Swim class at the lake");
  await wall.mouse.click(40, 500);
  await calendarShown(wall);

  await openAdd(wall);
  assert.equal(await title.inputValue(), "Swim class at the lake");
  await wall.getByRole("link", { name: "Cancel" }).click();
  await calendarShown(wall);
  await openAdd(wall);
  assert.equal(await title.inputValue(), "");
  // Nothing was typed, and nothing is kept.
  await wall.keyboard.press("Escape");
  await calendarShown(wall);
  assert.equal(await storedDrafts(wall), null);
});

test("what was typed for one date is there again for another, says so and is saved on the date the panel was opened for now, and typing survives a reload", { timeout: 90_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t, { viewport: wallScreen });
  const wall = await replaceWithNewPage(paired, origin + "/wall/calendar?view=day&date=2027-06-09");
  const restored = wall.getByRole("status").filter({ hasText: "What you typed before is back. Cancel discards it." });
  await openAdd(wall);
  assert.equal(await restored.count(), 0);
  await wall.getByLabel("Title").fill("Dentist");
  await wall.reload();
  await wall.getByLabel("Title").waitFor();
  assert.equal(await wall.getByLabel("Title").inputValue(), "Dentist");
  await wall.keyboard.press("Escape");
  await calendarShown(wall);

  await wall.goto(origin + "/wall/calendar?view=day&date=2027-06-20");
  await openAdd(wall);
  assert.equal(await wall.getByLabel("Title").inputValue(), "Dentist");
  await restored.waitFor();
  assert.equal(await dialog(wall, "Add event").evaluate((panel) => document.getElementById(panel.getAttribute("aria-describedby")!)?.textContent),
    "What you typed before is back. Cancel discards it.");
  assert.match(await wall.getByLabel("Start", { exact: true }).inputValue(), /^2027-06-20T/);
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  assert.equal(await storedDrafts(wall), null);
  await wall.goto(origin + "/wall/calendar?view=day&date=2027-06-09");
  await calendarShown(wall);
  assert.equal(await wall.getByRole("link", { name: "Dentist" }).count(), 0);
  await wall.goto(origin + "/wall/calendar?view=day&date=2027-06-20");
  await wall.getByRole("link", { name: "Dentist" }).waitFor();
});

test("an event typed for a day of another month is there again as it was typed when the panel is opened from that month, and is saved on its day", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t, { viewport: wallScreen });
  const wall = await replaceWithNewPage(paired, origin + june);
  await openAdd(wall);
  await wall.getByLabel("Title").fill("Dentist");
  await wall.getByLabel("Start", { exact: true }).fill("2027-07-15T14:30");
  await wall.getByLabel("End", { exact: true }).fill("2027-07-15T15:00");
  await wall.mouse.click(40, 500);
  await calendarShown(wall);
  await wall.goto(origin + "/wall/calendar?month=2027-07");
  await openAdd(wall);
  await wall.getByRole("status").filter({ hasText: "What you typed before is back. Cancel discards it." }).waitFor();
  assert.equal(await wall.getByLabel("Start", { exact: true }).inputValue(), "2027-07-15T14:30");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  await wall.goto(origin + "/wall/calendar?view=day&date=2027-07-15");
  await openEdit(wall, "Dentist");
  assert.equal(await wall.getByLabel("Start", { exact: true }).inputValue(), "2027-07-15T14:30");
});

test("the day typed for an all-day event stays through a panel that is opened for that very day, and the event is saved on it", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t, { viewport: wallScreen });
  const wall = await replaceWithNewPage(paired, origin + june);
  const firstDay = wall.getByLabel("First day", { exact: true });
  await openAdd(wall);
  await wall.getByLabel("Event type").selectOption("all-day");
  await firstDay.fill("2027-07-15");
  await wall.getByLabel("Last day", { exact: true }).fill("2027-07-15");
  await keepTyped(wall, "Swimming gala");
  for (const view of ["view=day&date=2027-07-15", "month=2027-07"]) {
    await wall.goto(`${origin}/wall/calendar?${view}`);
    await openAdd(wall);
    assert.equal(await firstDay.inputValue(), "2027-07-15", view);
    if (view !== "month=2027-07") await keepTyped(wall, "Swimming gala");
  }
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  for (const [day, events] of [["2027-07-01", 0], ["2027-07-15", 1]] as const) {
    await wall.goto(`${origin}/wall/calendar?view=day&date=${day}`);
    await calendarShown(wall);
    assert.equal(await wall.getByRole("link", { name: "Swimming gala" }).count(), events, day);
  }
});

test("a draft is gone once its event is saved, deleted or may not be shown any more", { timeout: 90_000 }, async (t) => {
  const { admin, wall: paired, origin } = await pairedEditingWall(t, { viewport: wallScreen });
  const wall = await replaceWithNewPage(paired, origin + june);
  await addEvent(wall, "Dentist", "2027-06-09");
  await addEvent(wall, "Optician", "2027-06-16");
  await openAdd(wall);
  await keepTyped(wall, "Swim class");
  await openAdd(wall);
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  assert.equal(await storedDrafts(wall), null, "saved");

  await openEdit(wall, "Dentist");
  await keepTyped(wall, "Typed");
  await wall.getByRole("link", { name: "Dentist" }).click();
  await wall.getByRole("link", { name: "Delete", exact: true }).click();
  await wall.getByRole("button", { name: "Delete event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event deleted." }).waitFor();
  assert.equal(await storedDrafts(wall), null, "deleted");

  await openEdit(wall, "Optician");
  await keepTyped(wall, "Typed");
  await openEdit(wall, "Optician");
  await admin.getByLabel("Calendar visibility").selectOption("busy-only");
  await admin.getByRole("button", { name: "Save calendar settings" }).click();
  await calendarShown(wall);
  await wall.waitForFunction(() => sessionStorage.getItem("openskyframe.wall.eventDrafts") === null, undefined, { timeout: 5_000 });
});

/**
 * Has an event form's page hear only `delay` milliseconds later what another window changed in the display's storage. At
 * each clearing it hears of, the page notes whether the last calendar it kept itself was asked for after that clearing:
 * "newer", or "older" once one was not.
 */
function watchStorageMessages(delay: number) {
  if (!location.pathname.startsWith("/wall/events")) return;
  const snapshotKey = "openskyframe.disconnectedCalendar";
  let ownRequestedAt = 0;
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    setItem.call(this, key, value);
    if (key === snapshotKey) ownRequestedAt = JSON.parse(value).requestedAt;
  };
  const listen = window.addEventListener.bind(window) as (type: string, listener: (event: Event) => void, options?: unknown) => void;
  let heldBack = 0;
  window.addEventListener = ((type: string, listener: (event: Event) => void, options?: unknown) => {
    const hear = (event: Event) => {
      const noted = document.documentElement.dataset;
      if ((event as StorageEvent).key === snapshotKey + ".invalidatedAt" && noted.keptCalendar !== "older") {
        noted.keptCalendar = ownRequestedAt > Number(localStorage.getItem(snapshotKey + ".invalidatedAt")) ? "newer" : "older";
      }
      listener(event);
    };
    listen(type, type !== "storage" ? listener : delay === 0 ? hear : (event) => setTimeout(() => {
      document.documentElement.dataset.messagesHeldBack = String(++heldBack);
      hear(event);
    }, delay), options);
  }) as typeof window.addEventListener;
}

/** A panel over the month as the server is lost and comes back, with another window of the display open beside it. */
async function keptThroughOutage(t: TestContext, heldBackBy = 0) {
  const household = await pairedEditingWall(t, { viewport: wallScreen });
  await household.wall.context().addInitScript(watchStorageMessages, heldBackBy);
  const wall = await replaceWithNewPage(household.wall, household.origin + june);
  await calendarShown(wall);
  await openAdd(wall);
  await wall.getByLabel("Title").fill("Kept in the month");
  // Another window of this display shows the calendar. As the server is back it clears what is kept, and the calendar
  // behind the panel is drawn again from the panel's own next reply, unless the panel's last one is newer.
  const other = await wall.context().newPage();
  await other.goto(household.origin + june);
  await calendarShown(other);
  await wall.locator("[data-calendar-behind] table").evaluate((table) => table.setAttribute("data-from-before", ""));
  await household.stopServer();
  await wall.getByText("Calendar connection lost. Saving is unavailable.").waitFor({ timeout: 25_000 });
  await other.waitForURL(/disconnected=1/, { timeout: 25_000 });
  assert.equal(await wall.getByLabel("Title").inputValue(), "Kept in the month");
  assert.match(await wall.locator("[data-calendar-behind]").textContent() ?? "", /June 2027/);
  assert.equal(await wall.getByRole("button", { name: "Save event" }).isDisabled(), true);
  await household.restartServer();
  await wall.waitForFunction(() => !document.querySelector<HTMLButtonElement>(".panel-fields + button")?.disabled, undefined, { timeout: 25_000 });
  await calendarShown(other);
  // A calendar that the panel asked for after that clearing is right, and may stay as it is.
  await wall.locator("[data-calendar-behind] table:not([data-from-before]), [data-kept-calendar=newer] [data-calendar-behind] table").waitFor({ timeout: 25_000 });
  if (heldBackBy > 0) assert.ok(await wall.evaluate(() => Number(document.documentElement.dataset.messagesHeldBack)) > 0);
  await other.close();
  // The same panel with its draft, over one calendar, and no calendar in the panel's place.
  assert.equal(await dialog(wall, "Add event").isVisible(), true);
  assert.equal(await wall.getByLabel("Title").inputValue(), "Kept in the month");
  assert.deepEqual(await wall.evaluate(() => {
    const count = (selector: string) => document.querySelectorAll(selector).length;
    const behind = document.querySelector("[data-calendar-behind]")!;
    return {
      panels: count("main > section"), behind: count("[data-calendar-behind]"), live: count("[data-paired-calendar]"),
      grids: count("[data-calendar-behind] table"), all: count("table"), inert: behind.closest("[inert]") !== null,
      month: behind.textContent!.match(/June 2027/g)?.length,
    };
  }), { panels: 1, behind: 1, live: 0, grids: 1, all: 1, inert: true, month: 1 });
  return { household, wall };
}

test("a panel that is open as the server is lost keeps its draft and its calendar, and from a week view the draft is there again once the server is", { timeout: 120_000 }, async (t) => {
  const { household, wall } = await keptThroughOutage(t);
  await tabTo(wall, wall.getByRole("button", { name: "Save event" }));
  await wall.keyboard.press("Enter");
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();

  const week = await replaceWithNewPage(wall, household.origin + "/wall/calendar?view=week&date=2027-06-09");
  await calendarShown(week);
  await openAdd(week);
  await week.getByLabel("Title").fill("Kept from the week");
  await household.stopServer();
  await week.waitForURL(/disconnected=1/, { timeout: 25_000 });
  await household.restartServer();
  await calendarShown(week);
  await openAdd(week);
  assert.equal(await week.getByLabel("Title").inputValue(), "Kept from the week");
});

// Each with a server and a browser of its own, at once: both mostly wait for the server to be missed and found again.
test("a panel that hears 300 ms or 2.5 seconds late that another window cleared the calendar keeps its draft, and a calendar older than that is drawn again", { timeout: 120_000 }, async (t) => {
  await Promise.all([300, 2500].map((heldBackBy) => keptThroughOutage(t, heldBackBy)));
});

test("a draft of an event that another wall display changes while the panel is closed is there again, and is not saved over that change before it was reviewed", { timeout: 90_000 }, async (t) => {
  const { wall: paired, origin, pairAnotherWall } = await pairedEditingWall(t, { viewport: wallScreen });
  const wall = await replaceWithNewPage(paired, origin + june);
  await calendarShown(wall);
  await addEvent(wall, "Dentist", "2027-06-09");
  await openEdit(wall, "Dentist");
  await wall.getByLabel("Title").fill("Dentist, moved");
  await wall.keyboard.press("Escape");
  await calendarShown(wall);

  const other = await replaceWithNewPage(await pairAnotherWall(), origin + june);
  await openEdit(other, "Dentist");
  await other.getByLabel("Location").fill("Main Street");
  await other.getByRole("button", { name: "Save event" }).click();
  await other.getByRole("status").filter({ hasText: "Event saved." }).waitFor();

  await openEdit(wall, "Dentist");
  assert.equal(await wall.getByLabel("Title").inputValue(), "Dentist, moved");
  await wall.locator(".panel-fields + button").click();
  await wall.getByText(/Another wall display changed this event\. Review the current event/).waitFor();
  await wall.getByText("Location: Main Street", { exact: true }).waitFor();
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  await wall.getByRole("link", { name: "Dentist, moved" }).waitFor();
});

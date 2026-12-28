import assert from "node:assert/strict";
import { test } from "node:test";
import type { Locator, Page } from "playwright-core";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

const june = "/wall/calendar?month=2027-06";

/** Adds the event from a new page that replaces the live month view given, and returns that page (see replaceWithNewPage). */
async function addTimedEvent(paired: Page, origin: string, title: string, start: string, end: string, timezone: string) {
  const wall = await replaceWithNewPage(paired, origin + june);
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").fill(title);
  await wall.getByLabel("Start", { exact: true }).fill(start);
  await wall.getByLabel("End", { exact: true }).fill(end);
  await wall.getByLabel("Event timezone").selectOption(timezone);
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  return wall;
}

function dayCell(page: Page, date: string) {
  return page.getByRole("cell").filter({ has: page.locator(`time.day-number[datetime="${date}"]`) });
}

test("a wall display edits an existing timed event, keeps the draft on invalid input, and switches it to all day", { timeout: 90_000 }, async (t) => {
  const { wall: paired, origin, display, restartServer } = await pairedEditingWall(t);
  const wall = await addTimedEvent(paired, origin, "Dentist", "2027-06-05T21:30", "2027-06-05T22:15", "America/New_York");
  const saved = wall.getByRole("status").filter({ hasText: "Event saved." });
  const title = wall.getByLabel("Title");
  const start = wall.getByLabel("Start", { exact: true });
  const end = wall.getByLabel("End", { exact: true });
  const save = wall.getByRole("button", { name: "Save event" });

  await dayCell(wall, "2027-06-05").getByRole("link", { name: "Dentist" }).click();
  await wall.getByRole("heading", { name: "Dentist" }).waitFor();
  await wall.getByText("Event timezone: America/New_York", { exact: true }).waitFor();
  await wall.getByRole("link", { name: "Edit", exact: true }).click();
  await wall.getByRole("heading", { name: "Edit event" }).waitFor();
  assert.equal(await title.inputValue(), "Dentist");
  assert.equal(await wall.getByLabel("Event type").inputValue(), "timed");
  assert.equal(await start.inputValue(), "2027-06-05T21:30");
  assert.equal(await end.inputValue(), "2027-06-05T22:15");
  assert.equal(await wall.getByLabel("Event timezone").inputValue(), "America/New_York");

  // An end before the start is explained on the form, and nothing is saved.
  await title.fill("Dentist checkup");
  await start.fill("2027-06-11T00:30");
  await end.fill("2027-06-10T23:00");
  await save.click();
  await wall.getByRole("alert").filter({ hasText: "The end must be after the start." }).waitFor();
  assert.equal(await wall.getByRole("heading", { name: "Edit event" }).count(), 1);
  assert.equal(await title.inputValue(), "Dentist checkup");
  assert.equal(await start.inputValue(), "2027-06-11T00:30");
  assert.equal(await end.inputValue(), "2027-06-10T23:00");
  assert.equal(await save.isEnabled(), true);
  const calendar = await display.newPage();
  await calendar.goto(origin + june);
  const unchanged = dayCell(calendar, "2027-06-05");
  await unchanged.getByRole("link", { name: /^Dentist, / }).waitFor();
  assert.equal(await unchanged.getByText("8:30 PM", { exact: true }).getAttribute("datetime"), "2027-06-06T01:30:00.000Z");
  assert.equal(await calendar.getByText("Dentist checkup", { exact: true }).count(), 0);
  await calendar.close();

  // 12:30 AM on June 11 in New York is 11:30 PM on June 10 in the household timezone, America/Chicago.
  await end.fill("2027-06-11T00:55");
  await save.click();
  await saved.waitFor();
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();
  const moved = dayCell(wall, "2027-06-10");
  await moved.getByRole("link", { name: "Dentist checkup" }).waitFor();
  assert.equal(await moved.getByText("11:30 PM", { exact: true }).getAttribute("datetime"), "2027-06-11T04:30:00.000Z");
  assert.equal(await wall.getByRole("link", { name: /Dentist/ }).count(), 1);
  assert.equal(await dayCell(wall, "2027-06-05").getByRole("listitem").count(), 0);

  // The month shows when it starts; its details, when it ends too.
  await moved.getByRole("link", { name: "Dentist checkup" }).click();
  await wall.getByText(/^Jun 10, 2027, 11:30\s–\s11:55\sPM \(America\/Chicago\)$/).waitFor();
  await wall.getByRole("link", { name: "Edit", exact: true }).click();
  await wall.getByLabel("Event type").selectOption("all-day");
  assert.equal(await start.isVisible(), false);
  await wall.getByLabel("First day", { exact: true }).fill("2027-06-20");
  await wall.getByLabel("Last day", { exact: true }).fill("2027-06-20");
  await save.click();
  await saved.waitFor();
  const allDay = dayCell(wall, "2027-06-20");
  await allDay.getByRole("link", { name: "Dentist checkup" }).waitFor();
  await allDay.getByText("All day", { exact: true }).waitFor();
  assert.equal(await allDay.locator("time[datetime]:not(.day-number)").count(), 0);
  assert.equal(await wall.getByRole("link", { name: /Dentist/ }).count(), 1);
  assert.equal(await dayCell(wall, "2027-06-10").getByRole("listitem").count(), 0);

  await restartServer();
  const reopened = await replaceWithNewPage(wall, origin + june);
  const stillAllDay = dayCell(reopened, "2027-06-20");
  await stillAllDay.getByRole("link", { name: "Dentist checkup" }).waitFor();
  await stillAllDay.getByText("All day", { exact: true }).waitFor();
  assert.equal(await reopened.getByRole("link", { name: /Dentist/ }).count(), 1);
});

test("a save sent after a second wall display changed the event shows the current event and the message of the stale change reply, keeps the draft, and the next press saves", { timeout: 90_000 }, async (t) => {
  const { wall: paired, origin, pairAnotherWall } = await pairedEditingWall(t);
  const wall = await addTimedEvent(paired, origin, "Dentist", "2027-06-05T09:00", "2027-06-05T10:00", "America/Chicago");
  await dayCell(wall, "2027-06-05").getByRole("link", { name: "Dentist" }).click();
  await wall.getByRole("link", { name: "Edit", exact: true }).click();
  await wall.getByRole("heading", { name: "Edit event" }).waitFor();
  // The form's button, whatever it reads: once a snapshot reply says the event changed it reads "Review current event".
  const save = wall.locator("form[data-event-mutation] button[type=submit]");
  await save.waitFor();
  const title = wall.getByLabel("Title");
  const notes = wall.getByLabel("Notes");
  await title.fill("Dentist, moved");
  await notes.fill("Bring the referral");
  const panel = wall.locator("[data-reviewed-event]");
  assert.equal(await panel.isVisible(), false);
  assert.equal(await wall.getByRole("heading", { name: "Current event" }).count(), 0);
  const heldRevision = await wall.locator("input[name=revision]").inputValue();

  // A second wall display gives the event a location.
  const other = await replaceWithNewPage(await pairAnotherWall(), origin + june);
  await dayCell(other, "2027-06-05").getByRole("link", { name: "Dentist" }).click();
  await other.getByRole("link", { name: "Edit", exact: true }).click();
  await other.getByLabel("Location").fill("Main Street");
  await other.getByRole("button", { name: "Save event" }).click();
  await other.getByRole("status").filter({ hasText: "Event saved." }).waitFor();

  // The first saves its draft. The wall display's script sends it, and the server answers with a change reply.
  const answered = wall.waitForResponse((response) => response.request().method() === "POST");
  await save.click();
  const reply = await answered;
  assert.equal(reply.request().headers().accept, "application/json");
  assert.equal(reply.status(), 409);
  assert.match(reply.headers()["content-type"], /^application\/json\b/);
  const stale = await reply.json();
  const message = "Another wall display changed this event. Review the current event before saving your changes.";
  assert.deepEqual(Object.keys(stale), ["outcome", "message", "messageAfterLostAnswer", "currentEventHtml", "revision"]);
  assert.equal(stale.outcome, "stale");
  assert.equal(stale.message, message);
  assert.notEqual(stale.revision, heldRevision);

  // The message and the current-event panel are shown, the panel filled from the reply, and the draft is as typed.
  await wall.getByRole("alert").filter({ hasText: message }).waitFor();
  await panel.getByRole("heading", { name: "Current event" }).waitFor();
  assert.equal(await panel.isVisible(), true);
  await panel.getByText("Dentist", { exact: true }).waitFor();
  await panel.getByText("Location: Main Street", { exact: true }).waitFor();
  assert.equal(await panel.evaluate((element, html) => {
    const sent = document.createElement("div");
    sent.innerHTML = html;
    return element.innerHTML === sent.innerHTML;
  }, stale.currentEventHtml), true, "The panel does not hold the reply's current event");
  assert.equal(await wall.getByRole("heading", { name: "Edit event" }).count(), 1);
  assert.equal(await title.isVisible(), true);
  assert.equal(await title.inputValue(), "Dentist, moved");
  assert.equal(await notes.inputValue(), "Bring the referral");
  assert.equal(await wall.getByLabel("Location").inputValue(), "");
  assert.equal(await wall.locator("input[name=revision]").inputValue(), stale.revision);

  // The next press carries the reply's revision, and the draft is saved.
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  await dayCell(wall, "2027-06-05").getByRole("link", { name: "Dentist, moved" }).waitFor();
});

test("a wall display opens, edits, saves, and deletes a native event using only the keyboard", { timeout: 90_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t);
  const saved = await addTimedEvent(paired, origin, "Swim lesson", "2027-06-08T16:00", "2027-06-08T17:00", "America/Chicago");
  const wall = await replaceWithNewPage(saved, origin + june);

  // Every step below moves focus with Tab and acts with key presses. No pointer or scripted focus is used.
  async function tabTo(target: Locator) {
    await target.waitFor();
    // An event that was just changed has focus on the calendar.
    if (await target.evaluate((element) => element === document.activeElement)) return;
    for (let presses = 0; presses < 40; presses++) {
      await wall.keyboard.press("Tab");
      if (await target.evaluate((element) => element === document.activeElement)) return;
    }
    assert.fail(`Tab did not reach ${target}`);
  }
  async function activate(target: Locator) {
    await tabTo(target);
    await wall.keyboard.press("Enter");
  }
  async function retype(target: Locator, text: string) {
    await tabTo(target);
    await wall.keyboard.press("Control+A");
    await wall.keyboard.type(text);
  }
  const title = wall.getByLabel("Title");
  const edit = wall.getByRole("link", { name: "Edit", exact: true });
  const deletion = wall.getByRole("link", { name: "Delete", exact: true });
  const cancel = wall.getByRole("link", { name: "Cancel", exact: true });

  await activate(wall.getByRole("link", { name: "Swim lesson" }));
  await wall.getByRole("heading", { name: "Swim lesson" }).waitFor();
  await activate(edit);
  await wall.getByRole("heading", { name: "Edit event" }).waitFor();
  await retype(title, "Discarded draft");
  assert.equal(await title.inputValue(), "Discarded draft");
  await activate(cancel);
  // The calendar again, with focus on the event that was being changed.
  await wall.waitForFunction((title) => document.activeElement?.matches("[data-paired-calendar] a") && document.activeElement.textContent?.includes(title), "Swim lesson");
  await wall.keyboard.press("Enter");
  await wall.getByRole("heading", { name: "Swim lesson" }).waitFor();

  await activate(edit);
  await wall.getByRole("heading", { name: "Edit event" }).waitFor();
  assert.equal(await title.inputValue(), "Swim lesson");
  await retype(title, "Swim practice");
  await retype(wall.getByLabel("Notes"), "Bring goggles");
  await activate(wall.getByRole("button", { name: "Save event" }));
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  const practice = dayCell(wall, "2027-06-08").getByRole("link", { name: "Swim practice" });
  await practice.waitFor();
  assert.equal(await wall.getByText("Discarded draft", { exact: true }).count(), 0);

  await activate(practice);
  await wall.getByRole("heading", { name: "Swim practice" }).waitFor();
  await wall.getByText("Bring goggles", { exact: true }).waitFor();
  await activate(deletion);
  await wall.getByRole("heading", { name: "Delete event" }).waitFor();
  await activate(cancel);
  await wall.waitForFunction((title) => document.activeElement?.matches("[data-paired-calendar] a") && document.activeElement.textContent?.includes(title), "Swim practice");
  await wall.keyboard.press("Enter");
  await wall.getByRole("heading", { name: "Swim practice" }).waitFor();
  assert.equal(await wall.getByRole("heading", { name: "Delete event" }).count(), 0);

  await activate(deletion);
  await wall.getByRole("heading", { name: "Delete event" }).waitFor();
  await activate(wall.getByRole("button", { name: "Delete event" }));
  await wall.getByRole("status").filter({ hasText: "Event deleted." }).waitFor();
  await wall.getByText("No events this month.", { exact: true }).waitFor();
});

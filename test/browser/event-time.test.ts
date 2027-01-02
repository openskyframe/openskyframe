// An event's time and days set at the wall display by touch alone (#570): no field is filled from the script but the
// title, which the on-screen keyboard types. And what the form's own control keeps, says and looks like.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Locator, Page } from "playwright-core";
import { wallHooks } from "../../src/browser/wall-markup.ts";
import { fingersOn, holdAttribute, pairedEditingWall, tabTo, testAdministratorPassword } from "./support.ts";

const touchScreen = { hasTouch: true, viewport: { width: 1920, height: 1080 } };
const month = "/wall/calendar?month=2027-06";
const addressOfNewEvent = "/wall/events/new?month=2027-06";

const press = (wall: Page, name: string) => wall.getByRole("button", { name, exact: true }).tap();
const held = (wall: Page, field: string) => wall.locator(`[name="${field}"]`).inputValue();
const times = async (wall: Page) => [await held(wall, "startsAt"), await held(wall, "endsAt")];
const shownTimes = (wall: Page) => wall.locator(".time-control").filter({ visible: true }).evaluateAll((controls) => controls.map((control) =>
  `${Array.from(control.querySelectorAll("strong"), (part) => part.textContent).join("")} ${control.querySelector("[aria-pressed=true]")?.textContent}`));

/** Opens a page of the event forms, and the day of June 2027 given in the month of "Start". */
async function openNewEvent(wall: Page, origin: string, day = "Tuesday, June 8, 2027") {
  await wall.goto(origin + addressOfNewEvent);
  await wall.getByRole("heading", { name: "Add event" }).waitFor();
  await wall.getByRole("button", { name: /^Start, \w{3}, / }).tap();
  await press(wall, day);
}

async function save(wall: Page, button: string, says: string) {
  await wall.getByRole("button", { name: button, exact: true }).tap();
  await wall.getByRole("status").filter({ hasText: says }).waitFor();
}

/** What each form holds as it is sent, from now on, one after the other. */
async function posts(wall: Page) {
  const sent: URLSearchParams[] = [];
  await wall.context().exposeFunction("reportSent", (fields: [string, string][]) => { sent.push(new URLSearchParams(fields)); });
  await wall.context().addInitScript(() => addEventListener("submit", (event) => {
    const fields = [...new FormData(event.target as HTMLFormElement)].map(([name, value]) => [name, String(value)]);
    (globalThis as unknown as { reportSent(fields: string[][]): void }).reportSent(fields);
  }, true));
  return sent;
}

const dayCell = (wall: Page, date: string) => wall.getByRole("cell").filter({ has: wall.locator(`time.day-number[datetime="${date}"]`) });
const follow = async (wall: Page, link: string, heading = link) => {
  await wall.getByRole("link", { name: link, exact: true }).tap();
  await wall.getByRole("heading", { name: heading, exact: true }).waitFor();
};
async function openDetails(wall: Page, title: string, date: string) {
  await dayCell(wall, date).getByRole("link", { name: title }).tap();
  await wall.getByRole("heading", { name: title, exact: true }).waitFor();
}

test("by taps alone an event is added for 4:30 PM on another day and shown there an hour long, and its time is changed in every form an event has", { timeout: 120_000 }, async (t) => {
  const { wall, origin } = await pairedEditingWall(t, touchScreen);
  const sent = await posts(wall);

  await openNewEvent(wall, origin);
  await wall.getByLabel("Title").fill("Swim lesson");
  await press(wall, "Start, PM");
  for (let hour = 9; hour > 4; hour--) await press(wall, "Start, an hour earlier");
  for (let minutes = 0; minutes < 30; minutes += 5) await press(wall, "Start, 5 minutes later");
  assert.deepEqual(await times(wall), ["2027-06-08T16:30", "2027-06-08T17:30"]);
  await wall.getByText("Ends 5:30 PM", { exact: true }).waitFor();
  await save(wall, "Save event", "Event saved.");
  // The form sends the browser's fields and nothing of the control, whose buttons have no name.
  assert.deepEqual([...sent.at(-1)!.keys()], ["month", "requestId", "title", "kind", "startsAt", "endsAt", "timezone", "repeats", "location", "notes"]);
  assert.deepEqual([sent.at(-1)!.get("startsAt"), sent.at(-1)!.get("endsAt")], ["2027-06-08T16:30", "2027-06-08T17:30"]);

  await openDetails(wall, "Swim lesson", "2027-06-08");
  await wall.getByText(/4:30\s[–-]\s5:30\sPM/).first().waitFor();
  await follow(wall, "Edit", "Edit event");
  await press(wall, "Start, an hour later");
  await press(wall, "End after 45 min");
  await save(wall, "Save event", "Event saved.");
  assert.deepEqual([sent.at(-1)!.get("startsAt"), sent.at(-1)!.get("endsAt")], ["2027-06-08T17:30", "2027-06-08T18:15"]);

  await openDetails(wall, "Swim lesson", "2027-06-08");
  await follow(wall, "Make this repeat");
  await press(wall, "Start, 5 minutes earlier");
  await wall.getByRole("combobox", { name: "Repeats", exact: true }).selectOption("weekly");
  await wall.getByRole("combobox", { name: "Ends", exact: true }).selectOption("on-date");
  // The month opens at the event's own day, as no day is chosen yet.
  await press(wall, "End date, Choose a day");
  await press(wall, "Tuesday, June 29, 2027");
  await wall.getByLabel("Administrator password").fill(testAdministratorPassword);
  await save(wall, "Save series", "Series saved.");
  assert.deepEqual([sent.at(-1)!.get("startsAt"), sent.at(-1)!.get("endsAt"), sent.at(-1)!.get("endDate")], ["2027-06-08T17:25", "2027-06-08T18:10", "2027-06-29"]);

  await openDetails(wall, "Swim lesson", "2027-06-15");
  await follow(wall, "Edit this occurrence");
  await press(wall, "Start, the day after");
  await press(wall, "Start, AM");
  await save(wall, "Save occurrence", "Occurrence saved.");
  assert.deepEqual([sent.at(-1)!.get("startsAt"), sent.at(-1)!.get("endsAt")], ["2027-06-16T05:25", "2027-06-16T06:10"]);
  assert.equal(await dayCell(wall, "2027-06-16").getByRole("link", { name: "Swim lesson" }).count(), 1);

  await openDetails(wall, "Swim lesson", "2027-06-22");
  await follow(wall, "Edit entire series");
  await press(wall, "Start, an hour earlier");
  assert.deepEqual((await times(wall)).map((time) => time.slice(11)), ["16:25", "17:10"]);
  await wall.getByLabel("Administrator password").fill(testAdministratorPassword);
  await wall.getByRole("button", { name: "Save series", exact: true }).tap();
  // The series has a changed occurrence, which the change would remove: the review says so, and is saved from there.
  await wall.getByRole("heading", { name: /review/i }).or(wall.getByRole("status").filter({ hasText: "Series saved." })).first().waitFor();
  assert.deepEqual([sent.at(-1)!.get("startsAt")?.slice(11), sent.at(-1)!.get("endsAt")?.slice(11)], ["16:25", "17:10"]);
});

test("by taps alone the days of an all-day event, of one occurrence of it and the end of its series are set", { timeout: 90_000 }, async (t) => {
  const { wall, origin } = await pairedEditingWall(t, touchScreen);
  const sent = await posts(wall);
  await wall.goto(origin + addressOfNewEvent);
  await wall.getByLabel("Title").fill("Camp");
  await wall.getByLabel("Event type").selectOption("all-day");
  await wall.getByRole("button", { name: /^First day, \w{3}, / }).tap();
  await press(wall, "Monday, June 14, 2027");
  await press(wall, "Last day, the day after");
  // The last day goes along with the first, as it did with the browser's fields.
  await press(wall, "First day, the day after");
  await wall.getByRole("button", { name: "Last day, Wed, Jun 16, 2027", exact: true }).waitFor();
  // One that repeats is on a single day.
  await press(wall, "Last day, the day before");
  await wall.getByRole("combobox", { name: "Repeats", exact: true }).selectOption("monthly");
  await wall.getByRole("combobox", { name: "Ends", exact: true }).selectOption("on-date");
  await press(wall, "End date, Choose a day");
  await press(wall, "Next month");
  await press(wall, "Next month");
  await press(wall, "Tuesday, August 31, 2027");
  await save(wall, "Save event", "Event saved.");
  assert.deepEqual(["date", "lastDate", "endDate"].map((name) => sent.at(-1)!.get(name)), ["2027-06-15", "2027-06-15", "2027-08-31"]);

  await openDetails(wall, "Camp", "2027-06-15");
  await follow(wall, "Edit this occurrence");
  await wall.getByRole("button", { name: /^Date, Tue, Jun 15, 2027$/ }).tap();
  await press(wall, "Friday, June 18, 2027");
  await save(wall, "Save occurrence", "Occurrence saved.");
  assert.equal(sent.at(-1)!.get("date"), "2027-06-18");
});

test("a button held steps on until the finger lifts, slides off or the panel closes, and the new time is said once it is over", { timeout: 90_000 }, async (t) => {
  const { wall, origin } = await pairedEditingWall(t, touchScreen);
  await openNewEvent(wall, origin);
  const fingers = fingersOn(wall);
  const middle = async (button: Locator): Promise<[number, number]> => {
    const box = await button.boundingBox();
    assert.ok(box);
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  const later = wall.getByRole("button", { name: "Start, 5 minutes later", exact: true });
  // What a screen reader is told from now on.
  await wall.evaluate(() => {
    const heard: string[] = [];
    Object.assign(globalThis, { heard });
    const line = document.querySelector("form .visually-hidden[aria-live]")!;
    new MutationObserver(() => heard.push(line.textContent ?? "")).observe(line, { childList: true });
  });
  const heard = () => wall.evaluate(() => (globalThis as unknown as { heard: string[] }).heard.splice(0));
  const startsNow = () => held(wall, "startsAt");
  const settled = async (what: string) => {
    const now = await startsNow();
    await wall.waitForTimeout(900);
    assert.equal(await startsNow(), now, `Expected no step after ${what}`);
    return now;
  };
  const stepped = (from: string) => wall.waitForFunction((from) => document.querySelector<HTMLInputElement>("[name=startsAt]")!.value >= from, from);

  const at = await middle(later);
  // A mouse that rests on the button leaves it as the finger comes, which does not end the finger's press.
  await wall.mouse.move(...at);
  await fingers.press(at);
  await stepped("2027-06-08T09:20");
  assert.deepEqual(await heard(), [], "Expected nothing said while the button is held");
  await fingers.lift(at);
  const lifted = await settled("the finger lifted");
  const [hour, minutes] = lifted.slice(11).split(":").map(Number);
  const said = await heard();
  assert.equal(said.length, 1);
  assert.ok(said[0].startsWith(`Start, ${hour}:${String(minutes).padStart(2, "0")} AM. Ends ${hour + 1}:`), said[0]);

  // Sideways, so that the finger does not scroll the fields.
  await fingers.press(at);
  await stepped(`2027-06-08T${String(hour + (minutes >= 45 ? 1 : 0)).padStart(2, "0")}:${String((minutes + 15) % 60).padStart(2, "0")}`);
  await fingers.move([at[0] + 20, at[1]]);
  await fingers.move([at[0] + 200, at[1]]);
  await settled("the finger slid off the button");
  await fingers.lift([at[0] + 200, at[1]]);

  // The panel closed with the keyboard while a finger holds the button: what it keeps is what the form held then.
  await fingers.press(at);
  await wall.waitForTimeout(900);
  const keptOn = wall.waitForURL(/\/wall\/calendar/);
  await wall.keyboard.press("Escape");
  await wall.waitForFunction(() => document.querySelector("[data-event-panel]")?.closest<HTMLElement>(".sheet")?.hidden !== false);
  await keptOn;
  await fingers.lift(at).catch(() => undefined);
  await wall.goto(origin + addressOfNewEvent);
  await wall.getByText("What you typed before is back.").waitFor();
  const back = await settled("the form opened again");
  assert.ok(back > lifted && back < "2027-06-08T13:00", `Expected the draft's time, got ${back}`);
});

test("the end is a length after the start, over midnight too, or a day and a time of its own, and an end that is not after the start stays and is said", { timeout: 90_000 }, async (t) => {
  const { wall, origin } = await pairedEditingWall(t, touchScreen);
  await openNewEvent(wall, origin);
  const chosen = () => wall.locator(".event-lengths [aria-pressed=true]").allInnerTexts();
  const ends = () => wall.locator(".event-ends").innerText();
  assert.deepEqual([await chosen(), await ends(), (await shownTimes(wall)).length], [["1 hour"], "Ends 10:00 AM", 1]);

  // To 11:45 PM: the day stays as the hour passes noon and, backwards, midnight.
  for (let hour = 9; hour > -1; hour--) await press(wall, "Start, an hour earlier");
  for (let minutes = 0; minutes < 45; minutes += 5) await press(wall, "Start, 5 minutes later");
  assert.deepEqual([await shownTimes(wall), await ends()], [["11:45 PM"], "Ends 12:45 AM on Wed, Jun 9, 2027"]);
  await press(wall, "End after 15 min");
  assert.deepEqual([await times(wall), await chosen(), await ends()], [["2027-06-08T23:45", "2027-06-09T00:00"], ["15 min"], "Ends 12:00 AM on Wed, Jun 9, 2027"]);

  const other = wall.getByRole("button", { name: "End, Other", exact: true });
  assert.equal(await other.getAttribute("aria-expanded"), "false");
  await other.tap();
  assert.deepEqual([await other.getAttribute("aria-expanded"), await shownTimes(wall)], ["true", ["11:45 PM", "12:00 AM"]]);
  await press(wall, "End, an hour later");
  assert.deepEqual([await chosen(), await ends()], [["Other"], "Ends 1:00 AM on Wed, Jun 9, 2027"]);
  // On a low screen the line that says so is in view with the time, and a screen reader is told it.
  await wall.setViewportSize({ width: 1280, height: 720 });
  await press(wall, "End, the day before");
  const line = await wall.evaluate(() => {
    const [fields, day, ends] = [".panel-fields", ".event-own-end .day-control", ".event-ends"].map((selector) => document.querySelector(selector)!.getBoundingClientRect());
    return { above: day.top >= fields.top, below: ends.bottom <= fields.bottom, said: document.querySelector("form .visually-hidden[aria-live]")!.textContent };
  });
  assert.deepEqual(line, { above: true, below: true, said: "End, Tuesday, June 8, 2027. The end is not after the start." });
  assert.deepEqual([await times(wall), await chosen(), await ends()], [["2027-06-08T23:45", "2027-06-08T01:00"], ["Other"], "The end is not after the start."]);
  await press(wall, "Start, an hour earlier");
  assert.deepEqual(await times(wall), ["2027-06-08T22:45", "2027-06-08T01:00"]);
  await press(wall, "End after 2 hours");
  assert.deepEqual([await times(wall), await chosen(), await ends(), (await shownTimes(wall)).length],
    [["2027-06-08T22:45", "2027-06-09T00:45"], ["2 hours"], "Ends 12:45 AM on Wed, Jun 9, 2027", 1]);
});

test("the end's own day and time stay open while they are changed, past every length, by taps, held and with the keyboard, until a length is chosen", { timeout: 120_000 }, async (t) => {
  const { wall, origin } = await pairedEditingWall(t, touchScreen);
  await openNewEvent(wall, origin);
  await wall.getByLabel("Title").fill("Workshop");
  await press(wall, "End, Other");
  for (let hour = 10; hour < 13; hour++) await press(wall, "End, an hour later");
  await save(wall, "Save event", "Event saved.");
  const openForm = async () => {
    await openDetails(wall, "Workshop", "2027-06-08");
    await follow(wall, "Edit", "Edit event");
  };
  const ends = () => held(wall, "endsAt");
  const chosen = () => wall.locator(".event-lengths [aria-pressed=true]").allInnerTexts();
  const isOpen = async () => [await wall.locator(".event-own-end").isVisible(), await wall.getByRole("button", { name: "End, Other", exact: true }).getAttribute("aria-expanded")];
  const focused = () => wall.evaluate(() => document.activeElement?.getAttribute("aria-label"));
  const open = [true, "true"], closed = [false, "false"];

  // From four hours to past three, each by one tap.
  await openForm();
  assert.deepEqual([await ends(), await chosen(), await isOpen()], ["2027-06-08T13:00", ["Other"], open]);
  for (const [at, length] of [["12:00", "3 hours"], ["11:00", "2 hours"]]) {
    await press(wall, "End, an hour earlier");
    assert.deepEqual([await ends(), await chosen(), await isOpen(), await focused()], [`2027-06-08T${at}`, [length], open, "End, an hour earlier"]);
  }
  await press(wall, "End after 2 hours");
  assert.deepEqual([await ends(), await chosen(), await isOpen()], ["2027-06-08T11:00", ["2 hours"], closed]);

  // Held, through several lengths.
  await wall.goto(origin + month);
  await openForm();
  const earlier = wall.getByRole("button", { name: "End, an hour earlier", exact: true });
  await earlier.scrollIntoViewIfNeeded();
  const box = await earlier.boundingBox();
  assert.ok(box);
  const at: [number, number] = [box.x + box.width / 2, box.y + box.height / 2];
  const fingers = fingersOn(wall);
  await fingers.press(at);
  await wall.waitForFunction(() => document.querySelector<HTMLInputElement>("[name=endsAt]")!.value <= "2027-06-08T10:00");
  await fingers.lift(at);
  assert.deepEqual(await isOpen(), open);

  // With the keyboard.
  await wall.goto(origin + month);
  await openForm();
  await tabTo(wall, earlier);
  for (const at of ["12:00", "11:00", "10:00"]) {
    await wall.keyboard.press("Enter");
    assert.deepEqual([await ends(), await isOpen(), await focused()], [`2027-06-08T${at}`, open, "End, an hour earlier"]);
  }

  // By the month of the end: three hours on the day it is chosen for.
  await press(wall, "End, 5 minutes later");
  await press(wall, "End, 5 minutes earlier");
  await press(wall, "End, the day after");
  await wall.getByRole("button", { name: /^End, \w{3}, / }).tap();
  await press(wall, "Tuesday, June 8, 2027");
  assert.deepEqual([await ends(), await chosen(), await isOpen(), await focused()], ["2027-06-08T10:00", ["1 hour"], open, "End, Tue, Jun 8, 2027"]);

  // By the start, from an end that is not after it.
  await press(wall, "End, an hour earlier");
  await press(wall, "Start, an hour earlier");
  assert.deepEqual([await times(wall), await chosen(), await isOpen()], [["2027-06-08T08:00", "2027-06-08T09:00"], ["1 hour"], open]);
  await press(wall, "End after 1 hour");
  assert.deepEqual(await isOpen(), closed);

  // An emptied end, as an old draft can hold one.
  await wall.getByLabel("End", { exact: true }).fill("");
  const line = wall.locator(".event-ends");
  assert.equal(await line.innerText(), "Choose a day for the end.");
  await wall.getByRole("button", { name: "Save event", exact: true }).tap();
  await wall.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "End, Choose a day");
  assert.equal(await wall.evaluate(() => document.querySelector("form .visually-hidden[aria-live]")!.textContent), "Choose a day for the end.");
  await press(wall, "End after 45 min");
  assert.deepEqual([await ends(), await line.innerText()], ["2027-06-08T08:45", "Ends 8:45 AM"]);
});

test("an event at 10:07 keeps its minutes until they are changed, a changed time is kept in the draft, and a time the clock change skips is kept in the form that was refused, in a browser of another timezone", { timeout: 90_000 }, async (t) => {
  const { wall, origin } = await pairedEditingWall(t, { ...touchScreen, timezoneId: "Pacific/Auckland" });
  const sent = await posts(wall);
  // Written into the browser's fields, as a phone or a form of an older version would have sent it.
  await wall.goto(origin + addressOfNewEvent);
  await wall.getByLabel("Title").fill("Dentist");
  await wall.getByLabel("Start", { exact: true }).fill("2027-06-08T10:07");
  await wall.getByLabel("End", { exact: true }).fill("2027-06-08T10:52");
  assert.deepEqual(await shownTimes(wall), ["10:07 AM"]);
  await save(wall, "Save event", "Event saved.");

  await openDetails(wall, "Dentist", "2027-06-08");
  await follow(wall, "Edit", "Edit event");
  assert.deepEqual(await shownTimes(wall), ["10:07 AM"]);
  await press(wall, "Start, an hour later");
  assert.deepEqual(await times(wall), ["2027-06-08T11:07", "2027-06-08T11:52"]);
  // Pressed outside the panel, which keeps the draft.
  await wall.touchscreen.tap(1_850, 1_040);
  await wall.waitForURL(/\/wall\/calendar/);
  await openDetails(wall, "Dentist", "2027-06-08");
  await follow(wall, "Edit", "Edit event");
  await wall.getByText("What you typed before is back.").waitFor();
  assert.deepEqual([await shownTimes(wall), await times(wall)], [["11:07 AM"], ["2027-06-08T11:07", "2027-06-08T11:52"]]);
  await press(wall, "Start, an hour earlier");
  await save(wall, "Save event", "Event saved.");
  assert.deepEqual([sent.at(-1)!.get("startsAt"), sent.at(-1)!.get("endsAt")], ["2027-06-08T10:07", "2027-06-08T10:52"]);

  await openDetails(wall, "Dentist", "2027-06-08");
  await follow(wall, "Edit", "Edit event");
  await press(wall, "Start, 5 minutes later");
  assert.deepEqual(await shownTimes(wall), ["10:10 AM"]);
  await wall.getByRole("link", { name: "Cancel", exact: true }).tap();
  await wall.waitForURL(/\/wall\/events\/details|\/wall\/calendar/);

  // March 14, 2027 has no 2:30 AM in the event's timezone, America/Chicago.
  await wall.goto(origin + "/wall/events/new?month=2027-03");
  await wall.getByLabel("Title").fill("Early");
  await wall.getByRole("button", { name: /^Start, \w{3}, / }).tap();
  await press(wall, "Sunday, March 14, 2027");
  for (let hour = 9; hour > 2; hour--) await press(wall, "Start, an hour earlier");
  for (let minutes = 0; minutes < 30; minutes += 5) await press(wall, "Start, 5 minutes later");
  await wall.getByRole("button", { name: "Save event", exact: true }).tap();
  await wall.getByRole("alert").filter({ hasText: "Choose a valid start and end" }).waitFor();
  assert.deepEqual([await shownTimes(wall), await times(wall)], [["2:30 AM"], ["2027-03-14T02:30", "2027-03-14T03:30"]]);
});

test("a draft with no start says that a day has to be chosen for it, also when it is saved, and one press on the start gives the event its hour", { timeout: 60_000 }, async (t) => {
  const { wall, origin } = await pairedEditingWall(t, { ...touchScreen, viewport: { width: 1280, height: 720 } });
  await openNewEvent(wall, origin);
  await wall.getByLabel("Title").fill("Recital");
  // Emptied in the browser's field, as a draft of an older version holds it.
  await wall.getByLabel("Start", { exact: true }).fill("");
  await wall.keyboard.press("Escape");
  await wall.waitForURL(/\/wall\/calendar/);
  await wall.goto(origin + addressOfNewEvent);
  await wall.getByText("What you typed before is back.").waitFor();
  const line = wall.locator(".event-ends");
  const day = wall.getByRole("button", { name: "Start, Choose a day", exact: true });
  assert.deepEqual([await held(wall, "startsAt"), await line.innerText()], ["", "Choose a day for the start."]);

  await wall.getByRole("button", { name: "Save event", exact: true }).tap();
  await wall.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Start, Choose a day");
  const shown = await wall.evaluate(() => {
    const [fields, day, line] = [".panel-fields", ".day-chosen", ".event-ends"].map((selector) => document.querySelector(selector)!.getBoundingClientRect());
    return { day: day.top >= fields.top, line: line.bottom <= fields.bottom, said: document.querySelector("form .visually-hidden[aria-live]")!.textContent };
  });
  assert.deepEqual(shown, { day: true, line: true, said: "Choose a day for the start." });
  // Where the browser draws its own colours, the line has an edge as a warning has.
  await wall.emulateMedia({ forcedColors: "active" });
  assert.equal(await line.evaluate((element) => getComputedStyle(element).borderTopStyle), "solid");
  await wall.emulateMedia({ forcedColors: null });

  await press(wall, "Start, an hour later");
  assert.equal(await day.count(), 0);
  const [starts, ends] = await times(wall);
  assert.equal(Date.parse(ends) - Date.parse(starts), 60 * 60 * 1000);
  assert.match(await line.innerText(), /^Ends \d/);
  await save(wall, "Save event", "Event saved.");
});

test("with a keyboard alone a day and a time are set, the arrow keys move in the month, and Escape closes the month and not the panel", { timeout: 60_000 }, async (t) => {
  const { wall, origin } = await pairedEditingWall(t);
  await wall.goto(origin + addressOfNewEvent);
  await wall.getByLabel("Title").fill("Breakfast");
  const day = wall.getByRole("button", { name: /^Start, \w{3}, / });
  const focused = () => wall.evaluate(() => document.activeElement?.getAttribute("aria-label"));
  await tabTo(wall, day);
  await wall.keyboard.press("Enter");
  assert.equal(await day.getAttribute("aria-expanded"), "true");
  await tabTo(wall, wall.locator(".month-days button[tabindex='0']"));
  const from = Date.parse(await focused() ?? "");
  for (const key of ["ArrowRight", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowUp"]) await wall.keyboard.press(key);
  assert.equal(Date.parse(await focused() ?? "") - from, 7 * 24 * 60 * 60 * 1000);
  await wall.keyboard.press("Escape");
  assert.deepEqual([await day.getAttribute("aria-expanded"), await day.evaluate((button) => button === document.activeElement)], ["false", true]);
  assert.equal(await wall.getByRole("dialog", { name: "Add event" }).count(), 1);

  // Over the end of the month, with the keys alone.
  const before = await held(wall, "startsAt");
  await wall.keyboard.press("Enter");
  await tabTo(wall, wall.locator(".month-days button[tabindex='0']"));
  for (let week = 0; week < 5; week++) await wall.keyboard.press("ArrowDown");
  await wall.keyboard.press("Enter");
  assert.equal(Date.parse((await held(wall, "startsAt")).slice(0, 10)) - Date.parse(before.slice(0, 10)), 35 * 24 * 60 * 60 * 1000);
  assert.equal(await day.evaluate((button) => button === document.activeElement), true);
  await tabTo(wall, wall.getByRole("button", { name: "Start, an hour later", exact: true }));
  await wall.keyboard.press("Enter");
  await wall.keyboard.press("Space");
  await tabTo(wall, wall.getByRole("button", { name: "Start, 5 minutes earlier", exact: true }));
  await wall.keyboard.press("Space");
  assert.deepEqual(await shownTimes(wall), ["10:55 AM"]);
});

test("what belongs together in the control has one text size, every button of it is touch sized, and the whole time is in view as it is changed, in both themes and on low and narrow screens", { timeout: 120_000 }, async (t) => {
  const { wall, origin } = await pairedEditingWall(t, touchScreen);
  const looks = (selector: string) => wall.locator(selector).filter({ visible: true }).evaluateAll((parts) =>
    [...new Set(parts.map((part) => `${getComputedStyle(part).fontSize} ${getComputedStyle(part).fontWeight}`))]);
  // Where the browser draws its own colours and no filling, a chosen button is told by its edge.
  await openNewEvent(wall, origin);
  const edge = (half: string) => wall.getByRole("button", { name: `Start, ${half}`, exact: true }).evaluate((button) => getComputedStyle(button).borderTopWidth);
  await wall.emulateMedia({ forcedColors: "active" });
  assert.notEqual(await edge("AM"), await edge("PM"));
  await wall.emulateMedia({ forcedColors: null });
  const surfaces = new Set<string>();
  for (const theme of ["light", "dark"] as const) {
    for (const [width, height] of [[1920, 1080], [1280, 720], [480, 800], [320, 640]]) {
      await wall.setViewportSize({ width, height });
      await openNewEvent(wall, origin);
      // As a wall display's appearance states it.
      await holdAttribute(wall.locator(":root"), wallHooks.appearanceTheme, theme);
      surfaces.add(await wall.locator(".month-choice").first().evaluate((month) => getComputedStyle(month).backgroundColor));
      await press(wall, "End, Other");
      await wall.getByRole("button", { name: /^Start, \w{3}, / }).tap();
      const main = await looks(".time-control strong, .day-chosen");
      const choices = await looks(".time-halves button, .event-lengths button, .month-days button, .event-ends, .month-head strong");
      const signs = await looks(".time-step");
      const labels = await looks(".event-time-name, .month-weekdays span, .event-time select[name=timezone]");
      assert.deepEqual([main.length, choices.length, signs.length], [1, 1, 1], `${theme}, ${width} x ${height}: ${JSON.stringify({ main, choices, signs, labels })}`);
      assert.deepEqual([main, signs, choices], [["36px 600"], ["36px 600"], ["20.25px 600"]]);
      for (const open of ["with its month open", "with its month closed"]) {
        const found = await wall.evaluate(() => {
          const fields = document.querySelector(".panel-fields")!;
          const buttons = [...document.querySelectorAll<HTMLElement>(".event-time-control button")].filter((button) => button.checkVisibility());
          return {
            small: buttons.filter((button) => { const { width, height } = button.getBoundingClientRect(); return width < 48 || height < 48; }).map((button) => button.getAttribute("aria-label") ?? button.textContent),
            cut: buttons.filter((button) => button.scrollWidth > button.clientWidth + 1).map((button) => button.textContent), sideways: fields.scrollWidth - fields.clientWidth,
          };
        });
        assert.deepEqual(found, { small: [], cut: [], sideways: 0 }, `${theme}, ${width} x ${height}, ${open}`);
        if (open === "with its month open") await wall.keyboard.press("Escape");
      }
      // A time half out of view is whole once a step is over, with the buttons that step it.
      await wall.evaluate(() => {
        const fields = document.querySelector(".panel-fields")!, time = document.querySelector(".time-control")!;
        fields.scrollTop += time.getBoundingClientRect().top - fields.getBoundingClientRect().bottom + 52;
      });
      await wall.getByRole("button", { name: "Start, an hour later", exact: true }).evaluate((button: HTMLElement) => button.click());
      const place = await wall.evaluate(() => {
        const [fields, time] = [".panel-fields", ".time-control"].map((selector) => document.querySelector(selector)!.getBoundingClientRect());
        return { above: fields.top - time.top, below: time.bottom - fields.bottom };
      });
      assert.ok(place.above <= 0 && place.below <= 0, `${theme}, ${width} x ${height}: expected the whole time in view, got ${JSON.stringify(place)}`);
    }
  }
  assert.equal(surfaces.size, 2, "Expected the control drawn in two themes");
});

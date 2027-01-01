import assert from "node:assert/strict";
import { test } from "node:test";
import type { Locator, Page } from "playwright-core";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

const june = "/wall/calendar?month=2027-06";

function dayCell(wall: Page, date: string) {
  return wall.getByRole("cell").filter({ has: wall.locator(`time.day-number[datetime="${date}"]`) });
}

test("a wall display changes one occurrence of a series and cancels another using only the keyboard", { timeout: 120_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t);
  // The series, added from a new page that replaces the live month view (see replaceWithNewPage): a swim lesson
  // from 4:00 PM to 5:00 PM on each of June 8, 9, 10 and 11, 2027.
  const adding = await replaceWithNewPage(paired, origin + june);
  await adding.getByRole("link", { name: "Add event" }).click();
  await adding.getByLabel("Title").fill("Swim lesson");
  await adding.getByLabel("Start", { exact: true }).fill("2027-06-08T16:00");
  await adding.getByLabel("End", { exact: true }).fill("2027-06-08T17:00");
  await adding.getByRole("combobox", { name: "Repeats", exact: true }).selectOption({ label: "Daily" });
  await adding.getByRole("combobox", { name: "Ends", exact: true }).selectOption({ label: "After a number of occurrences" });
  await adding.getByLabel("Number of occurrences", { exact: true }).fill("4");
  await adding.getByRole("button", { name: "Save event" }).click();
  await adding.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  const wall = await replaceWithNewPage(adding, origin + june);

  // Every step below moves focus with Tab and acts with key presses. No pointer or scripted focus is used.
  async function tabTo(target: Locator, key: "Tab" | "Shift+Tab" = "Tab") {
    await target.waitFor();
    // An event that was just changed has focus on the calendar.
    if (await target.evaluate((element) => element === document.activeElement)) return;
    for (let presses = 0; presses < 60; presses++) {
      await wall.keyboard.press(key);
      if (await target.evaluate((element) => element === document.activeElement)) return;
    }
    assert.fail(`${key} did not reach ${target}`);
  }
  async function activate(target: Locator, key?: "Shift+Tab") {
    await tabTo(target, key);
    await wall.keyboard.press("Enter");
  }
  async function retype(target: Locator, text: string) {
    await tabTo(target);
    await wall.keyboard.press("Control+A");
    await wall.keyboard.type(text);
  }
  const focusOn = (date: string) =>
    wall.waitForFunction((day) => document.activeElement?.closest("td")?.querySelector(`time[datetime="${day}"]`), date);
  async function openFocused(date: string) {
    await focusOn(date);
    await wall.keyboard.press("Enter");
  }
  const lessons = wall.getByRole("link", { name: "Swim lesson" });
  const editOccurrence = wall.getByRole("link", { name: "Edit this occurrence", exact: true });
  const deleteOccurrence = wall.getByRole("link", { name: "Delete this occurrence", exact: true });
  const cancel = wall.getByRole("link", { name: "Cancel", exact: true });
  const title = wall.getByLabel("Title");
  const start = wall.getByLabel("Start", { exact: true });
  const end = wall.getByLabel("End", { exact: true });
  await lessons.first().waitFor();
  assert.equal(await lessons.count(), 4);

  // The occurrence of June 9: its details offer the scope before any form opens.
  await activate(dayCell(wall, "2027-06-09").getByRole("link", { name: "Swim lesson" }));
  await wall.getByRole("heading", { name: "Swim lesson" }).waitFor();
  for (const name of ["Edit this occurrence", "Edit entire series", "Delete this occurrence", "Delete entire series"]) {
    assert.equal(await wall.getByRole("link", { name, exact: true }).count(), 1, name);
  }
  assert.equal(await wall.getByText("This occurrence was changed and differs from the series.").count(), 0);
  await activate(editOccurrence);
  await wall.getByRole("heading", { name: "Edit this occurrence" }).waitFor();
  // The open form asks the server about this occurrence.
  const asked = await wall.waitForResponse((response) => response.url().includes("/wall/snapshot?"));
  assert.equal(new URL(asked.url()).searchParams.get("occurrence"), "2027-06-09");
  assert.equal((await asked.json()).eventState, "current");
  // It has no control for the series: no event type, no event timezone, no recurrence control and no password.
  assert.equal(await wall.getByRole("combobox").count(), 0);
  assert.equal(await wall.getByRole("checkbox").count(), 0);
  assert.equal(await wall.locator('input[type="password"]').count(), 0);
  assert.equal(await title.inputValue(), "Swim lesson");
  assert.equal(await start.inputValue(), "2027-06-09T16:00");
  await retype(title, "Discarded draft");
  await activate(cancel);
  // The calendar again, with focus on the occurrence that was being changed.
  await openFocused("2027-06-09");
  await wall.getByRole("heading", { name: "Swim lesson" }).waitFor();

  // Changed: held as a gala from 2:30 PM to 4:00 PM on June 13, a date after the series' last occurrence.
  await activate(editOccurrence);
  await wall.getByRole("heading", { name: "Edit this occurrence" }).waitFor();
  assert.equal(await title.inputValue(), "Swim lesson");
  await retype(title, "Swim gala");
  // The form's own control, which stands in for the browser's fields.
  const pressTimes = async (name: string, times: number) => {
    await tabTo(wall.getByRole("button", { name, exact: true }));
    for (let press = 0; press < times; press++) await wall.keyboard.press("Enter");
  };
  await pressTimes("Start, the day after", 4);
  await pressTimes("Start, an hour earlier", 2);
  await pressTimes("Start, 5 minutes later", 6);
  await pressTimes("End after 1½ hours", 1);
  assert.deepEqual([await start.inputValue(), await end.inputValue()], ["2027-06-13T14:30", "2027-06-13T16:00"]);
  await retype(wall.getByLabel("Location"), "City pool");
  await retype(wall.getByLabel("Notes"), "Bring goggles");
  const posted = wall.waitForRequest((request) => request.method() === "POST");
  await activate(wall.getByRole("button", { name: "Save occurrence" }));
  // The wall display's script sends the form, and it carries the scope and no password.
  const change = new URLSearchParams((await posted).postData() ?? "");
  assert.equal((await posted).headers().accept, "application/json");
  assert.equal(change.get("scope"), "occurrence");
  assert.equal(change.get("occurrence"), "2027-06-09");
  assert.equal(change.has("password"), false);
  await wall.getByRole("status").filter({ hasText: "Occurrence saved." }).waitFor();
  const gala = dayCell(wall, "2027-06-13").getByRole("link", { name: "Swim gala" });
  await gala.waitFor();
  assert.equal(await dayCell(wall, "2027-06-13").getByRole("img", { name: "Repeats" }).count(), 1);
  // June 9 keeps only its day number's link to its day view: no event is on it.
  assert.equal(await dayCell(wall, "2027-06-09").getByRole("link").count(), 1);
  assert.equal(await dayCell(wall, "2027-06-09").locator(".events").count(), 0);
  for (const date of ["2027-06-08", "2027-06-10", "2027-06-11"]) {
    assert.equal(await dayCell(wall, date).getByRole("link", { name: "Swim lesson" }).count(), 1, date);
  }
  assert.equal(await lessons.count(), 3);
  assert.equal(await wall.getByText("Discarded draft", { exact: true }).count(), 0);

  // The changed occurrence is still addressed by its original date, and says that it differs from the series.
  await activate(gala);
  await wall.getByRole("heading", { name: "Swim gala" }).waitFor();
  assert.equal(new URL(wall.url()).searchParams.get("occurrence"), "2027-06-09");
  await wall.getByText("This occurrence was changed and differs from the series.", { exact: true }).waitFor();
  await wall.getByText("Location: City pool", { exact: true }).waitFor();
  await wall.getByText("Bring goggles", { exact: true }).waitFor();
  await activate(wall.getByRole("link", { name: "Return to calendar" }));
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();

  // The occurrence of June 10 is cancelled, after a confirmation that names it. Focus is on the changed occurrence, whose
  // details were closed, and June 10 is before it.
  await focusOn("2027-06-13");
  await activate(dayCell(wall, "2027-06-10").getByRole("link", { name: "Swim lesson" }), "Shift+Tab");
  await wall.getByRole("heading", { name: "Swim lesson" }).waitFor();
  await activate(deleteOccurrence);
  await wall.getByRole("heading", { name: "Delete this occurrence" }).waitFor();
  await wall.getByText(/^Jun 10, 2027, 4:00\s[–-]\s5:00\sPM \(America\/Chicago\)$/).waitFor();
  await wall.getByText("This removes only this occurrence. Every other occurrence of the series stays.", { exact: true }).waitFor();
  assert.equal(await wall.locator('input[type="password"]').count(), 0);
  await activate(cancel);
  await openFocused("2027-06-10");
  await wall.getByRole("heading", { name: "Swim lesson" }).waitFor();
  assert.equal(await wall.getByRole("heading", { name: "Delete this occurrence" }).count(), 0);

  await activate(deleteOccurrence);
  await wall.getByRole("heading", { name: "Delete this occurrence" }).waitFor();
  await activate(wall.getByRole("button", { name: "Delete occurrence" }));
  await wall.getByRole("status").filter({ hasText: "Occurrence cancelled." }).waitFor();
  await gala.waitFor();
  assert.equal(await dayCell(wall, "2027-06-10").getByRole("link").count(), 1);
  assert.equal(await dayCell(wall, "2027-06-10").locator(".events").count(), 0);
  assert.equal(await dayCell(wall, "2027-06-08").getByRole("link", { name: "Swim lesson" }).count(), 1);
  assert.equal(await dayCell(wall, "2027-06-11").getByRole("link", { name: "Swim lesson" }).count(), 1);
  assert.equal(await lessons.count(), 2);
});

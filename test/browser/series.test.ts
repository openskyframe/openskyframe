import assert from "node:assert/strict";
import { test } from "node:test";
import type { Locator } from "playwright-core";
import { assertPageStays, pairedEditingWall, replaceWithNewPage } from "./support.ts";

// DESIGN.md §6 prefers 48 x 48 CSS px for frequent controls.
const minimumTarget = 48;

async function assertTouchSized(control: Locator, name: string) {
  const box = await control.boundingBox();
  assert.ok(box, `Expected ${name} to be rendered`);
  assert.ok(box.height >= minimumTarget, `Expected ${name} to be at least ${minimumTarget}px high, got ${box.height}px`);
  assert.ok(box.width >= minimumTarget, `Expected ${name} to be at least ${minimumTarget}px wide, got ${box.width}px`);
}

test("a person at the wall display makes a new event repeat from the add form, and opens one occurrence of the series", { timeout: 120_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t);
  // The paired page is a live month view, so June opens in a new page (see replaceWithNewPage).
  const wall = await replaceWithNewPage(paired, origin + "/wall/calendar?month=2027-06");
  const repeats = wall.getByRole("combobox", { name: "Repeats", exact: true });
  const weekdays = wall.getByRole("group", { name: "Weekdays, for a weekly series" });
  const seriesEnd = wall.getByRole("group", { name: "End of the series" });
  const ends = wall.getByRole("combobox", { name: "Ends", exact: true });
  const endDate = wall.getByLabel("End date", { exact: true });
  const count = wall.getByLabel("Number of occurrences", { exact: true });
  const monthsWithoutOccurrence = wall.getByText("This series does not occur in those months.");

  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").fill("Piano lesson");
  // An event that does not repeat is asked nothing about weekdays or an end.
  assert.equal(await repeats.inputValue(), "none");
  assert.equal(await weekdays.isVisible(), false);
  assert.equal(await seriesEnd.isVisible(), false);
  assert.equal(await monthsWithoutOccurrence.isVisible(), false);

  // A start date on the 31st with Monthly chosen: some months have no occurrence, and the editor says so.
  await wall.getByLabel("Start", { exact: true }).fill("2027-05-31T16:00");
  await wall.getByLabel("End", { exact: true }).fill("2027-05-31T17:00");
  await repeats.selectOption({ label: "Monthly" });
  await wall.getByText("Some months have no 31st. This series does not occur in those months.").waitFor();
  assert.equal(await weekdays.isVisible(), false);
  assert.equal(await seriesEnd.isVisible(), true);
  // A start date on February 29 with Yearly chosen: the series occurs only in leap years, and the editor says so.
  await wall.getByLabel("Start", { exact: true }).fill("2028-02-29T16:00");
  await wall.getByLabel("End", { exact: true }).fill("2028-02-29T17:00");
  await repeats.selectOption({ label: "Yearly" });
  const onlyInLeapYears = wall.getByText("Only leap years have a February 29. This series occurs only in leap years.");
  await onlyInLeapYears.waitFor();
  await repeats.selectOption({ label: "Monthly" });
  await onlyInLeapYears.waitFor({ state: "hidden" });
  await wall.getByText("Some months have no 29th. This series does not occur in those months.").waitFor();
  await wall.getByLabel("Start", { exact: true }).fill("2027-06-10T16:00");
  await wall.getByLabel("End", { exact: true }).fill("2027-06-10T17:00");
  await monthsWithoutOccurrence.waitFor({ state: "hidden" });

  // Weekly: June 10, 2027 is a Thursday, which is ticked and cannot be unticked.
  await repeats.selectOption({ label: "Weekly" });
  await weekdays.waitFor();
  const thursday = weekdays.getByRole("checkbox", { name: "Thursday" });
  assert.equal(await thursday.isChecked(), true);
  assert.equal(await thursday.isDisabled(), true);
  assert.deepEqual(await weekdays.getByRole("checkbox").evaluateAll((boxes) => boxes.map((box) => box.parentElement?.textContent)),
    ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]);
  await weekdays.getByRole("checkbox", { name: "Monday" }).check();

  assert.equal(await endDate.isVisible(), false);
  assert.equal(await count.isVisible(), false);
  await ends.selectOption({ label: "On a date" });
  await endDate.waitFor();
  assert.equal(await count.isVisible(), false);
  await ends.selectOption({ label: "After a number of occurrences" });
  await count.waitFor();
  assert.equal(await endDate.isVisible(), false);

  await assertTouchSized(repeats, "Repeats");
  await assertTouchSized(ends, "Ends");
  await assertTouchSized(count, "Number of occurrences");
  await assertTouchSized(wall.locator("label", { hasText: "Monday" }), "the Monday checkbox with its label");

  // The browser sends whatever the count holds, and a count the server refuses comes back with the draft, and with
  // the controls the draft asks for.
  await count.fill("1000");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("alert").filter({ hasText: "Enter a number of occurrences from 1 to 999." }).waitFor();
  assert.equal(await wall.getByLabel("Title").inputValue(), "Piano lesson");
  assert.equal(await repeats.inputValue(), "weekly");
  assert.equal(await weekdays.getByRole("checkbox", { name: "Monday" }).isChecked(), true);
  assert.equal(await thursday.isChecked(), true);
  assert.equal(await endDate.isVisible(), false);

  // A number left behind in a field that the chosen Ends does not ask for does not hold the form back.
  await ends.selectOption({ label: "On a date" });
  await endDate.fill("2027-06-21");
  await ends.selectOption({ label: "After a number of occurrences" });
  await count.fill("4");
  assert.equal(await wall.locator("form[data-event-editor]").evaluate((form: HTMLFormElement) => form.checkValidity()), true);
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();

  // Thursday June 10, Monday June 14, Thursday June 17 and Monday June 21, each with the repeat marker.
  const cell = (date: string) => wall.getByRole("cell").filter({ has: wall.locator(`time.day-number[datetime="${date}"]`) });
  for (const date of ["2027-06-10", "2027-06-14", "2027-06-17", "2027-06-21"]) {
    await cell(date).getByRole("link", { name: "Piano lesson" }).waitFor();
    assert.equal(await cell(date).getByRole("img", { name: "Repeats" }).count(), 1, date);
  }
  assert.equal(await wall.getByRole("link", { name: "Piano lesson" }).count(), 4);
  assert.equal(await wall.getByRole("img", { name: "Repeats" }).count(), 4);
  await assertTouchSized(cell("2027-06-14").getByRole("link", { name: "Piano lesson" }), "an occurrence's link");

  await cell("2027-06-14").getByRole("link", { name: "Piano lesson" }).click();
  await wall.getByRole("heading", { name: "Piano lesson" }).waitFor();
  const address = new URL(wall.url());
  assert.equal(address.searchParams.get("occurrence"), "2027-06-14");
  assert.equal(address.searchParams.get("month"), "2027-06");
  await wall.getByText("Every week on Monday and Thursday, for 4 occurrences", { exact: true }).waitFor();
  await wall.getByText(/^Jun 14, 2027, 4:00\s[–-]\s5:00\sPM \(America\/Chicago\)$/).waitFor();
  // The scope of a change is chosen here, before any form opens.
  assert.deepEqual(await wall.getByRole("link", { name: /Edit|Delete/ }).allInnerTexts(),
    ["Edit this occurrence", "Edit entire series", "Delete this occurrence", "Delete entire series"]);
  // The page asks the server about this occurrence, and the answer gives it no reason to replace itself.
  const snapshot = await wall.waitForResponse((response) => response.url().includes("/wall/snapshot?"));
  assert.equal(new URL(snapshot.url()).searchParams.get("occurrence"), "2027-06-14");
  assert.equal((await snapshot.json()).eventState, "current");
  await assertPageStays(wall);
  await wall.getByRole("link", { name: "Return to calendar" }).click();
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();
});

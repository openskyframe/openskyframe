import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

function dayCell(page: Page, date: string) {
  return page.getByRole("cell").filter({ has: page.locator(`time.day-number[datetime="${date}"]`) });
}

test("on the add form the last day follows a change of the first day, a change of the last day moves nothing, and the month view shows the days the form held", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t);
  // The paired page is a live month view, so June opens in a new page (see replaceWithNewPage).
  const wall = await replaceWithNewPage(paired, origin + "/wall/calendar?month=2027-06");

  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").fill("Camping trip");
  await wall.getByLabel("Event type").selectOption("all-day");
  const firstDay = wall.getByLabel("First day", { exact: true });
  const lastDay = wall.getByLabel("Last day", { exact: true });

  // A one-day event stays one day.
  await firstDay.fill("2027-06-18");
  assert.equal(await lastDay.inputValue(), "2027-06-18");

  // Changing the last day moves nothing.
  await lastDay.fill("2027-06-20");
  assert.equal(await firstDay.inputValue(), "2027-06-18");

  // An event over three days stays three days.
  await firstDay.fill("2027-06-24");
  assert.equal(await lastDay.inputValue(), "2027-06-26");

  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();

  for (const date of ["2027-06-24", "2027-06-25", "2027-06-26"]) {
    await dayCell(wall, date).getByRole("link", { name: "Camping trip" }).waitFor();
  }
  assert.equal(await wall.getByRole("link", { name: "Camping trip" }).count(), 3);
});

test("on the edit form the last day of an all-day event over three days follows a change of the first day, and the month view shows the saved days", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t);
  // The paired page is a live month view, so June opens in a new page (see replaceWithNewPage).
  const wall = await replaceWithNewPage(paired, origin + "/wall/calendar?month=2027-06");

  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").fill("Camping trip");
  await wall.getByLabel("Event type").selectOption("all-day");
  const firstDay = wall.getByLabel("First day", { exact: true });
  const lastDay = wall.getByLabel("Last day", { exact: true });
  await firstDay.fill("2027-06-18");
  await lastDay.fill("2027-06-20");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();

  await dayCell(wall, "2027-06-18").getByRole("link", { name: "Camping trip" }).click();
  await wall.getByRole("heading", { name: "Camping trip" }).waitFor();
  await wall.getByRole("link", { name: "Edit", exact: true }).click();
  await wall.getByRole("heading", { name: "Edit event" }).waitFor();
  assert.equal(await firstDay.inputValue(), "2027-06-18");
  assert.equal(await lastDay.inputValue(), "2027-06-20");

  // The event over three days stays three days.
  await firstDay.fill("2027-06-24");
  assert.equal(await lastDay.inputValue(), "2027-06-26");

  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();

  for (const date of ["2027-06-24", "2027-06-25", "2027-06-26"]) {
    await dayCell(wall, date).getByRole("link", { name: "Camping trip" }).waitFor();
  }
  assert.equal(await wall.getByRole("link", { name: "Camping trip" }).count(), 3);
  for (const date of ["2027-06-18", "2027-06-23", "2027-06-27"]) {
    assert.equal(await dayCell(wall, date).getByRole("link", { name: "Camping trip" }).count(), 0, date);
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

function dayCell(page: Page, date: string) {
  return page.getByRole("cell").filter({ has: page.locator(`time.day-number[datetime="${date}"]`) });
}

test("a wall display adds an all-day event over three days, and the month view shows it on each of the three days and on no other", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t);
  // The paired page is a live month view, so June opens in a new page (see replaceWithNewPage).
  const wall = await replaceWithNewPage(paired, origin + "/wall/calendar?month=2027-06");

  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").fill("Camping trip");
  await wall.getByLabel("Event type").selectOption("all-day");
  const firstDay = wall.getByLabel("First day", { exact: true });
  const lastDay = wall.getByLabel("Last day", { exact: true });
  // The last day starts out equal to the first day.
  assert.equal(await lastDay.inputValue(), await firstDay.inputValue());
  await firstDay.fill("2027-06-18");
  await lastDay.fill("2027-06-20");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();

  for (const date of ["2027-06-18", "2027-06-19", "2027-06-20"]) {
    const cell = dayCell(wall, date);
    await cell.getByRole("link", { name: "Camping trip" }).waitFor();
    await cell.getByText("All day", { exact: true }).waitFor();
  }
  assert.equal(await wall.getByRole("link", { name: "Camping trip" }).count(), 3);
  for (const date of ["2027-06-17", "2027-06-21"]) {
    assert.equal(await dayCell(wall, date).getByRole("link", { name: "Camping trip" }).count(), 0, date);
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

test("an event opened from the agenda, edited and saved, lands on the agenda at the date it was opened from with the receipt shown", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t);
  // The paired page is a live calendar view, so the agenda opens in a new page (see replaceWithNewPage).
  const agenda = "/wall/calendar?view=agenda&date=2027-06-20";
  const wall = await replaceWithNewPage(paired, origin + agenda);
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").fill("Dentist");
  await wall.getByLabel("Start", { exact: true }).fill("2027-06-23T09:00");
  await wall.getByLabel("End", { exact: true }).fill("2027-06-23T10:00");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();

  await wall.getByRole("link", { name: "Dentist" }).click();
  await wall.getByRole("heading", { name: "Dentist" }).waitFor();
  await wall.getByRole("link", { name: "Edit", exact: true }).click();
  await wall.getByRole("heading", { name: "Edit event" }).waitFor();
  await wall.getByLabel("Title").fill("Dentist checkup");
  // Moved into another month, the event still leads back to the agenda it was opened from.
  await wall.getByLabel("Start", { exact: true }).fill("2027-08-02T09:00");
  await wall.getByLabel("End", { exact: true }).fill("2027-08-02T10:00");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();

  await wall.getByRole("heading", { name: "June 20 – July 17, 2027" }).waitFor();
  assert.match(wall.url(), new RegExp(`^${origin}${agenda.replace(/[?]/g, "\\?")}&saved=[0-9a-f-]{36}$`));
});

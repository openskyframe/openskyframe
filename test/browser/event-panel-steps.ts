// What a test does with the panel an event is added, edited or deleted in, for the Firefox tests of the panel
// (event-panel.test.ts) and of what it keeps of an unfinished event (event-panel-drafts.test.ts).
import assert from "node:assert/strict";
import type { Page } from "playwright-core";

export const june = "/wall/calendar?month=2027-06";
export const wallScreen = { width: 1920, height: 1080 };
export const dialog = (wall: Page, name: string) => wall.getByRole("dialog", { name, exact: true });
export const calendarShown = (wall: Page) => wall.locator("[data-paired-calendar]").waitFor();

export async function openAdd(wall: Page) {
  await wall.getByRole("link", { name: "Add event" }).click();
  await dialog(wall, "Add event").waitFor();
  await wall.getByLabel("Title").waitFor();
}

export async function addEvent(wall: Page, title: string, day: string) {
  await openAdd(wall);
  await wall.getByLabel("Title").fill(title);
  await wall.getByLabel("Start", { exact: true }).fill(`${day}T10:00`);
  await wall.getByLabel("End", { exact: true }).fill(`${day}T11:00`);
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
}

export const storedDrafts = (wall: Page) => wall.evaluate(() => sessionStorage.getItem("openskyframe.wall.eventDrafts"));

/** Types a title into the open form and closes it with Escape, which keeps it. */
export async function keepTyped(wall: Page, title: string) {
  await wall.getByLabel("Title").fill(title);
  await wall.keyboard.press("Escape");
  await calendarShown(wall);
  assert.match(await storedDrafts(wall) ?? "", new RegExp(title));
}

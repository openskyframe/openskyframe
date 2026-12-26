// The profile filter in a browser: its buttons pressed with a pointer and with the keyboard, read by their pressed
// states, and a filtered wall display that loses its server and shows the filtered calendar it kept.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

const june = "/wall/calendar?month=2027-06";

/** A wall display with Parent and Teen, and June holding a choir practice for Teen, a dentist visit for Parent and a bin day for no one. */
async function filteredWall(t: Parameters<typeof pairedEditingWall>[0]) {
  const setup = await pairedEditingWall(t);
  const { admin, origin } = setup;
  await admin.goto(origin + "/admin/profiles");
  for (const name of ["Parent", "Teen"]) {
    await admin.getByLabel("Name", { exact: true }).fill(name);
    await admin.getByRole("button", { name: "Add profile" }).click();
    await admin.getByRole("link", { name: `Edit ${name}` }).waitFor();
  }
  // The paired page is a live month view, so June opens in a new page (see replaceWithNewPage).
  const wall = await replaceWithNewPage(setup.wall, origin + june);
  for (const [title, profile] of [["Choir practice", "Teen"], ["Dentist", "Parent"], ["Bin day", undefined]] as const) {
    await wall.goto(origin + "/wall/events/new?month=2027-06");
    await wall.getByLabel("Title").fill(title);
    if (profile) await wall.getByRole("group", { name: "For", exact: true }).getByRole("checkbox", { name: profile, exact: true }).check();
    await wall.getByRole("button", { name: "Save event" }).click();
    await wall.getByText("Event saved.", { exact: true }).waitFor();
  }
  return { ...setup, wall };
}

/** Each filter button's accessible name and whether it is pressed, in order. */
async function pressedStates(wall: Page) {
  // The live month view is revealed once its script has kept its calendar: until then no button is exposed.
  const bar = wall.getByRole("form", { name: "Profile filter" });
  await bar.waitFor();
  const buttons = bar.getByRole("button");
  const states: [string, string | null][] = [];
  for (const button of await buttons.all()) {
    states.push([await button.getAttribute("aria-label") ?? (await button.innerText()), await button.getAttribute("aria-pressed")]);
  }
  return states;
}

async function cardTitles(wall: Page) {
  return wall.locator(".calendar .events > li .event-title").allInnerTexts();
}

test("a profile is hidden by a tap on its button and shown again from the keyboard, with the pressed states, the line that says what is hidden and the cards read at each step", { timeout: 120_000 }, async (t) => {
  const { wall } = await filteredWall(t);
  const status = wall.locator(".profile-filter-status");
  assert.deepEqual(await pressedStates(wall), [
    ["Hide events for Parent", "true"], ["Hide events for Teen", "true"], ["Hide events with no profile", "true"],
  ]);
  assert.deepEqual((await cardTitles(wall)).sort(), ["Bin day", "Choir practice", "Dentist"]);
  assert.equal(await status.count(), 0);

  await wall.getByRole("button", { name: "Hide events for Teen" }).click();
  await wall.getByText("Hidden: events for Teen.", { exact: true }).waitFor();

  assert.deepEqual(await pressedStates(wall), [
    ["Hide events for Parent", "true"], ["Teen hidden, show events for Teen", "false"], ["Hide events with no profile", "true"], ["Show everyone", null],
  ]);
  assert.match(await wall.getByRole("button", { name: "Teen hidden, show events for Teen" }).innerText(), /^Teen\s+hidden$/);
  assert.deepEqual((await cardTitles(wall)).sort(), ["Bin day", "Dentist"]);

  // From the keyboard: Tab reaches the button, and Space presses it.
  const showTeen = wall.getByRole("button", { name: "Teen hidden, show events for Teen" });
  await wall.getByRole("button", { name: "Hide events for Parent" }).focus();
  await wall.keyboard.press("Tab");
  assert.equal(await showTeen.evaluate((button) => button === document.activeElement), true);
  await wall.keyboard.press("Space");
  await status.waitFor({ state: "detached" });

  assert.deepEqual(await pressedStates(wall), [
    ["Hide events for Parent", "true"], ["Hide events for Teen", "true"], ["Hide events with no profile", "true"],
  ]);
  assert.deepEqual((await cardTitles(wall)).sort(), ["Bin day", "Choir practice", "Dentist"]);
});

test("a filtered wall display that loses its server shows the filtered calendar it kept: the hidden profile's events absent, the others without their labels, which the month leaves to their details (#134), and the line that says what is hidden", { timeout: 120_000 }, async (t) => {
  const { wall, display } = await filteredWall(t);
  await wall.getByRole("button", { name: "Hide events for Teen" }).click();
  await wall.getByText("Hidden: events for Teen.", { exact: true }).waitFor();
  await wall.getByRole("link", { name: "Dentist" }).waitFor();

  await display.setOffline(true);
  await wall.getByText("Disconnected · Calendar read-only").waitFor({ timeout: 25_000 });
  await wall.getByText("Dentist", { exact: true }).waitFor();

  assert.equal(await wall.getByText("Hidden: events for Teen.", { exact: true }).count(), 1);
  assert.equal(await wall.getByText("Choir practice", { exact: true }).count(), 0);
  assert.deepEqual((await cardTitles(wall)).sort(), ["Bin day", "Dentist"]);
  assert.equal(await wall.getByRole("list", { name: "For", exact: true }).count(), 0);
  // The bar is not part of the calendar the display kept, and the disconnected calendar page has no form.
  assert.equal(await wall.locator("form").count(), 0);
});

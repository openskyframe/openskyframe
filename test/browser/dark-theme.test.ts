import assert from "node:assert/strict";
import { test } from "node:test";
import type { Locator } from "playwright-core";
import { themes } from "../../src/design-tokens.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

// What an element looks like apart from its colours, read from what Firefox computed: its border and its shadow's
// geometry, its weight, its corners, whether it holds a figure, and the role it is announced with.
function shape(element: Locator) {
  return element.evaluate((element) => {
    const style = getComputedStyle(element);
    const withoutColours = (value: string) => value.replace(/rgba?\([^)]*\)/g, "").trim();
    return [style.borderTopStyle, style.borderTopWidth, withoutColours(style.boxShadow), style.fontWeight, style.borderTopLeftRadius,
      element.textContent?.trim() ? "figure" : "no figure", element.getAttribute("role") ?? ""].join(" | ");
  });
}

const background = (element: Locator) => element.evaluate((element) => getComputedStyle(element).backgroundColor);
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;

test("in a browser that asks for a dark colour scheme, today, a date outside the month, a weekend, and success, warning and error messages are told apart by more than colour, and fields, selects, checkboxes and date and time pickers are drawn dark", { timeout: 120_000 }, async (t) => {
  const { admin, wall: paired, origin, display } = await pairedEditingWall(t, { colorScheme: "dark", viewport: { width: 1920, height: 1080 } });
  const wall = await replaceWithNewPage(paired);

  // The current month: today, the days around it, and the days of the months before and after.
  await wall.goto(origin + "/wall/calendar");
  await wall.locator(".day-number[aria-current]").waitFor();
  assert.equal(await background(wall.locator("html")), rgb(themes.dark["color.background"]));
  const today = wall.locator("td:has(.day-number[aria-current])");
  const weekday = wall.locator("td:not(:first-child, :last-child, .outside):not(:has(.day-number[aria-current]))").first();
  const weekend = wall.locator("td:first-child:not(.outside):not(:has(.day-number[aria-current]))").first();
  const outside = wall.locator("td.outside").first();
  assert.notEqual(await shape(today), await shape(weekday), "Expected today's day told from another by more than colour");
  assert.notEqual(await shape(today.locator(".day-number")), await shape(weekday.locator(".day-number")), "Expected today's figure told from another by more than colour");
  assert.notEqual(await shape(weekend.locator(".day-number")), await shape(weekday.locator(".day-number")), "Expected a weekend's figure told from a weekday's by more than colour");
  assert.notEqual(await shape(wall.locator("th").first()), await shape(wall.locator("th").nth(1)), "Expected a weekend's name told from a weekday's by more than colour");
  if (await outside.count()) assert.notEqual(await shape(outside), await shape(weekday), "Expected a date outside the month told apart by more than colour");
  // A month that begins mid-week always has dates outside it: June 2027 begins on a Tuesday.
  await wall.goto(origin + "/wall/calendar?month=2027-06");
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();
  const june = { outside: wall.locator("td.outside").first(), inside: wall.locator("td:not(:first-child, :last-child, .outside)").first() };
  assert.notEqual(await shape(june.outside), await shape(june.inside), "Expected a date outside the month told apart by more than colour");

  // Every kind of field the add form has is drawn by the browser in the dark scheme, its pickers among them.
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").waitFor();
  await wall.getByRole("combobox", { name: "Repeats", exact: true }).selectOption({ label: "Weekly" });
  await wall.getByRole("checkbox", { name: "Monday" }).waitFor();
  const schemes = await wall.evaluate(() => Object.fromEntries(
    ["input[type=text], input:not([type])", "input[type=datetime-local]", "select", "textarea", "input[type=checkbox]"]
      .map((selector) => [selector, [...new Set([...document.querySelectorAll(selector)].map((field) => getComputedStyle(field).colorScheme))]])));
  await wall.getByLabel("Event type").selectOption("all-day");
  await wall.getByLabel("First day", { exact: true }).waitFor();
  schemes["input[type=date]"] = await wall.getByLabel("First day", { exact: true }).evaluate((field) => [getComputedStyle(field).colorScheme]);
  assert.deepEqual(schemes, Object.fromEntries(Object.keys(schemes).map((selector) => [selector, ["dark"]])));

  // A status message and an error message on Household administration, and the connection message on the
  // disconnected calendar page: each says what it is by its role and its look, not only by its colour.
  await admin.goto(origin + "/admin");
  await admin.getByRole("link", { name: "the wall display page" }).waitFor();
  await admin.getByRole("checkbox", { name: "Allow wall editing" }).check();
  await admin.getByRole("button", { name: "Save calendar settings" }).click();
  const success = admin.getByRole("status").filter({ hasText: "Calendar settings saved." });
  const successLook = await shape(success);
  await admin.getByLabel("Pairing code").fill("NOT-A-CODE");
  await admin.getByRole("button", { name: "Approve display" }).click();
  const errorLook = await shape(admin.getByRole("alert"));
  await wall.goto(origin + "/wall/calendar?month=2027-06");
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();
  await display.setOffline(true);
  await wall.getByText("Disconnected · Calendar read-only").waitFor({ timeout: 25_000 });
  const connection = wall.locator("[data-connection-message]");
  const warningLook = await shape(connection);
  assert.equal(new Set([successLook, errorLook, warningLook]).size, 3, `Expected three looks, got ${successLook}; ${errorLook}; ${warningLook}`);
  assert.equal(await background(wall.locator("html")), rgb(themes.dark["color.background"]));
});

// The household that the soak test's Firefox tests run against, and what they read of it before a run and after it.
import assert from "node:assert/strict";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { Page } from "playwright-core";
import { firefoxWallDisplay, type InstallationAdapter } from "../install-check.ts";
import type { InterruptionKind } from "../soak-run.ts";
import { pairedEditingWall, replaceWithNewPage, signInTestAdministrator } from "./support.ts";

/** The titles of the events the month view of today holds on each date that has any, those it does not draw as well. */
export async function eventsHeld(wall: Page, origin: string) {
  const page = await replaceWithNewPage(wall, origin + "/wall/calendar");
  const cells = await page.getByRole("cell").evaluateAll((elements) => elements.map((cell) => ({
    date: cell.querySelector("time.day-number")?.getAttribute("datetime") ?? "",
    titles: [...cell.querySelectorAll(".event-title")].map((title) => title.textContent ?? "").sort(),
  })));
  return { page, held: Object.fromEntries(cells.filter(({ titles }) => titles.length).map(({ date, titles }) => [date, titles])) };
}

/** Adds an event of an hour on the date given, as a member of the household does, and returns the wall display's page. */
export async function addEvent(wall: Page, origin: string, title: string, date: string) {
  const page = await replaceWithNewPage(wall, origin + "/wall/calendar");
  await page.getByRole("link", { name: "Add event", exact: true }).click();
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByLabel("Start", { exact: true }).fill(`${date}T09:00`);
  await page.getByLabel("End", { exact: true }).fill(`${date}T10:00`);
  await page.getByRole("button", { name: "Save event", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  return page;
}

export async function todayOf(wall: Page) {
  const today = await wall.locator('time.day-number[aria-current="date"]').getAttribute("datetime");
  assert.ok(today);
  return today;
}

/** What a run finds in Household administration, and may add to: whether wall editing is allowed, and the paired wall displays. */
export async function administered(admin: Page, origin: string) {
  await admin.goto(origin + "/admin");
  const signIn = admin.getByRole("heading", { name: "Administrator sign-in" });
  await signIn.or(admin.getByRole("heading", { name: "Household administration" })).first().waitFor();
  if (await signIn.count()) await signInTestAdministrator(admin);
  return {
    wallEditing: await admin.getByRole("checkbox", { name: "Allow wall editing" }).isChecked(),
    displays: await admin.getByRole("button", { name: /^Revoke wall display/ }).evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))),
  };
}

/**
 * A household whose today holds more events than the month view draws, among them those an earlier run of the soak test
 * left there, and which holds another of them on another date of the month, with events whose titles hold the words of
 * the controls and fields the soak test uses. Its wall displays may edit events, unless `wallEditing` is false.
 */
export async function householdWithEvents(t: TestContext, { wallEditing = true } = {}) {
  const household = await pairedEditingWall(t);
  const { admin, origin, dataDirectory } = household;
  let page = household.wall;
  const today = await todayOf(page);
  const another = today.slice(0, 8) + (today.endsWith("10") ? "20" : "10");
  for (const [title, date] of [["Soak event 1", today], ["Soak event 2", today], ["Soak event 2, moved", today], ["Dentist", today], ["Soak event 1", another],
    ["Title deeds", another], ["Add event invitations", another]]) {
    page = await addEvent(page, origin, title, date);
  }
  if (!wallEditing) {
    await admin.getByRole("checkbox", { name: "Allow wall editing" }).uncheck();
    await admin.getByRole("button", { name: "Save calendar settings" }).click();
    await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
  }
  const read = async () => {
    const calendar = await eventsHeld(page, origin);
    page = calendar.page;
    return { held: calendar.held, ...await administered(admin, origin) };
  };
  const before = await read();
  assert.deepEqual(before, {
    held: { [another]: ["Add event invitations", "Soak event 1", "Title deeds"], [today]: ["Dentist", "Soak event 1", "Soak event 2", "Soak event 2, moved"] },
    wallEditing, displays: ["Revoke wall display 1"],
  });
  return { ...household, certificateAuthority: join(dataDirectory, "..", "ca.pem"), before, after: read };
}

/** An installation path that these runs never use: they cause nothing on this machine. */
const untouched: InstallationAdapter = {
  setupCode: () => assert.fail("The soak test asked for the setup code of a claimed household"),
  restart: () => assert.fail("The soak test restarted the server"),
  stop: () => assert.fail("The soak test stopped the server"),
  start: () => assert.fail("The soak test started the server"),
};
/** What a rehearsal is asked for with, beside the household's address and certificate authority. */
export const rehearsal = {
  adapter: untouched, wallDisplay: firefoxWallDisplay, seed: 91, hours: 72, rehearsal: true, preventRecovery: false,
  recoverWithin: 60_000, kinds: ["client restart", "short network loss"] as InterruptionKind[],
};

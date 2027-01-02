import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BrowserContext } from "playwright-core";
import { startAdministrationServer } from "../../src/server.ts";
import { giveTime, ordinaryClock } from "./household-clock.ts";
import { assertPageStays, claimAndPairWall, launchTrustedFirefox, replaceWithNewPage, pairWall, testCertificates } from "./support.ts";

test("a paired wall creates timed and all-day events that persist across a server restart", { timeout: 60_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-event-browser-"));
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  let administrator: BrowserContext | undefined;
  let display: BrowserContext | undefined;
  t.after(async () => {
    await display?.close();
    await administrator?.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const certificates = testCertificates(directory);
  const { now } = ordinaryClock();
  const configuration = { directory: join(directory, "data"), host: "127.0.0.1", port: 0, ...certificates, now };
  server = await startAdministrationServer(configuration);
  const { origin, setupCode } = server;
  assert.ok(setupCode);
  administrator = await launchTrustedFirefox(join(directory, "admin-firefox"), certificates.caPath);
  display = await launchTrustedFirefox(join(directory, "wall-firefox"), certificates.caPath);
  await giveTime(display, now);
  const admin = await administrator.newPage();
  // The test opens each address of its own in a new page, so it never navigates a live wall page (see replaceWithNewPage).
  let wall = await display.newPage();
  await claimAndPairWall(admin, wall, origin, setupCode);

  const monthUrl = origin + "/wall/calendar?month=2027-06";
  const addEvent = () => wall.getByRole("link", { name: "Add event" });
  const saved = () => wall.getByRole("status").filter({ hasText: "Event saved." });
  wall = await replaceWithNewPage(wall, monthUrl);
  assert.equal(await addEvent().count(), 0);
  await admin.getByRole("checkbox", { name: "Allow wall editing" }).check();
  await admin.getByRole("button", { name: "Save calendar settings" }).click();
  await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
  wall = await replaceWithNewPage(wall, monthUrl);

  await addEvent().click();
  await wall.getByLabel("Title").fill("Cancelled appointment");
  await wall.getByRole("link", { name: "Cancel" }).click();
  await wall.locator("[data-paired-calendar]").getByText("No events this month.").waitFor();
  assert.equal(wall.url(), monthUrl);
  assert.equal(await saved().count(), 0);

  await addEvent().click();
  await wall.getByText("Native calendar", { exact: true }).waitFor();
  assert.equal(await wall.getByLabel("Event timezone").inputValue(), "America/Chicago");
  await wall.getByLabel("Event timezone").selectOption("America/New_York");
  await wall.getByLabel("Title").fill("Evening appointment");
  await wall.getByLabel("Start", { exact: true }).fill("2027-06-05T21:30");
  await wall.getByLabel("End", { exact: true }).fill("2027-06-05T20:30");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("alert").filter({ hasText: "The end must be after the start." }).waitFor();
  assert.equal(await saved().count(), 0);
  assert.equal(await wall.getByLabel("Title").inputValue(), "Evening appointment");

  await wall.getByLabel("End", { exact: true }).fill("2027-06-05T22:15");
  await wall.getByRole("button", { name: "Save event" }).click();
  await saved().waitFor();
  const timedCell = wall.getByRole("cell").filter({ has: wall.locator('time.day-number[datetime="2027-06-05"]') });
  await timedCell.getByText("Evening appointment", { exact: true }).waitFor();
  assert.equal(await timedCell.getByText("8:30 PM", { exact: true }).getAttribute("datetime"), "2027-06-06T01:30:00.000Z");

  await addEvent().click();
  await wall.getByLabel("Title").fill("Family day");
  await wall.getByLabel("Event type").selectOption("all-day");
  await wall.getByLabel("First day", { exact: true }).fill("2027-06-01");
  await wall.getByLabel("Last day", { exact: true }).fill("2027-06-01");
  await wall.getByRole("button", { name: "Save event" }).click();
  await saved().waitFor();
  const allDayCell = wall.getByRole("cell").filter({ has: wall.locator('time.day-number[datetime="2027-06-01"]') });
  await allDayCell.getByText("Family day", { exact: true }).waitFor();
  await allDayCell.getByText("All day", { exact: true }).waitFor();

  await server.close();
  server = undefined;
  server = await startAdministrationServer({ ...configuration, port: Number(new URL(origin).port) });
  wall = await replaceWithNewPage(wall, monthUrl);
  assert.equal(await wall.getByText("Evening appointment", { exact: true }).count(), 1);
  assert.equal(await wall.getByText("Family day", { exact: true }).count(), 1);
  assert.equal(await wall.getByText("Cancelled appointment", { exact: true }).count(), 0);
  assert.equal(await saved().count(), 0);
});

test("a wall display reviews an event another wall display changed before saving or deleting it, and is told when the event is gone", { timeout: 120_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-edit-browser-"));
  const host = process.env.OPENSKYFRAME_TEST_LAN_HOST ?? "127.0.0.1";
  const certificates = testCertificates(directory, host);
  const { now } = ordinaryClock();
  const configuration = { directory: join(directory, "data"), host, port: 0, ...certificates, now };
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  const contexts: BrowserContext[] = [];
  t.after(async () => {
    for (const context of contexts.reverse()) await context.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  server = await startAdministrationServer(configuration);
  const { origin, setupCode } = server;
  assert.ok(setupCode);
  for (const role of ["admin", "wall", "other-wall"]) {
    contexts.push(await launchTrustedFirefox(join(directory, role), certificates.caPath));
  }
  const [administrator, display, otherDisplay] = contexts;
  for (const wallBrowser of [display, otherDisplay]) await giveTime(wallBrowser, now);
  const admin = await administrator.newPage();
  // The test opens each address of its own in a new page, so it never navigates a live wall page (see replaceWithNewPage).
  let wall = await display.newPage();
  let other = await otherDisplay.newPage();
  await claimAndPairWall(admin, wall, origin, setupCode);
  await pairWall(admin, other, origin);
  async function allowWallEditing(enabled: boolean, visibility = "Full details") {
    await admin.getByLabel("Calendar visibility").selectOption({ label: visibility });
    await admin.getByRole("checkbox", { name: "Allow wall editing" }).setChecked(enabled);
    await admin.getByRole("button", { name: "Save calendar settings" }).click();
    await admin.getByText("Calendar settings saved.").waitFor();
  }
  await allowWallEditing(true);

  const june = origin + "/wall/calendar?month=2027-06";
  wall = await replaceWithNewPage(wall, june);
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").fill("Picnic");
  await wall.getByLabel("Event type").selectOption("all-day");
  await wall.getByLabel("First day", { exact: true }).fill("2027-06-19");
  await wall.getByLabel("Last day", { exact: true }).fill("2027-06-19");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByText("Event saved.", { exact: true }).waitFor();
  other = await replaceWithNewPage(other, june);

  const eventLink = () => wall.getByRole("link", { name: "Picnic" });
  // Event details ask the server about the event and revision they show as soon as they open.
  const detailsRequest = wall.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname === "/wall/snapshot" && url.searchParams.has("event");
  });
  await eventLink().focus();
  await eventLink().press("Enter");
  await wall.getByRole("heading", { name: "Picnic" }).waitFor();
  const asked = await detailsRequest;
  const about = new URL(asked.url()).searchParams;
  assert.equal(about.get("month"), "2027-06");
  assert.equal(about.get("event"), new URL(wall.url()).searchParams.get("event"));
  const detailsReply = await asked.response();
  assert.equal(detailsReply?.status(), 200);
  // The revision and the permission the page read from itself are the server's, so the page stays as it is.
  const { eventState, canEdit } = await detailsReply?.json();
  assert.deepEqual({ eventState, canEdit }, { eventState: "current", canEdit: true });
  await assertPageStays(wall);
  // Open event details are replaced by the server's current answer once another wall display has changed the event.
  const detailsUrl = wall.url();
  /** The page asks at once when its browser says it is online, so the test does not wait for the periodic request. */
  const askNow = () => wall.evaluate(() => { window.dispatchEvent(new Event("online")); });
  await other.getByRole("link", { name: "Picnic" }).click();
  await other.getByRole("link", { name: "Edit", exact: true }).click();
  await other.getByLabel("Notes").fill("Bring sunscreen");
  await other.getByRole("button", { name: "Save event" }).click();
  await other.getByText("Event saved.", { exact: true }).waitFor();
  assert.equal(await wall.getByText("Bring sunscreen", { exact: true }).count(), 0);
  await askNow();
  await wall.getByText("Bring sunscreen", { exact: true }).waitFor();
  assert.equal(wall.url(), detailsUrl);
  // The reloaded page shows the changed event's revision, so it stays again.
  await askNow();
  await assertPageStays(wall);
  // Event details give way to the month view once calendar visibility no longer shows them.
  await allowWallEditing(true, "Busy only");
  await askNow();
  await wall.waitForURL(june);
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();
  assert.equal(await wall.getByText("Bring sunscreen", { exact: true }).count(), 0);
  await allowWallEditing(true);
  wall = await replaceWithNewPage(wall, june);
  await eventLink().click();
  await wall.getByRole("heading", { name: "Picnic" }).waitFor();
  await wall.getByRole("link", { name: "Edit", exact: true }).click();
  await wall.getByLabel("Title").fill("Discard this draft");
  await wall.getByRole("link", { name: "Cancel" }).click();
  await eventLink().click();
  await wall.getByRole("heading", { name: "Picnic" }).waitFor();
  await wall.getByRole("link", { name: "Edit", exact: true }).click();
  await wall.getByLabel("Title").fill("July picnic");
  await wall.getByLabel("First day", { exact: true }).fill("2027-07-03");
  await wall.getByLabel("Last day", { exact: true }).fill("2027-07-03");

  await display.setOffline(true);
  await wall.getByText("Calendar connection lost. Saving is unavailable.").waitFor({ timeout: 25_000 });
  assert.equal(await wall.getByRole("button", { name: "Save event" }).isDisabled(), true);
  assert.equal(await wall.getByLabel("Title").isVisible(), true);
  assert.equal(await wall.getByLabel("Title").inputValue(), "July picnic");
  await wall.getByLabel("Notes").fill("Bring the kite");

  await other.getByRole("link", { name: "Picnic" }).click();
  await other.getByRole("link", { name: "Edit", exact: true }).click();
  await other.getByLabel("Title").fill("June picnic");
  await other.getByRole("button", { name: "Save event" }).click();
  await other.getByText("Event saved.", { exact: true }).waitFor();
  await display.setOffline(false);
  await wall.getByText("Another wall display changed this event.", { exact: true }).waitFor();
  assert.equal(await wall.getByLabel("Title").inputValue(), "July picnic");
  assert.equal(await wall.getByLabel("Notes").inputValue(), "Bring the kite");
  // The review is offered even with a required field empty.
  await wall.getByLabel("Title").fill("");
  await wall.getByRole("button", { name: "Review current event" }).click();
  await wall.getByRole("heading", { name: "Current event" }).waitFor();
  await wall.getByRole("dialog").getByText("June picnic", { exact: true }).waitFor();
  assert.equal(await wall.getByLabel("Title").inputValue(), "");
  assert.equal(await wall.getByLabel("First day", { exact: true }).inputValue(), "2027-07-03");
  assert.equal(await wall.getByLabel("Last day", { exact: true }).inputValue(), "2027-07-03");
  await wall.getByLabel("Title").fill("July picnic");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByText("Event saved.", { exact: true }).waitFor();
  await wall.getByRole("heading", { name: "July 2027" }).waitFor();
  await wall.getByRole("link", { name: "July picnic" }).waitFor();

  const july = origin + "/wall/calendar?month=2027-07";
  other = await replaceWithNewPage(other, july);

  await wall.getByRole("link", { name: "July picnic" }).click();
  await wall.getByRole("link", { name: "Delete", exact: true }).click();
  await wall.getByRole("heading", { name: "Delete event" }).waitFor();
  await wall.getByRole("heading", { name: "July picnic" }).waitFor();
  const confirmDeletion = wall.getByRole("button", { name: "Delete event" });
  await confirmDeletion.waitFor();

  await display.setOffline(true);
  await wall.getByText("Calendar connection lost. Deleting is unavailable.").waitFor({ timeout: 25_000 });
  assert.equal(await confirmDeletion.isDisabled(), true);
  assert.equal(await wall.getByRole("heading", { name: "July picnic" }).isVisible(), false);
  await other.getByRole("link", { name: "July picnic" }).click();
  await other.getByRole("link", { name: "Edit", exact: true }).click();
  await other.getByLabel("Notes").fill("Moved near the playground");
  await other.getByRole("button", { name: "Save event" }).click();
  await other.getByText("Event saved.", { exact: true }).waitFor();
  await other.getByRole("link", { name: "July picnic" }).click();
  await other.getByRole("link", { name: "Edit", exact: true }).click();
  await other.getByLabel("Title").fill("Pending edit");
  await display.setOffline(false);
  await wall.getByText("Another wall display changed this event.", { exact: true }).waitFor();
  await wall.getByRole("button", { name: "Review current event" }).click();
  await wall.getByRole("alert").filter({ hasText: "Another wall display changed this event. Review the current event before confirming deletion." }).waitFor();
  await wall.getByText("Moved near the playground", { exact: true }).waitFor();
  // A second page of the display beside the delete confirmation, which stays open: there is no live page to replace.
  const calendar = await display.newPage();
  await calendar.goto(july);
  await calendar.getByRole("link", { name: "July picnic" }).click();
  await calendar.getByRole("link", { name: "Delete", exact: true }).click();
  await calendar.getByRole("button", { name: "Delete event" }).waitFor();
  assert.equal(await other.getByRole("link", { name: "Return to the calendar" }).count(), 0);
  await confirmDeletion.click();
  await wall.getByText("Event deleted.", { exact: true }).waitFor();
  assert.equal(await wall.getByRole("link", { name: "July picnic" }).count(), 0);
  // A form asks the server at once when its browser comes back online, so neither waits for its next periodic request.
  for (const browser of [display, otherDisplay]) {
    await browser.setOffline(true);
    await browser.setOffline(false);
  }
  for (const [page, submit] of [[other, "Save event"], [calendar, "Delete event"]] as const) {
    await page.getByText("Event no longer available.").waitFor({ timeout: 25_000 });
    assert.equal(await page.getByRole("button", { name: submit }).isDisabled(), true);
    const returnLink = page.getByRole("link", { name: "Return to the calendar" });
    assert.equal(await returnLink.getAttribute("target"), null);
    await returnLink.focus();
    await returnLink.press("Enter");
    await page.getByRole("heading", { name: "July 2027" }).waitFor();
    assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, "/wall/calendar?month=2027-07");
  }
});

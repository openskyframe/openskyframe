import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BrowserContext } from "playwright-core";
import { startAdministrationServer } from "../../src/server.ts";
import { claimAndPairWall, launchTrustedFirefox, pairWall, testCertificates } from "./support.ts";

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
  const configuration = { directory: join(directory, "data"), host: "127.0.0.1", port: 0, ...certificates };
  server = await startAdministrationServer(configuration);
  const { origin, setupCode } = server;
  assert.ok(setupCode);
  administrator = await launchTrustedFirefox(join(directory, "admin-firefox"), certificates.caPath);
  display = await launchTrustedFirefox(join(directory, "wall-firefox"), certificates.caPath);
  const admin = await administrator.newPage();
  const wall = await display.newPage();
  await claimAndPairWall(admin, wall, origin, setupCode);

  const monthUrl = origin + "/wall/calendar?month=2027-06";
  const addEvent = wall.getByRole("link", { name: "Add event" });
  const saved = wall.getByRole("status").filter({ hasText: "Event saved." });
  await wall.goto(monthUrl);
  assert.equal(await addEvent.count(), 0);
  await admin.getByRole("checkbox", { name: "Allow wall editing" }).check();
  await admin.getByRole("button", { name: "Save calendar settings" }).click();
  await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
  await wall.reload();

  await addEvent.click();
  await wall.getByLabel("Title").fill("Cancelled appointment");
  await wall.getByRole("link", { name: "Cancel" }).click();
  assert.equal(wall.url(), monthUrl);
  await wall.getByText("No events this month.").waitFor();
  assert.equal(await saved.count(), 0);

  await addEvent.click();
  await wall.getByText("Native calendar", { exact: true }).waitFor();
  assert.equal(await wall.getByLabel("Event timezone").inputValue(), "America/Chicago");
  await wall.getByLabel("Event timezone").selectOption("America/New_York");
  await wall.getByLabel("Title").fill("Evening appointment");
  await wall.getByLabel("Start", { exact: true }).fill("2027-06-05T21:30");
  await wall.getByLabel("End", { exact: true }).fill("2027-06-05T20:30");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("alert").filter({ hasText: "The end must be after the start." }).waitFor();
  assert.equal(await saved.count(), 0);
  assert.equal(await wall.getByLabel("Title").inputValue(), "Evening appointment");

  await wall.getByLabel("End", { exact: true }).fill("2027-06-05T22:15");
  await wall.getByRole("button", { name: "Save event" }).click();
  await saved.waitFor();
  const timedCell = wall.getByRole("cell").filter({ has: wall.locator('time.day-number[datetime="2027-06-05"]') });
  await timedCell.getByText("Evening appointment", { exact: true }).waitFor();
  assert.equal(await timedCell.getByText("8:30 PM", { exact: true }).getAttribute("datetime"), "2027-06-06T01:30:00.000Z");

  await addEvent.click();
  await wall.getByLabel("Title").fill("Family day");
  await wall.getByLabel("Event type").selectOption("all-day");
  await wall.getByLabel("Date", { exact: true }).fill("2027-06-01");
  await wall.getByRole("button", { name: "Save event" }).click();
  await saved.waitFor();
  const allDayCell = wall.getByRole("cell").filter({ has: wall.locator('time.day-number[datetime="2027-06-01"]') });
  await allDayCell.getByText("Family day", { exact: true }).waitFor();
  await allDayCell.getByText("All day", { exact: true }).waitFor();

  await server.close();
  server = undefined;
  server = await startAdministrationServer({ ...configuration, port: Number(new URL(origin).port) });
  await wall.goto(monthUrl);
  assert.equal(await wall.getByText("Evening appointment", { exact: true }).count(), 1);
  assert.equal(await wall.getByText("Family day", { exact: true }).count(), 1);
  assert.equal(await wall.getByText("Cancelled appointment", { exact: true }).count(), 0);
  assert.equal(await saved.count(), 0);
});

test("paired walls review stale edits and deletions and save native changes after reconnecting", { timeout: 120_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-edit-browser-"));
  const host = process.env.OPENSKYFRAME_TEST_LAN_HOST ?? "127.0.0.1";
  const certificates = testCertificates(directory, host);
  const configuration = { directory: join(directory, "data"), host, port: 0, ...certificates };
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
  const admin = await administrator.newPage();
  const wall = await display.newPage();
  const other = await otherDisplay.newPage();
  await claimAndPairWall(admin, wall, origin, setupCode);
  await pairWall(admin, other, origin);
  async function allowWallEditing(enabled: boolean) {
    await admin.getByRole("checkbox", { name: "Allow wall editing" }).setChecked(enabled);
    await admin.getByRole("button", { name: "Save calendar settings" }).click();
    await admin.getByText("Calendar settings saved.").waitFor();
  }
  await allowWallEditing(true);

  const june = origin + "/wall/calendar?month=2027-06";
  await wall.goto(june);
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").fill("Picnic");
  await wall.getByLabel("Event type").selectOption("all-day");
  await wall.getByLabel("Date", { exact: true }).fill("2027-06-19");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByText("Event saved.", { exact: true }).waitFor();
  await other.goto(june);

  const calendar = await display.newPage();
  await calendar.goto(june);
  await calendar.getByRole("link", { name: "Picnic" }).waitFor();
  const eventLink = wall.getByRole("link", { name: "Picnic" });
  await eventLink.focus();
  await eventLink.press("Enter");
  await wall.getByRole("heading", { name: "Picnic" }).waitFor();
  await wall.getByRole("link", { name: "Edit", exact: true }).click();
  await wall.getByLabel("Title").fill("Discard this draft");
  await wall.getByRole("link", { name: "Cancel" }).click();
  await wall.getByRole("heading", { name: "Picnic" }).waitFor();
  await wall.getByRole("link", { name: "Edit", exact: true }).click();
  await wall.getByLabel("Title").fill("July picnic");
  await wall.getByLabel("Date", { exact: true }).fill("2027-07-03");

  await wall.route("**/wall/snapshot?**", (route) => route.fulfill({ status: 503 }));
  await wall.getByRole("button", { name: "Save event" }).click();
  const serverUnavailable = wall.getByText("The calendar server is unavailable. Saving is paused.");
  await serverUnavailable.waitFor({ timeout: 25_000 });
  assert.equal(await wall.getByRole("button", { name: "Save event" }).isDisabled(), true);
  assert.equal(await wall.getByLabel("Title").isVisible(), true);
  assert.equal(await wall.getByLabel("Title").inputValue(), "July picnic");
  await wall.unroute("**/wall/snapshot?**");
  await serverUnavailable.waitFor({ state: "hidden", timeout: 25_000 });
  assert.equal(await wall.getByLabel("Date", { exact: true }).inputValue(), "2027-07-03");

  await wall.route("**/wall/events/edit?**", async (route) => {
    assert.equal(route.request().method(), "POST");
    await route.abort();
    await display.setOffline(true);
  }, { times: 1 });
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByText("Calendar connection lost. Saving is unavailable.").waitFor({ timeout: 25_000 });
  assert.equal(await wall.getByRole("button", { name: "Save event" }).isDisabled(), true);
  assert.equal(await wall.getByLabel("Title").isVisible(), true);
  assert.equal(await wall.getByLabel("Title").inputValue(), "July picnic");
  await wall.getByLabel("Notes").fill("Bring the kite");
  await calendar.getByText("Disconnected · Read-only").waitFor({ timeout: 25_000 });
  await calendar.getByText("Picnic", { exact: true }).waitFor();
  assert.equal(await calendar.getByRole("link", { name: "Picnic" }).count(), 0);

  await other.getByRole("link", { name: "Picnic" }).click();
  await other.getByRole("link", { name: "Edit", exact: true }).click();
  await other.getByLabel("Title").fill("June picnic");
  await other.getByRole("button", { name: "Save event" }).click();
  await other.getByText("Event saved.", { exact: true }).waitFor();
  await allowWallEditing(false);
  await display.setOffline(false);
  await wall.getByText("Calendar is read-only. Saving is unavailable.").waitFor();
  assert.equal(await wall.getByLabel("Title").inputValue(), "July picnic");
  assert.equal(await wall.getByLabel("Notes").inputValue(), "Bring the kite");
  await allowWallEditing(true);
  await wall.getByLabel("Title").fill("");
  await wall.getByRole("button", { name: "Review current event" }).click();
  await wall.getByRole("heading", { name: "Current event" }).waitFor();
  await wall.getByText("June picnic", { exact: true }).waitFor();
  assert.equal(await wall.getByLabel("Title").inputValue(), "");
  assert.equal(await wall.getByLabel("Date", { exact: true }).inputValue(), "2027-07-03");
  await wall.getByLabel("Title").fill("July picnic");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByText("Event saved.", { exact: true }).waitFor();
  await wall.getByRole("heading", { name: "July 2027" }).waitFor();
  await wall.getByRole("link", { name: "July picnic" }).waitFor();

  await server.close();
  server = undefined;
  server = await startAdministrationServer({ ...configuration, port: Number(new URL(origin).port) });
  const july = origin + "/wall/calendar?month=2027-07";
  await wall.goto(july);
  assert.equal(await wall.getByRole("link", { name: "July picnic" }).count(), 1);
  await wall.goto(june);
  assert.equal(await wall.getByRole("link", { name: "June picnic" }).count(), 0);
  await wall.goto(july);
  await other.goto(july);

  await wall.getByRole("link", { name: "July picnic" }).click();
  const deleteLink = wall.getByRole("link", { name: "Delete", exact: true });
  await deleteLink.focus();
  await deleteLink.press("Enter");
  await wall.getByRole("heading", { name: "Delete event" }).waitFor();
  await wall.getByRole("heading", { name: "July picnic" }).waitFor();
  await wall.getByText("Native calendar", { exact: true }).waitFor();
  await wall.getByRole("link", { name: "Cancel", exact: true }).click();
  await wall.getByRole("heading", { name: "July picnic" }).waitFor();
  await deleteLink.click();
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
  await calendar.goto(july);
  await calendar.getByRole("link", { name: "July picnic" }).click();
  await calendar.getByRole("link", { name: "Delete", exact: true }).click();
  await calendar.getByRole("button", { name: "Delete event" }).waitFor();
  assert.equal(await other.getByRole("link", { name: "Return to the calendar" }).count(), 0);
  await confirmDeletion.click();
  await wall.getByText("Event deleted.", { exact: true }).waitFor();
  assert.equal(await wall.getByRole("link", { name: "July picnic" }).count(), 0);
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

  await server.close();
  server = undefined;
  server = await startAdministrationServer({ ...configuration, port: Number(new URL(origin).port) });
  await wall.goto(july);
  await wall.getByText("No events this month.", { exact: true }).waitFor();
});

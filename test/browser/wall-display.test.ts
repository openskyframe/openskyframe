import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { firefox, type BrowserContext } from "playwright-core";
import { startAdministrationServer } from "../../src/server.ts";
import { giveTime, ordinaryClock } from "./household-clock.ts";
import { claimAndPairWall, launchTrustedFirefox, replaceWithNewPage, testCertificates } from "./support.ts";

test("separate trusted browser profiles pair, enforce calendar visibility and permissions, and reopen the calendar", { timeout: 60_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-wall-browser-"));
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
  const dataDirectory = join(directory, "data");
  const { now } = ordinaryClock();
  server = await startAdministrationServer({
    directory: dataDirectory, host: "127.0.0.1", port: 0, ...certificates, now,
  });
  const { origin, setupCode } = server;
  assert.ok(setupCode);
  const wallProfile = join(directory, "wall-firefox");
  administrator = await launchTrustedFirefox(join(directory, "admin-firefox"), certificates.caPath);
  display = await launchTrustedFirefox(wallProfile, certificates.caPath);
  await giveTime(display, now);
  const admin = await administrator.newPage();
  // From pairing on, the test never navigates a live wall page itself: it replaces it with a new page (see replaceWithNewPage).
  let wall = await display.newPage();
  assert.equal((await wall.goto(origin + "/wall/calendar"))?.status(), 403);
  await claimAndPairWall(admin, wall, origin, setupCode);
  await wall.getByText("No events this month.").waitFor();
  const currentMonth = await wall.getByRole("heading", { level: 1 }).innerText();
  await wall.getByRole("link", { name: "Previous month" }).click();
  assert.notEqual(await wall.getByRole("heading", { level: 1 }).innerText(), currentMonth);
  await wall.getByRole("link", { name: "Next month" }).click();
  await wall.getByRole("heading", { name: currentMonth }).waitFor();
  await wall.getByRole("link", { name: "Previous month" }).click();
  await wall.getByRole("link", { name: "Today" }).click();
  await wall.getByRole("heading", { name: currentMonth }).waitFor();

  // Seed an event after exercising the empty month view. The event editor is a separate issue.
  const database = new DatabaseSync(join(dataDirectory, "household.sqlite3"));
  try {
    database.prepare(`
      INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location)
      VALUES (?, 'timed', ?, ?, ?, ?, ?)
    `).run("private-event-id", "2027-05-14T15:00:00.000Z", "2027-05-14T16:00:00.000Z",
      "Planning <session>", "Bring the household budget", "West meeting room");
  } finally {
    database.close();
  }

  const calendarUrl = origin + "/wall/calendar?month=2027-05";
  async function calendarBody() {
    wall = await replaceWithNewPage(wall);
    const response = await wall.goto(calendarUrl);
    assert.ok(response);
    assert.equal(response.status(), 200);
    assert.equal(response.headers()["cache-control"], "no-store");
    return response.text();
  }

  const visibility = admin.getByLabel("Calendar visibility");
  const grant = admin.getByRole("checkbox", { name: "Allow wall editing" });
  const saveSettings = async () => {
    await admin.getByRole("button", { name: "Save calendar settings" }).click();
    await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
  };

  await visibility.selectOption({ label: "Full details" });
  assert.equal(await grant.isChecked(), false);
  await saveSettings();
  const fullDetails = await calendarBody();
  await wall.getByText("Calendar read-only", { exact: true }).waitFor();
  await wall.getByText("Planning <session>", { exact: true }).click();
  await wall.getByText("Bring the household budget").waitFor();
  await wall.getByText("West meeting room").waitFor();
  assert.match(fullDetails, /Planning &lt;session&gt;/);
  // The month's entry is one line, its notes and location left to its details, which its link opens (#134).
  assert.doesNotMatch(fullDetails, /Bring the household budget|West meeting room/);

  const deniedStatus = await wall.evaluate(async () => {
    const response = await fetch("/admin/calendar", {
      method: "POST",
      body: new URLSearchParams({ visibility: "hidden", wallEditing: "on" }),
    });
    return response.status;
  });
  assert.equal(deniedStatus, 403);
  await calendarBody();
  await wall.getByText("Planning <session>", { exact: true }).waitFor();
  await wall.getByText("Calendar read-only", { exact: true }).waitFor();

  await grant.check();
  await saveSettings();
  await calendarBody();
  await wall.getByText("Calendar editing permitted", { exact: true }).waitFor();

  const eventTiming = ["2027-05-14T15:00:00.000Z", "2027-05-14T16:00:00.000Z"];
  const privateDetails = ["private-event-id", "Planning", "household budget", "West meeting room"];
  await visibility.selectOption({ label: "Busy only" });
  await saveSettings();
  assert.equal(await grant.isChecked(), true);
  const busy = await calendarBody();
  await wall.getByText("Calendar read-only", { exact: true }).waitFor();
  await wall.getByText("Busy", { exact: true }).waitFor();
  // The month's entry is one line, its start and "Busy" (#134).
  await wall.getByText("10:00 AM", { exact: true }).waitFor();
  assert.ok(busy.includes(eventTiming[0]), eventTiming[0]);
  for (const value of privateDetails) assert.ok(!busy.includes(value), value);

  await visibility.selectOption({ label: "Hidden" });
  await saveSettings();
  assert.equal(await grant.isChecked(), true);
  const hidden = await calendarBody();
  await wall.getByText("Calendar read-only", { exact: true }).waitFor();
  assert.equal(await wall.getByText("Busy", { exact: true }).count(), 0);
  for (const value of [...eventTiming, ...privateDetails]) assert.ok(!hidden.includes(value), value);

  await visibility.selectOption({ label: "Full details" });
  await saveSettings();
  assert.equal(await grant.isChecked(), true);
  await calendarBody();
  await wall.getByText("Calendar editing permitted", { exact: true }).waitFor();
  await wall.getByText("Planning <session>", { exact: true }).waitFor();

  wall = await replaceWithNewPage(wall, origin + "/admin");
  await wall.getByRole("heading", { name: "Administrator sign-in" }).waitFor();
  await display.close();
  display = undefined;
  display = await firefox.launchPersistentContext(wallProfile, { ignoreHTTPSErrors: false });
  await giveTime(display, now);
  let restartedWall = await display.newPage();
  await restartedWall.goto(origin);
  await restartedWall.getByRole("heading", { name: currentMonth }).waitFor();
  assert.equal(await restartedWall.getByLabel("Server URL").count(), 0);

  await admin.getByRole("button", { name: "Revoke wall display 1" }).click();
  restartedWall = await replaceWithNewPage(restartedWall, restartedWall.url());
  await restartedWall.getByRole("heading", { name: "Connect this wall display" }).waitFor();
  const savedAddress = restartedWall.getByLabel("Server URL");
  await restartedWall.waitForFunction(
    (expected) => document.querySelector<HTMLInputElement>('input[name="serverUrl"]')?.value === expected,
    origin,
  );
  assert.equal(await savedAddress.inputValue(), origin);
});

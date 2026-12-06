import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { firefox, type BrowserContext } from "playwright-core";
import { startAdministrationServer } from "../../src/server.ts";
import { launchTrustedFirefox, testCertificates } from "./support.ts";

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
  server = await startAdministrationServer({
    directory: dataDirectory, host: "127.0.0.1", port: 0, ...certificates,
  });
  const { origin, setupCode } = server;
  assert.ok(setupCode);
  const wallUrl = origin + "/wall";
  const wallProfile = join(directory, "wall-firefox");
  administrator = await launchTrustedFirefox(join(directory, "admin-firefox"), certificates.caPath);
  display = await launchTrustedFirefox(wallProfile, certificates.caPath);
  const admin = await administrator.newPage();
  const wall = await display.newPage();
  const password = "window garden night lamp";

  await admin.goto(origin);
  await admin.getByLabel("Setup code").fill(setupCode);
  await admin.getByLabel("Administrator password").fill(password);
  await admin.getByLabel("Household timezone").selectOption("America/Chicago");
  await admin.getByRole("button", { name: "Create administrator" }).click();
  await admin.getByRole("heading", { name: "Administrator sign-in" }).waitFor();
  await admin.getByLabel("Administrator password").fill(password);
  await admin.getByRole("button", { name: "Sign in" }).click();

  assert.equal((await wall.goto(origin + "/wall/calendar"))?.status(), 403);
  await wall.goto(wallUrl);
  await wall.getByLabel("Server URL").fill(origin);
  await wall.getByRole("button", { name: "Connect display" }).click();
  await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor();
  const pairingCode = (await wall.locator("code").innerText()).trim();
  await admin.getByLabel("Pairing code").fill(pairingCode);
  await admin.getByRole("button", { name: "Approve display" }).click();
  await admin.getByRole("status").filter({ hasText: "Wall display approved" }).waitFor();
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
  await wall.getByText("Read-only", { exact: true }).waitFor();
  await wall.getByText("Planning <session>", { exact: true }).click();
  await wall.getByText("Bring the household budget").waitFor();
  await wall.getByText("West meeting room").waitFor();
  assert.match(fullDetails, /Planning &lt;session&gt;/);
  assert.match(fullDetails, /Bring the household budget/);
  assert.match(fullDetails, /West meeting room/);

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
  await wall.getByText("Read-only", { exact: true }).waitFor();

  await grant.check();
  await saveSettings();
  await calendarBody();
  await wall.getByText("Wall editing permitted", { exact: true }).waitFor();

  const eventTiming = ["2027-05-14T15:00:00.000Z", "2027-05-14T16:00:00.000Z"];
  const privateDetails = ["private-event-id", "Planning", "household budget", "West meeting room"];
  await visibility.selectOption({ label: "Busy only" });
  await saveSettings();
  assert.equal(await grant.isChecked(), true);
  const busy = await calendarBody();
  await wall.getByText("Read-only", { exact: true }).waitFor();
  await wall.getByText("Busy", { exact: true }).waitFor();
  await wall.getByText("10:00 AM", { exact: true }).waitFor();
  await wall.getByText("11:00 AM", { exact: true }).waitFor();
  for (const value of eventTiming) assert.ok(busy.includes(value), value);
  for (const value of privateDetails) assert.ok(!busy.includes(value), value);

  await visibility.selectOption({ label: "Hidden" });
  await saveSettings();
  assert.equal(await grant.isChecked(), true);
  const hidden = await calendarBody();
  await wall.getByText("Read-only", { exact: true }).waitFor();
  assert.equal(await wall.getByText("Busy", { exact: true }).count(), 0);
  for (const value of [...eventTiming, ...privateDetails]) assert.ok(!hidden.includes(value), value);

  await visibility.selectOption({ label: "Full details" });
  await saveSettings();
  assert.equal(await grant.isChecked(), true);
  await calendarBody();
  await wall.getByText("Wall editing permitted", { exact: true }).waitFor();
  await wall.getByText("Planning <session>", { exact: true }).waitFor();

  await wall.goto(origin + "/admin");
  await wall.getByRole("heading", { name: "Administrator sign-in" }).waitFor();
  await display.close();
  display = undefined;
  display = await firefox.launchPersistentContext(wallProfile, { ignoreHTTPSErrors: false });
  const restartedWall = await display.newPage();
  await restartedWall.goto(origin);
  await restartedWall.getByRole("heading", { name: currentMonth }).waitFor();
  assert.equal(await restartedWall.getByLabel("Server URL").count(), 0);

  await admin.getByRole("button", { name: "Revoke wall display 1" }).click();
  assert.equal((await restartedWall.reload())?.status(), 403);
  await restartedWall.getByRole("link", { name: "Connect a wall display" }).click();
  const savedAddress = restartedWall.getByLabel("Server URL");
  await restartedWall.waitForFunction(
    (expected) => document.querySelector<HTMLInputElement>('input[name="serverUrl"]')?.value === expected,
    origin,
  );
  assert.equal(await savedAddress.inputValue(), origin);
});

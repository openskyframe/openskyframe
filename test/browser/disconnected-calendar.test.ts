import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { firefox, type BrowserContext, type Page } from "playwright-core";
import { startAdministrationServer } from "../../src/server.ts";
import { claimAndPairWall, launchTrustedFirefox, testCertificates } from "./support.ts";

const storageKey = "openskyframe.disconnectedCalendar";
const eventTitle = "Planning session";
const eventNotes = "Bring the household budget";
const eventLocation = "West meeting room";
const eventStart = "2027-05-14T15:00:00.000Z";

async function storedSnapshot(page: Page, content: string) {
  await page.waitForFunction(({ key, content }) => {
    const raw = localStorage.getItem(key);
    return raw !== null && raw.includes(content);
  }, { key: storageKey, content });
  const raw = await page.evaluate((key) => localStorage.getItem(key), storageKey);
  assert.ok(raw);
  const { refreshedAt, expiresAt, requestedAt } = JSON.parse(raw);
  assert.equal(typeof refreshedAt, "number");
  assert.equal(typeof expiresAt, "number");
  assert.equal(typeof requestedAt, "number");
  return { raw, refreshedAt, expiresAt, requestedAt };
}

test("a paired display retains only the authorized snapshot through loss, restart, and expiry", { timeout: 90_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-disconnected-"));
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  let administrator: BrowserContext | undefined;
  let display: BrowserContext | undefined;
  t.after(async () => {
    await display?.close();
    await administrator?.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const dataDirectory = join(directory, "data");
  const certificates = testCertificates(directory);
  server = await startAdministrationServer({ directory: dataDirectory, host: "127.0.0.1", port: 0, ...certificates });
  const { origin, setupCode } = server;
  assert.ok(setupCode);
  const wallProfile = join(directory, "wall-firefox");
  administrator = await launchTrustedFirefox(join(directory, "admin-firefox"), certificates.caPath);
  display = await launchTrustedFirefox(wallProfile, certificates.caPath);
  const admin = await administrator.newPage();
  const wall = await display.newPage();
  const displayClock = () => new Date(Date.now() - 60 * 60 * 1000);
  await wall.clock.install({ time: displayClock() });
  await claimAndPairWall(admin, wall, origin, setupCode);

  const database = new DatabaseSync(join(dataDirectory, "household.sqlite3"));
  try {
    database.prepare(`
      INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location)
      VALUES ('private-snapshot-id', 'timed', ?, ?, ?, ?, ?)
    `).run(eventStart, "2027-05-14T16:00:00.000Z", eventTitle, eventNotes, eventLocation);
  } finally {
    database.close();
  }

  const monthUrl = origin + "/wall/calendar?month=2027-05";
  const setVisibility = async (label: string) => {
    await admin.getByLabel("Calendar visibility").selectOption({ label });
    await admin.getByRole("button", { name: "Save calendar settings" }).click();
    await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
    await wall.goto(monthUrl);
  };
  await admin.getByRole("checkbox", { name: "Allow wall editing" }).check();
  await setVisibility("Full details");
  const full = await storedSnapshot(wall, eventNotes);
  assert.ok(full.refreshedAt - full.requestedAt > 59 * 60 * 1000);
  assert.ok(full.raw.includes(eventTitle));
  assert.ok(full.raw.includes(eventLocation));
  assert.doesNotMatch(full.raw, /Add event|\/wall\/events|private-snapshot-id/);

  await setVisibility("Busy only");
  const busy = await storedSnapshot(wall, "Busy");
  assert.ok(busy.raw.includes(eventStart));
  for (const value of [eventTitle, eventNotes, eventLocation]) assert.ok(!busy.raw.includes(value), value);

  await setVisibility("Hidden");
  const hidden = await storedSnapshot(wall, "No events this month.");
  assert.ok(hidden.refreshedAt > busy.refreshedAt);
  for (const value of [eventTitle, eventNotes, eventLocation, "Busy", eventStart]) assert.ok(!hidden.raw.includes(value), value);

  await setVisibility("Full details");
  await wall.getByRole("link", { name: "Add event" }).waitFor();
  await storedSnapshot(wall, eventTitle);
  const editor = await display.newPage();
  await editor.clock.install({ time: displayClock() });
  await editor.goto(origin + "/wall/events/new?month=2027-05");
  await editor.getByLabel("Title").fill("An unsaved event");
  await server.close();
  server = undefined;
  await editor.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit());
  await wall.getByText("Disconnected · Read-only", { exact: true }).waitFor({ timeout: 25_000 });
  await editor.getByText("Calendar connection lost. Saving is unavailable.").waitFor({ timeout: 25_000 });
  assert.equal(await editor.getByRole("button", { name: "Save event" }).isDisabled(), true);
  assert.equal(await editor.getByLabel("Title").inputValue(), "An unsaved event");
  await wall.getByRole("heading", { name: "May 2027" }).waitFor();
  await wall.getByText(eventTitle, { exact: true }).click();
  await wall.getByText(eventNotes, { exact: true }).waitFor();
  assert.equal(await wall.getByRole("link", { name: "Add event" }).count(), 0);
  assert.equal(await wall.locator("form").count(), 0);
  const beforeRestart = await storedSnapshot(wall, eventTitle);
  assert.equal(beforeRestart.expiresAt - beforeRestart.refreshedAt, 24 * 60 * 60 * 1000);
  const refreshedAt = new Date(beforeRestart.refreshedAt).toISOString();
  assert.equal(await wall.locator("[data-refresh] time").getAttribute("datetime"), refreshedAt);

  await display.close();
  display = undefined;
  display = await firefox.launchPersistentContext(wallProfile, { ignoreHTTPSErrors: false });
  const restartedWall = await display.newPage();
  const localDeadline = beforeRestart.requestedAt + (beforeRestart.expiresAt - beforeRestart.refreshedAt);
  await restartedWall.clock.install({ time: new Date(localDeadline - 60_000) });
  await restartedWall.clock.pauseAt(new Date(localDeadline - 30_000));
  await restartedWall.goto(origin);
  await restartedWall.getByText("Disconnected · Read-only", { exact: true }).waitFor();
  await restartedWall.getByText(eventTitle, { exact: true }).waitFor();
  const afterRestart = await storedSnapshot(restartedWall, eventTitle);
  assert.equal(afterRestart.refreshedAt, beforeRestart.refreshedAt);
  assert.equal(afterRestart.expiresAt, beforeRestart.expiresAt);
  assert.equal(afterRestart.requestedAt, beforeRestart.requestedAt);

  await restartedWall.clock.fastForward(30_000);
  await restartedWall.getByRole("heading", { name: "Connection lost" }).waitFor();
  assert.equal(await restartedWall.getByText(eventTitle, { exact: true }).count(), 0);
  assert.equal(await restartedWall.evaluate((key) => localStorage.getItem(key), storageKey), null);

  await restartedWall.reload();
  await restartedWall.getByRole("heading", { name: "Connection lost" }).waitFor();
  assert.equal(await restartedWall.getByText("No events this month.", { exact: true }).count(), 0);
});

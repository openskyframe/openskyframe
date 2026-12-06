import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BrowserContext } from "playwright-core";
import { startAdministrationServer } from "../../src/server.ts";
import { claimAndPairWall, launchTrustedFirefox, signInTestAdministrator, testCertificates } from "./support.ts";

const snapshotKey = "openskyframe.disconnectedCalendar";
const eventTitle = "Household appointment";
const eventNotes = "Bring the private paperwork";

test("the native calendar checkpoint rechecks display access and editing after the wall reconnects", { timeout: 90_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-reconnect-"));
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  let administrator: BrowserContext | undefined;
  let display: BrowserContext | undefined;
  t.after(async () => {
    await display?.close();
    await administrator?.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const host = process.env.OPENSKYFRAME_TEST_LAN_HOST ?? "127.0.0.1";
  const certificates = testCertificates(directory, host);
  const configuration = { directory: join(directory, "data"), host, port: 0, ...certificates };
  server = await startAdministrationServer(configuration);
  const { origin, setupCode } = server;
  assert.ok(setupCode);
  administrator = await launchTrustedFirefox(join(directory, "admin-firefox"), certificates.caPath);
  display = await launchTrustedFirefox(join(directory, "wall-firefox"), certificates.caPath);
  const admin = await administrator.newPage();
  const wall = await display.newPage();
  await claimAndPairWall(admin, wall, origin, setupCode);
  const visibility = admin.getByLabel("Calendar visibility");
  const grant = admin.getByRole("checkbox", { name: "Allow wall editing" });

  async function applySettings(label: string, allowEditing: boolean) {
    await visibility.selectOption({ label });
    await grant.setChecked(allowEditing);
    await admin.getByRole("button", { name: "Save calendar settings" }).click();
    await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
  }

  const monthUrl = origin + "/wall/calendar?month=2027-06";
  const addEvent = wall.getByRole("link", { name: "Add event" });
  const disconnected = wall.getByText("Disconnected · Read-only", { exact: true });
  const title = wall.getByText(eventTitle, { exact: true });
  await applySettings("Full details", true);
  await wall.goto(monthUrl);
  await addEvent.click();
  await wall.getByLabel("Title").fill(eventTitle);
  await wall.getByLabel("Notes").fill(eventNotes);
  await wall.getByLabel("Start", { exact: true }).fill("2027-06-05T09:30");
  await wall.getByLabel("End", { exact: true }).fill("2027-06-05T10:30");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  await title.waitFor();

  await server.close();
  server = undefined;
  server = await startAdministrationServer({ ...configuration, port: Number(new URL(origin).port) });
  await wall.goto(monthUrl);
  await title.waitFor();
  assert.equal(await title.count(), 1);
  await admin.goto(origin + "/sign-in");
  await signInTestAdministrator(admin);
  await wall.waitForFunction(({ key, note }) => localStorage.getItem(key)?.includes(note), { key: snapshotKey, note: eventNotes });

  const editor = await display.newPage();
  await editor.goto(origin + "/wall/events/new?month=2027-06");
  await editor.getByLabel("Title").fill("Unsaved follow-up");
  const saveDraft = editor.getByRole("button", { name: "Save event" });

  // Capture what was in storage before the reconnected calendar's own scripts run.
  await wall.addInitScript((key) => {
    if (location.pathname === "/wall/calendar") {
      sessionStorage.setItem("snapshot-before-navigation", localStorage.getItem(key) ?? "");
    }
  }, snapshotKey);
  await display.setOffline(true);
  await disconnected.waitFor({ timeout: 25_000 });
  await title.waitFor();
  assert.equal(await addEvent.count(), 0);
  await editor.getByText("Calendar connection lost. Saving is unavailable.").waitFor();
  assert.equal(await saveDraft.isDisabled(), true);
  await applySettings("Busy only", false);
  await display.setOffline(false);

  await wall.getByRole("status").filter({ hasText: "Disconnected" }).waitFor({ state: "hidden" });
  await wall.getByText("Busy", { exact: true }).waitFor();
  await wall.getByText("Read-only", { exact: true }).waitFor();
  assert.equal(wall.url(), monthUrl);
  const beforeNavigation = await wall.evaluate(() => sessionStorage.getItem("snapshot-before-navigation"));
  assert.notEqual(beforeNavigation, null);
  assert.doesNotMatch(beforeNavigation ?? "", /Household appointment|private paperwork/);
  await editor.getByText("Calendar is read-only. Saving is unavailable.").waitFor();
  assert.equal(await saveDraft.isDisabled(), true);
  assert.equal(await editor.getByLabel("Title").inputValue(), "Unsaved follow-up");
  assert.equal(await title.count(), 0);
  assert.equal(await addEvent.count(), 0);
  await wall.waitForFunction((key) => localStorage.getItem(key)?.includes("Busy"), snapshotKey);
  const busySnapshot = await wall.evaluate((key) => localStorage.getItem(key), snapshotKey);
  assert.ok(busySnapshot);
  assert.match(busySnapshot, /Busy/);
  assert.doesNotMatch(busySnapshot, /Household appointment|private paperwork/);

  const denied = await wall.evaluate(async () => {
    const response = await fetch("/wall/events", {
      method: "POST",
      body: new URLSearchParams({
        requestId: "0ab4a840-193a-4a96-b24a-6b861207cd20",
        title: "Denied event", kind: "all-day", date: "2027-06-06", month: "2027-06",
      }),
    });
    return response.status;
  });
  assert.equal(denied, 403);

  await applySettings("Full details", true);
  await title.waitFor({ timeout: 25_000 });
  assert.equal(await title.count(), 1);
  assert.equal(await wall.getByText("Denied event", { exact: true }).count(), 0);
  await editor.locator('button[type="submit"]:enabled').waitFor();
  assert.equal(await editor.getByLabel("Title").inputValue(), "Unsaved follow-up");
  await wall.waitForFunction(({ key, note }) => localStorage.getItem(key)?.includes(note), { key: snapshotKey, note: eventNotes });

  await display.setOffline(true);
  await disconnected.waitFor({ timeout: 25_000 });
  await title.waitFor();
  await admin.getByRole("button", { name: "Revoke wall display 1" }).click();
  await display.setOffline(false);

  await wall.getByRole("heading", { name: "Connect this wall display" }).waitFor();
  assert.equal(wall.url(), origin + "/wall");
  assert.equal(await wall.getByLabel("Server URL").inputValue(), origin);
  assert.equal(await wall.evaluate((key) => localStorage.getItem(key), snapshotKey), null);
  assert.equal(await title.count(), 0);
  await wall.getByRole("button", { name: "Connect display" }).click();
  await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor();
  assert.equal(await wall.locator("[data-paired-calendar]").count(), 0);
});

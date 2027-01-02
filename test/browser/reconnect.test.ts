import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BrowserContext } from "playwright-core";
import { startAdministrationServer } from "../../src/server.ts";
import { giveTime, ordinaryClock } from "./household-clock.ts";
import { assertPageStays, claimAndPairWall, launchTrustedFirefox, pairedEditingWall, pairWall, replaceWithNewPage, testCertificates } from "./support.ts";

const snapshotKey = "openskyframe.disconnectedCalendar";
const eventTitle = "Household appointment";
const eventNotes = "Bring the private paperwork";

test("a wall display drops to the disconnected calendar when its browser goes offline, returns to what it may now show, pairs again after being revoked, and returns to pairing when revoked with the month view open", { timeout: 120_000 }, async (t) => {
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
  const { now } = ordinaryClock();
  const configuration = { directory: join(directory, "data"), host, port: 0, ...certificates, now };
  server = await startAdministrationServer(configuration);
  const { origin, setupCode } = server;
  assert.ok(setupCode);
  administrator = await launchTrustedFirefox(join(directory, "admin-firefox"), certificates.caPath);
  display = await launchTrustedFirefox(join(directory, "wall-firefox"), certificates.caPath);
  await giveTime(display, now);
  const admin = await administrator.newPage();
  // The test never navigates a live wall page itself: it replaces it with a new page (see replaceWithNewPage).
  let wall = await display.newPage();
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
  // Each on the wall display's page of the moment.
  const addEvent = () => wall.getByRole("link", { name: "Add event" });
  const disconnected = () => wall.getByText("Disconnected · Calendar read-only", { exact: true });
  const title = () => wall.getByText(eventTitle, { exact: true });
  await applySettings("Full details", true);
  wall = await replaceWithNewPage(wall, monthUrl);
  await addEvent().click();
  await wall.getByLabel("Title").fill(eventTitle);
  await wall.getByLabel("Notes").fill(eventNotes);
  await wall.getByLabel("Start", { exact: true }).fill("2027-06-05T09:30");
  await wall.getByLabel("End", { exact: true }).fill("2027-06-05T10:30");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  await title().waitFor();

  // The month view asks the server as soon as it opens. The reply names the calendar it already shows, so it stays.
  wall = await replaceWithNewPage(wall);
  const firstReply = wall.waitForResponse((response) => new URL(response.url()).pathname === "/wall/snapshot");
  await wall.goto(monthUrl);
  assert.equal((await firstReply).status(), 200);
  await assertPageStays(wall);
  await wall.waitForFunction(({ key, note }) => localStorage.getItem(key)?.includes(note), { key: snapshotKey, note: eventTitle });

  // Records what the wall display has kept when the reconnected calendar starts to load, before that page's own
  // script runs and keeps the calendar it shows.
  await wall.addInitScript((key) => {
    const reconnected = location.pathname === "/wall/calendar" && !location.search.includes("disconnected");
    if (reconnected && sessionStorage.getItem("kept-when-reconnected") === null) {
      sessionStorage.setItem("kept-when-reconnected", localStorage.getItem(key) ?? "nothing");
    }
  }, snapshotKey);
  await display.setOffline(true);
  await disconnected().waitFor({ timeout: 25_000 });
  await title().waitFor();
  assert.equal(await addEvent().count(), 0);
  assert.equal(await wall.getByRole("link", { name: eventTitle }).count(), 0);
  await applySettings("Busy only", false);
  await display.setOffline(false);

  await wall.getByRole("status").filter({ hasText: "Disconnected" }).waitFor({ state: "hidden" });
  await wall.getByText("Busy", { exact: true }).waitFor();
  await wall.getByText("Calendar read-only", { exact: true }).waitFor();
  assert.equal(wall.url(), monthUrl);
  assert.equal(await wall.evaluate(() => sessionStorage.getItem("kept-when-reconnected")), "nothing");
  assert.equal(await title().count(), 0);
  assert.equal(await addEvent().count(), 0);
  await wall.waitForFunction((key) => localStorage.getItem(key)?.includes("Busy"), snapshotKey);
  const busySnapshot = await wall.evaluate((key) => localStorage.getItem(key), snapshotKey);
  assert.ok(busySnapshot);
  assert.doesNotMatch(busySnapshot, /Household appointment|private paperwork/);

  // The open month view replaces itself once the server's calendar is no longer the one it shows.
  await applySettings("Full details", true);
  await title().waitFor({ timeout: 25_000 });
  assert.equal(await title().count(), 1);
  await wall.waitForFunction(({ key, note }) => localStorage.getItem(key)?.includes(note), { key: snapshotKey, note: eventTitle });

  const secondPage = await display.newPage();
  await secondPage.goto(monthUrl);
  await secondPage.getByText(eventTitle, { exact: true }).waitFor();
  await display.setOffline(true);
  await disconnected().waitFor({ timeout: 25_000 });
  await title().waitFor();
  await secondPage.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor({ timeout: 25_000 });
  // Another page of the display clears the snapshot: the page that still shows it is told by the browser and blanks.
  await secondPage.evaluate((key) => localStorage.removeItem(key), snapshotKey);
  await wall.getByRole("heading", { name: "Connection lost" }).waitFor();
  assert.equal(await title().count(), 0);
  await secondPage.close();

  await admin.getByRole("button", { name: "Revoke wall display 1" }).click();
  await display.setOffline(false);

  await wall.getByRole("heading", { name: "Connect this wall display" }).waitFor();
  assert.equal(wall.url(), origin + "/wall");
  assert.equal(await wall.getByLabel("Server URL").inputValue(), origin);
  assert.equal(await wall.evaluate((key) => localStorage.getItem(key), snapshotKey), null);
  assert.equal(await title().count(), 0);
  await pairWall(admin, wall, origin);
  wall = await replaceWithNewPage(wall, monthUrl);
  await title().waitFor();

  // Revoked with the month view open: its next snapshot request is refused, and the display clears what it kept
  // and returns to pairing.
  await wall.waitForFunction(({ key, note }) => localStorage.getItem(key)?.includes(note), { key: snapshotKey, note: eventTitle });
  const refused = wall.waitForResponse((response) =>
    new URL(response.url()).pathname === "/wall/snapshot" && response.status() === 403, { timeout: 25_000 });
  // Records what the wall display has kept when the pairing page starts to load, before that page's own script
  // runs and clears the snapshot itself.
  await wall.addInitScript((key) => {
    if (location.pathname === "/wall" && sessionStorage.getItem("kept-when-returned-to-pairing") === null) {
      sessionStorage.setItem("kept-when-returned-to-pairing", localStorage.getItem(key) ?? "nothing");
    }
  }, snapshotKey);
  await admin.getByRole("button", { name: "Revoke wall display 2" }).click();
  await refused;
  await wall.getByRole("heading", { name: "Connect this wall display" }).waitFor();
  assert.equal(wall.url(), origin + "/wall");
  assert.equal(await wall.evaluate(() => sessionStorage.getItem("kept-when-returned-to-pairing")), "nothing");
  assert.equal(await wall.evaluate((key) => localStorage.getItem(key), snapshotKey), null);
  assert.equal(await title().count(), 0);
});

// #411: the returning page keeps its calendar as it loads, also when its start reads as the millisecond of the clearing
// on reconnect or earlier, as it did in most returns on a development machine. Five returns in a row make that near certain.
test("a wall display that loses the server again after the returning month view has loaded, before its first snapshot request is answered, shows that page's calendar on the disconnected calendar page", { timeout: 120_000 }, async (t) => {
  const { wall: paired, display, origin } = await pairedEditingWall(t);
  const monthUrl = origin + "/wall/calendar?month=2027-06";
  const wall = await replaceWithNewPage(paired, monthUrl);
  await wall.waitForFunction((key) => localStorage.getItem(key)?.includes("June 2027"), snapshotKey);
  const readOnly = wall.getByText("Disconnected · Calendar read-only", { exact: true });
  const connectionLost = wall.getByRole("heading", { name: "Connection lost" });
  await display.setOffline(true);
  await readOnly.waitFor({ timeout: 25_000 });

  // From here on a live page's snapshot requests are never answered. The page itself holds them, not a Playwright route:
  // while a page has a route Firefox bypasses its cache, and with it the service worker that has to deliver the
  // disconnected calendar page, and a route taken off just before the connection goes can still have that effect.
  await wall.addInitScript(() => {
    if (location.pathname !== "/wall/calendar" || location.search.includes("disconnected")) return;
    const send = window.fetch;
    window.fetch = (input, init) => {
      if (!String(input).startsWith("/wall/snapshot")) return send(input, init);
      document.documentElement.dataset.askedForSnapshot = "yes";
      return new Promise<Response>(() => undefined);
    };
  });

  for (const round of [1, 2, 3, 4, 5]) {
    await display.setOffline(false);
    await wall.locator("html[data-asked-for-snapshot]").waitFor({ timeout: 25_000 });
    assert.equal(wall.url(), monthUrl, `round ${round}`);
    await display.setOffline(true);
    await wall.waitForURL((url) => url.searchParams.has("disconnected"), { timeout: 10_000 });
    await readOnly.or(connectionLost).waitFor({ timeout: 10_000 });
    assert.equal(await connectionLost.count(), 0, `round ${round}`);
    assert.equal(await wall.getByRole("heading", { name: "June 2027" }).count(), 1, `round ${round}`);
  }
});

// The packaged client's setup screen as Firefox shows it, in a profile the client created, against a server whose
// certificate comes from a private certificate authority that the profile does not trust until it is given it.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { firefox, type Page } from "playwright-core";
import { readClientConfiguration } from "../../../src/client/client-configuration.ts";
import { prepareClientProfile } from "../../../src/client/client-profile.ts";
import { startSetupScreen } from "../../../src/client/setup-screen.ts";
import { startAdministrationServer } from "../../../src/server.ts";
import {
  approvePairingUnlessKept, approveShownPairingCode, launchTrustedFirefox, pairedEditingWall, replaceWithNewPage, testAdministratorPassword, testCertificates,
} from "../support.ts";

/** Closes something a test opened: a server, a Firefox or a database. */
type CloseAfterTest = (close: () => unknown) => void;

/**
 * A directory for a test, removed after the test once everything given to `closeAfterTest` is closed, in the reverse
 * of the order given. node:test runs a test's `after` hooks in the order they were added, so a directory removed by a
 * hook of its own would be removed while the Firefox started after it still runs on a profile in it: a file Firefox
 * writes meanwhile makes the removal fail with ENOTEMPTY, and the hooks after it, which close the Firefox and the
 * servers, do not run.
 */
function testDirectory(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-packaged-client-browser-"));
  const opened: (() => unknown)[] = [];
  t.after(async () => {
    const failures: unknown[] = [];
    for (const close of opened.reverse()) {
      try {
        await close();
      } catch (error) {
        failures.push(error);
      }
    }
    rmSync(directory, { recursive: true, force: true });
    if (failures.length > 0) throw new AggregateError(failures, "what the test opened did not all close");
  });
  const closeAfterTest: CloseAfterTest = (close) => opened.push(close);
  return { directory, closeAfterTest };
}

/**
 * A server with a claimed household and a signed-in administrator in a Firefox of its own; and the packaged client's
 * setup screen on its configuration and profile, opened in Firefox on that profile.
 */
async function clientBeforeSetup(t: TestContext) {
  const { directory, closeAfterTest } = testDirectory(t);
  const host = process.env.OPENSKYFRAME_TEST_LAN_HOST ?? "127.0.0.1";
  const certificates = testCertificates(directory, host);
  const server = await startAdministrationServer({ directory: join(directory, "data"), host, port: 0, ...certificates });
  closeAfterTest(() => server.close());
  const configuration = join(directory, "client-configuration");
  const profile = join(directory, "client-profile");
  await prepareClientProfile(profile);
  const screen = await startSetupScreen({ configuration, profile });
  closeAfterTest(() => screen.close());
  const client = await firefox.launchPersistentContext(profile, { ignoreHTTPSErrors: false });
  closeAfterTest(() => client.close());
  const wall = await client.newPage();
  await wall.goto(screen.origin + "/");
  return { server, certificates, configuration, wall, directory, closeAfterTest, screen: screen.origin };
}

async function testAndSave(wall: Page, address: string, certificateAuthority?: string) {
  await wall.getByLabel("Server address").fill(address);
  if (certificateAuthority) await wall.getByLabel("Certificate authority file").setInputFiles(certificateAuthority);
  await wall.getByRole("button", { name: "Test and save" }).click();
}

/** The administrator's Firefox, signed in to a claimed household. */
async function administrator(closeAfterTest: CloseAfterTest, directory: string, caPath: string, origin: string, setupCode: string) {
  const context = await launchTrustedFirefox(join(directory, "administrator"), caPath);
  closeAfterTest(() => context.close());
  const admin = await context.newPage();
  await admin.goto(origin);
  await admin.getByLabel("Setup code").fill(setupCode);
  await admin.getByLabel("Administrator password").fill(testAdministratorPassword);
  await admin.getByLabel("Household timezone").selectOption("UTC");
  await admin.getByRole("button", { name: "Create administrator" }).click();
  await admin.getByRole("heading", { name: "Administrator sign-in" }).waitFor();
  await admin.getByLabel("Administrator password").fill(testAdministratorPassword);
  await admin.getByRole("button", { name: "Sign in" }).click();
  await admin.getByRole("heading", { name: "Household administration" }).waitFor();
  return admin;
}

/**
 * Records every connect request the wall display's page sends, so that a test can tell the address was never entered
 * on the wall page by hand and see whether the page sent one by itself.
 */
function connectRequestsOf(wall: Page) {
  const sent: { serverUrl: string | null }[] = [];
  wall.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/wall/connect") {
      sent.push({ serverUrl: new URLSearchParams(request.postData() ?? "").get("serverUrl") });
    }
  });
  return sent;
}

/**
 * Has the page store responses in its cache until its Firefox closes, each in a file of its own in the Firefox profile,
 * as a page does that keeps writing into the profile.
 */
async function writeIntoProfileUntilClosed(page: Page) {
  await page.evaluate(async () => {
    const cache = await caches.open("written-until-closed");
    let written = 0;
    const write = () => void cache.put(`/written-${written++}`, new Response("x".repeat(4_096))).then(write, () => undefined);
    for (let i = 0; i < 32; i++) write();
  });
}

test("a test's directory is removed after the Firefox of the client and of the administrator, each writing into its profile there until it is closed, are closed", { timeout: 60_000 }, async (t) => {
  const { server, certificates, wall, directory, closeAfterTest } = await clientBeforeSetup(t);
  const admin = await administrator(closeAfterTest, directory, certificates.caPath, server.origin, server.setupCode ?? assert.fail("no setup code"));
  await writeIntoProfileUntilClosed(wall);
  await writeIntoProfileUntilClosed(admin);
  // Long enough for each cache to hold files in its profile: the test fails if its directory cannot be removed.
  await wall.waitForTimeout(500);
});

test("the setup screen saves a reachable address whose certificate verifies against the certificate authority given, and hands over to the wall page, which shows the pairing code", { timeout: 60_000 }, async (t) => {
  const { server, certificates, configuration, wall, directory, closeAfterTest } = await clientBeforeSetup(t);
  const admin = await administrator(closeAfterTest, directory, certificates.caPath, server.origin, server.setupCode ?? assert.fail("no setup code"));
  const connectRequests = connectRequestsOf(wall);
  await testAndSave(wall, server.origin, certificates.caPath);
  // The wall page shows the pairing code, and nobody entered the server address on it: its connect page sent the
  // address the setup screen saved, once, by itself.
  await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor();
  assert.equal(new URL(wall.url()).origin, server.origin);
  assert.deepEqual(readClientConfiguration(configuration), { serverAddress: server.origin, idleMinutes: 360 });
  assert.deepEqual(connectRequests, [{ serverUrl: server.origin }]);
  // The code shown is the one administration approves.
  await approveShownPairingCode(admin, wall);
});

test("a wall display set up again with its saved address taken away, as before the soak test's runs, keeps its display pairing: it shows the calendar and no pairing code, and is connected without one", { timeout: 60_000 }, async (t) => {
  const { server, certificates, configuration, wall, directory, closeAfterTest, screen } = await clientBeforeSetup(t);
  const admin = await administrator(closeAfterTest, directory, certificates.caPath, server.origin, server.setupCode ?? assert.fail("no setup code"));
  await testAndSave(wall, server.origin, certificates.caPath);
  assert.equal(await approvePairingUnlessKept(admin, wall, { timeout: 10_000 }), "approved");

  writeFileSync(join(configuration, "client.json"), JSON.stringify({ idleMinutes: 1 }));
  const reopened = await replaceWithNewPage(wall, screen + "/");
  await testAndSave(reopened, server.origin, certificates.caPath);
  assert.equal(await approvePairingUnlessKept(admin, reopened, { timeout: 10_000 }), "kept");
  assert.equal(await reopened.locator("[data-paired-calendar]").count(), 1);
  await admin.reload();
  assert.equal(await admin.getByRole("button", { name: /^Revoke wall display \d+$/ }).count(), 1, "Expected no second display pairing");
});

test("after the handed-over wall page's pairing code expires, and after its display pairing is revoked, the wall page shows a new pairing code without the address being entered on it", { timeout: 60_000 }, async (t) => {
  const { server, certificates, wall, directory, closeAfterTest } = await clientBeforeSetup(t);
  const admin = await administrator(closeAfterTest, directory, certificates.caPath, server.origin, server.setupCode ?? assert.fail("no setup code"));
  const connectRequests = connectRequestsOf(wall);
  await testAndSave(wall, server.origin, certificates.caPath);
  await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor();
  const firstCode = (await wall.locator("code").innerText()).trim();

  // The code's five minutes run out, as the server keeps them.
  const database = new DatabaseSync(join(directory, "data", "household.sqlite3"));
  closeAfterTest(() => database.close());
  database.prepare("UPDATE wall_display SET pairing_expires_at = 0 WHERE pairing_code IS NOT NULL").run();

  // The wall page finds the code expired, goes back to the bare wall address and asks for a new code by itself.
  await wall.locator("code").filter({ hasNotText: firstCode }).waitFor({ timeout: 15_000 });
  assert.equal(new URL(wall.url()).origin, server.origin);
  assert.equal(new URL(wall.url()).hash, "");
  assert.deepEqual(connectRequests, [{ serverUrl: server.origin }, { serverUrl: server.origin }]);
  await approveShownPairingCode(admin, wall);

  // The administrator revokes the display pairing: the wall page shows a new code, again with no address entered.
  // The one display paired, whichever number its second request got.
  const revoke = admin.getByRole("button", { name: /^Revoke wall display \d+$/ });
  assert.equal(await revoke.count(), 1);
  await revoke.click();
  await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor({ timeout: 30_000 });
  assert.equal(await wall.getByRole("heading", { name: "Connect this wall display", exact: true }).count(), 0);
  assert.deepEqual(connectRequests, [{ serverUrl: server.origin }, { serverUrl: server.origin }, { serverUrl: server.origin }]);
  await approveShownPairingCode(admin, wall);
});

test("the setup screen reopened on a kiosk with a saved address offers it and the idle time, and a changed address saved there hands over to the new server's wall page, which shows its pairing code without the address being entered on it", { timeout: 60_000 }, async (t) => {
  const { server: first, configuration, wall, directory, closeAfterTest, screen } = await clientBeforeSetup(t);
  // The kiosk's configuration, as its setup screen saved it: the first server's address and the idle time chosen.
  mkdirSync(configuration, { recursive: true });
  writeFileSync(join(configuration, "client.json"), JSON.stringify({ serverAddress: first.origin, idleMinutes: 25 }));

  // The household's new server, with a certificate authority of its own.
  const host = process.env.OPENSKYFRAME_TEST_LAN_HOST ?? "127.0.0.1";
  const moved = join(directory, "new-server");
  mkdirSync(moved);
  const newCertificates = testCertificates(moved, host);
  const second = await startAdministrationServer({ directory: join(moved, "data"), host, port: 0, ...newCertificates });
  closeAfterTest(() => second.close());
  const admin = await administrator(closeAfterTest, moved, newCertificates.caPath, second.origin, second.setupCode ?? assert.fail("no setup code"));

  // What the kiosk's client opens at its next start after openskyframe-client-kiosk-setup: the setup screen.
  await wall.goto(`${screen}/setup`);
  assert.equal(await wall.getByLabel("Server address").inputValue(), first.origin);
  assert.equal(await wall.getByLabel("Blank the display after this many idle minutes").inputValue(), "25");
  const connectRequests = connectRequestsOf(wall);
  await testAndSave(wall, second.origin, newCertificates.caPath);
  await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor();
  assert.equal(new URL(wall.url()).origin, second.origin);
  assert.deepEqual(readClientConfiguration(configuration), { serverAddress: second.origin, idleMinutes: 25 });
  assert.deepEqual(connectRequests, [{ serverUrl: second.origin }]);
  await approveShownPairingCode(admin, wall);
});

test("the setup screen reopened with an address saved offers a touch-sized way back to the wall display, which leaves setup without changing anything", { timeout: 60_000 }, async (t) => {
  const { server, certificates, configuration, wall, directory, closeAfterTest, screen } = await clientBeforeSetup(t);
  await administrator(closeAfterTest, directory, certificates.caPath, server.origin, server.setupCode ?? assert.fail("no setup code"));
  await testAndSave(wall, server.origin, certificates.caPath);
  await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor();
  const saved = readFileSync(join(configuration, "client.json"), "utf8");

  await wall.goto(`${screen}/setup`);
  await wall.getByLabel("Server address").fill("https://192.0.2.1:8443");
  const back = wall.getByRole("link", { name: "Back to the wall display" });
  const box = await back.boundingBox();
  assert.ok(box && box.width >= 48 && box.height >= 48, `the way back is ${box?.width} by ${box?.height} CSS px`);
  await back.click();

  await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor();
  assert.equal(new URL(wall.url()).origin, server.origin);
  assert.equal(readFileSync(join(configuration, "client.json"), "utf8"), saved);
});

test("a browser that opens the wall page by itself, with no address saved by a packaged client, is still asked for the server address", { timeout: 60_000 }, async (t) => {
  const { server, certificates, directory, closeAfterTest } = await clientBeforeSetup(t);
  await administrator(closeAfterTest, directory, certificates.caPath, server.origin, server.setupCode ?? assert.fail("no setup code"));
  const context = await launchTrustedFirefox(join(directory, "browser"), certificates.caPath);
  closeAfterTest(() => context.close());
  // Opened by itself, and opened by a link that hands over an address other than the server's own, each in a new tab.
  for (const opened of ["/wall", "/wall#" + new URLSearchParams({ connect: "https://192.0.2.1:8443" })]) {
    const browser = await context.newPage();
    const connectRequests = connectRequestsOf(browser);
    await browser.goto(server.origin + opened, { waitUntil: "load" });
    await browser.getByRole("heading", { name: "Connect this wall display", exact: true }).waitFor();
    // Long enough for a page that submitted the form by itself to have sent the request.
    await browser.waitForTimeout(500);
    assert.equal(await browser.getByLabel("Server URL").inputValue(), "", opened);
    assert.equal(await browser.getByRole("heading", { name: "Connect this wall display", exact: true }).count(), 1, opened);
    assert.deepEqual(connectRequests, [], opened);
  }
});

test("the setup screen says that an address cannot be reached, and saves nothing", { timeout: 60_000 }, async (t) => {
  const { configuration, wall } = await clientBeforeSetup(t);
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const { port } = listener.address() as { port: number };
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  const unreachable = `https://127.0.0.1:${port}`;
  await testAndSave(wall, unreachable);
  await wall.getByRole("alert").filter({ hasText: `The server at ${unreachable} could not be reached.` }).waitFor();
  assert.match(await wall.getByRole("alert").innerText(), /Nothing was saved\.$/);
  assert.equal(readClientConfiguration(configuration), undefined);
  assert.equal(existsSync(configuration), false);
});

test("the setup screen says that a certificate cannot be verified and offers the certificate authority import with no way to continue without verifying, and accepts the same address once the certificate authority is imported", { timeout: 60_000 }, async (t) => {
  const { server, certificates, configuration, wall, directory, closeAfterTest } = await clientBeforeSetup(t);
  const admin = await administrator(closeAfterTest, directory, certificates.caPath, server.origin, server.setupCode ?? assert.fail("no setup code"));
  await testAndSave(wall, server.origin);
  await wall.getByRole("alert").filter({ hasText: `The server at ${server.origin} answered, but its certificate could not be verified.` }).waitFor();
  assert.equal(existsSync(configuration), false);
  const importField = wall.getByLabel("Certificate authority file");
  assert.equal(await importField.getAttribute("type"), "file");
  assert.equal(await importField.getAttribute("required"), "");
  // The only control that acts is the one that tests the address again; nothing on the page leads to the server.
  assert.deepEqual(await wall.locator("button, input[type=submit], input[type=button]").allInnerTexts(), ["Test and save"]);
  assert.equal(await wall.getByRole("link").count(), 0);
  assert.equal(await wall.getByLabel("Server address").inputValue(), server.origin);

  await importField.setInputFiles(certificates.caPath);
  await wall.getByRole("button", { name: "Test and save" }).click();
  await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor();
  assert.deepEqual(readClientConfiguration(configuration), { serverAddress: server.origin, idleMinutes: 360 });
  await approveShownPairingCode(admin, wall);
});

test("the client's profile does not offer to save the administrator password entered for a series change", { timeout: 120_000 }, async (t) => {
  const { wall: paired, origin, display, wallProfile } = await pairedEditingWall(t, {
    // The client's own preferences, without a certificate store: the test gives the profile its certificate authority.
    prepareWallProfile: (profile) => prepareClientProfile(profile, async () => undefined),
  });
  const month = "/wall/calendar?month=2027-06";
  const wall = await replaceWithNewPage(paired, origin + month);
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").fill("Swim lesson");
  await wall.getByLabel("Start", { exact: true }).fill("2027-06-08T16:00");
  await wall.getByLabel("End", { exact: true }).fill("2027-06-08T17:00");
  await wall.getByRole("combobox", { name: "Repeats", exact: true }).selectOption({ label: "Daily" });
  await wall.getByRole("combobox", { name: "Ends", exact: true }).selectOption({ label: "After a number of occurrences" });
  await wall.getByLabel("Number of occurrences", { exact: true }).fill("2");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  const series = await replaceWithNewPage(wall, origin + month);
  await series.getByRole("link", { name: "Swim lesson" }).first().click();
  await series.getByRole("link", { name: "Edit entire series", exact: true }).click();
  await series.getByLabel("Title").fill("Swim practice");
  await series.getByLabel("Administrator password").fill(testAdministratorPassword);
  await series.getByRole("button", { name: "Save series" }).click();
  await series.getByRole("link", { name: "Swim practice" }).first().waitFor();
  // Firefox writes the settings it ran with into the profile when it closes: password saving off, so it offered
  // nothing. Debian's Firefox ESR offers by default; this Firefox does not, but writes only what the profile set.
  await display.close();
  const settings = readFileSync(join(wallProfile, "prefs.js"), "utf8");
  assert.match(settings, /^user_pref\("signon\.rememberSignons", false\);$/m);
});

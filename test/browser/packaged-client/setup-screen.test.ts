// The packaged client's setup screen as Firefox shows it, in a profile the client created, against a server whose
// certificate comes from a private certificate authority that the profile does not trust until it is given it.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { firefox, type Page } from "playwright-core";
import { readClientConfiguration } from "../../../src/client/client-configuration.ts";
import { prepareClientProfile } from "../../../src/client/client-profile.ts";
import { startSetupScreen } from "../../../src/client/setup-screen.ts";
import { startAdministrationServer } from "../../../src/server.ts";
import { connectAndApproveWall, launchTrustedFirefox, pairedEditingWall, replaceWithNewPage, testAdministratorPassword, testCertificates } from "../support.ts";

/**
 * A server with a claimed household and a signed-in administrator in a Firefox of its own; and the packaged client's
 * setup screen on its configuration and profile, opened in Firefox on that profile.
 */
async function clientBeforeSetup(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-packaged-client-browser-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const host = process.env.OPENSKYFRAME_TEST_LAN_HOST ?? "127.0.0.1";
  const certificates = testCertificates(directory, host);
  const server = await startAdministrationServer({ directory: join(directory, "data"), host, port: 0, ...certificates });
  t.after(() => server.close());
  const configuration = join(directory, "client-configuration");
  const profile = join(directory, "client-profile");
  await prepareClientProfile(profile);
  const screen = await startSetupScreen({ configuration, profile });
  t.after(() => screen.close());
  const client = await firefox.launchPersistentContext(profile, { ignoreHTTPSErrors: false });
  t.after(() => client.close());
  const wall = await client.newPage();
  await wall.goto(screen.origin + "/");
  return { server, certificates, configuration, wall, directory };
}

async function testAndSave(wall: Page, address: string, certificateAuthority?: string) {
  await wall.getByLabel("Server address").fill(address);
  if (certificateAuthority) await wall.getByLabel("Certificate authority file").setInputFiles(certificateAuthority);
  await wall.getByRole("button", { name: "Test and save" }).click();
}

/** The administrator's Firefox, signed in to a claimed household. */
async function administrator(t: TestContext, directory: string, caPath: string, origin: string, setupCode: string) {
  const context = await launchTrustedFirefox(join(directory, "administrator"), caPath);
  t.after(() => context.close());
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

/** The pairing code the wall's own page shows, once the wall display has asked the server for one. */
async function pairingCodeShown(wall: Page, origin: string) {
  await wall.getByRole("heading", { name: "Connect this wall display", exact: true }).waitFor();
  assert.equal(new URL(wall.url()).origin, origin);
  await wall.getByLabel("Server URL").fill(origin);
  await wall.getByRole("button", { name: "Connect display" }).click();
  await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor();
  return (await wall.locator("code").innerText()).trim();
}

test("the setup screen saves a reachable address whose certificate verifies against the certificate authority given, and hands over to the wall page, which shows the pairing code", { timeout: 60_000 }, async (t) => {
  const { server, certificates, configuration, wall, directory } = await clientBeforeSetup(t);
  const admin = await administrator(t, directory, certificates.caPath, server.origin, server.setupCode ?? assert.fail("no setup code"));
  await testAndSave(wall, server.origin, certificates.caPath);
  await wall.getByRole("heading", { name: "Connect this wall display", exact: true }).waitFor();
  assert.deepEqual(readClientConfiguration(configuration), { serverAddress: server.origin, idleMinutes: 10 });
  const code = await pairingCodeShown(wall, server.origin);
  // The code shown is the one administration approves.
  await admin.getByLabel("Pairing code").fill(code);
  await admin.getByRole("button", { name: "Approve display" }).click();
  await admin.getByRole("status").filter({ hasText: "Wall display approved" }).waitFor();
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
  const { server, certificates, configuration, wall, directory } = await clientBeforeSetup(t);
  const admin = await administrator(t, directory, certificates.caPath, server.origin, server.setupCode ?? assert.fail("no setup code"));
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
  await wall.getByRole("heading", { name: "Connect this wall display", exact: true }).waitFor();
  assert.deepEqual(readClientConfiguration(configuration), { serverAddress: server.origin, idleMinutes: 10 });
  await connectAndApproveWall(admin, wall, server.origin);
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

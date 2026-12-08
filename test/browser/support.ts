import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { firefox, type BrowserContext, type Page } from "playwright-core";
import { startAdministrationServer } from "../../src/server.ts";

export function testCertificates(directory: string, serverHost = "127.0.0.1") {
  const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: directory, stdio: "ignore" });
  openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=OpenSkyframe Browser Test CA",
    "-keyout", "ca.key", "-out", "ca.pem", "-addext", "basicConstraints=critical,CA:TRUE",
    "-addext", "keyUsage=critical,keyCertSign,cRLSign");
  openssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=OpenSkyframe browser test",
    "-keyout", "server.key", "-out", "server.csr");
  writeFileSync(join(directory, "server.ext"), `subjectAltName=IP:${serverHost}\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n`);
  openssl("x509", "-req", "-in", "server.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial",
    "-days", "1", "-extfile", "server.ext", "-out", "server.pem");
  execFileSync("openssl", ["verify", "-CAfile", "ca.pem", "-verify_ip", serverHost, "server.pem"], {
    cwd: directory, stdio: ["ignore", "ignore", "inherit"],
  });
  return { certPath: join(directory, "server.pem"), keyPath: join(directory, "server.key"), caPath: join(directory, "ca.pem") };
}

export function launchTrustedFirefox(profile: string, caPath: string) {
  mkdirSync(profile, { recursive: true });
  const trustStore = `sql:${profile}`;
  execFileSync("certutil", ["-N", "--empty-password", "-d", trustStore], { stdio: "ignore" });
  execFileSync("certutil", ["-A", "-d", trustStore, "-n", "OpenSkyframe Browser Test CA", "-t", "C,,", "-i", caPath], { stdio: "ignore" });
  return firefox.launchPersistentContext(profile, { ignoreHTTPSErrors: false });
}

/**
 * Fails when the wall page is replaced within half a second of a snapshot reply it had no reason to act on.
 * A page that misread what it shows would reload on every reply, and each load asks again at once.
 */
export async function assertPageStays(page: Page) {
  await page.evaluate(() => { document.documentElement.dataset.stayed = "yes"; });
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.stayed), "yes", "The page was replaced");
}

/**
 * Closes the page given and returns a new page of the same wall display, opened at `url`, for a test that would
 * otherwise send a live wall page somewhere itself with `goto` or `reload`. Firefox cancels a page's requests when a
 * navigation starts. A live wall page whose snapshot request is cancelled counts the connection as lost and replaces
 * itself with the disconnected calendar page, and that navigation aborts the test's own: `goto` fails with
 * NS_BINDING_ABORTED (#55). A new page has no request to cancel, and the closed one can no longer navigate.
 * Without `url` the new page is returned blank, for a test that watches the navigation it then starts itself.
 * Locators, the viewport size and init scripts of the closed page do not carry over.
 */
export async function replaceWithNewPage(page: Page, url?: string) {
  const opened = await page.context().newPage();
  await page.close();
  if (url !== undefined) await opened.goto(url);
  return opened;
}

export const testAdministratorPassword = "window garden night lamp";

export async function signInTestAdministrator(admin: Page) {
  await admin.getByRole("heading", { name: "Administrator sign-in" }).waitFor();
  await admin.getByLabel("Administrator password").fill(testAdministratorPassword);
  await admin.getByRole("button", { name: "Sign in" }).click();
  await admin.getByRole("heading", { name: "Household administration" }).waitFor();
}

export async function claimAndPairWall(admin: Page, wall: Page, origin: string, setupCode: string) {
  await admin.goto(origin);
  await admin.getByLabel("Setup code").fill(setupCode);
  await admin.getByLabel("Administrator password").fill(testAdministratorPassword);
  await admin.getByLabel("Household timezone").selectOption("America/Chicago");
  await admin.getByRole("button", { name: "Create administrator" }).click();
  await signInTestAdministrator(admin);
  await pairWall(admin, wall, origin);
}

export async function pairWall(admin: Page, wall: Page, origin: string) {
  await wall.goto(origin + "/wall");
  await wall.getByLabel("Server URL").fill(origin);
  await wall.getByRole("button", { name: "Connect display" }).click();
  await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor();
  const code = (await wall.locator("code").innerText()).trim();
  await admin.getByLabel("Pairing code").fill(code);
  await admin.getByRole("button", { name: "Approve display" }).click();
  await admin.getByRole("status").filter({ hasText: "Wall display approved" }).waitFor();
  await wall.locator("[data-paired-calendar]").waitFor();
}

// A server with a claimed household and one approved wall display that is allowed to edit the native calendar.
export async function pairedEditingWall(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-editing-browser-"));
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
  for (const role of ["admin", "wall"]) {
    contexts.push(await launchTrustedFirefox(join(directory, role), certificates.caPath));
  }
  const admin = await contexts[0].newPage();
  const wall = await contexts[1].newPage();
  await claimAndPairWall(admin, wall, origin, setupCode);
  await admin.getByRole("checkbox", { name: "Allow wall editing" }).check();
  await admin.getByRole("button", { name: "Save calendar settings" }).click();
  await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
  return {
    admin, wall, origin, display: contexts[1],
    /** Pairs a second wall display, in a browser of its own, and returns its page on the month view. */
    async pairAnotherWall() {
      const context = await launchTrustedFirefox(join(directory, `wall-${contexts.length}`), certificates.caPath);
      contexts.push(context);
      const other = await context.newPage();
      await pairWall(admin, other, origin);
      return other;
    },
    async restartServer() {
      await server?.close();
      server = undefined;
      server = await startAdministrationServer({ ...configuration, port: Number(new URL(origin).port) });
    },
  };
}

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { firefox } from "playwright-core";
import { startAdministrationServer } from "../../src/server.ts";

function testCertificates(directory: string) {
  const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: directory, stdio: "ignore" });
  openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=OpenSkyframe Browser Test CA",
    "-keyout", "ca.key", "-out", "ca.pem", "-addext", "basicConstraints=critical,CA:TRUE",
    "-addext", "keyUsage=critical,keyCertSign,cRLSign");
  openssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=OpenSkyframe browser test",
    "-keyout", "server.key", "-out", "server.csr");
  writeFileSync(join(directory, "server.ext"), "subjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\n");
  openssl("x509", "-req", "-in", "server.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial",
    "-days", "1", "-extfile", "server.ext", "-out", "server.pem");
  return { certPath: join(directory, "server.pem"), keyPath: join(directory, "server.key"), caPath: join(directory, "ca.pem") };
}

test("a browser trusts the server, claims the administrator, and signs in after restart", { timeout: 60_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-browser-"));
  const certificates = testCertificates(directory);
  const configuration = { directory: join(directory, "data"), host: "127.0.0.1", port: 0, ...certificates };
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  let browser: Awaited<ReturnType<typeof firefox.launchPersistentContext>> | undefined;
  t.after(async () => {
    await browser?.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  server = await startAdministrationServer(configuration);
  const initialUrl = new URL(server.origin);
  const setupCode = server.setupCode;
  assert.ok(setupCode);

  const profile = join(directory, "firefox");
  mkdirSync(profile);
  execFileSync("certutil", ["-N", "--empty-password", "-d", `sql:${profile}`], { stdio: "ignore" });
  execFileSync("certutil", ["-A", "-d", `sql:${profile}`, "-n", "OpenSkyframe Browser Test CA", "-t", "C,,", "-i", certificates.caPath], { stdio: "ignore" });
  browser = await firefox.launchPersistentContext(profile, { ignoreHTTPSErrors: false });
  const page = await browser.newPage();
  await page.goto(server.origin);
  await page.getByRole("heading", { name: "Claim this installation" }).waitFor();
  const password = "window garden night lamp";
  await page.getByLabel("Setup code").fill("incorrect");
  await page.getByLabel("Administrator password").fill(password);
  await page.getByLabel("Household timezone").selectOption("America/Chicago");
  await page.getByRole("button", { name: "Create administrator" }).click();
  await page.getByRole("alert").waitFor();

  await page.getByLabel("Setup code").fill(setupCode);
  await page.getByLabel("Administrator password").fill(password);
  await page.getByLabel("Household timezone").selectOption("America/Chicago");
  await page.getByRole("button", { name: "Create administrator" }).click();
  await page.getByRole("heading", { name: "Administrator sign-in" }).waitFor();

  await server.close();
  server = undefined;
  server = await startAdministrationServer({ ...configuration, port: Number(initialUrl.port) });
  assert.equal(server.setupCode, undefined);
  await page.goto(server.origin);
  await page.getByLabel("Administrator password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Household administration" }).waitFor();
  await page.getByText("America/Chicago", { exact: true }).waitFor();
});

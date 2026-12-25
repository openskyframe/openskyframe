import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { firefox } from "playwright-core";
import { startAdministrationServer } from "../../src/server.ts";

import { launchTrustedFirefox, signInTestAdministrator, testAdministratorPassword, testCertificates } from "./support.ts";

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

  browser = await launchTrustedFirefox(join(directory, "firefox"), certificates.caPath);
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

test("a browser the administrator signed in from signs in through the form after sign-out, while wrong passwords from outside it have put every other browser into a refusal period", { timeout: 60_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-browser-"));
  const certificates = testCertificates(directory);
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  let browser: Awaited<ReturnType<typeof firefox.launchPersistentContext>> | undefined;
  t.after(async () => {
    await browser?.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  server = await startAdministrationServer({ directory: join(directory, "data"), host: "127.0.0.1", port: 0, ...certificates });
  const { origin, setupCode } = server;
  assert.ok(setupCode);
  /** Posts a sign-in from outside the browser, with no cookie, and gives the status of the reply. */
  const signInFromOutside = (password: string) => new Promise<number | undefined>((resolve, reject) => {
    const asked = request(origin + "/sign-in", {
      method: "POST", agent: false, ca: readFileSync(certificates.caPath),
      headers: { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" },
    }, (reply) => {
      reply.on("error", reject);
      reply.on("end", () => resolve(reply.statusCode));
      reply.resume();
    });
    asked.on("error", reject);
    asked.end(new URLSearchParams({ password }).toString());
  });

  browser = await launchTrustedFirefox(join(directory, "firefox"), certificates.caPath);
  const page = await browser.newPage();
  await page.goto(origin);
  await page.getByLabel("Setup code").fill(setupCode);
  await page.getByLabel("Administrator password").fill(testAdministratorPassword);
  await page.getByLabel("Household timezone").selectOption("America/Chicago");
  await page.getByRole("button", { name: "Create administrator" }).click();
  await signInTestAdministrator(page);
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("heading", { name: "Administrator sign-in" }).waitFor();

  for (let count = 1; count <= 5; count++) assert.equal(await signInFromOutside("harbour kettle violin moss"), 401);
  assert.equal(await signInFromOutside(testAdministratorPassword), 429);

  await signInTestAdministrator(page);
});

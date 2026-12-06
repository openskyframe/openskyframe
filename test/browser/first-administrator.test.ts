import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { firefox } from "playwright-core";
import { startAdministrationServer } from "../../src/server.ts";

import { launchTrustedFirefox, testCertificates } from "./support.ts";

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

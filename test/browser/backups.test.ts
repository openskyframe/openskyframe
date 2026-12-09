import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startAdministrationServer } from "../../src/server.ts";

import { launchTrustedFirefox, signInTestAdministrator, testAdministratorPassword, testCertificates } from "./support.ts";

test("an administrator sets up backups by copying the recovery key shown and typing it back, and the Backups section then offers Back up now", { timeout: 60_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-backups-browser-"));
  const certificates = testCertificates(directory);
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  let browser: Awaited<ReturnType<typeof launchTrustedFirefox>> | undefined;
  t.after(async () => {
    await browser?.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  server = await startAdministrationServer({ directory: join(directory, "data"), host: "127.0.0.1", port: 0, ...certificates });
  assert.ok(server.setupCode);
  browser = await launchTrustedFirefox(join(directory, "firefox"), certificates.caPath);
  const page = await browser.newPage();
  await page.goto(server.origin);
  await page.getByLabel("Setup code").fill(server.setupCode);
  await page.getByLabel("Administrator password").fill(testAdministratorPassword);
  await page.getByLabel("Household timezone").selectOption("America/Chicago");
  await page.getByRole("button", { name: "Create administrator" }).click();
  await signInTestAdministrator(page);
  await page.getByText("Backups are not set up.").waitFor();

  await page.getByRole("button", { name: "Set up backups" }).click();
  await page.getByRole("heading", { name: "Save your recovery key" }).waitFor();
  const shown = page.locator("code.recovery-key");
  const recoveryKey = (await shown.innerText()).trim();
  assert.match(recoveryKey, /^AGE-SECRET-KEY-1[0-9A-Z]{58}$/);
  // Copied as an administrator copies it: selected on the page, copied, and pasted into the field.
  await shown.selectText();
  await page.keyboard.press("Control+C");
  const typedBack = page.getByLabel("Type the recovery key");
  await typedBack.focus();
  await page.keyboard.press("Control+V");
  assert.equal((await typedBack.inputValue()).trim(), recoveryKey);
  await page.getByRole("button", { name: "Confirm recovery key" }).click();

  await page.getByRole("status").filter({ hasText: "Backups are set up." }).waitFor();
  await page.getByRole("button", { name: "Back up now" }).waitFor();
  assert.equal(await page.getByText(recoveryKey).count(), 0);
});

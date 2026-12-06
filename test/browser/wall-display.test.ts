import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { firefox, type BrowserContext } from "playwright-core";
import { startAdministrationServer } from "../../src/server.ts";
import { launchTrustedFirefox, testCertificates } from "./support.ts";

test("separate trusted browsers pair a display and the wall reopens the calendar after a browser restart", { timeout: 60_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-wall-browser-"));
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  let administrator: BrowserContext | undefined;
  let display: BrowserContext | undefined;
  t.after(async () => {
    await display?.close();
    await administrator?.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const certificates = testCertificates(directory);
  server = await startAdministrationServer({
    directory: join(directory, "data"), host: "127.0.0.1", port: 0, ...certificates,
  });
  const { origin, setupCode } = server;
  assert.ok(setupCode);
  const wallUrl = origin + "/wall";
  const wallProfile = join(directory, "wall-firefox");
  administrator = await launchTrustedFirefox(join(directory, "admin-firefox"), certificates.caPath);
  display = await launchTrustedFirefox(wallProfile, certificates.caPath);
  const admin = await administrator.newPage();
  const wall = await display.newPage();
  const password = "window garden night lamp";

  await admin.goto(origin);
  await admin.getByLabel("Setup code").fill(setupCode);
  await admin.getByLabel("Administrator password").fill(password);
  await admin.getByLabel("Household timezone").selectOption("America/Chicago");
  await admin.getByRole("button", { name: "Create administrator" }).click();
  await admin.getByRole("heading", { name: "Administrator sign-in" }).waitFor();
  await admin.getByLabel("Administrator password").fill(password);
  await admin.getByRole("button", { name: "Sign in" }).click();

  assert.equal((await wall.goto(origin + "/wall/calendar"))?.status(), 403);
  await wall.goto(wallUrl);
  await wall.getByLabel("Server URL").fill(origin);
  await wall.getByRole("button", { name: "Connect display" }).click();
  await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor();
  const pairingCode = (await wall.locator("code").innerText()).trim();
  await admin.getByLabel("Pairing code").fill(pairingCode);
  await admin.getByRole("button", { name: "Approve display" }).click();
  await admin.getByRole("status").filter({ hasText: "Wall display approved" }).waitFor();
  await wall.getByText("No events this month.").waitFor();
  const currentMonth = await wall.getByRole("heading", { level: 1 }).innerText();
  await wall.getByRole("link", { name: "Previous month" }).click();
  assert.notEqual(await wall.getByRole("heading", { level: 1 }).innerText(), currentMonth);
  await wall.getByRole("link", { name: "Next month" }).click();
  await wall.getByRole("heading", { name: currentMonth }).waitFor();
  await wall.getByRole("link", { name: "Previous month" }).click();
  await wall.getByRole("link", { name: "Today" }).click();
  await wall.getByRole("heading", { name: currentMonth }).waitFor();

  await wall.goto(origin + "/admin");
  await wall.getByRole("heading", { name: "Administrator sign-in" }).waitFor();
  await display.close();
  display = undefined;
  display = await firefox.launchPersistentContext(wallProfile, { ignoreHTTPSErrors: false });
  const restartedWall = await display.newPage();
  await restartedWall.goto(origin);
  await restartedWall.getByRole("heading", { name: currentMonth }).waitFor();
  assert.equal(await restartedWall.getByLabel("Server URL").count(), 0);

  await admin.getByRole("button", { name: "Revoke wall display 1" }).click();
  assert.equal((await restartedWall.reload())?.status(), 403);
  await restartedWall.getByRole("link", { name: "Connect a wall display" }).click();
  const savedAddress = restartedWall.getByLabel("Server URL");
  await restartedWall.waitForFunction(
    (expected) => document.querySelector<HTMLInputElement>('input[name="serverUrl"]')?.value === expected,
    origin,
  );
  assert.equal(await savedAddress.inputValue(), origin);
});

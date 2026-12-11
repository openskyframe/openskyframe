import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BrowserContext } from "playwright-core";
import { startAdministrationServer } from "../../src/server.ts";
import { claimAndPairWall, launchTrustedFirefox, testCertificates } from "./support.ts";

test("when the server stops with text typed into a meal slot's form, the text stays in the visible field, Save meal is disabled and the form says saving is paused, while a plan page and a slot's form with nothing typed leave for the disconnected calendar (#178)", { timeout: 90_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-meals-browser-"));
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  const contexts: BrowserContext[] = [];
  t.after(async () => {
    for (const context of contexts.reverse()) await context.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const host = process.env.OPENSKYFRAME_TEST_LAN_HOST ?? "127.0.0.1";
  const certificates = testCertificates(directory, host);
  server = await startAdministrationServer({ directory: join(directory, "data"), host, port: 0, ...certificates });
  const { origin, setupCode } = server;
  assert.ok(setupCode);
  for (const role of ["admin", "wall"]) contexts.push(await launchTrustedFirefox(join(directory, role), certificates.caPath));
  const admin = await contexts[0].newPage();
  const wall = await contexts[1].newPage();
  await claimAndPairWall(admin, wall, origin, setupCode);

  await wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Meals" }).click();
  await wall.getByRole("heading", { name: /^Meals, /, level: 1 }).waitFor();
  await wall.locator(".meal-slots a").nth(2).click();
  const entry = wall.getByLabel("Meal entry");
  await entry.fill("Tacos, rice and salad");

  // Two more pages of the same wall display, with no draft open: the plan, and the form of another slot.
  const plan = await contexts[1].newPage();
  await plan.goto(origin + "/wall/meals");
  await plan.getByRole("heading", { name: /^Meals, /, level: 1 }).waitFor();
  const untouched = await contexts[1].newPage();
  await untouched.goto(origin + "/wall/meals");
  await untouched.locator(".meal-slots a").nth(1).click();
  await untouched.getByLabel("Meal entry").waitFor();

  await server.close();
  server = undefined;
  // The form asks the server again within 15 seconds, and finds it gone.
  const status = wall.getByRole("status").filter({ hasText: "Server connection lost. Saving is paused." });
  await status.waitFor({ timeout: 25_000 });

  assert.equal(await entry.isVisible(), true);
  assert.equal(await entry.inputValue(), "Tacos, rice and salad");
  assert.equal(await wall.getByRole("button", { name: "Save meal" }).isDisabled(), true);
  assert.equal(new URL(wall.url()).pathname, "/wall/meals/slot");
  for (const left of [plan, untouched]) {
    await left.getByText("Disconnected · Read-only").waitFor({ timeout: 25_000 });
    assert.equal(new URL(left.url()).pathname, "/wall/calendar");
  }
});

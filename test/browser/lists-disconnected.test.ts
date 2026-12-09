import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BrowserContext } from "playwright-core";
import { startAdministrationServer } from "../../src/server.ts";
import { claimAndPairWall, launchTrustedFirefox, testCertificates } from "./support.ts";

test("when the server stops with text typed into a list's item field, the text stays in the visible field and the words \"Unavailable while disconnected\" replace the list (#173)", { timeout: 90_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-lists-browser-"));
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

  await wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Lists" }).click();
  await wall.getByLabel("List name").fill("Groceries");
  await wall.getByRole("button", { name: "Create list" }).click();
  await wall.getByRole("heading", { name: "Groceries" }).waitFor();
  const item = wall.getByLabel("Item", { exact: true });
  await item.fill("Milk");
  await wall.getByRole("button", { name: "Add item" }).click();
  await wall.getByRole("listitem").filter({ hasText: "Milk" }).waitFor();
  await item.fill("Oat milk, 2 litres");

  await server.close();
  server = undefined;
  // The list's page asks the server again within 15 seconds, and finds it gone.
  const unavailable = wall.getByText("Unavailable while disconnected", { exact: true }).first();
  await unavailable.waitFor({ timeout: 25_000 });

  assert.equal(await item.isVisible(), true);
  assert.equal(await item.inputValue(), "Oat milk, 2 litres");
  assert.equal(await wall.getByRole("button", { name: "Add item" }).isDisabled(), true);
  assert.equal(await wall.getByRole("status").filter({ hasText: "Server connection lost. Saving is paused." }).isVisible(), true);
  assert.equal(await wall.getByRole("heading", { name: "Groceries" }).count(), 0);
  assert.equal(await wall.getByText("Milk", { exact: true }).count(), 0);
  assert.doesNotMatch(await wall.title(), /Groceries/);
  assert.equal(new URL(wall.url()).pathname, "/wall/lists/view");
});

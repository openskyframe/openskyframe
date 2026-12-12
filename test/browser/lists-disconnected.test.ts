import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BrowserContext } from "playwright-core";
import { startAdministrationServer } from "../../src/server.ts";
import { claimAndPairWall, launchTrustedFirefox, testAdministratorPassword, testCertificates, unclaimedHousehold } from "./support.ts";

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

test("when the server stops, the confirmation that removes the checked items and the one that deletes the list, with a password typed into it, each leave for the disconnected calendar, with nothing of the list on the page (#172)", { timeout: 90_000 }, async (t) => {
  const { admin, wall, origin, setupCode, stopServer } = await unclaimedHousehold(t);
  await claimAndPairWall(admin, wall, origin, setupCode);
  await wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Lists" }).click();
  await wall.getByLabel("List name").fill("Groceries");
  await wall.getByRole("button", { name: "Create list" }).click();
  await wall.getByRole("heading", { name: "Groceries" }).waitFor();
  await wall.getByLabel("Item", { exact: true }).fill("Milk");
  await wall.getByRole("button", { name: "Add item" }).click();
  await wall.getByRole("button", { name: "Check off Milk" }).click();
  await wall.getByRole("heading", { name: "Checked items", exact: true }).waitFor();
  const listAddress = wall.url();

  // A second page of the same wall display holds the deletion confirmation, the password typed.
  const deletion = await wall.context().newPage();
  await deletion.goto(listAddress);
  await deletion.getByRole("link", { name: "Delete list" }).click();
  await deletion.getByRole("heading", { name: "Delete list" }).waitFor();
  await deletion.getByLabel("Administrator password").fill(testAdministratorPassword);
  await wall.getByRole("link", { name: "Remove checked items" }).click();
  await wall.getByRole("heading", { name: "Remove checked items" }).waitFor();

  await stopServer();
  // Each confirmation asks the server again within 15 seconds, and finds it gone.
  for (const page of [wall, deletion]) {
    await page.waitForURL((url) => url.pathname === "/wall/calendar" && url.searchParams.has("disconnected"), { timeout: 25_000 });
    await page.locator("[data-snapshot-calendar]").waitFor({ state: "attached" });
    const text = await page.locator("body").innerText();
    for (const word of ["Groceries", "Milk", "Remove checked items", "Delete list"]) assert.doesNotMatch(text, new RegExp(word));
    assert.equal(await page.getByLabel("Administrator password").count(), 0);
    assert.doesNotMatch(await page.title(), /Groceries/);
  }
});

test("when the server stops, the rename and item forms with nothing typed into them leave for the disconnected calendar, while a rename form with a name typed into it stays with the name in the visible field and Save name disabled", { timeout: 90_000 }, async (t) => {
  const { admin, wall, origin, setupCode, stopServer } = await unclaimedHousehold(t);
  await claimAndPairWall(admin, wall, origin, setupCode);
  await wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Lists" }).click();
  await wall.getByLabel("List name").fill("Groceries");
  await wall.getByRole("button", { name: "Create list" }).click();
  await wall.getByRole("heading", { name: "Groceries" }).waitFor();
  await wall.getByLabel("Item", { exact: true }).fill("Milk");
  await wall.getByRole("button", { name: "Add item" }).click();
  await wall.getByRole("link", { name: "Edit Milk" }).waitFor();
  const listAddress = wall.url();

  // Three pages of the same wall display: a rename form with a name typed, and a rename form and an item form as the
  // server rendered them, holding the list's name and the item's text, with nothing typed.
  await wall.getByRole("link", { name: "Rename list" }).click();
  const name = wall.getByLabel("List name");
  await name.fill("Weekly groceries");
  const untouched = [];
  for (const link of ["Rename list", "Edit Milk"]) {
    const page = await wall.context().newPage();
    await page.goto(listAddress);
    await page.getByRole("link", { name: link }).click();
    await page.getByRole("button", { name: link === "Rename list" ? "Save name" : "Save item" }).waitFor();
    untouched.push(page);
  }
  assert.equal(await untouched[0].getByLabel("List name").inputValue(), "Groceries");
  assert.equal(await untouched[1].getByLabel("Item", { exact: true }).inputValue(), "Milk");

  await stopServer();
  // Each form asks the server again within 15 seconds, and finds it gone.
  await wall.getByRole("status").filter({ hasText: "Server connection lost. Saving is paused." }).waitFor({ timeout: 25_000 });
  assert.equal(await name.isVisible(), true);
  assert.equal(await name.inputValue(), "Weekly groceries");
  assert.equal(await wall.getByRole("button", { name: "Save name" }).isDisabled(), true);
  assert.equal(new URL(wall.url()).pathname, "/wall/lists/rename");
  for (const page of untouched) {
    await page.waitForURL((url) => url.pathname === "/wall/calendar" && url.searchParams.has("disconnected"), { timeout: 25_000 });
    await page.locator("[data-snapshot-calendar]").waitFor({ state: "attached" });
    const text = await page.locator("body").innerText();
    for (const word of ["Groceries", "Milk"]) assert.doesNotMatch(text, new RegExp(word));
    assert.doesNotMatch(await page.title(), /Groceries/);
  }
});

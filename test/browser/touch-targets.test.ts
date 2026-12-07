import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BrowserContext, Locator } from "playwright-core";
import { startAdministrationServer } from "../../src/server.ts";
import { claimAndPairWall, launchTrustedFirefox, testCertificates } from "./support.ts";

const minimumTarget = 44;

async function target(control: Locator) {
  const box = await control.boundingBox();
  assert.ok(box, "Expected a rendered control");
  return box;
}

async function assertKeyboardFocusIsVisible(control: Locator) {
  await control.focus();
  const focus = await control.evaluate((element) => {
    const style = getComputedStyle(element);
    return { focused: element.matches(":focus-visible"), outline: style.outlineStyle, width: parseFloat(style.outlineWidth) };
  });
  assert.equal(focus.focused, true);
  assert.notEqual(focus.outline, "none");
  assert.ok(focus.width >= 2, `Expected a visible focus outline, got ${focus.width}px`);
}

test("opening, expanding, editing and deleting an event are separate touch targets", { timeout: 90_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-touch-targets-"));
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
  server = await startAdministrationServer({ directory: join(directory, "data"), host: "127.0.0.1", port: 0, ...certificates });
  const { origin, setupCode } = server;
  assert.ok(setupCode);
  administrator = await launchTrustedFirefox(join(directory, "admin-firefox"), certificates.caPath);
  display = await launchTrustedFirefox(join(directory, "wall-firefox"), certificates.caPath);
  const admin = await administrator.newPage();
  const wall = await display.newPage();
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await claimAndPairWall(admin, wall, origin, setupCode);
  await admin.getByRole("checkbox", { name: "Allow wall editing" }).check();
  await admin.getByRole("button", { name: "Save calendar settings" }).click();
  await admin.getByText("Calendar settings saved.").waitFor();

  const june = origin + "/wall/calendar?month=2027-06";
  await wall.goto(june);
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").fill("Picnic");
  await wall.getByLabel("Event type").selectOption("all-day");
  await wall.getByLabel("Date", { exact: true }).fill("2027-06-19");
  await wall.getByLabel("Location").fill("Riverside park");
  await wall.getByLabel("Notes").fill("Bring a blanket");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByText("Event saved.", { exact: true }).waitFor();

  const eventLink = wall.getByRole("link", { name: "Picnic" });
  const disclosure = wall.locator(".events summary");
  const notes = wall.getByText("Bring a blanket", { exact: true });
  await eventLink.waitFor();
  const monthUrl = wall.url();
  assert.equal(await wall.locator("summary a").count(), 0);
  assert.equal(await disclosure.count(), 1);
  const [linkBox, disclosureBox] = [await target(eventLink), await target(disclosure)];
  for (const box of [linkBox, disclosureBox]) {
    assert.ok(box.height >= minimumTarget, `Expected a target at least ${minimumTarget}px high, got ${box.height}px`);
    assert.ok(box.width >= minimumTarget, `Expected a target at least ${minimumTarget}px wide, got ${box.width}px`);
  }
  assert.ok(disclosureBox.y >= linkBox.y + linkBox.height, "Expected the event link and its disclosure not to overlap");
  assert.equal(await notes.isVisible(), false);
  await assertKeyboardFocusIsVisible(eventLink);
  await assertKeyboardFocusIsVisible(disclosure);
  await disclosure.press("Enter");
  await notes.waitFor();
  await wall.getByText("Riverside park", { exact: true }).waitFor();
  assert.equal(wall.url(), monthUrl);
  await disclosure.click();
  await notes.waitFor({ state: "hidden" });
  assert.equal(wall.url(), monthUrl);

  await eventLink.click();
  await wall.getByRole("heading", { name: "Picnic" }).waitFor();
  const edit = wall.getByRole("link", { name: "Edit", exact: true });
  const deletion = wall.getByRole("link", { name: "Delete", exact: true });
  const back = wall.getByRole("link", { name: "Return to calendar" });
  const [editBox, deleteBox, backBox] = [await target(edit), await target(deletion), await target(back)];
  for (const box of [editBox, deleteBox, backBox]) {
    assert.ok(box.height >= minimumTarget, `Expected a target at least ${minimumTarget}px high, got ${box.height}px`);
    assert.ok(box.width >= minimumTarget, `Expected a target at least ${minimumTarget}px wide, got ${box.width}px`);
  }
  const besideGap = deleteBox.x - (editBox.x + editBox.width);
  const belowGap = deleteBox.y - (editBox.y + editBox.height);
  assert.ok(Math.max(besideGap, belowGap) >= 8, "Expected visible spacing between Edit and Delete");
  assert.ok(backBox.y - (deleteBox.y + deleteBox.height) >= 8, "Expected Return to calendar to sit clear of Delete");
  for (const control of [edit, deletion, back]) await assertKeyboardFocusIsVisible(control);
  await back.press("Enter");
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();

  await display.setOffline(true);
  await wall.getByText("Disconnected · Read-only").waitFor({ timeout: 25_000 });
  await wall.getByText("Picnic", { exact: true }).waitFor();
  assert.equal(await wall.getByRole("link", { name: "Picnic" }).count(), 0);
  assert.equal(await notes.isVisible(), false);
  await disclosure.press("Enter");
  await notes.waitFor();
  await wall.getByText("Riverside park", { exact: true }).waitFor();
});

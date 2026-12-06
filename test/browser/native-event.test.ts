import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BrowserContext } from "playwright-core";
import { startAdministrationServer } from "../../src/server.ts";
import { claimAndPairWall, launchTrustedFirefox, testCertificates } from "./support.ts";

test("a paired wall creates timed and all-day events that persist across a server restart", { timeout: 60_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-event-browser-"));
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
  const configuration = { directory: join(directory, "data"), host: "127.0.0.1", port: 0, ...certificates };
  server = await startAdministrationServer(configuration);
  const { origin, setupCode } = server;
  assert.ok(setupCode);
  administrator = await launchTrustedFirefox(join(directory, "admin-firefox"), certificates.caPath);
  display = await launchTrustedFirefox(join(directory, "wall-firefox"), certificates.caPath);
  const admin = await administrator.newPage();
  const wall = await display.newPage();
  await claimAndPairWall(admin, wall, origin, setupCode);

  const monthUrl = origin + "/wall/calendar?month=2027-06";
  const addEvent = wall.getByRole("link", { name: "Add event" });
  const saved = wall.getByRole("status").filter({ hasText: "Event saved." });
  await wall.goto(monthUrl);
  assert.equal(await addEvent.count(), 0);
  await admin.getByRole("checkbox", { name: "Allow wall editing" }).check();
  await admin.getByRole("button", { name: "Save calendar settings" }).click();
  await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
  await wall.reload();

  await addEvent.click();
  await wall.getByLabel("Title").fill("Cancelled appointment");
  await wall.getByRole("link", { name: "Cancel" }).click();
  assert.equal(wall.url(), monthUrl);
  await wall.getByText("No events this month.").waitFor();
  assert.equal(await saved.count(), 0);

  await addEvent.click();
  await wall.getByText("Native calendar", { exact: true }).waitFor();
  assert.equal(await wall.getByLabel("Event timezone").inputValue(), "America/Chicago");
  await wall.getByLabel("Event timezone").selectOption("America/New_York");
  await wall.getByLabel("Title").fill("Evening appointment");
  await wall.getByLabel("Start", { exact: true }).fill("2027-06-05T21:30");
  await wall.getByLabel("End", { exact: true }).fill("2027-06-05T20:30");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("alert").filter({ hasText: "The end must be after the start." }).waitFor();
  assert.equal(await saved.count(), 0);
  assert.equal(await wall.getByLabel("Title").inputValue(), "Evening appointment");

  await wall.getByLabel("End", { exact: true }).fill("2027-06-05T22:15");
  await wall.getByRole("button", { name: "Save event" }).click();
  await saved.waitFor();
  const timedCell = wall.getByRole("cell").filter({ has: wall.locator('time.day-number[datetime="2027-06-05"]') });
  await timedCell.getByText("Evening appointment", { exact: true }).waitFor();
  assert.equal(await timedCell.getByText("8:30 PM", { exact: true }).getAttribute("datetime"), "2027-06-06T01:30:00.000Z");

  await addEvent.click();
  await wall.getByLabel("Title").fill("Family day");
  await wall.getByLabel("Event type").selectOption("all-day");
  await wall.getByLabel("Date", { exact: true }).fill("2027-06-01");
  await wall.getByRole("button", { name: "Save event" }).click();
  await saved.waitFor();
  const allDayCell = wall.getByRole("cell").filter({ has: wall.locator('time.day-number[datetime="2027-06-01"]') });
  await allDayCell.getByText("Family day", { exact: true }).waitFor();
  await allDayCell.getByText("All day", { exact: true }).waitFor();

  await server.close();
  server = undefined;
  server = await startAdministrationServer({ ...configuration, port: Number(new URL(origin).port) });
  await wall.goto(monthUrl);
  assert.equal(await wall.getByText("Evening appointment", { exact: true }).count(), 1);
  assert.equal(await wall.getByText("Family day", { exact: true }).count(), 1);
  assert.equal(await wall.getByText("Cancelled appointment", { exact: true }).count(), 0);
  assert.equal(await saved.count(), 0);
});

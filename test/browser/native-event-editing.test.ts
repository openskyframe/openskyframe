import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { startAdministrationServer } from "../../src/server.ts";
import { claimAndPairWall, launchTrustedFirefox, pairWall, testCertificates } from "./support.ts";

const june = "/wall/calendar?month=2027-06";

async function pairedEditingWall(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-editing-browser-"));
  const host = process.env.OPENSKYFRAME_TEST_LAN_HOST ?? "127.0.0.1";
  const certificates = testCertificates(directory, host);
  const configuration = { directory: join(directory, "data"), host, port: 0, ...certificates };
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  const contexts: BrowserContext[] = [];
  t.after(async () => {
    for (const context of contexts.reverse()) await context.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  server = await startAdministrationServer(configuration);
  const { origin, setupCode } = server;
  assert.ok(setupCode);
  for (const role of ["admin", "wall"]) {
    contexts.push(await launchTrustedFirefox(join(directory, role), certificates.caPath));
  }
  const admin = await contexts[0].newPage();
  const wall = await contexts[1].newPage();
  await claimAndPairWall(admin, wall, origin, setupCode);
  await admin.getByRole("checkbox", { name: "Allow wall editing" }).check();
  await admin.getByRole("button", { name: "Save calendar settings" }).click();
  await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
  return {
    admin, wall, origin, display: contexts[1],
    async restartServer() {
      await server?.close();
      server = undefined;
      server = await startAdministrationServer({ ...configuration, port: Number(new URL(origin).port) });
    },
  };
}

async function addTimedEvent(wall: Page, origin: string, title: string, start: string, end: string, timezone: string) {
  await wall.goto(origin + june);
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").fill(title);
  await wall.getByLabel("Start", { exact: true }).fill(start);
  await wall.getByLabel("End", { exact: true }).fill(end);
  await wall.getByLabel("Event timezone").selectOption(timezone);
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
}

function dayCell(page: Page, date: string) {
  return page.getByRole("cell").filter({ has: page.locator(`time.day-number[datetime="${date}"]`) });
}

test("a paired wall edits an existing timed event, keeps the draft on invalid input, and switches it to all day", { timeout: 90_000 }, async (t) => {
  const { wall, origin, display, restartServer } = await pairedEditingWall(t);
  await addTimedEvent(wall, origin, "Dentist", "2027-06-05T21:30", "2027-06-05T22:15", "America/New_York");
  const saved = wall.getByRole("status").filter({ hasText: "Event saved." });
  const title = wall.getByLabel("Title");
  const start = wall.getByLabel("Start", { exact: true });
  const end = wall.getByLabel("End", { exact: true });
  const save = wall.getByRole("button", { name: "Save event" });

  await dayCell(wall, "2027-06-05").getByRole("link", { name: "Dentist" }).click();
  await wall.getByRole("heading", { name: "Dentist" }).waitFor();
  await wall.getByText("Event timezone: America/New_York", { exact: true }).waitFor();
  await wall.getByRole("link", { name: "Edit", exact: true }).click();
  await wall.getByRole("heading", { name: "Edit event" }).waitFor();
  assert.equal(await title.inputValue(), "Dentist");
  assert.equal(await wall.getByLabel("Event type").inputValue(), "timed");
  assert.equal(await start.inputValue(), "2027-06-05T21:30");
  assert.equal(await end.inputValue(), "2027-06-05T22:15");
  assert.equal(await wall.getByLabel("Event timezone").inputValue(), "America/New_York");

  // An end before the start is explained on the form, and nothing is saved.
  await title.fill("Dentist checkup");
  await start.fill("2027-06-11T00:30");
  await end.fill("2027-06-10T23:00");
  await save.click();
  await wall.getByRole("alert").filter({ hasText: "The end must be after the start." }).waitFor();
  assert.equal(await wall.getByRole("heading", { name: "Edit event" }).count(), 1);
  assert.equal(await title.inputValue(), "Dentist checkup");
  assert.equal(await start.inputValue(), "2027-06-11T00:30");
  assert.equal(await end.inputValue(), "2027-06-10T23:00");
  assert.equal(await save.isEnabled(), true);
  const calendar = await display.newPage();
  await calendar.goto(origin + june);
  const unchanged = dayCell(calendar, "2027-06-05");
  await unchanged.getByRole("link", { name: "Dentist", exact: true }).waitFor();
  assert.equal(await unchanged.getByText("8:30 PM", { exact: true }).getAttribute("datetime"), "2027-06-06T01:30:00.000Z");
  assert.equal(await calendar.getByText("Dentist checkup", { exact: true }).count(), 0);
  await calendar.close();

  // 12:30 AM on June 11 in New York is 11:30 PM on June 10 in the household timezone, America/Chicago.
  await end.fill("2027-06-11T00:55");
  await save.click();
  await saved.waitFor();
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();
  const moved = dayCell(wall, "2027-06-10");
  await moved.getByRole("link", { name: "Dentist checkup" }).waitFor();
  assert.equal(await moved.getByText("11:30 PM", { exact: true }).getAttribute("datetime"), "2027-06-11T04:30:00.000Z");
  assert.equal(await moved.getByText("11:55 PM", { exact: true }).getAttribute("datetime"), "2027-06-11T04:55:00.000Z");
  assert.equal(await wall.getByRole("link", { name: /Dentist/ }).count(), 1);
  assert.equal(await dayCell(wall, "2027-06-05").getByRole("listitem").count(), 0);

  await moved.getByRole("link", { name: "Dentist checkup" }).click();
  await wall.getByRole("link", { name: "Edit", exact: true }).click();
  await wall.getByLabel("Event type").selectOption("all-day");
  assert.equal(await start.isVisible(), false);
  await wall.getByLabel("Date", { exact: true }).fill("2027-06-20");
  await save.click();
  await saved.waitFor();
  const allDay = dayCell(wall, "2027-06-20");
  await allDay.getByRole("link", { name: "Dentist checkup" }).waitFor();
  await allDay.getByText("All day", { exact: true }).waitFor();
  assert.equal(await allDay.locator("time[datetime]:not(.day-number)").count(), 0);
  assert.equal(await wall.getByRole("link", { name: /Dentist/ }).count(), 1);
  assert.equal(await dayCell(wall, "2027-06-10").getByRole("listitem").count(), 0);

  await restartServer();
  await wall.goto(origin + june);
  await allDay.getByRole("link", { name: "Dentist checkup" }).waitFor();
  await allDay.getByText("All day", { exact: true }).waitFor();
  assert.equal(await wall.getByRole("link", { name: /Dentist/ }).count(), 1);
});

test("revoking a wall display with an edit form or delete confirmation open returns it to pairing without saving", { timeout: 90_000 }, async (t) => {
  const { admin, wall, origin } = await pairedEditingWall(t);
  await addTimedEvent(wall, origin, "Recital", "2027-06-12T18:00", "2027-06-12T19:30", "America/Chicago");
  const recital = wall.getByRole("link", { name: "Recital", exact: true });
  async function returnsToPairing() {
    await wall.getByRole("heading", { name: "Connect this wall display" }).waitFor();
    assert.equal(wall.url(), origin + "/wall");
    await pairWall(admin, wall, origin);
    await wall.goto(origin + june);
    await dayCell(wall, "2027-06-12").getByRole("link", { name: "Recital", exact: true }).waitFor();
    assert.equal(await wall.getByRole("listitem").count(), 1);
  }

  await recital.click();
  await wall.getByRole("link", { name: "Edit", exact: true }).click();
  await wall.getByLabel("Title").fill("Unsaved recital");
  await wall.getByRole("button", { name: "Save event" }).waitFor();
  await admin.getByRole("button", { name: "Revoke wall display 1" }).click();
  await wall.getByRole("button", { name: "Save event" }).click();
  await returnsToPairing();
  assert.equal(await wall.getByText("Unsaved recital", { exact: true }).count(), 0);
  assert.equal(await wall.getByRole("status").filter({ hasText: "Event saved." }).count(), 0);

  await recital.click();
  await wall.getByRole("link", { name: "Delete", exact: true }).click();
  await wall.getByRole("heading", { name: "Delete event" }).waitFor();
  const confirmDeletion = wall.getByRole("button", { name: "Delete event" });
  await confirmDeletion.waitFor();
  await admin.getByRole("button", { name: "Revoke wall display 2" }).click();
  await confirmDeletion.click();
  await returnsToPairing();
  assert.equal(await wall.getByRole("status").filter({ hasText: "Event deleted." }).count(), 0);
});

test("a paired wall opens, edits, saves, and deletes a native event using only the keyboard", { timeout: 90_000 }, async (t) => {
  const { wall, origin } = await pairedEditingWall(t);
  await addTimedEvent(wall, origin, "Swim lesson", "2027-06-08T16:00", "2027-06-08T17:00", "America/Chicago");
  await wall.goto(origin + june);

  // Every step below moves focus with Tab and acts with key presses. No pointer or scripted focus is used.
  async function tabTo(target: Locator) {
    await target.waitFor();
    for (let presses = 0; presses < 40; presses++) {
      await wall.keyboard.press("Tab");
      if (await target.evaluate((element) => element === document.activeElement)) return;
    }
    assert.fail(`Tab did not reach ${target}`);
  }
  async function activate(target: Locator) {
    await tabTo(target);
    await wall.keyboard.press("Enter");
  }
  async function retype(target: Locator, text: string) {
    await tabTo(target);
    await wall.keyboard.press("Control+A");
    await wall.keyboard.type(text);
  }
  const title = wall.getByLabel("Title");
  const edit = wall.getByRole("link", { name: "Edit", exact: true });
  const deletion = wall.getByRole("link", { name: "Delete", exact: true });
  const cancel = wall.getByRole("link", { name: "Cancel", exact: true });

  await activate(wall.getByRole("link", { name: "Swim lesson" }));
  await wall.getByRole("heading", { name: "Swim lesson" }).waitFor();
  await activate(edit);
  await wall.getByRole("heading", { name: "Edit event" }).waitFor();
  await retype(title, "Discarded draft");
  assert.equal(await title.inputValue(), "Discarded draft");
  await activate(cancel);
  await wall.getByRole("heading", { name: "Swim lesson" }).waitFor();

  await activate(edit);
  await wall.getByRole("heading", { name: "Edit event" }).waitFor();
  assert.equal(await title.inputValue(), "Swim lesson");
  await retype(title, "Swim practice");
  await retype(wall.getByLabel("Notes"), "Bring goggles");
  await activate(wall.getByRole("button", { name: "Save event" }));
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  const practice = dayCell(wall, "2027-06-08").getByRole("link", { name: "Swim practice" });
  await practice.waitFor();
  assert.equal(await wall.getByText("Discarded draft", { exact: true }).count(), 0);

  await activate(practice);
  await wall.getByRole("heading", { name: "Swim practice" }).waitFor();
  await wall.getByText("Bring goggles", { exact: true }).waitFor();
  await activate(deletion);
  await wall.getByRole("heading", { name: "Delete event" }).waitFor();
  await activate(cancel);
  await wall.getByRole("heading", { name: "Swim practice" }).waitFor();
  assert.equal(await wall.getByRole("heading", { name: "Delete event" }).count(), 0);

  await activate(deletion);
  await wall.getByRole("heading", { name: "Delete event" }).waitFor();
  await activate(wall.getByRole("button", { name: "Delete event" }));
  await wall.getByRole("status").filter({ hasText: "Event deleted." }).waitFor();
  await wall.getByText("No events this month.", { exact: true }).waitFor();
});

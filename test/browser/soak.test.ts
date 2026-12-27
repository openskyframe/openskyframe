// The soak test (spec #91, #257, #440) as its wall displays and its household's changes are in Firefox, against a server
// in this process whose household holds events already: what it changes there and what it leaves. The kinds of
// interruption it causes on an installation path are tested by the compressed rehearsal in CI (test/compose-path.sh
// soak-rehearsal), and its driver and watcher in test/soak.test.ts.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import type { Page } from "playwright-core";
import { firefoxWallDisplay, type InstallationAdapter } from "../install-check.ts";
import { soak } from "../soak.ts";
import { pairedEditingWall, replaceWithNewPage, testAdministratorPassword } from "./support.ts";

/** The titles of the events the month view of today holds on each date that has any, those it does not draw as well. */
async function eventsHeld(wall: Page, origin: string) {
  const page = await replaceWithNewPage(wall, origin + "/wall/calendar");
  const cells = await page.getByRole("cell").evaluateAll((elements) => elements.map((cell) => ({
    date: cell.querySelector("time.day-number")?.getAttribute("datetime") ?? "",
    titles: [...cell.querySelectorAll(".event-title")].map((title) => title.textContent ?? "").sort(),
  })));
  return { page, held: Object.fromEntries(cells.filter(({ titles }) => titles.length).map(({ date, titles }) => [date, titles])) };
}

/**
 * A household whose today holds more events than the month view draws, among them those an earlier run of the soak test
 * left there, and which holds another of them on another date of the month.
 */
async function householdWithEvents(t: TestContext) {
  const household = await pairedEditingWall(t);
  const { origin, dataDirectory } = household;
  let page = household.wall;
  const today = await page.locator('time.day-number[aria-current="date"]').getAttribute("datetime");
  assert.ok(today);
  const another = today.slice(0, 8) + (today.endsWith("10") ? "20" : "10");
  for (const [title, date] of [["Soak event 1", today], ["Soak event 2", today], ["Soak event 2, moved", today], ["Dentist", today], ["Soak event 1", another]]) {
    page = await replaceWithNewPage(page, origin + "/wall/calendar");
    await page.getByRole("link", { name: "Add event" }).click();
    await page.getByLabel("Title").fill(title);
    await page.getByLabel("Start", { exact: true }).fill(`${date}T09:00`);
    await page.getByLabel("End", { exact: true }).fill(`${date}T10:00`);
    await page.getByRole("button", { name: "Save event" }).click();
    await page.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  }
  const before = await eventsHeld(page, origin);
  assert.deepEqual(before.held, { [another]: ["Soak event 1"], [today]: ["Dentist", "Soak event 1", "Soak event 2", "Soak event 2, moved"] });
  return { origin, certificateAuthority: join(dataDirectory, "..", "ca.pem"), before: before.held, async after() { return (await eventsHeld(before.page, origin)).held; } };
}

test("a rehearsal against a household that holds an earlier run's events, more on today's date than the month view draws, recovers from every interruption, renames and removes its own events there, and leaves every other event", { timeout: 240_000 }, async (t) => {
  const { origin, certificateAuthority, before, after } = await householdWithEvents(t);
  const untouched: InstallationAdapter = {
    setupCode: () => assert.fail("The soak test asked for the setup code of a claimed household"),
    restart: () => assert.fail("The soak test restarted the server"),
    stop: () => assert.fail("The soak test stopped the server"),
    start: () => assert.fail("The soak test started the server"),
  };
  const log: string[] = [];
  const result = await soak({
    address: origin, certificateAuthority, adapter: untouched, wallDisplay: firefoxWallDisplay, seed: 91, hours: 72, rehearsal: true, preventRecovery: false,
    recoverWithin: 60_000, kinds: ["client restart", "short network loss"],
  }, { write: (line) => log.push(line) });
  assert.equal(result.passed, true, log.join("\n"));
  for (const change of [/ changed: renamed "/, / changed: removed "[^"]*"$/, / changed: removed "[^"]*, moved" at the end of the run$/]) {
    assert.ok(log.some((line) => change.test(line)), `Expected a line matching ${change}:\n${log.join("\n")}`);
  }
  assert.ok(!log.some((line) => line.includes("could not remove")), log.join("\n"));
  assert.deepEqual(await after(), before);
});

test("the soak test's command, stopped with Ctrl-C, which npm passes on a second time, removes its events, ends its log with a line that says it was stopped early, and exits with status 1", { timeout: 240_000 }, async (t) => {
  const { origin, certificateAuthority, before, after } = await householdWithEvents(t);
  // The adapter's commands go through `true`, which does nothing: the run causes nothing on this machine.
  const command = spawn(process.execPath, ["test/soak.ts", origin, "--certificate-authority", certificateAuthority, "--adapter", "service", "--through", "true",
    "--rehearsal", "--causes", "short network loss"], {
    env: { ...process.env, OPENSKYFRAME_ADMINISTRATOR_PASSWORD: testAdministratorPassword }, stdio: ["ignore", "pipe", "inherit"], timeout: 200_000,
  });
  const ended = once(command, "close");
  const log: string[] = [];
  for await (const line of createInterface(command.stdout)) {
    log.push(line);
    if (/ changed: created ".*" during the interruption$/.test(line)) {
      command.kill("SIGINT");
      setTimeout(() => command.kill("SIGINT"), 20);
    }
  }
  assert.deepEqual(await ended, [1, null], log.join("\n"));
  assert.equal(log.filter((line) => / changed: removed ".*" at the end of the run$/.test(line)).length, 2, log.join("\n"));
  assert.match(log.at(-1)!, / result: stopped early, before any interruption was recovered from$/);
  assert.deepEqual(await after(), before);
});

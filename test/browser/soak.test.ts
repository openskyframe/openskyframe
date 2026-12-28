// The soak test (spec #91, #257, #440) as its wall displays and its household's changes are in Firefox, against a server
// in this process whose household holds events already: what it changes there and what it leaves. The kinds of
// interruption it causes on an installation path are tested by the compressed rehearsal in CI (test/compose-path.sh
// soak-rehearsal), and its driver and watcher in test/soak.test.ts.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import type { Page } from "playwright-core";
import { firefoxWallDisplay, type InstallationAdapter } from "../install-check.ts";
import { ChangedByHousehold, type InterruptionKind } from "../soak-run.ts";
import { householdOnAWallDisplay, soak } from "../soak.ts";
import { pairedEditingWall, replaceWithNewPage, signInTestAdministrator, testAdministratorPassword } from "./support.ts";

/** The titles of the events the month view of today holds on each date that has any, those it does not draw as well. */
async function eventsHeld(wall: Page, origin: string) {
  const page = await replaceWithNewPage(wall, origin + "/wall/calendar");
  const cells = await page.getByRole("cell").evaluateAll((elements) => elements.map((cell) => ({
    date: cell.querySelector("time.day-number")?.getAttribute("datetime") ?? "",
    titles: [...cell.querySelectorAll(".event-title")].map((title) => title.textContent ?? "").sort(),
  })));
  return { page, held: Object.fromEntries(cells.filter(({ titles }) => titles.length).map(({ date, titles }) => [date, titles])) };
}

/** Adds an event of an hour on the date given, as a member of the household does, and returns the wall display's page. */
async function addEvent(wall: Page, origin: string, title: string, date: string) {
  const page = await replaceWithNewPage(wall, origin + "/wall/calendar");
  await page.getByRole("link", { name: "Add event" }).click();
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Start", { exact: true }).fill(`${date}T09:00`);
  await page.getByLabel("End", { exact: true }).fill(`${date}T10:00`);
  await page.getByRole("button", { name: "Save event" }).click();
  await page.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  return page;
}

async function todayOf(wall: Page) {
  const today = await wall.locator('time.day-number[aria-current="date"]').getAttribute("datetime");
  assert.ok(today);
  return today;
}

/** What a run may turn on and add in Household administration: whether wall editing is allowed, and the paired wall displays. */
async function administered(admin: Page, origin: string) {
  await admin.goto(origin + "/admin");
  const signIn = admin.getByRole("heading", { name: "Administrator sign-in" });
  await signIn.or(admin.getByRole("heading", { name: "Household administration" })).first().waitFor();
  if (await signIn.count()) await signInTestAdministrator(admin);
  return {
    wallEditing: await admin.getByRole("checkbox", { name: "Allow wall editing" }).isChecked(),
    displays: await admin.getByRole("button", { name: /^Revoke wall display/ }).evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))),
  };
}

/**
 * A household whose today holds more events than the month view draws, among them those an earlier run of the soak test
 * left there, and which holds another of them on another date of the month. Its wall displays may not edit events.
 */
async function householdWithEvents(t: TestContext) {
  const household = await pairedEditingWall(t);
  const { admin, origin, dataDirectory } = household;
  let page = household.wall;
  const today = await todayOf(page);
  const another = today.slice(0, 8) + (today.endsWith("10") ? "20" : "10");
  for (const [title, date] of [["Soak event 1", today], ["Soak event 2", today], ["Soak event 2, moved", today], ["Dentist", today], ["Soak event 1", another]]) {
    page = await addEvent(page, origin, title, date);
  }
  await admin.getByRole("checkbox", { name: "Allow wall editing" }).uncheck();
  await admin.getByRole("button", { name: "Save calendar settings" }).click();
  await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
  const read = async () => {
    const calendar = await eventsHeld(page, origin);
    page = calendar.page;
    return { held: calendar.held, ...await administered(admin, origin) };
  };
  const before = await read();
  assert.deepEqual(before, {
    held: { [another]: ["Soak event 1"], [today]: ["Dentist", "Soak event 1", "Soak event 2", "Soak event 2, moved"] },
    wallEditing: false, displays: ["Revoke wall display 1"],
  });
  return { ...household, certificateAuthority: join(dataDirectory, "..", "ca.pem"), before, after: read };
}

/** An installation path that the runs of this file never use: they cause nothing on this machine. */
const untouched: InstallationAdapter = {
  setupCode: () => assert.fail("The soak test asked for the setup code of a claimed household"),
  restart: () => assert.fail("The soak test restarted the server"),
  stop: () => assert.fail("The soak test stopped the server"),
  start: () => assert.fail("The soak test started the server"),
};
const rehearsal = {
  adapter: untouched, wallDisplay: firefoxWallDisplay, seed: 91, hours: 72, rehearsal: true, preventRecovery: false,
  recoverWithin: 60_000, kinds: ["client restart", "short network loss"] as InterruptionKind[],
};

test("a rehearsal against a household that holds an earlier run's events, more on today's date than the month view draws, recovers from every interruption, renames and removes its own events there, leaves every other event, and turns wall editing off and unpairs its wall displays again, as a run that cannot start does", { timeout: 240_000 }, async (t) => {
  const { origin, certificateAuthority, before, after } = await householdWithEvents(t);
  const log: string[] = [];
  const asked = { ...rehearsal, address: origin, certificateAuthority };
  const result = await soak(asked, { write: (line) => log.push(line) });
  assert.equal(result.passed, true, log.join("\n"));
  for (const change of [/ changed: renamed "/, / changed: removed "[^"]*"$/, / changed: removed "[^"]*, moved" at the end of the run$/]) {
    assert.ok(log.some((line) => change.test(line)), `Expected a line matching ${change}:\n${log.join("\n")}`);
  }
  assert.ok(!log.some((line) => line.includes("could not remove")), log.join("\n"));
  assert.match(log.at(-1)!, / result: pass: /);
  assert.deepEqual(await after(), before);

  const wallDisplay = { ...firefoxWallDisplay, start: async () => { throw new Error("the wall display did not start"); } };
  await assert.rejects(soak({ ...asked, wallDisplay }, { write: () => undefined }), /^Error: the wall display did not start$/);
  assert.deepEqual(await after(), before);
});

/** Resolves once what is read holds, asking again until the time given, in milliseconds, is over. */
async function until(what: string, time: number, holds: () => boolean) {
  for (const deadline = Date.now() + time; !holds();) {
    assert.ok(Date.now() < deadline, `Expected ${what} within ${time / 1000} s`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

test("the soak test's command, stopped with Ctrl-C, which npm passes on a second time, by its terminal closing, or with Ctrl-C that ends the program its output goes to as well, removes its events and puts back what else it changed, and ends its log with a line that says it was stopped early", { timeout: 400_000 }, async (t) => {
  const { origin, certificateAuthority, before, after } = await householdWithEvents(t);
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-soak-log-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const ending of ["Ctrl-C", "terminal closes", "Ctrl-C with | tee"] as const) {
    const file = join(directory, ending.replace(/\W+/g, "-"));
    // The adapter's commands go through `true`, which does nothing: the run causes nothing on this machine.
    const args = [process.execPath, "test/soak.ts", origin, "--certificate-authority", certificateAuthority, "--adapter", "service", "--through", "true",
      "--rehearsal", "--causes", "short network loss", "--log", file];
    // script(1) gives the command a pseudo-terminal of its own, which closes as script ends.
    const [program, ...rest] = ending === "terminal closes" ? ["script", "--quiet", "--flush", "--command", `exec ${args.map((arg) => `'${arg}'`).join(" ")}`, "/dev/null"] : args;
    const command = spawn(program, rest, {
      env: { ...process.env, OPENSKYFRAME_ADMINISTRATOR_PASSWORD: testAdministratorPassword }, stdio: ["ignore", "pipe", "pipe"], timeout: 200_000,
    });
    const ended = once(command, "exit");
    command.stderr.resume();
    for await (const line of createInterface(command.stdout)) {
      if (!/ changed: created ".*" during the interruption\s*$/.test(line)) continue;
      if (ending === "terminal closes") command.kill("SIGKILL");
      else {
        if (ending === "Ctrl-C with | tee") {
          command.stdout.destroy();
          command.stderr.destroy();
        }
        command.kill("SIGINT");
        setTimeout(() => command.kill("SIGINT"), 20);
      }
      if (ending !== "Ctrl-C") break;
    }
    const log = () => existsSync(file) ? readFileSync(file, "utf8").trimEnd().split("\n") : [];
    const [status] = await ended;
    if (ending !== "terminal closes") assert.equal(status, 1, `${ending}: ${log().join("\n")}`);
    await until(`a result in the log (${ending}); it holds:\n${log().join("\n")}\n`, 60_000, () => / result: /.test(log().at(-1) ?? ""));
    assert.match(log().at(-1)!, / result: stopped early, before any interruption was recovered from$/);
    assert.equal(log().filter((line) => / changed: removed ".*" at the end of the run$/.test(line)).length, 2, log().join("\n"));
    assert.deepEqual(await after(), before, ending);
  }
});

test("a run whose server is down as it ends, so that its wall display shows the disconnected calendar, takes no event as the household's for that, and once the server is back removes its events and puts back what else it changed", { timeout: 240_000 }, async (t) => {
  const { origin, certificateAuthority, before, after, stopServer, restartServer } = await householdWithEvents(t);
  const log: string[] = [];
  let back: Promise<void> | undefined;
  const result = await soak({ ...rehearsal, address: origin, certificateAuthority, kinds: ["short network loss"] }, {
    write(line) {
      log.push(line);
      if (!/ interruption 1 .*: recovered /.test(line)) return;
      back = stopServer().then(() => new Promise((resolve) => setTimeout(resolve, 20_000))).then(restartServer);
    },
  });
  await back;
  assert.match(result.reason, /^the installation's health report at the end said /);
  assert.ok(!log.some((line) => / could not (remove|turn|unpair) | left "/.test(line)), log.join("\n"));
  assert.match(log.at(-1)!, / result: fail: the installation's health report at the end said /);
  assert.deepEqual(await after(), before, log.join("\n"));
});

test("a wall display the household pairs while the soak test's own is being paired, which then fails, is left paired, and the log names it", { timeout: 120_000 }, async (t) => {
  const { origin, certificateAuthority, before, after, pairAnotherWall } = await householdWithEvents(t);
  let householdPaired: Promise<unknown> | undefined;
  const wallDisplay: typeof firefoxWallDisplay = {
    ...firefoxWallDisplay,
    async start(...asked) {
      const started = await firefoxWallDisplay.start(...asked);
      // The run's wall display is never given its pairing code, and goes away once the household has paired one of its
      // own, by when the run has listed the wall displays that were paired before.
      await started.context.route("**/wall/connect", async (route) => {
        await route.fulfill({ contentType: "text/html", body: "<!DOCTYPE html><title>No pairing code</title>" });
        setTimeout(() => { householdPaired = pairAnotherWall().finally(() => started.page.close()); }, 4_000);
      });
      return started;
    },
  };
  const log: string[] = [];
  await assert.rejects(soak({ ...rehearsal, address: origin, certificateAuthority, wallDisplay }, { write: (line) => log.push(line) }));
  await householdPaired;
  assert.deepEqual(await after(), { ...before, displays: [...before.displays, "Revoke wall display 2"] }, log.join("\n"));
  assert.ok(log.some((line) => line.includes("wall display 2") && line.includes("leaves it paired")), log.join("\n"));
});

test("the soak test changes and removes an event only when the last page before it does shows the title it gave the event, and never one of two of that title, whatever the household changes meanwhile", { timeout: 180_000 }, async (t) => {
  // The wall display's service worker asks for its pages itself, where a test cannot hold the request back.
  const household = await pairedEditingWall(t, { serviceWorkers: "block" });
  const { origin } = household;
  const today = await todayOf(household.wall);
  let member = await household.pairAnotherWall();
  const run = householdOnAWallDisplay(household.wall, origin);
  const titles = async () => {
    const { page, held } = await eventsHeld(member, origin);
    member = page;
    return held[today] ?? [];
  };
  /** A member of the household renames the event at another wall display. */
  const renameEvent = async (from: string, to: string) => {
    member = await replaceWithNewPage(member, origin + "/wall/calendar");
    const address = await member.getByRole("cell").locator("a").filter({ has: member.getByText(from, { exact: true }) }).getAttribute("href");
    member = await replaceWithNewPage(member, origin + address);
    await member.getByRole("link", { name: "Edit", exact: true }).click();
    await member.getByLabel("Title").fill(to);
    await member.getByRole("button", { name: "Save event" }).click();
    await member.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  };
  /** Has the household rename the event just before the server is given the run's next request of that method to that page. */
  const renamedBefore = (method: string, page: "edit" | "delete", from: string, to: string) => {
    let renamed = false;
    // The route stays until the test ends: taking away the last one lets the request it holds go on at once.
    return household.display.route(`**/wall/events/${page}*`, async (route) => {
      if (renamed || route.request().method() !== method) return route.fallback();
      renamed = true;
      await renameEvent(from, to);
      await route.continue();
    });
  };

  const left: string[] = [];
  const cases = [
    { opens: "GET", page: "delete", change: (title: string) => run.remove(title) }, { opens: "GET", page: "edit", change: (title: string) => run.rename(title, `${title}, moved`) },
    // Changed after the title was read: the server refuses the run's change of an event that is no longer as it was shown.
    { opens: "POST", page: "delete", change: (title: string) => run.remove(title) }, { opens: "POST", page: "edit", change: (title: string) => run.rename(title, `${title}, moved`) },
  ] as const;
  for (const [at, { opens, page, change }] of cases.entries()) {
    const title = `Soak event ${at + 1}`;
    await run.create(title);
    await renamedBefore(opens, page, title, `Dinner ${at + 1}`);
    await assert.rejects(change(title), (error) => error instanceof ChangedByHousehold, `${opens} ${page}`);
    left.push(`Dinner ${at + 1}`);
    assert.deepEqual(await titles(), left, `${opens} ${page}`);
  }

  await run.create("Soak event 9");
  member = await addEvent(member, origin, "Soak event 9", today);
  for (const change of [() => run.remove("Soak event 9"), () => run.rename("Soak event 9", "Soak event 9, moved")]) {
    await assert.rejects(change(), (error) => error instanceof ChangedByHousehold && error.message === `the household shows 2 events titled "Soak event 9" on the date it was created on`);
  }
  assert.deepEqual(await titles(), [...left, "Soak event 9", "Soak event 9"]);
});

test("while the server is down the soak test cannot tell whether the household holds an event, and takes it for the household's own neither then nor when it is back", { timeout: 120_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  const { origin, stopServer, restartServer } = household;
  const run = householdOnAWallDisplay(household.wall, origin, { within: 5_000 });
  await run.create("Soak event 1");
  await stopServer();
  for (const asked of [() => run.holds("Soak event 1"), () => run.rename("Soak event 1", "Soak event 1, moved"), () => run.remove("Soak event 1")]) {
    await assert.rejects(asked(), (error) => error instanceof Error && !(error instanceof ChangedByHousehold));
  }
  await restartServer();
  assert.equal(await run.holds("Soak event 1"), true);
  await run.remove("Soak event 1");
  assert.equal(await run.holds("Soak event 1"), false);
});

test("an event of the soak test's that the household made repeat is the household's: the soak test neither renames nor removes it, and does not wait for a control it no longer offers", { timeout: 120_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  const { origin } = household;
  const today = await todayOf(household.wall);
  let member = await household.pairAnotherWall();
  const run = householdOnAWallDisplay(household.wall, origin, { within: 5_000 });
  await run.create("Soak event 1");
  member = await replaceWithNewPage(member, origin + "/wall/calendar");
  await member.getByRole("cell").getByRole("link", { name: /Soak event 1/ }).click();
  await member.getByRole("link", { name: "Make this repeat" }).click();
  await member.getByRole("combobox", { name: "Repeats", exact: true }).selectOption({ label: "Daily" });
  await member.getByLabel("Administrator password").fill(testAdministratorPassword);
  await member.getByRole("button", { name: "Save series" }).click();
  await member.getByRole("status").filter({ hasText: "saved" }).waitFor();
  for (const change of [() => run.rename("Soak event 1", "Soak event 1, moved"), () => run.remove("Soak event 1")]) {
    await assert.rejects(change(), (error) => error instanceof ChangedByHousehold && error.message === 'the event titled "Soak event 1" repeats now');
  }
  const { held } = await eventsHeld(member, origin);
  assert.deepEqual(held[today], ["Soak event 1"]);
});

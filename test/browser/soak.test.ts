// The soak test (spec #91, #257, #440) as its wall displays and its household's changes are in Firefox, against a server
// in this process whose household holds events already: what a run changes there and what it leaves, whether it passes,
// cannot start or is stopped, and which events it takes for its own. A run whose server is down, and the pairing of its
// wall displays, are in soak-server-and-pairing.test.ts. The kinds of interruption it causes on an installation path are
// tested by the compressed rehearsal in CI (test/compose-path.sh soak-rehearsal), and its driver and watcher in
// test/soak.test.ts.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { firefoxWallDisplay } from "../install-check.ts";
import { ChangedByHousehold } from "../soak-run.ts";
import { householdOnAWallDisplay, soak } from "../soak.ts";
import { addEvent, administered, eventsHeld, householdWithEvents, rehearsal, todayOf } from "./soak-household.ts";
import { pairedEditingWall, replaceWithNewPage, testAdministratorPassword, unclaimedHousehold } from "./support.ts";

test("a rehearsal against a household that holds an earlier run's events, more on today's date than the month view draws, recovers from every interruption, renames and removes its own events there, leaves every other event and the household's settings, and unpairs its wall displays again, as a run that cannot start does", { timeout: 240_000 }, async (t) => {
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

test("a run against a household whose wall displays may not edit events stops at its start, pairing nothing and changing no setting, and says what to turn on and where; in a household it claims itself the run turns that on, and leaves it so for the next run", { timeout: 120_000 }, async (t) => {
  const { origin, certificateAuthority, before, after } = await householdWithEvents(t, { wallEditing: false });
  let started = false;
  const wallDisplay = { ...firefoxWallDisplay, start: async () => { started = true; throw new Error("the wall display did not start"); } };
  const log: string[] = [];
  await assert.rejects(soak({ ...rehearsal, address: origin, certificateAuthority, wallDisplay }, { write: (line) => log.push(line) }),
    /^Error: "Allow wall editing" is off in this household, .*turn it on in Household administration, under "Native calendar", and start the run again/);
  assert.equal(started, false);
  assert.ok(!log.some((line) => line.includes("put back:") || line.includes("turned ")), log.join("\n"));
  assert.deepEqual(await after(), before);

  const unclaimed = await unclaimedHousehold(t);
  const adapter = { ...rehearsal.adapter, setupCode: async () => unclaimed.setupCode! };
  const own = { ...rehearsal, adapter, address: unclaimed.origin, certificateAuthority: join(unclaimed.dataDirectory, "..", "ca.pem"), wallDisplay };
  for (const run of ["the run that claims it", "the next run"]) {
    await assert.rejects(soak(own, { write: () => undefined }), /^Error: the wall display did not start$/, run);
    assert.deepEqual(await administered(unclaimed.admin, unclaimed.origin), { wallEditing: true, displays: [] }, run);
  }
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
    await member.getByLabel("Title", { exact: true }).fill(to);
    await member.getByRole("button", { name: "Save event", exact: true }).click();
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

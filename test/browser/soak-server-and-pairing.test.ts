// The soak test (spec #91, #440) in Firefox when its server is down as it ends or as it reads the household, and when
// it cannot tell which wall display is its own: it takes neither an event nor a wall display for what it is not. A run
// that passes, or is stopped, is in soak.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { firefoxWallDisplay } from "../install-check.ts";
import { ChangedByHousehold } from "../soak-run.ts";
import { householdOnAWallDisplay, soak } from "../soak.ts";
import { administered, householdWithEvents, rehearsal } from "./soak-household.ts";
import { pairedEditingWall } from "./support.ts";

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

test("a wall display of the soak test's own that was paired just before the list of wall displays could not be read any more is left paired, and the log says that one may be and where to look, whether or not its pairing went on to the calendar", { timeout: 180_000 }, async (t) => {
  const { admin, origin, certificateAuthority, before, after, stopServer, restartServer } = await householdWithEvents(t);
  const displays = [...before.displays];
  const said: string[][] = [];
  for (const reachesCalendar of [true, false]) {
    let back: Promise<void> | undefined;
    const wallDisplay: typeof firefoxWallDisplay = {
      ...firefoxWallDisplay,
      async start(...asked) {
        const started = await firefoxWallDisplay.start(...asked);
        // The run's wall display hears that it is approved only once the server has gone.
        await started.context.route("**/wall/pairing-status", async (route) => {
          if (back) return route.abort();
          back = (async () => {
            while ((await administered(admin, origin)).displays.length === displays.length) await new Promise((resolve) => setTimeout(resolve, 200));
            await new Promise((resolve) => setTimeout(resolve, 1_000));
            await stopServer();
            if (reachesCalendar) await started.page.evaluate(() => { document.body.innerHTML = "<div data-paired-calendar>The calendar</div>"; });
            else await started.page.close();
            await new Promise((resolve) => setTimeout(resolve, 3_000));
            await restartServer();
          })();
        });
        return started;
      },
    };
    const log: string[] = [];
    await assert.rejects(soak({ ...rehearsal, address: origin, certificateAuthority, wallDisplay }, { write: (line) => log.push(line) }));
    await back;
    displays.push(`Revoke wall display ${displays.length + 1}`);
    assert.deepEqual(await after(), { ...before, displays }, log.join("\n"));
    said.push(log.filter((line) => /a wall display of the run's own may have been left paired: .*Wall displays.*Household administration/.test(line)));
  }
  assert.deepEqual(said.map((lines) => lines.length), [1, 1], "Expected one line about it from each run");
});

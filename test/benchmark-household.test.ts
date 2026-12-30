import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { benchmarkToday } from "../src/benchmark-household.ts";
import { runCommand } from "../src/command.ts";
import { lockDataDirectory } from "../src/directory-lock.ts";
import {
  benchmarkCommand, benchmarkHouseholdFromCommand, benchmarkPassword, commandSeed, copiedDataDirectory, freshDataDirectory,
} from "./benchmark-fixture.ts";
import { cardsByDate, origin } from "./series-fixture.ts";

test("the benchmark household command generates the benchmark household from the seed it is given into a fresh data directory, on which the application serves the month view of the benchmark household's today", async (t) => {
  const { directory: generated, result } = await benchmarkHouseholdFromCommand();
  assert.deepEqual(result, { status: 0, output: `The benchmark household was generated from seed ${commandSeed} into ${generated}.` });
  // The application is started on a copy, as signing in and pairing a wall display change the household.
  const directory = copiedDataDirectory(t, generated);

  // Noon on the benchmark household's today, in its timezone.
  const app = openAdministration({ directory, origin, now: () => Date.parse(`${benchmarkToday}T17:00:00.000Z`) });
  t.after(() => app.close());
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  const admin = (await post("/sign-in", { password: benchmarkPassword })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin, "the administrator signs in with the password the household was generated with");
  const wall = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(wall);
  const code = (await (await send("/wall", wall)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1];
  assert.ok(code);
  assert.equal((await post("/admin/displays", { code }, admin)).status, 303);

  const served = await send("/wall/calendar", wall);
  const page = await served.text();

  assert.equal(served.status, 200);
  assert.match(page, /<h1 aria-label="June 2027"/);
  assert.match(page, new RegExp(`aria-current="date" datetime="${benchmarkToday}"`));
  const cards = cardsByDate(page);
  for (let day = 1; day <= 30; day++) {
    const date = `2027-06-${String(day).padStart(2, "0")}`;
    assert.ok(cards[date]?.length, `no event shown on ${date}`);
  }
});

test("the benchmark household command refuses a data directory that holds a household or one a server is using, and a password an administrator password cannot be, writing nothing", async () => {
  const { directory: generated } = await benchmarkHouseholdFromCommand();
  assert.deepEqual(await benchmarkCommand(generated), {
    status: 1, output: "The data directory already holds a household. Generate the benchmark household into a fresh data directory. Nothing was written.",
  });

  const fresh = freshDataDirectory();
  mkdirSync(fresh, { mode: 0o700 });
  const unlock = lockDataDirectory(fresh);
  assert.deepEqual(await benchmarkCommand(fresh), {
    status: 1, output: "A server is using the data directory. Stop it, or generate the benchmark household into a fresh data directory. Nothing was written.",
  });
  unlock();
  assert.deepEqual(await benchmarkCommand(fresh, [], "too short"), {
    status: 1, output: "Use an administrator password of 15 to 256 characters. Nothing was written.",
  });
  for (const args of [["--seed"], ["--seed", "seven"], ["--seed", "-1"], ["--colour", "7"], ["--seed", "7", "--seed", "8"]]) {
    assert.equal((await benchmarkCommand(fresh, args)).status, 2, args.join(" "));
  }
});

test("the benchmark household command, left alone at the prompt for 15 minutes, gives up, says that the time ran out and writes nothing", async (t) => {
  const directory = freshDataDirectory();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const prompt = new PassThrough();
  const asked = new Promise((resolve) => prompt.once("data", resolve));
  const running = runCommand(["benchmark-household"], {
    input: Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} }), prompt, environment: { OPENSKYFRAME_DATA_DIR: directory },
  });
  await asked;
  t.mock.timers.tick(15 * 60_000);
  assert.deepEqual(await running, {
    status: 1, output: "No administrator password was given within 15 minutes. Run the command again. Nothing was written.",
  });
  assert.equal(existsSync(directory), false);
});

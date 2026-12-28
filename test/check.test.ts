// The script behind npm run check (scripts/check.sh, #428): it runs the check of every group it is given side by side,
// each under the limit of its own that check:<group> has, prints each group's output whole, says which groups failed or
// ran out of time, and exits with the status of the first of them in the order given. The real npm runs it here in a
// throwaway package whose groups are stand-ins.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/check.sh", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "check-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
// None of the npm settings of the npm run that runs this test. Temporary files go to the package's own folder,
// where npm would otherwise keep its compile cache too.
const env = (folder: string) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("npm_"))), TMPDIR: join(folder, "tmp"), NODE_DISABLE_COMPILE_CACHE: "1" });

/** A package whose check runs the groups one and two, each the command given. */
function packageOf(name: string, one: string, two: string) {
  const folder = join(scratch, name);
  spawnSync("mkdir", ["-p", join(folder, "tmp")]);
  writeFileSync(join(folder, "package.json"), JSON.stringify({
    name: "groups", version: "0.0.0", private: true, scripts: { check: `sh ${script} one two`, "check:one": one, "check:two": two },
  }));
  return folder;
}

function check(name: string, one: string, two: string) {
  const folder = packageOf(name, one, two);
  const result = spawnSync("npm", ["run", "check"], { cwd: folder, env: env(folder), encoding: "utf8", timeout: 60_000 });
  assert.deepEqual(readdirSync(join(folder, "tmp")), [], "Expected no temporary file left");
  return { status: result.status, output: result.stdout };
}

const outOfTime = "timeout --signal=TERM --kill-after=10s 0.2s sleep 20";
// Each stand-in waits up to 10 seconds for the other to have started.
const meets = (own: string, other: string) =>
  `touch ${own}; n=0; while [ ! -e ${other} ] && [ $n -lt 100 ]; do sleep 0.1; n=$((n+1)); done; [ -e ${other} ] && echo ${own} met && echo ${own} ends`;

test("the groups run side by side, and each one's output is printed whole", () => {
  const { status, output } = check("side-by-side", meets("first", "second"), meets("second", "first"));
  assert.equal(status, 0, output);
  assert.match(output, /^first met\nfirst ends$/m);
  assert.match(output, /^second met\nsecond ends$/m);
  assert.doesNotMatch(output, /failed|ran out of time/);
});

test("a group that fails is named and gives the check its status, whichever it is, and the other still runs to its end", () => {
  const first = check("first-fails", "exit 7", "sleep 0.5; echo two ran");
  assert.equal(first.status, 7, first.output);
  assert.match(first.output, /^check: check:one failed with exit status 7\.$/m);
  assert.match(first.output, /^two ran$/m);
  assert.doesNotMatch(first.output, /check: check:two/);
  const second = check("second-fails", "echo one ran", "exit 3");
  assert.equal(second.status, 3, second.output);
  assert.match(second.output, /^check: check:two failed with exit status 3\.$/m);
});

test("a group that runs out of time is named and gives the check the status 124, and where both fail both are named and the first gives the status", () => {
  const late = check("second-late", "echo one ran", outOfTime);
  assert.equal(late.status, 124, late.output);
  assert.match(late.output, /^check: check:two ran out of time\.$/m);
  const both = check("both-fail", "exit 7", outOfTime);
  assert.equal(both.status, 7, both.output);
  assert.match(both.output, /^check: check:one failed with exit status 7\.$/m);
  assert.match(both.output, /^check: check:two ran out of time\.$/m);
});

test("a group that its limit has to kill, as it does not stop when asked, is named as out of time, and the check fails", () => {
  const deaf = "exec timeout --verbose --signal=TERM --kill-after=0.2s 0.2s sh -c 'trap \"\" TERM; while :; do sleep 0.1; done'";
  const { status, output } = check("killed-late", "echo one ran", deaf);
  assert.equal(status, 137, output);
  assert.match(output, /^check: check:two ran out of time and was killed, as it did not stop when asked\.$/m);
});

test("a group that something other than its limit kills is not named as out of time, and the check fails", () => {
  const { status, output } = check("killed", "echo one ran", "kill -KILL $$");
  assert.equal(status, 137, output);
  assert.match(output, /^check: check:two failed with exit status 137\.$/m);
  assert.doesNotMatch(output, /ran out of time/);
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  test(`${signal} ends the check with a failure, and both groups with it, their limits included`, async () => {
    const group = (name: string) => `exec timeout --signal=TERM --kill-after=10s 60s sh -c 'echo $$ >${name}.next; mv ${name}.next ${name}; exec sleep 50'`;
    const folder = packageOf(signal, group("first"), group("second"));
    const run = spawn("sh", [script, "one", "two"], { cwd: folder, env: env(folder), stdio: "ignore" });
    const ended = new Promise<number | null>((done) => run.on("close", done));
    const started = () => ["first", "second"].map((name) => join(folder, name)).filter(existsSync);
    for (let tries = 0; started().length < 2 && tries < 500; tries += 1) await new Promise((done) => setTimeout(done, 20));
    const processes = started().map((file) => Number(readFileSync(file, "utf8")));
    assert.equal(processes.length, 2, "Expected both groups to start");
    run.kill(signal);
    assert.ok((await ended) !== 0);
    for (const id of processes) assert.throws(() => process.kill(id, 0), { code: "ESRCH" }, "Expected the group's process to have ended");
    assert.deepEqual(readdirSync(join(folder, "tmp")), []);
  });

  test(`${signal} prints what the groups have written so far, once each, a failure among it included, before the check ends`, async () => {
    const folder = packageOf(`${signal}-output`, "echo 'one is done'", "echo 'not ok 1 - broken'; touch written; exec sleep 50");
    const run = spawn("sh", [script, "one", "two"], { cwd: folder, env: env(folder), stdio: ["ignore", "pipe", "ignore"] });
    let output = "";
    run.stdout.on("data", (chunk) => (output += chunk));
    const ended = new Promise<number | null>((done) => run.on("close", done));
    // The first group's output is printed as it ends; the second's is still kept when the signal comes.
    for (let tries = 0; !(output.includes("\none is done\n") && existsSync(join(folder, "written"))) && tries < 500; tries += 1) await new Promise((done) => setTimeout(done, 20));
    assert.doesNotMatch(output, /not ok/);
    run.kill(signal);
    assert.ok((await ended) !== 0);
    assert.equal(output.match(/^not ok 1 - broken$/gm)?.length, 1, output);
    assert.equal(output.match(/^one is done$/gm)?.length, 1, output);
  });
}

// The moment a group's output is printed is too short to meet, so a stand-in for cat, which prints it, sends the signal there.
for (const [when, sends] of [
  ["just after a group's output is printed", '"$cat" "$@"; kill -s "$SIGNAL" "$PPID"'],
  // Ctrl-C reaches every program of the terminal's process group, the one that prints included.
  ["to every program while a group's output is printed", '"$cat" "$@" | head -n 5; kill -s "$SIGNAL" 0; "$cat" "$@" | tail -n +6'],
] as const) {
  for (const signal of ["TERM", "INT", "HUP"] as const) {
    test(`SIG${signal} sent ${when} neither repeats that output nor cuts it short, and the other group's is printed too`, async () => {
      const folder = packageOf(`${signal}-${sends.length}`, "seq -f 'one says %g' 9", "echo 'two says 1'; touch written; exec sleep 50");
      const programs = join(folder, "programs");
      mkdirSync(programs);
      writeFileSync(join(programs, "cat"), `#!/bin/sh
cat=${spawnSync("sh", ["-c", "command -v cat"], { encoding: "utf8" }).stdout.trim()}
case "$1" in */one) ;; *) exec "$cat" "$@" ;; esac
n=0; while [ ! -e written ] && [ $n -lt 100 ]; do sleep 0.1; n=$((n+1)); done
${sends}
`, { mode: 0o755 });
      const run = spawn("sh", [script, "one", "two"], {
        cwd: folder, detached: true, stdio: ["ignore", "pipe", "ignore"],
        env: { ...env(folder), PATH: `${programs}:${process.env.PATH}`, SIGNAL: signal },
      });
      let output = "";
      run.stdout.on("data", (chunk) => (output += chunk));
      const status = await new Promise<number | null>((done) => run.on("close", done));
      assert.equal(status, { TERM: 143, INT: 130, HUP: 129 }[signal], output);
      assert.deepEqual(output.match(/^(one|two) says \d$/gm), [...Array.from({ length: 9 }, (_, at) => `one says ${at + 1}`), "two says 1"], output);
      assert.deepEqual(readdirSync(join(folder, "tmp")), []);
    });
  }
}

test("a check stopped between the start of a group and the next command ends that group too", async () => {
  // The moment is too short to meet, so the script runs here with a pause in it.
  const text = readFileSync(script, "utf8");
  const start = '2>&1 &\n';
  assert.equal(text.split(start).length, 2, "Expected one command that starts a group");
  const paused = join(scratch, "paused.sh");
  writeFileSync(paused, text.replace(start, `${start}  sleep 1\n`));
  const folder = packageOf("starting", "echo $$ >first.next; mv first.next first; exec sleep 20", "exit 0");
  const run = spawn("sh", [paused, "one"], { cwd: folder, env: env(folder), stdio: "ignore" });
  const ended = new Promise<number | null>((done) => run.on("close", done));
  for (let tries = 0; !existsSync(join(folder, "first")) && tries < 500; tries += 1) await new Promise((done) => setTimeout(done, 20));
  const signalled = Date.now();
  run.kill("SIGTERM");
  assert.equal(await ended, 143);
  assert.ok(Date.now() - signalled < 10_000, "Expected the check not to wait for the group to end by itself");
  assert.throws(() => process.kill(Number(readFileSync(join(folder, "first"), "utf8")), 0), { code: "ESRCH" });
});

test("a check given no group fails", () => {
  assert.equal(spawnSync("sh", [script], { encoding: "utf8" }).status, 1);
});

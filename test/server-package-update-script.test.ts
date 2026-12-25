// The native server package's update script (packaging/server/openskyframe-update), run with its own install step
// (packaging/server/install-step) against stand-ins for every program they run: the update command, which answers
// with lines given in advance and records what it is told; the service manager and the package manager, which record
// what they are asked; and dpkg, which reads a stand-in package's version from the file. Each stand-in also records
// whether the installed version's package was in the root-only cache at the moment it was run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const packaging = join(dirname(dirname(fileURLToPath(import.meta.url))), "packaging", "server");
const installedVersion = "0.3.0";
const newVersion = "0.4.0-rc.1";

/**
 * A stand-in program: a shell script that records whether the cache held the package of the version installed when
 * the update started, then its name and arguments.
 */
function standIn(bin: string, name: string, body: string) {
  const file = join(bin, name);
  writeFileSync(file, `#!/bin/sh
if [ -f "$CACHE/openskyframe_${installedVersion}.deb" ]; then kept=kept; else kept=missing; fi
printf '%s %s\\n' "$kept" "$(basename "$0") $*" >>"$RECORD"
${body}
`);
  chmodSync(file, 0o755);
}

/**
 * A machine with the package of the installed version, the stand-ins on the PATH, and an update command that gives
 * the answers given, one for each time it is asked, each an exit status and its lines. The service manager fails the
 * commands listed in `failing`, and the package manager fails to install the versions listed there.
 */
function machine(t: TestContext, answers: { status?: number; lines: string[] }[], { failing = [] as string[], cachePrevious = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "openskyframe-update-script-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  const state = join(root, "state");
  const cache = join(root, "cache");
  mkdirSync(bin);
  mkdirSync(state);
  writeFileSync(join(state, "installed-version"), installedVersion);
  writeFileSync(join(state, "failing"), failing.map((line) => `${line}\n`).join(""));
  answers.forEach(({ status = 0, lines }, index) => {
    writeFileSync(join(state, `answer-${index + 1}`), lines.join("\n") + "\n");
    writeFileSync(join(state, `status-${index + 1}`), String(status));
  });
  const packageFile = (version: string) => {
    const file = join(root, `openskyframe_${version}.deb`);
    writeFileSync(file, version.replaceAll("-", "~"));
    return file;
  };
  const previousPackage = packageFile(installedVersion);
  const newPackage = packageFile(newVersion);
  standIn(bin, "id", `echo 0`);
  standIn(bin, "dpkg-deb", `cat "$2"`);
  standIn(bin, "dpkg-query", `cat "$STATE/installed-version"`);
  standIn(bin, "systemctl", `if grep -qxF "systemctl $*" "$STATE/failing"; then exit 1; fi`);
  standIn(bin, "apt-get", `for package; do :; done
version=$(cat "$package")
if grep -qxF "install $version" "$STATE/failing"; then exit 100; fi
printf '%s' "$version" >"$STATE/installed-version"`);
  standIn(bin, "openskyframe", `if [ "$1" = health ]; then if grep -qxF "check-health" "$STATE/failing"; then exit 1; fi; exit 0; fi
count=$(( $(cat "$STATE/asked" 2>/dev/null || echo 0) + 1 ))
echo "$count" >"$STATE/asked"
if [ ! -f "$STATE/answer-$count" ]; then echo "The stand-in was asked once too often."; exit 1; fi
cat "$STATE/answer-$count"
exit "$(cat "$STATE/status-$count")"`);
  // The update script beside the update loop it sources, as the package installs them.
  const sbin = join(root, "sbin");
  mkdirSync(sbin);
  copyFileSync(join(packaging, "openskyframe-update"), join(sbin, "openskyframe-update"));
  copyFileSync(join(packaging, "..", "update-loop.sh"), join(sbin, "update-loop.sh"));
  const environment = {
    PATH: `${bin}:${process.env.PATH}`, RECORD: join(root, "record"), STATE: state, CACHE: cache,
    OPENSKYFRAME_PACKAGE_CACHE: cache, OPENSKYFRAME_INSTALL_STEP: join(packaging, "install-step"),
  };
  function update(...args: string[]) {
    const run = spawnSync("sh", [join(sbin, "openskyframe-update"), ...args], { env: environment, encoding: "utf8", timeout: 30_000 });
    return { status: run.status, output: run.stdout + run.stderr };
  }
  const record = () => existsSync(environment.RECORD) ? readFileSync(environment.RECORD, "utf8").trim().split("\n") : [];
  /** Each part performed and each question asked, and whether the previous version's package was cached then. */
  const performed = () => record().map((line) => {
    const [cached, ...command] = line.split(" ");
    return { cached: cached === "kept", command: command.join(" ") };
  }).filter(({ command }) => !/^(id|dpkg-deb|dpkg-query) /.test(command));
  const asked = () => performed().map(({ command }) => command);
  return {
    update, asked, performed, cache, previousPackage, newPackage,
    first: () => update(newPackage, previousPackage),
    cached: () => existsSync(cache) ? readdirSync(cache).sort() : [],
  };
}

const updateTo = `openskyframe update --to ${newVersion}`;

test("the update script decides nothing itself: it performs exactly the parts the update command names, each once and in the order named, reports each part's result to the next call, and stops when the last line is finished:", async (t) => {
  // An order no update has, with the install of the version named failing.
  const path = machine(t, [
    { lines: ["Starting.", "next-part: start"] },
    { lines: [`next-part: install ${newVersion}`] },
    { lines: [`next-part: check-health ${newVersion} 9`] },
    { lines: ["next-part: stop"] },
    { lines: ["next-part: start"] },
    { status: 1, lines: ["The last step.", "finished: The stand-in's update is finished."] },
  ], { failing: [`install ${newVersion.replaceAll("-", "~")}`] });

  const result = path.first();

  assert.equal(result.status, 1, result.output);
  assert.deepEqual(path.asked(), [
    updateTo,
    "systemctl reset-failed openskyframe.service", "systemctl start openskyframe.service",
    `${updateTo} --part start --result succeeded`,
    `apt-get install --yes --allow-downgrades --no-install-recommends -o Dpkg::Options::=--force-confold ${join(path.cache, `openskyframe_${newVersion}.deb`)}`,
    `${updateTo} --part install --result failed`,
    `openskyframe health --expect-version ${newVersion} --expect-schema-version 9`,
    `${updateTo} --part check-health --result succeeded`,
    "systemctl stop openskyframe.service",
    `${updateTo} --part stop --result succeeded`,
    "systemctl reset-failed openskyframe.service", "systemctl start openskyframe.service",
    `${updateTo} --part start --result succeeded`,
  ]);
  assert.match(result.output, /^Starting\.$/m);
  assert.match(result.output, /^The part install failed\.$/m);
  assert.match(result.output, /^finished: The stand-in's update is finished\.$/m);
});

test("when the update command's last line is stopped:, the update script asks the package manager and the service manager for nothing further, exits, and prints that the update command stopped the update", async (t) => {
  const path = machine(t, [
    { lines: ["next-part: stop"] },
    { status: 1, lines: ["The server is stopped.", "stopped: The stand-in stopped the update. Run it again."] },
  ]);

  const result = path.first();

  assert.equal(result.status, 1);
  assert.deepEqual(path.asked(), [updateTo, "systemctl stop openskyframe.service", `${updateTo} --part stop --result succeeded`]);
  assert.match(result.output, /^The update command stopped the update: The stand-in stopped the update\. Run it again\.$/m);
  assert.match(result.output, /^Nothing further was done\.$/m);
});

test("when the update command fails without naming a part, the update script stops at once, exits non-zero, and prints what it last did and how to run the command again", async (t) => {
  const path = machine(t, [
    { lines: ["next-part: stop"] },
    { status: 1, lines: ["The Node version 18.0.0 is not supported."] },
  ]);

  const result = path.first();

  assert.equal(result.status, 1);
  assert.deepEqual(path.asked(), [updateTo, "systemctl stop openskyframe.service", `${updateTo} --part stop --result succeeded`]);
  assert.match(result.output, /^Last done: the part stop, which succeeded\.$/m);
  assert.match(result.output, new RegExp(`^Nothing further was done\\. To go on with the update, run the update script again: openskyframe-update ${path.newPackage}$`, "m"));
});

test("when the update command answers nothing at all, the update script says so with its exit status, stops at once and exits non-zero", async (t) => {
  // As when the program run as the update command is an empty file: it exits zero and prints nothing.
  const path = machine(t, [
    { lines: ["next-part: stop"] },
    { status: 0, lines: [] },
  ]);

  const result = path.first();

  assert.equal(result.status, 1);
  assert.deepEqual(path.asked(), [updateTo, "systemctl stop openskyframe.service", `${updateTo} --part stop --result succeeded`]);
  assert.match(result.output, /^The update command did not name a part \(exit status 0\)\. Its last line was: nothing$/m);
  assert.match(result.output, /^Last done: the part stop, which succeeded\.$/m);
});

test("in an update the update command completes, the installed version's package is in the root-only cache whenever a part is performed or the command asked, until the last line is finished:, and the cache then holds the new version's package alone", async (t) => {
  const path = machine(t, [
    { lines: ["next-part: stop"] },
    { lines: [`next-part: install ${newVersion}`] },
    { lines: ["next-part: start"] },
    { lines: [`next-part: check-health ${newVersion} 9`] },
    { lines: [`finished: The update from version ${installedVersion} to version ${newVersion} is completed.`] },
  ]);

  const result = path.first();

  assert.equal(result.status, 0, result.output);
  assert.equal(path.asked().length, 10);
  for (const { cached, command } of path.performed()) assert.ok(cached, `Expected the previous version's package in the cache when ${command} ran`);
  assert.deepEqual(path.cached(), [`openskyframe_${newVersion}.deb`]);
  assert.equal(statSync(path.cache).mode & 0o777, 0o700);
});

test("an update that ends rolled back keeps the previous version's package in the cache, and the update script refuses, asking for it, when the installed version's package is not in the cache", async (t) => {
  const path = machine(t, [
    { lines: ["next-part: stop"] },
    { status: 1, lines: [`finished: The update to version ${newVersion} was rolled back.`] },
  ]);
  const refused = path.update(path.newPackage);
  assert.equal(refused.status, 1);
  assert.match(refused.output, /The package of the installed version 0\.3\.0 is not in .*Give it as the second argument\. Nothing was changed\./);
  assert.deepEqual(path.asked(), []);

  const result = path.first();

  assert.equal(result.status, 1);
  assert.deepEqual(path.cached(), [`openskyframe_${installedVersion}.deb`]);
});

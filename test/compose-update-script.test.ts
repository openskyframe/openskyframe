// The Compose path's update script (packaging/compose/update.sh), run as the administrator runs it, with a stand-in
// for Docker first on its PATH. The stand-in records every command the script gives Docker, with the .env file and
// the images on the host at that moment, and answers each question the script puts to the update command in a
// one-off container with the next answer it was given: so a test asserts on what Compose was asked to do and what
// the update command was told, for update commands that name parts in any order, stop, fail or never start.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

const image = "registry.example/openskyframe";
const installed = "0.1.0";

/** One answer of the stand-in update command: what it prints and its exit status, or that its container will not start. */
type Answer = { output: string; status: number } | { cannotStart: true };

/** A command the script gave Docker, with the .env file and the images on the host as the command was given. */
interface Given {
  args: string[];
  environmentFile: string;
  images: string[];
}

interface Host {
  /** The update command's answers, one per question, in turn. */
  answers: Answer[];
  /** The images on the host when the script starts. */
  images?: string[];
  /** Compose commands that fail: stop, up or exec. */
  failing?: string[];
}

// The stand-in for Docker. It keeps its state in a file, since the script starts it afresh for every command.
const standInDocker = `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const statePath = process.env.STAND_IN_DOCKER_STATE;
const state = JSON.parse(readFileSync(statePath, "utf8"));
const args = process.argv.slice(2);
let environmentFile = "";
try { environmentFile = readFileSync(".env", "utf8"); } catch {}
appendFileSync(state.log, JSON.stringify({ args, environmentFile, images: state.images }) + "\\n");
const finish = (status, output = "") => {
  writeFileSync(statePath, JSON.stringify(state));
  if (output) process.stdout.write(output + "\\n");
  process.exit(status);
};
if (args[0] === "image" && args[1] === "inspect") finish(state.images.includes(args[2]) ? 0 : 1);
if (args[0] === "image" && args[1] === "rm") { state.images = state.images.filter((name) => name !== args[2]); finish(0); }
if (args[0] === "pull") { state.images = [...state.images, args[1]]; finish(0); }
if (args[0] === "compose" && args[1] === "run") {
  const answer = state.answers.shift();
  if (!answer) { process.stderr.write("The stand-in update command was asked once too often\\n"); finish(99); }
  if (answer.cannotStart) { process.stderr.write("Error response from daemon: the container cannot start\\n"); finish(125); }
  finish(answer.status, answer.output);
}
if (args[0] === "compose" && ["stop", "up", "exec"].includes(args[1])) finish(state.failing.includes(args[1]) ? 1 : 0);
process.stderr.write("The stand-in for Docker was given a command it does not know\\n");
finish(98);
`;

/** An installation directory with the update script and a .env naming the installed version, and a stand-in Docker. */
function installation(t: TestContext, { answers, images = [`${image}:${installed}`], failing = [] }: Host) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-compose-update-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const install = join(directory, "install");
  const bin = join(directory, "bin");
  mkdirSync(install);
  mkdirSync(bin);
  copyFileSync("packaging/compose/update.sh", join(install, "update.sh"));
  copyFileSync("packaging/update-loop.sh", join(install, "update-loop.sh"));
  writeFileSync(join(install, ".env"), `# The household's settings\nOPENSKYFRAME_IMAGE=${image}\nOPENSKYFRAME_VERSION=${installed}\nOPENSKYFRAME_ORIGIN=https://192.168.50.20:8443\n`);
  writeFileSync(join(directory, "docker.mjs"), standInDocker);
  writeFileSync(join(bin, "docker"), `#!/bin/sh\nexec '${process.execPath}' '${join(directory, "docker.mjs")}' "$@"\n`);
  chmodSync(join(bin, "docker"), 0o755);
  const log = join(directory, "given.jsonl");
  writeFileSync(log, "");
  const state = join(directory, "state.json");
  writeFileSync(state, JSON.stringify({ answers, images, failing, log }));
  return {
    install,
    /** Runs the update script to a version, as the administrator runs it from the installation directory. */
    async update(to: string) {
      return new Promise<{ status: number; stdout: string; stderr: string }>((resolve) => {
        execFile("sh", [join(install, "update.sh"), to], {
          cwd: install, timeout: 30_000,
          env: { PATH: `${bin}:${process.env.PATH}`, STAND_IN_DOCKER_STATE: state },
        }, (error, stdout, stderr) => resolve({ status: error ? (typeof error.code === "number" ? error.code : -1) : 0, stdout, stderr }));
      });
    },
    given(): Given[] {
      return readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
    },
  };
}

const question = (args: string[]) => args[0] === "compose" && args[1] === "run";

/** What the update command was told at each question: the flags after its version. */
function told(given: Given[]) {
  return given.filter(({ args }) => question(args)).map(({ args }) => args.slice(args.indexOf("--to") + 2).join(" "));
}

/** The commands given to Compose other than the questions, and to Docker for images, in order. */
function performed(given: Given[]) {
  return given.filter(({ args }) => !question(args)).map(({ args }) => args.join(" "));
}

const versionIn = (environmentFile: string) => environmentFile.match(/^OPENSKYFRAME_VERSION=(.*)$/m)?.[1];

const ok = (output: string): Answer => ({ output, status: 0 });

test("the script performs exactly the parts the update command names, each once and in the order named, in an order no update has and with one of them failing, tells the update command each part's result, and stops when its last line is finished:", async (t) => {
  const host = installation(t, {
    answers: [
      ok("Starting the server.\nnext-part: start"),
      ok("The server is started.\nnext-part: check-health 0.3.0 9"),
      ok("next-part: install 0.2.0"),
      ok("next-part: stop"),
      { output: "Rolled back.\nfinished: The update to version 0.2.0 was rolled back.", status: 1 },
    ],
    images: [`${image}:${installed}`, `${image}:0.2.0`],
    failing: ["exec"],
  });

  const result = await host.update("0.2.0");

  const given = host.given();
  assert.deepEqual(told(given), [
    "",
    "--part start --result succeeded",
    "--part check-health --result failed",
    "--part install --result succeeded",
    "--part stop --result succeeded",
  ]);
  assert.deepEqual(performed(given).filter((command) => command.startsWith("compose ")), [
    "compose up --detach --wait --wait-timeout 120 openskyframe",
    "compose exec -T openskyframe node src/command.ts health --expect-version 0.3.0 --expect-schema-version 9",
    "compose stop openskyframe",
  ]);
  assert.ok(given.filter(({ args }) => question(args)).every(({ args }) =>
    args.join(" ").startsWith("compose run --rm --no-deps -T openskyframe sh -c exec node src/command.ts \"$@\" 2>&1 sh update --to 0.2.0")));
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /^finished: The update to version 0\.2\.0 was rolled back\.$/m);
  assert.match(result.stdout, /^The part check-health failed\.$/m);
});

test("a successful update records the installed version in .env at each moment, keeps the previous version's image on the host until the update command's last line is finished:, and removes it after", async (t) => {
  const host = installation(t, {
    answers: [
      ok("next-part: stop"),
      ok("next-part: install 0.2.0"),
      ok("next-part: start"),
      ok("next-part: check-health 0.2.0 9"),
      ok("The update is completed.\nfinished: Version 0.2.0 is installed; the update from version 0.1.0 is completed."),
    ],
  });

  const result = await host.update("0.2.0");

  assert.equal(result.status, 0, result.stdout + result.stderr);
  const given = host.given();
  const installedAt = given.map(({ environmentFile }) => versionIn(environmentFile));
  const firstAfterInstall = given.findIndex(({ args }) => question(args) && args.includes("install"));
  assert.ok(firstAfterInstall > 0);
  assert.deepEqual(installedAt.slice(0, firstAfterInstall).filter((version) => version !== installed), []);
  assert.deepEqual(installedAt.slice(firstAfterInstall).filter((version) => version !== "0.2.0"), []);
  const lastQuestion = given.findLastIndex(({ args }) => question(args));
  for (const moment of given.slice(0, lastQuestion + 1)) assert.ok(moment.images.includes(`${image}:${installed}`), moment.args.join(" "));
  assert.deepEqual(performed(given.slice(lastQuestion + 1)), [`image rm ${image}:${installed}`]);
  assert.ok(performed(given.slice(0, given.findIndex(({ args }) => question(args)))).includes(`pull ${image}:0.2.0`),
    "Expected the new version's image to be pulled before the update starts");
  assert.match(readFileSync(join(host.install, ".env"), "utf8"), /^OPENSKYFRAME_ORIGIN=https:\/\/192\.168\.50\.20:8443$/m);
});

test("an update that is rolled back keeps the previous version's image on the host", async (t) => {
  const host = installation(t, {
    answers: [ok("next-part: install 0.1.0"), { output: "finished: The update to version 0.2.0 was rolled back.", status: 1 }],
    images: [`${image}:${installed}`, `${image}:0.2.0`],
  });

  const result = await host.update("0.2.0");

  assert.equal(result.status, 1);
  assert.ok(!performed(host.given()).some((command) => command.startsWith("image rm")));
});

test("when the update command's last line is stopped:, the script asks Compose for nothing further, exits, and prints that the update command stopped the update", async (t) => {
  const host = installation(t, {
    answers: [
      ok("next-part: stop"),
      { output: "stopped: The update hold is still in place: run the update to version 0.2.0 again.", status: 1 },
      ok("next-part: start"),
    ],
    images: [`${image}:${installed}`, `${image}:0.2.0`],
  });

  const result = await host.update("0.2.0");

  const given = host.given();
  const stoppedAt = given.findLastIndex(({ args }) => question(args));
  assert.equal(told(given).length, 2);
  assert.deepEqual(given.slice(stoppedAt + 1), []);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /^The update command stopped the update: The update hold is still in place: run the update to version 0\.2\.0 again\.$/m);
});

for (const { name, failure, said } of [
  { name: "the one-off container will not start", failure: { cannotStart: true } as Answer, said: /exit status 125/ },
  { name: "the update command exits without naming a part", failure: { output: "Something went wrong.", status: 1 }, said: /exit status 1/ },
]) {
  test(`when ${name}, the script stops at once, asks Compose for nothing further, exits non-zero, and prints what it last did and how to run the command again`, async (t) => {
    const host = installation(t, {
      answers: [ok("next-part: stop"), failure, ok("next-part: start")],
      images: [`${image}:${installed}`, `${image}:0.2.0`],
    });

    const result = await host.update("0.2.0");

    const given = host.given();
    const failedAt = given.findLastIndex(({ args }) => question(args));
    assert.equal(told(given).length, 2);
    assert.deepEqual(given.slice(failedAt + 1), []);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /^The update command did not name a part/m);
    assert.match(result.stderr, said);
    assert.match(result.stderr, /^Last done: the part stop, which succeeded\.$/m);
    assert.match(result.stderr, /^Nothing further was done\. To go on with the update, run the update script again: sh \S*update\.sh 0\.2\.0$/m);
    assert.match(result.stderr,
      /^To ask the update command by hand: docker compose run --rm --no-deps -T openskyframe node src\/command\.ts update --to 0\.2\.0 --part stop --result succeeded$/m);
  });
}

test("the script refuses a version that is not one word of the characters a version has, and asks Docker for nothing", async (t) => {
  for (const version of ["", "0.2.0; reboot", "../0.2.0", "0.2.0 0.3.0"]) {
    const host = installation(t, { answers: [] });
    const result = await host.update(version);
    assert.equal(result.status, 2, version);
    assert.match(result.stderr, /^Usage: sh update\.sh <version>/m, version);
    assert.deepEqual(host.given(), [], version);
  }
});

test("the script refuses to start an update to a version whose image cannot be pulled, and changes nothing", async (t) => {
  const host = installation(t, { answers: [ok("next-part: stop")] });
  const docker = readFileSync(join(host.install, "..", "docker.mjs"), "utf8")
    .replace('if (args[0] === "pull") {', 'if (args[0] === "pull") { finish(1); }\nif (false) {');
  writeFileSync(join(host.install, "..", "docker.mjs"), docker);

  const result = await host.update("0.2.0");

  assert.equal(result.status, 1);
  assert.deepEqual(told(host.given()), []);
  assert.match(result.stderr, /^The image of version 0\.2\.0, registry\.example\/openskyframe:0\.2\.0, could not be pulled\. The update was not started\.$/m);
});

test("the Compose file names the commands its administrator runs, so that the commands the server and its certificate commands name can be run as shown, and documents the health check as the script performs it", () => {
  const compose = readFileSync(new URL("../packaging/compose/compose.yaml", import.meta.url), "utf8");
  const script = readFileSync(new URL("../packaging/compose/update.sh", import.meta.url), "utf8");
  assert.match(compose, /^    OPENSKYFRAME_COMMAND: docker compose exec openskyframe node src\/command\.ts$/m);
  assert.match(compose, /^      OPENSKYFRAME_RENEW_COMMAND: sh renew-certificate\.sh$/m);
  // The documented command, without what the script's comment says after it.
  const documented = (text: string) => /^#\s+check health\s+(.*)\n#\s+(--expect-schema-version <schema version>)/m.exec(text)?.slice(1).join(" ");
  assert.equal(documented(compose), "docker compose exec -T openskyframe node src/command.ts health --expect-version <version> --expect-schema-version <schema version>");
  assert.equal(documented(compose), documented(script));
});

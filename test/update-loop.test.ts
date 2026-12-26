// The update loop both installation paths share (packaging/update-loop.sh, #354): the Compose path's update script
// and the native server package's each source it, and supply only how the update command is asked and how each part
// of the install step is performed. Here each script runs with stand-ins for every program it runs, and an update
// command whose answers are given in advance, so that the two can be compared answer for answer.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

const loop = "packaging/update-loop.sh";
const to = "0.2.0";

function program(path: string, body: string) {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

/** The update command's answer to every question: the same lines each time, with exit status 0. */
function answering(root: string, lines: string[]) {
  const answer = join(root, "answer");
  writeFileSync(answer, lines.join("\n") + "\n");
  return answer;
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  /** How many times the update command was asked. */
  questions: number;
  /** What else the script asked of the path's tools, in order. */
  performed: string[];
}

/** The Compose path's update script, run from its installation directory with a stand-in for Docker. */
function composePath(t: TestContext, lines: string[]): Run {
  const root = mkdtempSync(join(tmpdir(), "openskyframe-update-loop-compose-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const install = join(root, "install");
  const bin = join(root, "bin");
  mkdirSync(install);
  mkdirSync(bin);
  copyFileSync("packaging/compose/update.sh", join(install, "update.sh"));
  copyFileSync(loop, join(install, "update-loop.sh"));
  writeFileSync(join(install, ".env"), "OPENSKYFRAME_IMAGE=registry.example/openskyframe\nOPENSKYFRAME_VERSION=0.1.0\n");
  const log = join(root, "given");
  program(join(bin, "docker"), `printf '%s\\n' "$*" >>'${log}'
case "$1 $2" in
  "compose run") cat '${answering(root, lines)}' ;;
esac
exit 0`);
  const run = spawnSync("sh", [join(install, "update.sh"), to], {
    cwd: install, encoding: "utf8", timeout: 30_000, env: { PATH: `${bin}:${process.env.PATH}` },
  });
  const given = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  return {
    status: run.status, stdout: run.stdout, stderr: run.stderr,
    questions: given.filter((line) => line.startsWith("compose run ")).length,
    performed: given.filter((line) => !line.startsWith("compose run ") && !line.startsWith("image inspect ")),
  };
}

/** The native server package's update script, reading the shared loop from where it is given, with stand-ins. */
function nativePath(t: TestContext, lines: string[]): Run {
  const root = mkdtempSync(join(tmpdir(), "openskyframe-update-loop-native-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sbin = join(root, "sbin");
  const bin = join(root, "bin");
  mkdirSync(sbin);
  mkdirSync(bin);
  copyFileSync("packaging/server/openskyframe-update", join(sbin, "openskyframe-update"));
  const log = join(root, "given");
  const answer = answering(root, lines);
  program(join(bin, "id"), "echo 0");
  program(join(bin, "dpkg-deb"), `cat "$2"`);
  program(join(bin, "dpkg-query"), "echo 0.1.0");
  program(join(bin, "openskyframe"), `printf '%s\\n' "openskyframe $*" >>'${log}'
if [ "$1" = update ]; then cat '${answer}'; fi`);
  for (const name of ["systemctl", "apt-get"]) program(join(bin, name), `printf '%s\\n' "${name} $*" >>'${log}'`);
  const packages = [["0.1.0", "previous"], [to, "new"]].map(([version, name]) => {
    const file = join(root, `${name}.deb`);
    writeFileSync(file, version);
    return file;
  });
  const run = spawnSync("sh", [join(sbin, "openskyframe-update"), packages[1], packages[0]], {
    encoding: "utf8", timeout: 30_000,
    env: {
      PATH: `${bin}:${process.env.PATH}`, OPENSKYFRAME_PACKAGE_CACHE: join(root, "cache"),
      OPENSKYFRAME_INSTALL_STEP: join(process.cwd(), "packaging/server/install-step"),
      OPENSKYFRAME_UPDATE_LOOP: join(process.cwd(), loop),
    },
  });
  const given = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  return {
    status: run.status, stdout: run.stdout, stderr: run.stderr,
    questions: given.filter((line) => line.startsWith("openskyframe update ")).length,
    performed: given.filter((line) => !line.startsWith("openskyframe update ")),
  };
}

/** The refusal's lines, each cut where it starts naming the path's own commands. */
const refusal = (stderr: string) => stderr.trim().split("\n").map((line) => line.replace(/(run the update script again: |by hand: ).*$/, "$1"));

for (const malformed of [
  "next-part: install",
  `next-part: install ${to} 0.3.0`,
  "next-part: install ../0.2.0",
  "next-part: install 0.2.0+build.1",
  "next-part: install 0.2",
  "next-part: check-health 0.2.0",
  "next-part: check-health 0.2.0 nine",
  "next-part: stop now",
  "next-part:  stop",
  "next-part: reboot",
]) {
  test(`an update command answering "${malformed}" gets the same refusal on the Compose path and the native path, and neither performs anything`, (t) => {
    const compose = composePath(t, ["Asked.", malformed]);
    const native = nativePath(t, ["Asked.", malformed]);

    for (const run of [compose, native]) {
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.equal(run.questions, 1);
      assert.deepEqual(run.performed, []);
    }
    assert.deepEqual(refusal(compose.stderr), [
      `The update command did not name a part (exit status 0). Its last line was: ${malformed}`,
      "Last done: nothing yet: the update command was asked for the first part.",
      "Nothing further was done. To go on with the update, run the update script again: ",
      "To ask the update command by hand: ",
    ]);
    assert.deepEqual(refusal(native.stderr), refusal(compose.stderr));
  });
}

test("both paths ask the update command at most 32 times, and then stop with the same message", (t) => {
  const compose = composePath(t, ["next-part: stop"]);
  const native = nativePath(t, ["next-part: stop"]);

  for (const run of [compose, native]) {
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.equal(run.questions, 32);
    assert.equal(run.stderr.trim().split("\n").at(-1), "The update command named more parts than an update has. Last done: the part stop, which succeeded.");
  }
});

test("neither update script holds a loop of its own: each sources the shared loop and supplies only how it asks the update command and performs each part", () => {
  for (const script of ["packaging/compose/update.sh", "packaging/server/openskyframe-update"]) {
    const text = readFileSync(script, "utf8");
    assert.match(text, script.includes("compose") ? /^\. "\$\(dirname "\$0"\)\/update-loop\.sh"$/m : /^\. "\$loop"$/m, script);
    assert.match(text, /^ask_update_command\(\) \{$/m, script);
    assert.match(text, /^perform_part\(\) \{$/m, script);
    assert.match(text, /^run_update_loop$/m, script);
    const code = text.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");
    assert.doesNotMatch(code, /\bwhile\b|\bfor _ in\b|\bseq\b|next-part:|finished:|stopped:/, script);
  }
});

test("the server package installs the shared loop in /usr/lib/openskyframe, where openskyframe-update reads it, and the Compose file names it among the installation directory's files", () => {
  assert.match(readFileSync("packaging/server-package.ts", "utf8"), /\["update-loop\.sh", "usr\/lib\/openskyframe\/update-loop\.sh", 0o644\]/);
  assert.match(readFileSync("packaging/server/openskyframe-update", "utf8"), /^loop=\$\{OPENSKYFRAME_UPDATE_LOOP:-\/usr\/lib\/openskyframe\/update-loop\.sh\}$/m);
  assert.match(readFileSync("packaging/compose/compose.yaml", "utf8"), /^# The installation directory holds this file, its \.env \(from env\.example\), update\.sh, update-loop\.sh and\n# renew-certificate\.sh\./m);
  assert.match(readFileSync("test/compose-path.sh", "utf8"), /^  cp "\$checkout"\/packaging\/compose\/\{compose\.yaml,backup-destination\.yaml,update\.sh,renew-certificate\.sh\} "\$directory\/"\n  cp "\$checkout"\/packaging\/update-loop\.sh "\$directory\/"$/m);
});

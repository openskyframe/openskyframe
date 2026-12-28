import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { kioskShell, rebootingMachine } from "./soak-kiosk.ts";
import { runProgram } from "./run-program.ts";
import { containerAdapter, readInstallCheckArguments, restartDockerEngine, serviceAdapter } from "./install-check.ts";
import { readSoakArguments } from "./soak.ts";

/** The process group of this process, which is the terminal's when the test is run from one. */
const ownGroup = () => execFileSync("ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf8" }).trim();

test("a program is given its input and answers with what it printed; one that fails says so with its last line, its status and all it said", async () => {
  assert.equal(await runProgram("sh", ["-c", "cat; pwd"], { timeout: 10_000, input: "asked\n", cwd: "/" }), "asked\n/\n");
  await assert.rejects(runProgram("sh", ["-c", "echo first >&2; echo last >&2; exit 3"], { timeout: 10_000 }), (error: Error & { code?: unknown; stderr?: unknown }) => {
    assert.equal(error.message, "sh -c echo first >&2; echo last >&2; exit 3 failed: last");
    assert.deepEqual([error.code, error.stderr], [3, "first\nlast\n"]);
    return true;
  });
  await assert.rejects(runProgram("/nowhere/at-all", [], { timeout: 10_000 }), /ENOENT/);
});

test("a program that ignores being asked to end is killed at its time limit, with what it started when it has a process group of its own", { timeout: 20_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-run-program-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const inOwnGroup of [false, true]) {
    const pids = join(directory, String(inOwnGroup));
    const started = Date.now();
    await assert.rejects(runProgram("sh", ["-c", `trap '' TERM; sleep 15 & echo "$$ $!" >${pids}; wait; sleep 15`], { timeout: 500, ownGroup: inOwnGroup }),
      /failed: it did not end within 0\.5 s$/);
    assert.ok(Date.now() - started < 5_000, `Expected the limit to end it, not ${Date.now() - started} ms`);
    const [shell, child] = readFileSync(pids, "utf8").trim().split(" ");
    const runs = (pid: string) => existsSync(`/proc/${pid}`) && !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(runs(shell), false, "Expected the program to be gone");
    if (inOwnGroup) assert.equal(runs(child), false, "Expected what it started to be gone");
    else if (runs(child)) process.kill(Number(child), "SIGKILL");
  }
});

test("the soak test's commands run outside the terminal's process group, so that Ctrl-C does not end the ssh or docker that is restarting the server; the install check's run in it, where they can ask for a password and end with it", async (t) => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "openskyframe-run-program-")));
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; rmSync(directory, { recursive: true, force: true }); });
  // Stands in for ssh and docker: whatever it is asked to run, it prints the process group it runs in.
  for (const name of ["reaches", "docker"]) {
    writeFileSync(join(directory, name), "#!/bin/sh\nexec ps -o pgid= -p $$\n");
    chmodSync(join(directory, name), 0o755);
  }
  process.env.PATH = `${directory}:${path}`;
  const address = ["https://192.168.50.20:8443", "--certificate-authority", "ca.pem", "--adapter"];
  const group = ownGroup();
  for (const adapter of [["service", "--through", join(directory, "reaches")], ["container", "--compose-project", "openskyframe"]]) {
    assert.equal(await readInstallCheckArguments([...address, ...adapter])!.adapter.setupCode(), group, adapter[0]);
    const inSoak = await readSoakArguments([...address, ...adapter])!.adapter.setupCode();
    assert.match(inSoak, /^\d+$/);
    assert.notEqual(inSoak, group, adapter[0]);
  }
  assert.notEqual((await kioskShell([join(directory, "reaches")]).asRoot(["true"])).trim(), group);
});

test("a process that ends at once, as the soak test does at a second Ctrl-C, ends the commands it runs that only read, and leaves one that outlives it to finish what it does and print what it likes, with no file of theirs left in the temporary directory", { timeout: 30_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-run-program-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const temporary = join(directory, "temporary");
  mkdirSync(temporary);
  // Stands in for docker, in the empty directory it is run in: a restart that is under way as the process ends.
  writeFileSync(join(directory, "docker"), `#!/bin/sh\necho stopping; sleep 2; echo starting; echo >${join(directory, "docker-started")}\n`);
  chmodSync(join(directory, "docker"), 0o755);
  const { status, stderr } = spawnSync(process.execPath, ["--input-type=module", "--eval", `
    import { runProgram } from ${JSON.stringify(new URL("run-program.ts", import.meta.url).href)};
    import { dockerRunner } from ${JSON.stringify(new URL("install-check.ts", import.meta.url).href)};
    dockerRunner({ ownGroup: true })(["compose", "restart"], 20_000, { outlives: true });
    const run = (script, options) => runProgram("sh", ["-c", script], { timeout: 20_000, ownGroup: true, ...options }).catch(() => undefined);
    run("echo $$ >read; sleep 15; echo >read-on", { cwd: ${JSON.stringify(directory)} });
    run("echo stopping; echo >stopped; sleep 2; echo starting; echo starting >&2; echo >started", { cwd: ${JSON.stringify(directory)}, outlives: true });
    setTimeout(() => process.exit(1), 1000);
  `], { encoding: "utf8", timeout: 10_000, env: { ...process.env, TMPDIR: temporary, PATH: `${directory}:${process.env.PATH}` } });
  assert.equal(status, 1, stderr);
  const reads = readFileSync(join(directory, "read"), "utf8").trim();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(existsSync(`/proc/${reads}`), false, "Expected the command that only reads to be gone");
  assert.ok(existsSync(join(directory, "stopped")) && !existsSync(join(directory, "started")), "Expected the restart to be under way");
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  assert.ok(existsSync(join(directory, "started")), "Expected the restart to have finished");
  assert.ok(existsSync(join(directory, "docker-started")), "Expected docker's restart to have finished");
  assert.deepEqual(readdirSync(temporary).filter((name) => name.startsWith("openskyframe-")), []);
});

test("a program that outlives its caller answers with what it printed and fails as any other", async () => {
  assert.equal(await runProgram("sh", ["-c", "cat; echo printed"], { timeout: 10_000, input: "asked\n", outlives: true }), "asked\nprinted\n");
  await assert.rejects(runProgram("sh", ["-c", "echo first >&2; echo last >&2; exit 3"], { timeout: 10_000, outlives: true }), /failed: last$/);
  await assert.rejects(runProgram("sh", ["-c", "sleep 15"], { timeout: 200, outlives: true, ownGroup: true }), /failed: it did not end within 0\.2 s$/);
});

test("of the adapters' commands, those that restart, stop or start the server or a machine outlive the run, and those that only read do not", async () => {
  const outliving: string[] = [];
  const reading: string[] = [];
  const kept = (command: string, options?: { outlives?: boolean }) => { (options?.outlives ? outliving : reading).push(command); };
  const service = serviceAdapter([], { run: async (program, args, _timeout, options) => { kept([program, ...args].join(" "), options); return "1"; } });
  const container = containerAdapter("home", undefined, {
    docker: async (args, _timeout, options) => { kept(["docker", ...args.slice(0, 1), ...args.slice(3, 5)].join(" "), options); return args[0] === "inspect" ? "healthy" : "1"; },
  });
  for (const adapter of [service, container]) {
    await adapter.restart();
    await adapter.stop();
    await adapter.start();
    await adapter.setupCode();
    await adapter.usage?.().catch(() => undefined);
  }
  const boots = ["1b4e28ba-2fa1-11d2-883f-0016d3cca427"];
  await rebootingMachine(kioskShell(["ssh", "root@wall-display"], { run: async (_program, _args, input, options) => { kept(input.trim(), options); return boots[0]; } }),
    { clock: { now: () => 0, pause: async () => undefined } }).reboot();
  // Another boot at every reading, so that the machine is taken as restarted at once.
  let boot = 0;
  await serviceAdapter(["ssh", "root@server"], {
    run: async (program, args, _timeout, options) => {
      const command = [program, ...args].join(" ");
      kept(command, options);
      return command.endsWith("is-active openskyframe.service") ? "active" : `1b4e28ba-2fa1-11d2-883f-00000000000${boot += 1}`;
    },
    clock: { now: () => 0, pause: async () => undefined },
  }).restartMachine!();
  await restartDockerEngine({ run: async (program, args, options) => { kept([program, ...args].join(" "), options); return ""; } });
  assert.deepEqual(outliving, ["systemctl restart openskyframe.service", "systemctl stop openskyframe.service", "systemctl start openskyframe.service",
    "docker compose restart openskyframe", "docker compose stop openskyframe", "docker compose start openskyframe", "exec 'systemctl' 'reboot'",
    "ssh root@server systemctl reboot", "sudo --non-interactive systemctl restart docker.service"]);
  assert.ok(reading.length >= 6, reading.join("\n"));
});

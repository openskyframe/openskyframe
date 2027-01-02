import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { firefox } from "playwright-core";
import { startAdministrationServer } from "../src/server.ts";
import {
  containerAdapter, failureReason, firefoxOutput, firefoxWallDisplay, InstallCheckFailure, installCheckFlows, installCheckFlowsFor, packagedClientFlows,
  readInstallCheckArguments, runInstallCheck, serviceAdapter, type InstallationAdapter,
} from "./install-check.ts";
import { testCertificates } from "./test-certificates.ts";

const run = promisify(execFile);

/** An adapter that fails the test if the check asks it for anything: the check stopped before the flows. */
const untouchedAdapter: InstallationAdapter = {
  setupCode: () => assert.fail("The check asked for the setup code"),
  restart: () => assert.fail("The check restarted the server"),
  stop: () => assert.fail("The check stopped the server"),
  start: () => assert.fail("The check started the server"),
};

async function runningInstallation(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-install-check-"));
  const certificates = testCertificates(directory);
  const server = await startAdministrationServer({ directory: join(directory, "data"), host: "127.0.0.1", port: 0, ...certificates });
  t.after(async () => {
    await server.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { directory, origin: server.origin, caPath: certificates.caPath };
}

test("the install check fails at the health check, before any flow, when nothing answers at the address", async (t) => {
  const { origin, caPath } = await runningInstallation(t);
  const unused = new URL(origin);
  unused.port = "1";
  await assert.rejects(
    runInstallCheck({ address: unused.origin, certificateAuthority: caPath, adapter: untouchedAdapter, report: () => {} }),
    (error) => error instanceof InstallCheckFailure && error.step === "the installation answers its health check"
      && error.message.startsWith('The install check failed at "the installation answers its health check": '),
  );
});

test("the install check fails at the health check when the server's certificate does not verify against the certificate authority given", async (t) => {
  const { directory, origin } = await runningInstallation(t);
  const other = join(directory, "other-authority");
  mkdirSync(other);
  const { caPath: otherAuthority } = testCertificates(other);
  await assert.rejects(
    runInstallCheck({ address: origin, certificateAuthority: otherAuthority, adapter: untouchedAdapter, report: () => {} }),
    (error) => error instanceof InstallCheckFailure && error.step === "the installation answers its health check"
      && /does not verify against the certificate authority/.test(error.message),
  );
});

test("a Firefox that does not launch is reported with what it wrote, its last lines, without control characters or the values in an address", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-launch-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const program = (name: string, script: string) => {
    const path = join(directory, name);
    writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    return path;
  };
  // Started as the administrator's Firefox is and as the packaged client is (channel moz-firefox). No Firefox runs.
  const failing = async (executablePath: string, channel?: string) => firefox.launchPersistentContext(join(directory, `profile-${Math.random()}`), {
    executablePath, channel, headless: true, timeout: 3_000,
  }).then(() => assert.fail("it launched"), (error: unknown) => error);

  const ends = program("ends", `i=0; while [ $i -lt 60 ]; do echo "line $i"; i=$((i+1)); done
printf '\\033[31mError: no display\\007\\033[0m at https://wall.test/wall?code=12345#connect=secret\\n' >&2; printf '%0999d\\n' 0 >&2; exit 3`);
  for (const channel of [undefined, "moz-firefox"]) {
    const error = await failing(ends, channel);
    assert.equal(failureReason(error), "browserType.launchPersistentContext: Failed to launch the browser process.");
    const output = firefoxOutput(error);
    const lines = output.split("\n").slice(2);
    assert.match(output, /^\nThe last of what Firefox wrote:\n/);
    assert.equal(lines.length, 30);
    assert.ok(lines.includes("  [err] Error: no display at https://wall.test/wall"), output);
    assert.ok(lines.includes("  [out] line 59") && !lines.includes("  [out] line 0"), output);
    assert.match(output, /exitCode=3/);
    assert.ok(lines.every((line) => line.length <= 310), "a long line is cut");
    assert.doesNotMatch(output.replaceAll("\n", ""), /[\u0000-\u001f\u007f-\u009f]/);
  }

  const hangs = await failing(program("hangs", "echo 'waiting for a lock' >&2; exec sleep 20"));
  assert.equal(failureReason(hangs), "browserType.launchPersistentContext: Timeout 3000ms exceeded.");
  assert.equal(firefoxOutput(hangs), "\nThe last of what Firefox wrote:\n  [err] waiting for a lock");
  assert.equal(firefoxOutput(await failing(program("silent", "exec sleep 20"))), "\nFirefox wrote nothing.");

  assert.equal(firefoxOutput(new Error("locator.waitFor: Timeout 100ms exceeded.\nCall log:\n  - [pid=1][err] the household's words")), "");
});

test("the install check, run as a command, fails when certificate verification is turned off", async (t) => {
  const { origin, caPath } = await runningInstallation(t);
  const result = await run(process.execPath, [
    "test/install-check.ts", origin, "--certificate-authority", caPath, "--adapter", "container", "--compose-project", "never-used",
  ], { env: { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: "0" }, timeout: 30_000 }).then(
    () => assert.fail("The install check passed with certificate verification turned off"),
    (error: { code: number; stdout: string; stderr: string }) => error,
  );
  assert.equal(result.code, 1);
  assert.match(result.stdout, /^The installation answers its health check: version /m);
  assert.match(result.stderr, /^The install check failed at "certificate verification is in force": .*turned off/m);
});

test("the install check, run as a command, answers a misuse with its usage", async () => {
  for (const args of [[], ["https://192.168.1.20:8443"], ["https://192.168.1.20:8443", "--certificate-authority", "ca.pem"],
    ["https://192.168.1.20:8443", "--certificate-authority", "ca.pem", "--adapter", "container"],
    ["http://192.168.1.20:8443", "--certificate-authority", "ca.pem", "--adapter", "container", "--compose-project", "openskyframe"],
    ["https://192.168.1.20:8443", "--certificate-authority", "ca.pem", "--adapter", "elsewhere", "--compose-project", "openskyframe"]]) {
    const failure = await run(process.execPath, ["test/install-check.ts", ...args], { timeout: 30_000 }).then(
      () => assert.fail(`The install check accepted ${JSON.stringify(args)}`),
      (error: { code: number; stderr: string }) => error,
    );
    assert.equal(failure.code, 2, JSON.stringify(args));
    assert.match(failure.stderr, /^Usage: npm run install-check -- <address>/, JSON.stringify(args));
  }
});

/** A Docker stand-in that records each command and answers the health reads, in turn, with the statuses given. */
function recordingDocker(...statuses: string[]) {
  const commands: string[] = [];
  const docker = async (args: string[]) => {
    commands.push(args.join(" "));
    if (args[0] === "ps") return "c0ffee\n";
    if (args[0] === "inspect") return `${statuses.shift() ?? assert.fail("The adapter read the health once too often")}\n`;
    return args.includes("setup-code") ? "123456\n" : "";
  };
  return { commands, docker };
}

test("the container adapter drives the server through Compose commands and flags that the hosted CI runners' Compose has", async () => {
  const { commands, docker } = recordingDocker("healthy");
  const adapter = containerAdapter("openskyframe-install-check", "openskyframe", { docker, pause: async () => {} });
  assert.equal(await adapter.setupCode(), "123456");
  await adapter.restart();
  await adapter.stop();
  await adapter.start();
  const compose = "compose --project-name openskyframe-install-check";
  assert.deepEqual(commands, [
    `${compose} exec -T openskyframe node src/command.ts setup-code`,
    `${compose} restart openskyframe`,
    `${compose} stop openskyframe`,
    `${compose} start openskyframe`,
    "ps --all --quiet --filter label=com.docker.compose.project=openskyframe-install-check --filter label=com.docker.compose.service=openskyframe",
    "inspect --format {{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}} c0ffee",
  ]);
});

test("the container adapter's start resolves only once the started container reports itself healthy", async () => {
  const { commands, docker } = recordingDocker("starting", "starting", "healthy");
  let pauses = 0;
  await containerAdapter("openskyframe", undefined, { docker, pause: async () => { pauses += 1; } }).start();
  assert.equal(pauses, 2);
  assert.equal(commands.filter((command) => command.startsWith("inspect ")).length, 3);
});

test("the container adapter's start fails when the started container reports itself unhealthy", async () => {
  const { docker } = recordingDocker("starting", "unhealthy");
  await assert.rejects(containerAdapter("openskyframe", undefined, { docker, pause: async () => {} }).start(),
    /service openskyframe of Compose project openskyframe is unhealthy after starting/);
});

/** A stand-in for the programs the service adapter runs, which records each command line and shows a setup code. */
function recordingPrograms() {
  const commands: string[] = [];
  const run = async (program: string, args: string[]) => {
    commands.push([program, ...args].join(" "));
    return args.includes("setup-code") ? "654321\n" : "";
  };
  return { commands, run };
}

test("the service adapter drives the native server package through systemctl and shows the setup code with the package's own command, each through the command given to reach the server", async () => {
  const { commands, run } = recordingPrograms();
  const adapter = serviceAdapter(["docker", "exec", "openskyframe-target"], { run });
  assert.equal(await adapter.setupCode(), "654321");
  await adapter.restart();
  await adapter.stop();
  await adapter.start();
  const through = "docker exec openskyframe-target";
  assert.deepEqual(commands, [
    `${through} openskyframe setup-code`,
    `${through} systemctl restart openskyframe.service`,
    `${through} systemctl stop openskyframe.service`,
    `${through} systemctl start openskyframe.service`,
  ]);
});

test("the service adapter runs systemctl and the package's command on the machine the check runs on when it is given no command to reach the server", async () => {
  const { commands, run } = recordingPrograms();
  const adapter = serviceAdapter([], { run });
  await adapter.setupCode();
  await adapter.start();
  assert.deepEqual(commands, ["openskyframe setup-code", "systemctl start openskyframe.service"]);
});

test("the install check is asked for the service adapter with --adapter service and, optionally, the command that reaches the server", () => {
  const asked = readInstallCheckArguments(["https://127.0.0.1:8443", "--certificate-authority", "ca.pem", "--adapter", "service", "--through", "ssh admin@192.168.50.20"]);
  assert.equal(asked?.address, "https://127.0.0.1:8443");
  assert.ok(readInstallCheckArguments(["https://127.0.0.1:8443", "--certificate-authority", "ca.pem", "--adapter", "service"]));
  assert.equal(readInstallCheckArguments(["https://127.0.0.1:8443", "--certificate-authority", "ca.pem", "--adapter", "service", "--compose-project", "x"]), undefined);
  assert.equal(readInstallCheckArguments(["https://127.0.0.1:8443", "--certificate-authority", "ca.pem", "--adapter", "container", "--through", "ssh x"]), undefined);
  assert.equal(readInstallCheckArguments(["https://127.0.0.1:8443", "--certificate-authority", "ca.pem", "--adapter", "service", "--through", " "]), undefined);
});

test("told to restart the container engine, the container adapter's restart restarts the engine, starts nothing itself, and resolves once the server's container reports itself healthy again", async () => {
  const { commands, docker } = recordingDocker("starting", "healthy");
  let engineRestarts = 0;
  const adapter = containerAdapter("openskyframe", "openskyframe", {
    docker, pause: async () => {}, restartEngine: async () => { engineRestarts += 1; },
  });

  await adapter.restart();

  assert.equal(engineRestarts, 1);
  assert.deepEqual(commands.filter((command) => !command.startsWith("ps ") && !command.startsWith("inspect ")), []);
  assert.equal(commands.filter((command) => command.startsWith("inspect ")).length, 2);
});

test("the install check, run as a command, takes --restart engine and refuses any other way to restart", async () => {
  const base = ["https://192.168.1.20:8443", "--certificate-authority", "ca.pem", "--adapter", "container", "--compose-project", "openskyframe"];
  assert.ok(readInstallCheckArguments([...base, "--restart", "engine"]));
  assert.ok(readInstallCheckArguments([...base, "--restart", "service"]));
  assert.equal(readInstallCheckArguments([...base, "--restart", "machine"]), undefined);
});

test("with --packaged-client the wall display is the packaged client, which the check restarts with the server stopped and again with it running, and which shows a new pairing code once its display pairing is revoked", () => {
  const base = ["https://127.0.0.1:8443", "--certificate-authority", "ca.pem", "--adapter", "container", "--compose-project", "openskyframe"];
  assert.equal(readInstallCheckArguments(base)?.wallDisplay, firefoxWallDisplay);
  const asked = readInstallCheckArguments([...base, "--packaged-client", "/usr/bin/openskyframe-client"]);
  assert.equal(asked?.wallDisplay.packagedClient, true);
  const flows = installCheckFlowsFor({ packagedClient: true });
  assert.deepEqual(flows.filter((flow) => !(installCheckFlows as readonly string[]).includes(flow)), Object.values(packagedClientFlows));
  const after = (flow: (typeof flows)[number]) => flows[flows.indexOf(flow) - 1];
  assert.equal(after(packagedClientFlows.restartWhileStopped), "stop the server and see the disconnected calendar snapshot");
  assert.equal(after(packagedClientFlows.restartWhileRunning), "start the server and see the wall display resume");
  // The packaged client hands the address over, so after the revoke it shows a new pairing code instead of the connect page.
  assert.equal(after(packagedClientFlows.revokeAfterHandover), packagedClientFlows.restartWhileRunning);
  assert.equal(flows.at(-1), packagedClientFlows.revokeAfterHandover);
  assert.ok(!flows.includes(installCheckFlows.at(-1)!));
  assert.deepEqual(installCheckFlowsFor(firefoxWallDisplay), [...installCheckFlows]);
  const service = ["https://127.0.0.1:8443", "--certificate-authority", "ca.pem", "--adapter", "service", "--packaged-client", "/usr/bin/openskyframe-client"];
  assert.equal(readInstallCheckArguments(service)?.wallDisplay.packagedClient, true);
});

test("for the soak test, the container adapter can restart the service and leave the container engine to its machine restart, which resolves once the server's container reports itself healthy again", async () => {
  const { commands, docker } = recordingDocker("starting", "healthy");
  let engineRestarts = 0;
  const adapter = containerAdapter("openskyframe", "openskyframe", {
    docker, pause: async () => {}, restartEngine: async () => { engineRestarts += 1; }, restart: "service",
  });

  await adapter.restart();
  assert.equal(engineRestarts, 0);
  assert.deepEqual(commands, ["compose --project-name openskyframe restart openskyframe"]);

  await adapter.restartMachine?.();
  assert.equal(engineRestarts, 1);
  assert.equal(commands.filter((command) => command.startsWith("inspect ")).length, 2);
  assert.equal(containerAdapter("openskyframe", "openskyframe", { docker }).restartMachine, undefined);
});

test("the container adapter reports the server container's memory, as Docker counts it, and the size of its data directory", async () => {
  const commands: string[] = [];
  const docker = async (args: string[]) => {
    commands.push(args.join(" "));
    if (args[0] === "ps") return "c0ffee\n";
    if (args[0] === "stats") return "52.5MiB / 7.6GiB\n";
    if (args.some((arg) => arg.startsWith("du "))) return "2048\t/var/lib/openskyframe/household\n";
    return "";
  };
  assert.deepEqual(await containerAdapter("openskyframe", "openskyframe", { docker }).usage?.(), { memory: 52.5 * 1024 * 1024, storage: 2048 * 1024 });
  assert.ok(commands.includes("stats --no-stream --format {{.MemUsage}} c0ffee"), commands.join("\n"));
  assert.ok(commands.includes('compose --project-name openskyframe exec -T openskyframe sh -c du -sk "$OPENSKYFRAME_DATA_DIR"'), commands.join("\n"));
});

/** A clock whose pauses pass at once, moving its time on. */
function steppedClock() {
  let time = 0;
  return { now: () => time, async pause(milliseconds: number) { time += milliseconds; } };
}

/**
 * The server's machine, as the command that reaches it answers: asked to reboot, it goes down 30 s later, comes back
 * after another 60 s as a new boot, and its server is active 10 s after that. While it is down no command reaches it. A
 * reboot may be `refused`, which leaves it running, or `drops` the command that asked for it as the machine goes down;
 * `bootId` is what it prints for its boot id in every boot, instead of one of its own;
 * `comesBack: false` stands for a machine that stays down, and `unitSays` for what the unit's state is said to be in the
 * new boot, with exit status 0, instead of "active".
 */
function serverMachine({ refused = false, drops = false, comesBack = true, bootReadable = true, bootId, unitSays = "active" }: {
  refused?: boolean; drops?: boolean; comesBack?: boolean; bootReadable?: boolean; bootId?: string; unitSays?: string;
} = {}) {
  const clock = steppedClock();
  const commands: string[] = [];
  let asked: number | undefined;
  const run = async (program: string, args: string[]) => {
    const command = [program, ...args].join(" ");
    commands.push(command);
    const failed = (said: string) => new Error(`${command} failed: ${said}`);
    const since = asked === undefined ? -1 : clock.now() - asked;
    const firstBoot = since < 30_000;
    if (!firstBoot && (!comesBack || since < 90_000)) throw failed("Connection refused");
    switch (command) {
      case "ssh root@wall-server cat /proc/sys/kernel/random/boot_id":
        if (!bootReadable) throw failed("Permission denied");
        if (bootId !== undefined) return bootId;
        return firstBoot ? "1b4e28ba-2fa1-11d2-883f-0016d3cca427\n" : "6fa459ea-ee8a-4ca4-894e-db77e160355e\n";
      case "ssh root@wall-server systemctl reboot":
        if (refused) throw failed("Access denied");
        asked = clock.now();
        if (drops) throw failed("Connection closed by remote host");
        return "";
      case "ssh root@wall-server systemctl is-active openskyframe.service":
        if (firstBoot) return "active\n";
        if (since < 100_000) throw failed("");
        return `${unitSays}\n`;
      default: return assert.fail(`Unexpected command: ${command}`);
    }
  };
  const adapter = serviceAdapter(["ssh", "root@wall-server"], { run, clock });
  const reboots = () => commands.filter((command) => command.endsWith("systemctl reboot")).length;
  return { clock, commands, reboots, restart: () => adapter.restartMachine!() };
}

/** The 20 seconds a machine is given to go down, the ten-minute limit, and the last pause between two looks. */
const machineRestartLimit = 20_000 + 10 * 60_000 + 5_000;

test("for the soak test, the service adapter's machine restart is over only once the server's machine runs another boot with the server's unit active, whether or not the connection ended as the machine went down", async () => {
  for (const drops of [false, true]) {
    const machine = serverMachine({ drops });
    await machine.restart();
    assert.ok(machine.clock.now() >= 100_000, `Expected the wait to last until the new boot's server is active, 100 s on, not ${machine.clock.now() / 1000} s`);
    assert.equal(machine.reboots(), 1);
  }
});

test("the server machine restart fails within its ten-minute limit when the reboot is refused and the machine stays up, saying that the machine did not restart and why the command failed", async () => {
  const machine = serverMachine({ refused: true });
  await assert.rejects(machine.restart(), new RegExp("^Error: the server's machine did not restart within 10 minutes of being asked to: it still runs the boot it ran before "
    + "\\(ssh root@wall-server systemctl reboot failed: Access denied\\)$"));
  assert.ok(machine.clock.now() <= machineRestartLimit, `Expected the limit to end the wait, not ${machine.clock.now() / 1000} s`);
});

test("the server machine restart fails at its ten-minute limit, naming the server's unit, when the machine goes down and never comes back", async () => {
  const machine = serverMachine({ comesBack: false });
  await assert.rejects(machine.restart(),
    /^Error: openskyframe\.service was not active 10 minutes after the server's machine was asked to restart: the machine could not be reached \(.*Connection refused\)$/);
  assert.ok(machine.clock.now() >= 10 * 60_000 && machine.clock.now() <= machineRestartLimit, `Expected the ten-minute limit to end the wait, not ${machine.clock.now() / 1000} s`);
});

test("the server machine restart is not asked for when the boot the machine runs cannot be read, as nothing could then tell that it restarted", async () => {
  const unreadable = serverMachine({ bootReadable: false });
  await assert.rejects(unreadable.restart(), /Permission denied$/);
  assert.equal(unreadable.reboots(), 0);
  // A login message, or an answer that is not whole, would differ from the next one without any restart.
  for (const bootId of ["\n", "Welcome to the server\n", "1b4e28ba-2fa1\n", "Welcome\n1b4e28ba-2fa1-11d2-883f-0016d3cca427\n"]) {
    const machine = serverMachine({ bootId });
    await assert.rejects(machine.restart(), /^Error: the server's machine gave no boot id: it said "/, JSON.stringify(bootId));
    assert.equal(machine.reboots(), 0, JSON.stringify(bootId));
  }
});

test("a unit that answers other than active, with exit status 0, is waited on no longer than the ten-minute limit of the server machine restart", { timeout: 10_000 }, async () => {
  const machine = serverMachine({ unitSays: "reloading" });
  await assert.rejects(machine.restart(), /^Error: openskyframe\.service was not active 10 minutes after the server's machine was asked to restart: its state was "reloading"$/);
  assert.ok(machine.clock.now() <= machineRestartLimit, `Expected the limit to end the wait, not ${machine.clock.now() / 1000} s`);
});

test("the service adapter reports the server's memory and storage, and with no command that reaches the server it cannot restart the machine it runs on", async () => {
  const run = async (_program: string, args: string[]) => args.includes("MemoryCurrent") ? "73400320\n" : "1024\t/var/lib/openskyframe\n";
  assert.deepEqual(await serviceAdapter(["ssh", "root@wall-server"], { run }).usage?.(), { memory: 73400320, storage: 1024 * 1024 });
  assert.equal(serviceAdapter([], { run }).restartMachine, undefined);
});

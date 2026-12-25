import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { startAdministrationServer } from "../src/server.ts";
import {
  containerAdapter, firefoxWallDisplay, InstallCheckFailure, installCheckFlows, installCheckFlowsFor, packagedClientFlows,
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

test("for the soak test, the service adapter restarts the server's machine through the command that reaches it, and resolves once the service is active again; with no such command it cannot restart the machine it runs on", async () => {
  const commands: string[] = [];
  let answers = 0;
  const run = async (program: string, args: string[]) => {
    commands.push([program, ...args].join(" "));
    if (args.includes("reboot")) throw new Error("the connection was closed by the machine restarting");
    if (args.includes("is-active")) {
      answers += 1;
      if (answers < 3) throw new Error("the machine is not up yet");
      return "active\n";
    }
    if (args.includes("MemoryCurrent")) return "73400320\n";
    if (args.includes("du")) return "1024\t/var/lib/openskyframe\n";
    return "";
  };
  const adapter = serviceAdapter(["ssh", "root@wall-server"], { run, pause: async () => {} });
  await adapter.restartMachine?.();
  assert.deepEqual(commands, [
    "ssh root@wall-server systemctl reboot",
    "ssh root@wall-server systemctl is-active openskyframe.service",
    "ssh root@wall-server systemctl is-active openskyframe.service",
    "ssh root@wall-server systemctl is-active openskyframe.service",
  ]);
  assert.deepEqual(await adapter.usage?.(), { memory: 73400320, storage: 1024 * 1024 });
  assert.equal(serviceAdapter([], { run }).restartMachine, undefined);
});

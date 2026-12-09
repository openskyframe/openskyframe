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
  readInstallCheckArguments, runInstallCheck, type InstallationAdapter,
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

test("with --packaged-client the wall display is the packaged client, which the check restarts with the server stopped and again with it running", () => {
  const base = ["https://127.0.0.1:8443", "--certificate-authority", "ca.pem", "--adapter", "container", "--compose-project", "openskyframe"];
  assert.equal(readInstallCheckArguments(base)?.wallDisplay, firefoxWallDisplay);
  const asked = readInstallCheckArguments([...base, "--packaged-client", "/usr/bin/openskyframe-client"]);
  assert.equal(asked?.wallDisplay.packagedClient, true);
  const flows = installCheckFlowsFor({ packagedClient: true });
  assert.deepEqual(flows.filter((flow) => !(installCheckFlows as readonly string[]).includes(flow)), Object.values(packagedClientFlows));
  const after = (flow: (typeof flows)[number]) => flows[flows.indexOf(flow) - 1];
  assert.equal(after(packagedClientFlows.restartWhileStopped), "stop the server and see the disconnected calendar snapshot");
  assert.equal(after(packagedClientFlows.restartWhileRunning), "start the server and see the wall display resume");
  assert.deepEqual(installCheckFlowsFor(firefoxWallDisplay), [...installCheckFlows]);
});

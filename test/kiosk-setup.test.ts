// The command that reopens the kiosk's setup screen (packaging/client/openskyframe-client-kiosk-setup), run against
// stand-ins for the programs it runs: the machine's accounts, runuser, and a service manager that knows whether the
// kiosk session runs and records what it was asked. The kiosk account's client is then started by the launcher, as the
// kiosk session starts it, with a stand-in Firefox that records the page it was asked to open.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { pinnedNodeVersion } from "../packaging/server-package.ts";
import { clientDirectories, setupRequestFile } from "../src/client/client-configuration.ts";
import { runClient } from "../src/client/launcher.ts";

const command = join(dirname(dirname(fileURLToPath(import.meta.url))), "packaging", "client", "openskyframe-client-kiosk-setup");
const kioskSession = "openskyframe-client-kiosk.service";
const kioskAccount = "openskyframe-kiosk";

function standIn(bin: string, name: string, body: string) {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

/**
 * A machine with the kiosk account or without it, whose kiosk session is running or not. `root` says whether the
 * command runs as root. The kiosk account's home is a folder of the test's.
 */
function machine(t: TestContext, { kioskAccountExists = true, sessionRuns = true, root = true } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-kiosk-setup-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const bin = join(directory, "bin");
  const home = join(directory, "var", "lib", kioskAccount);
  mkdirSync(bin);
  mkdirSync(home, { recursive: true });
  writeFileSync(join(directory, "service-requests"), "");
  standIn(bin, "id", `if [ "$1" = -u ]; then echo ${root ? 0 : 1000}; else exit 1; fi`);
  standIn(bin, "getent", kioskAccountExists
    ? `[ "$1" = passwd ] && [ "$2" = ${kioskAccount} ] && echo "${kioskAccount}:x:999:999::${home}:/usr/sbin/nologin"`
    : "exit 2");
  standIn(bin, "runuser", `[ "$1" = -u ] && [ "$3" = -- ] || { echo "The stand-in runuser was asked: $*" >&2; exit 1; }
echo "$2" >>"$MACHINE/run-as"
shift 3
exec "$@"`);
  standIn(bin, "systemctl", `[ "$1" = --quiet ] && shift
echo "$*" >>"$MACHINE/service-requests"
case $1 in
  try-restart) ;;
  is-active) ${sessionRuns ? "true" : "false"} ;;
  *) echo "The stand-in service manager was asked: $*" >&2; exit 1 ;;
esac`);
  const environment = { PATH: `${bin}:${process.env.PATH}`, MACHINE: directory };
  const kiosk = clientDirectories({ HOME: home });
  return {
    home, kiosk,
    run(...args: string[]) {
      const run = spawnSync("sh", [command, ...args], { env: environment, encoding: "utf8", timeout: 30_000 });
      return { status: run.status, output: run.stdout + run.stderr };
    },
    /** What the service manager was asked to do, leaving out what it was only asked about. */
    serviceChanges: () => readFileSync(join(directory, "service-requests"), "utf8").split("\n").filter((line) => line && !line.startsWith("is-active")),
    accountsRunAs: () => existsSync(join(directory, "run-as")) ? readFileSync(join(directory, "run-as"), "utf8").trim().split("\n") : [],
    /** Every file under the kiosk account's home. */
    homeFiles: () => readdirSync(home, { recursive: true, encoding: "utf8" }).sort(),
    /** Starts the kiosk's client as the kiosk session does, and gives what its stand-in Firefox was asked to open. */
    async startKioskClient(whileOpen: (page: string) => Promise<void> = async () => undefined) {
      let opened = "";
      const status = await runClient([], {
        environment: { HOME: home, OPENSKYFRAME_CLIENT_PORT: "0" }, nodeVersion: pinnedNodeVersion(), report: () => undefined,
        certificateTool: async () => undefined,
        firefox: async (args) => {
          opened = args.at(-1) as string;
          await whileOpen(opened);
          return 0;
        },
      });
      assert.equal(status, 0);
      return opened;
    },
  };
}

/** The kiosk account's configuration as the kiosk's setup screen saved it. */
function savedKioskConfiguration(configuration: string, serverAddress: string, idleMinutes: number) {
  mkdirSync(configuration, { recursive: true });
  writeFileSync(join(configuration, "client.json"), JSON.stringify({ serverAddress, idleMinutes }));
}

test("after the command, the next start of the kiosk's client shows the setup screen, offering the saved address and idle time, and the start after that opens the wall display", async (t) => {
  const kiosk = machine(t);
  savedKioskConfiguration(kiosk.kiosk.configuration, "https://192.168.1.20:8443", 25);
  assert.equal(new URL(await kiosk.startKioskClient()).pathname, "/");

  const reopened = kiosk.run();
  assert.equal(reopened.status, 0, reopened.output);
  // The request is written as the kiosk account, and the running kiosk session started again, which starts the client.
  assert.deepEqual(kiosk.accountsRunAs(), [kioskAccount]);
  assert.deepEqual(kiosk.serviceChanges(), [`try-restart ${kioskSession}`]);
  assert.match(reopened.output, /Ctrl\+Alt\+F1/);

  const setup = await kiosk.startKioskClient(async (page) => {
    const screen = await (await fetch(page)).text();
    assert.match(screen, /name="serverAddress" type="url" required value="https:\/\/192\.168\.1\.20:8443"/);
    assert.match(screen, /name="idleMinutes" type="number"[^>]* value="25"/);
  });
  assert.equal(new URL(setup).pathname, "/setup");
  // Left without saving: the next start opens the wall display at the saved address.
  assert.equal(new URL(await kiosk.startKioskClient()).pathname, "/");
  assert.ok(!existsSync(join(kiosk.kiosk.configuration, setupRequestFile)));
});

test("on a kiosk whose client has saved nothing yet, the command leaves the request in a configuration folder of the kiosk account's own, and says the setup screen is shown when the session next starts", (t) => {
  const kiosk = machine(t, { sessionRuns: false });
  const reopened = kiosk.run();
  assert.equal(reopened.status, 0, reopened.output);
  assert.deepEqual(kiosk.homeFiles(), [".config", join(".config", "openskyframe-client"), join(".config", "openskyframe-client", setupRequestFile)]);
  assert.deepEqual(kiosk.accountsRunAs(), [kioskAccount]);
  assert.match(reopened.output, /not running/);
});

test("the command refuses to run without root, or on a machine with no kiosk account, and changes nothing", (t) => {
  const asUser = machine(t, { root: false });
  const refused = asUser.run();
  assert.equal(refused.status, 1);
  assert.match(refused.output, /as root/);
  assert.deepEqual(asUser.homeFiles(), []);
  assert.deepEqual(asUser.serviceChanges(), []);
  assert.deepEqual(asUser.accountsRunAs(), []);

  const noKiosk = machine(t, { kioskAccountExists: false });
  const noAccount = noKiosk.run();
  assert.equal(noAccount.status, 1);
  assert.match(noAccount.output, /no kiosk account.*openskyframe-client-kiosk-autostart on/);
  assert.deepEqual(noKiosk.homeFiles(), []);
  assert.deepEqual(noKiosk.serviceChanges(), []);

  const usage = machine(t).run("now");
  assert.equal(usage.status, 2);
  assert.match(usage.output, /^Usage: openskyframe-client-kiosk-setup/);
});

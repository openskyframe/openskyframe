// Kiosk autostart's setup command (packaging/client/openskyframe-client-kiosk-autostart), run against stand-ins for
// the programs it runs: a service manager that keeps which units start at boot and which unit is the display manager,
// and the account tools, which keep the machine's accounts. What a boot then starts is read from that service manager.
// The kiosk session itself, booted in Debian 13 under systemd, is checked in CI by test/client-package/check-kiosk-in-systemd.sh.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const command = join(dirname(dirname(fileURLToPath(import.meta.url))), "packaging", "client", "openskyframe-client-kiosk-autostart");
const kioskSession = "openskyframe-client-kiosk.service";

function standIn(bin: string, name: string, body: string) {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

/**
 * A machine whose boot starts the units given, with the display manager given, if any, enabled as
 * display-manager.service, as Debian's display managers are. `root` says whether the command runs as root.
 */
function machine(t: TestContext, { enabled = [] as string[], displayManager = "", root = true } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-kiosk-autostart-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const bin = join(directory, "bin");
  const units = join(directory, "enabled");
  mkdirSync(bin);
  mkdirSync(units);
  for (const unit of enabled) writeFileSync(join(units, unit), "");
  writeFileSync(join(directory, "display-manager"), displayManager);
  writeFileSync(join(directory, "accounts"), "root\n");
  standIn(bin, "id", `if [ "$1" = -u ]; then echo ${root ? 0 : 1000}; else exit 1; fi`);
  standIn(bin, "getent", `[ "$1" = passwd ] && grep -qxF "$2" "$MACHINE/accounts"`);
  standIn(bin, "adduser", `for name; do :; done
echo "$name" >>"$MACHINE/accounts"
echo "adduser $*" >>"$MACHINE/account-commands"`);
  standIn(bin, "systemctl", `[ "$1" = --quiet ] && shift
case $1 in
  enable) touch "$MACHINE/enabled/$2" ;;
  disable) rm -f "$MACHINE/enabled/$2" ;;
  is-enabled) [ -f "$MACHINE/enabled/$2" ] ;;
  show)
    for unit; do :; done
    manager=$(cat "$MACHINE/display-manager")
    if [ "$unit" = display-manager.service ] && [ -n "$manager" ] && [ -f "$MACHINE/enabled/$manager" ]; then echo "$manager"; else echo "$unit"; fi ;;
  *) echo "The stand-in service manager was asked: $*" >&2; exit 1 ;;
esac`);
  const environment = {
    PATH: `${bin}:${process.env.PATH}`, MACHINE: directory,
    OPENSKYFRAME_CLIENT_KIOSK_STATE: join(directory, "state", "kiosk-autostart"),
  };
  return {
    run(...args: string[]) {
      const run = spawnSync("sh", [command, ...args], { env: environment, encoding: "utf8", timeout: 30_000 });
      return { status: run.status, output: run.stdout + run.stderr };
    },
    /** The units the next boot starts. */
    bootStarts: () => readdirSync(units).sort(),
    accounts: () => readFileSync(join(directory, "accounts"), "utf8").trim().split("\n"),
    accountCommands: () => existsSync(join(directory, "account-commands")) ? readFileSync(join(directory, "account-commands"), "utf8").trim().split("\n") : [],
  };
}

test("kiosk autostart is off on a machine where it was never turned on, and its status says so", (t) => {
  const desktop = machine(t, { enabled: ["gdm.service"], displayManager: "gdm.service" });
  assert.deepEqual(desktop.run("status"), { status: 0, output: "Kiosk autostart is off.\n" });
  assert.deepEqual(desktop.bootStarts(), ["gdm.service"]);
});

test("turned on, kiosk autostart creates the unprivileged kiosk account and boots into the kiosk session instead of the display manager; turned off, the machine boots to the display manager again", (t) => {
  const desktop = machine(t, { enabled: ["gdm.service", "ssh.service"], displayManager: "gdm.service" });
  const on = desktop.run("on");
  assert.equal(on.status, 0, on.output);
  assert.deepEqual(desktop.bootStarts(), [kioskSession, "ssh.service"]);
  assert.deepEqual(desktop.accounts(), ["root", "openskyframe-kiosk"]);
  assert.match(desktop.accountCommands()[0] ?? "", /^adduser --system --group --home \/var\/lib\/openskyframe-kiosk .*openskyframe-kiosk$/);
  assert.match(on.output, /next boot/);
  assert.match(on.output, /Ctrl\+Alt\+F2/);
  assert.equal(desktop.run("status").output, "Kiosk autostart is on.\n");

  const off = desktop.run("off");
  assert.equal(off.status, 0, off.output);
  assert.deepEqual(desktop.bootStarts(), ["gdm.service", "ssh.service"]);
  assert.match(off.output, /next boot/);
  assert.equal(desktop.run("status").output, "Kiosk autostart is off.\n");
});

test("turned on twice, kiosk autostart still gives the display manager back when turned off, and creates the kiosk account once", (t) => {
  const desktop = machine(t, { enabled: ["lightdm.service"], displayManager: "lightdm.service" });
  assert.equal(desktop.run("on").status, 0);
  assert.equal(desktop.run("on").status, 0);
  assert.deepEqual(desktop.bootStarts(), [kioskSession]);
  assert.equal(desktop.accountCommands().length, 1);
  assert.equal(desktop.run("off").status, 0);
  assert.deepEqual(desktop.bootStarts(), ["lightdm.service"]);
  // Off a second time, nothing changes.
  assert.equal(desktop.run("off").status, 0);
  assert.deepEqual(desktop.bootStarts(), ["lightdm.service"]);
});

test("on a machine with no display manager, kiosk autostart turned off leaves the boot as it was: the console login", (t) => {
  const server = machine(t, { enabled: ["ssh.service"] });
  assert.equal(server.run("on").status, 0);
  assert.deepEqual(server.bootStarts(), [kioskSession, "ssh.service"]);
  assert.equal(server.run("off").status, 0);
  assert.deepEqual(server.bootStarts(), ["ssh.service"]);
});

test("kiosk autostart is changed only by root, and only when asked on or off", (t) => {
  const desktop = machine(t, { enabled: ["gdm.service"], displayManager: "gdm.service", root: false });
  const refused = desktop.run("on");
  assert.equal(refused.status, 1);
  assert.match(refused.output, /as root/);
  assert.deepEqual(desktop.bootStarts(), ["gdm.service"]);
  for (const asked of [[], ["sideways"], ["on", "now"]]) {
    const usage = desktop.run(...asked);
    assert.equal(usage.status, 2, asked.join(" "));
    assert.match(usage.output, /^Usage: openskyframe-client-kiosk-autostart on\|off\|status/);
  }
});

// The kiosk session's restart loop (packaging/client/kiosk-client), run by `sh` as labwc runs it: dash on Debian and on
// CI's runners. A stand-in client starts a stand-in Firefox and waits for it, as the launcher does.
const restartLoop = join(dirname(command), "kiosk-client");

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until<T>(what: string, read: () => T | undefined) {
  for (let tries = 0; tries < 200; tries++) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`${what} did not happen within 10 seconds`);
}

test("in the kiosk session, a client that is killed has its Firefox ended with it before the next client starts", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-kiosk-client-"));
  const bin = join(directory, "bin");
  mkdirSync(bin);
  standIn(bin, "openskyframe-client", `sleep 1000 &
echo "$$ $!" >>"$MACHINE/clients"
wait`);
  const clients = () => existsSync(join(directory, "clients"))
    ? readFileSync(join(directory, "clients"), "utf8").trim().split("\n").map((line) => line.split(" ").map(Number) as [number, number])
    : [];
  const loop = spawn("sh", [restartLoop], { env: { PATH: `${bin}:${process.env.PATH}`, MACHINE: directory }, detached: true, stdio: "ignore" });
  t.after(() => {
    for (const [client] of clients()) try { process.kill(-client, "SIGKILL"); } catch { /* already ended */ }
    try { process.kill(-loop.pid!, "SIGKILL"); } catch { /* already ended */ }
    rmSync(directory, { recursive: true, force: true });
  });

  const [client, firefox] = await until("the first client starting", () => clients()[0]);
  process.kill(client, "SIGKILL");
  const [nextClient] = await until("the next client starting", () => clients()[1]);
  assert.notEqual(nextClient, client);
  assert.equal(alive(firefox), false, "the Firefox of the killed client still runs beside the next client");
});

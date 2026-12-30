// Kiosk autostart's setup command (packaging/client/openskyframe-client-kiosk-autostart), run against stand-ins for
// the programs it runs: a service manager that keeps which units start at boot and which unit is the display manager,
// and the account tools, which keep the machine's accounts. What a boot then starts is read from that service manager.
// The kiosk session itself, booted in Debian 13 under systemd, is checked in CI by test/client-package/check-kiosk-in-systemd.sh.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { idleLink } from "../src/client/idle-link.ts";
import { removeMachine } from "./stand-in-machine.ts";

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
// CI's runners, with LABWC_PID naming the compositor, as labwc sets it for what it starts. A stand-in client starts a
// stand-in Firefox and waits for it, as the launcher does, and a long sleep stands in for the compositor.
const restartLoop = join(dirname(command), "kiosk-client");

/** Starts the restart loop under a stand-in compositor, with a stand-in client that records each start. */
function restartLoopIn(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-kiosk-client-"));
  const bin = join(directory, "bin");
  mkdirSync(bin);
  standIn(bin, "openskyframe-client", `sleep 1000 &
echo "$$ $!" >>"$MACHINE/clients"
wait`);
  const clients = () => existsSync(join(directory, "clients"))
    ? readFileSync(join(directory, "clients"), "utf8").trim().split("\n").map((line) => line.split(" ").map(Number) as [number, number])
    : [];
  const compositor = spawn("sleep", ["1000"], { stdio: "ignore" });
  const loop = spawn("sh", [restartLoop], {
    env: { PATH: `${bin}:${process.env.PATH}`, MACHINE: directory, LABWC_PID: String(compositor.pid) }, detached: true, stdio: "ignore",
  });
  t.after(async () => {
    compositor.kill("SIGKILL");
    await removeMachine(directory);
  });
  return { clients, compositor, loop };
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until<T>(what: string, read: () => T | undefined, seconds = 10) {
  for (let tries = 0; tries < seconds * 20; tries++) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`${what} did not happen within ${seconds} seconds`);
}

test("in the kiosk session, a client that is killed has its Firefox ended with it before the next client starts", async (t) => {
  const { clients } = restartLoopIn(t);
  const [client, firefox] = await until("the first client starting", () => clients()[0]);
  process.kill(client, "SIGKILL");
  const [nextClient] = await until("the next client starting", () => clients()[1]);
  assert.notEqual(nextClient, client);
  assert.equal(alive(firefox), false, "the Firefox of the killed client still runs beside the next client");
});

test("when the kiosk session's compositor has ended, the restart loop starts no client again and ends, so that a restarted session's client is the only one", async (t) => {
  const { clients, compositor, loop } = restartLoopIn(t);
  const ended = new Promise((resolve) => loop.once("exit", resolve));
  const [client] = await until("the first client starting", () => clients()[0]);
  compositor.kill("SIGKILL");
  await until("the compositor ending", () => compositor.exitCode !== null || compositor.signalCode !== null ? true : undefined);
  // A client loses its display with the compositor, and exits. The loop's guard may have ended it by now, as it does any
  // client that outlives its compositor: that the client is gone is all that the rest needs.
  try { process.kill(client, "SIGKILL"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
  await until("the restart loop ending", () => loop.exitCode !== null || loop.signalCode !== null ? true : undefined);
  await ended;
  assert.equal(clients().length, 1, "the restart loop started a client after its compositor had ended");
});

// The kiosk window keeper (packaging/client/kiosk-window), started by labwc's autostart: Firefox sizes a window it has
// no saved size for to at most 1280x1040, and leaves it maximized only on a screen smaller than that, so on a 1920x1080
// screen it ends the maximized state labwc's window rule gives the window as it is first shown (#90). Run under a
// stand-in compositor against a stand-in wlrctl that keeps whether a Firefox window is open and whether it is
// maximized, and against a stand-in sleep on a clock that the test moves on, a second at a time once the keeper sleeps.
// The real session at 1920x1080 is checked in CI by check-kiosk-in-systemd.sh.
const windowKeeper = join(dirname(command), "kiosk-window");

function firefoxWindowIn(t: TestContext, { open = true } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-kiosk-window-"));
  const bin = join(directory, "bin");
  mkdirSync(bin);
  const state = (name: "open" | "maximized", value?: boolean) => {
    if (value !== undefined) writeFileSync(join(directory, name), value ? "1" : "0");
    return readFileSync(join(directory, name), "utf8").trim() === "1";
  };
  state("open", open);
  state("maximized", false);
  standIn(bin, "wlrctl", `echo "wlrctl $*" >>"$MACHINE/asked"
case "$*" in
  "toplevel find app_id:firefox-esr")
    [ "$(cat "$MACHINE/open")" = 1 ] ;;
  "toplevel maximize app_id:firefox-esr")
    [ "$(cat "$MACHINE/open")" = 1 ] || exit 1
    echo 1 >"$MACHINE/maximized" ;;
  *) exit 1 ;;
esac`);
  // A sleep notes the time it ends at, beside its number, and lasts until the clock has reached it.
  const clock = join(directory, "clock");
  const asleep = join(directory, "asleep");
  const setClock = (seconds: number) => {
    writeFileSync(`${clock}.next`, String(seconds));
    renameSync(`${clock}.next`, clock);
  };
  setClock(0);
  standIn(bin, "sleep", `until=$(($(cat "$MACHINE/clock") + $1))
echo "$$ $until" >"$MACHINE/asleep.next" && mv "$MACHINE/asleep.next" "$MACHINE/asleep"
while [ "$(cat "$MACHINE/clock")" -lt "$until" ]; do ${realSleep} 0.01; done`);
  const compositor = spawn(realSleep, ["1000"], { stdio: "ignore" });
  const keeper = spawn("sh", [windowKeeper], {
    env: { PATH: `${bin}:${process.env.PATH}`, MACHINE: directory, LABWC_PID: String(compositor.pid) }, detached: true, stdio: "ignore",
  });
  t.after(async () => {
    compositor.kill("SIGKILL");
    await removeMachine(directory);
  });
  /** What the keeper has asked of the display so far. */
  const asked = () => existsSync(join(directory, "asked")) ? readFileSync(join(directory, "asked"), "utf8").trim().split("\n") : [];
  const maximizeRequests = () => asked().filter((line) => line === "wlrctl toplevel maximize app_id:firefox-esr").length;
  const keeperEnded = () => keeper.exitCode !== null || keeper.signalCode !== null;
  /** What the keeper sleeps on, once it sleeps: the sleep's number and the time it ends at; undefined once it ended. */
  const sleeping = async () => {
    const [sleep, end] = await until("the keeper sleeping or ending", () =>
      keeperEnded() ? [] : existsSync(asleep) ? readFileSync(asleep, "utf8").trim().split(" ").map(Number) : undefined);
    return sleep === undefined ? undefined : { sleep, end };
  };
  let now = 0;
  /** The clock moves on by the seconds given, the keeper doing after each what it then does, until it sleeps again. */
  async function pass(seconds: number) {
    for (const last = now + seconds; now < last;) {
      const before = await sleeping();
      setClock(now += 1);
      if (!before) return;
      if (before.end <= now) await until("the keeper sleeping again or ending", () =>
        keeperEnded() || Number(readFileSync(asleep, "utf8").split(" ")[0]) !== before.sleep ? true : undefined);
    }
  }
  const endCompositor = async () => {
    const ended = new Promise((resolve) => compositor.once("exit", resolve));
    compositor.kill("SIGKILL");
    await ended;
  };
  return { state, asked, maximizeRequests, endCompositor, keeperEnded, pass };
}

const realSleep = spawnSync("sh", ["-c", "command -v sleep"], { encoding: "utf8" }).stdout.trim();

test("in the kiosk session, the wall display's window is maximized again after Firefox has given it a size of its own, as on a large screen, so that it covers the screen and is shrunk to the space the on-screen keyboard leaves", async (t) => {
  const window = firefoxWindowIn(t);
  await window.pass(1);
  assert.equal(window.state("maximized"), true, "Expected the window maximized a second after it was seen");
  // Firefox ends the maximized state as it shows the window, which may be after the first request.
  window.state("maximized", false);
  await window.pass(2);
  assert.equal(window.state("maximized"), true, "Expected the window maximized again two seconds later");
});

test("a window of the client's Firefox started again is maximized again, once for each window and not again while it stays open", async (t) => {
  const window = firefoxWindowIn(t, { open: false });
  await window.pass(2);
  assert.equal(window.maximizeRequests(), 0, "a maximize was asked with no window open");
  window.state("open", true);
  // Seen within a second, the window is maximized 1, 3 and 7 seconds later.
  await window.pass(8);
  assert.equal(window.maximizeRequests(), 3, "Expected three requests for the first window");
  await window.pass(10);
  assert.equal(window.maximizeRequests(), 3, "the open window was asked to maximize again after its first seconds");
  window.state("open", false);
  window.state("maximized", false);
  await window.pass(2);
  window.state("open", true);
  await window.pass(8);
  assert.equal(window.state("maximized"), true, "Expected the next window maximized");
  assert.equal(window.maximizeRequests(), 6, "Expected three requests for the next window");
});

test("when the kiosk session's compositor has ended, the window keeper ends", async (t) => {
  const window = firefoxWindowIn(t, { open: false });
  await window.endCompositor();
  await window.pass(4);
  await until("the window keeper ending", () => window.keeperEnded() ? true : undefined);
});

test("the window keeper ends with its compositor while a window is open, and asks nothing of the display that a next session's compositor would answer", async (t) => {
  const window = firefoxWindowIn(t);
  await window.pass(1);
  assert.equal(window.maximizeRequests(), 1, "Expected the open window maximized");
  // The next session's labwc opens its display where this one's was, so the stand-in goes on answering for a window.
  const asked = window.asked();
  await window.endCompositor();
  await window.pass(4);
  await until("the window keeper ending", () => window.keeperEnded() ? true : undefined);
  assert.deepEqual(window.asked(), asked, "Expected nothing asked of the display after the compositor ended");
});

// The kiosk session's backstop (packaging/client/kiosk-idle), started by labwc's autostart, and what blanks and wakes the
// display (packaging/client/display-power, #237, #405), run from a copy of the package's layout with the Node running
// this test, against stand-ins for swayidle and the compositor's tools that record what they are asked. When the backstop
// acts is in display-backstop.test.ts and kiosk-idle.test.ts. The real session, its display powered down and woken, is
// checked in CI by check-kiosk-in-systemd.sh.
const packagedFiles = dirname(command);
const repository = dirname(dirname(packagedFiles));

/** The kiosk account's home, with the configuration file given saved by the setup screen, if any, and the package's files. */
function kioskAccount(t: TestContext, configuration?: string) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-kiosk-idle-"));
  const lib = join(directory, "lib");
  const bin = join(directory, "bin");
  const home = join(directory, "home");
  for (const made of [join(lib, "node", "bin"), bin, home, join(directory, "runtime")]) mkdirSync(made, { recursive: true });
  for (const program of ["kiosk-idle", "display-power"]) {
    writeFileSync(join(lib, program), readFileSync(join(packagedFiles, program)));
    chmodSync(join(lib, program), 0o755);
  }
  symlinkSync(process.execPath, join(lib, "node", "bin", "node"));
  cpSync(join(repository, "src"), join(lib, "app", "src"), { recursive: true });
  if (configuration !== undefined) {
    mkdirSync(join(home, ".config", "openskyframe-client"), { recursive: true });
    writeFileSync(join(home, ".config", "openskyframe-client", "client.json"), configuration);
  }
  writeFileSync(join(directory, "power"), "on");
  standIn(bin, "wlrctl", `echo "wlrctl $*" >>"$MACHINE/asked"`);
  // As wlopm 0.1.0: with no option it lists the outputs, each with its power.
  standIn(bin, "wlopm", `[ $# -gt 0 ] || { echo "HEADLESS-1 $(cat "$MACHINE/power")"; exit; }
echo "wlopm $*" >>"$MACHINE/asked"
echo "\${1#--}" >"$MACHINE/power"`);
  // As swayidle 1.8.0 with one timeout: it says that nobody touches the display a while after it starts, and each time
  // the test makes an input, that somebody does.
  standIn(bin, "swayidle", `echo "swayidle $1 $2 $3 $5" >>"$MACHINE/asked"
echo $$ >"$MACHINE/swayidle"
sh -c "$4"
while kill -0 "$PPID" 2>/dev/null; do
  if rm "$MACHINE/input" 2>/dev/null; then sh -c "$6"; echo done >"$MACHINE/input-seen"; fi
  ${realSleep} 0.02
done`);
  const compositor = spawn(realSleep, ["1000"], { stdio: "ignore" });
  const environment = { PATH: `${bin}:${process.env.PATH}`, MACHINE: directory, HOME: home, XDG_RUNTIME_DIR: join(directory, "runtime"), LABWC_PID: String(compositor.pid) };
  t.after(async () => {
    compositor.kill("SIGKILL");
    await removeMachine(directory);
  });
  const read = (name: string) => existsSync(join(directory, name)) ? readFileSync(join(directory, name), "utf8").trim() : "";
  return {
    lib,
    bin,
    machine: directory,
    read,
    run(program: string, ...args: string[]) {
      const run = spawnSync(join(lib, program), args, { env: environment, encoding: "utf8", timeout: 30_000 });
      return { status: run.status, output: run.stdout + run.stderr };
    },
    /** Starts a program of the package, and resolves once it has ended. */
    start(program: string, ...args: string[]) {
      const started = spawn(join(lib, program), args, { env: environment, stdio: "ignore" });
      return new Promise((resolve) => { started.on("exit", resolve); });
    },
    asked: () => existsSync(join(directory, "asked")) ? read("asked").split("\n") : [],
    /** Starts the backstop as labwc does. */
    startBackstop() {
      const started = spawn(join(lib, "kiosk-idle"), { env: environment, detached: true, stdio: ["ignore", "pipe", "pipe"] });
      let printed = "";
      for (const output of [started.stdout, started.stderr]) output.on("data", (written) => { printed += String(written); });
      return { printed: () => printed, ended: () => started.exitCode !== null || started.signalCode !== null };
    },
    endCompositor: () => { compositor.kill("SIGKILL"); },
  };
}

test("the kiosk session's backstop watches for input from the session's start, wakes a dark display on the first input, and ends with the session", async (t) => {
  const session = kioskAccount(t, JSON.stringify({ serverAddress: "https://192.168.1.20:8443", idleMinutes: 10 }));
  writeFileSync(join(session.machine, "power"), "off");
  const backstop = session.startBackstop();
  await until("swayidle being started, and showing no window while the display is off", () => session.asked().length >= 2 ? true : undefined);
  assert.deepEqual(session.asked(), ["swayidle -w timeout 1 resume", "wlrctl toplevel find state:minimized"]);
  writeFileSync(join(session.machine, "input"), "");
  await until("the input being seen", () => session.read("input-seen") || undefined);
  assert.equal(session.read("power"), "on");
  assert.equal(session.asked().at(-1), "wlopm --on *");
  await until("the wake being in the journal", () => backstop.printed().includes("display-power: the display is woken.") || undefined);
  assert.doesNotMatch(backstop.printed(), /^(?:idle|input)$/m);
  const swayidle = Number(session.read("swayidle"));
  session.endCompositor();
  await until("the backstop ending", () => backstop.ended() || undefined);
  await until("swayidle ending", () => alive(swayidle) ? undefined : true);
});

test("a backstop that ends before the session is started again, since it alone sees the touch that wakes the display", async (t) => {
  const session = kioskAccount(t);
  standIn(session.bin, "sleep", `exec ${realSleep} 0.05`);
  session.startBackstop();
  const first = await until("swayidle being started", () => Number(session.read("swayidle")) || undefined);
  // The backstop is what started it.
  process.kill(Number(/^PPid:\s+(\d+)/m.exec(readFileSync(`/proc/${first}/status`, "utf8"))?.[1]), "SIGKILL");
  await until("swayidle being started by the next backstop", () => Number(session.read("swayidle")) !== first || undefined);
});

test("a backstop that ends early, and cannot start again, has the display powered up and its window shown before each new start, whatever fails or hangs in that; the session's own end lights nothing", async (t) => {
  const starts = (session: ReturnType<typeof kioskAccount>) => session.read("starts").split("\n").filter(Boolean).length;
  for (const wlopm of ["works", "fails", "hangs"]) {
    const session = kioskAccount(t);
    const windows = labwcWindows(session, 1);
    session.run("display-power", "off");
    standIn(session.bin, "sleep", `exec ${realSleep} 0.05`);
    rmSync(join(session.lib, "node", "bin", "node"));
    standIn(join(session.lib, "node", "bin"), "node", `echo start >>"$MACHINE/starts"; exit 1`);
    if (wlopm !== "works") standIn(session.bin, "wlopm", wlopm === "fails" ? "exit 1" : `exec ${realSleep} 1000`);
    session.startBackstop();
    await until(`the backstop being started again with a wlopm that ${wlopm}`, () => starts(session) >= 2 || undefined, 30);
    if (wlopm === "works") assert.deepEqual([session.read("power"), windows()], ["on", { shown: 1, minimized: 0 }]);
  }
  const ending = kioskAccount(t);
  writeFileSync(join(ending.machine, "power"), "off");
  const backstop = ending.startBackstop();
  await until("swayidle being started", () => ending.read("swayidle") || undefined);
  ending.endCompositor();
  await until("the backstop ending", () => backstop.ended() || undefined);
  assert.deepEqual([ending.read("power"), ending.asked().filter((asked) => asked.includes("--on"))], ["off", []]);
});

test("with the idle time 0, or a configuration that cannot be read, the display is said to be blanked only once a wall page has sent its settings, and input is watched all the same", async (t) => {
  for (const [configuration, says] of [
    ['{"idleMinutes": 0}', /the idle time is 0, so the display is never blanked until a wall page/], ['{"idleMinutes": 1', /the idle time could not be read, so the display is never blanked until a wall page/],
  ] as const) {
    const session = kioskAccount(t, configuration);
    const backstop = session.startBackstop();
    await until("the backstop saying so", () => says.test(backstop.printed()) || undefined);
    await until("swayidle being started", () => session.read("swayidle") || undefined);
  }
});

test("an input while the display is on asks nothing of it, and a window is not shown while the display is off", (t) => {
  const session = kioskAccount(t);
  const windows = labwcWindows(session, 1);
  assert.equal(session.run("display-power", "on").output, "");
  assert.deepEqual(session.asked(), []);
  session.run("display-power", "off");
  assert.equal(session.run("display-power", "show").status, 0);
  assert.deepEqual(windows(), { shown: 0, minimized: 1 });
  // Not knowing is no reason to leave a display dark, or its window hidden.
  standIn(session.bin, "wlopm", `echo "wlopm $*" >>"$MACHINE/asked"; [ $# -gt 0 ]`);
  session.run("display-power", "on");
  assert.ok(session.asked().includes("wlopm --on *"));
  session.run("display-power", "show");
  assert.deepEqual(windows(), { shown: 1, minimized: 0 });
});

test("blanking hides the wall display's window before the display powers down; waking powers the display up and leaves the window hidden, so that the rest of the waking touch, and any touch while the panel lights up, reaches no page; the window is shown again apart", (t) => {
  const session = kioskAccount(t);
  const windows = labwcWindows(session, 1);
  assert.equal(session.run("display-power", "off").status, 0);
  assert.equal(session.run("display-power", "on").status, 0);
  assert.deepEqual(windows(), { shown: 0, minimized: 1 });
  assert.equal(session.run("display-power", "show").status, 0);
  assert.deepEqual(session.asked(), [
    "wlrctl toplevel minimize",
    "wlopm --off *",
    "wlopm --on *",
    "wlrctl toplevel find state:minimized",
    "wlrctl toplevel focus state:minimized",
    "wlrctl toplevel focus state:minimized",
    "wlrctl toplevel find state:minimized",
  ]);
  assert.equal(session.run("display-power", "sideways").status, 2);
});

/**
 * What wlopm does with a change that labwc does not make. While another program has the output's power, labwc refuses:
 * wlopm 0.1.0 writes so, and its exit status is 0. Of a change that the graphics driver does not take, labwc tells nobody.
 */
const notMade = { "is refused": `echo "ERROR: Setting power mode for output 'HEADLESS-1' failed." >&2`, "changes nothing and says nothing": ":" };
const listing = `[ $# -gt 0 ] || { echo "HEADLESS-1 $(cat "$MACHINE/power")"; exit; }`;

test("a display that is not powered down, or not up, is a failure of display-power, also where wlopm calls it none", (t) => {
  for (const refusal of Object.values(notMade)) {
    for (const [command, power] of [["off", "on"], ["on", "off"]] as const) {
      const session = kioskAccount(t);
      const works = readFileSync(join(session.bin, "wlopm"), "utf8");
      writeFileSync(join(session.machine, "power"), power);
      standIn(session.bin, "wlopm", `${listing}\n${refusal}`);
      const refused = session.run("display-power", command);
      assert.notEqual(refused.status, 0, `${command}: ${refused.output}`);
      assert.match(refused.output, new RegExp(`display-power: the display could not be powered ${command === "on" ? "up" : "down"}`));
      writeFileSync(join(session.bin, "wlopm"), works);
      assert.equal(session.run("display-power", command).status, 0);
      assert.equal(session.read("power"), command);
    }
  }
});

test("display-power says that the display is off only when every output is read to have no power, twice, and changes nothing (#512)", (t) => {
  const session = kioskAccount(t);
  const isOff = () => session.run("display-power", "is-off").status === 0;
  for (const [listed, off] of [["HEADLESS-1 off", true], ["HEADLESS-1 on", false], ["HDMI-A-1 off\\nHDMI-A-2 on", false], ["HDMI-A-1 off\\nHDMI-A-2 off", true], ["", false]] as const) {
    standIn(session.bin, "wlopm", `[ $# -eq 0 ] || { echo changed >"$MACHINE/changed"; exit; }\n[ -z "${listed}" ] || printf '${listed}\\n'`);
    assert.equal(isOff(), off, listed);
  }
  standIn(session.bin, "wlopm", "exit 1");
  assert.equal(isOff(), false, "not read");
  // A listing that labwc refuses once calls a lit display off.
  standIn(session.bin, "wlopm", `[ -e "$MACHINE/read" ] || { echo >"$MACHINE/read"; echo "HEADLESS-1 off"; exit; }; echo "HEADLESS-1 on"`);
  assert.equal(isOff(), false, "refused once");
  assert.equal(session.read("changed"), "");
});

test("a display that follows a change of its power a moment later has been changed", (t) => {
  for (const command of ["off", "on"]) {
    const session = kioskAccount(t);
    writeFileSync(join(session.machine, "power"), command === "on" ? "off" : "on");
    standIn(session.bin, "wlopm", `[ $# -eq 0 ] || { (${realSleep} 0.3; echo ${command} >"$MACHINE/power") >/dev/null 2>&1 & exit; }\n${listing}`);
    const { status, output } = session.run("display-power", command);
    assert.equal(status, 0, output);
  }
});

test("a display whose power cannot be read is not taken to be off, and is taken to be on, so that its window is shown", (t) => {
  // The last one is what a listing prints that labwc refused, whatever the power is.
  for (const read of ["exit 1", 'echo "ERROR: The compositor uses an outdated wl_output version." >&2',
    `[ -e "$MACHINE/read" ] || { echo >"$MACHINE/read"; echo "HEADLESS-1 off"; exit; }; echo "HEADLESS-1 on"`]) {
    const session = kioskAccount(t);
    standIn(session.bin, "wlopm", `[ $# -eq 0 ] || exit 0\n${read}`);
    assert.notEqual(session.run("display-power", "off").status, 0, read);
    assert.equal(session.run("display-power", "on").status, 0, read);
  }
});

test("a power-up that labwc refuses is a failure also when the display's power cannot be read after it", (t) => {
  const session = kioskAccount(t);
  standIn(session.bin, "wlopm", `[ $# -gt 0 ] || exit 1\n${notMade["is refused"]}`);
  assert.notEqual(session.run("display-power", "on").status, 0);
});

test("a listing that labwc refuses once, which calls a lit display off, does not keep its window hidden", (t) => {
  const session = kioskAccount(t);
  const windows = labwcWindows(session, 1);
  session.run("display-power", "off");
  standIn(session.bin, "wlopm", `[ -e "$MACHINE/read" ] || { echo >"$MACHINE/read"; echo "HEADLESS-1 off"; exit; }; echo "HEADLESS-1 on"`);
  assert.equal(session.run("display-power", "show").status, 0);
  assert.deepEqual(windows(), { shown: 1, minimized: 0 });
});

test("a warning that wlopm writes beside its listing is not taken for an output: an input on a lit display asks nothing of it", (t) => {
  const session = kioskAccount(t);
  const works = readFileSync(join(session.bin, "wlopm"), "utf8").replace("#!/bin/sh\n", "");
  standIn(session.bin, "wlopm", `echo "a library's warning" >&2\n${works}`);
  assert.deepEqual([session.run("display-power", "on").output, session.asked()], ["", []]);
  assert.equal(session.run("display-power", "off").status, 0);
  assert.equal(session.run("display-power", "on").status, 0);
  assert.equal(session.read("power"), "on");
});

test("of several outputs, one that stays lit is a failure to power the display down, and one that is gone is not", (t) => {
  const several = (outputs: string) => {
    const session = kioskAccount(t);
    standIn(session.bin, "wlopm", `[ $# -eq 0 ] || exit 0\nprintf '${outputs}'`);
    return session.run("display-power", "off").status;
  };
  assert.notEqual(several("HDMI-A-1 off\\nDP-1 on\\n"), 0);
  assert.equal(several("HDMI-A-1 off\\nDP-1 off\\n"), 0);
  // A screen that leaves the connection as it is powered down: nothing is lit.
  assert.equal(several(""), 0);
});

test("the client tries again a power-up and a power-off that labwc did not make, whether wlopm says so or not", async (t) => {
  for (const [kind, command, before] of [["awake", "on", "off"], ["dark", "off", "on"]] as const) {
    for (const [what, refusal] of Object.entries(notMade)) {
      const session = kioskAccount(t);
      const works = readFileSync(join(session.bin, "wlopm"), "utf8");
      writeFileSync(join(session.machine, "power"), before);
      standIn(session.bin, "wlopm", `${listing}\n${refusal}`);
      let now = 10_000;
      const waits: number[] = [];
      const link = idleLink({
        remembered: { read: () => undefined, save() {}, forget() {} },
        backstop: { heard() {}, dark() {}, restart() {}, darkStart() {}, watched: () => true, wokenSince: () => false },
        clock: {
          now: () => now,
          async wait(time) {
            now += time;
            // The sixth try is the first of those made each minute.
            if (waits.push(time) === 5) writeFileSync(join(session.bin, "wlopm"), works);
          },
        },
        async displayPower(asked) {
          const { status, output } = session.run("display-power", asked);
          if (status !== 0) throw new Error(output);
        },
      });
      const posted = Object.assign(Readable.from([Buffer.from(JSON.stringify({ kind }))]), { method: "POST", headers: { origin: "https://192.168.1.20:8443" } });
      await link.answer(posted as unknown as IncomingMessage, { writeHead() {}, end() {} } as unknown as ServerResponse, "https://192.168.1.20:8443");
      await until(`the display being powered ${command} by a wlopm that first ${what}`, () => session.read("power") === command || undefined);
      assert.deepEqual(waits, [2_000, 2_000, 2_000, 2_000, 60_000]);
      link.close();
    }
  }
});

test("a touch that comes while the display is being powered down powers it up again, also when a command of that hangs", async (t) => {
  for (const [minimize, within] of [["0.4", 5_000], ["1000", 12_000]] as const) {
    const session = kioskAccount(t);
    standIn(session.bin, "wlrctl", `echo "wlrctl $*" >>"$MACHINE/asked"; [ "$2" != minimize ] || exec ${realSleep} ${minimize}`);
    const off = session.start("display-power", "off");
    await until("the display being powered down", () => session.asked().includes("wlrctl toplevel minimize") || undefined);
    const touched = Date.now();
    session.run("display-power", "on");
    assert.ok(Date.now() - touched < within, `the wake took ${Date.now() - touched} ms`);
    await off;
    assert.deepEqual([session.read("power"), session.asked().slice(-2)], ["on", ["wlopm --off *", "wlopm --on *"]], `minimizing took ${minimize} s`);
  }
});

test("a display-power that never lets go does not keep a touch from waking the display", async (t) => {
  const session = kioskAccount(t);
  writeFileSync(join(session.machine, "power"), "off");
  const lock = join(session.machine, "runtime", "openskyframe-display-power.lock");
  const holder = spawn("flock", [lock, realSleep, "1000"], { detached: true, stdio: "ignore" });
  t.after(() => { try { process.kill(-holder.pid!, "SIGKILL"); } catch { /* already ended */ } });
  await until("the lock being held", () => existsSync(lock) && spawnSync("flock", ["--nonblock", lock, "true"]).status === 1 || undefined);
  session.run("display-power", "on");
  assert.equal(session.read("power"), "on");
});

test("a swayidle that cannot start, or ends each time, leaves no word that the input is watched; one that runs does", async (t) => {
  const note = (session: ReturnType<typeof kioskAccount>) => /"at":\d+/.exec(session.read("runtime/openskyframe-client/input-watched.json"))?.[0] ?? "";
  const watched = kioskAccount(t);
  watched.startBackstop();
  await until("the input being watched", () => note(watched) || undefined);
  const failing = kioskAccount(t);
  standIn(failing.bin, "swayidle", `echo "swayidle" >>"$MACHINE/asked"; exit 1`);
  const backstop = failing.startBackstop();
  await until("swayidle ending", () => /swayidle ended \(exit status 1\)/.test(backstop.printed()) || undefined);
  assert.equal(note(failing), "");
  // It ends after it has said that nobody touches the display.
  process.kill(Number(watched.read("swayidle")), "SIGKILL");
  await until("the word being taken back", () => note(watched) === "" || undefined);
});

/**
 * Makes the session's wlrctl a stand-in for labwc with the windows given, all shown: minimize minimizes every one, and
 * focus on a minimized window shows one of them again, as wlrctl 0.2.2 activates only the first window it matches. With
 * `stuck`, an activated window stays minimized. Returns how many windows are shown and minimized.
 */
function labwcWindows(session: ReturnType<typeof kioskAccount>, windows: number, stuck = false) {
  writeFileSync(join(session.machine, "shown"), String(windows));
  writeFileSync(join(session.machine, "minimized"), "0");
  standIn(session.bin, "wlrctl", `echo "wlrctl $*" >>"$MACHINE/asked"
shown=$(cat "$MACHINE/shown"); minimized=$(cat "$MACHINE/minimized")
case "$*" in
  "toplevel minimize")
    [ "$shown" -gt 0 ] || exit 1
    echo $((minimized + shown)) >"$MACHINE/minimized"; echo 0 >"$MACHINE/shown" ;;
  "toplevel find state:minimized")
    [ "$minimized" -gt 0 ] || exit 1 ;;
  "toplevel focus state:minimized")
    [ "$minimized" -gt 0 ] || exit 1
    ${stuck ? "exit 0" : `echo $((minimized - 1)) >"$MACHINE/minimized"; echo $((shown + 1)) >"$MACHINE/shown"`} ;;
esac`);
  const read = (name: string) => Number(readFileSync(join(session.machine, name), "utf8"));
  return () => ({ shown: read("shown"), minimized: read("minimized") });
}

test("showing the wall display again after a wake shows every window that blanking hid, not only the first that wlrctl finds, and says how many", (t) => {
  const session = kioskAccount(t);
  const windows = labwcWindows(session, 2);
  assert.equal(session.run("display-power", "off").status, 0);
  assert.deepEqual(windows(), { shown: 0, minimized: 2 });
  assert.equal(session.run("display-power", "on").status, 0);
  const woken = session.run("display-power", "show");
  assert.equal(woken.status, 0, woken.output);
  assert.deepEqual(windows(), { shown: 2, minimized: 0 });
  assert.match(woken.output, /display-power: 2 window\(s\) shown again\./);
});

test("showing the wall display with no window minimized, as after every second without input while the display is on, does nothing and says nothing; with a window that stays minimized when activated, it says so and ends", (t) => {
  const none = kioskAccount(t);
  labwcWindows(none, 1);
  const nothingHidden = none.run("display-power", "show");
  assert.equal(nothingHidden.status, 0, nothingHidden.output);
  assert.equal(nothingHidden.output, "");
  assert.deepEqual(none.asked(), ["wlrctl toplevel find state:minimized"]);
  const stuck = kioskAccount(t);
  labwcWindows(stuck, 1, true);
  assert.equal(stuck.run("display-power", "off").status, 0);
  assert.equal(stuck.run("display-power", "on").status, 0);
  const woken = stuck.run("display-power", "show");
  assert.equal(woken.status, 0, woken.output);
  assert.match(woken.output, /display-power: a window is still minimized after \d+ activations\./);
});

test("the kiosk session leaves the wall display's window listed for the session's own programs, so that blanking can hide it", () => {
  // labwc removes the foreign-toplevel handle, through which display-power's wlrctl finds the window, of every window
  // that a rule gives skipTaskbar="yes".
  const configuration = readFileSync(join(dirname(command), "kiosk", "rc.xml"), "utf8").replace(/<!--[\s\S]*?-->/g, "");
  assert.match(configuration, /<windowRule /);
  assert.doesNotMatch(configuration, /skipTaskbar/i);
});

// The on-screen keyboard over the wall display (#90). labwc 0.8.3 hides its top layer, where squeekboard draws its
// keyboard, on an output whose topmost window is full-screen (desktop_update_top_layer_visibility in labwc's
// src/desktop.c), so the kiosk's window covers the screen as a maximized window instead: the session tells the client
// it runs in the kiosk session, whose Firefox then keeps its --kiosk lockdown inside its window, and labwc maximizes that
// window, which it shrinks to the space the keyboard leaves while the keyboard shows. In the booted session this is
// checked in CI by check-kiosk-in-systemd.sh.
const kioskConfiguration = () => readFileSync(join(dirname(command), "kiosk", "rc.xml"), "utf8").replace(/<!--[\s\S]*?-->/g, "");

test("the kiosk session's labwc takes full screen back from the client's Firefox window as it is first shown, which Firefox with --kiosk asked for as it created the window, and maximizes it", () => {
  const rules = [...kioskConfiguration().matchAll(/<windowRule ([^>]*?)(?:\/>|>([\s\S]*?)<\/windowRule>)/g)];
  const firefox = rules.filter(([, attributes]) => /\bidentifier="firefox-esr"/.test(attributes as string));
  const actions = firefox.flatMap(([, , inner]) => [...(inner ?? "").matchAll(/<action name="(\w+)"\s*\/>/g)].map(([, name]) => name));
  assert.deepEqual(actions, ["ToggleFullscreen", "Maximize"]);
  assert.doesNotMatch(kioskConfiguration(), /fixedPosition="yes"/, "a fixed window is not shrunk to the space the keyboard leaves");
});

test("the kiosk session tells the client it runs in the kiosk session, and starts labwc with the kiosk configuration", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-kiosk-session-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const bin = join(directory, "bin");
  mkdirSync(bin);
  mkdirSync(join(directory, "home"));
  standIn(bin, "labwc", `echo "$OPENSKYFRAME_CLIENT_KIOSK_SESSION $*" >"$MACHINE/labwc"`);
  const run = spawnSync("sh", [join(dirname(command), "kiosk-session"), "--remote-debugging-port=9222"], {
    env: { PATH: `${bin}:${process.env.PATH}`, MACHINE: directory, HOME: join(directory, "home") }, encoding: "utf8", timeout: 30_000,
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(readFileSync(join(directory, "labwc"), "utf8").trim(),
    "1 --config-dir /usr/lib/openskyframe-client/kiosk --startup /usr/lib/openskyframe-client/kiosk-client --remote-debugging-port=9222");
});

test("the kiosk session's on-screen keyboard prints what it reports where labwc's own output goes, the session's journal", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-kiosk-autostart-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const bin = join(directory, "bin");
  mkdirSync(bin);
  standIn(bin, "squeekboard", `echo "squeekboard says"; echo "squeekboard warns" >&2`);
  // labwc runs its autostart file with sh; the idle watcher it also starts is not installed here, and its error is ignored.
  const run = spawnSync("sh", ["-c", `. "$1"; wait`, "sh", join(dirname(command), "kiosk", "autostart")], {
    env: { PATH: `${bin}:${process.env.PATH}` }, encoding: "utf8", timeout: 30_000,
  });
  assert.match(run.stdout, /^squeekboard says$/m);
  assert.match(run.stderr, /^squeekboard warns$/m);
});

test("the kiosk session's labwc configuration files are XML that labwc can read: no comment holds two hyphens in a row", () => {
  // labwc reads none of a configuration file that is not well-formed XML, and runs with none of the session's
  // keybinds and window rules: an rc.xml comment naming Firefox's --kiosk option did that (#90).
  for (const file of ["rc.xml", "menu.xml"]) {
    const text = readFileSync(join(dirname(command), "kiosk", file), "utf8");
    for (const [, body] of text.matchAll(/<!--([\s\S]*?)-->/g)) {
      assert.doesNotMatch(body as string, /--|-$/, `${file} has a comment holding "--" or ending in "-"`);
    }
    assert.equal(text.match(/<!--/g)?.length ?? 0, text.match(/-->/g)?.length ?? 0, `${file} has a comment that is not closed`);
  }
});

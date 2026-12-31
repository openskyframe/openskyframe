// The kiosk session's client loop (packaging/client/kiosk-client) and a client that shows no window (#421): Firefox
// was seen to run with no window listed by labwc, which left the wall display blank. The loop is run by `sh` as labwc
// runs it, under a stand-in compositor, against a stand-in client, a stand-in wlrctl that lists the windows the test
// says there are, and a stand-in sleep that notes the seconds asked for and returns at once, so that a test reads the
// seconds that passed from its notes. That a killed client is started again, and that the loop ends with its
// compositor, is in test/kiosk-autostart.test.ts. The real session is checked in CI by check-kiosk-in-systemd.sh.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { silentRestarts } from "../src/client/idle-session.ts";
import { removeMachine } from "./stand-in-machine.ts";

const clientLoop = join(dirname(dirname(fileURLToPath(import.meta.url))), "packaging", "client", "kiosk-client");
const realSleep = spawnSync("sh", ["-c", "command -v sleep"], { encoding: "utf8" }).stdout.trim();
const realTimeout = spawnSync("sh", ["-c", "command -v timeout"], { encoding: "utf8" }).stdout.trim();
const realSetsid = spawnSync("sh", ["-c", "command -v setsid"], { encoding: "utf8" }).stdout.trim();
const pause = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
const wallWindow = "firefox-esr: Family calendar · OpenSkyframe — Mozilla Firefox";

interface Session {
  /** What the client numbered as the shell variable $start does once it runs, before it waits to be ended. */
  client?: string;
  /** What a client does when it is asked to end. */
  asked?: string;
  /** What wlrctl does when it is asked for the list of windows. */
  list?: string;
  /** What setsid does, which the loop starts each client and its guard with. */
  setsid?: string;
  /** How many real seconds the loop's limit on wlrctl lasts. */
  listLimit?: number;
}

/** Starts the client loop in a stand-in kiosk session. */
function kioskSession(t: TestContext, { client = "", asked = "exit 0", list = `cat "$MACHINE/windows"`, listLimit = 10, setsid = `exec ${realSetsid} "$@"` }: Session) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-kiosk-window-"));
  const bin = join(directory, "bin");
  mkdirSync(bin);
  const standIn = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  writeFileSync(join(directory, "windows"), "");
  writeFileSync(join(directory, "notes"), "");
  // A client's windows go with it, as labwc drops those of a program that ended. A client runs in a process session of its
  // own, which nothing ends when the test itself is stopped midway, so it ends by itself once the test's process is gone.
  standIn("openskyframe-client", `: >"$MACHINE/windows"
start=$(($(grep -c '^client' "$MACHINE/notes") + 1))
trap 'echo "asked to end" >>"$MACHINE/notes"; ${asked}' TERM
echo "client $$" >>"$MACHINE/notes"
${client}
while kill -0 ${process.pid} 2>/dev/null; do ${realSleep} 0.05; done`);
  // The seconds here pass a thousand times faster than a client starts, so the list is given once the client last started
  // runs: no second is counted before it.
  standIn("wlrctl", `[ "$*" = "toplevel list" ] || { echo "The stand-in wlrctl was asked: $*" >&2; exit 1; }
until grep -E '^(client|asked|killed)' "$MACHINE/notes" | tail -n 1 | grep -q '^client'; do ${realSleep} 0.01; done
echo listed >>"$MACHINE/notes"
${list}`);
  // The loop waits 1 second at a time only for a client it has asked to end, which needs some real time to do so.
  // The guard beside each client sleeps too, and its seconds are not the loop's.
  standIn("sleep", `grep -q kiosk-client-guard "/proc/$PPID/cmdline" && exec ${realSleep} 0.05
echo "sleep $1" >>"$MACHINE/notes"
[ "$1" = 1 ] && exec ${realSleep} 0.1
exec ${realSleep} 0.002`);
  standIn("setsid", setsid);
  // The limit the loop puts on the time wlrctl may take, in the real seconds the test gives for it.
  standIn("timeout", `shift; exec ${realTimeout} ${listLimit} "$@"`);
  // Reads what is never written, and so ends with the test's process, however that ends; the loop ends with it.
  const compositor = spawn("cat", { stdio: ["pipe", "ignore", "ignore"] });
  const loop = spawn("sh", [clientLoop], {
    env: { PATH: `${bin}:${process.env.PATH}`, MACHINE: directory, XDG_RUNTIME_DIR: directory, LABWC_PID: String(compositor.pid) }, detached: true, stdio: ["ignore", "pipe", "pipe"],
  });
  let journal = "";
  for (const output of [loop.stdout, loop.stderr]) output.on("data", (written) => { journal += String(written); });
  const notes = () => readFileSync(join(directory, "notes"), "utf8").trim().split("\n");
  /** The process numbers of the clients started so far, and the seconds slept between one start and the next. */
  const starts = () => {
    const clients: number[] = [];
    const between: number[] = [];
    for (const note of notes()) {
      const [what, number] = note.split(" ");
      if (what === "client") {
        clients.push(Number(number));
        between.push(0);
      } else if (what === "sleep" && between.length > 0) between[between.length - 1] = between.at(-1)! + Number(number);
    }
    return { clients, between };
  };
  t.after(async () => {
    compositor.kill("SIGKILL");
    await removeMachine(directory);
  });
  return {
    notes, starts,
    /** What the clients of this session know of a Firefox that hung. */
    restarts: silentRestarts(directory),
    /** Kills the client last started, whose window was seen: no window is listed again before the next client runs. */
    killClient: () => {
      appendFileSync(join(directory, "notes"), "killed\n");
      process.kill(starts().clients.at(-1)!, "SIGKILL");
    },
    /** What a client of the test waits for. */
    go: () => writeFileSync(join(directory, "go"), ""),
    endCompositor: () => compositor.kill("SIGKILL"),
    ended: () => loop.exitCode !== null || loop.signalCode !== null,
    /** The loop's own lines: bash, where it is sh, also reports a client that was killed. */
    journal: () => journal.split("\n").filter((line) => line.startsWith("kiosk-client: ")),
    windows: (listed: string) => writeFileSync(join(directory, "windows"), listed),
    async until(what: string, reached: () => boolean, seconds = 15) {
      for (const deadline = Date.now() + seconds * 1_000; !reached(); await pause(20)) {
        if (Date.now() > deadline) assert.fail(`${what} did not happen within ${seconds} seconds; the journal has: ${journal}`);
      }
    },
  };
}

function runs(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const opensWindow = `echo "${wallWindow}" >"$MACHINE/windows"`;

test("a client of the kiosk session that shows no window within 60 seconds is asked to end and started again, the journal says so, and the next client's window ends the matter", async (t) => {
  const session = kioskSession(t, { client: `[ "$start" = 1 ] || ${opensWindow}` });
  await session.until("the window of the next client being noted", () => session.journal().length >= 2);
  const { clients, between } = session.starts();
  assert.equal(clients.length, 2);
  // The client is given up to 10 seconds to end, and the loop waits 2 seconds before it starts one again.
  assert.ok(between[0]! >= 60 && between[0]! <= 72, `Expected the next client 60 to 72 seconds after the first, not ${between[0]}`);
  assert.ok(session.notes().includes("asked to end"), "the client was not asked to end, so its Firefox could not save its profile");
  assert.deepEqual(session.journal(), [
    "kiosk-client: labwc listed no window for 60 seconds after the client was started, so the client is ended and started again (starts without a window in a row: 1; the next one is given 120 seconds).",
    "kiosk-client: the client shows a window again (starts without a window before it: 1).",
  ]);
  await pause(300);
  assert.equal(session.starts().clients.length, 2, "the client was started again with its window shown");
});

test("a client that never shows a window is started again after 60 seconds, then 120, 240, and every 480 seconds from then on, each written to the journal", async (t) => {
  const session = kioskSession(t, {});
  await session.until("the sixth client starting", () => session.starts().clients.length >= 6, 60);
  const { between } = session.starts();
  for (const [index, seconds] of [60, 120, 240, 480, 480].entries()) {
    assert.ok(between[index]! >= seconds && between[index]! <= seconds + 12, `Expected client ${index + 2} about ${seconds} seconds after the one before it, not ${between[index]}`);
  }
  assert.deepEqual(session.journal().slice(0, 5).map((line) => /for (\d+) seconds.*in a row: (\d+); the next one is given (\d+) seconds/.exec(line)?.slice(1).map(Number)),
    [[60, 1, 120], [120, 2, 240], [240, 3, 480], [480, 4, 480], [480, 5, 480]]);
});

test("a client whose window appears late but within the 60 seconds is left running, and so is one whose window labwc no longer lists later", async (t) => {
  const session = kioskSession(t, { list: `[ "$(grep -c '^sleep' "$MACHINE/notes")" -lt 25 ] || echo "${wallWindow}"` });
  await session.until("the window being listed", () => session.starts().between[0]! >= 50);
  await pause(300);
  const asked = session.notes().length;
  session.windows("");
  await pause(300);
  assert.equal(session.starts().clients.length, 1);
  assert.equal(session.notes().length, asked, "labwc was asked for its windows after the client had shown one");
  assert.deepEqual(session.journal(), []);
});

test("a client that hangs once it has shown its window is left running: nothing starts it again", async (t) => {
  const session = kioskSession(t, { client: opensWindow });
  await session.until("the windows being listed", () => session.notes().includes("listed"));
  await pause(300);
  const client = session.starts().clients[0]!;
  process.kill(client, "SIGSTOP");
  await pause(500);
  assert.deepEqual([session.starts().clients, runs(client), session.journal()], [[client], true, []]);
});

test("a window that is minimized, as blanking the display leaves it, is not taken for a missing one, even when it was never seen shown", async (t) => {
  // wlrctl lists a minimized window as any other, and is not asked for the state of one: the stand-in refuses that.
  const session = kioskSession(t, { client: opensWindow });
  await session.until("the windows being listed", () => session.notes().includes("listed"));
  await pause(500);
  assert.equal(session.starts().clients.length, 1);
  assert.ok(!session.notes().includes("asked to end"));
  assert.deepEqual(session.journal(), []);
});

test("while labwc's windows cannot be listed, no client is ended for having none, and the journal says so once for each client", async (t) => {
  const session = kioskSession(t, { list: "echo 'no display' >&2; exit 134" });
  await session.until("more than 120 seconds passing", () => session.starts().between[0]! > 120);
  assert.equal(session.starts().clients.length, 1);
  assert.deepEqual(session.journal(), [
    "kiosk-client: labwc's windows could not be listed, so whether the client shows one is not known; it is left running.",
  ]);
});

test("a client without a window that does not end when asked is killed 10 seconds later, before the next one starts", async (t) => {
  const session = kioskSession(t, { asked: ":" });
  await session.until("the next client starting", () => session.starts().clients.length >= 2);
  const { clients, between } = session.starts();
  assert.ok(between[0]! >= 70 && between[0]! <= 76, `Expected the next client 70 to 76 seconds after the first, not ${between[0]}`);
  assert.throws(() => process.kill(clients[0]!, 0), "the client that did not end still runs beside the next one");
});

test("a client that exits by itself before it shows a window is started again without that wait, and is not counted as one without a window", async (t) => {
  const session = kioskSession(t, { client: `[ "$start" -gt 2 ] || exit 1` });
  await session.until("the third client having no window for 60 seconds", () => session.journal().length >= 1);
  assert.ok(session.starts().between.slice(0, 2).every((seconds) => seconds < 60), `Expected both started again at once: ${session.starts().between.join(", ")}`);
  assert.match(session.journal()[0]!, /for 60 seconds.*in a row: 1;/);
});

test("once a client has shown its window, the next one without a window is given 60 seconds again, however long the ones before were given", async (t) => {
  const session = kioskSession(t, { client: `[ "$start" != 3 ] || ${opensWindow}` });
  await session.until("the third client's window being noted", () => session.journal().length >= 3);
  session.killClient();
  await session.until("the client after it having no window", () => session.journal().length >= 4);
  assert.match(session.journal()[2]!, /shows a window again \(starts without a window before it: 2\)/);
  assert.match(session.journal()[3]!, /for 60 seconds.*in a row: 1; the next one is given 120 seconds/);
});

test("a list of windows that is never answered does not hold the loop: it is given up, and the client is left running", async (t) => {
  const session = kioskSession(t, { list: `exec ${realSleep} 1000`, listLimit: 0.5 });
  await session.until("the list being asked for again", () => session.notes().filter((note) => note === "listed").length >= 2);
  assert.equal(session.starts().clients.length, 1);
  assert.match(session.journal()[0]!, /could not be listed/);
});

for (const [when, client] of [["before its client has shown a window", ""], ["after its client has shown a window", opensWindow]] as const) {
  test(`when the session's compositor ends ${when}, a client that outlives it is ended, so that it does not keep the port and the profile from the next session's client`, async (t) => {
    const session = kioskSession(t, { client, asked: ":" });
    await session.until("the windows being listed", () => session.notes().includes("listed"));
    await pause(200);
    session.endCompositor();
    await session.until("the loop ending", session.ended);
    const { clients } = session.starts();
    assert.equal(clients.length, 1, "a client was started after the compositor had ended");
    assert.ok(session.notes().includes("asked to end"), "the client was killed without being asked to end");
    assert.equal(runs(clients[0]!), false, "the client still runs after its session has ended");
  });
}

test("the guard of a client that has ended is waited for, so that no guard is left beside the next client, or after the loop", async (t) => {
  // The guard, the only one of the two that setsid starts sh for, here takes a while to end, whether it is asked to or finds its client gone.
  const session = kioskSession(t, {
    // The first client exits once its guard is ready to be asked.
    client: `[ "$start" -gt 1 ] || { until grep -q "guard ready" "$MACHINE/notes"; do ${realSleep} 0.01; done; exit 1; }; ${opensWindow}`,
    setsid: `[ "$1" = sh ] || exec ${realSetsid} "$@"
exec ${realSetsid} sh -c 'end() { trap "" TERM; ${realSleep} 0.5; echo guard ended >>"$MACHINE/notes"; exit; }
trap end TERM; echo guard ready >>"$MACHINE/notes"; "$@" & wait; end' kiosk-client-guard "$@"`,
  });
  await session.until("the second client and its guard running", () => session.starts().clients.length === 2 && session.notes().filter((note) => note === "guard ready").length === 2);
  const beforeSecond = session.notes().slice(0, session.notes().findLastIndex((note) => note.startsWith("client ")));
  assert.ok(beforeSecond.includes("guard ended"), `the second client was started beside the first one's guard: ${session.notes().join(", ")}`);
  process.kill(session.starts().clients[1]!, "SIGKILL");
  session.endCompositor();
  await session.until("the loop ending", session.ended);
  assert.equal(session.notes().filter((note) => note === "guard ended").length, session.starts().clients.length, "a guard outlived the loop");
});

test("the kiosk session has its Firefox never offer Troubleshoot Mode, whose window would stand in the wall display's place after several starts that were ended before they finished", (t) => {
  const home = mkdtempSync(join(tmpdir(), "openskyframe-kiosk-session-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, "labwc"), `#!/bin/sh\necho "MOZ_DISABLE_AUTO_SAFE_MODE=$MOZ_DISABLE_AUTO_SAFE_MODE"\n`);
  chmodSync(join(home, "labwc"), 0o755);
  const run = spawnSync("sh", [join(dirname(clientLoop), "kiosk-session")], { env: { PATH: `${home}:${process.env.PATH}`, HOME: home }, encoding: "utf8", timeout: 30_000 });
  assert.equal(run.stdout, "MOZ_DISABLE_AUTO_SAFE_MODE=1\n", run.stderr);
});

test("a start after a Firefox that hung stays one until a client has shown its window, also when the first shows none and is ended for that, or ends by itself (#512)", async (t) => {
  // The third client shows its window, once it is told to.
  const session = kioskSession(t, { client: `[ "$start" != 1 ] || { ${realSleep} 0.2; exit 0; }
[ "$start" != 3 ] || { until [ -e "$MACHINE/go" ]; do ${realSleep} 0.01; done; ${opensWindow}; }` });
  session.restarts.save({ at: 1, inRow: 1 });
  await session.until("the third client starting", () => session.starts().clients.length === 3);
  assert.equal(session.restarts.afterHang(), true);
  session.go();
  await session.until("its window being noted", () => session.journal().some((line) => line.includes("shows a window again")));
  await session.until("the hang being over", () => !session.restarts.afterHang());
  session.restarts.save({ at: 2, inRow: 2 });
  assert.equal(session.restarts.afterHang(), true, "the window of the client that hung counted as the next one's");
});

test("a restart for silence that cannot be noted leaves what is known of the last window as it is: the next start is an ordinary one, though an older restart is noted (#512)", (t) => {
  const runtime = mkdtempSync(join(tmpdir(), "openskyframe-restarts-"));
  t.after(() => rmSync(runtime, { recursive: true, force: true }));
  const directory = join(runtime, "openskyframe-client");
  const restarts = silentRestarts(runtime);
  restarts.save({ at: 1, inRow: 1 });
  writeFileSync(join(directory, "window-shown"), "");
  // The note cannot be written here, though files can be removed, as on a disk that is full.
  mkdirSync(join(directory, `silent-restarts.json.${"0".repeat(16)}.partial`));
  assert.throws(() => restarts.save({ at: 2, inRow: 2 }));
  assert.deepEqual(restarts.read(), { at: 1, inRow: 1 });
  assert.equal(restarts.afterHang(), false);
});

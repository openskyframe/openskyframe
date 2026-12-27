// The soak test's kiosk adapter (#400), with a stand-in for the kiosk session: its display's power as wlopm reports
// it, its idle watcher, which blanks the display once the idle time passes with no input and wakes it on the next
// input, and the wall display's page, which records the presses it receives. The adapter against the kiosk session
// itself is run in CI's kiosk soak job (test/client-package/check-kiosk-in-systemd.sh --soak), never on a developer's
// machine.
import assert from "node:assert/strict";
import { test } from "node:test";
import { blankAndWake, kioskShell, rebootingMachine, type KioskDisplay } from "./soak-kiosk.ts";

/** A clock whose pauses pass at once, moving its time on. */
function steppedClock() {
  let time = 0;
  return { now: () => time, async pause(milliseconds: number) { time += milliseconds; } };
}

/**
 * A kiosk session whose idle watcher powers the display down `idle` seconds after the last input, and up on the next
 * input, showing its window again once that input is over. `wakes: false` stands for a display that stays dark; a
 * touch that `reaches` the page is recorded there, as one made with a window shown.
 */
function kioskSession(clock: ReturnType<typeof steppedClock>, { idle = 60, watcher = true, blanks = true, blanksEarly = false, wakes = true, reaches = false, staysShown = false } = {}) {
  let lastInput = clock.now();
  let off = false;
  let hidden = false;
  let held = false;
  const presses: string[] = [];
  const said: string[] = [];
  const settle = () => {
    if (blanks && watcher && !off && !held && clock.now() - lastInput >= (blanksEarly ? idle / 2 : idle) * 1000) {
      off = true;
      hidden = !staysShown;
    }
  };
  const display: KioskDisplay = {
    async idleSeconds() { return watcher ? idle : undefined; },
    async power() { settle(); return off ? "off" : "on"; },
    async windowHidden() { settle(); return hidden; },
    async pointAt(control) { said.push(`point at ${control}`); lastInput = clock.now(); if (off && wakes && !held) { off = false; hidden = false; } },
    async recordPresses() { said.push("record presses"); presses.length = 0; return async () => [...presses]; },
    async touch() {
      said.push(`touch with the display ${off ? "off" : "on"}`);
      lastInput = clock.now();
      if (reaches || !hidden) presses.push("pointerdown", "click");
      if (off && wakes && !held) { off = false; hidden = false; }
    },
    async holdIdleWatcher(hold) { said.push(hold ? "hold the idle watcher" : "let the idle watcher go on"); held = hold; },
  };
  return { display, said, isOff: () => off };
}

test("a blank and wake waits for the session's own idle watcher to power the display down, changes events while it is dark for the time the schedule gives, wakes it with a touch over Add event that reaches no page, and says what wlopm reported", async () => {
  const clock = steppedClock();
  const session = kioskSession(clock);
  const happened: string[] = [];
  const cause = blankAndWake(session.display, { clock });
  const saw = await cause({
    lasts: 7_000,
    async during() { happened.push(`changed with the display ${session.isOff() ? "off" : "on"} at ${clock.now() / 1000} s`); },
  });
  assert.equal(saw, 'wlopm reported the display powered down 60 s after the last input, and powered up by a simulated touch over "Add event" that reached no page');
  assert.deepEqual(happened, ["changed with the display off at 60 s"]);
  assert.deepEqual(session.said, ["point at Add event", "record presses", "touch with the display off"]);
  assert.ok(clock.now() >= 67_000, `Expected the display to be left dark for the 7 s the schedule gives, the touch coming at ${clock.now() / 1000} s`);
});

test("a blank and wake fails, saying why, when the kiosk session cannot blank the display or does not blank it through its idle path", async () => {
  const during = async () => undefined;
  const fails = async (options: Parameters<typeof kioskSession>[1], message: RegExp) => {
    const clock = steppedClock();
    await assert.rejects(blankAndWake(kioskSession(clock, options).display, { clock })({ lasts: 5_000, during }), message);
  };
  await fails({ watcher: false }, /^Error: the kiosk session runs no idle watcher, so it never blanks the display: its idle time is 0$/);
  await fails({ blanksEarly: true }, /^Error: wlopm reported the display powered down 30 s after the last input, before the idle time of 60 s$/);
  await fails({ staysShown: true }, /^Error: the wall display's window is still shown on the blank display$/);
  await fails({ blanks: false }, /^Error: wlopm did not report the display powered down within 120 s of the last input$/);
});

test("a blank and wake fails when the display does not wake on the touch, and when the waking touch reaches the page", async () => {
  const during = async () => undefined;
  let clock = steppedClock();
  await assert.rejects(blankAndWake(kioskSession(clock, { wakes: false }).display, { clock })({ lasts: 5_000, during }),
    /^Error: the display was not reported powered up by wlopm within 15 s of the waking touch$/);
  clock = steppedClock();
  await assert.rejects(blankAndWake(kioskSession(clock, { reaches: true }).display, { clock })({ lasts: 5_000, during }),
    /^Error: the waking touch reached the wall display's page: it received pointerdown, click$/);
});

test("kept from waking, a blank and wake holds the idle watcher before the touch, fails naming the display that did not wake, and lets the idle watcher go on after", async () => {
  const clock = steppedClock();
  const session = kioskSession(clock);
  await assert.rejects(blankAndWake(session.display, { clock, keptFromWaking: true })({ lasts: 5_000, during: async () => undefined }),
    /^Error: the display was not reported powered up by wlopm within 15 s of the waking touch$/);
  assert.deepEqual(session.said, ["point at Add event", "record presses", "hold the idle watcher", "touch with the display off", "let the idle watcher go on"]);
});

/** A stand-in for the command that reaches the wall display's machine: it records what it was given, and answers. */
function recordingRunner(answer: (input: string) => string = () => "") {
  const ran: { program: string; args: string[]; input: string }[] = [];
  return {
    ran,
    async run(program: string, args: string[], input: string) {
      ran.push({ program, args, input });
      return answer(input);
    },
  };
}

test("the kiosk adapter runs each command through the command that reaches the wall display's machine, as a script on its standard input, so that a command over ssh keeps each argument whole", async () => {
  const runner = recordingRunner(() => "printed\n");
  const shell = kioskShell(["ssh", "root@wall-display"], { run: runner.run });
  assert.equal(await shell.asRoot(["systemctl", "is-active", "openskyframe-client-kiosk.service"]), "printed\n");
  await shell.inSession(["wlrctl", "toplevel", "close", "title:It's the wall · OpenSkyframe"]);
  assert.deepEqual(runner.ran.map(({ program, args }) => [program, ...args]), [["ssh", "root@wall-display", "sh", "-s"], ["ssh", "root@wall-display", "sh", "-s"]]);
  assert.equal(runner.ran[0].input, "exec 'systemctl' 'is-active' 'openskyframe-client-kiosk.service'\n");
  const session = runner.ran[1].input;
  assert.match(session, /^uid=\$\(id -u 'openskyframe-kiosk'\) \|\| exit 1$/m);
  assert.match(session, /^export XDG_RUNTIME_DIR="\/run\/user\/\$uid"$/m);
  assert.match(session, /^export WAYLAND_DISPLAY$/m);
  assert.match(session, /^exec runuser -u 'openskyframe-kiosk' -- 'wlrctl' 'toplevel' 'close' 'title:It'\\''s the wall · OpenSkyframe'\n$/m);
});

test("the client machine restart reboots the wall display's machine through the command that reaches it, and waits for the kiosk session to run again", async () => {
  const states = ["inactive\n", "activating\n", "active\n"];
  const runner = recordingRunner((input) => input.includes("is-active") ? states.shift() ?? "active\n" : "");
  const clock = steppedClock();
  const machine = rebootingMachine(kioskShell(["ssh", "root@wall-display"], { run: runner.run }), { clock });
  await machine.reboot();
  assert.ok(clock.now() >= 20_000, "Expected the machine to be given time to go down");
  await machine.sessionBack();
  assert.deepEqual(runner.ran.map(({ input }) => input.trim()), [
    "exec 'systemctl' 'reboot'",
    "exec 'systemctl' 'is-active' 'openskyframe-client-kiosk.service'",
    "exec 'systemctl' 'is-active' 'openskyframe-client-kiosk.service'",
    "exec 'systemctl' 'is-active' 'openskyframe-client-kiosk.service'",
  ]);
});

test("the client machine restart fails, naming the kiosk session, when it does not run again within 10 minutes", async () => {
  const runner = recordingRunner((input) => input.includes("is-active") ? "inactive\n" : "");
  const clock = steppedClock();
  const machine = rebootingMachine(kioskShell(["ssh", "root@wall-display"], { run: runner.run }), { clock });
  await assert.rejects(machine.sessionBack(), /^Error: openskyframe-client-kiosk\.service was not active 10 minutes after the wall display's machine was restarted$/);
});

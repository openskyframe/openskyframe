// What the CI check of a Firefox that hangs says of the night in which it is started again (test/client-package/hang-night.ts),
// against a kiosk session that is played back here on a clock of the test's. The lines of the session are those of CI job
// 164221770548, where the first client behind the display without power had no window and the second had one (#421), with
// another server's address. The check itself runs only in CI (check-kiosk-in-systemd.sh).
import assert from "node:assert/strict";
import { test } from "node:test";
import { missingWindows, nightAfterHang, watchedDark } from "./client-package/hang-night.ts";

const starts = ["OpenSkyframe client 0.1.0-dev: opening the wall display at https://192.168.1.20:8443.", "openskyframe-client: Firefox is started again behind a display without power, which stays off.", "WebDriver BiDi listening on ws://127.0.0.1:9222"];
const noOutput = "00:19:18.634 [ERROR] [../src/view.c:525] invalid output set for view";
const heard = "display-power: the display is blanked.";
const noWindow = "display-power: no window was minimized.";
const ends = (seconds: number, inRow: number) => `kiosk-client: labwc listed no window for ${seconds} seconds after the client was started, so the client is ended and started again (starts without a window in a row: ${inRow}; the next one is given ${seconds * 2} seconds).`;
const without = (seconds = 60, inRow = 1) => [...starts, noOutput, noOutput, heard, noWindow, ends(seconds, inRow), "Exiting due to channel error."];
const shown = [...starts, noOutput, noOutput, noOutput, heard, "kiosk-client: the client shows a window again (starts without a window before it: 1).", "kiosk-window: the wall display's window was maximized."];

/** A clock that goes on to the next time anyone waits for, once nobody has anything left to do. */
function testClock() {
  let time = 0;
  const waiting: { at: number; go: () => void }[] = [];
  return {
    now: () => time,
    pause: (milliseconds: number) => new Promise<void>((go) => { waiting.push({ at: time + milliseconds, go }); }),
    async runUntil(over: Promise<unknown>) {
      let ended = false;
      void over.then(() => { ended = true; }, () => { ended = true; });
      for (;;) {
        await new Promise((resolve) => { setImmediate(resolve); });
        if (ended) return;
        const next = waiting.sort((a, b) => a.at - b.at).shift();
        assert.ok(next, "the night goes on with nobody waiting");
        time = next.at;
        next.go();
      }
    },
  };
}

interface Night {
  /** The second from the start of Firefox at which kiosk-client notes a window, if ever, and the session's lines. */
  window?: number;
  lines: string[];
  /** The second at which the night ends. */
  nightEnds?: number;
  /** Whether the display has power at a second from that start, which fails when that cannot be read. */
  powered?: (second: number) => boolean;
  calendar?: boolean;
  inSight?: boolean;
}

/** Plays the night to its end, and resolves with what the check printed by itself and how it failed, if it did. */
async function checked({ window = Infinity, lines, nightEnds = 300, powered = (second) => second >= nightEnds, calendar = true, inSight = true }: Night) {
  const clock = testClock();
  const second = () => clock.now() / 1_000;
  const printed: string[] = [];
  const displayPower = async () => powered(second()) ? "on" as const : "off" as const;
  const over = nightAfterHang({
    clock, started: 0, nightEnds: nightEnds * 1_000, dark: watchedDark(clock, displayPower, (nightEnds - 2) * 1_000), displayPower,
    windowNoted: async () => second() >= window,
    windowInSight: async () => inSight,
    async showsLiveCalendar() { if (!calendar) throw new Error("the kiosk showing the live calendar did not happen within 30 seconds"); },
    lines: async () => lines, report: () => undefined, print: (line) => { printed.push(line); },
  }).then(() => undefined, (error: Error) => error.message);
  await clock.runUntil(over);
  return { printed, failed: await over };
}

test("a Firefox started again in the night whose window is listed at once passes with no warning", async () => {
  assert.deepEqual(await checked({ window: 2, lines: shown }), { printed: [], failed: undefined });
});

test("one with no window, as in CI job 164221770548, passes once the session has started one that has it, with a warning on the run that names #421", async () => {
  const warning = `::warning title=The kiosk's client showed no window::Behind the display without power, the kiosk session started its client again 1 time(s) because Firefox ran with no window, which the check had not caused (#421).`;
  assert.deepEqual(await checked({ window: 65, lines: [...without(), ...shown] }), { printed: [warning], failed: undefined });
  // A client that does not end as asked is killed after 10 seconds, and the next may need some to show its window.
  assert.deepEqual(await checked({ window: 88, lines: [...without(), ...shown] }), { printed: [warning], failed: undefined });
});

test("a night in which no start shows a window fails, and so does one in which only the third does", async () => {
  for (const night of [{ lines: [...without(), ...without(120, 2)] }, { window: 186, lines: [...without(), ...without(120, 2), ...shown] }]) {
    const { printed, failed } = await checked(night);
    assert.match(failed!, /^labwc listing the window .* while the display has no power did not happen within 90 seconds$/);
    assert.deepEqual(printed, []);
  }
});

test("a client without a window of which kiosk-client says nothing fails, though a later one has it", async () => {
  const firstShown = shown.filter((line) => !line.includes("shows a window again"));
  // Firefox ends at each start, and kiosk-client starts the client again 2 seconds later.
  const crashes = (times: number) => Array.from({ length: times }, () => starts).flat();
  const crashing = (night: { window: number; lines: string[] }) => checked(night).then(({ failed }) => failed!);
  assert.match(await crashing({ window: 70, lines: [...crashes(20), ...firstShown] }), /20 client\(s\) ended by themselves before one showed a window/);
  assert.match(await crashing({ window: 200, lines: [...crashes(60), ...firstShown] }), /did not happen within 90 seconds/);
  assert.match(await crashing({ window: 80, lines: [...without(), ...crashes(1), ...shown] }), /1 client\(s\) ended by themselves/);
  // While the windows cannot be listed, kiosk-client counts no seconds and ends nothing.
  const unlisted = [...starts, "kiosk-client: labwc's windows could not be listed, so whether the client shows one is not known; it is left running.", heard];
  assert.match(await crashing({ window: 80, lines: unlisted }), /only after 80 seconds, and the session does not say that a client had none/);
  assert.match(await crashing({ window: 200, lines: unlisted }), /did not happen within 90 seconds/);
});

test("a window that is there only once the night is over fails, as it shows nothing of a display without power", async () => {
  assert.match((await checked({ window: 70, nightEnds: 66, lines: [...without(), ...shown] })).failed!, /only once the night was over/);
});

test("a night in which the display's power could not be read for more than 30 seconds fails, and one with a short gap does not", async () => {
  const unread = (from: number, to: number) => checked({ window: 2, lines: shown, powered(second) {
    if (second >= from && second < to) throw new Error("no answer");
    return second >= 300;
  } });
  assert.match((await unread(100, 140)).failed!, /could not be read for 4\d seconds of the night hours.*\(no answer\)/);
  assert.match((await unread(260, 299)).failed!, /could not be read for/);
  assert.equal((await unread(100, 120)).failed, undefined);
});

test("a display that is lit in the night fails, also for a moment and after a window was missing", async () => {
  const lit = { window: 65, lines: [...without(), ...shown] };
  assert.match((await checked({ ...lit, powered: (second) => second >= 300 || (second >= 62 && second < 65) })).failed!, /powered up in the night hours/);
  assert.match((await checked({ ...lit, powered: (second) => second >= 290 })).failed!, /powered up in the night hours/);
});

test("a morning without the calendar fails: with the display dark, another page shown, or the calendar's window missing or minimized", async () => {
  const recovered = { window: 65, lines: [...without(), ...shown] };
  assert.match((await checked({ ...recovered, powered: () => false })).failed!, /powered up as the night hours end did not happen within 60 seconds/);
  assert.match((await checked({ ...recovered, calendar: false })).failed!, /showing the live calendar did not happen/);
  assert.match((await checked({ ...recovered, inSight: false })).failed!, /window being in sight after the night hours did not happen within 30 seconds/);
});

test("a missing window for which the session's lines tell another reason than #421's fails, though the session recovered", async () => {
  const fails = async (lines: string[]) => (await checked({ window: 65, lines: [...lines, ...shown] })).failed;
  assert.match((await fails([...starts, "*** You are running in headless mode.", heard, noWindow, ends(60, 1)]))!, /Firefox was started headless$/);
  assert.match((await fails([...starts, noOutput, ends(60, 1)]))!, /its page was not heard/);
  assert.match((await fails([...starts, "kiosk-client: labwc's windows could not be listed, so whether the client shows one is not known; it is left running.", heard, noWindow, ends(60, 1)]))!, /windows could not be listed$/);
  // Each client is judged by its own lines.
  assert.deepEqual(missingWindows([...without(), ...starts, noOutput, ends(120, 2), ...shown]).count, 2);
  assert.match((await fails([...without(), ...starts, noOutput, ends(120, 2)]))!, /tells: its page was not heard while [^;]*$/);
});

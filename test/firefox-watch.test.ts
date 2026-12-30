// When the packaged client takes the kiosk's Firefox to hang (#512, ADR-0017), told by what its pages say and by a clock
// of the test's. What the pages say is in signs-of-life.test.ts, and how Firefox is ended in packaged-client.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { firefoxWatch, looksEvery, type SilentRestart } from "../src/client/firefox-watch.ts";

const minute = 60_000;

/** A session's Firefox, watched by one client after another. */
function session() {
  let now = 40 * minute;
  let kept: SilentRestart | undefined;
  let full = false;
  const lines: string[] = [];
  const start = () => firefoxWatch({ now: () => now, restarts: { read: () => kept, save: (restart) => { if (full) throw Object.assign(new Error("ENOSPC: no space left on device, open '/run/user/1000/openskyframe-client/silent-restarts.json'"), { code: "ENOSPC" }); kept = restart; } }, report: (line) => { lines.push(line); } });
  let watch = start();
  /** Each page has an id of its own, and says it with each word. */
  let opened = 0;
  let page = "page-0";
  const kiosk = {
    lines,
    /** Whether nothing can be noted from here on. */
    full(now: boolean) { full = now; },
    /** The page that shows says that it is alive. */
    alive: () => watch.alive(page),
    /** The page that shows leaves, and says so. */
    left: () => watch.left(page),
    /** Another page of the wall display shows, and says that it is alive. Returns its id. */
    opens() { page = `page-${opened += 1}`; watch.alive(page); return page; },
    /** A word of the page given arrives now, whichever shows. */
    lateAlive: (of: string) => watch.alive(of),
    lateLeft: (of: string) => watch.left(of),
    /** Firefox asks for the client's start page or its setup screen. */
    clientsPage: () => watch.left(),
    /** The kiosk session starts a client again. */
    startAgain() { now += 5_000; watch = start(); },
    /** Time in which the client does not look, as while the computer sleeps. */
    sleep(time: number) { now += time; },
    /** Time passes, with a word of life as often as given. Resolves with the minutes until Firefox is ended, or undefined. */
    pass(time: number, { aliveEvery = Infinity } = {}) {
      const from = now;
      let said = now;
      while (now - from < time) {
        now += looksEvery;
        if (now - said >= aliveEvery) { watch.alive(page); said = now; }
        if (watch.look()) return (now - from) / minute;
      }
      return undefined;
    },
  };
  return kiosk;
}

test("a Firefox whose page said that it is alive, and says nothing for 5 minutes, is ended, and the log says why", () => {
  const kiosk = session();
  kiosk.alive();
  assert.equal(kiosk.pass(24 * 60 * minute, { aliveEvery: minute }), undefined);
  assert.deepEqual(kiosk.lines, []);
  const after = kiosk.pass(60 * minute)!;
  assert.ok(after > 4 && after <= 5, `ended ${after} minutes after the watched day`);
  assert.equal(kiosk.lines.length, 1);
  assert.match(kiosk.lines[0]!, /said nothing for 5 minutes.*Firefox is taken to hang.*in a row: 1/);
});

test("a hidden page whose words come 90 seconds apart, of which two in a row are lost, is not taken to hang", () => {
  const kiosk = session();
  kiosk.alive();
  assert.equal(kiosk.pass(9 * 60 * minute, { aliveEvery: 90_000 }), undefined);
  assert.equal(kiosk.pass(9 * 60 * minute, { aliveEvery: 3 * 90_000 }), undefined);
});

test("a Firefox whose page never said that it is alive is left alone however long it is silent: a page that waits for approval, the setup screen, the browser's error page, or a page of a server from before this", () => {
  const kiosk = session();
  assert.equal(kiosk.pass(7 * 24 * 60 * minute), undefined);
  assert.deepEqual(kiosk.lines, []);
});

test("a page that said that it leaves is waited for without end, whatever comes in its place, and its own last word that arrives late does not count", () => {
  for (const late of [false, true]) {
    const kiosk = session();
    kiosk.alive();
    kiosk.pass(3 * minute, { aliveEvery: minute });
    kiosk.left();
    if (late) { kiosk.sleep(200); kiosk.alive(); }
    assert.equal(kiosk.pass(24 * 60 * minute), undefined, `late: ${late}`);
  }
});

test("a page is watched from its first word, however soon it comes after the page before it, in whichever order the words of the two arrive: also one that hangs in its first minute", () => {
  const orders: Record<string, (kiosk: ReturnType<typeof session>) => void> = {
    "through the client's start page": (kiosk) => { kiosk.clientsPage(); kiosk.sleep(1_500); kiosk.opens(); },
    "after a page that left": (kiosk) => { const first = kiosk.opens(); kiosk.lateLeft(first); kiosk.sleep(300); kiosk.opens(); },
    "before the word of the page that left": (kiosk) => { const first = kiosk.opens(); kiosk.sleep(minute); kiosk.opens(); kiosk.lateLeft(first); },
    "with the last word of the page that left in between": (kiosk) => { const first = kiosk.opens(); kiosk.lateLeft(first); kiosk.opens(); kiosk.lateAlive(first); },
    "through many pages, each left at once": (kiosk) => { for (let time = 0; time < 500; time++) { kiosk.opens(); kiosk.left(); } kiosk.opens(); },
  };
  for (const [order, happens] of Object.entries(orders)) {
    const kiosk = session();
    happens(kiosk);
    const after = kiosk.pass(24 * 60 * minute);
    assert.ok(after !== undefined && after >= 4.9 && after <= 5.1, `${order}: ended after ${after} minutes`);
  }
});

test("the last word of a page that the client's own page took the place of does not count, however late it arrives", () => {
  const kiosk = session();
  const first = kiosk.opens();
  kiosk.clientsPage();
  for (let time = 0; time < 5; time++) {
    kiosk.sleep(10_000);
    kiosk.lateAlive(first);
  }
  assert.equal(kiosk.pass(24 * 60 * minute), undefined);
});

test("the pages that left are remembered for 99 pages after them, and not for as long as the client runs", () => {
  for (const [pagesSince, ended] of [[99, false], [1_000, true]] as const) {
    const kiosk = session();
    const first = kiosk.opens();
    kiosk.left();
    for (let time = 0; time < pagesSince; time++) { kiosk.opens(); kiosk.left(); }
    // Only a page that is not known to have left is taken to be there.
    kiosk.lateAlive(first);
    assert.equal(kiosk.pass(60 * minute) !== undefined, ended, `${pagesSince} pages later`);
  }
});

test("a computer that slept, or a client that was held up for an hour, takes no page for silent", () => {
  const kiosk = session();
  kiosk.alive();
  for (let time = 0; time < 20; time++) {
    kiosk.sleep(60 * minute);
    assert.equal(kiosk.pass(1 * minute, { aliveEvery: minute }), undefined);
  }
  assert.deepEqual(kiosk.lines, []);
});

test("a Firefox that hangs again after each start is ended 5 minutes after its first word, and then 10, 20, 40 and at most 60 minutes after the last time, each written to the log with what is waited for", () => {
  const kiosk = session();
  const between: number[] = [];
  for (let start = 0; start < 7; start++) {
    // As each start goes: Firefox asks for the client's start page, and the wall page opens a moment later and hangs at once.
    kiosk.clientsPage();
    kiosk.sleep(1_500);
    kiosk.opens();
    between.push(Math.round(kiosk.pass(24 * 60 * minute)!));
    kiosk.startAgain();
  }
  assert.deepEqual(between, [5, 10, 20, 40, 60, 60, 60]);
  assert.equal(kiosk.lines.filter((line) => /is ended, and the kiosk session starts it again/.test(line)).length, 7);
  assert.equal(kiosk.lines.filter((line) => /seems to hang again/.test(line)).length, 6);
  assert.match(kiosk.lines.at(-1)!, /for 60 minutes.*in a row: 7/);
});

test("a page that is heard again while the next restart is waited for keeps its Firefox", () => {
  const kiosk = session();
  kiosk.alive();
  kiosk.pass(10 * minute);
  kiosk.startAgain();
  kiosk.alive();
  assert.equal(kiosk.pass(8 * minute), undefined);
  kiosk.alive();
  assert.equal(kiosk.pass(4 * minute), undefined);
});

test("a Firefox that hangs three hours or more after the last restart is ended 5 minutes after its last word again, and the next pause is the first", () => {
  const kiosk = session();
  for (let start = 0; start < 5; start++) {
    kiosk.alive();
    kiosk.pass(24 * 60 * minute);
    kiosk.startAgain();
  }
  kiosk.alive();
  kiosk.pass(3 * 60 * minute, { aliveEvery: minute });
  assert.ok(kiosk.pass(60 * minute)! <= 5);
  assert.match(kiosk.lines.at(-1)!, /in a row: 1\)/);
  kiosk.startAgain();
  kiosk.alive();
  assert.equal(Math.round(kiosk.pass(60 * minute)!), 10);
});

test("a restart that cannot be noted, and so could not be bounded, is not made until it can be, and the log says so once", () => {
  const kiosk = session();
  kiosk.full(true);
  kiosk.alive();
  assert.equal(kiosk.pass(60 * minute), undefined);
  assert.equal(kiosk.lines.length, 1);
  assert.match(kiosk.lines[0]!, /left running.*ENOSPC/);
  kiosk.full(false);
  assert.ok(kiosk.pass(1 * minute)! < 1);
});

test("the log names the kind of error for which a restart could not be noted, and never its message, which holds a path", () => {
  const kiosk = session();
  kiosk.full(true);
  kiosk.alive();
  assert.equal(kiosk.pass(10 * minute), undefined);
  assert.equal(kiosk.lines.length, 1);
  assert.match(kiosk.lines[0]!, /could not be noted \(ENOSPC\)\.$/);
  assert.doesNotMatch(kiosk.lines[0]!, /\/|no space/);
});

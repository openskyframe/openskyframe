import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultIdleSettings } from "../src/browser/idle-settings.ts";
import { kioskLink } from "../src/browser/kiosk-link.ts";
import { awaitPairingApproval, warnBeforeCodeExpires } from "../src/browser/pairing-approval.ts";
import { wallHandoverUrl } from "../src/browser/wall-addresses.ts";
import { inMemoryClock, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";

/** A pairing code page whose checks are answered one at a time by the test. */
function pairingCodePage({ session = () => inMemoryStorage() } = {}) {
  const checks: { path: string; answer(status: number): void; fail(): void }[] = [];
  const waits: { delay: number; elapse(): void }[] = [];
  const opened: string[] = [];
  let submit = () => {};
  let restore = () => {};
  awaitPairingApproval({
    request: (path) => new Promise((resolve, reject) => {
      checks.push({ path, answer: (status) => resolve({ status }), fail: () => reject(new TypeError("The server is unreachable")) });
    }),
    open: (address) => { opened.push(address); },
    later: (action, delay) => { waits.push({ delay, elapse: action }); },
    session,
    whenSubmitted: (action) => { submit = action; },
    whenRestored: (action) => { restore = action; },
  });
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  return { checks, waits, opened, settled, submit: () => submit(), restore: () => restore() };
}

test("a pairing code page that learns the wall display is paired opens the calendar", async () => {
  const page = pairingCodePage();
  assert.deepEqual(page.checks.map(({ path }) => path), ["/wall/pairing-status"]);

  page.checks[0].answer(200);
  await page.settled();

  assert.deepEqual(page.opened, ["/wall/calendar"]);
  assert.deepEqual(page.waits, []);
});

test("a pairing code page that learns its pairing request is gone opens the start of pairing", async () => {
  const page = pairingCodePage();

  page.checks[0].answer(410);
  await page.settled();

  assert.deepEqual(page.opened, ["/wall"]);
  assert.deepEqual(page.waits, []);
});

test("a pairing code page checks again 3 seconds after any other answer, and after no answer", async () => {
  const page = pairingCodePage();

  page.checks[0].answer(204);
  await page.settled();

  assert.deepEqual(page.waits.map(({ delay }) => delay), [3000]);
  assert.equal(page.checks.length, 1);
  page.waits[0].elapse();
  assert.equal(page.checks.length, 2);

  page.checks[1].fail();
  await page.settled();

  assert.deepEqual(page.waits.map(({ delay }) => delay), [3000, 3000]);
  page.waits[1].elapse();
  assert.equal(page.checks.length, 3);

  page.checks[2].answer(503);
  await page.settled();

  assert.deepEqual(page.waits.map(({ delay }) => delay), [3000, 3000, 3000]);
  assert.deepEqual(page.opened, []);
});

/** What the page that opens after a pairing code page says to the packaged client's kiosk session in its first ten minutes. */
async function saidAfter(status: number, { byClient = true, paired = status === 200 } = {}) {
  const storage = inMemoryStorage();
  const session = inMemoryStorage();
  const page = pairingCodePage({ session: () => session });
  page.checks[0].answer(status);
  await page.settled();
  assert.equal(page.opened.length, 1);
  const clock = inMemoryClock(Date.UTC(2027, 5, 10, 17));
  const said: string[] = [];
  kioskLink({
    fragment: byClient ? new URL(wallHandoverUrl("https://192.168.1.20:8443")).hash : "", storage, session, clock, paired,
    idleSettings: () => defaultIdleSettings, post: async ({ kind }) => { said.push(kind); return true; },
  });
  for (let second = 0; second < 600; second++) {
    clock.advance(1_000);
    await page.settled();
  }
  return said.filter((kind) => kind !== "heartbeat");
}

test("the calendar of a wall display that was just approved tells the packaged client once that it is awake, as after a touch (#513)", async () => {
  assert.deepEqual(await saidAfter(200), ["awake"]);
});

test("a pairing code that expired, and the page that gets a new one, say nothing of being awake: nobody is there (#513)", async () => {
  assert.deepEqual(await saidAfter(410), ["no settings"]);
});

test("in any other browser than the packaged client's, the calendar of an approved wall display says nothing (#513)", async () => {
  assert.deepEqual(await saidAfter(200, { byClient: false }), []);
});

test("a browser that keeps nothing for its window opens the calendar of an approved wall display all the same (#513)", async () => {
  const page = pairingCodePage({ session: () => { throw new Error("storage is off"); } });
  page.checks[0].answer(200);
  await page.settled();
  assert.deepEqual([page.opened, page.waits], [["/wall/calendar"], []]);
});

/** What the status message of a pairing code page is given in the time passed, second by second, and when. */
function warningsOf(left: number, { seconds = left / 1_000 + 60, clockSetAt = -1 } = {}) {
  const clock = inMemoryClock(Date.UTC(2027, 5, 10, 17));
  const said: [number, string][] = [];
  let passed = 0;
  warnBeforeCodeExpires({ left, clock, say: (warning) => { said.push([passed, warning]); } });
  while (passed < seconds) {
    passed++;
    if (passed === clockSetAt) clock.setBack(60 * 60_000);
    clock.advance(1_000);
  }
  return said;
}

test("a pairing code page says a minute before the code expires how long is left, again at 30 and 10 seconds, and then that it expired, and no more often (#310)", () => {
  assert.deepEqual(warningsOf(300_000), [
    [240, "This code expires in less than 1 minute. To go on, choose Show a new code."],
    [270, "This code expires in less than 30 seconds. To go on, choose Show a new code."],
    [290, "This code expires in less than 10 seconds. To go on, choose Show a new code."],
    [300, "This code has expired. To go on, choose Show a new code."],
  ]);
});

test("a pairing code page opened in the code's last minute does not say again what the server already wrote on it (#310)", () => {
  assert.deepEqual(warningsOf(45_000).map(([at]) => at), [15, 35, 45]);
  assert.deepEqual(warningsOf(5_000).map(([at]) => at), [5]);
});

test("setting the wall display's clock back moves none of the warnings (#310)", () => {
  assert.deepEqual(warningsOf(300_000, { clockSetAt: 100 }).map(([at]) => at), [240, 270, 290, 300]);
});

/** A pairing code page on which Show a new code was pressed while a check was on its way, and that check answered with `status`. */
async function pressedDuringCheck(status: number, session = () => inMemoryStorage()) {
  const page = pairingCodePage({ session });
  page.submit();
  page.checks[0].answer(status);
  await page.settled();
  /** Lets the next check run, and answers it. */
  const checkAgain = async (answer: number) => {
    page.waits.findLast(({ delay }) => delay === 3000)?.elapse();
    page.checks[page.checks.length - 1].answer(answer);
    await page.settled();
  };
  return { ...page, checkAgain };
}

test("a pairing code page whose form is on its way leaves for no other page, whatever the checks say, and goes on checking (#310)", async () => {
  for (const status of [410, 200]) {
    const page = await pressedDuringCheck(status);
    assert.deepEqual(page.opened, [], String(status));
    await page.checkAgain(status);
    assert.equal(page.checks.length, 2, String(status));
    assert.deepEqual(page.opened, [], String(status));
  }
});

test("a pairing code page that is still there 30 seconds after its form was sent, or that the browser restored, leaves again when a check says so (#310)", async () => {
  const failed = await pressedDuringCheck(410);
  failed.waits.find(({ delay }) => delay === 30_000)?.elapse();
  await failed.checkAgain(410);
  assert.deepEqual(failed.opened, ["/wall"]);

  const restored = await pressedDuringCheck(410);
  restored.restore();
  await restored.checkAgain(200);
  assert.deepEqual(restored.opened, ["/wall/calendar"]);
});

test("the 30 seconds count from the last press (#310)", async () => {
  const page = await pressedDuringCheck(204);
  page.submit();
  const [first, second] = page.waits.filter(({ delay }) => delay === 30_000);
  first.elapse();
  await page.checkAgain(410);
  assert.deepEqual(page.opened, []);
  second.elapse();
  await page.checkAgain(410);
  assert.deepEqual(page.opened, ["/wall"]);
});

test("a display approved while its form was on its way still tells the packaged client that it is awake (#310, #513)", async () => {
  const session = inMemoryStorage();
  await pressedDuringCheck(200, () => session);
  assert.equal(session.getItem("openskyframe.wall.awakeUntaken"), "1");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultIdleSettings } from "../src/browser/idle-settings.ts";
import { kioskLink } from "../src/browser/kiosk-link.ts";
import { awaitPairingApproval } from "../src/browser/pairing-approval.ts";
import { wallHandoverUrl } from "../src/browser/wall-addresses.ts";
import { inMemoryClock, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";

/** A pairing code page whose checks are answered one at a time by the test. */
function pairingCodePage({ session = () => inMemoryStorage() } = {}) {
  const checks: { path: string; answer(status: number): void; fail(): void }[] = [];
  const waits: { delay: number; elapse(): void }[] = [];
  const opened: string[] = [];
  awaitPairingApproval({
    request: (path) => new Promise((resolve, reject) => {
      checks.push({ path, answer: (status) => resolve({ status }), fail: () => reject(new TypeError("The server is unreachable")) });
    }),
    open: (address) => { opened.push(address); },
    later: (action, delay) => { waits.push({ delay, elapse: action }); },
    session,
  });
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  return { checks, waits, opened, settled };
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

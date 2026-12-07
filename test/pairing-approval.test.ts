import assert from "node:assert/strict";
import { test } from "node:test";
import { awaitPairingApproval } from "../src/browser/pairing-approval.ts";

/** A pairing code page whose checks are answered one at a time by the test. */
function pairingCodePage() {
  const checks: { path: string; answer(status: number): void; fail(): void }[] = [];
  const waits: { delay: number; elapse(): void }[] = [];
  const opened: string[] = [];
  awaitPairingApproval({
    request: (path) => new Promise((resolve, reject) => {
      checks.push({ path, answer: (status) => resolve({ status }), fail: () => reject(new TypeError("The server is unreachable")) });
    }),
    open: (address) => { opened.push(address); },
    later: (action, delay) => { waits.push({ delay, elapse: action }); },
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

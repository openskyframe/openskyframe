import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { snapshotLifetime, wallSnapshotRefreshScript } from "../src/wall-snapshot.ts";

const snapshotKey = "openskyframe.disconnectedCalendar";
const disconnectedKey = snapshotKey + ".disconnected";
const privateCalendar = "<table><tr><td>Private appointment</td></tr></table>";
const busyCalendar = "<table><tr><td>Busy</td></tr></table>";

function authorizedSnapshot(calendarHtml: string, refreshedAt: number) {
  return {
    version: 1,
    title: "June 2027",
    month: "2027-06",
    calendarHtml,
    refreshedAt,
    expiresAt: refreshedAt + snapshotLifetime,
  };
}

function openWallPage(
  storage: Map<string, string>,
  clock: { now: number },
  page: { calendarHtml: string; refreshedAt: number; elapsed?: number } | "pairing",
  fetchSnapshot?: () => Promise<Response>,
) {
  const visibleCalendarWrites: (string | undefined)[] = [];
  const main = {
    set hidden(hidden: boolean) {
      if (!hidden) visibleCalendarWrites.push(storage.get(snapshotKey));
    },
  };
  const calendar = page === "pairing" ? null : {
    dataset: { pairedCalendar: "2027-06", refreshedAt: String(page.refreshedAt) },
    cloneNode: () => ({ innerHTML: page.calendarHtml, querySelectorAll: () => [] }),
    closest: () => main,
  };
  const elements = new Map<string, unknown>([
    ["[data-paired-calendar]", calendar],
    ["[data-clear-calendar-snapshot]", page === "pairing" ? {} : null],
    ["h1", { textContent: "June 2027" }],
  ]);

  runInNewContext(wallSnapshotRefreshScript, {
    Date: { now: () => clock.now },
    performance: { now: () => page === "pairing" ? 0 : page.elapsed ?? 0 },
    document: { querySelector: (selector: string) => elements.get(selector) ?? null },
    location: {
      replace: (path: string) => assert.fail(`Unexpected navigation to ${path}`),
      reload: () => assert.fail("Unexpected calendar reload"),
    },
    navigator: {
      serviceWorker: {
        register: () => Promise.resolve(),
        ready: fetchSnapshot ? Promise.resolve() : new Promise(() => {}),
      },
    },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    addEventListener: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    AbortSignal,
    URLSearchParams,
    fetch: fetchSnapshot,
  });
  return visibleCalendarWrites;
}

test("a manually reopened wall retains the reauthorized calendar before revealing it", async () => {
  const storage = new Map([
    [snapshotKey, JSON.stringify({
      ...authorizedSnapshot(privateCalendar, 800),
      requestedAt: 790,
      checkedAt: 810,
    })],
    [disconnectedKey, "900"],
  ]);
  const revealed = openWallPage(storage, { now: 1_010 }, {
    calendarHtml: busyCalendar,
    refreshedAt: 1_000,
    elapsed: 30,
  });
  await setImmediate();

  assert.equal(revealed.length, 1);
  assert.equal(storage.has(disconnectedKey), false);
  const persisted = storage.get(snapshotKey);
  assert.ok(persisted);
  assert.equal(revealed[0], persisted);
  assert.match(persisted, /Busy/);
  assert.doesNotMatch(persisted, /Private appointment/);
  assert.equal(JSON.parse(persisted).expiresAt, 1_000 + snapshotLifetime);
});

test("a delayed authorized refresh cannot restore a snapshot cleared by pairing", async () => {
  const storage = new Map<string, string>();
  const clock = { now: 2_000 };
  let reply = (_response: Response): void => assert.fail("The refresh did not start");
  let refreshStarted = false;
  const response = new Promise<Response>((resolve) => { reply = resolve; });
  openWallPage(storage, clock, { calendarHtml: privateCalendar, refreshedAt: 1_990 }, () => {
    refreshStarted = true;
    return response;
  });

  await setImmediate();
  assert.ok(storage.get(snapshotKey)?.includes("Private appointment"));
  assert.equal(refreshStarted, true);
  clock.now = 2_100;
  openWallPage(storage, clock, "pairing");
  await setImmediate();
  assert.equal(storage.has(snapshotKey), false);

  clock.now = 2_200;
  reply(Response.json(authorizedSnapshot(privateCalendar, 2_000)));
  await setImmediate();
  assert.equal(storage.has(snapshotKey), false);
});

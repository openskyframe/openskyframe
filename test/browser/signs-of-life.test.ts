// The sign of life by which the packaged client tells a page that runs from a Firefox that hangs (#512), as Firefox sends
// it: which pages give it, under their own policy, and what a page that leaves or that dies says last. When it is said
// is in test/signs-of-life.test.ts. The kiosk session itself is checked in CI (test/client-package/kiosk-hang.ts).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { snapshotKey } from "../../src/browser/calendar-snapshot.ts";
import { wallHandoverUrl } from "../../src/browser/wall-addresses.ts";
import { standInClient } from "./stand-in-client.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

/** The processes in which the Firefox of the profile given, and no other, runs its pages. */
function pageProcesses(profile: string) {
  const running = readdirSync("/proc").filter((name) => /^\d+$/.test(name)).map((number) => {
    try { return { number, words: readFileSync(`/proc/${number}/cmdline`, "utf8").split(/[\0 ]+/).filter(Boolean) }; } catch { return { number, words: [] }; }
  });
  const firefox = running.filter(({ words }) => words.includes(profile)).map(({ number }) => number);
  return running.filter(({ words }) => words.at(-1) === "tab" && firefox.includes(words[words.indexOf("-parentPid") + 1] ?? "")).map(({ number }) => Number(number));
}

async function watchedWall(t: Parameters<typeof standInClient>[0]) {
  const client = await standInClient(t);
  const household = await pairedEditingWall(t, { firefoxSettings: client.firefoxSettings });
  const wall = await replaceWithNewPage(household.wall);
  await wall.goto(wallHandoverUrl(household.origin));
  await wall.locator("[data-paired-calendar]").waitFor();
  /** The signs of life from the one given on. */
  const signs = (from = 0) => client.signs.slice(from).map(({ body }) => (JSON.parse(body) as { kind: string }).kind);
  /** The ids of the pages that gave them. */
  const pages = (from = 0) => client.signs.slice(from).map(({ body }) => (JSON.parse(body) as { page: string }).page);
  async function until(what: string, reached: () => boolean) {
    for (const deadline = Date.now() + 20_000; !reached();) {
      if (Date.now() > deadline) assert.fail(`${what}: ${JSON.stringify([...client.sent, ...client.signs].map(({ body }) => body))}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  return { ...household, client, wall, signs, pages, until };
}
const alive = "alive";
const leaving = "leaving";

test("a page of the packaged client's wall display says that it is alive, and as it leaves, that it does, also for a page that says nothing (#512)", { timeout: 90_000 }, async (t) => {
  const { wall, origin, client, signs, pages, until } = await watchedWall(t);
  await until("the calendar page's sign of life", () => signs().includes(alive));
  const first = pages().at(-1)!;
  let from = client.signs.length;
  await wall.goto(`${origin}/wall/calendar?view=week`);
  await until("the word of the page that left and of the one that came", () => signs(from).length >= 2);
  assert.deepEqual(signs(from).sort(), [alive, leaving]);
  assert.equal(pages(from)[signs(from).indexOf(leaving)], first, "the page that left said so with another id than before");
  assert.notEqual(pages(from)[signs(from).indexOf(alive)], first, "the page that came has the id of the one that left");
  from = client.signs.length;
  await wall.goto("about:blank");
  await until("the word of the page that left", () => signs(from).length >= 1);
  assert.deepEqual(signs(from), [leaving]);

  // The browser's own error page.
  await wall.goto(`${origin}/wall/calendar`);
  await wall.locator("[data-paired-calendar]").waitFor();
  await wall.waitForTimeout(500);
  from = client.signs.length;
  await assert.rejects(wall.goto("https://127.0.0.1:1/"));
  await until("the word of the page that an error page took the place of", () => signs(from).length >= 1);
  assert.deepEqual(signs(from), [leaving]);
});

test("with the server lost, the disconnected calendar page says that it is alive, and nothing of the calendar and no credential; the live page that comes back is heard again (#512)", { timeout: 120_000 }, async (t) => {
  const { wall, origin, client, signs, until, stopServer, restartServer } = await watchedWall(t);
  await wall.waitForFunction(() => (globalThis as unknown as { navigator: { serviceWorker: { controller: unknown } } }).navigator.serviceWorker.controller !== null);
  await until("the calendar page's sign of life", () => signs().includes(alive));
  const from = client.signs.length;
  const told = client.sent.length;
  await stopServer();
  await wall.goto(`${origin}/wall/calendar`);
  await wall.getByText("Disconnected").first().waitFor();
  await until("the disconnected page's sign of life", () => signs(from).includes(alive));
  await wall.waitForTimeout(1_000);
  const said = client.signs.slice(from).filter(({ body }) => !body.includes(leaving));
  assert.deepEqual(client.sent.slice(told), []);
  assert.deepEqual(said, [{ method: "POST", host: "127.0.0.1:47380", origin, type: "text/plain;charset=UTF-8", cookie: undefined, body: said[0]?.body }]);
  assert.match(said[0]!.body, /^\{"kind":"alive","page":"p[a-z0-9]{1,20}"\}$/);
  const back = client.signs.length;
  await restartServer();
  await until("the live page's heartbeat", () => client.sent.slice(told).some(({ body }) => body.includes("heartbeat")));
  await until("the live page's sign of life", () => signs(back).includes(alive));
});

test("a page whose own process ends says nothing of leaving, so that the client counts its silence (#512)", { timeout: 90_000 }, async (t) => {
  const { wallProfile, client, signs, until } = await watchedWall(t);
  await until("the calendar page's sign of life", () => signs().includes(alive));
  const from = client.signs.length;
  const processes = pageProcesses(wallProfile);
  assert.ok(processes.length > 0, "no process of a page was found");
  for (const one of processes) process.kill(one, "SIGKILL");
  await new Promise((resolve) => setTimeout(resolve, 5_000));
  assert.deepEqual(signs(from), []);
});

test("a calendar that waits for its lock, and then says that it is not shown, goes on saying that it is alive, and says that it leaves as it opens itself again (#466)", { timeout: 90_000 }, async (t) => {
  const { wall, origin, display, client, signs, pages, until } = await watchedWall(t);
  const other = await display.newPage();
  await other.goto(`${origin}/styles.css`);
  await other.evaluate((key) => new Promise<void>((held) => {
    void navigator.locks.request(key, () => {
      held();
      return new Promise<void>(() => {});
    });
  }), snapshotKey);
  await until("the calendar page's sign of life", () => signs().includes(alive));
  await wall.clock.install();
  let from = client.signs.length;
  await wall.goto(`${origin}/wall/calendar`);
  await wall.locator("[data-paired-calendar]").waitFor();
  await until("the waiting page's first sign of life", () => signs(from).includes(alive));
  const waiting = pages(from)[signs(from).indexOf(alive)]!;
  from = client.signs.length;
  await wall.clock.runFor(125_000);
  await wall.getByRole("heading", { name: "Calendar not shown", exact: true }).waitFor();
  await until("its two while it waited", () => signs(from).length >= 2);
  assert.deepEqual([signs(from), pages(from)], [[alive, alive], [waiting, waiting]]);

  from = client.signs.length;
  // Just past the next minute, and the try a minute after it said so.
  await wall.clock.runFor(56_000);
  await wall.locator("[data-paired-calendar]").waitFor();
  await until("the words of the page that left and of the one that came", () => signs(from).length >= 3);
  assert.deepEqual(pages(from).filter((page) => page === waiting).length, 2);
  assert.deepEqual(signs(from).filter((_, at) => pages(from)[at] === waiting).sort(), [alive, leaving]);
  assert.deepEqual(signs(from).filter((_, at) => pages(from)[at] !== waiting), [alive]);
});

// Where the rounds of Falling pieces are reckoned, in Firefox: in a worker on a live page, and in slices on the
// disconnected calendar page, each under its page's own policy, with no frame that waits for it (ADR-0025).
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Page } from "playwright-core";
import { wallFallingWorkerPath } from "../../src/browser/wall-addresses.ts";
import { withDatabase } from "../recorded-household.ts";
import { householdNow } from "./household-clock.ts";
import { answered, holdClock, jump, minutes, run, runningPicture } from "./idle-wall.ts";

/**
 * What the page's script did, in ms of the browser's own time: in each frame before it drew anything on the screen, which
 * is when it works on what comes next, and whether it looked at pieces then; and in each timer.
 */
type Spent = { frames: { waited: number; looks: boolean }[]; timers: number[]; turned: number };
const spent = (wall: Page) => wall.evaluate(() => (globalThis as unknown as { spent: Spent }).spent);

/** Has every page that opens from here on note that. A page's clock is the test's, and only the time of an event is real. */
async function watchTime(wall: Page) {
  await wall.addInitScript(() => {
    const spent: Spent = { frames: [], timers: [], turned: 0 };
    Object.assign(globalThis, { spent });
    const real = () => new Event("now").timeStamp;
    let looks = false;
    let drawn: number | undefined;
    const { requestAnimationFrame, setTimeout } = globalThis;
    Object.assign(globalThis, {
      requestAnimationFrame: (draw: FrameRequestCallback) => requestAnimationFrame((time) => {
        const began = real();
        [looks, drawn] = [false, undefined];
        draw(time);
        // Some frames are passed over.
        if (drawn !== undefined) spent.frames.push({ waited: drawn - began, looks });
      }),
      setTimeout: (act: () => void, after?: number) => setTimeout(() => {
        const began = real();
        act();
        spent.timers.push(real() - began);
      }, after),
    });
    const { getImageData } = OffscreenCanvasRenderingContext2D.prototype;
    OffscreenCanvasRenderingContext2D.prototype.getImageData = function (...area: Parameters<typeof getImageData>) {
      looks = true;
      return getImageData.apply(this, area);
    };
    // A piece that hangs or falls is the only thing that is drawn aslant.
    const { rotate, drawImage } = CanvasRenderingContext2D.prototype;
    CanvasRenderingContext2D.prototype.drawImage = function (...picture: unknown[]) {
      drawn ??= real();
      Reflect.apply(drawImage, this, picture);
    };
    CanvasRenderingContext2D.prototype.rotate = function (angle: number) {
      if (angle !== 0) spent.turned++;
      rotate.call(this, angle);
    };
  });
}

/** Has the household something on each date of the weeks about today, so that a round takes long enough to reckon for a page to stand still in it. */
function fillCalendar(dataDirectory: string) {
  withDatabase(dataDirectory, (database) => {
    for (let day = -31; day <= 31; day++) for (const title of ["Football", "Clarinet", "Swimming"]) {
      const starts = householdNow() + (day * 24 * 60 + 90) * minutes;
      database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, 'timed', ?, ?, ?, '', '', 'America/Chicago')")
        .run(`${title} ${day}`, new Date(starts).toISOString(), new Date(starts + 30 * minutes).toISOString(), title);
    }
  });
}

/** The picture goes on in real time, until its first round is reckoned, and then by the test's clock until that runs. */
async function reckonsFirstRound(t: TestContext, wall: Page, { looksLong = true } = {}) {
  await wall.clock.resume();
  await wall.waitForTimeout(10_000);
  await holdClock(wall);
  const { frames, timers } = await spent(wall);
  await run(wall, 30_000);
  const { turned } = await spent(wall);
  const looking = frames.filter(({ looks }) => looks);
  const [waited, sliced] = [Math.max(...frames.map(({ waited }) => waited)), Math.max(0, ...timers)];
  t.diagnostic(`${looking.length} of ${frames.length} frames looked at pieces, and the one that waited longest did for ${waited.toFixed(1)} ms; ${timers.length} timers, the longest ${sliced.toFixed(1)} ms`);
  assert.ok(looking.length > (looksLong ? 1 : 0), "no piece was looked at");
  assert.ok(waited <= 50, `a frame waits ${waited} ms`);
  assert.ok(sliced <= 50, `a frame can wait ${sliced} ms`);
  assert.ok(turned > 0, "no piece has come loose");
  return { timers };
}

/** A live page on whose calendar, `filled` or with three events, the picture has just started, and the workers that it has had and has. */
async function livePicture(t: TestContext, { filled = true } = {}) {
  const household = await runningPicture(t);
  if (filled) fillCalendar(household.dataDirectory);
  const wall = await household.wall.context().newPage();
  // Its clock goes on from that of the page before it: one that was set back has no picture once the server is lost.
  const time = await household.wall.evaluate(() => Date.now());
  await household.wall.close();
  await wall.clock.install({ time });
  await watchTime(wall);
  const workers: string[] = [];
  let running = 0;
  wall.on("worker", (worker) => {
    workers.push(new URL(worker.url(), household.origin).pathname);
    running++;
    worker.on("close", () => running--);
  });
  await wall.goto(household.origin + "/wall/calendar");
  await wall.getByRole("link", { name: "Dentist" }).first().waitFor();
  // A display that could not open the disconnected calendar page has no picture either once the server is lost.
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  await wall.clock.fastForward(10 * minutes);
  await wall.locator("canvas").waitFor();
  await answered(wall);
  return { ...household, wall, workers, running: () => running };
}

test("a live page reckons a round in a worker under its own policy, which ends with it, and no frame waits for it", { timeout: 90_000 }, async (t) => {
  const { wall, workers, running } = await livePicture(t);
  await reckonsFirstRound(t, wall);
  assert.ok(workers.length >= 1 && workers.every((path) => path === wallFallingWorkerPath), workers.join(", "));
  await wall.waitForTimeout(500);
  assert.equal(running(), 0);
});

for (const lost of ["before the first round", "during it"] as const) {
  test(`with the server stopped ${lost}, the pieces on a live page go on coming loose round after round, and no frame waits long for it`, { timeout: 240_000 }, async (t) => {
    const during = lost === "during it";
    // A calendar with little on it has shorter rounds.
    const { wall, stopServer } = await livePicture(t, { filled: !during });
    /** At which second of the picture's going on each worker was asked for. */
    const asked: number[] = [];
    const failed: string[] = [];
    let second = 0;
    const isWorker = (request: { url(): string }) => new URL(request.url()).pathname === wallFallingWorkerPath;
    wall.on("request", (request) => { if (isWorker(request)) asked.push(second); });
    wall.on("requestfailed", (request) => { if (isWorker(request)) failed.push(request.url()); });
    const stop = async () => {
      await answered(wall);
      await stopServer();
    };
    if (!during) await stop();
    const { timers } = await reckonsFirstRound(t, wall, { looksLong: !during });
    if (during) await stop();
    else assert.ok(timers.length > 1);
    /** Lets the picture go on for a second, in frames as far apart as the longest that it takes as such. */
    const goesOn = async () => {
      await answered(wall);
      for (let frame = 0; frame < 10; frame++) await wall.clock.fastForward(100);
      second++;
    };
    // A round has begun once the one after it is asked for. That of the third worker was asked for with no server in either case.
    const begun = during ? 4 : 3;
    while (asked.length < begun && second < 400) await goesOn();
    t.diagnostic(`workers asked for at ${asked.join(", ")} s`);
    assert.equal(await wall.locator("canvas.idle-layer").count(), 1, "the picture is over");
    assert.equal(asked.length, begun);
    // None was asked for twice, as one that nothing else took the place of would be.
    for (let at = 2; at < begun; at++) assert.ok(asked[at] - asked[at - 1] > 50, asked.join(", "));
    const { turned } = await spent(wall);
    for (let more = 0; more < 20; more++) await goesOn();
    assert.ok((await spent(wall)).turned > turned, "no piece comes loose any more");
    await wall.locator(".idle-label").waitFor();
    assert.ok(failed.length >= 2, `${failed.length}`);
  });
}

test("the disconnected calendar page, which may load nothing, reckons a round itself with the server gone, in slices that no frame waits long for", { timeout: 90_000 }, async (t) => {
  const { wall, stopServer, dataDirectory, nextCheck } = await runningPicture(t);
  fillCalendar(dataDirectory);
  await nextCheck();
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  await watchTime(wall);
  const workers: unknown[] = [];
  await answered(wall);
  await stopServer();
  await jump(wall, 16_000);
  await wall.locator(".idle-label").waitFor();
  wall.on("worker", (worker) => workers.push(worker));
  await wall.touchscreen.tap(960, 540);
  await wall.clock.runFor(400);
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor();
  await answered(wall);
  await jump(wall, 10 * minutes);
  await wall.locator("canvas.idle-layer").waitFor();
  const { timers } = await reckonsFirstRound(t, wall);
  assert.deepEqual(workers, []);
  assert.ok(timers.length > 1);
});

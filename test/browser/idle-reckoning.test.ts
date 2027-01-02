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
async function reckonsFirstRound(t: TestContext, wall: Page) {
  await wall.clock.resume();
  await wall.waitForTimeout(10_000);
  await holdClock(wall);
  const { frames, timers } = await spent(wall);
  await run(wall, 30_000);
  const { turned } = await spent(wall);
  const looking = frames.filter(({ looks }) => looks);
  const [waited, sliced] = [Math.max(...frames.map(({ waited }) => waited)), Math.max(0, ...timers)];
  t.diagnostic(`${looking.length} of ${frames.length} frames looked at pieces, and the one that waited longest did for ${waited.toFixed(1)} ms; ${timers.length} timers, the longest ${sliced.toFixed(1)} ms`);
  assert.ok(looking.length > 1, "no piece was looked at");
  assert.ok(waited <= 50, `a frame waits ${waited} ms`);
  assert.ok(sliced <= 50, `a frame can wait ${sliced} ms`);
  assert.ok(turned > 0, "no piece has come loose");
  return { timers };
}

test("a live page reckons a round in a worker under its own policy, which ends with it, also after one that failed, and no frame waits for it", { timeout: 90_000 }, async (t) => {
  const { wall: first, origin, dataDirectory } = await runningPicture(t);
  fillCalendar(dataDirectory);
  const wall = await first.context().newPage();
  await first.close();
  await wall.clock.install();
  await watchTime(wall);
  const workers: string[] = [];
  let running = 0;
  wall.on("worker", (worker) => {
    workers.push(new URL(worker.url(), origin).pathname);
    running++;
    worker.on("close", () => running--);
  });
  // The first worker gets no script, and the next one reckons the round all the same.
  let asked = 0;
  await wall.route(`**${wallFallingWorkerPath}`, (route) => asked++ ? route.continue() : route.abort());
  await wall.goto(origin + "/wall/calendar");
  await wall.getByRole("link", { name: "Dentist" }).first().waitFor();
  await wall.clock.fastForward(10 * minutes);
  await wall.locator("canvas").waitFor();
  await answered(wall);
  await reckonsFirstRound(t, wall);
  assert.ok(asked >= 2, `${asked}`);
  assert.ok(workers.length >= 1 && workers.every((path) => path === wallFallingWorkerPath), workers.join(", "));
  await wall.waitForTimeout(500);
  assert.equal(running, 0);
});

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

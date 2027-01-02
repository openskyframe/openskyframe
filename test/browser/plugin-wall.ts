// A wall display whose screensaver is a small plugin of the test's own, for the Firefox tests of the sandbox (#368). A
// plugin can say nothing but by what it draws, so it draws its report: each letter as eight squares, black or white,
// which the test reads from a picture of the screen.
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { wallScreensaverFramePath } from "../../src/browser/wall-addresses.ts";
import type { PluginCall } from "../../src/browser/screensaver-plugin.ts";
import { idleWall, jump, minutes } from "./idle-wall.ts";
import type { HouseholdOptions } from "./support.ts";

const square = 6;
const mark = "report:";

/** What a plugin of a test begins with: `drawReport(canvas, value)`. */
export const reporting = `
const drawReport = (canvas, value) => {
  const text = ${JSON.stringify(mark)} + JSON.stringify(value).replace(/[^ -~]/g, (letter) => "\\\\u" + letter.charCodeAt(0).toString(16).padStart(4, "0")) + "\\n";
  const brush = canvas.getContext("2d");
  brush.setTransform(1, 0, 0, 1, 0, 0);
  brush.fillStyle = "#000";
  brush.fillRect(0, 0, canvas.width, canvas.height);
  brush.fillStyle = "#fff";
  const across = Math.floor(canvas.width / ${square});
  for (let bit = 0; bit < text.length * 8; bit++) {
    if (text.charCodeAt(bit >> 3) >> (bit & 7) & 1) brush.fillRect(bit % across * ${square}, Math.floor(bit / across) * ${square}, ${square}, ${square});
  }
};
`;

/** What the plugin has drawn, or undefined while no whole report is on screen. The page of `reader` reads the picture of it. */
export async function reportOn(wall: Page, reader: Page) {
  const picture = (await wall.screenshot()).toString("base64");
  const text = await reader.evaluate(async ([base64, square, mark]) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0))]));
    const brush = new OffscreenCanvas(image.width, image.height).getContext("2d");
    if (!brush) return undefined;
    brush.drawImage(image, 0, 0);
    const { data } = brush.getImageData(0, 0, image.width, image.height);
    const across = Math.floor(image.width / square);
    let text = "";
    for (let letter = 0; !text.endsWith("\n") && letter < 7000; letter++) {
      let code = 0;
      for (let bit = 0; bit < 8; bit++) {
        const at = letter * 8 + bit;
        const [x, y] = [at % across * square + square / 2, Math.floor(at / across) * square + square / 2];
        if (data[(y * image.width + x) * 4] > 127) code |= 1 << bit;
      }
      text += String.fromCharCode(code);
      if (text.length === mark.length && text !== mark) return undefined;
    }
    return text.slice(mark.length);
  }, [picture, square, mark] as const);
  return text === undefined ? undefined : JSON.parse(text);
}

/**
 * Follows, from before a wall page's plugin starts, what the page asks of it and what it has answered. A plugin that has
 * a call to answer is given a few seconds for it by the display's clock, however fast this machine is: a test that has
 * the clock jump waits until each is answered, or the page would take the plugin for one that hangs.
 * It is for one plugin on each page: the calls are counted in the plugin's frame, and the answers on the page.
 */
export async function followPlugin(wall: Page) {
  // For a test that reads what was sent: `sent`, in the frame's window.
  await wall.context().addInitScript(() => {
    if (parent === window) return;
    const sent: unknown[] = [];
    Object.assign(globalThis, { sent });
    addEventListener("message", ({ data }) => { sent.push(data); });
  });
  await wall.evaluate(() => {
    const answers: string[] = [];
    Object.assign(globalThis, { answers });
    addEventListener("message", ({ data }) => { if (["started", "done"].includes(data?.status)) answers.push(data.status); });
  });
  /** The calls that the plugin's frame was sent, as its window was told them: none before the frame is there. */
  const calls = async (): Promise<PluginCall[]> => await wall.frames().find((opened) => opened.url().endsWith(wallScreensaverFramePath))
    ?.evaluate(() => (globalThis as unknown as { sent: PluginCall[] }).sent.filter(({ call }) => call !== undefined)) ?? [];
  return {
    calls,
    /** The plugin has drawn its first frame, and has nothing left to answer. The display's clock stands still meanwhile. */
    async allAnswered() {
      const until = performance.now() + 20_000;
      for (;;) {
        const asked = (await calls()).length;
        const answers = await wall.evaluate(() => (globalThis as unknown as { answers: string[] }).answers);
        if (answers.includes("done") && answers.length === asked) return;
        assert.ok(performance.now() < until, `The plugin was asked ${asked} times and answered ${answers.length} times`);
        await wall.waitForTimeout(20);
      }
    },
  };
}

/** A month view with three events today on a wall display that runs the plugin given, whose clock the test alone moves. */
export async function pluginWall(t: Parameters<typeof idleWall>[0], plugin: string, options: HouseholdOptions = {}) {
  const household = await idleWall(t, { hasTouch: true, ...options, screensaverPlugin: plugin });
  const { wall, admin } = household;
  const frame = wall.locator("iframe.idle-plugin");
  const still = wall.locator("canvas.idle-layer");
  await wall.evaluate(() => {
    const heard: unknown[] = [];
    Object.assign(globalThis, { heard });
    addEventListener("message", ({ data }) => { heard.push(data); });
  });
  /** Lets the screen be drawn a few times, with real time for the worker to do its part. */
  const passes = async (time = 100) => {
    await wall.clock.runFor(time);
    await wall.waitForTimeout(20);
  };
  /** How many messages of exactly this status the page has heard, whether it minded them or not. */
  const heard = (status: string) => wall.evaluate((status) => (globalThis as unknown as { heard: unknown[] }).heard.filter((said) => JSON.stringify(said) === JSON.stringify({ status })
      || status === "started" && (said as { status?: unknown }).status === status).length, status);
  /**
   * Has the plugin draw until the page has heard so many messages of this status, however late they come. The display's
   * clock moves on for the next frame once the last is answered, and otherwise only four times a second, so that no limit
   * of a plugin passes on a slow machine. No picture is taken.
   */
  const hears = async (status: string, count: number) => {
    const until = performance.now() + 20_000;
    let [answered, moved] = [0, performance.now()];
    for (let times = await heard(status); times < count; times = await heard(status)) {
      assert.ok(performance.now() < until, `The page heard "${status}" ${times} times and not ${count}, "done" ${answered} times and "failed" ${await heard("failed")} times`);
      const now = await heard("done");
      if (now > answered || now > 0 && performance.now() - moved > 250) {
        moved = performance.now();
        await passes(40);
      } else await wall.waitForTimeout(20);
      answered = now;
    }
  };
  /**
   * What the plugin has drawn, once `ready` takes it. The display's clock hardly moves meanwhile, so that no limit of a
   * plugin passes. For what a plugin can only draw: a picture can take 10 seconds and then comes without the plugin's
   * canvas, since Firefox waits in vain for the worker to hand that over (`gfx.offscreencanvas.snapshot-timeout-ms`).
   * That was so of one in thirty with a plugin that had nothing else to do, of one in three while a plugin tried ways to
   * the network, and is so of each while a plugin hangs. So the time alone does not end the wait before five were taken.
   */
  const report = async <Report>(ready: (report: Report) => boolean | Promise<boolean> = () => true): Promise<Report> => {
    const until = performance.now() + 20_000;
    let last: unknown;
    let pictures = 0;
    for (; pictures < 5 || performance.now() < until; pictures++) {
      await passes(40);
      last = await reportOn(wall, admin) ?? last;
      if (last !== undefined && await ready(last as Report)) return last as Report;
    }
    assert.fail(`The plugin did not draw what was waited for, but ${JSON.stringify(last)}, in ${pictures} pictures; the page heard "done" ${await heard("done")} times and "failed" ${await heard("failed")} times`);
  };
  return {
    ...household, frame, still, passes, heard, hears, report,
    /** Has the plugin draw until it has answered so many calls after its start. One that throws answers no more. */
    answers: (count: number) => hears("done", count),
    /** The report of a plugin that calls `moved()` once it is finished. No picture is taken while it is at work. */
    async finalReport<Report extends { finished?: true }>() {
      await hears("moved", 1);
      await hears("done", await heard("done") + 1);
      return report<Report>(({ finished }) => finished === true);
    },
    /** Nobody touches the wall display for ten minutes: the plugin is started. Its frame may be gone again by then, if it fails at once. */
    async leaveAlone() {
      const asked = wall.waitForRequest((request) => request.url().endsWith(wallScreensaverFramePath));
      await jump(wall, 10 * minutes);
      await asked;
    },
    /** A touch, and how long until the picture and the plugin's frame are off the calendar, in real milliseconds. */
    async touch() {
      const began = performance.now();
      await wall.touchscreen.tap(960, 540);
      const left = await wall.evaluate(() => ({
        frames: document.querySelectorAll("iframe").length,
        covered: [...document.querySelectorAll(".idle-layer")].some((layer) => getComputedStyle(layer).opacity !== "0"),
      }));
      const took = performance.now() - began;
      assert.deepEqual(left, { frames: 0, covered: false });
      return took;
    },
  };
}

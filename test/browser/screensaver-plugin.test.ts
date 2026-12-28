// A screensaver plugin that runs on a wall display, in Firefox (#368): what it is given, that one touch ends it whatever
// it does, what takes its place when it fails, and which messages the wall page believes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { withDatabase } from "../recorded-household.ts";
import { answered, jump, minutes } from "./idle-wall.ts";
import { pluginWall, reporting } from "./plugin-wall.ts";
import { setWallAppearance } from "./support.ts";

/** A plugin that draws its report in every frame. `body` can change `report`, and `calls` are more of what it answers to. */
const reports = (body: string, calls = "") => `${reporting}
export function start({ canvas, ...given }) {
  const report = {};
  let frames = 0;
  ${body}
  return { frame(time) { frames++; drawReport(canvas, report); }, stop() {}, ${calls} };
}`;

type Told = {
  size: { width: number; height: number; pixelRatio: number }; now: { time: string; date: string; instant: number };
  theme: { name: string; colours: Record<string, string> }; data: { title: string; days: { events: { title: string }[]; more: number }[] };
};

test("a plugin that starts is given the calendar, the size, the theme and the time as the wall page has them, then each change of them without being started again, and is gone from the page after a touch", { timeout: 120_000 }, async (t) => {
  const plugin = `${reporting}
    export function start({ canvas, ...given }) {
      // A picture is too small for all of it: a sum of the whole, and the parts a test can say beforehand.
      const sum = (value) => { let sum = 0; for (const letter of JSON.stringify(value)) sum = (sum * 31 + letter.charCodeAt(0)) >>> 0; return sum; };
      const brief = ({ title, days }) => ({ title, days: days.map(({ events, more }) => ({ events: events.map(({ title }) => ({ title })), more })).filter(({ events }) => events.length) });
      const { moved, ...rest } = given;
      const calls = [];
      const report = { keys: Object.keys(given).sort(), canvas: [canvas.width, canvas.height], size: given.size, now: given.now, theme: { name: given.theme.name }, data: brief(given.data), sum: sum(rest), calls, background: given.theme.colours.background };
      return {
        frame() { drawReport(canvas, report); },
        update(data) { calls.push("update"); report.data = brief(data); report.sum = sum(data); },
        clock(now) { calls.push("clock"); report.now = now; },
        resize(size, place) { calls.push("resize"); report.size = size; canvas.width = size.width; canvas.height = size.height; },
        theme(theme) { calls.push("theme"); report.theme = { name: theme.name }; report.background = theme.colours.background; },
        stop() {},
      };
    }`;
  const household = await pluginWall(t, plugin);
  const { wall, admin, dataDirectory, leaveAlone, report, frame, touch, display } = household;
  // What the wall page sends the frame, as the frame's window is told it.
  await display.addInitScript(() => {
    if (parent === window) return;
    const sent: unknown[] = [];
    Object.assign(globalThis, { sent });
    addEventListener("message", ({ data }) => { sent.push(data); });
  });
  await leaveAlone();
  type Report = Told & { keys: string[]; canvas: number[]; sum: number; calls: string[]; background: string };
  const first = await report<Report>();
  assert.deepEqual(first.keys, ["data", "moved", "notice", "now", "replaces", "size", "theme"]);
  assert.deepEqual([first.canvas, first.size], [[1920, 1080], { width: 1920, height: 1080, pixelRatio: 1 }]);
  // What the month shows of its three events, and nothing that it does not show.
  assert.deepEqual(first.data.days, [{ events: [{ title: "Dentist" }], more: 2 }]);
  assert.equal(first.data.title, await wall.locator("h1").evaluate((heading) => heading.getAttribute("aria-label") ?? heading.textContent?.trim()));
  assert.equal(first.background, await wall.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--color-background").trim()));
  // The household's time, not the browser's: the page's clock is a minute or more ahead of the server's.
  const inChicago = (instant: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" }).format(instant).replace(/\s/g, " ");
  assert.equal(first.now.time.replace(/\s/g, " "), inChicago(first.now.instant));
  // All of the rest arrived as it was sent: the sum of what the plugin has is that of what the page posted.
  const inFrame = wall.frames().find((opened) => opened.url().endsWith("/wall/screensaver/frame"));
  assert.ok(inFrame);
  const sum = (call: string) => inFrame.evaluate((call) => {
    const sent = (globalThis as unknown as { sent: { call?: string; options?: object; data?: object }[] }).sent.filter((message) => message.call === call).at(-1);
    let sum = 0;
    for (const letter of JSON.stringify(sent?.options ?? sent?.data)) sum = (sum * 31 + letter.charCodeAt(0)) >>> 0;
    return sum;
  }, call);
  assert.equal(first.sum, await sum("start"));

  withDatabase(dataDirectory, (database) => { database.exec("UPDATE native_calendar_events SET title = 'Oculist' WHERE title = 'Dentist'"); });
  await setWallAppearance(admin, 1, { theme: "dark" });
  for (let check = 0; check < 2; check++) {
    await household.passes(400);
    await wall.clock.runFor(1000);
    await jump(wall, 15_000);
    await answered(wall);
  }
  const changed = await report<Report>(({ data, theme }) => theme.name === "dark" && JSON.stringify(data).includes("Oculist"));
  assert.ok(!JSON.stringify(changed.data).includes("Dentist"));
  assert.equal(changed.sum, await sum("update"));
  assert.equal(changed.background, await wall.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--color-background").trim()));

  await wall.setViewportSize({ width: 1600, height: 900 });
  const resized = await report<Report>(({ size }) => size.width === 1600);
  assert.deepEqual(resized.size, { width: 1600, height: 900, pixelRatio: 1 });
  const before = resized.now.time;
  await jump(wall, minutes);
  const later = await report<Report>(({ now }) => now.time !== before);
  assert.equal(later.now.time.replace(/\s/g, " "), inChicago(later.now.instant));
  assert.deepEqual([...new Set(later.calls)].sort(), ["clock", "resize", "theme", "update"]);

  await touch();
  // A clear layer takes what is left of the touch, then goes too.
  await wall.clock.runFor(1000);
  await wall.locator(".idle-layer").waitFor({ state: "detached" });
  await wall.getByRole("link", { name: "Oculist" }).first().waitFor();
  assert.equal(await frame.count(), 0);
});

for (const [does, body, frame] of [
  ["loops for ever in a frame", "", "if (frames === 3) for (;;);"],
  ["throws in every frame", "", "if (frames > 0) throw new Error('This plugin fails');"],
  ["has taken 512 MB", "const taken = []; for (let part = 0; part < 8; part++) taken.push(new Uint8Array(64 * 1024 * 1024).fill(part + 1)); report.taken = taken.reduce((all, { length }) => all + length, 0);", ""],
] as const) {
  test(`a touch shows the calendar within half a second with a plugin that ${does}`, { timeout: 120_000 }, async (t) => {
    const plugin = `${reporting}
      export function start({ canvas }) {
        let frames = 0;
        const report = {};
        ${body}
        return { frame() { frames++; report.frames = frames; ${frame.startsWith("if (frames ===") ? `drawReport(canvas, report); ${frame}` : `${frame} drawReport(canvas, report);`} }, stop() {} };
      }`;
    const { wall, leaveAlone, report, touch, passes, frame: pluginFrame, still, event } = await pluginWall(t, plugin);
    await leaveAlone();
    if (does.startsWith("throws")) {
      await still.waitFor();
      assert.equal(await pluginFrame.count(), 0);
    } else if (does.startsWith("loops")) {
      await report<{ frames: number }>(({ frames }) => frames >= 2);
      for (let more = 0; more < 5; more++) await passes(40);
      assert.equal(await pluginFrame.count(), 1);
    } else {
      assert.equal((await report<{ taken: number }>()).taken, 512 * 1024 * 1024);
    }
    const took = await touch();
    t.diagnostic(`${Math.round(took)} ms from the touch to the calendar`);
    assert.ok(took < 500, `${took} ms`);
    // The page answers what is done to it next.
    await wall.clock.runFor(1000);
    await event.click();
    await wall.waitForURL(/\/wall\/events\/view/);
  });
}

test("a plugin that hangs is ended after 2 seconds, its frame leaves the page and the still calendar shows until a touch", { timeout: 90_000 }, async (t) => {
  const { wall, leaveAlone, report, frame, still, passes, touch } = await pluginWall(t, reports("", "clock() {},").replace("frames++;", "if (++frames === 3) for (;;);"));
  await leaveAlone();
  await report();
  for (let more = 0; more < 5; more++) await passes(40);
  assert.deepEqual([await frame.count(), await still.count()], [1, 0]);
  await wall.clock.runFor(2100);
  await still.waitFor();
  assert.equal(await frame.count(), 0);
  await jump(wall, 5 * minutes);
  assert.deepEqual([await frame.count(), await still.count()], [0, 1]);
  await touch();
});

test("a plugin that says 100,000 times in one frame that it moved something sends the wall page one message of it", { timeout: 90_000 }, async (t) => {
  const { wall, leaveAlone, report, passes } = await pluginWall(t, reports("report.said = 0;").replace("frames++;", "if (++frames === 2) for (; report.said < 100000; report.said++) given.moved();"));
  await wall.evaluate(() => {
    const heard: unknown[] = [];
    Object.assign(globalThis, { heard });
    addEventListener("message", ({ data }) => { heard.push(data); });
  });
  await leaveAlone();
  await report<{ said: number }>(({ said }) => said === 100_000);
  for (let more = 0; more < 3; more++) await passes();
  const heard = await wall.evaluate(() => (globalThis as unknown as { heard: { status: string }[] }).heard);
  assert.deepEqual(heard.filter(({ status }) => status === "moved"), [{ status: "moved" }]);
  assert.equal(heard[0].status, "started");
  assert.ok(heard.length < 200, String(heard.length));
});

test("a message from another window, with an unknown status, with an extra key or with a value of another type does nothing; the same from the plugin's frame, as it should be, ends the run", { timeout: 90_000 }, async (t) => {
  const { wall, leaveAlone, report, frame, still, passes } = await pluginWall(t, reports("").replace("frames++;", "report.frames = ++frames;"));
  await leaveAlone();
  await report();
  const inFrame = wall.frames().find((opened) => opened.url().endsWith("/wall/screensaver/frame"));
  assert.ok(inFrame);
  await wall.evaluate(() => { postMessage({ status: "failed" }, "*"); });
  await inFrame.evaluate(() => {
    for (const message of ["failed", null, ["failed"], { status: "ended" }, { status: "unavailable" }, { status: "failed", why: "" }, { status: ["failed"] }, { status: "started", takes: { update: 1, clock: true, resize: true, theme: true } }]) {
      parent.postMessage(message, "*");
    }
  });
  const { frames } = await report<{ frames: number }>();
  await report<{ frames: number }>((later) => later.frames > frames + 3);
  assert.deepEqual([await frame.count(), await still.count()], [1, 0]);
  await inFrame.evaluate(() => { parent.postMessage({ status: "failed" }, "*"); });
  await passes();
  await still.waitFor();
  assert.equal(await frame.count(), 0);
});

test("with Reduced effects the still calendar shows and no frame is made or asked for", { timeout: 90_000 }, async (t) => {
  const { wall, admin, still, frame } = await pluginWall(t, reports(""));
  await setWallAppearance(admin, 1, { effects: "reduced" });
  const asked: string[] = [];
  wall.on("request", (request) => asked.push(new URL(request.url()).pathname));
  await jump(wall, 16_000);
  await wall.waitForFunction(() => document.documentElement.dataset.effects === "reduced");
  await jump(wall, 10 * minutes);
  await still.waitFor();
  assert.equal(await frame.count(), 0);
  assert.deepEqual(asked.filter((path) => path.startsWith("/wall/screensaver")), []);
});

/** A plugin runs, the server is lost, and the disconnected calendar shows after a touch. */
async function losesServer(t: Parameters<typeof pluginWall>[0], options: Parameters<typeof pluginWall>[2] = {}) {
  const household = await pluginWall(t, reports("").replace("frames++;", "report.frames = ++frames;"), options);
  const { wall, leaveAlone, report, frame, touch, stopServer } = household;
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  await leaveAlone();
  await report();
  await answered(wall);
  await stopServer();
  await wall.clock.runFor(16_000);
  await wall.locator(".idle-label").waitFor();
  const { frames } = await report<{ frames: number }>();
  await report<{ frames: number }>((later) => later.frames > frames);
  assert.equal(await frame.count(), 1);
  await touch();
  await wall.clock.runFor(400);
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor();
  return household;
}

test("with the server lost a plugin that runs goes on, and the next run is of Falling pieces", { timeout: 120_000 }, async (t) => {
  const { wall, frame, still } = await losesServer(t);
  await answered(wall);
  await jump(wall, 10 * minutes);
  await still.waitFor();
  assert.equal(await frame.count(), 0);
});

test("with Firefox held to 4 workers for each site, a wall display installs its service worker, runs a plugin and shows the disconnected calendar when the server is lost", { timeout: 120_000 }, async (t) => {
  await losesServer(t, { firefoxSettings: { "dom.workers.maxPerDomain": 4 } });
});

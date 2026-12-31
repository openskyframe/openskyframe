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
      const sums = {};
      const heard = (call, ...given) => { calls.push(call); sums[call] = sum(given); };
      const report = { keys: Object.keys(given).sort(), canvas: [canvas.width, canvas.height], size: given.size, now: given.now, theme: { name: given.theme.name }, data: brief(given.data), sum: sum([rest]), sums, calls, background: given.theme.colours.background };
      return {
        frame() { drawReport(canvas, report); },
        update(data) { heard("update", data); report.data = brief(data); },
        clock(now) { heard("clock", now); report.now = now; },
        resize(size, place) { heard("resize", size, place); report.size = size; canvas.width = size.width; canvas.height = size.height; },
        theme(theme) { heard("theme", theme); report.theme = { name: theme.name }; report.background = theme.colours.background; },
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
  type Report = Told & { keys: string[]; canvas: number[]; sum: number; sums: Record<string, number>; calls: string[]; background: string };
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
    const sent = (globalThis as unknown as { sent: { call?: string }[] }).sent.filter((message) => message.call === call).at(-1);
    let sum = 0;
    const { call: _, ...given } = sent ?? {};
    for (const letter of JSON.stringify(Object.values(given))) sum = (sum * 31 + letter.charCodeAt(0)) >>> 0;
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
  assert.equal(changed.sums.update, await sum("update"));
  assert.equal(changed.background, await wall.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--color-background").trim()));

  await wall.setViewportSize({ width: 1600, height: 900 });
  const resized = await report<Report>(({ size }) => size.width === 1600);
  assert.deepEqual(resized.size, { width: 1600, height: 900, pixelRatio: 1 });
  const before = resized.now.time;
  await jump(wall, minutes);
  // Another minute can begin just before a picture is taken, which may then still show the time before it. The newest that was sent is waited for.
  const later = await report<Report>(async ({ now, sums }) => now.time !== before && sums.clock === await sum("clock"));
  assert.equal(later.now.time.replace(/\s/g, " "), inChicago(later.now.instant));
  assert.deepEqual([...new Set(later.calls)].sort(), ["clock", "resize", "theme", "update"]);
  for (const call of ["clock", "resize", "theme", "update"]) assert.equal(later.sums[call], await sum(call), call);

  await touch();
  // A clear layer takes what is left of the touch, then goes too.
  await wall.clock.runFor(1000);
  await wall.locator(".idle-layer").waitFor({ state: "detached" });
  await wall.getByRole("link", { name: "Oculist" }).first().waitFor();
  assert.equal(await frame.count(), 0);
});

for (const { does, start = "", frame = "", meanwhile } of [
  {
    does: "loops for ever in a frame",
    frame: "if (frames === 10) for (;;);",
    // Nine frames are drawn, and no answer comes to the tenth, however long the screen goes on being drawn. No picture of
    // the screen shows it: Firefox asks the worker for that, which does not answer either.
    async meanwhile({ answers, passes, frame, heard }) {
      await answers(9);
      for (let more = 0; more < 15; more++) await passes(40);
      assert.deepEqual([await heard("done"), await frame.count()], [9, 1]);
    },
  },
  {
    does: "throws in every frame",
    start: "throwing = true;",
    async meanwhile({ still, frame }) {
      await still.waitFor();
      assert.equal(await frame.count(), 0);
    },
  },
  {
    does: "has taken 512 MB",
    start: "for (let part = 0; part < 8; part++) taken.push(new Uint8Array(64 * 1024 * 1024).fill(part + 1)); if (taken.reduce((all, { length }) => all + length, 0) !== 512 * 1024 * 1024) throw new Error('Not 512 MB');",
    async meanwhile({ answers }) { await answers(1); },
  },
] satisfies { does: string; start?: string; frame?: string; meanwhile(wall: Awaited<ReturnType<typeof pluginWall>>): Promise<void> }[]) {
  test(`a touch shows the calendar within half a second with a plugin that ${does}`, { timeout: 120_000 }, async (t) => {
    const household = await pluginWall(t, `${reporting}
      export function start({ canvas }) {
        const report = { frames: 0 };
        const taken = [];
        let frames = 0;
        let throwing = false;
        ${start}
        return {
          frame() {
            if (throwing) throw new Error("This plugin fails");
            report.frames = ++frames;
            ${frame}
            drawReport(canvas, report);
          },
          stop() {},
        };
      }`);
    const { wall, leaveAlone, touch, event } = household;
    await leaveAlone();
    await meanwhile(household);
    const took = await touch();
    t.diagnostic(`${Math.round(took)} ms from the touch to the calendar`);
    assert.ok(took < 500, `${took} ms`);
    // The page answers what is done to it next.
    await wall.clock.runFor(1000);
    await event.click();
    await wall.waitForURL(/\/wall\/events\/view/);
  });
}

for (const [refused, attempt] of [
  ["a function made from text", "try { (() => {}).constructor('1'); } catch {}"],
  ["a timer of text", "try { setTimeout('1', 1e6); } catch {}"],
  ["a font from an address", "try { new FontFace('a', 'url(http://127.0.0.1:1/)').load().catch(() => {}); } catch {}"],
]) {
  test(`a touch shows the calendar within half a second, and the page answers after it, with a plugin that asks without end in each frame for ${refused}`, { timeout: 120_000 }, async (t) => {
    const { wall, leaveAlone, touch, answers, passes, heard, frame } = await pluginWall(t, `
      export function start() {
        let frames = 0;
        return { frame() { const until = performance.now() + 1500; if (++frames > 2) while (performance.now() < until) { ${attempt} } }, stop() {} };
      }`);
    await leaveAlone();
    await answers(2);
    for (let more = 0; more < 5; more++) await passes(40);
    // In the middle of the third frame or the next. One that did not loop would have answered at least three more.
    await wall.waitForTimeout(700);
    const answered = await heard("done");
    assert.ok(answered === 2 || answered === 3, String(answered));
    assert.equal(await frame.count(), 1);
    const took = await touch();
    let longest = 0;
    for (const until = performance.now() + 5000; performance.now() < until;) {
      const asked = performance.now();
      await wall.evaluate(() => 1);
      longest = Math.max(longest, performance.now() - asked);
    }
    t.diagnostic(`${Math.round(took)} ms from the touch to the calendar, ${Math.round(longest)} ms at most to an answer after it`);
    assert.ok(took < 500 && longest < 500, `${took} ms, ${longest} ms`);
  });
}

test("a promise that a plugin leaves rejected ends the run, as an error does", { timeout: 90_000 }, async (t) => {
  const { leaveAlone, still, frame } = await pluginWall(t, "export function start() { return { frame() { Promise.reject(new Error('Left')); }, stop() {} }; }");
  await leaveAlone();
  await still.waitFor();
  assert.equal(await frame.count(), 0);
});

test("a plugin that is started again in its own place is told to stop, and one that a touch ends is not", { timeout: 90_000 }, async (t) => {
  // A run that is told says so by failing, which the wall page does not mind of a run that is over, and one that has the
  // window's new size by saying that it moved something.
  const { wall, leaveAlone, answers, hears, frame, still, passes, touch, heard } = await pluginWall(t, `
    export function start({ canvas, size, moved }) {
      if (size.width === 1600 && canvas.width === 1600) moved();
      return { frame() {}, stop() { throw new Error("Told to stop"); } };
    }`);
  const stopped = () => heard("failed");
  await leaveAlone();
  await answers(1);
  assert.deepEqual([await heard("started"), await heard("moved"), await stopped()], [1, 0, 0]);
  await wall.setViewportSize({ width: 1600, height: 900 });
  await hears("moved", 1);
  await hears("failed", 1);
  await answers(await heard("done") + 1);
  assert.deepEqual([await stopped(), await frame.count(), await still.count()], [1, 1, 0]);
  await touch();
  for (let more = 0; more < 5; more++) await passes();
  assert.equal(await stopped(), 1);
});

test("a plugin that has frame alone draws, and is started again in its own place when the window's size changes, and nothing counts as a failure", { timeout: 90_000 }, async (t) => {
  const { wall, leaveAlone, report, answers, heard, frame, still, passes, touch } = await pluginWall(t, `${reporting}
    export function start({ canvas, size }) {
      return { frame() { drawReport(canvas, { width: size.width }); } };
    }`);
  await leaveAlone();
  assert.deepEqual(await report(), { width: 1920 });
  assert.deepEqual([await heard("started"), await heard("failed")], [1, 0]);
  await wall.setViewportSize({ width: 1600, height: 900 });
  assert.deepEqual(await report<{ width: number }>(({ width }) => width === 1600), { width: 1600 });
  // The run before is told to stop as the next is started. An error in that would have been heard by now.
  await answers(await heard("done") + 2);
  for (let more = 0; more < 5; more++) await passes();
  assert.deepEqual([await heard("started"), await heard("failed"), await frame.count(), await still.count()], [2, 0, 1, 0]);
  await touch();
});

test("a plugin without frame fails, whatever else it has: the still calendar shows", { timeout: 90_000 }, async (t) => {
  const { leaveAlone, still, frame, heard } = await pluginWall(t, "export function start() { return { update() {}, clock() {}, resize() {}, theme() {}, stop() {} }; }");
  await leaveAlone();
  await still.waitFor();
  assert.deepEqual([await heard("started"), await heard("failed"), await frame.count()], [0, 1, 0]);
});

test("a plugin that hangs is ended after 2 seconds, its frame leaves the page and the still calendar shows until a touch", { timeout: 90_000 }, async (t) => {
  const { wall, leaveAlone, answers, heard, frame, still, passes, touch } = await pluginWall(t, reports("", "clock() {},").replace("frames++;", "if (++frames === 3) for (;;);"));
  await leaveAlone();
  // The third frame is never answered. No picture is waited for: one that Firefox was slow to take would find it hanging.
  await answers(2);
  for (let more = 0; more < 5; more++) await passes(40);
  assert.deepEqual([await heard("done"), await frame.count(), await still.count()], [2, 1, 0]);
  await wall.clock.runFor(2100);
  await still.waitFor();
  assert.equal(await frame.count(), 0);
  await jump(wall, 5 * minutes);
  assert.deepEqual([await frame.count(), await still.count()], [0, 1]);
  await touch();
});

test("a plugin that says 100,000 times in one frame that it moved something sends the wall page one message of it", { timeout: 90_000 }, async (t) => {
  const { leaveAlone, answers, passes, heard } = await pluginWall(t, reports("").replace("frames++;", "if (++frames === 2) for (let said = 0; said < 100000; said++) given.moved();"));
  await leaveAlone();
  // The second frame is answered once all is said.
  await answers(2);
  for (let more = 0; more < 3; more++) await passes();
  assert.deepEqual([await heard("moved"), await heard("started"), await heard("failed")], [1, 1, 0]);
  assert.ok(await heard("done") < 200);
});

test("a message from another window, with an unknown status, with an extra key or with a value of another type does nothing; the same from the plugin's frame, as it should be, ends the run", { timeout: 90_000 }, async (t) => {
  const { wall, leaveAlone, answers, heard, frame, still, passes } = await pluginWall(t, reports(""));
  await leaveAlone();
  await answers(1);
  const inFrame = wall.frames().find((opened) => opened.url().endsWith("/wall/screensaver/frame"));
  assert.ok(inFrame);
  await wall.evaluate(() => { postMessage({ status: "failed" }, "*"); });
  await inFrame.evaluate(() => {
    for (const message of ["failed", null, ["failed"], { status: "ended" }, { status: "unavailable" }, { status: "failed", why: "" }, { status: ["failed"] }, { status: "started", takes: { update: 1, clock: true, resize: true, theme: true } }]) {
      parent.postMessage(message, "*");
    }
  });
  // The run goes on: one that has ended answers no more. What the frame says next is heard after the messages above.
  await answers(await heard("done") + 4);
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
  const household = await pluginWall(t, reports(""), options);
  const { wall, leaveAlone, answers, heard, frame, touch, stopServer } = household;
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  await leaveAlone();
  await answers(1);
  await answered(wall);
  await stopServer();
  await wall.clock.runFor(16_000);
  await wall.locator(".idle-label").waitFor();
  await answers(await heard("done") + 3);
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

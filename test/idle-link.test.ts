// The route of the packaged client's page server by which the wall page tells the kiosk session what it does (#405), asked
// over the loopback address as Firefox asks it, with in-memory adapters for what is remembered, display-power and the clock.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { defaultIdleSettings, idleChoices, idleMinutes } from "../src/browser/idle-settings.ts";
import { kioskIdleSettings, kioskLinkPath, type KioskIdleSettings } from "../src/browser/kiosk-link.ts";
import { saveClientConfiguration } from "../src/client/client-configuration.ts";
import { idleLinkOf } from "../src/client/idle-session.ts";
import { startSetupScreen } from "../src/client/setup-screen.ts";
import { householdTimezones } from "../src/household.ts";

const server = "https://192.168.1.20:8443";
const settings: KioskIdleSettings = { darkAfterMinutes: 360, nightHours: { from: "22:00", to: "06:30", timezone: "America/Chicago" } };

/** The page server of a client with the address saved, and everything a post to it can change. */
async function clientPages(t: TestContext, { saved = true, powerTakes = 0, fullDisk = false, watched = true, powerUpFails = 0, powerOffFails = 0, off = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-idle-link-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  if (saved) saveClientConfiguration(directory, { serverAddress: server, idleMinutes: 10 });
  const session = {
    remembered: undefined as KioskIdleSettings | undefined, saves: 0, powered: [] as string[], heardAt: undefined as number | undefined, darkAt: undefined as number | undefined,
    restartedAt: undefined as number | undefined, darkStartAt: undefined as number | undefined,
  };
  const signs: string[] = [];
  const lines: string[] = [];
  const watcher = { there: watched, wokenAt: -Infinity };
  const write = () => { if (fullDisk) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" }); };
  let now = 1_000;
  let waits: { until: number; done: () => void }[] = [];
  const wait = (time: number, ended?: AbortSignal) => new Promise<void>((done) => {
    const one = { until: now + time, done };
    waits.push(one);
    ended?.addEventListener("abort", () => { waits = waits.filter((other) => other !== one); done(); });
  });
  const pages = await startSetupScreen({
    configuration: directory, profile: join(directory, "profile"),
    idle: {
      remembered: {
        read: () => session.remembered,
        save(next) { write(); session.remembered = next; session.saves++; },
        forget() { session.remembered = undefined; },
      },
      async displayPower(command) {
        if (command === "is-off") {
          if (!off) throw new Error("exit status 1");
          return;
        }
        session.powered.push(command);
        if (powerTakes) await wait(powerTakes);
        if (command === "on" && powerUpFails-- > 0) throw new Error("wlopm did not end");
        if (command === "off" && powerOffFails-- > 0) throw new Error("labwc refused it");
      },
      backstop: {
        heard() { write(); session.heardAt = now; },
        dark() { write(); session.darkAt = now; },
        restart() { write(); session.restartedAt = now; },
        darkStart() { write(); session.darkStartAt = now; },
        watched: () => watcher.there,
        wokenSince: (at) => watcher.wokenAt >= at,
      },
      clock: { now: () => now, wait },
      report: (line) => { lines.push(line); },
      firefox: { alive: (page) => { signs.push(`alive ${page}`); }, left: (page) => { signs.push(page === undefined ? "left" : `left ${page}`); } },
    },
  });
  t.after(() => pages.close());
  const { port } = new URL(pages.origin);

  function send({ method = "POST", origin = server, host = `127.0.0.1:${port}`, body = "", chunked = false, ends = true, headers = {} }:
    { method?: string; origin?: string | undefined; host?: string; body?: string; chunked?: boolean; ends?: boolean; headers?: Record<string, string> } = {}) {
    return new Promise<{ status: number; headers: Record<string, unknown> }>((resolve, reject) => {
      const asked = request({
        host: "127.0.0.1", port, path: kioskLinkPath, method,
        headers: { host, ...origin === "none" ? {} : { origin }, ...chunked ? { "transfer-encoding": "chunked" } : { "content-length": Buffer.byteLength(body) }, ...headers },
      }, (response) => {
        response.resume();
        response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers }));
      });
      asked.on("error", reject);
      if (ends) asked.end(body);
      else asked.write(body);
    });
  }
  return {
    session, send, lines, watcher, signs,
    /** The client starts, after one that ended a Firefox that hung or not. */
    clientStarted: (afterHang: boolean) => pages.clientStarted({ afterHang }),
    origin: pages.origin,
    /** A touch begins, and the backstop notes it. It ends when `watcher.there` is true again. */
    touch() { Object.assign(watcher, { there: false, wokenAt: now }); },
    says: (message: unknown) => send({ body: JSON.stringify(message) }),
    now: () => now,
    close: () => pages.close(),
    /** How many waits are under way, each of which would keep the client's process from ending. */
    waiting: () => waits.length,
    /** The clock moves on, and what waited for that goes on. */
    async pass(time: number) {
      const until = now + time;
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        const next = waits.filter((one) => one.until <= until).sort((a, b) => a.until - b.until)[0];
        if (!next) break;
        waits = waits.filter((one) => one !== next);
        now = Math.max(now, next.until);
        next.done();
      }
      now = until;
    },
  };
}

const untouched = { remembered: undefined, saves: 0, powered: [], heardAt: undefined, darkAt: undefined, restartedAt: undefined, darkStartAt: undefined };

test("a post from the saved server's wall page saves the display's idle settings, and is answered with CORS for that server alone", async (t) => {
  const { session, says, now } = await clientPages(t);
  const reply = await says({ kind: "heartbeat", settings });
  assert.equal(reply.status, 204);
  assert.equal(reply.headers["access-control-allow-origin"], server);
  assert.equal(reply.headers.vary, "Origin");
  assert.equal(reply.headers["access-control-allow-credentials"], undefined);
  assert.deepEqual(session, { ...untouched, remembered: settings, saves: 1, heardAt: now() });
});

test("a post from anywhere else is refused, whatever its body claims, saves nothing and powers nothing", async (t) => {
  const { session, send, signs } = await clientPages(t);
  for (const kind of ["heartbeat", "dark", "awake", "no settings", "alive", "leaving"]) {
    const body = JSON.stringify({ kind, ...kind === "heartbeat" && { settings } });
    for (const [what, from] of Object.entries({
      "another site": { origin: "https://elsewhere.example" }, "a page with no origin of its own": { origin: "null" }, "no Origin": { origin: "none" },
      "another port of the server": { origin: "https://192.168.1.20" }, "the server over HTTP": { origin: "http://192.168.1.20:8443" },
      "an address the server's begins": { origin: `${server}.elsewhere.example` }, "the client's own setup screen": { origin: "http://127.0.0.1:47380" },
      "another name for the loopback address": { host: "localhost:47380" }, "a name that was made to lead here": { host: "elsewhere.example" },
    })) {
      const reply = await send({ body, ...from });
      assert.equal(reply.status, 403, `${kind} from ${what}`);
      assert.equal(reply.headers["access-control-allow-origin"], undefined, `${kind} from ${what}`);
    }
  }
  assert.deepEqual([session, signs], [untouched, []]);
});

test("before a server is saved nobody may post, and nobody's preflight is answered", async (t) => {
  const { session, send, says } = await clientPages(t, { saved: false });
  assert.equal((await says({ kind: "dark" })).status, 403);
  assert.equal((await send({ body: '{"kind":"dark"}', origin: "undefined" })).status, 403);
  assert.equal((await send({ method: "OPTIONS" })).status, 403);
  assert.deepEqual(session, untouched);
});

test("a body that is too large is refused, with its length stated or not, saves nothing and powers nothing", async (t) => {
  const { session, send } = await clientPages(t);
  const body = JSON.stringify({ kind: "dark", padding: "x".repeat(1024) });
  for (const chunked of [false, true]) assert.equal((await send({ body, chunked })).status, 413, chunked ? "length not stated" : "length stated");
  assert.deepEqual(session, untouched);
});

test("a body with no length stated is refused as soon as it is too large, though it never ends", { timeout: 10_000 }, async (t) => {
  const { session, send } = await clientPages(t);
  const body = JSON.stringify({ kind: "dark", padding: "x".repeat(1024) });
  assert.equal((await send({ body, chunked: true, ends: false })).status, 413);
  assert.deepEqual(session, untouched);
});

test("a body that is none of the page's messages is refused, saves nothing and powers nothing", async (t) => {
  const { session, send } = await clientPages(t);
  const night = (nightHours: unknown) => JSON.stringify({ kind: "heartbeat", settings: { darkAfterMinutes: 360, nightHours } });
  const dark = (darkAfterMinutes: unknown) => JSON.stringify({ kind: "heartbeat", settings: { darkAfterMinutes, nightHours: null } });
  for (const body of [
    "", "dark", "null", "[]", '"dark"', "{}", '{"kind":"off"}', '{"kind":"heartbeat","settings":null}', '{"kind":"heartbeat","settings":{}}',
    dark(0), dark(1441), dark(1.5), dark("360"), dark(-1), night("22:00"), night(["22:00", "06:00"]),
    ...[{ to: undefined }, { to: "22:00" }, { from: "24:00" }, { from: "22:60" }, { from: "9:00", to: "10:00" }, { timezone: undefined }, { timezone: "" }, { timezone: 1 }, { timezone: "Chicago" }, { timezone: "America/Chicago\n" }]
      .map((wrong) => night({ from: "22:00", to: "06:00", timezone: "America/Chicago", ...wrong })),
  ]) assert.equal((await send({ body })).status, 400, body);
  assert.deepEqual(session, untouched);
});

test("only what the session knows is kept of the settings sent", async (t) => {
  const { session, says } = await clientPages(t);
  assert.equal((await says({ kind: "heartbeat", settings: { ...settings, command: "off", nightHours: { ...settings.nightHours, date: "today" } } })).status, 204);
  assert.deepEqual(session.remembered, settings);
});

test("a preflight from the saved server is answered for that server and a post alone, and one from another origin or to another host is not", async (t) => {
  const { session, send } = await clientPages(t);
  const asks = { method: "OPTIONS", headers: { "access-control-request-method": "POST", "access-control-request-headers": "content-type" } };
  const reply = await send(asks);
  assert.equal(reply.status, 204);
  assert.equal(reply.headers["access-control-allow-origin"], server);
  assert.equal(reply.headers["access-control-allow-methods"], "POST");
  assert.equal(reply.headers["access-control-allow-headers"], "Content-Type");
  for (const from of [{ origin: "https://elsewhere.example" }, { origin: "null" }, { host: "localhost:47380" }]) {
    const refused = await send({ ...asks, ...from });
    assert.equal(refused.status, 403);
    assert.deepEqual(Object.keys(refused.headers).filter((name) => name.startsWith("access-control")), []);
  }
  assert.equal((await send({ method: "GET" })).status, 405);
  assert.deepEqual(session, untouched);
});

test("when the page goes dark the screen is powered off; when it is awake again the screen is powered up, the window is shown and the backstop starts again", async (t) => {
  const { session, says, now, pass } = await clientPages(t);
  assert.equal((await says({ kind: "dark" })).status, 204);
  assert.deepEqual(session, { ...untouched, powered: ["off"], heardAt: now(), darkAt: now() });
  await pass(60_000);
  const { darkAt } = session;
  assert.equal((await says({ kind: "awake" })).status, 204);
  assert.deepEqual(session, { ...untouched, powered: ["off", "on", "show"], heardAt: now(), darkAt, restartedAt: now() });
});

test("a heartbeat moves only the time the page was last heard: a page that starts while the screen is off does not power it up", async (t) => {
  const { session, says, now, pass } = await clientPages(t);
  await says({ kind: "heartbeat", settings });
  await says({ kind: "dark" });
  const before = { ...session, powered: [...session.powered] };
  await pass(60_000);
  assert.equal((await says({ kind: "heartbeat" })).status, 204);
  // A page that takes the place of another sends the settings it has again.
  assert.equal((await says({ kind: "heartbeat", settings })).status, 204);
  assert.deepEqual(session, { ...before, heardAt: now() });
});

test("a page with no settings any more has the remembered ones forgotten, and powers nothing", async (t) => {
  const { session, says } = await clientPages(t);
  await says({ kind: "heartbeat", settings });
  const { heardAt } = session;
  assert.equal((await says({ kind: "no settings" })).status, 204);
  assert.deepEqual(session, { ...untouched, saves: 1, heardAt });
});

test("a page that says dark and awake without end changes the screen at most once a second, one change at a time, and the last word holds", async (t) => {
  const { session, says, pass } = await clientPages(t, { powerTakes: 100 });
  for (let post = 0; post < 200; post++) await says({ kind: post % 2 ? "awake" : "dark" });
  await pass(200);
  assert.deepEqual(session.powered, ["off"], "Expected the first word followed at once and the others to wait");
  await pass(900);
  assert.deepEqual(session.powered.slice(1, 2), ["on"]);
  await pass(10_000);
  assert.ok(session.powered.length <= 6, session.powered.join(", "));
  assert.deepEqual(session.powered.slice(-2), ["on", "show"]);
});

test("a display-power that fails is no failure of the client: the next word is followed", async (t) => {
  const { session, says, pass } = await clientPages(t);
  const push = session.powered.push.bind(session.powered);
  session.powered.push = () => { throw new Error("wlopm has no display"); };
  assert.equal((await says({ kind: "dark" })).status, 204);
  session.powered.push = push;
  assert.equal((await says({ kind: "awake" })).status, 204);
  await pass(2_000);
  assert.deepEqual([...session.powered], ["on", "show"]);
});

test("a power-up that fails is tried again until the screen has power, since the page says only once that it is awake", async (t) => {
  const { session, says, pass } = await clientPages(t, { powerUpFails: 2 });
  await says({ kind: "dark" });
  await pass(2_000);
  await says({ kind: "awake" });
  await pass(60_000);
  assert.deepEqual([...session.powered], ["off", "on", "on", "on", "show"]);
});

test("a power-up that fails for longer is tried again each minute, however long that takes, and the backstop starts again only once the screen has power", async (t) => {
  const { session, says, pass, lines } = await clientPages(t, { powerUpFails: 65 });
  await says({ kind: "awake" });
  await pass(8_000);
  // The window is looked at once, after the quick tries.
  assert.deepEqual([...session.powered], ["on", "on", "on", "on", "on", "show"]);
  await pass(59_000);
  assert.equal(session.powered.length, 6);
  await pass(1_000);
  assert.equal(session.powered.length, 7);
  // An hour after the page's word the screen still has no power.
  await pass(59 * 60_000);
  assert.deepEqual([session.powered.length, session.powered.slice(6).includes("show"), session.restartedAt], [66, false, undefined]);
  await pass(60_000);
  assert.deepEqual(session.powered.slice(65), ["on", "on", "show"]);
  assert.ok(session.restartedAt !== undefined);
  await pass(10 * 60_000);
  assert.equal(session.powered.length, 68);
  // The log has the quick tries, and one line for all that came after them.
  assert.equal(lines.filter((line) => line.includes("could not be changed (on)")).length, 5, lines.join("\n"));
  assert.equal(lines.filter((line) => line.includes("each minute")).length, 1, lines.join("\n"));
  assert.match(lines.at(-1) ?? "", /powered up after 66 tries/);
});

test("a newer word of the page is followed at once between two of the tries made each minute: dark powers the screen off, and awake has it tried at once again", async (t) => {
  const { session, says, pass, waiting } = await clientPages(t, { powerUpFails: 7 });
  await says({ kind: "awake" });
  await pass(30_000);
  assert.equal(session.powered.length, 6);
  await says({ kind: "dark" });
  await pass(0);
  assert.deepEqual([session.powered.slice(6), waiting()], [["off"], 0]);
  assert.notEqual(session.darkAt, undefined);
  await pass(10 * 60_000);
  assert.deepEqual([session.powered.length, session.restartedAt], [7, undefined]);
  await says({ kind: "awake" });
  await pass(0);
  assert.equal(session.powered.length, 8);
  await says({ kind: "awake" });
  await pass(1_000);
  assert.deepEqual(session.powered.slice(8), ["on"]);
  await pass(2_000);
  assert.deepEqual(session.powered.slice(9), ["on", "show"]);
});

test("a page that goes dark while a power-up is tried again ends the tries, and the screen stays off", async (t) => {
  const { session, says, pass } = await clientPages(t, { powerUpFails: Infinity });
  await says({ kind: "awake" });
  await pass(1_000);
  assert.deepEqual([...session.powered], ["on"]);
  await says({ kind: "dark" });
  await pass(60_000);
  assert.deepEqual([...session.powered], ["on", "off"]);
  assert.equal(session.restartedAt, undefined);
  // Said while a try is under way, it is followed as soon as that try has failed.
  const during = await clientPages(t, { powerUpFails: Infinity, powerTakes: 500 });
  await during.says({ kind: "awake" });
  await during.says({ kind: "dark" });
  await during.pass(1_100);
  assert.deepEqual([...during.session.powered], ["on", "off"]);
});

test("a page server that closes ends the tries of a power-up and the wait between them, so that the client can start again at once", async (t) => {
  for (const underWay of [false, true]) {
    const { session, says, pass, close, waiting } = await clientPages(t, { powerUpFails: Infinity, powerTakes: underWay ? 500 : 0 });
    await says({ kind: "awake" });
    await pass(100);
    assert.equal(waiting(), 1);
    await close();
    // A try that is under way may finish.
    await pass(underWay ? 400 : 0);
    assert.equal(waiting(), 0, underWay ? "closed during a try" : "closed between two");
    await pass(60_000);
    assert.deepEqual([[...session.powered], session.restartedAt], [["on"], undefined]);
  }
});

test("a power-off that fails is tried again until the screen is off, since the page it hid does not say again that it is dark", async (t) => {
  const once = await clientPages(t, { powerOffFails: 1 });
  await once.says({ kind: "dark" });
  await once.pass(60_000);
  assert.deepEqual([[...once.session.powered], once.waiting()], [["off", "off"], 0]);
  // For minutes, as a power-up is: a few times quickly, and then each minute.
  const { session, says, pass, lines, waiting } = await clientPages(t, { powerOffFails: 9 });
  await says({ kind: "dark" });
  await pass(8_000);
  assert.equal(session.powered.length, 5);
  await pass(59_000);
  assert.equal(session.powered.length, 5);
  await pass(4 * 60_000 + 1_000);
  assert.deepEqual([[...session.powered], waiting()], [Array(10).fill("off"), 0]);
  await pass(60 * 60_000);
  assert.equal(session.powered.length, 10);
  assert.equal(lines.filter((line) => line.includes("could not be changed (off)")).length, 5, lines.join("\n"));
  assert.equal(lines.filter((line) => line.includes("each minute")).length, 1, lines.join("\n"));
  assert.match(lines.at(-1) ?? "", /powered off after 10 tries/);
});

test("a page that opens itself again each minute behind a power-off that fails, and says its settings each time, neither ends the tries nor begins them anew; the word of awake ends them in the morning", async (t) => {
  for (const pages of [false, true]) {
    const { session, says, pass, waiting } = await clientPages(t, { powerOffFails: Infinity });
    await says({ kind: "dark" });
    await pass(8_000);
    assert.equal(session.powered.length, 5);
    for (let minutes = 0; minutes < 10; minutes++) {
      await pass(30_000);
      if (pages) await says({ kind: "heartbeat", settings });
      await pass(30_000);
    }
    assert.deepEqual([[...session.powered], waiting()], [Array(15).fill("off"), 1], pages ? "with a new page each minute" : "with the same page");
    await says({ kind: "awake" });
    await pass(10 * 60_000);
    assert.deepEqual([session.powered.slice(15), waiting()], [["on", "show"], 0]);
  }
});

test("a touch between two tries of a power-off ends them, though the page hidden by it says nothing of the touch, and a later dark is followed anew", async (t) => {
  for (const before of [1_000, 30_000]) {
    const { session, says, pass, watcher, touch, waiting } = await clientPages(t, { powerOffFails: 6 });
    await says({ kind: "dark" });
    await pass(before);
    const tries = session.powered.length;
    touch();
    await pass(10_000);
    assert.ok(!session.powered.slice(tries).includes("off"), "tried during the touch");
    watcher.there = true;
    await pass(10 * 60_000);
    assert.deepEqual([session.powered.slice(tries), waiting()], [["on", "show"], 0]);
    await says({ kind: "dark" });
    await pass(30 * 60_000);
    assert.deepEqual(session.powered.slice(tries + 2), Array(7 - tries).fill("off"));
  }
});

test("a touch during a try of a power-off leaves the screen on, also when the try succeeds, with the window shown once the touch is over", async (t) => {
  for (const [powerOffFails, during, tries] of [[1, 2_600, 2], [0, 100, 1]] as const) {
    const { session, says, pass, watcher, touch, waiting } = await clientPages(t, { powerOffFails, powerTakes: 500 });
    await says({ kind: "dark" });
    await pass(during);
    assert.equal(session.powered.length, tries);
    touch();
    await pass(5_000);
    assert.deepEqual(session.powered.slice(tries), ["on"], "the window is shown during the touch");
    watcher.there = true;
    await pass(10 * 60_000);
    assert.deepEqual([session.powered.slice(tries), waiting()], [["on", "show"], 0]);
  }
  // The try that fails as somebody touches the screen is the last one.
  const failed = await clientPages(t, { powerOffFails: Infinity, powerTakes: 500 });
  await failed.says({ kind: "dark" });
  await failed.pass(100);
  failed.touch();
  failed.watcher.there = true;
  await failed.pass(10 * 60_000);
  assert.deepEqual([[...failed.session.powered], failed.waiting()], [["off", "on", "show"], 0]);
});

test("a touch just before a hidden page says that it is dark keeps the screen on, however long the touch goes on", async (t) => {
  for (const goesOn of [0, 5_000]) {
    const { session, says, pass, watcher, touch } = await clientPages(t);
    touch();
    await pass(200);
    await says({ kind: "dark" });
    await pass(goesOn);
    watcher.there = true;
    await pass(10 * 60_000);
    assert.ok(!session.powered.includes("off"), `powered ${session.powered.join(", ")}`);
  }
});

test("a power-up that goes on failing has the window looked at after the quick tries, since the screen may be lit and only not be read", async (t) => {
  const { session, says, pass } = await clientPages(t, { powerUpFails: 7 });
  await says({ kind: "awake" });
  await pass(8_000);
  assert.deepEqual([...session.powered], ["on", "on", "on", "on", "on", "show"]);
  await pass(10 * 60_000);
  assert.deepEqual(session.powered.slice(6), ["on", "on", "on", "show"]);
});

test("neither a touch from before the page went dark nor a watching that starts again ends the tries of a power-off, and nothing is tried while no touch would be seen", async (t) => {
  const { session, says, pass, watcher, touch } = await clientPages(t, { powerOffFails: 1 });
  touch();
  await pass(5_000);
  watcher.there = true;
  await says({ kind: "dark" });
  await pass(0);
  watcher.there = false;
  await pass(60_000);
  assert.deepEqual([...session.powered], ["off"]);
  watcher.there = true;
  await pass(60_000);
  assert.deepEqual([...session.powered], ["off", "off"]);
});

test("a page that is awake, or a page server that closes, ends the tries of a power-off and leaves no wait behind", async (t) => {
  for (const before of [1_500, 30_000]) {
    const awake = await clientPages(t, { powerOffFails: Infinity });
    await awake.says({ kind: "dark" });
    await awake.pass(before);
    const tries = awake.session.powered.length;
    await awake.says({ kind: "awake" });
    await awake.pass(10 * 60_000);
    assert.deepEqual([awake.session.powered.slice(tries), awake.waiting()], [["on", "show"], 0]);
    const closed = await clientPages(t, { powerOffFails: Infinity });
    await closed.says({ kind: "dark" });
    await closed.pass(before);
    await closed.close();
    await closed.pass(10 * 60_000);
    assert.deepEqual([closed.session.powered.length, closed.waiting()], [tries, 0]);
  }
});

test("a page that goes dark just after one of the tries made each minute has the screen powered off no sooner than a second after that try", async (t) => {
  const { session, says, pass } = await clientPages(t, { powerUpFails: Infinity });
  await says({ kind: "awake" });
  await pass(68_000);
  assert.equal(session.powered.length, 7);
  await pass(5);
  await says({ kind: "dark" });
  await pass(994);
  assert.deepEqual(session.powered.slice(6), ["on"]);
  await pass(1);
  assert.deepEqual(session.powered.slice(6), ["on", "off"]);
});

test("a page server that closes between two of the tries made each minute, or during one, leaves no wait behind and makes no further try", async (t) => {
  for (const underWay of [false, true]) {
    const { session, says, pass, close, waiting } = await clientPages(t, { powerUpFails: Infinity, powerTakes: underWay ? 500 : 0 });
    await says({ kind: "awake" });
    // The fifth try ends after 8 seconds, or 10.5 with the time each takes, and the look at the window after it 0.5 more. The sixth begins a minute later.
    await pass(underWay ? 71_100 : 30_000);
    assert.deepEqual([session.powered.length, waiting()], [underWay ? 7 : 6, 1]);
    await close();
    await pass(underWay ? 400 : 0);
    assert.equal(waiting(), 0, underWay ? "closed during a try" : "closed between two");
    const powered = session.powered.length;
    await pass(10 * 60_000);
    assert.deepEqual([session.powered.length, session.restartedAt], [powered, undefined]);
  }
});

test("a page server that closes powers the screen off no more: neither once a touch would be seen, nor for a page that went dark within a second of a change, or during one", async (t) => {
  const unwatched = await clientPages(t, { watched: false });
  await unwatched.says({ kind: "dark" });
  await unwatched.pass(2_000);
  assert.equal(unwatched.waiting(), 1);
  await unwatched.close();
  const watchedAgain = await clientPages(t, { watched: false });
  await watchedAgain.says({ kind: "dark" });
  await watchedAgain.pass(2_000);
  watchedAgain.watcher.there = true;
  await watchedAgain.close();
  const soonAfter = await clientPages(t);
  await soonAfter.says({ kind: "awake" });
  await soonAfter.says({ kind: "dark" });
  assert.equal(soonAfter.waiting(), 1);
  await soonAfter.close();
  const during = await clientPages(t, { powerTakes: 500 });
  await during.says({ kind: "awake" });
  await during.says({ kind: "dark" });
  await during.close();
  // What is under way may finish: the power-up, and the window being shown.
  await during.pass(1_000);
  for (const [what, client, powered] of [["unwatched", unwatched, []], ["watched again", watchedAgain, []], ["soon after", soonAfter, ["on", "show"]], ["during", during, ["on", "show"]]] as const) {
    await client.pass(0);
    assert.equal(client.waiting(), 0, what);
    client.watcher.there = true;
    await client.pass(60_000);
    assert.deepEqual([[...client.session.powered], client.session.darkAt], [powered, undefined], what);
    assert.ok(!client.lines.some((line) => line.includes("went dark")), client.lines.join("\n"));
  }
  // Nor does it begin a power-up: the next client makes one as it starts, and would only wait for this one.
  const awake = await clientPages(t);
  await awake.says({ kind: "dark" });
  await awake.says({ kind: "awake" });
  await awake.close();
  await awake.pass(60_000);
  assert.deepEqual([...awake.session.powered], ["off"]);
});

test("the session's own clock leaves no timer behind for a wait that is ended", async () => {
  const { clock } = idleLinkOf({ HOME: "/nonexistent" });
  const timers = () => process.getActiveResourcesInfo().filter((name) => name === "Timeout").length;
  const before = timers();
  const ending = new AbortController();
  const waited = clock.wait(2_000, ending.signal);
  assert.equal(timers(), before + 1);
  ending.abort();
  assert.equal(timers(), before);
  await waited;
  await clock.wait(2_000, ending.signal);
});

test("a disk or a runtime directory that takes nothing keeps the screen neither from going off nor from coming on, and is said", async (t) => {
  const { session, says, pass, lines } = await clientPages(t, { fullDisk: true });
  assert.equal((await says({ kind: "heartbeat", settings })).status, 204);
  await says({ kind: "dark" });
  await pass(2_000);
  await says({ kind: "awake" });
  await pass(2_000);
  assert.deepEqual([...session.powered], ["off", "on", "show"]);
  assert.ok(lines.some((line) => line.includes("ENOSPC")));
});

test("the journal has a line for each change of the screen and none for each post", async (t) => {
  const { says, pass, lines } = await clientPages(t);
  for (let round = 0; round < 20; round++) {
    await says({ kind: "dark" });
    await says({ kind: "awake" });
  }
  await pass(5_000);
  assert.ok(lines.length > 0 && lines.length <= 3, lines.join("\n"));
});

test("the screen is not powered off while nothing watches for the touch that is to wake it: the page stays black on a lit screen, and that is said once", async (t) => {
  const { session, says, pass, lines } = await clientPages(t, { watched: false });
  await says({ kind: "dark" });
  await pass(60_000);
  assert.deepEqual([[...session.powered], session.darkAt], [[], undefined]);
  assert.equal(lines.filter((line) => line.includes("nothing watches")).length, 1, lines.join("\n"));
  await says({ kind: "awake" });
  await pass(2_000);
  assert.deepEqual([...session.powered], ["on", "show"]);
});

test("a page that goes dark in the seconds in which the watching starts again has the screen powered off once it has, unless the page is awake by then", async (t) => {
  for (const awake of [false, true]) {
    const { session, says, pass, watcher } = await clientPages(t, { watched: false });
    await says({ kind: "dark" });
    await pass(5_000);
    if (awake) await says({ kind: "awake" });
    watcher.there = true;
    await pass(3_000);
    assert.deepEqual([...session.powered], awake ? ["on", "show"] : ["off"]);
  }
});

test("Screensaver only with night hours is taken, and kept as it was sent", async (t) => {
  const { session, says } = await clientPages(t);
  const nightOnly: KioskIdleSettings = { darkAfterMinutes: null, nightHours: { from: "22:00", to: "06:30", timezone: "America/Chicago" } };
  assert.equal((await says({ kind: "heartbeat", settings: nightOnly })).status, 204);
  assert.deepEqual(session.remembered, nightOnly);
});

test("idle settings that are refused are said in the log with the reason, once for the same refusal and with nothing of what was posted, and the settings kept before stay in force", async (t) => {
  const { session, says, send, lines } = await clientPages(t);
  await says({ kind: "heartbeat", settings });
  const badTime = { kind: "heartbeat", settings: { darkAfterMinutes: 98765, nightHours: null } };
  for (let minute = 0; minute < 5; minute++) assert.equal((await says(badTime)).status, 400);
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0]!, /idle settings.*refused.*darkAfterMinutes.*kept before stay in force/);
  assert.doesNotMatch(lines[0]!, /98765/);
  // Another reason is another refusal.
  assert.equal((await says({ kind: "heartbeat", settings: { darkAfterMinutes: 5, nightHours: { from: "SECRET\n", to: "06:00", timezone: "SECRET\n" } } })).status, 400);
  assert.equal(lines.length, 2);
  assert.match(lines[1]!, /nightHours/);
  assert.doesNotMatch(lines[1]!, /SECRET|\n/);
  assert.equal((await says({ kind: "heartbeat", settings: { darkAfterMinutes: 5, nightHours: { from: "21:47", to: "06:13", timezone: "SECRET\n" } } })).status, 400);
  assert.equal(lines.length, 3);
  assert.match(lines[2]!, /timezone of nightHours/);
  assert.doesNotMatch(lines[2]!, /SECRET|\n|21:47|06:13/);
  // So is the first one again once settings have been taken, and only then.
  await says(badTime);
  assert.equal(lines.length, 3);
  await says({ kind: "heartbeat", settings });
  await says(badTime);
  assert.equal(lines.length, 4);
  assert.deepEqual(session.remembered, settings);
  // A refused origin writes nothing.
  await send({ origin: "https://elsewhere.example", body: JSON.stringify(badTime) });
  assert.equal(lines.length, 4);
});

test("whatever idle settings the administrator can save, the client takes what the page says of them", async (t) => {
  const { session, send, lines } = await clientPages(t);
  for (const whenIdle of idleChoices) {
    for (let darkAfterMinutes: number = idleMinutes.min; darkAfterMinutes <= idleMinutes.max; darkAfterMinutes += darkAfterMinutes < 5 ? 1 : 205) {
      const said = kioskIdleSettings({ whenIdle, screensaverAfterMinutes: 1, darkAfterMinutes });
      assert.equal((await send({ body: JSON.stringify({ kind: "heartbeat", settings: said }) })).status, 204, JSON.stringify(said));
      assert.deepEqual(session.remembered, said);
      assert.equal(said.darkAfterMinutes, whenIdle === "screensaver" ? null : darkAfterMinutes);
    }
  }
  assert.equal(session.remembered?.darkAfterMinutes, idleMinutes.max);
  for (const timezone of householdTimezones) {
    const said = kioskIdleSettings({ ...defaultIdleSettings, nightHours: { from: "23:59", to: "00:00", timezone } });
    assert.equal((await send({ body: JSON.stringify({ kind: "heartbeat", settings: said }) })).status, 204, timezone);
    assert.deepEqual(session.remembered?.nightHours, { from: "23:59", to: "00:00", timezone });
  }
    assert.deepEqual(lines, []);
});

test("a page's sign of life and its leaving reach the watch over Firefox and nothing else: neither the settings, nor the backstop, nor the screen (#512)", async (t) => {
  const { session, says, signs } = await clientPages(t);
  assert.equal((await says({ kind: "alive", page: "p1" })).status, 204);
  assert.equal((await says({ kind: "leaving", page: "p1" })).status, 204);
  assert.deepEqual([signs, session], [["alive p1", "left p1"], untouched]);
});

test("a sign of life with no id of its page, or with one that is none, is refused: the client could not tell whose it is (#512)", async (t) => {
  const { says, signs } = await clientPages(t);
  for (const kind of ["alive", "leaving"]) for (const page of [undefined, null, 1, "", "a b", "p".repeat(65)]) assert.equal((await says({ kind, page })).status, 400, `${kind} ${page}`);
  assert.deepEqual(signs, []);
});

test("the client's own pages count as ones that say nothing: the setup screen, and the start page that sends Firefox to the server (#512)", async (t) => {
  const { origin, signs } = await clientPages(t);
  for (const path of ["/", "/setup"]) await fetch(origin + path, { redirect: "manual" });
  assert.deepEqual(signs, ["left", "left"]);
});

test("a client that starts after a Firefox that hung leaves a screen without power off, tells the backstop, and has the window hidden with the page's first word, whichever it is (#512)", async (t) => {
  for (const first of [{ kind: "heartbeat", settings }, { kind: "alive", page: "p1" }, { kind: "no settings" }]) {
    const { session, says, clientStarted, pass, now } = await clientPages(t, { off: true });
    const started = now();
    await clientStarted(true);
    await pass(10_000);
    assert.deepEqual([session.powered, session.darkStartAt, session.restartedAt, session.darkAt], [[], started, undefined, undefined]);
    await says(first);
    await says({ kind: "alive", page: "p1" });
    await pass(10_000);
    assert.deepEqual([session.powered, session.restartedAt, session.darkAt], [["off"], undefined, undefined], first.kind);
  }
});

test("a client that starts after a Firefox that hung lights and shows a screen that is on, or cannot be read, and so does any other client that starts, also with the screen off (#512)", async (t) => {
  for (const [afterHang, off] of [[true, false], [false, true]] as const) {
    const { session, clientStarted, says, pass } = await clientPages(t, { off });
    await clientStarted(afterHang);
    await says({ kind: "alive", page: "p1" });
    await pass(10_000);
    assert.deepEqual([session.powered, session.darkStartAt], [["on", "show"], undefined]);
    assert.notEqual(session.restartedAt, undefined);
  }
});

test("a client that cannot tell the backstop that it starts behind a screen without power lights it, as the backstop would not as the night ends (#512)", async (t) => {
  const { session, clientStarted, pass } = await clientPages(t, { off: true, fullDisk: true });
  await clientStarted(true);
  await pass(10_000);
  assert.deepEqual(session.powered, ["on", "show"]);
});

test("a touch while Firefox starts behind a screen without power wins: its page's first word hides nothing (#512)", async (t) => {
  const { session, clientStarted, says, pass, touch } = await clientPages(t, { off: true });
  await clientStarted(true);
  await pass(3_000);
  touch();
  await pass(3_000);
  await says({ kind: "alive", page: "p1" });
  await pass(10_000);
  assert.deepEqual(session.powered, []);
});

test("a page that says that it is awake, as its first word behind a screen without power, has it lit (#512)", async (t) => {
  const { session, clientStarted, says, pass } = await clientPages(t, { off: true });
  await clientStarted(true);
  await says({ kind: "awake" });
  await says({ kind: "alive", page: "p1" });
  await pass(10_000);
  assert.deepEqual(session.powered, ["on", "show"]);
});

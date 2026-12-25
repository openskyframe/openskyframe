// SPIKE #374, throwaway, CI only: what the kiosk session and its Firefox do, for the questions of the spike. Each
// probe reports what it saw and goes on; the run fails only when the probe itself cannot run. Started by
// spike-374/probe-in-systemd.sh in the booted kiosk session, with the client's wall page of the saved server shown.
//
//   node spike-374/probe.ts <BiDi port> <command that runs a program in the kiosk session> <server origin> <container>
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const pause = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
const [portText, sessionCommand, origin, container] = process.argv.slice(2);
if (!portText || !sessionCommand || !origin || !container) {
  console.error("Usage: node spike-374/probe.ts <BiDi port> <session command> <server origin> <container>");
  process.exit(2);
}
const [program, ...programArgs] = sessionCommand.split(/\s+/).filter(Boolean);
const say = (line: string) => console.log(`[spike-374 ${new Date().toISOString().slice(11, 19)}] ${line}`);

async function inSession(args: string[]) {
  try {
    const { stdout, stderr } = await run(program as string, [...programArgs, ...args], { timeout: 60_000 });
    return { ok: true, out: (stdout + stderr).trim() };
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; code?: unknown };
    return { ok: false, out: `${failed.stdout ?? ""}${failed.stderr ?? ""}`.trim() || `exit ${String(failed.code)}` };
  }
}
async function inContainer(args: string[]) {
  const { stdout } = await run("docker", ["exec", container as string, ...args], { timeout: 60_000 }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? "" }));
  return stdout.trim();
}

class BiDi {
  private next = 0;
  private readonly waiting = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
  private readonly socket: WebSocket;
  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number; type?: string; result?: unknown; error?: string; message?: string };
      const asked = message.id === undefined ? undefined : this.waiting.get(message.id);
      if (!asked) return;
      this.waiting.delete(message.id as number);
      if (message.type === "error") asked.reject(new Error(`${message.error}: ${message.message}`));
      else asked.resolve(message.result);
    });
  }
  static async open(port: number) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/session`);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error("no BiDi")), { once: true });
    });
    const session = new BiDi(socket);
    await session.send("session.new", { capabilities: {} });
    return session;
  }
  send(method: string, params: object) {
    const id = this.next += 1;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} took over 30 s`)), 30_000);
      this.waiting.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value); }, reject: (error) => { clearTimeout(timer); reject(error); } });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(context: string, expression: string) {
    const { result } = await this.send("script.evaluate", { expression, target: { context }, awaitPromise: true, resultOwnership: "none" }) as
      { result: { value?: unknown } };
    return typeof result.value === "string" ? result.value : JSON.stringify(result.value ?? null);
  }
  async end() {
    await this.send("session.end", {}).catch(() => undefined);
    this.socket.close();
  }
}

const session = await BiDi.open(Number(portText));
const { contexts } = await session.send("browsingContext.getTree", { maxDepth: 0 }) as { contexts: { context: string; url: string }[] };
const page = contexts.find(({ url }) => url.startsWith(origin as string));
if (!page) throw new Error(`no page of ${origin}: ${contexts.map(({ url }) => url).join(", ")}`);
const context = page.context;
const inPage = (expression: string) => session.evaluate(context, expression).catch((error: Error) => `evaluate failed: ${error.message}`);
say(`page ${page.url}; ${await inPage("navigator.userAgent")}`);

// A recorder in the page: every visibility, focus and resize change, and a timer's ticks, kept in the page.
await inPage(`(() => {
  const log = window.spike374 = { events: [], ticks: 0, start: Date.now() };
  const note = (what) => log.events.push(Math.round((Date.now() - log.start) / 100) / 10 + "s " + what + " vis=" + document.visibilityState + " focus=" + document.hasFocus() + " h=" + innerHeight);
  document.addEventListener("visibilitychange", () => note("visibilitychange"));
  addEventListener("blur", () => note("window blur"));
  addEventListener("focus", () => note("window focus"));
  addEventListener("resize", () => note("resize"));
  addEventListener("pagehide", () => note("pagehide"));
  setInterval(() => { log.ticks += 1; }, 250);
  log.raf = 0; const frame = () => { log.raf += 1; requestAnimationFrame(frame); }; requestAnimationFrame(frame);
  return "recording";
})()`);
const state = () => inPage(`JSON.stringify({ vis: document.visibilityState, focus: document.hasFocus(), h: innerHeight, ticks: spike374.ticks, raf: spike374.raf })`);
const events = () => inPage(`JSON.stringify(spike374.events.splice(0))`);
const windows = async () => (await inSession(["wlrctl", "toplevel", "list"])).out.replaceAll("\n", "; ");

// Probe A: the client's own page server on the loopback address, asked by the wall page of the saved server.
say("A. loopback: the wall page posts its idle settings to http://127.0.0.1:47380/spike-374/idle");
for (const [label, init] of [
  ["text/plain (no preflight)", `{ method: "POST", body: JSON.stringify({ screensaverMinutes: 10, darkMinutes: 360, night: ["22:00", "06:30"] }) }`],
  ["application/json (preflight)", `{ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ darkMinutes: 2 }) }`],
] as const) {
  const outcome = await inPage(`fetch("http://127.0.0.1:47380/spike-374/idle", ${init}).then(async (r) => "status " + r.status + ": " + await r.text(), (e) => "rejected: " + e)`);
  say(`A. ${label}: ${outcome}`);
}
say(`A. what the session saved: ${await inContainer(["sh", "-c", "cat ~openskyframe-kiosk/.config/openskyframe-client/spike-374-idle.json 2>&1"])}`);
say(`A. a page of another origin (the client's own start page origin cannot be used; data: URL tab): ${await (async () => {
  const created = await session.send("browsingContext.create", { type: "tab" }) as { context: string };
  await session.send("browsingContext.navigate", { context: created.context, url: "data:text/html,<p>other</p>", wait: "complete" }).catch(() => undefined);
  const outcome = await session.evaluate(created.context, `fetch("http://127.0.0.1:47380/spike-374/idle", { method: "POST", body: "{}" }).then((r) => "status " + r.status, (e) => "rejected: " + e)`).catch((error: Error) => error.message);
  await session.send("browsingContext.close", { context: created.context }).catch(() => undefined);
  await session.send("browsingContext.activate", { context }).catch(() => undefined);
  return outcome;
})()}`);

// Probe B: a signal in the window labwc lists: the page's title.
say("B. title: the page sets its title, and the session reads labwc's list of windows");
const title = await inPage(`document.title`);
await inPage(`(document.title = "osf-idle 10 360 22:00-06:30", "set")`);
await pause(1_000);
say(`B. labwc lists: ${await windows()}`);
await inPage(`(document.title = ${JSON.stringify(title)}, "restored")`);

// Probe C: is the page told it is hidden when its window is minimized, and when the display is powered down?
say(`C. visibility; before: ${await state()} windows: ${await windows()}`);
await inSession(["wlrctl", "toplevel", "minimize", "app_id:firefox-esr"]);
await pause(3_000);
say(`C. minimized 3 s: ${await state()} events ${await events()} windows: ${await windows()}`);
await inSession(["wlopm", "--off", "*"]);
const ticksAtOff = JSON.parse(await state()) as { ticks: number; raf: number };
await pause(20_000);
const off = JSON.parse(await state()) as { ticks: number; raf: number };
say(`C. minimized and powered down 20 s: ${JSON.stringify(off)}; timer ticks in 20 s: ${off.ticks - ticksAtOff.ticks} (80 unthrottled), frames: ${off.raf - ticksAtOff.raf}; events ${await events()}; wlopm: ${(await inSession(["wlopm"])).out}`);
// The end of night hours: the session powers the display up and shows the window, with no input.
await inSession(["wlopm", "--on", "*"]);
await pause(2_000);
say(`C. powered up, still minimized: ${await state()} events ${await events()}`);
await inSession(["/usr/lib/openskyframe-client/display-power", "show"]);
await pause(3_000);
say(`C. display-power show, no input: ${await state()} events ${await events()} windows: ${await windows()}`);
// Powered down with the window left shown, as the page's own dark would be.
await inSession(["wlopm", "--off", "*"]);
await pause(5_000);
say(`C. powered down, window shown, 5 s: ${await state()} events ${await events()}`);
await inSession(["wlopm", "--on", "*"]);
await pause(2_000);
say(`C. powered up again: ${await state()} events ${await events()}`);

// Probe D: the on-screen keyboard, when a focused field gives up focus as the screensaver's releaseField does.
say("D. on-screen keyboard");
const fullHeight = (JSON.parse(await state()) as { h: number }).h;
const waitHeight = async (wanted: (height: number) => boolean, seconds: number) => {
  const deadline = Date.now() + seconds * 1_000;
  const started = Date.now();
  for (;;) {
    const height = (JSON.parse(await state()) as { h: number }).h;
    if (wanted(height)) return `h=${height} after ${((Date.now() - started) / 1000).toFixed(1)} s`;
    if (Date.now() > deadline) return `NOT within ${seconds} s (h=${height})`;
    await pause(250);
  }
};
const placeField = `(() => { const f = document.createElement("input"); f.id = "spike-374-field"; f.type = "text"; f.style.position = "absolute"; f.style.top = "40px"; f.style.left = "10px"; document.body.append(f); f.focus({ preventScroll: true }); return document.activeElement === f ? "focused" : "not focused"; })()`;
say(`D. field focused: ${await inPage(placeField)}; keyboard up: ${await waitHeight((h) => h < fullHeight, 60)}`);
await inPage(`(document.getElementById("spike-374-field").blur(), "blurred")`);
say(`D. field.blur() (releaseField): keyboard gone: ${await waitHeight((h) => h === fullHeight, 20)}; events ${await events()}`);
await inPage(`(document.getElementById("spike-374-field").focus({ preventScroll: true }), "focused again")`);
say(`D. focus given back (as on wake): keyboard up: ${await waitHeight((h) => h < fullHeight, 30)}`);
await inSession(["wlrctl", "toplevel", "minimize", "app_id:firefox-esr"]);
await pause(3_000);
say(`D. window minimized with the field focused: squeekboard layer? windows ${await windows()}; page ${await state()}; events ${await events()}`);
await inSession(["/usr/lib/openskyframe-client/display-power", "show"]);
say(`D. window shown again: keyboard ${await waitHeight((h) => h < fullHeight, 20)}; active element ${await inPage("document.activeElement?.id || document.activeElement?.tagName")}`);
await inPage(`(document.getElementById("spike-374-field").remove(), "removed")`);
say(`D. field removed: ${await waitHeight((h) => h === fullHeight, 20)}`);

// Probe E: swayidle and ext-idle-notify: does a programmatic power-up without input arm the idle timeout again?
say("E. swayidle: timeout 4 s, the display powered up without input after it");
await inContainer(["sh", "-c", "rm -f /tmp/spike-374-idle.log"]);
const swayidle = inSession(["timeout", "40", "swayidle", "-w", "timeout", "4", "echo idled $(date +%s) >>/tmp/spike-374-idle.log", "resume", "echo resumed $(date +%s) >>/tmp/spike-374-idle.log"]);
await pause(7_000);
await inSession(["wlopm", "--on", "*"]);
await inSession(["/usr/lib/openskyframe-client/display-power", "show"]);
await pause(12_000);
const beforeInput = await inContainer(["sh", "-c", "cat /tmp/spike-374-idle.log 2>&1"]);
say(`E. 19 s with no input, the display powered up at 7 s: ${beforeInput.replaceAll("\n", "; ")}`);
await inSession(["wlrctl", "pointer", "move", "5", "5"]);
await pause(8_000);
say(`E. a pointer move, then 8 s: ${(await inContainer(["sh", "-c", "cat /tmp/spike-374-idle.log 2>&1"])).replaceAll("\n", "; ")}`);
await swayidle;
// Does the idle time count a page that keeps itself awake? Firefox's idle inhibitor for a playing video or the
// Screen Wake Lock API, which labwc honours through idle-inhibit-unstable-v1.
say(`E. wake lock in the page: ${await inPage(`("wakeLock" in navigator) ? navigator.wakeLock.request("screen").then(() => "granted", (e) => "refused: " + e) : "no navigator.wakeLock"`)}`);

say(`final windows: ${await windows()}; wlopm: ${(await inSession(["wlopm"])).out}`);
await session.end();
say("done");

// The log audit (#254): what the server and the packaged client write to their logs as requests fail, as they fail to
// start and as they crash holds nothing of the household and no secret. That nobody adds a line that writes a value
// unseen is told by `test/source-contract.test.ts`, which holds the list of every value a line of output carries.
import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { approvalFields, displayIdlePath, idleFields, passwordChangeFields, passwordChangePath } from "../src/admin-view.ts";
import { readClientConfiguration } from "../src/client/client-configuration.ts";
import { idleLink } from "../src/client/idle-link.ts";
import { runDisplayPower } from "../src/client/idle-session.ts";
import { waitingDisplaysPerAddress } from "../src/display-pairing.ts";
import { errorName, ownWords } from "../src/error-name.ts";
import { nodeVersionRefusal } from "../src/node-runtime.ts";
import { prepareIntegrationSecretStore } from "../src/integration-secret-store.ts";
import { operationalLog } from "../src/operational-log.ts";
import { startHttpsListener } from "../src/server.ts";
import { keptSetupCode } from "../src/setup-code.ts";
import { wallPinField } from "../src/wall-pin.ts";
import { withDatabase } from "./recorded-household.ts";
import { postedBy, withFields, type Fields } from "./series-fixture.ts";
import { testCertificates } from "./test-certificates.ts";
import { guardInPlace, killedUnstarted, unstartedKillGuard } from "./unstarted-kill-guard.ts";

const scratch = mkdtempSync(join(tmpdir(), "openskyframe-log-audit-"));
const certificates = testCertificates(scratch);
const ca = readFileSync(certificates.caPath);
after(() => rmSync(scratch, { recursive: true, force: true }));

/** A listener whose handler answers every request as given, with the lines it logged at a fixed time. */
async function listening(t: { after(done: () => Promise<void>): void }, handle: (request: Request) => Promise<Response>, now?: () => number) {
  const lines: string[] = [];
  const log = operationalLog((line) => lines.push(line), () => Date.UTC(2027, 5, 11, 14, 30));
  const listener = await startHttpsListener({ host: "127.0.0.1", port: 0, ...certificates, log, now }, () => ({ handle, close() {} }));
  t.after(() => listener.close());
  const ask = (path: string, body?: string) => new Promise<number>((resolve, reject) => {
    const asked = httpsRequest(listener.origin, {
      path, ca, agent: false, method: body === undefined ? "GET" : "POST", headers: { Cookie: "session=MARKER-COOKIE" },
    }, (reply) => {
      reply.on("error", () => resolve(0));
      reply.on("close", () => resolve(reply.statusCode ?? 0));
      reply.resume();
    });
    asked.on("error", reject);
    asked.end(body);
  });
  return { lines, ask, origin: listener.origin };
}

const failing = async () => { throw new Error("MARKER-ERROR-TEXT"); };

test("a request the server could not complete is logged with its time, path and status and the kind of error, and nothing of its query, body, cookie or the error's text", { timeout: 5_000 }, async (t) => {
  const { lines, ask } = await listening(t, failing);

  assert.equal(await ask("/wall/events?title=MARKER-QUERY", "title=MARKER-BODY"), 500);

  assert.deepEqual(lines, ["2027-06-11T14:30:00.000Z step=request outcome=failed path=/wall/events status=500 error=Error"]);
});

test("the path of a failed request at an address the server does not serve is logged as one fixed word, whatever it holds", { timeout: 5_000 }, async (t) => {
  const { lines, ask } = await listening(t, failing);

  const addresses = [
    "/MARKER-TITLE", "/wall/events/MARKER-TITLE", "/wall%0A2027-06-11%20step=start", "/wall/calendar%1B[2J", "/WALL", "/wall/", "/constructor",
    "/wall/calendar/../MARKER",
  ];
  for (const address of addresses) assert.equal(await ask(address), 500, address);

  assert.deepEqual(lines, addresses.map(() => "2027-06-11T14:30:00.000Z step=request outcome=failed path=not-served status=500 error=Error"));
});

test("a reply of status 500 is logged as a failed request, and a refusal or a page that is not there is not", { timeout: 5_000 }, async (t) => {
  const { lines, ask } = await listening(t, async (request) => new Response("MARKER", { status: Number(new URL(request.url).searchParams.get("status")) }));

  for (const status of [200, 400, 401, 404, 409, 503, 500]) assert.equal(await ask(`/admin?status=${status}`), status);

  assert.deepEqual(lines, ["2027-06-11T14:30:00.000Z step=request outcome=failed path=/admin status=500"]);
});

test("a reply that fails after it has begun is logged as cut short, and a browser that goes away is not logged", { timeout: 5_000 }, async (t) => {
  let cancelled!: () => void;
  const gone = new Promise<void>((resolve) => { cancelled = resolve; });
  const { lines, ask, origin } = await listening(t, async (request) => {
    const begun = new TextEncoder().encode("begun");
    if (new URL(request.url).pathname === "/wall/calendar") {
      return new Response(new ReadableStream({
        start: (controller) => controller.enqueue(begun),
        pull: async (controller) => {
          await new Promise((resolve) => { setTimeout(resolve, 50); });
          controller.error(new RangeError("MARKER-ERROR-TEXT"));
        },
      }, { highWaterMark: 1 }));
    }
    return new Response(new ReadableStream({ start: (controller) => controller.enqueue(begun), cancel: () => cancelled() }));
  });

  await ask("/wall/calendar");
  // The browser can see the connection close before the server has logged why; the test's time limit bounds the wait.
  while (lines.length === 0) await new Promise((resolve) => { setTimeout(resolve, 5); });
  assert.deepEqual(lines, ["2027-06-11T14:30:00.000Z step=request outcome=cut-short path=/wall/calendar status=200 error=RangeError"]);

  await new Promise<void>((resolve, reject) => {
    const asked = httpsRequest(new URL("/about", origin), { ca, agent: false }, (reply) => {
      reply.on("error", () => undefined);
      reply.once("data", () => { asked.destroy(); resolve(); });
    });
    asked.on("error", reject);
    asked.end();
  });
  await gone;
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  assert.equal(lines.length, 1);
});

test("a browser that leaves before its reply begins, or while it sends its form, is not logged", { timeout: 10_000 }, async (t) => {
  let asked!: () => void;
  let answer!: () => void;
  let cancelled = 0;
  const { lines, ask, origin } = await listening(t, async (request) => {
    if (new URL(request.url).pathname === "/about") return new Response("here");
    asked();
    await new Promise<void>((resolve) => { answer = resolve; });
    return new Response(new ReadableStream({ cancel: () => { cancelled += 1; } }));
  });
  for (const fields of [undefined, "password=MARKER"]) {
    const reached = new Promise<void>((resolve) => { asked = resolve; });
    const leaving = httpsRequest(new URL("/sign-in", origin), { ca, agent: false, method: fields ? "POST" : "GET" });
    leaving.on("error", () => undefined);
    leaving.end(fields);
    await reached;
    leaving.destroy();
    await wait(50);
    answer();
  }
  const sending = httpsRequest(new URL("/sign-in", origin), { ca, agent: false, method: "POST", headers: { "Content-Length": "100" } });
  sending.on("error", () => undefined);
  sending.write("password=");
  await wait(50);
  sending.destroy();
  await wait(50);

  assert.equal(await ask("/about"), 200);
  assert.deepEqual(lines, []);
  // Each reply nobody waits for is told so, and keeps nothing running.
  assert.equal(cancelled, 2);
});

test("a failed request is logged once: with a form it has not sent whole, and when the reply that says so breaks off too", { timeout: 5_000 }, async (t) => {
  const { lines, ask, origin } = await listening(t, async (request) => {
    if (new URL(request.url).pathname === "/about") throw new Error("MARKER");
    return new Response(new ReadableStream({ start: (controller) => controller.enqueue(new TextEncoder().encode("begun")), pull: (controller) => controller.error(new Error("MARKER")) }, { highWaterMark: 1 }), { status: 500 });
  });
  const unfinished = httpsRequest(new URL("/about", origin), { ca, agent: false, method: "GET", headers: { "Content-Length": "100" } });
  const status = new Promise((resolve) => { unfinished.on("response", (reply) => { reply.resume(); resolve(reply.statusCode); }); });
  unfinished.on("error", () => undefined);
  unfinished.write("MARKER");
  assert.equal(await status, 500);
  unfinished.destroy();
  // The connection can break before the browser has the reply's headers.
  await ask("/admin").catch(() => undefined);
  await wait(50);

  assert.deepEqual(lines.map((line) => line.replace(/^\S+ /, "")), [
    "step=request outcome=failed path=/about status=500 error=Error", "step=request outcome=failed path=/admin status=500",
  ]);
});

test("requests that fail one after another fill no log: after twenty lines in a counted minute, one says that no more are logged, until that minute is over", { timeout: 10_000 }, async (t) => {
  let time = 1_000_000;
  const { lines, ask } = await listening(t, failing, () => time);
  for (let count = 0; count < 25; count++) await ask("/wall/calendar");
  assert.equal(lines.length, 21);
  assert.match(lines[20] ?? "", /step=request outcome=more-not-logged$/);
  time += 59_999;
  await ask("/about");
  assert.equal(lines.length, 21);
  time += 1;
  await ask("/about");
  assert.match(lines[21] ?? "", /outcome=failed path=\/about/);
  // A clock set back does not keep the log silent.
  for (let count = 0; count < 25; count++) await ask("/about");
  time -= 60 * 60_000;
  await ask("/admin");
  assert.match(lines.at(-1) ?? "", /path=\/admin/);
});

test("the package check reads the service's journal whole: a code in it, a journal it cannot read and one without the server's lines each fail", () => {
  const check = (inside: string) => spawnSync("bash", ["-c", `
    set -euo pipefail
    fail() { echo "FAILED: $*" >&2; exit 1; }
    inside() { ${inside}; }
    . "${fileURLToPath(new URL("server-package/journal.sh", import.meta.url))}"
    journal_lacks CODE "the log holds the code"
    echo passed`], { encoding: "utf8", timeout: 10_000, env: { PATH: process.env.PATH } });
  const starting = "echo 'OpenSkyframe 0.1.0 is available at https://127.0.0.1:8443/'";

  assert.equal(check(starting).stdout, "passed\n");
  for (const [inside, why] of [
    [`${starting}; echo CODE; head -c 1000000 /dev/zero | tr '\\0' x`, /the log holds the code/],
    ["echo '-- No entries --'", /holds no line of the server/], [":", /holds no line of the server/], [`${starting}; return 3`, /could not be read/],
  ] as const) {
    const { status, stderr } = check(inside);
    assert.equal(status, 1, inside);
    assert.match(stderr, why);
  }
});

/** A program run to its end by this Node: its exit status and everything it wrote, on both streams. */
function ran(args: string[], environment: Record<string, string> = {}) {
  return new Promise<{ status: number; written: string }>((resolve) => {
    // With no PATH, so that a program of this machine, such as swayidle, is never started.
    execFile(process.execPath, args, { env: { PATH: "/nowhere", ...environment }, timeout: 10_000, killSignal: "SIGKILL" }, (error, stdout, stderr) => {
      resolve({ status: error === null ? 0 : typeof error.code === "number" ? error.code : -1, written: stdout + stderr });
    });
  });
}

const source = (file: string) => fileURLToPath(new URL(`../src/${file}`, import.meta.url));
const skippedWhereNodeIsUnsupported = { skip: nodeVersionRefusal(process.versions.node) };

test("an error is named by its code, its exit status, its signal or its class, and never by a text it carries", () => {
  const circular = new Error("MARKER");
  circular.cause = circular;
  const cases: [unknown, string][] = [
    [Object.assign(new Error("MARKER"), { code: "ENOENT" }), "ENOENT"],
    [Object.assign(new Error("MARKER"), { code: "ERR_SQLITE_ERROR", errcode: 5 }), "ERR_SQLITE_ERROR/5"],
    [Object.assign(new Error("MARKER"), { code: 3, signal: null }), "exit-status-3"],
    [Object.assign(new Error("MARKER"), { code: null, signal: "SIGKILL" }), "SIGKILL"],
    [new RangeError("MARKER"), "RangeError"],
    [Object.assign(new Error("MARKER"), { code: "MARKER with a space" }), "Error"],
    [Object.assign(new Error("MARKER"), { name: "MARKER\nMARKER" }), "Error"],
    [new DOMException("MARKER", "TimeoutError"), "TimeoutError"], [new DOMException("MARKER", "MARKER"), "DOMException"], [Object.assign(new Error("MARKER"), { code: 23 }), "Error"],
    [new Error("MARKER", { cause: Object.assign(new Error("MARKER"), { code: "ENOENT" }) }), "Error:ENOENT"],
    [new Error("MARKER", { cause: new Error("MARKER", { cause: new RangeError("MARKER") }) }), "Error:Error:RangeError"],
    [new Error("MARKER", { cause: "MARKER" }), "Error:no-error-object"], [circular, "Error:Error:Error:Error"],
    [Object.defineProperty(new Error("MARKER"), "code", { get() { throw new Error("MARKER"); } }), "unnamed-error"],
    ["MARKER", "no-error-object"], [undefined, "no-error-object"], [null, "no-error-object"], [{ constructor: { name: "MARKER\n" } }, "Error"],
  ];
  for (const [error, name] of cases) assert.equal(errorName(error), name);
});

test("only a plain Error is taken at its word, as its text is one the source lists, and the kind of what caused it is told with it", () => {
  class Refused extends Error {}
  assert.equal(ownWords(new Error("Set the address.")), "Set the address.");
  assert.equal(ownWords(new Error("The file could not be read.", { cause: Object.assign(new Error("MARKER"), { code: "ENOENT" }) })), "The file could not be read (ENOENT).");
  for (const error of [new Refused("MARKER"), new TypeError("MARKER"), Object.assign(new Error("MARKER"), { code: "ENOENT" }), "MARKER", undefined]) assert.equal(ownWords(error), undefined);
});

test("a client configuration that is not JSON is reported by its file, with nothing of what the file holds", () => {
  const directory = mkdtempSync(join(scratch, "client-"));
  writeFileSync(join(directory, "client.json"), '{"serverAddress": MARKER, "idleMinutes": 5}');
  const reported: string[] = [];

  assert.equal(readClientConfiguration(directory, { report: (line) => reported.push(line) }), undefined);

  assert.deepEqual(reported, [`The OpenSkyframe client's configuration ${join(directory, "client.json")} could not be read, so nothing saved is used: it is not JSON.`]);
});

test("the kiosk session's backstop writes nothing of a client configuration that is not JSON", { timeout: 15_000 }, async () => {
  const home = mkdtempSync(join(scratch, "home-"));
  mkdirSync(join(home, ".config", "openskyframe-client"), { recursive: true });
  writeFileSync(join(home, ".config", "openskyframe-client", "client.json"), '{"serverAddress": MARKER, "idleMinutes": 5}');

  // No process has this ID, so the session is over at once.
  const { status, written } = await ran([...unstartedKillGuard, source("client/kiosk-idle.ts")], { HOME: home, XDG_RUNTIME_DIR: home, LABWC_PID: "999999999" });

  assert.equal(status, 0, written);
  assert.match(written, /^kiosk-idle: the client's saved configuration could not be read \(SyntaxError\)\.$/m);
  assert.match(written, /^kiosk-idle: the idle time could not be read, so the display is never blanked/m);
  assert.doesNotMatch(written, /MARKER/);
  // swayidle could not be started here, so there is nothing to stop.
  assert.ok(written.includes(guardInPlace), written);
  assert.ok(!written.includes(killedUnstarted), written);
});

test("what the client's page server reports of a display that takes no power and of a disk that takes nothing names the kind of error, not its text", async () => {
  const lines: string[] = [];
  const full = () => { throw Object.assign(new Error("ENOSPC: MARKER"), { code: "ENOSPC" }); };
  let tries = 0;
  const link = idleLink({
    remembered: { read: () => undefined, save: full, forget: full }, backstop: { heard: full, dark: full, restart: full, darkStart: full, watched: () => true, wokenSince: () => false },
    // The screen has power at the seventh try, as it is tried until it has.
    displayPower: async (command) => { if (command !== "on" || ++tries !== 7) throw Object.assign(new Error("Command failed: MARKER"), { code: 124, signal: null }); },
    clock: { now: () => 0, wait: async () => undefined }, report: (line) => lines.push(line),
  });

  await link.clientStarted();

  assert.ok(lines.includes("The display's power could not be changed (on): exit-status-124"), lines.join("\n"));
  assert.ok(lines.includes("The display is powered up after 7 tries."), lines.join("\n"));
  assert.ok(lines.includes("What the wall page says could not be kept: ENOSPC"), lines.join("\n"));
  assert.doesNotMatch(lines.join("\n"), /MARKER/);
});

test("the lines display-power wrote before it failed still reach the journal, now that its failure is reported without them", async () => {
  const program = join(mkdtempSync(join(scratch, "power-")), "display-power");
  writeFileSync(program, "#!/bin/sh\necho \"display-power: $1 asked\"\necho 'display-power: no output answered' >&2\nexit 3\n", { mode: 0o755 });
  const written: string[] = [];

  await assert.rejects(runDisplayPower("on", program, { out: (text) => written.push(text), err: (text) => written.push(text) }), { code: 3 });

  assert.deepEqual(written, ["display-power: on asked\n", "display-power: no output answered\n"]);
});

test("a server that cannot start says which setting names a file it cannot read, or the kind of error, and its own texts in full", { timeout: 15_000, ...skippedWhereNodeIsUnsupported }, async () => {
  const directory = mkdtempSync(join(scratch, "data-"));
  const start = async (environment: Record<string, string>) => {
    const { status, written } = await ran(["--disable-warning=ExperimentalWarning", source("server.ts")], {
      OPENSKYFRAME_DATA_DIR: directory, OPENSKYFRAME_PORT: "1", OPENSKYFRAME_TLS_CERT: certificates.certPath, OPENSKYFRAME_TLS_KEY: certificates.keyPath, ...environment,
    });
    assert.equal(status, 1, written);
    return written.split("\n").filter((line) => line !== "" && !/ is starting\.$/.test(line));
  };
  const notPem = join(directory, "not.pem");
  writeFileSync(notPem, "MARKER");

  assert.deepEqual(await start({ OPENSKYFRAME_TLS_CERT: join(directory, "MARKER.crt") }), ["The file that OPENSKYFRAME_TLS_CERT names could not be read (ENOENT)."]);
  assert.deepEqual(await start({ OPENSKYFRAME_TLS_KEY: join(directory, "MARKER.key") }), ["The file that OPENSKYFRAME_TLS_KEY names could not be read (ENOENT)."]);
  assert.match((await start({ OPENSKYFRAME_TLS_KEY: notPem })).join("\n"), /^OpenSkyframe could not start: ERR_OSSL_\w+\.$/);
  assert.match((await start({ OPENSKYFRAME_HOST: "192.0.2.1" })).join("\n"), /^OpenSkyframe could not start: (?:EADDRNOTAVAIL|EACCES)\.$/);
  assert.deepEqual(await start({ OPENSKYFRAME_PORT: "MARKER" }), ["Set OPENSKYFRAME_TLS_CERT and OPENSKYFRAME_TLS_KEY and use a valid OPENSKYFRAME_PORT."]);
});

test("a program that crashes writes the kind of error and where in the source it was thrown, never the error's text, and exits 1", { timeout: 15_000 }, async () => {
  const crashes = {
    "in a callback": "setTimeout(() => JSON.parse('MARKER\\n    at MARKER (file:///MARKER.ts:1:1)'))",
    "in a promise nobody awaits": "void Promise.reject(new Error('MARKER\\n    at MARKER (file:///MARKER.ts:1:1)', { cause: new Error('MARKER') }))",
    "as its own module is run": "await Promise.reject(Object.assign(new Error('MARKER'), { detail: 'MARKER' }))",
    "with no text": "setTimeout(() => { const error = new Error(); error.message = undefined; throw error; })",
    "with a code that cannot be read": "setTimeout(() => { throw Object.defineProperty(new Error('MARKER'), 'code', { get() { throw new Error('MARKER'); } }); })",
    "with a stack that cannot be read": "setTimeout(() => { throw Object.defineProperty(new Error('MARKER'), 'stack', { get() { throw new Error('MARKER'); } }); })",
    "with a text for an error": "setTimeout(() => { throw 'MARKER' })",
  };
  for (const [where, crash] of Object.entries(crashes)) {
    const program = join(scratch, `${where.replaceAll(" ", "-")}.ts`);
    writeFileSync(program, `import { reportCrashes } from ${JSON.stringify(source("error-name.ts"))};\nreportCrashes("OpenSkyframe");\n${crash};\nexport {};\n`);
    const { status, written } = await ran([program]);
    assert.equal(status, 1, `${where}: ${written}`);
    assert.match(written, /^OpenSkyframe stopped unexpectedly: (?:SyntaxError|Error(?::Error)?|no-error-object|unnamed-error)\n/, where);
    assert.doesNotMatch(written, /MARKER/, where);
    if (!where.startsWith("with ")) assert.match(written, new RegExp(`^ {4}at .*${where.replaceAll(" ", "-")}\\.ts:\\d+`, "m"), where);
  }
});

/** The server run from its entry point on a new data directory, with all it writes on both streams, and requests to it. */
async function runningServer(t: { after(done: () => void): void }) {
  const directory = mkdtempSync(join(scratch, "household-"));
  const port = await new Promise<number>((resolve) => {
    const taken = createServer().listen(0, "127.0.0.1", () => {
      const { port: free } = taken.address() as AddressInfo;
      taken.close(() => resolve(free));
    });
  });
  const origin = `https://127.0.0.1:${port}`;
  // Another address of this machine's own than the server's, which its log names.
  const browserAddress = "127.0.0.2";
  const server = spawn(process.execPath, [source("server.ts")], {
    env: {
      PATH: process.env.PATH, OPENSKYFRAME_DATA_DIR: directory, OPENSKYFRAME_PORT: String(port),
      OPENSKYFRAME_TLS_CERT: certificates.certPath, OPENSKYFRAME_TLS_KEY: certificates.keyPath,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => server.kill("SIGKILL"));
  let written = "";
  const ended = new Promise<void>((resolve) => { server.on("close", () => resolve()); });
  await new Promise<void>((resolve, reject) => {
    for (const stream of [server.stdout, server.stderr]) {
      stream.on("data", (chunk: Buffer) => {
        written += chunk;
        if (written.includes(" is available at ")) resolve();
      });
    }
    server.on("exit", () => reject(new Error(`The server ended: ${written}`)));
  });
  const ask = (path: string, cookie: string, fields?: Record<string, string> | Fields) => new Promise<{ status: number; page: string; cookie: string }>((resolve, reject) => {
    const asked = httpsRequest(origin + path, {
      ca, agent: false, localAddress: browserAddress, method: fields ? "POST" : "GET",
      headers: { Cookie: cookie, ...fields && { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" } },
    }, (reply) => {
      let page = "";
      reply.setEncoding("utf8").on("data", (text: string) => { page += text; });
      reply.on("end", () => resolve({ status: reply.statusCode ?? 0, page, cookie: reply.headers["set-cookie"]?.[0]?.split(";")[0] ?? "" }));
    });
    asked.on("error", reject);
    asked.end(fields && new URLSearchParams(fields).toString());
  });
  return {
    directory, origin, browserAddress, ask,
    async stopped() {
      server.kill("SIGTERM");
      await ended;
      return written;
    },
  };
}

// The integration failure of the ticket waits for the integrations (#189, #207, #89), which are not built yet.
test("a server taken from its setup through a day of use, with wrong passwords and codes, too many waiting wall displays, refused forms and failed requests, writes nothing of the household, no credential, no key and no address of a browser", { timeout: 30_000, ...skippedWhereNodeIsUnsupported }, async (t) => {
  const { directory, origin, browserAddress, ask, stopped } = await runningServer(t);
  const secrets: Record<string, string> = {};
  const marked = (name: string) => (secrets[name] = `MARKER-${name}-3f9a`);
  const kept = (name: string, value: string | undefined) => {
    assert.ok(value, `Expected ${name}`);
    return (secrets[name] = value);
  };
  const credential = (cookie: string) => cookie.slice(cookie.indexOf("=") + 1);
  const answers = async (status: number, asked: ReturnType<typeof ask>, what: string) => {
    const reply = await asked;
    assert.equal(reply.status, status, `${what}: ${reply.page.slice(0, 2_000)}`);
    return reply;
  };

  const setupCode = kept("setup code", keptSetupCode(directory));
  const firstPassword = marked("administrator-password");
  await answers(400, ask("/setup", "", { setupCode: marked("wrong-setup-code"), password: firstPassword, timezone: "America/Chicago" }), "a wrong setup code");
  await answers(303, ask("/setup", "", { setupCode, password: firstPassword, timezone: "America/Chicago" }), "setup");
  await answers(401, ask("/sign-in", "", { password: marked("wrong-sign-in-password") }), "a wrong password at sign-in");
  const first = (await answers(303, ask("/sign-in", "", { password: firstPassword }), "sign-in")).cookie;
  kept("first session", credential(first));
  // The rest of the day goes on with the password it is changed to (#520), and with the session of the change.
  const password = marked("changed-administrator-password");
  const { current, next, again } = passwordChangeFields;
  await answers(401, ask(passwordChangePath, first, { [current]: marked("wrong-current-password"), [next]: password, [again]: password }), "a change with a wrong current password");
  const admin = (await answers(303, ask(passwordChangePath, first, { [current]: firstPassword, [next]: password, [again]: password }), "changing the password")).cookie;
  kept("session", credential(admin));

  const wall = (await answers(303, ask("/wall/connect", "", { serverUrl: origin }), "connecting a wall display")).cookie;
  kept("display credential", credential(wall));
  const code = kept("pairing code", /<code>([A-F0-9-]+)<\/code>/.exec((await ask("/wall", wall)).page)?.[1]);
  for (let waiting = 2; waiting <= waitingDisplaysPerAddress; waiting++) {
    kept(`credential of waiting display ${waiting}`, credential((await answers(303, ask("/wall/connect", "", { serverUrl: origin }), "connecting another wall display")).cookie));
  }
  await answers(429, ask("/wall/connect", "", { serverUrl: origin }), "one wall display too many from one address");
  kept("address of the browser", browserAddress);
  await answers(400, ask("/admin/displays", admin, { [approvalFields.typed]: marked("wrong-pairing-code") }), "a wrong pairing code");
  await answers(303, ask("/admin/displays", admin, { [approvalFields.chosen]: code }), "approving the wall display");
  const idle = { displayId: "1", [idleFields.whenIdle]: "dark", [idleFields.screensaverAfter]: "5", [idleFields.darkAfter]: "30" };
  await answers(400, ask(displayIdlePath, admin, { ...idle, [idleFields.nightFrom]: marked("night"), [idleFields.nightTo]: "06:13" }), "refused night hours");
  await answers(303, ask(displayIdlePath, admin, { ...idle, [idleFields.nightFrom]: kept("start of the night", "21:47"), [idleFields.nightTo]: "06:13" }), "night hours");
  await answers(303, ask("/admin/calendar", admin, { visibility: "public", wallEditing: "on" }), "allowing wall editing");
  await answers(303, ask("/admin/profiles", admin, { name: marked("profile"), colour: "teal" }), "adding a profile");
  await answers(303, ask("/admin/wall-pin", admin, { [wallPinField]: kept("wall PIN", "739164") }), "setting the wall PIN");
  const recoveryKey = kept("recovery key", /<code class="recovery-key">([^<]+)<\/code>/.exec((await ask("/admin/backups/recovery-key", admin, {})).page)?.[1]);
  await answers(303, ask("/admin/backups/recovery-key/confirm", admin, { recoveryKey }), "confirming the recovery key");
  await answers(400, ask("/admin/backups/recovery-key/check", admin, { recoveryKey: marked("not-a-recovery-key") }), "checking no recovery key");
  withDatabase(directory, (database) => {
    prepareIntegrationSecretStore(database, directory).open().write("test integration", marked("integration-token"));
  });

  const id = randomUUID();
  const event = {
    requestId: id, title: marked("title"), notes: marked("notes"), location: marked("location"), kind: "timed", month: "2027-06", timezone: "America/Chicago",
    startsAt: "2027-06-10T16:00", endsAt: "2027-06-10T17:00", repeats: "weekly", weekdays: "thursday", ends: "never",
  };
  await answers(303, ask("/wall/events", wall, event), "adding a series");
  const formAddress = `/wall/events/edit?event=${id}&month=2027-06&occurrence=2027-06-10&scope=series`;
  const form = postedBy((await answers(200, ask(formAddress, wall), "the series form")).page);
  const changes = { title: marked("changed-title") };
  await answers(401, ask(form.path, wall, withFields(form.fields, { ...changes, password: marked("wrong-password") })), "a wrong administrator password at the wall display");
  await answers(303, ask(form.path, wall, withFields(form.fields, { ...changes, password })), "changing the series");
  await answers(400, ask("/wall/events", wall, { ...event, requestId: randomUUID(), title: `${marked("refused-title")}\0` }), "a refused form");
  await answers(200, ask("/wall/calendar?month=2027-06", wall), "the calendar");
  assert.equal((await ask(`/${marked("path")}?q=${marked("query")}`, admin)).status, 404);

  // The database fails with a text that quotes what was being stored.
  withDatabase(directory, (database) => database.exec(`CREATE TRIGGER failing BEFORE INSERT ON native_calendar_events BEGIN SELECT RAISE(ABORT, '${marked("database-error")}'); END`));
  await answers(500, ask("/wall/events?from=wall", wall, { ...event, requestId: randomUUID(), title: marked("title-of-the-failed-request") }), "a failed request");
  kept("administrator hash", withDatabase(directory, (database) => String(database.prepare("SELECT administrator_hash FROM household").get()?.administrator_hash)));
  const integrationKey = readFileSync(join(directory, "integration-secrets.key"));
  for (const encoding of ["hex", "base64"] as const) kept(`integration secret store's key in ${encoding}`, integrationKey.toString(encoding));

  const written = await stopped();

  assert.match(written, /^\S+Z step=request outcome=failed path=\/wall\/events status=500 error=ERR_SQLITE_ERROR\/\d+$/m);
  assert.match(written, /step=recovery-key-check outcome=not-a-recovery-key/);
  assert.match(written, /step=stop outcome=stopped/);
  for (const [name, value] of Object.entries(secrets)) assert.ok(!written.includes(value), `The server wrote the ${name}:\n${written}`);
  assert.doesNotMatch(written, /MARKER|AGE-SECRET-KEY/i);
});

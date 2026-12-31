// The end-to-end check of the trial script and the helper against a local stand-in for Google's authorization,
// token, revocation and Calendar endpoints (#150). It is run by hand before the owner's session, and it is not part
// of the repository's suites (spec #83, Testing Decisions):
//
//   node --test docs/research/google-oauth-trial-83-script/stand-in-check.ts
//
// The stand-in plays the browser's part too: it answers the authorization address with the redirect Google would
// send after consent. Its Calendar API is a small in-memory imitation, enough to run every command once; it says
// nothing about how Google behaves.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

type Json = Record<string, any>;

const here = dirname(fileURLToPath(import.meta.url));
const repository = resolve(here, "..", "..", "..");
const TRIAL = join(here, "trial.ts");
const HELPER = join(here, "helper.ts");

// ---------------------------------------------------------------------------------------------------------------
// The stand-in

const random = (prefix: string) => `${prefix}-${randomBytes(12).toString("hex")}`;

const client = { id: random("stand-in-client"), secret: random("stand-in-secret") };
// Every secret value the stand-in hands out or was given: none may appear in any command's output.
const secrets = new Set<string>([client.secret]);
const issued = { access: new Set<string>(), refresh: new Set<string>() };
const codes = new Map<string, { challenge: string; redirectUri: string; scope: string }>();
const behaviour = { exchange: "accept" as "accept" | "error", refresh: "accept" as "accept" | "invalid_grant" };
const refreshGrantsSeen: string[] = [];

const CALENDARS: Json[] = [
  { id: "account-a@example.com", accessRole: "owner", primary: true },
  { id: "owned-calendar@group.calendar.google.com", accessRole: "owner" },
  { id: "writable-calendar@group.calendar.google.com", accessRole: "writer" },
  { id: "read-only-calendar@group.calendar.google.com", accessRole: "reader" },
  { id: "free-busy-calendar@group.calendar.google.com", accessRole: "freeBusyReader" },
].map((calendar) => ({ kind: "calendar#calendarListEntry", summary: `Stand-in ${calendar.accessRole}`, ...calendar }));

let revision = 0;
const stored = new Map<string, Map<string, Json>>(CALENDARS.map((calendar) => [calendar.id, new Map()]));
const save = (calendarId: string, event: Json): Json => {
  revision++;
  const saved: Json = { kind: "calendar#event", status: "confirmed", ...event, etag: `"${revision}"`, sequenceNumber: revision };
  stored.get(calendarId)!.set(saved.id, saved);
  return saved;
};
save("read-only-calendar@group.calendar.google.com", { id: "privateevent1", visibility: "private", summary: "Hidden" });

function send(response: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}): void {
  if (body === undefined) {
    response.writeHead(status, headers).end();
    return;
  }
  response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
}

function apiError(response: ServerResponse, status: number, reason: string, message: string): void {
  send(response, status, { error: { code: status, message, errors: [{ domain: "global", reason, message }] } });
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((done) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (body += chunk));
    request.on("end", () => done(body));
  });
}

function authorizationPage(url: URL, response: ServerResponse): void {
  const query = url.searchParams;
  const wanted: Record<string, string> = {
    client_id: client.id,
    response_type: "code",
    code_challenge_method: "S256",
    access_type: "offline",
    prompt: "consent",
  };
  const redirectUri = query.get("redirect_uri") ?? "";
  const wrong = Object.entries(wanted).filter(([name, value]) => query.get(name) !== value);
  if (wrong.length > 0 || !/^http:\/\/127\.0\.0\.1:\d+$/.test(redirectUri) || !query.get("state") || !query.get("code_challenge")) {
    send(response, 400, { error: "invalid_request", wrong: wrong.map(([name]) => name) });
    return;
  }
  const code = random("stand-in-code");
  secrets.add(code);
  codes.set(code, { challenge: query.get("code_challenge")!, redirectUri, scope: query.get("scope") ?? "" });
  const location = new URL(redirectUri);
  location.searchParams.set("state", query.get("state")!);
  location.searchParams.set("code", code);
  location.searchParams.set("scope", query.get("scope") ?? "");
  send(response, 302, undefined, { location: location.href });
}

function issueAccess(): string {
  const token = random("stand-in-access");
  secrets.add(token);
  issued.access.add(token);
  return token;
}

async function tokenEndpoint(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const form = new URLSearchParams(await readBody(request));
  const refused = (error: string, description: string) => send(response, 400, { error, error_description: description });
  if (form.get("client_id") !== client.id) return refused("invalid_client", "The OAuth client was not found.");
  if (form.has("client_secret") && form.get("client_secret") !== client.secret) return refused("invalid_client", "Unauthorized");
  if (form.get("grant_type") === "authorization_code") {
    if (behaviour.exchange === "error") return refused("invalid_grant", "Bad Request");
    const pending = codes.get(form.get("code") ?? "");
    codes.delete(form.get("code") ?? "");
    if (pending === undefined) return refused("invalid_grant", "Malformed auth code.");
    if (pending.redirectUri !== form.get("redirect_uri")) return refused("redirect_uri_mismatch", "Bad Request");
    const verifier = form.get("code_verifier");
    if (verifier === null) return refused("invalid_grant", "Missing code verifier.");
    if (createHash("sha256").update(verifier).digest("base64url") !== pending.challenge) return refused("invalid_grant", "Bad Request");
    const refresh = random("stand-in-refresh");
    secrets.add(refresh);
    issued.refresh.add(refresh);
    return send(response, 200, { access_token: issueAccess(), expires_in: 3599, refresh_token: refresh, scope: pending.scope, token_type: "Bearer" });
  }
  if (form.get("grant_type") === "refresh_token") {
    const refresh = form.get("refresh_token") ?? "";
    refreshGrantsSeen.push(refresh);
    if (behaviour.refresh === "invalid_grant" || !issued.refresh.has(refresh)) {
      return refused("invalid_grant", "Token has been expired or revoked.");
    }
    return send(response, 200, { access_token: issueAccess(), expires_in: 3599, scope: "stand-in", token_type: "Bearer" });
  }
  refused("unsupported_grant_type", "Invalid grant_type");
}

function expand(master: Json, calendarId: string): Json[] {
  const count = Number(/COUNT=(\d+)/.exec(String(master.recurrence?.[0]))?.[1] ?? 1);
  const events = stored.get(calendarId)!;
  return Array.from({ length: count }, (_, index) => {
    const id = `${master.id}_${index}`;
    const shift = (time: Json) => ({ ...time, dateTime: `${String(time.dateTime).slice(0, 8)}${index + 10}${String(time.dateTime).slice(10)}` });
    const occurrence = { kind: "calendar#event", status: "confirmed", id, recurringEventId: master.id, start: shift(master.start), end: shift(master.end), originalStartTime: shift(master.start), etag: master.etag };
    return events.get(id) ?? occurrence;
  });
}

async function calendarApi(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
  const token = (request.headers.authorization ?? "").replace(/^Bearer /, "");
  if (!issued.access.has(token)) return apiError(response, 401, "authError", "Invalid Credentials");
  const path = url.pathname.replace(/^\/calendar\/v3/, "");
  if (request.method === "GET" && path === "/users/me/calendarList") {
    return send(response, 200, { kind: "calendar#calendarList", items: CALENDARS });
  }
  const match = /^\/calendars\/([^/]+)\/events(?:\/([^/]+))?(\/instances)?$/.exec(path);
  const calendar = CALENDARS.find((item) => item.id === decodeURIComponent(match?.[1] ?? ""));
  if (match === null || calendar === undefined) return apiError(response, 404, "notFound", "Not Found");
  const events = stored.get(calendar.id)!;
  const eventId = match[2] === undefined ? undefined : decodeURIComponent(match[2]);
  const body = request.method === "GET" || request.method === "DELETE" ? {} : JSON.parse((await readBody(request)) || "{}");
  const writable = calendar.accessRole === "owner" || calendar.accessRole === "writer";

  if (eventId === undefined && request.method === "GET") {
    const syncToken = url.searchParams.get("syncToken");
    if (syncToken !== null && !/^sync-\d+$/.test(syncToken)) return apiError(response, 410, "fullSyncRequired", "Sync token is no longer valid, a full sync is required.");
    const since = syncToken === null ? -1 : Number(syncToken.slice(5));
    let items = [...events.values()].filter((event) => (syncToken === null ? event.status !== "cancelled" : event.sequenceNumber > since));
    if (url.searchParams.get("singleEvents") === "true") {
      items = items.flatMap((event) => (event.recurrence ? expand(event, calendar.id) : event.recurringEventId ? [] : [event]));
    }
    if (calendar.accessRole === "freeBusyReader") items = items.map(({ id, start, end, etag, kind }) => ({ id, start, end, etag, kind }));
    return send(response, 200, { kind: "calendar#events", items, nextSyncToken: `sync-${revision}` });
  }
  if (eventId === undefined && request.method === "POST") {
    if (!writable) return apiError(response, 403, "requiredAccessLevel", "You need to have writer access to this calendar.");
    if (body.id !== undefined && events.has(body.id)) return apiError(response, 409, "duplicate", "The requested identifier already exists.");
    return send(response, 200, save(calendar.id, { ...body, id: body.id ?? random("event").replace(/[^a-v0-9]/g, "") }));
  }
  const [, masterId, index] = /^(.*)_(\d+)$/.exec(eventId ?? "") ?? [];
  const master = masterId === undefined ? undefined : events.get(masterId);
  const existing = events.get(eventId!) ?? (master ? expand(master, calendar.id)[Number(index)] : undefined);
  if (match[3] !== undefined) {
    return existing ? send(response, 200, { kind: "calendar#events", items: expand(existing, calendar.id) }) : apiError(response, 404, "notFound", "Not Found");
  }
  if (existing === undefined) return apiError(response, 404, "notFound", "Not Found");
  const ifMatch = request.headers["if-match"];
  if (ifMatch !== undefined && ifMatch !== existing.etag) return apiError(response, 412, "conditionNotMet", "Precondition Failed");
  if (request.method === "GET") return send(response, 200, existing);
  if (request.method === "DELETE") {
    if (existing.status === "cancelled") return apiError(response, 410, "deleted", "Resource has been deleted");
    save(calendar.id, { ...existing, status: "cancelled" });
    return send(response, 204);
  }
  if (request.method === "PATCH") return send(response, 200, save(calendar.id, { ...existing, ...body }));
  if (request.method === "PUT") return send(response, 200, save(calendar.id, { ...body, id: existing.id }));
  apiError(response, 405, "methodNotAllowed", "Method Not Allowed");
}

const standIn: Server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (request.method === "GET" && url.pathname === "/auth") return authorizationPage(url, response);
  if (request.method === "POST" && url.pathname === "/token") return tokenEndpoint(request, response);
  if (request.method === "POST" && url.pathname === "/revoke") {
    const token = new URLSearchParams(await readBody(request)).get("token") ?? "";
    const known = issued.refresh.delete(token) || issued.access.delete(token);
    return send(response, known ? 200 : 400, known ? undefined : { error: "invalid_token", error_description: "Token expired or revoked" });
  }
  if (url.pathname.startsWith("/calendar/v3/")) return calendarApi(request, response, url);
  send(response, 404, { error: "not_found" });
});

// ---------------------------------------------------------------------------------------------------------------
// Running the script and the helper as the owner would: one process per command

// Everything any command printed, for the check that no secret was printed.
const outputs: string[] = [];

type Running = { output: () => string; waitFor: (pattern: RegExp) => Promise<RegExpMatchArray>; exited: Promise<number | null>; write: (text: string) => void };

function start(script: string, args: string[], trialDirectory: string): Running {
  const child = spawn(process.execPath, [script, ...args], {
    env: { ...process.env, OPENSKYFRAME_TRIAL_DIR: trialDirectory },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "";
  const waiters: (() => void)[] = [];
  const collect = (chunk: Buffer) => {
    output += chunk.toString();
    for (const waiter of waiters.splice(0)) waiter();
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  const exited = new Promise<number | null>((done) =>
    child.on("close", (code) => {
      outputs.push(output);
      done(code);
    }),
  );
  const waitFor = (pattern: RegExp): Promise<RegExpMatchArray> =>
    new Promise((done, failed) => {
      const look = () => {
        const found = pattern.exec(output);
        if (found !== null) return done(found);
        if (child.exitCode !== null) return failed(new Error(`exited before printing ${pattern}:\n${output}`));
        waiters.push(look);
      };
      child.on("close", look);
      look();
    });
  return { output: () => output, waitFor, exited, write: (text) => child.stdin.write(text) };
}

async function run(args: string[], trialDirectory: string, input = ""): Promise<{ code: number | null; output: string }> {
  const running = start(TRIAL, args, trialDirectory);
  running.write(input);
  const code = await running.exited;
  return { code, output: running.output() };
}

function freePort(): Promise<number> {
  return new Promise((done) => {
    const server = createNetServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => done(typeof address === "object" && address !== null ? address.port : 0));
    });
  });
}

let standInAddress = "";
const directories: string[] = [];

// A new private folder, outside the repository, with the settings written by the setup command.
async function newTrial(): Promise<{ directory: string; redirectPort: number; handoffPort: number }> {
  const directory = join(mkdtempSync(join(tmpdir(), "openskyframe-trial-check-")), "private");
  directories.push(dirname(directory));
  const redirectPort = await freePort();
  const handoffPort = await freePort();
  const setup = await run(
    ["setup", "--stand-in", standInAddress, "--redirect-port", String(redirectPort), "--handoff-port", String(handoffPort)],
    directory,
    `${client.id}\n${client.secret}\n`,
  );
  assert.equal(setup.code, 0, setup.output);
  return { directory, redirectPort, handoffPort };
}

// What the browser does: open the authorization address and be sent to the loopback redirect.
async function consent(running: Running): Promise<string> {
  const [address] = await running.waitFor(/^http:\/\/127\.0\.0\.1:\d+\/auth\?\S+$/m);
  const reply = await fetch(address, { redirect: "manual" });
  assert.equal(reply.status, 302, await reply.text());
  return reply.headers.get("location")!;
}

async function authorizeByPasting(directory: string, change: (redirected: string) => string = (same) => same) {
  const running = start(TRIAL, ["authorize"], directory);
  const redirected = await consent(running);
  await running.waitFor(/Paste the whole address/);
  running.write(change(redirected) + "\n");
  return { code: await running.exited, output: running.output() };
}

const tokenFile = (directory: string) => join(directory, "token.json");

function insideRepository(path: string): boolean {
  const fromRepository = relative(repository, path);
  return fromRepository === "" || (!fromRepository.startsWith("..") && !isAbsolute(fromRepository));
}

// ---------------------------------------------------------------------------------------------------------------

describe("the trial script against the stand-in", { timeout: 60_000 }, () => {
  before(async () => {
    await new Promise<void>((done) => standIn.listen(0, "127.0.0.1", done));
    const address = standIn.address();
    standInAddress = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;
  });

  after(() => {
    standIn.close();
    for (const directory of directories) rmSync(directory, { recursive: true, force: true });
  });

  test("completes authorization from a pasted redirected address, and keeps the grant in an owner-only file outside the repository", async () => {
    const { directory } = await newTrial();
    const result = await authorizeByPasting(directory);
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /\[authorize\] code exchange, with the PKCE verifier and with the client secret: POST token endpoint -> 200/);
    assert.match(result.output, /A refresh token was returned and stored/);
    const stored = JSON.parse(readFileSync(tokenFile(directory), "utf8"));
    assert.ok(issued.refresh.has(stored.refreshToken), "the stored refresh token is the one the stand-in issued");
    assert.equal(statSync(tokenFile(directory)).mode & 0o777, 0o600);
    assert.equal(statSync(directory).mode & 0o777, 0o700);
    assert.equal(statSync(join(directory, "settings.json")).mode & 0o777, 0o600);
    assert.equal(insideRepository(tokenFile(directory)), false);
  });

  test("refuses a pasted address whose state value does not match, and exchanges nothing", async () => {
    const { directory } = await newTrial();
    const codesBefore = codes.size;
    const result = await authorizeByPasting(directory, (redirected) => {
      const url = new URL(redirected);
      url.searchParams.set("state", "not-the-state-that-was-sent");
      return url.href;
    });
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /refused: the state value in the address does not match/);
    assert.doesNotMatch(result.output, /code exchange/);
    assert.equal(codes.size, codesBefore + 1, "the code was never presented to the token endpoint");
    assert.equal(existsSync(tokenFile(directory)), false);
  });

  test("refuses to continue when the code exchange is answered with an error", async () => {
    const { directory } = await newTrial();
    behaviour.exchange = "error";
    try {
      const result = await authorizeByPasting(directory);
      assert.equal(result.code, 1, result.output);
      assert.match(result.output, /code exchange.* -> 400, reply \{"error":"invalid_grant","error_description":"Bad Request"\}/);
      assert.match(result.output, /the code exchange was refused\. No token was stored/);
      assert.equal(existsSync(tokenFile(directory)), false);
    } finally {
      behaviour.exchange = "accept";
    }
  });

  test("refuses a code exchanged without the PKCE verifier, and accepts one without the client secret", async () => {
    const { directory } = await newTrial();
    for (const [flag, status] of [["--omit-verifier", 400], ["--omit-secret", 200]] as const) {
      const running = start(TRIAL, ["authorize", flag], directory);
      const redirected = await consent(running);
      await running.waitFor(/Paste the whole address/);
      running.write(redirected + "\n");
      assert.equal(await running.exited, status === 200 ? 0 : 1, running.output());
      assert.match(running.output(), new RegExp(`\\[authorize-check\\] code exchange, .*without .* -> ${status}`));
    }
  });

  test("completes authorization from the helper's hand-off of a redirect it received on a loopback address", async () => {
    const { directory, redirectPort, handoffPort } = await newTrial();
    const script = start(TRIAL, ["authorize", "--helper", "--listen", "127.0.0.1"], directory);
    await script.waitFor(/Waiting for the helper's hand-off/);
    const helper = start(HELPER, ["--port", String(redirectPort), "--server", `http://127.0.0.1:${handoffPort}`], directory);
    await helper.waitFor(/The helper is listening on 127\.0\.0\.1:/);
    const redirected = await consent(script);
    assert.equal(new URL(redirected).host, `127.0.0.1:${redirectPort}`);
    const page = await fetch(redirected);
    const pageText = await page.text();
    outputs.push(pageText);
    assert.equal(page.status, 200, pageText);
    assert.match(pageText, /The server stored the grant/);
    assert.equal(await script.exited, 0, script.output());
    assert.equal(await helper.exited, 0, helper.output());
    assert.match(script.output(), /\[authorize-helper\] code exchange, with the PKCE verifier and with the client secret: POST token endpoint -> 200/);
    const stored = JSON.parse(readFileSync(tokenFile(directory), "utf8"));
    assert.ok(issued.refresh.has(stored.refreshToken));
    assert.equal(statSync(tokenFile(directory)).mode & 0o777, 0o600);
  });

  test("obtains a new access token from the stored refresh token after a restart, and reports needs a new authorization on invalid_grant", async () => {
    const { directory } = await newTrial();
    assert.equal((await authorizeByPasting(directory)).code, 0);
    const grant = JSON.parse(readFileSync(tokenFile(directory), "utf8"));
    // The authorize process has exited: this refresh is a new process with only the private files to go on.
    const refreshed = await run(["refresh"], directory);
    assert.equal(refreshed.code, 0, refreshed.output);
    assert.equal(refreshGrantsSeen.at(-1), grant.refreshToken);
    assert.match(refreshed.output, /\[refresh\] refresh: POST token endpoint with the stored refresh token -> 200/);
    assert.match(refreshed.output, /A new access token was obtained from the stored refresh token/);
    const after = JSON.parse(readFileSync(tokenFile(directory), "utf8"));
    assert.notEqual(after.accessToken, grant.accessToken);
    assert.ok(issued.access.has(after.accessToken));

    behaviour.refresh = "invalid_grant";
    try {
      const refused = await run(["refresh"], directory);
      assert.equal(refused.code, 1, refused.output);
      assert.match(refused.output, /-> 400, reply \{"error":"invalid_grant"/);
      assert.match(refused.output, /needs a new authorization/);
    } finally {
      behaviour.refresh = "accept";
    }
  });

  test("runs every other command once without failing", async () => {
    const { directory } = await newTrial();
    assert.equal((await authorizeByPasting(directory)).code, 0);
    const commands = [
      ["calendars"],
      ["writes"],
      ["refusals"],
      ["free-busy-events"],
      ["api-check"],
      ["keep-testing-token"],
      ["refresh", "--testing"],
      ["probe-p1"],
      ["probe-p2"],
      ["probe-p3"],
      ["probe-p4"],
      ["probe-p5"],
      ["probe-p6"],
      ["probe-p7"],
      ["revoke"],
    ];
    for (const command of commands) {
      const result = await run(command, directory);
      assert.equal(result.code, 0, `${command.join(" ")}:\n${result.output}`);
    }
    const calendarsOutput = outputs.find((output) => output.includes("[calendars] #1"))!;
    assert.match(calendarsOutput, /#1 accessRole owner, primary true, id shaped like an account address/);
    assert.match(calendarsOutput, /free-busy calendar: #5/);
    const refusalsOutput = outputs.find((output) => output.includes("[refusals]"))!;
    assert.match(refusalsOutput, /read-only calendar: try to create an event -> 403/);
    const afterRevoke = await run(["refresh"], directory);
    assert.equal(afterRevoke.code, 1);
    assert.match(afterRevoke.output, /needs a new authorization/);
  });

  test("prints no token value and not the client secret in any command's output", () => {
    assert.ok(outputs.length > 20, "the commands above ran");
    assert.ok(issued.access.size + issued.refresh.size > 5);
    for (const output of outputs) {
      for (const secret of secrets) assert.equal(output.includes(secret), false, "a command printed a token, a code or the client secret");
      assert.equal(/account-a@example\.com|-calendar@group\.calendar\.google\.com|Stand-in |Trial /.test(output), false, `a command printed an address or content:\n${output}`);
    }
  });
});

describe("what the trial script and helper are made of", () => {
  test("they import nothing outside Node's built-ins", () => {
    for (const file of [TRIAL, HELPER]) {
      const source = readFileSync(file, "utf8");
      const imported = [...source.matchAll(/^import\b[^;]*?from\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']/gm)].map((found) => found[1] ?? found[2]);
      assert.ok(imported.length > 0);
      for (const specifier of imported) assert.match(specifier, /^node:/, `${file} imports ${specifier}`);
    }
  });

  test("this branch changes nothing in the server's source, tests or package manifest, and the script is not in the source directory", (context) => {
    assert.equal(insideRepository(TRIAL) && relative(repository, TRIAL).startsWith("src"), false);
    const base = spawnSync("git", ["merge-base", "HEAD", "origin/main"], { cwd: repository, encoding: "utf8" });
    if (base.status !== 0) {
      context.skip("git or origin/main is not available here");
      return;
    }
    const changed = spawnSync("git", ["diff", "--name-only", base.stdout.trim()], { cwd: repository, encoding: "utf8" });
    const touched = changed.stdout.split("\n").filter((file) => /^(src\/|test\/|package(-lock)?\.json$)/.test(file));
    assert.deepEqual(touched, []);
  });
});

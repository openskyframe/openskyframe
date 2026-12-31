// The throwaway trial script of spec #83, run by the owner on the LAN server. It is not part of the server and is
// removed with the trial. It uses Node's built-ins only. It never prints a token, the client secret or event
// content: each command prints the step, the HTTP status and the shape of the reply, for the evidence record.
//
// Usage: node trial.ts <command> [flags]. Run `node trial.ts help` for the commands.
//
// Its private files (settings, token, raw replies kept for redaction) are in one owner-only folder outside the
// repository: $OPENSKYFRAME_TRIAL_DIR, or else $XDG_CONFIG_HOME/openskyframe-google-trial, or else
// ~/.config/openskyframe-google-trial.

import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";

// A reply body parsed from JSON. The script reads only a few fields of it and checks each before use.
type Json = Record<string, any>;

type Settings = {
  clientId: string;
  clientSecret: string;
  redirectPort: number;
  handoffPort: number;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint: string;
  calendarApi: string;
};

type Tokens = { refreshToken: string; accessToken?: string; accessTokenExpiresAt?: number; scope?: string; obtainedAt: string };

type Flags = Record<string, string | true>;

type Reply = { status: number; body: any };

const GOOGLE = {
  authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenEndpoint: "https://oauth2.googleapis.com/token",
  revocationEndpoint: "https://oauth2.googleapis.com/revoke",
  calendarApi: "https://www.googleapis.com/calendar/v3",
};

const NARROW_SCOPES = [
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events",
];
const BROAD_SCOPE = "https://www.googleapis.com/auth/calendar";

const SETTINGS_FILE = "settings.json";
const TOKEN_FILE = "token.json";
const TESTING_TOKEN_FILE = "testing-token.json";

// A refusal the owner should read: printed without a stack, and the command exits with status 1.
class Stop extends Error {}

// ---------------------------------------------------------------------------------------------------------------
// The private folder

function trialDirectory(): string {
  const configured = process.env.OPENSKYFRAME_TRIAL_DIR;
  const base = configured
    ? resolve(configured)
    : join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "openskyframe-google-trial");
  const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const fromRepository = relative(repository, base);
  if (fromRepository === "" || (!fromRepository.startsWith("..") && !isAbsolute(fromRepository))) {
    throw new Stop(
      "The trial's private folder would be inside the repository's working tree. " +
        "Set OPENSKYFRAME_TRIAL_DIR to a folder outside it.",
    );
  }
  return base;
}

function privateDirectory(...parts: string[]): string {
  const directory = join(trialDirectory(), ...parts);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  return directory;
}

function writePrivate(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
}

function readPrivate(name: string, missing: string): any {
  const path = join(trialDirectory(), name);
  if (!existsSync(path)) throw new Stop(missing);
  return JSON.parse(readFileSync(path, "utf8"));
}

function loadSettings(): Settings {
  return readPrivate(SETTINGS_FILE, "There is no settings file yet. Run `node trial.ts setup` first.");
}

function loadTokens(name = TOKEN_FILE): Tokens {
  return readPrivate(name, "There is no stored grant yet. Run `node trial.ts authorize` first.");
}

function storeTokens(tokens: Tokens, name = TOKEN_FILE): void {
  writePrivate(join(privateDirectory(), name), tokens);
}

// ---------------------------------------------------------------------------------------------------------------
// Output: the step, the status and the shape of the reply, with no token and no content

// Strings under these keys are kept, because they are Google's own words (an access level, a status, an error
// reason). Every other string is replaced by "<string>". Anything shaped like an address is replaced even here.
const KEPT_STRINGS = new Set([
  "kind",
  "status",
  "accessRole",
  "eventType",
  "visibility",
  "transparency",
  "reason",
  "error",
  "error_description",
  "message",
  "domain",
  "token_type",
  "scope",
  "locationType",
  "responseStatus",
  "method",
  "type",
]);

function scrub(text: string): string {
  return text.replace(/[^\s@"'<>]+@[^\s@"'<>]+/g, "<address>");
}

function shape(value: unknown, key?: string): unknown {
  if (Array.isArray(value)) return value.map((item) => shape(item, key));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, shape(item, name)]));
  }
  if (typeof value === "string") return key !== undefined && KEPT_STRINGS.has(key) ? scrub(value) : "<string>";
  return value;
}

function report(label: string, step: string, reply: Reply): void {
  const body = reply.body === undefined ? "no body" : `reply ${JSON.stringify(shape(reply.body))}`;
  console.log(`[${label}] ${step} -> ${reply.status}, ${body}`);
}

function note(label: string, text: string): void {
  console.log(`[${label}] ${text}`);
}

// ---------------------------------------------------------------------------------------------------------------
// Input: lines from the terminal or a pipe, with the secret not echoed on a terminal

let lineReader: { lines: AsyncIterator<string>; close: () => void; mute: (muted: boolean) => void } | undefined;

function lines() {
  if (lineReader === undefined) {
    let muted = false;
    const output = new Writable({
      write(chunk, _encoding, done) {
        if (!muted) process.stdout.write(chunk);
        done();
      },
    });
    const reader: Interface = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY === true });
    lineReader = {
      lines: reader[Symbol.asyncIterator](),
      close: () => reader.close(),
      mute: (value) => {
        muted = value;
      },
    };
  }
  return lineReader;
}

async function ask(prompt: string, hidden = false): Promise<string> {
  const reader = lines();
  process.stdout.write(prompt);
  reader.mute(hidden);
  const next = await reader.lines.next();
  reader.mute(false);
  if (hidden) process.stdout.write("\n");
  if (next.done === true) throw new Stop("The input ended before an answer was given.");
  return next.value.trim();
}

// ---------------------------------------------------------------------------------------------------------------
// Google's endpoints

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return { nonJsonBody: `${text.length} characters` };
  }
}

async function tokenRequest(settings: Settings, fields: Record<string, string>): Promise<Reply> {
  const response = await fetch(settings.tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
  return { status: response.status, body: await readJson(response) };
}

function base64url(bytes: Buffer): string {
  return bytes.toString("base64url");
}

// ---------------------------------------------------------------------------------------------------------------
// setup

async function setup(flags: Flags): Promise<void> {
  const standIn = typeof flags["stand-in"] === "string" ? flags["stand-in"].replace(/\/$/, "") : undefined;
  const clientId = await ask("Client identifier (from the Desktop app client): ");
  const clientSecret = await ask("Client secret (not shown as you type): ", true);
  if (clientId === "" || clientSecret === "") throw new Stop("Both the client identifier and the client secret are needed.");
  const settings: Settings = {
    clientId,
    clientSecret,
    redirectPort: Number(flags["redirect-port"] ?? 8765),
    handoffPort: Number(flags["handoff-port"] ?? 8766),
    ...(standIn === undefined
      ? GOOGLE
      : {
          authorizationEndpoint: `${standIn}/auth`,
          tokenEndpoint: `${standIn}/token`,
          revocationEndpoint: `${standIn}/revoke`,
          calendarApi: `${standIn}/calendar/v3`,
        }),
  };
  writePrivate(join(privateDirectory(), SETTINGS_FILE), settings);
  note("setup", "The client identifier and secret are stored in the private settings file, readable by its owner only.");
  note("setup", `Loopback redirect port ${settings.redirectPort}; helper hand-off port ${settings.handoffPort}.`);
  if (standIn !== undefined) note("setup", "Every endpoint points at the stand-in, not at Google.");
}

// ---------------------------------------------------------------------------------------------------------------
// authorize

async function authorize(flags: Flags): Promise<void> {
  const settings = loadSettings();
  const helper = flags.helper === true;
  const omitVerifier = flags["omit-verifier"] === true;
  const omitSecret = flags["omit-secret"] === true;
  const label = omitVerifier || omitSecret ? "authorize-check" : helper ? "authorize-helper" : "authorize";
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  const state = base64url(randomBytes(16));
  const redirectUri = `http://127.0.0.1:${settings.redirectPort}`;
  const scopes = flags.broad === true ? [BROAD_SCOPE] : NARROW_SCOPES;

  const address = new URL(settings.authorizationEndpoint);
  const parameters: Record<string, string> = {
    client_id: settings.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: scopes.join(" "),
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    access_type: "offline",
    prompt: "consent",
  };
  for (const [name, value] of Object.entries(parameters)) address.searchParams.set(name, value);

  note(label, `Requesting scopes: ${scopes.join(" ")}`);
  note(label, `Redirect address: ${redirectUri} (PKCE S256, a state value, offline access, consent prompt)`);
  console.log("Open this address in the browser on the administrator's computer. Do not copy it anywhere else:");
  console.log(address.href);

  const complete = async (redirected: string): Promise<string> => {
    let url: URL;
    try {
      url = new URL(redirected.trim());
    } catch {
      throw new Stop(`[${label}] refused: that is not an address. Nothing was exchanged.`);
    }
    const query = url.searchParams;
    if (query.get("state") !== state) {
      throw new Stop(
        `[${label}] refused: the state value in the address does not match the one this authorization sent. ` +
          "Nothing was exchanged.",
      );
    }
    if (query.has("error")) {
      throw new Stop(`[${label}] the authorization was answered with error "${scrub(query.get("error") ?? "")}".`);
    }
    const code = query.get("code");
    if (code === null || code === "") throw new Stop(`[${label}] refused: the address holds no code.`);
    note(label, `The redirect holds a code and the matching state; scopes granted: ${query.get("scope") ?? "(none listed)"}`);

    const fields: Record<string, string> = {
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: settings.clientId,
    };
    if (!omitSecret) fields.client_secret = settings.clientSecret;
    if (!omitVerifier) fields.code_verifier = verifier;
    const sent = [omitVerifier ? "without the PKCE verifier" : "with the PKCE verifier", omitSecret ? "without the client secret" : "with the client secret"];
    const reply = await tokenRequest(settings, fields);
    report(label, `code exchange, ${sent.join(" and ")}: POST token endpoint`, reply);
    if (reply.status !== 200 || typeof reply.body?.access_token !== "string") {
      throw new Stop(`[${label}] the code exchange was refused. No token was stored; authorize again.`);
    }
    if (typeof reply.body.refresh_token !== "string") {
      throw new Stop(`[${label}] the code exchange returned no refresh token. Nothing was stored.`);
    }
    const obtainedAt = new Date().toISOString();
    storeTokens({
      refreshToken: reply.body.refresh_token,
      accessToken: reply.body.access_token,
      accessTokenExpiresAt: Date.now() + Number(reply.body.expires_in ?? 0) * 1000,
      scope: typeof reply.body.scope === "string" ? reply.body.scope : undefined,
      obtainedAt,
    });
    note(label, `A refresh token was returned and stored in the private token file at ${obtainedAt}.`);
    return "The server stored the grant. You can close this page; the helper stops by itself.";
  };

  if (!helper) {
    await complete(await ask("Paste the whole address from the browser's address bar, then press Enter:\n"));
    return;
  }
  await receiveHandoff(settings, typeof flags.listen === "string" ? flags.listen : "0.0.0.0", label, complete);
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((done, failed) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
      if (body.length > 64 * 1024) request.destroy();
    });
    request.on("end", () => done(body));
    request.on("error", failed);
  });
}

function receiveHandoff(
  settings: Settings,
  host: string,
  label: string,
  complete: (redirected: string) => Promise<string>,
): Promise<void> {
  return new Promise((done, failed) => {
    const server = createServer(async (request, response) => {
      if (request.method !== "POST" || request.url !== "/handoff") {
        response.writeHead(404, { "content-type": "text/plain" }).end("Not the hand-off address.\n");
        return;
      }
      const body = await readBody(request);
      try {
        const message = await complete(body);
        response.writeHead(200, { "content-type": "text/plain" }).end(message + "\n");
        server.close();
        done();
      } catch (error) {
        const message = error instanceof Stop ? error.message : "The server failed; see its terminal.";
        response.writeHead(400, { "content-type": "text/plain" }).end(message + "\n");
        server.close();
        failed(error);
      }
    });
    server.on("error", failed);
    server.listen(settings.handoffPort, host, () => {
      note(label, `Waiting for the helper's hand-off on port ${settings.handoffPort}.`);
      console.log(
        "On the administrator's computer, start the helper first: " +
          `node helper.ts --port ${settings.redirectPort} --server http://<this server's address>:${settings.handoffPort}`,
      );
    });
  });
}

// ---------------------------------------------------------------------------------------------------------------
// refresh, revoke, keep-testing-token

async function refreshGrant(settings: Settings, name: string): Promise<Reply> {
  const tokens = loadTokens(name);
  const reply = await tokenRequest(settings, {
    grant_type: "refresh_token",
    refresh_token: tokens.refreshToken,
    client_id: settings.clientId,
    client_secret: settings.clientSecret,
  });
  if (reply.status === 200 && typeof reply.body?.access_token === "string") {
    storeTokens(
      {
        ...tokens,
        refreshToken: typeof reply.body.refresh_token === "string" ? reply.body.refresh_token : tokens.refreshToken,
        accessToken: reply.body.access_token,
        accessTokenExpiresAt: Date.now() + Number(reply.body.expires_in ?? 0) * 1000,
      },
      name,
    );
  }
  return reply;
}

function refusedRefresh(label: string, reply: Reply): Stop {
  if (reply.body?.error === "invalid_grant") {
    return new Stop(`[${label}] needs a new authorization: the stored refresh token was refused with invalid_grant.`);
  }
  return new Stop(`[${label}] the refresh failed; see the reply above.`);
}

async function refresh(flags: Flags): Promise<void> {
  const settings = loadSettings();
  const name = flags.testing === true ? TESTING_TOKEN_FILE : TOKEN_FILE;
  const label = flags.testing === true ? "refresh-testing" : "refresh";
  const reply = await refreshGrant(settings, name);
  report(label, "refresh: POST token endpoint with the stored refresh token", reply);
  if (reply.status !== 200 || typeof reply.body?.access_token !== "string") throw refusedRefresh(label, reply);
  note(label, `A new access token was obtained from the stored refresh token at ${new Date().toISOString()}.`);
}

async function keepTestingToken(): Promise<void> {
  storeTokens(loadTokens(), TESTING_TOKEN_FILE);
  note("keep-testing-token", "The current grant was copied to a second private file, for `refresh --testing` after day 7.");
}

async function revoke(): Promise<void> {
  const settings = loadSettings();
  const tokens = loadTokens();
  const response = await fetch(settings.revocationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: tokens.refreshToken }),
  });
  report("revoke", "revoke: POST revocation endpoint with the stored refresh token", {
    status: response.status,
    body: await readJson(response),
  });
}

// ---------------------------------------------------------------------------------------------------------------
// The Calendar API

type Context = {
  label: string;
  settings: Settings;
  token: string;
  exchanges: unknown[];
  flags: Flags;
  calendars?: Json[];
};

async function context(label: string, flags: Flags, refreshIfExpired = true): Promise<Context> {
  const settings = loadSettings();
  let tokens = loadTokens();
  const expired = tokens.accessToken === undefined || (tokens.accessTokenExpiresAt ?? 0) - 60_000 < Date.now();
  if (refreshIfExpired && expired) {
    const reply = await refreshGrant(settings, TOKEN_FILE);
    report(label, "refresh before the API calls: POST token endpoint", reply);
    if (reply.status !== 200) throw refusedRefresh(label, reply);
    tokens = loadTokens();
  }
  if (tokens.accessToken === undefined) throw new Stop(`[${label}] there is no access token stored.`);
  return { label, settings, token: tokens.accessToken, exchanges: [], flags };
}

type Call = { body?: unknown; query?: Record<string, string>; ifMatch?: string };

async function api(ctx: Context, method: string, path: string, call: Call = {}): Promise<Reply> {
  const url = new URL(ctx.settings.calendarApi + path);
  for (const [name, value] of Object.entries(call.query ?? {})) url.searchParams.set(name, value);
  const headers: Record<string, string> = { authorization: `Bearer ${ctx.token}` };
  if (call.body !== undefined) headers["content-type"] = "application/json";
  if (call.ifMatch !== undefined) headers["if-match"] = call.ifMatch;
  const response = await fetch(url, {
    method,
    headers,
    body: call.body === undefined ? undefined : JSON.stringify(call.body),
  });
  const reply: Reply = { status: response.status, body: await readJson(response) };
  ctx.exchanges.push({
    method,
    path: url.pathname + url.search,
    ifMatch: call.ifMatch,
    requestBody: call.body,
    status: reply.status,
    replyBody: reply.body,
  });
  return reply;
}

// Raw replies hold calendar identifiers and addresses, so they stay in the private folder until they are
// redacted into recordings (#154).
function keepExchanges(ctx: Context): void {
  if (ctx.exchanges.length === 0) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  writePrivate(join(privateDirectory("exchanges"), `${ctx.label}-${stamp}.json`), ctx.exchanges);
  note(ctx.label, `${ctx.exchanges.length} raw exchanges kept in the private folder's exchanges/ for redaction.`);
}

const KINDS = {
  owned: "owner",
  writable: "writer",
  "read-only": "reader",
  "free-busy": "freeBusyReader",
} as const;
type Kind = keyof typeof KINDS;

async function calendarList(ctx: Context): Promise<Json[]> {
  if (ctx.calendars !== undefined) return ctx.calendars;
  const items: Json[] = [];
  let pageToken: string | undefined;
  do {
    const reply = await api(ctx, "GET", "/users/me/calendarList", { query: pageToken ? { pageToken } : {} });
    if (reply.status !== 200) {
      report(ctx.label, "calendar list: GET /users/me/calendarList", reply);
      throw new Stop(`[${ctx.label}] the calendar list could not be read.`);
    }
    items.push(...(Array.isArray(reply.body?.items) ? reply.body.items : []));
    pageToken = typeof reply.body?.nextPageToken === "string" ? reply.body.nextPageToken : undefined;
  } while (pageToken !== undefined);
  ctx.calendars = items;
  return items;
}

// The numbers the calendars command prints, for choosing among several calendars of one access level.
function candidates(items: Json[], kind: Kind): number[] {
  const numbers = items.flatMap((item, index) => (item.accessRole === KINDS[kind] ? [index + 1] : []));
  if (kind !== "owned") return numbers;
  const secondary = numbers.filter((number) => items[number - 1].primary !== true);
  return secondary.length > 0 ? secondary : numbers;
}

async function calendar(ctx: Context, kind: Kind): Promise<string> {
  const items = await calendarList(ctx);
  const chosen = ctx.flags[kind];
  if (typeof chosen === "string") {
    const item = items[Number(chosen) - 1];
    if (item === undefined) throw new Stop(`[${ctx.label}] there is no calendar number ${chosen}.`);
    return item.id;
  }
  const numbers = candidates(items, kind);
  if (numbers.length === 0) {
    throw new Stop(`[${ctx.label}] no calendar has the access level ${KINDS[kind]}, needed for the ${kind} calendar.`);
  }
  if (numbers.length > 1) {
    throw new Stop(
      `[${ctx.label}] calendars ${numbers.join(", ")} all have the access level ${KINDS[kind]}. ` +
        `Name the ${kind} calendar with --${kind} <number>, from the calendars command.`,
    );
  }
  return items[numbers[0] - 1].id;
}

function events(calendarId: string, eventId?: string): string {
  const base = `/calendars/${encodeURIComponent(calendarId)}/events`;
  return eventId === undefined ? base : `${base}/${encodeURIComponent(eventId)}`;
}

function describeIdentifier(id: unknown): string {
  if (typeof id !== "string") return "none";
  if (id.endsWith("@group.calendar.google.com")) return "<id>@group.calendar.google.com";
  if (id.endsWith("@group.v.calendar.google.com")) return "<id>@group.v.calendar.google.com";
  if (id.includes("@")) return "shaped like an account address, <name>@<domain>";
  return "<id> with no @";
}

// A day from now at the given UTC hour, as an RFC 3339 time.
function daysAhead(days: number, hour: number, minute = 0): string {
  const date = new Date();
  date.setUTCHours(hour, minute, 0, 0);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().replace(".000", "");
}

function timedEvent(summary: string, start: string, minutes = 30, extra: Json = {}): Json {
  const end = new Date(Date.parse(start) + minutes * 60_000).toISOString().replace(".000", "");
  return { summary, start: { dateTime: start }, end: { dateTime: end }, ...extra };
}

function idOf(ctx: Context, step: string, reply: Reply): string {
  if (reply.status !== 200 || typeof reply.body?.id !== "string") {
    throw new Stop(`[${ctx.label}] ${step} did not return an event; the probe cannot go on.`);
  }
  return reply.body.id;
}

async function cleanUp(ctx: Context, calendarId: string, eventId: string): Promise<void> {
  const reply = await api(ctx, "DELETE", events(calendarId, eventId), { query: { sendUpdates: "none" } });
  report(ctx.label, "clean up: DELETE the probe's event", reply);
}

// Pages through a full read of a calendar's events, and returns the sync cursor at its end.
async function fullRead(ctx: Context, calendarId: string): Promise<string | undefined> {
  let pageToken: string | undefined;
  let count = 0;
  let status = 200;
  let syncToken: string | undefined;
  do {
    const reply = await api(ctx, "GET", events(calendarId), { query: pageToken ? { pageToken } : {} });
    status = reply.status;
    if (status !== 200) {
      report(ctx.label, "full read of the events, for a sync cursor", reply);
      return undefined;
    }
    count += Array.isArray(reply.body?.items) ? reply.body.items.length : 0;
    pageToken = typeof reply.body?.nextPageToken === "string" ? reply.body.nextPageToken : undefined;
    syncToken = typeof reply.body?.nextSyncToken === "string" ? reply.body.nextSyncToken : undefined;
  } while (pageToken !== undefined);
  note(ctx.label, `full read of the events -> ${status}, ${count} items, sync cursor ${syncToken ? "returned" : "not returned"}`);
  return syncToken;
}

async function incrementalRead(ctx: Context, calendarId: string, syncToken: string): Promise<Json[]> {
  const items: Json[] = [];
  let pageToken: string | undefined;
  do {
    const reply = await api(ctx, "GET", events(calendarId), {
      query: pageToken ? { syncToken, pageToken } : { syncToken },
    });
    report(ctx.label, "incremental read with the sync cursor", reply);
    if (reply.status !== 200) return items;
    items.push(...(Array.isArray(reply.body?.items) ? reply.body.items : []));
    pageToken = typeof reply.body?.nextPageToken === "string" ? reply.body.nextPageToken : undefined;
  } while (pageToken !== undefined);
  return items;
}

// ---------------------------------------------------------------------------------------------------------------
// Commands that call the Calendar API

async function apiCheck(flags: Flags): Promise<void> {
  const ctx = await context("api-check", flags, false);
  report(ctx.label, "one API call with the stored access token, not refreshed: GET /users/me/calendarList", await api(ctx, "GET", "/users/me/calendarList", { query: { maxResults: "1" } }));
}

async function calendars(flags: Flags): Promise<void> {
  const ctx = await context("calendars", flags);
  const items = await calendarList(ctx);
  note(ctx.label, `calendar list: GET /users/me/calendarList -> 200, ${items.length} calendars`);
  items.forEach((item, index) => {
    note(
      ctx.label,
      `#${index + 1} accessRole ${item.accessRole}, primary ${item.primary === true ? "true" : "absent or false"}, ` +
        `id ${describeIdentifier(item.id)}, fields ${Object.keys(item).sort().join(" ")}`,
    );
  });
  for (const kind of Object.keys(KINDS) as Kind[]) {
    const numbers = candidates(items, kind);
    note(ctx.label, `${kind} calendar: ${numbers.length === 1 ? `#${numbers[0]}` : numbers.length === 0 ? "none found" : `one of #${numbers.join(", #")}; choose with --${kind} <number>`}`);
  }
  keepExchanges(ctx);
}

async function writes(flags: Flags): Promise<void> {
  const ctx = await context("writes", flags);
  for (const kind of ["owned", "writable"] as Kind[]) {
    const calendarId = await calendar(ctx, kind);
    const created = await api(ctx, "POST", events(calendarId), {
      body: timedEvent("Trial write check", daysAhead(1, 10)),
      query: { sendUpdates: "none" },
    });
    report(ctx.label, `${kind} calendar: create an event`, created);
    if (created.status !== 200 || typeof created.body?.id !== "string") continue;
    report(ctx.label, `${kind} calendar: change the event`, await api(ctx, "PATCH", events(calendarId, created.body.id), {
      body: { summary: "Trial write check, changed" },
      query: { sendUpdates: "none" },
    }));
    report(ctx.label, `${kind} calendar: delete the event`, await api(ctx, "DELETE", events(calendarId, created.body.id), { query: { sendUpdates: "none" } }));
  }
  keepExchanges(ctx);
}

async function refusals(flags: Flags): Promise<void> {
  const ctx = await context("refusals", flags);
  for (const kind of ["read-only", "free-busy"] as Kind[]) {
    const calendarId = await calendar(ctx, kind);
    const created = await api(ctx, "POST", events(calendarId), {
      body: timedEvent("Trial refusal check", daysAhead(1, 11)),
      query: { sendUpdates: "none" },
    });
    report(ctx.label, `${kind} calendar: try to create an event`, created);
    if (created.status === 200 && typeof created.body?.id === "string") {
      note(ctx.label, `${kind} calendar: the create was accepted, which was not expected; deleting the event.`);
      await cleanUp(ctx, calendarId, created.body.id);
    }
  }
  keepExchanges(ctx);
}

async function freeBusyEvents(flags: Flags): Promise<void> {
  const ctx = await context("free-busy-events", flags);
  const calendarId = await calendar(ctx, "free-busy");
  const reply = await api(ctx, "GET", events(calendarId), { query: { maxResults: "5" } });
  report(ctx.label, "free/busy calendar: read its events", reply);
  const items: Json[] = Array.isArray(reply.body?.items) ? reply.body.items : [];
  const fields = new Set(items.flatMap((item) => Object.keys(item)));
  note(ctx.label, `${items.length} events read; the fields they contain: ${[...fields].sort().join(" ") || "(none)"}`);
  keepExchanges(ctx);
}

// P1: a revision precondition on a partial update, a whole-resource update and a delete.
async function probeP1(flags: Flags): Promise<void> {
  const ctx = await context("probe-p1", flags);
  const calendarId = await calendar(ctx, "owned");
  const created = await api(ctx, "POST", events(calendarId), { body: timedEvent("Trial probe P1", daysAhead(2, 10)) });
  report(ctx.label, "create an event", created);
  const id = idOf(ctx, "the create", created);
  const stale = String(created.body.etag);
  const current = await api(ctx, "PATCH", events(calendarId, id), {
    body: { summary: "Trial probe P1, changed" },
    ifMatch: stale,
  });
  report(ctx.label, "partial update (PATCH) with the current revision in If-Match", current);
  report(ctx.label, "partial update (PATCH) with a stale revision in If-Match", await api(ctx, "PATCH", events(calendarId, id), {
    body: { summary: "Trial probe P1, stale partial" },
    ifMatch: stale,
  }));
  const whole = { ...(current.body ?? created.body), summary: "Trial probe P1, stale whole" };
  report(ctx.label, "whole-resource update (PUT) with a stale revision in If-Match", await api(ctx, "PUT", events(calendarId, id), { body: whole, ifMatch: stale }));
  report(ctx.label, "delete with a stale revision in If-Match", await api(ctx, "DELETE", events(calendarId, id), { ifMatch: stale }));
  await cleanUp(ctx, calendarId, id);
  keepExchanges(ctx);
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// P2: a whole-resource update after a read, changing only the title, of an event with guests, reminders, a
// conference link and extended properties.
async function probeP2(flags: Flags): Promise<void> {
  const ctx = await context("probe-p2", flags);
  const calendarId = await calendar(ctx, "owned");
  const created = await api(ctx, "POST", events(calendarId), {
    query: { conferenceDataVersion: "1", sendUpdates: "none" },
    body: timedEvent("Trial probe P2", daysAhead(2, 12), 30, {
      attendees: [{ email: "trial-guest@example.com" }],
      reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 15 }] },
      extendedProperties: { private: { trial: "p2" }, shared: { trial: "p2" } },
      conferenceData: {
        createRequest: { requestId: base64url(randomBytes(8)), conferenceSolutionKey: { type: "hangoutsMeet" } },
      },
    }),
  });
  report(ctx.label, "create an event with a guest, reminders, a conference link and extended properties", created);
  const id = idOf(ctx, "the create", created);
  const before = await api(ctx, "GET", events(calendarId, id));
  report(ctx.label, "read the event", before);
  const updated = await api(ctx, "PUT", events(calendarId, id), {
    query: { sendUpdates: "none" },
    body: { ...before.body, summary: "Trial probe P2, changed" },
  });
  report(ctx.label, "whole-resource update (PUT) of the read event with only the title changed, no conferenceDataVersion", updated);
  const after = await api(ctx, "GET", events(calendarId, id));
  report(ctx.label, "read the event again", after);
  const old: Json = before.body ?? {};
  const now: Json = after.body ?? {};
  const keys = [...new Set([...Object.keys(old), ...Object.keys(now)])].sort();
  const verdicts = keys.map((key) => {
    if (!(key in now)) return `${key}: dropped`;
    if (!(key in old)) return `${key}: added`;
    return `${key}: ${sameJson(old[key], now[key]) ? "kept" : "changed"}`;
  });
  note(ctx.label, `field by field, before and after the update: ${verdicts.join("; ")}`);
  await cleanUp(ctx, calendarId, id);
  keepExchanges(ctx);
}

// P3: a create with a client-supplied identifier that already exists, and a delete of a deleted event.
async function probeP3(flags: Flags): Promise<void> {
  const ctx = await context("probe-p3", flags);
  const calendarId = await calendar(ctx, "owned");
  // Base32hex: lower-case a to v and digits; hexadecimal is within it.
  const id = `trialp3${randomBytes(8).toString("hex")}`;
  const body = { id, ...timedEvent("Trial probe P3", daysAhead(2, 14)) };
  report(ctx.label, "create an event with a client-supplied identifier", await api(ctx, "POST", events(calendarId), { body }));
  report(ctx.label, "create again with the same identifier", await api(ctx, "POST", events(calendarId), { body }));
  report(ctx.label, "delete the event", await api(ctx, "DELETE", events(calendarId, id)));
  report(ctx.label, "delete the already deleted event", await api(ctx, "DELETE", events(calendarId, id)));
  report(ctx.label, "read the deleted event", await api(ctx, "GET", events(calendarId, id)));
  keepExchanges(ctx);
}

// P4: an incremental read with a sync cursor after a change and a delete, and with an invalid cursor.
async function probeP4(flags: Flags): Promise<void> {
  const ctx = await context("probe-p4", flags);
  const calendarId = await calendar(ctx, "owned");
  const syncToken = await fullRead(ctx, calendarId);
  if (syncToken === undefined) throw new Stop(`[${ctx.label}] the full read returned no sync cursor.`);
  const kept = idOf(ctx, "the first create", await api(ctx, "POST", events(calendarId), { body: timedEvent("Trial probe P4 kept", daysAhead(3, 10)) }));
  const removed = idOf(ctx, "the second create", await api(ctx, "POST", events(calendarId), { body: timedEvent("Trial probe P4 removed", daysAhead(3, 11)) }));
  report(ctx.label, "change the first event", await api(ctx, "PATCH", events(calendarId, kept), { body: { summary: "Trial probe P4 kept, changed" } }));
  report(ctx.label, "delete the second event", await api(ctx, "DELETE", events(calendarId, removed)));
  const items = await incrementalRead(ctx, calendarId, syncToken);
  for (const item of items) {
    const which = item.id === kept ? "the changed event" : item.id === removed ? "the deleted event" : "another event";
    note(ctx.label, `incremental item, ${which}: status ${item.status}, fields ${Object.keys(item).sort().join(" ")}`);
  }
  report(ctx.label, "incremental read with an invalid sync cursor", await api(ctx, "GET", events(calendarId), { query: { syncToken: "trial-invalid-cursor" } }));
  await cleanUp(ctx, calendarId, kept);
  keepExchanges(ctx);
}

function describeOccurrence(item: Json): string {
  const start = item.start?.dateTime ?? item.start?.date ?? "none";
  const original = item.originalStartTime?.dateTime ?? item.originalStartTime?.date ?? "none";
  return (
    `status ${item.status}, start ${start}${item.start?.timeZone ? ` (${item.start.timeZone})` : ""}, ` +
    `originalStartTime ${original}, recurringEventId ${typeof item.recurringEventId === "string" ? "present" : "absent"}`
  );
}

async function instances(ctx: Context, calendarId: string, seriesId: string, step: string): Promise<Json[]> {
  const reply = await api(ctx, "GET", `${events(calendarId, seriesId)}/instances`);
  report(ctx.label, step, reply);
  return Array.isArray(reply.body?.items) ? reply.body.items : [];
}

// P5: a changed and a cancelled occurrence of a series, in the change feed and in an expanded windowed read.
async function probeP5(flags: Flags): Promise<void> {
  const ctx = await context("probe-p5", flags);
  const calendarId = await calendar(ctx, "owned");
  const syncToken = await fullRead(ctx, calendarId);
  if (syncToken === undefined) throw new Stop(`[${ctx.label}] the full read returned no sync cursor.`);
  const start = daysAhead(4, 9);
  const seriesId = idOf(ctx, "the series create", await api(ctx, "POST", events(calendarId), {
    body: timedEvent("Trial probe P5 series", start, 30, { recurrence: ["RRULE:FREQ=DAILY;COUNT=5"] }),
  }));
  note(ctx.label, "created a daily series of five occurrences");
  const occurrences = await instances(ctx, calendarId, seriesId, "read the series' occurrences");
  if (occurrences.length < 3) throw new Stop(`[${ctx.label}] the series has fewer than three occurrences.`);
  const moved = occurrences[1];
  const later = (time: Json) => ({ ...time, dateTime: new Date(Date.parse(time.dateTime) + 3_600_000).toISOString().replace(".000", "") });
  report(ctx.label, "change the second occurrence: new title, one hour later", await api(ctx, "PATCH", events(calendarId, moved.id), {
    body: { summary: "Trial probe P5 changed occurrence", start: later(moved.start), end: later(moved.end) },
  }));
  report(ctx.label, "cancel the third occurrence", await api(ctx, "DELETE", events(calendarId, occurrences[2].id)));
  for (const item of await incrementalRead(ctx, calendarId, syncToken)) {
    if (item.id !== seriesId && item.recurringEventId !== seriesId) continue;
    note(ctx.label, `change feed: ${item.id === seriesId ? "the series" : "an occurrence"}, ${describeOccurrence(item)}`);
  }
  const window = await api(ctx, "GET", events(calendarId), {
    query: {
      singleEvents: "true",
      orderBy: "startTime",
      timeMin: daysAhead(3, 0),
      timeMax: daysAhead(10, 0),
    },
  });
  report(ctx.label, "windowed read with the series expanded (singleEvents)", window);
  for (const item of Array.isArray(window.body?.items) ? window.body.items : []) {
    if (item.recurringEventId === seriesId) note(ctx.label, `expanded read: ${describeOccurrence(item)}`);
  }
  await cleanUp(ctx, calendarId, seriesId);
  keepExchanges(ctx);
}

// P6: a daily timed series whose clock time falls in a spring-forward gap, and in a fall-back repeat. In
// America/New_York, 2027-03-14 02:30 does not exist and 2027-11-07 01:30 happens twice.
async function probeP6(flags: Flags): Promise<void> {
  const ctx = await context("probe-p6", flags);
  const calendarId = await calendar(ctx, "owned");
  const series = [
    { name: "spring-forward gap", start: "2027-03-12T02:30:00", end: "2027-03-12T03:00:00" },
    { name: "fall-back repeat", start: "2027-11-05T01:30:00", end: "2027-11-05T02:00:00" },
  ];
  for (const { name, start, end } of series) {
    const created = await api(ctx, "POST", events(calendarId), {
      body: {
        summary: `Trial probe P6 ${name}`,
        start: { dateTime: start, timeZone: "America/New_York" },
        end: { dateTime: end, timeZone: "America/New_York" },
        recurrence: ["RRULE:FREQ=DAILY;COUNT=4"],
      },
    });
    report(ctx.label, `create a daily series at ${start.slice(11, 16)} America/New_York across the ${name}`, created);
    const id = idOf(ctx, "the series create", created);
    for (const item of await instances(ctx, calendarId, id, `read the ${name} series' occurrences`)) {
      note(ctx.label, `${name}: ${describeOccurrence(item)}`);
    }
    await cleanUp(ctx, calendarId, id);
  }
  keepExchanges(ctx);
}

// P7: an event marked private, as account A sees it on its own calendar and as a reader sees one.
async function probeP7(flags: Flags): Promise<void> {
  const ctx = await context("probe-p7", flags);
  const owned = await calendar(ctx, "owned");
  const created = await api(ctx, "POST", events(owned), {
    body: timedEvent("Trial probe P7", daysAhead(2, 16), 30, { visibility: "private" }),
  });
  report(ctx.label, "owned calendar: create an event marked private", created);
  const id = idOf(ctx, "the create", created);
  report(ctx.label, "owned calendar: read the private event as its owner", await api(ctx, "GET", events(owned, id)));
  await cleanUp(ctx, owned, id);

  const readOnly = await calendar(ctx, "read-only");
  const listed = await api(ctx, "GET", events(readOnly), { query: { maxResults: "250" } });
  if (listed.status !== 200) report(ctx.label, "read-only calendar: read its events", listed);
  const items: Json[] = Array.isArray(listed.body?.items) ? listed.body.items : [];
  const hidden = items.filter((item) => item.visibility === "private" || item.visibility === "confidential");
  note(ctx.label, `read-only calendar: ${items.length} events read, ${hidden.length} marked private`);
  for (const item of hidden) {
    note(ctx.label, `read-only calendar, a private event as a reader sees it: ${JSON.stringify(shape(item))}`);
  }
  if (hidden.length === 0) {
    note(ctx.label, "No private event was found. In account B, mark one event on the read-only calendar private and run probe-p7 again.");
  }
  keepExchanges(ctx);
}

// ---------------------------------------------------------------------------------------------------------------

const HELP = `Commands (each prints what to copy into the evidence record):
  setup                  read the client identifier and secret into the private settings file
                         [--redirect-port 8765] [--handoff-port 8766]
  authorize              candidate 1: print the authorization address, then read the pasted redirected address
  authorize --helper     candidate 2: print the address, then wait for the helper's hand-off [--listen <address>]
  authorize --omit-verifier | --omit-secret
                         step 11: exchange a code without the PKCE verifier, or without the client secret
  authorize --broad      ask for the single broad Calendar scope instead of the two narrow ones
  refresh                obtain a new access token from the stored refresh token [--testing]
  keep-testing-token     copy the current grant to a second private file, for refresh --testing
  api-check              one API call with the stored access token, without refreshing it
  calendars              the calendar list, with each calendar's access level and number
  writes                 create, change and delete an event on the owned and the writable calendar
  refusals               try to create an event on the read-only and the free/busy calendar
  free-busy-events       read the free/busy calendar's events and list the fields they contain
  revoke                 revoke the stored grant at the revocation endpoint
  probe-p1 ... probe-p7  the API probes of runbook step 16
Calendars are found by access level. Where several share one, name it: --owned 2, --writable 3, --read-only 4,
--free-busy 5, using the numbers the calendars command prints.`;

const COMMANDS: Record<string, (flags: Flags) => Promise<void>> = {
  setup,
  authorize,
  refresh,
  "keep-testing-token": keepTestingToken,
  "api-check": apiCheck,
  calendars,
  writes,
  refusals,
  "free-busy-events": freeBusyEvents,
  revoke,
  "probe-p1": probeP1,
  "probe-p2": probeP2,
  "probe-p3": probeP3,
  "probe-p4": probeP4,
  "probe-p5": probeP5,
  "probe-p6": probeP6,
  "probe-p7": probeP7,
  help: async () => console.log(HELP),
};

function parseFlags(words: string[]): Flags {
  const flags: Flags = {};
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    if (!word.startsWith("--")) throw new Stop(`Unexpected argument "${word}". Run \`node trial.ts help\`.`);
    const next = words[index + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[word.slice(2)] = next;
      index++;
    } else {
      flags[word.slice(2)] = true;
    }
  }
  return flags;
}

async function main(): Promise<number> {
  const [name = "help", ...rest] = process.argv.slice(2);
  const command = COMMANDS[name];
  try {
    if (command === undefined) throw new Stop(`Unknown command "${name}".\n${HELP}`);
    await command(parseFlags(rest));
    return 0;
  } catch (error) {
    if (error instanceof Stop) {
      console.error(error.message);
      return 1;
    }
    // An unexpected failure: its message only, as a stack could hold a request with a token in it.
    console.error(`The command failed: ${error instanceof Error ? scrub(error.message) : "unknown error"}`);
    return 2;
  } finally {
    lineReader?.close();
  }
}

process.exit(await main());

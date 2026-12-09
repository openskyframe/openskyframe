import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { fakeGoogle } from "./fake-google.ts";

const origin = "https://192.168.50.20:8443";

test("opening the application with a Google transport makes no request to Google and starts no sync cycle", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const google = fakeGoogle();
  const timedCycles: number[] = [];
  const app = openAdministration({
    directory, origin, googleTransport: google.transport,
    googleSyncTimer: (_cycle, milliseconds) => { timedCycles.push(milliseconds); return () => {}; },
  });
  t.after(() => app.close());

  await app.handle(new Request(origin + "/setup"));
  await app.handle(new Request(origin + "/health"));

  assert.deepEqual(google.received, []);
  assert.deepEqual(timedCycles, []);
});

const tokenEndpoint = "https://oauth2.googleapis.com/token";
const revokeEndpoint = "https://oauth2.googleapis.com/revoke";
const calendarListEndpoint = "https://www.googleapis.com/calendar/v3/users/me/calendarList";
const redirectUri = "http://127.0.0.1:8765/";
const codeVerifier = "a-code-verifier-of-forty-three-characters-or-more";

function codeChallenge(verifier: string) {
  return createHash("sha256").update(verifier).digest("base64url");
}

function tokenRequest(fields: Record<string, string>) {
  return new Request(tokenEndpoint, { method: "POST", body: new URLSearchParams(fields) });
}

/** An account with a calendar at each access level, connected: its refresh and access tokens from a code exchange. */
async function connectedAccount(google: ReturnType<typeof fakeGoogle>) {
  const account = google.addAccount({
    primaryCalendar: "household@example.com",
    calendars: [
      { id: "family@group.calendar.google.com", summary: "Family", accessRole: "writer" },
      { id: "school@group.calendar.google.com", summary: "School", accessRole: "writerWithoutPrivateAccess" },
      { id: "holidays@group.v.calendar.google.com", summary: "Holidays", accessRole: "reader" },
      { id: "neighbour@example.com", summary: "Neighbour", accessRole: "freeBusyReader" },
    ],
  });
  const code = google.authorize(account, { redirectUri, codeChallenge: codeChallenge(codeVerifier) });
  const exchange = await google.transport(tokenRequest({
    grant_type: "authorization_code", code, code_verifier: codeVerifier, redirect_uri: redirectUri,
    client_id: google.clientId, client_secret: google.clientSecret,
  }));
  return { account, exchange, tokens: await exchange.clone().json() as Record<string, unknown> };
}

function refresh(google: ReturnType<typeof fakeGoogle>, refreshToken: unknown) {
  return google.transport(tokenRequest({
    grant_type: "refresh_token", refresh_token: String(refreshToken), client_id: google.clientId, client_secret: google.clientSecret,
  }));
}

function calendarList(google: ReturnType<typeof fakeGoogle>, accessToken: unknown) {
  return google.transport(new Request(calendarListEndpoint, { headers: { Authorization: `Bearer ${String(accessToken)}` } }));
}

test("the fake Google answers a code exchange, a refresh and a revocation as Google documents, and a withdrawn grant with invalid_grant", async () => {
  const google = fakeGoogle();
  const { account, exchange, tokens } = await connectedAccount(google);

  assert.equal(exchange.status, 200);
  assert.deepEqual(Object.keys(tokens).sort(), ["access_token", "expires_in", "refresh_token", "scope", "token_type"]);
  assert.equal(tokens.token_type, "Bearer");
  assert.equal(typeof tokens.expires_in, "number");
  assert.deepEqual(String(tokens.scope).split(" ").sort(), [
    "https://www.googleapis.com/auth/calendar.calendarlist.readonly", "https://www.googleapis.com/auth/calendar.events",
  ]);

  const refreshed = await refresh(google, tokens.refresh_token);
  const refreshedTokens = await refreshed.json() as Record<string, unknown>;
  assert.equal(refreshed.status, 200);
  assert.deepEqual(Object.keys(refreshedTokens).sort(), ["access_token", "expires_in", "scope", "token_type"]);
  assert.notEqual(refreshedTokens.access_token, tokens.access_token);
  assert.equal((await calendarList(google, refreshedTokens.access_token)).status, 200);

  google.withdrawGrant(account);
  const withdrawn = await refresh(google, tokens.refresh_token);
  assert.equal(withdrawn.status, 400);
  assert.equal((await withdrawn.json() as Record<string, unknown>).error, "invalid_grant");
  assert.equal((await calendarList(google, refreshedTokens.access_token)).status, 401);

  const again = await connectedAccount(google);
  const revoked = await google.transport(new Request(revokeEndpoint, {
    method: "POST", body: new URLSearchParams({ token: String(again.tokens.refresh_token) }),
  }));
  assert.equal(revoked.status, 200);
  const afterRevocation = await refresh(google, again.tokens.refresh_token);
  assert.equal(afterRevocation.status, 400);
  assert.equal((await afterRevocation.json() as Record<string, unknown>).error, "invalid_grant");
  assert.equal((await calendarList(google, again.tokens.access_token)).status, 401);

  assert.deepEqual(google.received.map(({ method, url }) => `${method} ${url}`), [
    `POST ${tokenEndpoint}`, `POST ${tokenEndpoint}`, `GET ${calendarListEndpoint}`, `POST ${tokenEndpoint}`, `GET ${calendarListEndpoint}`,
    `POST ${tokenEndpoint}`, `POST ${revokeEndpoint}`, `POST ${tokenEndpoint}`, `GET ${calendarListEndpoint}`,
  ]);
  assert.equal(google.received[0]?.form?.get("code_verifier"), codeVerifier);
  assert.equal(google.received[2]?.headers.get("authorization"), `Bearer ${String(refreshedTokens.access_token)}`);
});

test("the fake Google refuses a code exchange whose code verifier does not match the code challenge", async () => {
  const google = fakeGoogle();
  const account = google.addAccount({ primaryCalendar: "household@example.com", calendars: [] });
  const code = google.authorize(account, { redirectUri, codeChallenge: codeChallenge(codeVerifier) });

  const exchange = await google.transport(tokenRequest({
    grant_type: "authorization_code", code, code_verifier: "another-verifier", redirect_uri: redirectUri,
    client_id: google.clientId, client_secret: google.clientSecret,
  }));

  assert.equal(exchange.status, 400);
  assert.equal((await exchange.json() as Record<string, unknown>).error, "invalid_grant");
});

test("the fake Google's calendar list carries each of the five access levels and marks one calendar as primary", async () => {
  const google = fakeGoogle();
  const { tokens } = await connectedAccount(google);

  const reply = await calendarList(google, tokens.access_token);
  const { items } = await reply.json() as { items: Record<string, unknown>[] };

  assert.equal(reply.status, 200);
  assert.deepEqual(items.map(({ accessRole }) => accessRole).sort(),
    ["freeBusyReader", "owner", "reader", "writer", "writerWithoutPrivateAccess"]);
  assert.deepEqual(items.filter(({ primary }) => primary === true).map(({ id, accessRole }) => ({ id, accessRole })),
    [{ id: "household@example.com", accessRole: "owner" }]);
});

// The kept samples of Google's replies. Hand-written from Google's reference pages (OAuth 2.0 for installed
// applications, and the CalendarList resource and its list method), until the trial (#83) keeps redacted recordings of
// real replies, which then replace them.
const samples = new URL("recorded/google-samples/", import.meta.url);

function sample(name: string) {
  return JSON.parse(readFileSync(new URL(name, samples), "utf8")) as unknown;
}

/**
 * How a reply's fields differ from a sample's in name or type. Each element of an array is compared with the
 * sample's element it differs from least, so a primary calendar is compared with the sample's primary calendar.
 */
function shapeDifferences(expected: unknown, actual: unknown, path = "reply"): string[] {
  const kind = (value: unknown) => value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  if (kind(expected) !== kind(actual)) return [`${path} is ${kind(actual)}, the sample's is ${kind(expected)}`];
  if (Array.isArray(expected) && Array.isArray(actual)) {
    if (expected.length === 0) return actual.length === 0 ? [] : [`${path} has elements, the sample's has none to compare with`];
    return actual.flatMap((element, index) => {
      const each = expected.map((option) => shapeDifferences(option, element, `${path}[${index}]`));
      return each.reduce((closest, differences) => differences.length < closest.length ? differences : closest);
    });
  }
  if (kind(expected) !== "object") return [];
  const want = expected as Record<string, unknown>;
  const have = actual as Record<string, unknown>;
  return [
    ...Object.keys(have).filter((name) => !(name in want)).map((name) => `${path}.${name} is not in the sample`),
    ...Object.keys(want).filter((name) => !(name in have)).map((name) => `${path}.${name} is missing`),
    ...Object.keys(want).filter((name) => name in have).flatMap((name) => shapeDifferences(want[name], have[name], `${path}.${name}`)),
  ];
}

test("the fake Google's token and calendar list replies have the fields of the hand-written samples, by name and type", async () => {
  const google = fakeGoogle();
  const { account, tokens } = await connectedAccount(google);
  const refreshed = await (await refresh(google, tokens.refresh_token)).json();
  const list = await (await calendarList(google, tokens.access_token)).json();
  google.withdrawGrant(account);
  const withdrawn = await (await refresh(google, tokens.refresh_token)).json();

  assert.deepEqual(shapeDifferences(sample("token-code-exchange.json"), tokens), []);
  assert.deepEqual(shapeDifferences(sample("token-refresh.json"), refreshed), []);
  assert.deepEqual(shapeDifferences(sample("token-refresh-withdrawn.json"), withdrawn), []);
  assert.deepEqual(shapeDifferences(sample("calendar-list.json"), list), []);
});

test("the comparison with the samples fails when a field's name or type differs", () => {
  const kept = sample("calendar-list.json") as { items: Record<string, unknown>[] };
  const [primary, shared] = kept.items;
  const { accessRole, ...rest } = shared ?? {};
  const renamed = { ...kept, items: [primary, { ...rest, access_role: accessRole }] };
  const retyped = { ...kept, items: [{ ...primary, primary: "true" }, shared] };

  assert.deepEqual(shapeDifferences(kept, kept), []);
  assert.deepEqual(shapeDifferences(kept, renamed), ["reply.items[1].access_role is not in the sample", "reply.items[1].accessRole is missing"]);
  assert.deepEqual(shapeDifferences(kept, retyped), ["reply.items[0].primary is string, the sample's is boolean"]);
  assert.deepEqual(shapeDifferences(sample("token-refresh.json"), { ...(sample("token-refresh.json") as object), expires_in: "3599" }),
    ["reply.expires_in is string, the sample's is number"]);
});

test("each scripted failure is produced on the next request to the fake Google and then clears", async () => {
  const google = fakeGoogle();
  const { tokens } = await connectedAccount(google);
  const received = google.received.length;

  google.failNext("unreachable");
  await assert.rejects(calendarList(google, tokens.access_token), TypeError);
  assert.equal(google.received.length, received, "an unreachable Google receives nothing");
  assert.equal((await calendarList(google, tokens.access_token)).status, 200);

  google.failNext("slow-down");
  const slowDown = await calendarList(google, tokens.access_token);
  assert.equal(slowDown.status, 429);
  assert.equal((await slowDown.json() as { error: { errors: { reason: string }[] } }).error.errors[0]?.reason, "rateLimitExceeded");
  assert.equal((await calendarList(google, tokens.access_token)).status, 200);

  google.failNext("server-error");
  const serverError = await refresh(google, tokens.refresh_token);
  assert.equal(serverError.status, 500);
  assert.equal((await refresh(google, tokens.refresh_token)).status, 200);
});

test("the package manifest declares no runtime dependencies", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as Record<string, unknown>;

  assert.equal("dependencies" in manifest, false);
});

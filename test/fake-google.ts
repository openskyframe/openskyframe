// A fake Google for tests: the transport an application is opened with in place of the built-in HTTP client. It
// holds accounts and their grants, answers Google's token endpoint (code exchange, refresh, revocation) and the
// calendar list, records every request it receives, and produces scripted failures. Later tickets extend it with
// events. Its replies have the fields of the kept samples in `test/recorded/google-samples/`, which
// `test/google-transport.test.ts` compares them with.
import { createHash, randomBytes } from "node:crypto";
import type { GoogleTransport } from "../src/google-transport.ts";

/** What a calendar's entry in the calendar list says the account may do with it. */
export type FakeAccessRole = "owner" | "writer" | "writerWithoutPrivateAccess" | "reader" | "freeBusyReader";

export interface FakeCalendar {
  id: string;
  summary: string;
  accessRole: FakeAccessRole;
}

/** A failure the fake produces on the next request it is sent, and then clears. */
export type FakeGoogleFailure = "unreachable" | "slow-down" | "server-error";

/** A request the fake received, as Google would have. */
export interface ReceivedRequest {
  method: string;
  url: string;
  headers: Headers;
  /** The form a POST carried. */
  form?: URLSearchParams;
}

interface FakeAccount {
  primaryCalendar: string;
  timeZone: string;
  calendars: FakeCalendar[];
}

interface Grant {
  account: FakeAccount;
  scope: string;
  withdrawn: boolean;
}

const tokenEndpoint = "https://oauth2.googleapis.com/token";
const revokeEndpoint = "https://oauth2.googleapis.com/revoke";
const calendarApi = "https://www.googleapis.com/calendar/v3/";

/** The two scopes the household's grant carries: the list of calendars, and the events on them. */
export const grantedScope = [
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events",
].join(" ");

const accessTokenLifetime = 3599;

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body, undefined, 2), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
}

/** The token endpoint's refusal, as OAuth 2.0 words it. */
function tokenRefusal(status: number, error: string, description: string) {
  return json(status, { error, error_description: description });
}

/** The Calendar API's refusal, as Google words its errors. */
function apiRefusal(code: number, status: string, reason: string, domain: string, message: string) {
  return json(code, { error: { code, message, errors: [{ message, domain, reason }], status } });
}

export function fakeGoogle({ clientId = "fake-client.apps.googleusercontent.com", clientSecret = "fake-client-secret" } = {}) {
  const received: ReceivedRequest[] = [];
  const failures: FakeGoogleFailure[] = [];
  const codes = new Map<string, { account: FakeAccount; redirectUri: string; codeChallenge: string }>();
  const refreshTokens = new Map<string, Grant>();
  const accessTokens = new Map<string, Grant>();
  const token = (prefix: string) => `${prefix}-${randomBytes(12).toString("base64url")}`;

  function issueAccessToken(grant: Grant) {
    const accessToken = token("access");
    accessTokens.set(accessToken, grant);
    return { access_token: accessToken, expires_in: accessTokenLifetime, scope: grant.scope, token_type: "Bearer" };
  }

  function answerToken(form: URLSearchParams) {
    if (form.get("client_id") !== clientId || form.get("client_secret") !== clientSecret) {
      return tokenRefusal(401, "invalid_client", "Unauthorized");
    }
    const grantType = form.get("grant_type");
    if (grantType === "authorization_code") {
      const code = form.get("code") ?? "";
      const issued = codes.get(code);
      codes.delete(code);
      const verifier = form.get("code_verifier") ?? "";
      if (!issued || issued.redirectUri !== form.get("redirect_uri")
        || createHash("sha256").update(verifier).digest("base64url") !== issued.codeChallenge) {
        return tokenRefusal(400, "invalid_grant", "Bad Request");
      }
      const grant = { account: issued.account, scope: grantedScope, withdrawn: false };
      const refreshToken = token("refresh");
      refreshTokens.set(refreshToken, grant);
      const { access_token, expires_in, scope, token_type } = issueAccessToken(grant);
      return json(200, { access_token, expires_in, refresh_token: refreshToken, scope, token_type });
    }
    if (grantType === "refresh_token") {
      const grant = refreshTokens.get(form.get("refresh_token") ?? "");
      if (!grant || grant.withdrawn) return tokenRefusal(400, "invalid_grant", "Token has been expired or revoked.");
      return json(200, issueAccessToken(grant));
    }
    return tokenRefusal(400, "unsupported_grant_type", "Invalid grant_type: " + (grantType ?? ""));
  }

  function answerRevoke(tokenToRevoke: string) {
    const grant = refreshTokens.get(tokenToRevoke) ?? accessTokens.get(tokenToRevoke);
    if (!grant || grant.withdrawn) return tokenRefusal(400, "invalid_token", "Token expired or revoked");
    grant.withdrawn = true;
    return new Response(null, { status: 200 });
  }

  function calendarListEntry(account: FakeAccount, calendar: FakeCalendar) {
    const primary = calendar.id === account.primaryCalendar;
    return {
      kind: "calendar#calendarListEntry",
      etag: `"${createHash("sha256").update(calendar.id + calendar.accessRole + calendar.summary).digest("hex").slice(0, 16)}"`,
      id: calendar.id,
      summary: calendar.summary,
      timeZone: account.timeZone,
      colorId: primary ? "14" : "7",
      backgroundColor: primary ? "#9fe1e7" : "#42d692",
      foregroundColor: "#000000",
      ...primary ? { selected: true } : {},
      accessRole: calendar.accessRole,
      defaultReminders: primary ? [{ method: "popup", minutes: 10 }] : [],
      ...primary ? { notificationSettings: { notifications: [{ type: "eventCreation", method: "email" }] } } : {},
      ...primary ? { primary: true } : {},
      conferenceProperties: { allowedConferenceSolutionTypes: ["hangoutsMeet"] },
    };
  }

  function answerCalendarApi(request: Request, path: string) {
    const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
    const grant = bearer === undefined ? undefined : accessTokens.get(bearer);
    if (!grant || grant.withdrawn) {
      return apiRefusal(401, "UNAUTHENTICATED", "authError", "global", "Request had invalid authentication credentials.");
    }
    if (request.method === "GET" && path === "users/me/calendarList") {
      const { account } = grant;
      return json(200, {
        kind: "calendar#calendarList",
        etag: `"${createHash("sha256").update(JSON.stringify(account.calendars)).digest("hex").slice(0, 16)}"`,
        nextSyncToken: token("sync"),
        items: account.calendars.map((calendar) => calendarListEntry(account, calendar)),
      });
    }
    return apiRefusal(404, "NOT_FOUND", "notFound", "global", "Not Found");
  }

  const transport: GoogleTransport = async (request) => {
    const failure = failures.shift();
    if (failure === "unreachable") throw new TypeError("fetch failed");
    const form = request.method === "POST" ? new URLSearchParams(await request.text()) : undefined;
    received.push({ method: request.method, url: request.url, headers: new Headers(request.headers), form });
    if (failure === "slow-down") return apiRefusal(429, "RESOURCE_EXHAUSTED", "rateLimitExceeded", "usageLimits", "Rate Limit Exceeded");
    if (failure === "server-error") return apiRefusal(500, "INTERNAL", "backendError", "global", "Backend Error");
    const url = new URL(request.url);
    const address = url.origin + url.pathname;
    if (request.method === "POST" && address === tokenEndpoint) return answerToken(form ?? new URLSearchParams());
    if (request.method === "POST" && address === revokeEndpoint) {
      return answerRevoke(url.searchParams.get("token") ?? form?.get("token") ?? "");
    }
    if (address.startsWith(calendarApi)) return answerCalendarApi(request, address.slice(calendarApi.length));
    return json(404, { error: { code: 404, message: "Not Found", status: "NOT_FOUND" } });
  };

  return {
    transport,
    /** Every request the fake received, in order. A request sent while Google is unreachable is not among them. */
    received,
    /** The OAuth client the household is expected to have created, which the token endpoint checks. */
    clientId,
    clientSecret,
    /**
     * Adds a Google account, identified by its primary calendar, which it owns, and with the other calendars given
     * in its calendar list.
     */
    addAccount({ primaryCalendar, timeZone = "America/Chicago", calendars }: { primaryCalendar: string; timeZone?: string; calendars: FakeCalendar[] }) {
      const account: FakeAccount = { primaryCalendar, timeZone, calendars: [] };
      account.calendars = [{ id: primaryCalendar, summary: primaryCalendar, accessRole: "owner" }, ...calendars];
      return account;
    },
    /**
     * The account's consent on Google's consent screen: the authorization code with which Google redirects to the
     * address given, for the PKCE code challenge given (S256).
     */
    authorize(account: FakeAccount, { redirectUri, codeChallenge }: { redirectUri: string; codeChallenge: string }) {
      const code = token("code");
      codes.set(code, { account, redirectUri, codeChallenge });
      return code;
    },
    /** Google withdraws every grant the account gave: its refresh tokens are answered with invalid_grant. */
    withdrawGrant(account: FakeAccount) {
      for (const grant of refreshTokens.values()) if (grant.account === account) grant.withdrawn = true;
    },
    /** Scripts a failure for the next request. Several are produced in the order they were scripted, one a request. */
    failNext(failure: FakeGoogleFailure) {
      failures.push(failure);
    },
  };
}

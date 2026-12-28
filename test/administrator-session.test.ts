// The administrator session and the setup claim's wrong setup codes (#112): requests to the app's handler. The
// session runs on the clock the administration module is given, which the test drives, so that its idle limit of 24
// hours and its cap of 7 days after sign-in (#311) are asserted without waiting. The administrator password is hashed at a small cost.
//
// Requests that a test posts in one statement reach their password check in the order they were posted, and all of
// them before the first check ends: a check ends on a later turn of the event loop than the one that posted them.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";

const origin = "https://192.168.50.20:8443";
const password = "window garden night lamp";
const timezone = "America/Chicago";
const hour = 60 * 60 * 1000;
const idleLimit = 24 * hour;
const sessionCookie = "__Host-openskyframe-admin";

/** A household that is not claimed yet, on a clock that moves only when the test says so. */
function unclaimedHousehold(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  let time = Date.UTC(2027, 0, 4, 12);
  const open = () => openAdministration({ directory, origin, now: () => time, passwordCost: 1024 });
  let app = open();
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const post = (path: string, fields: Record<string, string>, cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  return {
    get app() { return app; },
    post,
    /** Posts the setup claim with a valid password and timezone. */
    claim: (setupCode: string) => post("/setup", { setupCode, password, timezone }),
    /** Opens the administration page with a cookie. */
    administration: (cookie: string) => app.handle(new Request(origin + "/admin", { headers: { Cookie: cookie } })),
    advance(milliseconds: number) { time += milliseconds; },
    restart() {
      app.close();
      app = open();
    },
  };
}

/** A claimed household, with a sign-in that answers the session cookie it set. */
async function claimedHousehold(t: TestContext) {
  const household = unclaimedHousehold(t);
  assert.equal((await household.claim(household.app.setupCode ?? "")).status, 303);
  async function signIn(cookie = "") {
    const reply = await household.post("/sign-in", { password }, cookie);
    assert.equal(reply.headers.get("location"), "/admin");
    const setCookie = reply.headers.getSetCookie().find((each) => each.startsWith(sessionCookie + "=")) ?? "";
    return { setCookie, cookie: setCookie.split(";")[0] };
  }
  /** Asserts that a cookie opens the administration page, or that it is sent to sign-in. */
  async function assertOpens(cookie: string, opens: boolean, label: string) {
    const reply = await household.administration(cookie);
    if (opens) {
      assert.equal(reply.status, 200, label);
      assert.match(await reply.text(), /America\/Chicago/, label);
    } else {
      assert.equal(reply.status, 303, label);
      assert.equal(reply.headers.get("location"), "/sign-in", label);
    }
  }
  return { ...household, signIn, assertOpens };
}

/** The Max-Age, in seconds, with which a reply sends the session cookie again, or undefined when it sends none. */
function sentLifetime(reply: Response, cookie: string) {
  const sent = reply.headers.getSetCookie().filter((each) => each.startsWith(sessionCookie + "="));
  assert.ok(sent.length <= 1, "the session cookie is sent at most once");
  if (!sent[0]) return undefined;
  const [, lifetime] = /^(?:.*); Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=(\d+)$/.exec(sent[0]) ?? [];
  assert.equal(sent[0].split(";")[0], cookie, "the session keeps its token");
  return Number(lifetime);
}

test("a request within the idle limit moves the end of the session and the cookie's lifetime to 24 hours after that request", async (t) => {
  const { signIn, administration, assertOpens, advance } = await claimedHousehold(t);
  const { cookie } = await signIn();

  advance(idleLimit - 1);
  const reply = await administration(cookie);
  assert.equal(reply.status, 200);
  assert.equal(sentLifetime(reply, cookie), 86_400);

  advance(idleLimit - 1);
  await assertOpens(cookie, true, "a millisecond before 24 hours after the last request");
});

test("a session left without a request for 24 hours is sent to sign-in, and the reply sends its cookie no further", async (t) => {
  const { signIn, administration, assertOpens, advance } = await claimedHousehold(t);
  const { cookie } = await signIn();
  advance(hour);
  await assertOpens(cookie, true, "an hour after sign-in");

  advance(idleLimit);
  const reply = await administration(cookie);

  assert.equal(reply.headers.get("location"), "/sign-in");
  assert.equal(sentLifetime(reply, cookie), undefined);
  await assertOpens(cookie, false, "the refused request did not open the session again");
});

test("a session that stays active is sent to sign-in 7 days after its sign-in, and its cookie's lifetime never reaches past that", async (t) => {
  const { signIn, administration, assertOpens, advance } = await claimedHousehold(t);
  const { cookie } = await signIn();

  for (let elapsed = 12; elapsed <= 144; elapsed += 12) {
    advance(12 * hour);
    assert.equal(sentLifetime(await administration(cookie), cookie), 86_400, `${elapsed} hours after sign-in`);
  }
  advance(12 * hour);
  assert.equal(sentLifetime(await administration(cookie), cookie), 43_200, "12 hours before the cap");
  advance(12 * hour - 1);
  await assertOpens(cookie, true, "a millisecond before 7 days");
  advance(1);
  await assertOpens(cookie, false, "at 7 days");
});

test("the session cookie keeps its name and attributes, and lasts 24 hours from sign-in", async (t) => {
  const { signIn } = await claimedHousehold(t);
  const { setCookie } = await signIn();

  assert.match(setCookie, new RegExp(`^${sessionCookie}=[A-Za-z0-9_-]{43}; `));
  assert.equal(setCookie.replace(/=[A-Za-z0-9_-]{43};/, "=TOKEN;"),
    `${sessionCookie}=TOKEN; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=86400`);
});

test("after sign-out the session's cookie no longer opens the administration page, and another session still does", async (t) => {
  const { signIn, assertOpens, post } = await claimedHousehold(t);
  const signedOut = (await signIn()).cookie;
  const other = (await signIn()).cookie;
  await assertOpens(signedOut, true, "before sign-out");

  const reply = await post("/sign-out", {}, signedOut);

  assert.equal(reply.headers.get("location"), "/sign-in");
  assert.equal(reply.headers.get("set-cookie"), `${sessionCookie}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`);
  await assertOpens(signedOut, false, "the signed-out session");
  await assertOpens(other, true, "a session in another browser");
});

/** Posts a form of administration whose body ends only when the test says so, and gives its reply once it does. */
function slowPost(app: { handle(request: Request): Promise<Response> }, cookie: string) {
  let endBody = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      endBody = () => {
        controller.enqueue(new TextEncoder().encode("recoveryKey=none"));
        controller.close();
      };
    },
  });
  // A body sent as a stream needs duplex, which the type of the options does not name.
  const options = {
    method: "POST", headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" }, body, duplex: "half",
  };
  const reply = app.handle(new Request(origin + "/admin/backups/recovery-key/confirm", options));
  return () => {
    endBody();
    return reply;
  };
}

test("a request still being answered when its session signs out does not send the session cookie again", async (t) => {
  const { app, signIn, post, assertOpens } = await claimedHousehold(t);
  const { cookie } = await signIn();
  const finish = slowPost(app, cookie);

  await post("/sign-out", {}, cookie);
  const reply = await finish();

  assert.equal(reply.status, 409, "the request had its session when it came");
  assert.equal(sentLifetime(reply, cookie), undefined);
  await assertOpens(cookie, false, "after the late reply");
});

test("a request still being answered when another sign-in replaces its session does not send the replaced cookie over the new one", async (t) => {
  const { app, signIn, assertOpens } = await claimedHousehold(t);
  const replaced = (await signIn()).cookie;
  const finish = slowPost(app, replaced);

  const { cookie } = await signIn(replaced);
  const reply = await finish();

  assert.equal(reply.status, 409, "the request had its session when it came");
  assert.equal(sentLifetime(reply, replaced), undefined);
  await assertOpens(replaced, false, "the replaced session after the late reply");
  await assertOpens(cookie, true, "the session of the new sign-in after the late reply");
});

test("a paired wall display's requests, the stylesheet and a post from another origin do not extend a session in the same browser", async (t) => {
  const { app, post, signIn, assertOpens, advance } = await claimedHousehold(t);
  const wall = (await post("/wall/connect", { serverUrl: origin })).headers.getSetCookie()[0].split(";")[0];
  const waiting = await app.handle(new Request(origin + "/wall", { headers: { Cookie: wall } }));
  const code = /<code[^>]*>([A-F0-9-]+)<\/code>/.exec(await waiting.text())?.[1] ?? "";
  assert.equal((await post("/admin/displays", { code }, (await signIn()).cookie)).status, 303);
  const { cookie } = await signIn();
  advance(idleLimit - 1);

  for (const [method, path, from, status] of [
    ["GET", "/wall", origin, 303], ["GET", "/wall/calendar", origin, 200], ["GET", "/wall/snapshot", origin, 200],
    ["GET", "/wall/pairing-status", origin, 200], ["GET", "/styles.css", origin, 200],
    ["POST", "/admin/calendar", "https://192.168.50.20:9443", 403],
  ] as const) {
    const reply = await app.handle(new Request(origin + path, {
      method, headers: { Origin: from, Cookie: `${wall}; ${cookie}`, "Content-Type": "application/x-www-form-urlencoded" },
    }));
    assert.equal(reply.status, status, `${method} ${path}`);
    assert.equal(sentLifetime(reply, cookie), undefined, `${method} ${path}`);
    await reply.body?.cancel();
  }

  advance(1);
  await assertOpens(cookie, false, "24 hours after sign-in");
});

// A browser says in Sec-Fetch-Site where a request came from: none is a typed address or a bookmark, and same-origin a
// link or a form of the server's own pages. SameSite=Strict still sends the cookie with a request from another port of
// the host or from a sibling subdomain, which is same-site.
for (const { from, extended } of [
  { from: "same-origin", extended: true }, { from: "none", extended: true }, { from: undefined, extended: true },
  { from: "same-site", extended: false }, { from: "cross-site", extended: false },
]) {
  test(`a request for administration with Sec-Fetch-Site ${from ?? "absent"} is answered and ${extended ? "extends" : "does not extend"} the session`, async (t) => {
    const { app, signIn, assertOpens, advance } = await claimedHousehold(t);
    const { cookie } = await signIn();
    advance(idleLimit - 1);

    for (const path of ["/admin", "/"]) {
      const reply = await app.handle(new Request(origin + path, {
        headers: { Cookie: cookie, ...(from === undefined ? {} : { "Sec-Fetch-Site": from }) },
      }));
      assert.equal(reply.status, path === "/" ? 303 : 200, path);
      if (path === "/") assert.equal(reply.headers.get("location"), "/admin");
      assert.equal(sentLifetime(reply, cookie), extended ? 86_400 : undefined, path);
    }

    advance(1);
    await assertOpens(cookie, extended, "24 hours after sign-in");
  });
}

test("a form of administration that the browser posts from the server's own page extends the session", async (t) => {
  const { app, signIn, assertOpens, advance } = await claimedHousehold(t);
  const { cookie } = await signIn();
  advance(idleLimit - 1);

  const reply = await app.handle(new Request(origin + "/admin/backups/recovery-key", {
    method: "POST", headers: { Origin: origin, Cookie: cookie, "Sec-Fetch-Site": "same-origin" }, body: new URLSearchParams(),
  }));

  assert.equal(reply.status, 200);
  assert.equal(sentLifetime(reply, cookie), 86_400);
  advance(1);
  await assertOpens(cookie, true, "24 hours after sign-in");
});

test("after a restart no session from before it opens the administration page, and a sign-in after it does", async (t) => {
  const household = await claimedHousehold(t);
  const { signIn, assertOpens } = household;
  const first = (await signIn()).cookie;
  const second = (await signIn()).cookie;

  household.restart();

  await assertOpens(first, false, "the first session after the restart");
  await assertOpens(second, false, "the second session after the restart");
  await assertOpens((await signIn()).cookie, true, "a session signed in after the restart");
});

test("a sign-in that carries a session ends that session, and the session it opens is the browser's only one", async (t) => {
  const { signIn, assertOpens } = await claimedHousehold(t);
  const earlier = (await signIn()).cookie;
  const other = (await signIn()).cookie;

  const later = (await signIn(earlier)).cookie;

  assert.notEqual(later, earlier);
  await assertOpens(earlier, false, "the session the sign-in carried");
  await assertOpens(later, true, "the session the sign-in opened");
  await assertOpens(other, true, "a session the sign-in did not carry");
});

test("twenty wrong setup codes followed by the correct one, with a valid password and timezone, claim the installation", async (t) => {
  const { app, claim, post } = unclaimedHousehold(t);
  const setupCode = app.setupCode ?? "";
  assert.ok(setupCode);

  for (let attempt = 1; attempt <= 20; attempt += 1) {
    const reply = await claim(`wrong-setup-code-${attempt}`);
    assert.equal(reply.status, 400, `wrong setup code ${attempt}`);
    assert.equal(reply.headers.get("retry-after"), null, `wrong setup code ${attempt}`);
    assert.match(await reply.text(), /Enter the one-time setup code that the setup-code command shows on the server\./, `wrong setup code ${attempt}`);
  }
  const claimed = await claim(setupCode);

  assert.equal(claimed.status, 303);
  assert.equal(claimed.headers.get("location"), "/sign-in");
  assert.equal(app.setupCode, undefined);
  assert.equal((await post("/sign-in", { password })).headers.get("location"), "/admin");
});

test("a wrong setup code posted while a password is being checked is answered as a wrong setup code, not as busy, and the correct one posted then is told to try again", async (t) => {
  const { app, claim } = unclaimedHousehold(t);
  const setupCode = app.setupCode ?? "";

  const [claimed, wrongCode, busy] = await Promise.all([claim(setupCode), claim("wrong-setup-code"), claim(setupCode)]);

  assert.equal(claimed.headers.get("location"), "/sign-in");
  assert.equal(wrongCode.status, 400);
  assert.equal(wrongCode.headers.get("retry-after"), null);
  const wrongPage = await wrongCode.text();
  assert.match(wrongPage, /Enter the one-time setup code that the setup-code command shows on the server\./);
  assert.doesNotMatch(wrongPage, /Another setup request is in progress/);
  // The correct code, posted at the same moment, reaches the check and finds it taken: the wrong code did not.
  assert.equal(busy.status, 429);
  assert.match(await busy.text(), /Another setup request is in progress\. Try again\./);
});

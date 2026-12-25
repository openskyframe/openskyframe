// The limit on wrong passwords at the sign-in page (#110, #111): requests to the app's handler, with the clock the
// limit runs on driven by the test. A recognized browser has a count of its own, and every other browser shares one.
// No test here waits.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { request } from "node:https";
import { test, type TestContext } from "node:test";
import { operationalLog, type OperationalLog } from "../src/operational-log.ts";
import { startAdministrationServer } from "../src/server.ts";
import { privateDataDirectory, withDatabase } from "./recorded-household.ts";
import { lesson, minute, origin, password, seriesHousehold, storedEvents, withFields, wrongPassword } from "./series-fixture.ts";
import { serverCertificates } from "./update-household.ts";

const incorrect = '<p class="error" role="alert" id="page-error">The password is incorrect.</p>';
/** What every browser that is not recognized is told in the refusal period of the count they share. */
const refusedShared = /<p class="error" role="alert" id="page-error">Too many wrong passwords were entered\. Sign-in is refused for (\d+) (minutes?) in browsers the administrator has not signed in from before\. A browser the administrator has signed in from is not affected\.<\/p>/;
/** What a recognized browser is told in its own refusal period. */
const refusedHere = /<p class="error" role="alert" id="page-error">Too many wrong passwords were entered in this browser\. Try again in (\d+) (minutes?)\.<\/p>/;
const browserCookie = "__Host-openskyframe-browser";
const day = 24 * 60 * minute;

/** The cookie a reply sets under a name, with its attributes. */
function cookieSet(reply: Response, name: string) {
  return reply.headers.getSetCookie().find((cookie) => cookie.startsWith(name + "="));
}

/** A household with a paired wall display that may edit its native calendar, and a sign-in page to post to. */
async function signInHousehold(t: TestContext, log?: OperationalLog) {
  const household = await seriesHousehold(t, { log });
  /** Posts a sign-in with a password, or with no password field at all (null), and with any headers given. */
  const signIn = (typed: string | null, headers: Record<string, string> = {}) => household.app.handle(new Request(`${origin}/sign-in`, {
    method: "POST", headers: { Origin: origin, ...headers }, body: new URLSearchParams(typed === null ? {} : { password: typed }),
  }));
  /** Posts wrong passwords, each answered as an ordinary wrong password: no wait is told, not even by the fifth. */
  async function fail(times: number, typed: string | null = wrongPassword, headers: Record<string, string> = {}) {
    for (let count = 1; count <= times; count++) {
      const refused = await signIn(typed, headers);
      assert.equal(refused.status, 401, `wrong password ${count} of ${times}`);
      assert.equal(refused.headers.get("retry-after"), null, `wrong password ${count} of ${times}`);
      assert.ok((await refused.text()).includes(incorrect), `wrong password ${count} of ${times}`);
    }
  }
  /** Asserts that a sign-in was refused in a refusal period, with the wait it was told in seconds and in minutes. */
  async function assertRefused(reply: Response, seconds: string, minutes: string, label: string, told = refusedShared) {
    assert.equal(reply.status, 429, label);
    assert.equal(reply.headers.get("retry-after"), seconds, label);
    assert.deepEqual((await reply.text()).match(told)?.slice(1), [minutes, minutes === "1" ? "minute" : "minutes"], label);
  }
  /** Asserts that the correct password signs in: a session that opens the administration page. */
  async function assertSignsIn(reply: Response, label: string) {
    assert.equal(reply.status, 303, label);
    assert.equal(reply.headers.get("location"), "/admin", label);
    const session = cookieSet(reply, "__Host-openskyframe-admin")?.split(";")[0] ?? "";
    assert.equal((await household.send("/admin", session)).status, 200, label);
  }
  /**
   * Signs in with the correct password, from a browser that presents the headers given, and gives the headers with
   * which the browser is recognized from then on: the recognized-browser cookie alone, with no session.
   */
  async function recognizedBrowser(headers: Record<string, string> = {}) {
    const reply = await signIn(password, headers);
    await assertSignsIn(reply, "the sign-in that makes the browser recognized");
    const cookie = cookieSet(reply, browserCookie)?.split(";")[0];
    assert.ok(cookie, "Expected a recognized-browser cookie");
    return { Cookie: cookie };
  }
  const title = () => storedEvents(household.directory).find(({ id }) => id === lesson)?.title;
  /**
   * Opens the lesson's series form at the wall display and gives what posts it renamed with a password, so that a
   * test can post it at the same moment as a sign-in: its password is then being checked when the sign-in arrives.
   */
  async function seriesEdit() {
    const { path, fields } = await household.openSeriesForm();
    return (typed: string) => household.post(path, withFields(fields, { title: "Cello lesson", password: typed }), household.wall);
  }
  return { ...household, signIn, fail, assertRefused, assertSignsIn, recognizedBrowser, title, seriesEdit };
}

type SignInHousehold = Awaited<ReturnType<typeof signInHousehold>>;

test("four consecutive wrong passwords at sign-in are each answered as incorrect with no wait, and the correct password posted next signs in", async (t) => {
  const { fail, signIn, assertSignsIn } = await signInHousehold(t);

  await fail(4);

  await assertSignsIn(await signIn(password), "after four wrong passwords");
});

test("the fifth consecutive wrong password at sign-in is answered as incorrect, and a sign-in a millisecond before one minute has passed is refused with the correct or a wrong password, while the correct password at one minute signs in", async (t) => {
  const { fail, signIn, pass, assertRefused, assertSignsIn } = await signInHousehold(t);
  await fail(5);

  pass(minute - 1);
  await assertRefused(await signIn(password), "1", "1", "the correct password");
  await assertRefused(await signIn(wrongPassword), "1", "1", "a wrong password");
  pass(1);

  await assertSignsIn(await signIn(password), "at one minute");
});

test("each further wrong password at sign-in, posted after the period before it has ended, starts the next refusal period: two, four, eight, then fifteen minutes, and fifteen again", async (t) => {
  const { fail, signIn, pass, assertRefused, assertSignsIn } = await signInHousehold(t);
  await fail(4);
  const periods: number[] = [];

  for (const minutes of [1, 2, 4, 8, 15, 15, 15]) {
    // Posted outside a refusal period: checked, answered as incorrect and counted.
    await fail(1);
    // Refused at once, told the whole period.
    await assertRefused(await signIn(password), String(minutes * 60), String(minutes), `${minutes} minutes, at its start`);
    pass(minutes * minute - 1);
    for (const typed of [password, wrongPassword]) await assertRefused(await signIn(typed), "1", "1", `${minutes} minutes, a millisecond before its end`);
    pass(1);
    periods.push(minutes);
  }

  assert.deepEqual(periods, [1, 2, 4, 8, 15, 15, 15]);
  await assertSignsIn(await signIn(password), "at the end of the last period");
});

test("wrong passwords posted at sign-in during a one-minute refusal period do not extend it: the correct password signs in once that minute has ended", async (t) => {
  const { fail, signIn, pass, assertSignsIn } = await signInHousehold(t);
  await fail(5);

  // Wrong passwords throughout the minute, the last of them a millisecond before its end. Each is refused unchecked.
  for (const elapsed of [0, 10_000, 20_000, 20_000, 9_999]) {
    pass(elapsed);
    for (const typed of [wrongPassword, "", "short", null]) assert.equal((await signIn(typed)).status, 429, `${elapsed} ${typed}`);
  }
  assert.equal((await signIn(password)).status, 429);
  pass(1);

  await assertSignsIn(await signIn(password), "once the minute has ended");
});

test("a correct password at sign-in resets the count and the doubling: after it, five further wrong passwords are needed before the next refusal period, and that period is one minute", async (t) => {
  const { fail, signIn, pass, assertRefused, assertSignsIn } = await signInHousehold(t);
  // Refusal periods of one, two and four minutes.
  await fail(5);
  pass(minute);
  await fail(1);
  pass(2 * minute);
  await fail(1);
  pass(4 * minute);
  await assertSignsIn(await signIn(password), "after the four-minute period");

  await fail(4);
  await assertSignsIn(await signIn(password), "after four further wrong passwords");
  await fail(5);

  await assertRefused(await signIn(password), "60", "1", "after five further wrong passwords");
  pass(minute - 1);
  assert.equal((await signIn(password)).status, 429);
  pass(1);
  await assertSignsIn(await signIn(password), "a minute later");
});

for (const [what, typed] of [
  ["an empty password", ""], ["no password field at all", null], ["a password shorter than any administrator password", "window garden"],
  ["a password longer than any administrator password", "w".repeat(257)],
] as const) {
  test(`a sign-in with ${what} counts as a wrong password: five of them start a refusal period`, async (t) => {
    const { fail, signIn, pass, assertRefused, assertSignsIn } = await signInHousehold(t);

    await fail(5, typed);

    await assertRefused(await signIn(password), "60", "1", "after five of them");
    pass(minute);
    await assertSignsIn(await signIn(password), "a minute later");
  });
}

test("a sign-in posted while a wall display's password is being checked is told to try again and is not counted: after four wrong passwords before it, the next wrong password is the fifth", async (t) => {
  const { fail, signIn, seriesEdit, assertRefused, title } = await signInHousehold(t);
  await fail(4);
  const edit = await seriesEdit();

  const [atWall, busy] = await Promise.all([edit(password), signIn(wrongPassword)]);

  assert.equal(atWall.status, 303);
  assert.equal(busy.status, 429);
  assert.equal(busy.headers.get("retry-after"), null);
  assert.match(await busy.text(), /<p class="error" role="alert" id="page-error">Another request is in progress\. Try again\.<\/p>/);
  assert.equal(title(), "Cello lesson");
  await fail(1);
  await assertRefused(await signIn(password), "60", "1", "after the fifth wrong password");
});

test("a sign-in posted during a refusal period while a wall display's password is being checked is answered with the refusal period's reply, not the busy reply", async (t) => {
  const { fail, signIn, seriesEdit, assertRefused, title } = await signInHousehold(t);
  await fail(5);
  const edit = await seriesEdit();

  const [atWall, refused] = await Promise.all([edit(password), signIn(password)]);

  assert.equal(atWall.status, 303);
  assert.equal(title(), "Cello lesson");
  await assertRefused(refused, "60", "1", "while the wall display's password is checked");
});

test("while the sign-in page is in a refusal period, a wall display's series edit posted with the correct password is stored", async (t) => {
  const { fail, signIn, seriesEdit, title } = await signInHousehold(t);
  await fail(5);
  assert.equal((await signIn(password)).status, 429);

  const edited = await (await seriesEdit())(password);

  assert.equal(edited.status, 303);
  assert.equal(title(), "Cello lesson");
});

test("while a wall display is in a refusal period the correct password signs in, and five wrong passwords at a wall display leave four more allowed at sign-in", async (t) => {
  const { fail, signIn, editSeries, assertSignsIn, assertRefused } = await signInHousehold(t);
  for (let count = 1; count <= 5; count++) assert.equal((await editSeries({ title: "Cello lesson" }, wrongPassword)).status, 401);
  assert.equal((await editSeries({ title: "Cello lesson" })).status, 429);

  await assertSignsIn(await signIn(password), "while the wall display is refused");
  await fail(4);
  await assertSignsIn(await signIn(password), "after four wrong passwords at sign-in");
  await fail(5);
  await assertRefused(await signIn(password), "60", "1", "after five wrong passwords at sign-in");
});

test("after the server restarts during a refusal period at sign-in, the correct password signs in", async (t) => {
  const household = await signInHousehold(t);
  await household.fail(5);
  assert.equal((await household.signIn(password)).status, 429);

  household.restart();

  await household.assertSignsIn(await household.signIn(password), "after the restart");
});

test("a refusal period at sign-in is never told or kept longer than its own length, even after the clock steps back", async (t) => {
  const { fail, signIn, pass, assertRefused, assertSignsIn } = await signInHousehold(t);
  await fail(5);

  pass(-60 * minute);

  await assertRefused(await signIn(password), "60", "1", "after the clock stepped back an hour");
  pass(minute);
  await assertSignsIn(await signIn(password), "a minute after the step");
});

test("sign-ins that carry a forwarded-address header, Cloudflare's CF-Connecting-IP included, each naming a different address, are counted with all the others: the fifth wrong one starts the refusal period", async (t) => {
  const { signIn, assertRefused } = await signInHousehold(t);

  for (let count = 1; count <= 5; count++) {
    const address = `203.0.113.${count}`;
    const refused = await signIn(wrongPassword, {
      "X-Forwarded-For": address, Forwarded: `for=${address}`, "X-Real-IP": address, "CF-Connecting-IP": address,
    });
    assert.equal(refused.status, 401, `wrong password ${count}`);
  }

  const another = "198.51.100.7";
  await assertRefused(await signIn(password, {
    "X-Forwarded-For": another, Forwarded: `for=${another}`, "X-Real-IP": another, "CF-Connecting-IP": another,
  }), "60", "1", "from yet another address");
  await assertRefused(await signIn(password), "60", "1", "with no forwarded address");
});

test("the sign-in page reached with GET during a refusal period is the page it is at any other time", async (t) => {
  const { fail, signIn, send } = await signInHousehold(t);
  const before = await send("/sign-in");
  const page = { status: before.status, headers: [...before.headers], body: await before.text() };
  await fail(5);
  assert.equal((await signIn(password)).status, 429);

  const during = await send("/sign-in");

  assert.deepEqual({ status: during.status, headers: [...during.headers], body: await during.text() }, page);
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.body, /Too many|refused/);
});

test("a successful sign-in sets, next to the session cookie, a recognized-browser cookie bound to the host and lasting 365 days, whose token is not the session's and is new each time, and a wrong password sets none", async (t) => {
  const { signIn } = await signInHousehold(t);

  const replies = [await signIn(password), await signIn(password)];

  const tokens = replies.flatMap((reply) => {
    assert.equal(reply.headers.getSetCookie().length, 2);
    const recognized = cookieSet(reply, browserCookie) ?? "";
    assert.match(recognized, /^__Host-openskyframe-browser=[A-Za-z0-9_.-]{66,131}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=31536000$/);
    const session = cookieSet(reply, "__Host-openskyframe-admin") ?? "";
    return [recognized, session].map((cookie) => cookie.split(";")[0].split("=")[1]);
  });
  assert.equal(new Set(tokens).size, 4);
  assert.deepEqual((await signIn(wrongPassword)).headers.getSetCookie(), []);
});

test("while the shared count is in a refusal period, the correct password signs in from a recognized browser, and without its token is refused with the shared count's message", async (t) => {
  const { fail, signIn, recognizedBrowser, assertRefused, assertSignsIn } = await signInHousehold(t);
  const browser = await recognizedBrowser();
  await fail(5);

  await assertRefused(await signIn(password), "60", "1", "without a token");
  await assertSignsIn(await signIn(password, browser), "from the recognized browser");
  // The recognized browser's correct password cleared its own count and not the shared one.
  await assertRefused(await signIn(password), "60", "1", "without a token, afterwards");
});

test("five wrong passwords from a recognized browser start its own refusal period, with its own message and wait, while a browser without a token and a second recognized browser each sign in", async (t) => {
  const { fail, signIn, pass, recognizedBrowser, assertRefused, assertSignsIn } = await signInHousehold(t);
  const browser = await recognizedBrowser();
  const second = await recognizedBrowser();

  await fail(5, wrongPassword, browser);

  for (const typed of [password, wrongPassword]) await assertRefused(await signIn(typed, browser), "60", "1", "the recognized browser", refusedHere);
  await assertSignsIn(await signIn(password), "without a token");
  await assertSignsIn(await signIn(password, second), "from the second recognized browser");
  pass(minute - 1);
  await assertRefused(await signIn(password, browser), "1", "1", "a millisecond before the end", refusedHere);
  pass(1);
  await assertSignsIn(await signIn(password, browser), "at the end of its period");
});

test("wrong passwords from a recognized browser do not count in the shared count: after five of them four wrong passwords without a token are still allowed, and the fifth starts the shared count's refusal period", async (t) => {
  const { fail, signIn, recognizedBrowser, assertRefused, assertSignsIn } = await signInHousehold(t);
  const browser = await recognizedBrowser();
  await fail(5, wrongPassword, browser);

  await fail(4);
  await assertSignsIn(await signIn(password), "after four without a token");
  await fail(5);

  await assertRefused(await signIn(password), "60", "1", "after five without a token");
  await assertRefused(await signIn(password, browser), "60", "1", "the recognized browser", refusedHere);
});

test("a recognized browser's refusal periods follow the schedule, are not extended by posts during one, and a correct password resets the count and the doubling", async (t) => {
  const { fail, signIn, pass, recognizedBrowser, assertRefused, assertSignsIn } = await signInHousehold(t);
  const browser = await recognizedBrowser();
  await fail(4, wrongPassword, browser);

  for (const minutes of [1, 2, 4, 8, 15, 15]) {
    await fail(1, wrongPassword, browser);
    await assertRefused(await signIn(password, browser), String(minutes * 60), String(minutes), `${minutes} minutes, at its start`, refusedHere);
    pass(minutes * minute - 1);
    for (const typed of [password, wrongPassword, "", null]) {
      await assertRefused(await signIn(typed, browser), "1", "1", `${minutes} minutes, a millisecond before its end`, refusedHere);
    }
    pass(1);
  }

  // The correct password replaces the token, and the count starts again under the new one.
  const renewed = await recognizedBrowser(browser);
  await fail(4, wrongPassword, renewed);
  const again = await recognizedBrowser(renewed);
  // An impossible length counts as wrong here too.
  await fail(5, "short", again);
  await assertRefused(await signIn(password, again), "60", "1", "after five further wrong passwords", refusedHere);
  pass(minute);
  await assertSignsIn(await signIn(password, again), "a minute later");
});

test("a sign-in from a recognized browser posted while a wall display's password is being checked is told to try again and is not counted", async (t) => {
  const { fail, signIn, seriesEdit, recognizedBrowser, assertRefused } = await signInHousehold(t);
  const browser = await recognizedBrowser();
  await fail(4, wrongPassword, browser);
  const edit = await seriesEdit();

  const [atWall, busy] = await Promise.all([edit(password), signIn(wrongPassword, browser)]);

  assert.equal(atWall.status, 303);
  assert.equal(busy.status, 429);
  assert.equal(busy.headers.get("retry-after"), null);
  await fail(1, wrongPassword, browser);
  await assertRefused(await signIn(password, browser), "60", "1", "after the fifth wrong password", refusedHere);
});

test("a recognized browser's refusal period leaves a wall display's series edit alone, and a wall display's leaves a recognized browser's sign-in alone", async (t) => {
  const { fail, signIn, editSeries, seriesEdit, recognizedBrowser, assertSignsIn, title } = await signInHousehold(t);
  const browser = await recognizedBrowser();
  await fail(5, wrongPassword, browser);
  assert.equal((await (await seriesEdit())(password)).status, 303);
  assert.equal(title(), "Cello lesson");

  const second = await recognizedBrowser();
  for (let count = 1; count <= 5; count++) assert.equal((await editSeries({ title: "Violin lesson" }, wrongPassword)).status, 401);
  assert.equal((await editSeries({ title: "Violin lesson" })).status, 429);
  await assertSignsIn(await signIn(password, second), "while the wall display is refused");
});

test("after a server restart a recognized browser's count is cleared and it is still recognized: it signs in while the shared count, refilled after the restart, is in a refusal period", async (t) => {
  const household = await signInHousehold(t);
  const browser = await household.recognizedBrowser();
  await household.fail(5, wrongPassword, browser);
  assert.equal((await household.signIn(password, browser)).status, 429);

  household.restart();

  await household.fail(5);
  await household.assertRefused(await household.signIn(password), "60", "1", "without a token");
  await household.assertSignsIn(await household.signIn(password, browser), "from the recognized browser");
});

for (const [what, token] of [
  ["a made-up token of the right shape", `${"a".repeat(43)}.${"b".repeat(22)}`],
  ["a made-up token of the right shape that names an earlier token it replaces", `${"a".repeat(43)}.${"b".repeat(22)}.${"c".repeat(64)}`],
  ["a malformed token", "not-a-token"], ["an empty token", ""],
] as const) {
  test(`sign-ins that present ${what} are counted in the shared count`, async (t) => {
    const { fail, signIn, recognizedBrowser, assertRefused } = await signInHousehold(t);
    await recognizedBrowser();
    const forged = { Cookie: `${browserCookie}=${token}` };
    await fail(4);

    await fail(1, wrongPassword, forged);

    await assertRefused(await signIn(password), "60", "1", "without a token");
    await assertRefused(await signIn(password, forged), "60", "1", "with the token");
  });
}

test("made-up tokens, a different one with each wrong password, gain no further attempts", async (t) => {
  const { fail, signIn, assertRefused } = await signInHousehold(t);

  const madeUp = (character: string) => ({ Cookie: `${browserCookie}=${character.repeat(43)}.${character.repeat(22)}` });
  for (const character of ["a", "b", "c", "d", "e"]) await fail(1, wrongPassword, madeUp(character));

  await assertRefused(await signIn(password, madeUp("f")), "60", "1", "with yet another token");
});

test("a session's token and a wall display's, presented as a recognized browser's, are counted in the shared count", async (t) => {
  const { fail, signIn, admin, wall, assertRefused } = await signInHousehold(t);
  await fail(5);

  for (const cookie of [admin, wall]) {
    assert.ok(cookie);
    await assertRefused(await signIn(password, { Cookie: `${browserCookie}=${cookie.split("=")[1]}` }), "60", "1", cookie.split("=")[0]);
  }
});

test("a token is a recognized browser's until 365 days after it was issued, and from then on is counted in the shared count", async (t) => {
  const { fail, signIn, pass, recognizedBrowser, assertRefused } = await signInHousehold(t);
  const browser = await recognizedBrowser();
  pass(365 * day - 1);
  await fail(5);

  // Not refused with the shared count: counted on its own.
  await fail(1, wrongPassword, browser);
  pass(1);

  await assertRefused(await signIn(password, browser), "60", "1", "at 365 days");
  pass(minute);
  await fail(1, wrongPassword, browser);
  await assertRefused(await signIn(password), "120", "2", "without a token, after the expired one's wrong password");
});

test("after a successful sign-in from a recognized browser the token it presented is still the browser's, in the same count, until the token it was given is first presented", async (t) => {
  const { fail, signIn, recognizedBrowser, assertRefused, assertSignsIn } = await signInHousehold(t);
  const presented = await recognizedBrowser();
  // The reply that gave the new token never reached the browser, or a second sign-in it sent at once presented
  // the same token.
  await recognizedBrowser(presented);
  await fail(5);

  await assertRefused(await signIn(password), "60", "1", "without a token");
  await assertSignsIn(await signIn(password, presented), "with the token presented before");
});

for (const [where, present] of [
  ["the administration page the sign-in leads to", (household: SignInHousehold, given: Record<string, string>, session: string) => household.send("/admin", `${session}; ${given.Cookie}`)],
  ["a sign-in", (household: SignInHousehold, given: Record<string, string>) => household.signIn(wrongPassword, given)],
] as const) {
  test(`once the token a sign-in gave is presented at ${where}, the token it replaced is counted in the shared count`, async (t) => {
    const household = await signInHousehold(t);
    const presented = await household.recognizedBrowser();
    const reply = await household.signIn(password, presented);
    const given = { Cookie: cookieSet(reply, browserCookie)?.split(";")[0] ?? "" };
    const session = cookieSet(reply, "__Host-openskyframe-admin")?.split(";")[0] ?? "";

    await present(household, given, session);
    await household.fail(5);

    await household.assertRefused(await household.signIn(password, presented), "60", "1", "with the token replaced");
    await household.assertSignsIn(await household.signIn(password, given), "with the token given");
  });
}

test("wrong passwords through a recognized browser's replaced token and through the token that replaced it add to one count", async (t) => {
  const { fail, signIn, recognizedBrowser, assertRefused, assertSignsIn } = await signInHousehold(t);
  const presented = await recognizedBrowser();
  const given = await recognizedBrowser(presented);

  // Before the token given is presented, and then through it.
  await fail(3, wrongPassword, presented);
  await fail(2, wrongPassword, given);

  await assertRefused(await signIn(password, given), "60", "1", "with the token given", refusedHere);
  await assertSignsIn(await signIn(password), "without a token");
});

test("a recognized browser that signs in twice from the token it presented, the first reply lost, keeps one count across all three tokens, and the token it lost stays in that count", async (t) => {
  const { fail, signIn, assertRefused, recognizedBrowser } = await signInHousehold(t);
  const presented = await recognizedBrowser();
  const lost = await recognizedBrowser(presented);
  const kept = await recognizedBrowser(presented);

  await fail(2, wrongPassword, presented);
  // Presenting either token given withdraws the one presented before; the other token given stays valid, in the
  // same count.
  await fail(2, wrongPassword, lost);
  await fail(1, wrongPassword, kept);

  for (const [label, browser] of [["the token lost", lost], ["the token kept", kept]] as const) {
    await assertRefused(await signIn(password, browser), "60", "1", label, refusedHere);
  }
});

test("a token another token replaced is a recognized browser's until 365 days after it was issued, however much later its successor was", async (t) => {
  const { fail, signIn, pass, recognizedBrowser, assertRefused, assertSignsIn } = await signInHousehold(t);
  const presented = await recognizedBrowser();
  pass(364 * day);
  const given = await recognizedBrowser(presented);
  pass(day - 1);
  await fail(5);
  await assertSignsIn(await signIn(password, presented), "a millisecond before 365 days");
  pass(1);

  await assertRefused(await signIn(password, presented), "60", "1", "at 365 days");
  await assertSignsIn(await signIn(password, given), "with the token given");
});

test("a made-up token that names a recognized browser's own lineage is counted in the shared count", async (t) => {
  const { fail, signIn, recognizedBrowser, assertRefused, assertSignsIn } = await signInHousehold(t);
  const browser = await recognizedBrowser();
  const [, lineage] = browser.Cookie.split("=")[1].split(".");
  const forged = { Cookie: `${browserCookie}=${"a".repeat(43)}.${lineage}` };

  await fail(5, wrongPassword, forged);

  await assertRefused(await signIn(password), "60", "1", "without a token");
  await assertSignsIn(await signIn(password, browser), "from the recognized browser");
});

test("a copied token that is replayed after the recognized browser presented the one its next sign-in gave is counted in the shared count, and its wrong passwords do not refuse that browser", async (t) => {
  const { fail, signIn, recognizedBrowser, assertRefused, assertSignsIn } = await signInHousehold(t);
  const copied = await recognizedBrowser();
  const given = await recognizedBrowser(copied);
  assert.equal((await signIn(wrongPassword, given)).status, 401);

  await fail(5, wrongPassword, copied);

  await assertRefused(await signIn(password, copied), "60", "1", "the copied token");
  await assertRefused(await signIn(password), "60", "1", "without a token");
  await assertSignsIn(await signIn(password, given), "the recognized browser");
});

test("sign-out leaves the browser recognized, and its token alone opens nothing: the administration page sends it to sign-in, and sign-in is asked for the password", async (t) => {
  const { fail, signIn, send, post, assertSignsIn } = await signInHousehold(t);
  const reply = await signIn(password);
  const [session, browser] = ["__Host-openskyframe-admin", browserCookie].map((name) => cookieSet(reply, name)?.split(";")[0] ?? "");

  const signedOut = await post("/sign-out", {}, `${session}; ${browser}`);

  assert.deepEqual(signedOut.headers.getSetCookie().map((cookie) => cookie.split("=")[0]), ["__Host-openskyframe-admin"]);
  for (const path of ["/admin", "/admin/diagnostics", "/"]) {
    const sent = await send(path, browser);
    assert.equal(sent.status, 303, path);
    assert.equal(sent.headers.get("location"), "/sign-in", path);
  }
  assert.equal((await post("/admin/calendar", { visibility: "hidden" }, browser)).status, 403);
  assert.equal((await send("/sign-in", browser)).status, 200);
  await fail(5);
  await assertSignsIn(await signIn(password, { Cookie: browser }), "after sign-out");
});

test("the household's data holds no recognized browser's token, only a hash of each valid one and when it was issued, and expired ones are removed when a sign-in succeeds", async (t) => {
  const { directory, pass, recognizedBrowser } = await signInHousehold(t);
  const stored = () => withDatabase(directory, (database) => database.prepare("SELECT * FROM recognized_browser ORDER BY issued_at").all().map((row) => ({ ...row })));
  // The fixture's own sign-in made one browser recognized.
  const first = await recognizedBrowser();
  const second = await recognizedBrowser(first);
  const tokens = [first, second].map(({ Cookie }) => Cookie.split("=")[1]);

  const held = stored();

  // The fixture's browser, and both tokens of the second: the one replaced is kept until the other is presented.
  assert.equal(held.length, 3);
  for (const row of held) {
    assert.deepEqual(Object.keys(row).sort(), ["issued_at", "token_hash"]);
    assert.match(String(row.token_hash), /^[0-9a-f]{64}$/);
    for (const token of tokens) assert.ok(!Object.values(row).some((value) => String(value).includes(token)), "A token is stored");
  }
  pass(365 * day);
  await recognizedBrowser();
  assert.equal(stored().length, 1);
});

/** A sign-in household whose operational log is kept, and a way to make the household database refuse one kind of write to recognized browsers. */
async function loggedSignInHousehold(t: TestContext) {
  const lines: string[] = [];
  const household = await signInHousehold(t, operationalLog((line) => lines.push(line)));
  /** Makes every insert or every delete of a recognized browser's token fail, as a full disk or a damaged database would. */
  const refuse = (change: "INSERT" | "DELETE") => withDatabase(household.directory, (database) => database.exec(
    `CREATE TRIGGER refused_${change.toLowerCase()} BEFORE ${change} ON recognized_browser BEGIN SELECT RAISE(ABORT, 'refused'); END`,
  ));
  return { ...household, lines, refuse };
}

test("when the household database cannot store a new recognized browser's token, the sign-in still succeeds, sets no recognized-browser cookie, leaves the token presented valid, and writes one log line that holds no secret", async (t) => {
  const { fail, signIn, recognizedBrowser, assertSignsIn, assertRefused, lines, refuse } = await loggedSignInHousehold(t);
  const browser = await recognizedBrowser();
  refuse("INSERT");
  const before = lines.length;

  const reply = await signIn(password, browser);

  assert.deepEqual(reply.headers.getSetCookie().map((cookie) => cookie.split("=")[0]), ["__Host-openskyframe-admin"]);
  await assertSignsIn(reply, "while the token cannot be stored");
  const written = lines.slice(before);
  assert.deepEqual(written.map((line) => line.replace(/^\S+ /, "")), ["step=recognized-browser outcome=not-recognized"]);
  await fail(5);
  await assertRefused(await signIn(password), "60", "1", "without a token");
  assert.equal((await signIn(password, browser)).status, 303, "the token presented is still valid");
});

test("when the household database cannot withdraw a replaced token, the administration page still opens, and one log line that holds no secret says so", async (t) => {
  const { signIn, send, recognizedBrowser, lines, refuse } = await loggedSignInHousehold(t);
  const presented = await recognizedBrowser();
  const reply = await signIn(password, presented);
  const given = cookieSet(reply, browserCookie)?.split(";")[0] ?? "";
  const session = cookieSet(reply, "__Host-openskyframe-admin")?.split(";")[0] ?? "";
  refuse("DELETE");
  const before = lines.length;

  const page = await send("/admin", `${session}; ${given}`);

  assert.equal(page.status, 200);
  assert.deepEqual(lines.slice(before).map((line) => line.replace(/^\S+ /, "")), ["step=recognized-browser outcome=replaced-token-not-withdrawn"]);
});

test("the server sends both cookies of a successful sign-in, each in a header of its own", async (t) => {
  const { certPath, keyPath, caPath } = serverCertificates();
  const server = await startAdministrationServer({ directory: privateDataDirectory(t), host: "127.0.0.1", port: 0, certPath, keyPath });
  t.after(() => server.close());
  const post = (path: string, fields: Record<string, string>) => new Promise<string[]>((resolve, reject) => {
    const asked = request(server.origin + path, {
      method: "POST", agent: false, ca: readFileSync(caPath),
      headers: { Origin: server.origin, "Content-Type": "application/x-www-form-urlencoded" },
    }, (reply) => {
      reply.on("error", reject);
      reply.on("end", () => resolve(reply.headers["set-cookie"] ?? []));
      reply.resume();
    });
    asked.on("error", reject);
    asked.end(new URLSearchParams(fields).toString());
  });
  assert.deepEqual(await post("/setup", { setupCode: server.setupCode ?? "", password, timezone: "America/Chicago" }), []);

  const cookies = await post("/sign-in", { password });

  assert.deepEqual(cookies.map((cookie) => cookie.split("=")[0]), ["__Host-openskyframe-admin", browserCookie]);
});

// The limit on wrong passwords at the sign-in page (#110): requests to the app's handler, with the clock the limit
// runs on driven by the test. Every browser shares one count here. No test here waits.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { lesson, minute, origin, password, seriesHousehold, storedEvents, withFields, wrongPassword } from "./series-fixture.ts";

const incorrect = '<p class="error" role="alert">The password is incorrect.</p>';
const refusedFor = /<p class="error" role="alert">Too many wrong passwords were entered\. Sign-in is refused for (\d+) (minutes?)\.<\/p>/;

/** A household with a paired wall display that may edit its native calendar, and a sign-in page to post to. */
async function signInHousehold(t: TestContext) {
  const household = await seriesHousehold(t);
  /** Posts a sign-in with a password, or with no password field at all (null), and with any headers given. */
  const signIn = (typed: string | null, headers: Record<string, string> = {}) => household.app.handle(new Request(`${origin}/sign-in`, {
    method: "POST", headers: { Origin: origin, ...headers }, body: new URLSearchParams(typed === null ? {} : { password: typed }),
  }));
  /** Posts wrong passwords, each answered as an ordinary wrong password: no wait is told, not even by the fifth. */
  async function fail(times: number, typed: string | null = wrongPassword) {
    for (let count = 1; count <= times; count++) {
      const refused = await signIn(typed);
      assert.equal(refused.status, 401, `wrong password ${count} of ${times}`);
      assert.equal(refused.headers.get("retry-after"), null, `wrong password ${count} of ${times}`);
      assert.ok((await refused.text()).includes(incorrect), `wrong password ${count} of ${times}`);
    }
  }
  /** Asserts that a sign-in was refused in a refusal period, with the wait it was told in seconds and in minutes. */
  async function assertRefused(reply: Response, seconds: string, minutes: string, label: string) {
    assert.equal(reply.status, 429, label);
    assert.equal(reply.headers.get("retry-after"), seconds, label);
    assert.deepEqual((await reply.text()).match(refusedFor)?.slice(1), [minutes, minutes === "1" ? "minute" : "minutes"], label);
  }
  /** Asserts that the correct password signs in: a session that opens the administration page. */
  async function assertSignsIn(reply: Response, label: string) {
    assert.equal(reply.status, 303, label);
    assert.equal(reply.headers.get("location"), "/admin", label);
    const session = reply.headers.get("set-cookie")?.split(";")[0] ?? "";
    assert.equal((await household.send("/admin", session)).status, 200, label);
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
  return { ...household, signIn, fail, assertRefused, assertSignsIn, title, seriesEdit };
}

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
  assert.match(await busy.text(), /<p class="error" role="alert">Another request is in progress\. Try again\.<\/p>/);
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

test("sign-ins that carry a forwarded-address header, each naming a different address, are counted with all the others: the fifth wrong one starts the refusal period", async (t) => {
  const { signIn, assertRefused } = await signInHousehold(t);

  for (let count = 1; count <= 5; count++) {
    const address = `203.0.113.${count}`;
    const refused = await signIn(wrongPassword, { "X-Forwarded-For": address, Forwarded: `for=${address}`, "X-Real-IP": address });
    assert.equal(refused.status, 401, `wrong password ${count}`);
  }

  await assertRefused(await signIn(password, { "X-Forwarded-For": "198.51.100.7", Forwarded: "for=198.51.100.7", "X-Real-IP": "198.51.100.7" }), "60", "1", "from yet another address");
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

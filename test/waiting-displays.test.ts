// The wall displays waiting to pair, as Household administration lists them, and the approval of one the administrator
// chose there by the pairing code the wall shows, without typing it.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { privateDataDirectory, recordedPasswordCost } from "./recorded-household.ts";

const origin = "https://192.168.50.20:8443";
const password = "window garden night lamp";
const fiveMinutes = 5 * 60_000;

/** A claimed household with an administrator signed in, no wall display paired, and a clock the test moves. */
async function claimedHousehold(t: TestContext) {
  let clock = Date.parse("2027-06-10T19:03:00Z");
  const app = openAdministration({
    directory: privateDataDirectory(t), origin, passwordCost: recordedPasswordCost, now: () => clock,
  });
  t.after(() => app.close());
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string> | [string, string][], cookie = "", formOrigin = origin) => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: formOrigin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0] ?? "";
  return {
    send, post, admin,
    pass(milliseconds: number) { clock += milliseconds; },
    /** A wall display that asks to be paired: its cookie, and its code as its own page shows it. */
    async waitingWall() {
      const cookie = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0] ?? "";
      const code = /<output[^>]*><code>([A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4})<\/code>/.exec(await (await send("/wall", cookie)).text())?.[1];
      assert.ok(code, "Expected the wall display to show its pairing code");
      return { cookie, code };
    },
    administration: async () => (await send("/admin", admin)).text(),
    status: async (cookie: string) => (await send("/wall/pairing-status", cookie)).status,
  };
}

/** Each waiting wall display that Household administration lists: its code, when it asked, and what its button is called and posts. */
function waitingDisplays(page: string) {
  const list = /<ul class="displays waiting">([\s\S]*?)<\/ul>/.exec(page)?.[1] ?? "";
  return Array.from(list.matchAll(/<li>([\s\S]*?)<\/li>/g), ([, item]) => {
    const [, name, value] = /<input type="hidden" name="(\w+)" value="([^"]*)">/.exec(item) ?? [];
    return {
      code: /<code>([^<]*)<\/code>/.exec(item)?.[1],
      askedAt: /<time datetime="([^"]*)">/.exec(item)?.[1],
      action: /<form method="post" action="([^"]*)">/.exec(item)?.[1] ?? "",
      button: /<button type="submit" aria-label="([^"]*)">Approve<\/button>/.exec(item)?.[1],
      fields: { [name ?? ""]: value ?? "" },
    };
  });
}

test("a signed-in administrator approves a waiting wall display by choosing it from the list, without typing its code, and the display then opens the calendar", async (t) => {
  const household = await claimedHousehold(t);
  const wall = await household.waitingWall();
  assert.equal((await household.send("/wall/calendar", wall.cookie)).status, 403);

  const [listed] = waitingDisplays(await household.administration());
  assert.ok(listed, "Expected the waiting wall display in the list");
  const approved = await household.post(listed.action, listed.fields, household.admin);

  assert.equal(approved.status, 303);
  assert.match(await (await household.send(approved.headers.get("location") ?? "", household.admin)).text(), /<p role="status">Wall display 1 approved\.<\/p>/);
  assert.equal(await household.status(wall.cookie), 200);
  assert.equal((await household.send("/wall", wall.cookie)).headers.get("location"), "/wall/calendar");
  assert.equal((await household.send("/wall/calendar", wall.cookie)).status, 200);
  assert.deepEqual(waitingDisplays(await household.administration()), []);
});

test("Household administration lists each waiting wall display's code as the wall shows it and the time it asked, and none whose code has expired", async (t) => {
  const household = await claimedHousehold(t);
  assert.match(await household.administration(), /No wall display is waiting to pair\./);
  const first = await household.waitingWall();
  household.pass(2 * 60_000);
  const second = await household.waitingWall();

  const both = await household.administration();
  assert.deepEqual(waitingDisplays(both).map(({ code, askedAt, button }) => ({ code, askedAt, button })), [
    { code: first.code, askedAt: "2027-06-10T19:03:00.000Z", button: `Approve the wall display showing ${first.code}` },
    { code: second.code, askedAt: "2027-06-10T19:05:00.000Z", button: `Approve the wall display showing ${second.code}` },
  ]);
  assert.match(both, />Jun 10, 2027, 2:03\sPM<\/time>/);

  // Five minutes after the first asked, to the millisecond.
  household.pass(fiveMinutes - 2 * 60_000 - 1);
  assert.deepEqual(waitingDisplays(await household.administration()).map(({ code }) => code), [first.code, second.code]);
  household.pass(1);
  const page = await household.administration();
  assert.deepEqual(waitingDisplays(page).map(({ code }) => code), [second.code]);
  assert.ok(!page.includes(first.code));
});

test("with two wall displays waiting, approving one from the list leaves the other waiting", async (t) => {
  const household = await claimedHousehold(t);
  const first = await household.waitingWall();
  const second = await household.waitingWall();
  const chosen = waitingDisplays(await household.administration()).find(({ code }) => code === second.code);
  assert.ok(chosen);

  assert.equal((await household.post(chosen.action, chosen.fields, household.admin)).status, 303);

  assert.equal(await household.status(second.cookie), 200);
  assert.equal(await household.status(first.cookie), 204);
  assert.equal((await household.send("/wall/calendar", first.cookie)).status, 403);
  assert.deepEqual(waitingDisplays(await household.administration()).map(({ code }) => code), [first.code]);
});

test("an approval from the list without an administrator session, from another origin, that does not name exactly one wall display, or for one that has expired or is already approved, is refused and pairs nothing", async (t) => {
  const household = await claimedHousehold(t);
  const wall = await household.waitingWall();
  const other = await household.waitingWall();
  const [{ action, fields }, { fields: otherFields }] = waitingDisplays(await household.administration());
  const [[name, code]] = Object.entries(fields);
  const [[, otherCode]] = Object.entries(otherFields);

  const refusals: [string, Response, number][] = [
    ["no session", await household.post(action, fields), 403],
    ["the waiting wall display's own cookie", await household.post(action, fields, wall.cookie), 403],
    ["another origin", await household.post(action, fields, household.admin, "https://other.example"), 403],
    ["no wall display named", await household.post(action, {}, household.admin), 400],
    ["an empty choice", await household.post(action, { [name]: "" }, household.admin), 400],
    ["two chosen", await household.post(action, [[name, code], [name, otherCode]], household.admin), 400],
    ["one chosen and another typed", await household.post(action, { [name]: code, code: otherCode }, household.admin), 400],
    ["a code no wall display shows", await household.post(action, { [name]: "0000-0000-0000" }, household.admin), 400],
  ];
  for (const [what, response, status] of refusals) assert.equal(response.status, status, what);
  assert.equal(await household.status(wall.cookie), 204);
  assert.equal(await household.status(other.cookie), 204);

  // Approved once, it cannot be approved again, and trying pairs nothing else.
  assert.equal((await household.post(action, fields, household.admin)).status, 303);
  const again = await household.post(action, fields, household.admin);
  assert.equal(again.status, 400);
  assert.match(await again.text(), /role="alert"[^>]*>This request approved nothing\. That wall display may already be approved, or its code expired\./);
  assert.equal(await household.status(other.cookie), 204);

  // The list was read while the other was waiting; its code expires before the approval arrives.
  household.pass(fiveMinutes);
  assert.equal((await household.post(action, otherFields, household.admin)).status, 400);
  assert.equal(await household.status(other.cookie), 410);
  assert.equal((await household.send("/wall/calendar", other.cookie)).status, 303);
});

test("pairing codes are on no page without an administrator session but the waiting wall display's own, and being listed gives a wall display no access", async (t) => {
  const household = await claimedHousehold(t);
  const wall = await household.waitingWall();
  const other = await household.waitingWall();
  assert.equal(waitingDisplays(await household.administration()).length, 2);

  for (const cookie of ["", other.cookie]) {
    for (const path of ["/admin", "/sign-in", "/", "/wall", "/wall/calendar", "/wall/pairing-status"]) {
      const page = await (await household.send(path, cookie)).text();
      assert.ok(!page.includes(wall.code) && !page.includes(wall.code.replaceAll("-", "")), `${path} ${cookie ? "of another waiting wall display" : "without a cookie"}`);
    }
  }
  assert.equal((await household.send("/admin", wall.cookie)).headers.get("location"), "/sign-in");
  assert.equal((await household.send("/wall/calendar", wall.cookie)).status, 403);
  assert.equal((await household.send("/wall/snapshot", wall.cookie)).status, 403);
  assert.equal(await household.status(wall.cookie), 204);
});

test("typing the code a waiting wall display shows still approves that display alone", async (t) => {
  const household = await claimedHousehold(t);
  const wall = await household.waitingWall();
  const other = await household.waitingWall();

  assert.equal((await household.post("/admin/displays", { code: wall.code.toLowerCase().replaceAll("-", " ") }, household.admin)).status, 303);

  assert.equal((await household.send("/wall/calendar", wall.cookie)).status, 200);
  assert.equal(await household.status(other.cookie), 204);
});

test("an approval names the wall display as the list of paired displays does, whether its code was chosen or typed, so that a wrong one can be found and revoked", async (t) => {
  const household = await claimedHousehold(t);
  const first = await household.waitingWall();
  const second = await household.waitingWall();
  const third = await household.waitingWall();
  const chosen = waitingDisplays(await household.administration()).find(({ code }) => code === third.code);
  assert.ok(chosen);

  for (const [fields, id, wall] of [[chosen.fields, 3, third], [{ code: second.code }, 2, second]] as const) {
    const approved = await household.post("/admin/displays", fields, household.admin);
    const page = await (await household.send(approved.headers.get("location") ?? "", household.admin)).text();
    assert.match(page, new RegExp(`<p role="status">Wall display ${id} approved\\.</p>`));
    assert.match(page.slice(page.indexOf("<h3>Paired wall displays</h3>")), new RegExp(`<span class="display-name">Wall display ${id}</span>`));
    assert.equal((await household.post("/admin/displays/revoke", { displayId: String(id) }, household.admin)).status, 303);
    assert.equal(await household.status(wall.cookie), 410);
  }
  assert.equal(await household.status(first.cookie), 204);
});

test("Household administration lists at most 10 waiting wall displays and says when more are waiting", async (t) => {
  const household = await claimedHousehold(t);
  const codes: string[] = [];
  for (let asked = 0; asked < 10; asked++) codes.push((await household.waitingWall()).code);
  const ten = await household.administration();
  assert.deepEqual(waitingDisplays(ten).map(({ code }) => code), codes);
  assert.doesNotMatch(ten, /More wall displays are waiting/);

  await household.waitingWall();
  const eleven = await household.administration();
  assert.deepEqual(waitingDisplays(eleven).map(({ code }) => code), codes);
  assert.match(eleven, /More wall displays are waiting than the 10 listed here\. If the wall shows a code that is not listed, type it under Pairing code\./);
});

test("with several thousand wall displays waiting, Household administration stays small, keeps the typed code before the list, and typing the code of a display that is not listed approves it", async (t) => {
  const household = await claimedHousehold(t);
  await household.waitingWall();
  const oneWaiting = (await household.administration()).length;
  for (let asked = 0; asked < 4000; asked++) await household.post("/wall/connect", { serverUrl: origin });
  const wall = await household.waitingWall();

  const page = await household.administration();
  assert.equal(waitingDisplays(page).length, 10);
  assert.ok(!page.includes(wall.code));
  assert.ok(page.length < oneWaiting + 10_000, `Expected a small page, not ${page.length} characters against ${oneWaiting} with one waiting`);
  assert.ok(page.indexOf('name="code"') < page.indexOf("<h3>Waiting to pair</h3>"), "Expected the typed code before the list");

  assert.equal((await household.post("/admin/displays", { code: wall.code }, household.admin)).status, 303);
  assert.equal((await household.send("/wall/calendar", wall.cookie)).status, 200);
});

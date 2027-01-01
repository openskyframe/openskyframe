// A wall display's pairing code near and past its end (#310): the page warns before the code expires, and "Show a new
// code" replaces it with one that lasts the full 5 minutes. The replaced code approves nothing from then on, a wall
// display never has two that can approve it, and only the display that holds the pending pairing can replace its code.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { privateDataDirectory, recordedPasswordCost, withDatabase } from "./recorded-household.ts";

const origin = "https://192.168.50.20:8443";
const password = "window garden night lamp";
const fiveMinutes = 5 * 60_000;
const wallAddress = "192.168.50.31";
const otherAddress = "192.168.50.32";
const newCode = "/wall/pairing-code";
const tooMany = /role="alert"[^>]*>Too many wall displays are waiting to pair\. Try again in a few minutes\.</;

const codeOn = (page: string) => /<output[^>]*><code>([A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4})<\/code>/.exec(page)?.[1];
/** What the page's status message about the code says. */
const warningOn = (page: string) => /<div role="status" data-pairing-code-warning="\d+">([^<]*)<\/div>/.exec(page)?.[1];

/** A claimed household with an administrator signed in, no wall display paired, and a clock the test moves. */
async function claimedHousehold(t: TestContext) {
  let clock = Date.parse("2027-06-10T19:03:00Z");
  const directory = privateDataDirectory(t);
  const open = () => openAdministration({ directory, origin, passwordCost: recordedPasswordCost, now: () => clock });
  let app = open();
  t.after(() => app.close());
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, { cookie = "", address = wallAddress, from = origin }: { cookie?: string; address?: string | null; from?: string } = {}) =>
    app.handle(new Request(origin + path, { method: "POST", headers: { Origin: from, Cookie: cookie }, body: new URLSearchParams(fields) }), address);
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const signIn = async () => (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0] ?? "";
  let admin = await signIn();
  const page = async (cookie: string) => (await send("/wall", cookie)).text();
  const connect = (address = wallAddress, cookie = "") => post("/wall/connect", { serverUrl: origin }, { address, cookie });
  return {
    send, post, page, connect,
    pass(milliseconds: number) { clock += milliseconds; },
    /** Stops the server and starts it again, and signs the administrator in anew. */
    async restart() {
      app.close();
      app = open();
      admin = await signIn();
    },
    /** A wall display that shows a pairing code: its cookie and that code. */
    async waitingWall(address = wallAddress) {
      const cookie = (await connect(address)).headers.get("set-cookie")?.split(";")[0] ?? "";
      const code = codeOn(await page(cookie));
      assert.ok(code, "Expected the wall display to show its pairing code");
      return { cookie, code };
    },
    askNewCode: (cookie: string, address: string | null = wallAddress) => post(newCode, {}, { cookie, address }),
    /** Approves the display with this code as the administrator chooses it from the list, and as they type it. */
    approve: async (code: string) => (await post("/admin/displays", { chosenCode: code }, { cookie: admin })).status,
    approveTyped: async (code: string) => (await post("/admin/displays", { code }, { cookie: admin })).status,
    refusedApproval: async (code: string) => (await post("/admin/displays", { chosenCode: code }, { cookie: admin })).text(),
    revoke: (id: number) => post("/admin/displays/revoke", { displayId: String(id) }, { cookie: admin }),
    status: async (cookie: string) => (await send("/wall/pairing-status", cookie)).status,
    /** The codes that Household administration lists, in its order. */
    async listed() {
      const list = /<ul class="displays waiting">([\s\S]*?)<\/ul>/.exec(await (await send("/admin", admin)).text())?.[1] ?? "";
      return Array.from(list.matchAll(/<code>([^<]*)<\/code>/g), ([, code]) => code);
    },
    /** How many codes of the database could approve a display now, and how many displays it holds in all. */
    stored: () => withDatabase(directory, (database) => ({
      codes: database.prepare("SELECT pairing_code FROM wall_display WHERE pairing_expires_at > ?").all(clock).length,
      displays: Number(database.prepare("SELECT COUNT(*) AS count FROM wall_display").get()?.count),
    })),
  };
}

test("one press of Show a new code shows a different code, valid for the full 5 minutes, without the server address being entered again", async (t) => {
  const household = await claimedHousehold(t);
  const wall = await household.waitingWall();
  household.pass(fiveMinutes - 40_000);
  const before = await household.page(wall.cookie);
  assert.match(before, new RegExp(`<form method="post" action="${newCode}"[^>]*>\\s*<button type="submit">Show a new code</button>`));

  const pressed = await household.askNewCode(wall.cookie);

  assert.equal(pressed.status, 303);
  assert.equal(pressed.headers.get("location"), "/wall");
  const after = await household.page(wall.cookie);
  const code = codeOn(after);
  assert.ok(code);
  assert.notEqual(code, wall.code);
  assert.doesNotMatch(after, /serverUrl/);
  assert.equal(warningOn(after), "");
  household.pass(fiveMinutes - 1);
  assert.equal(await household.status(wall.cookie), 204);
  household.pass(1);
  assert.equal(await household.status(wall.cookie), 410);
});

test("the replaced code is refused in Household administration, chosen or typed, and the new code is approved and opens the calendar", async (t) => {
  const household = await claimedHousehold(t);
  const wall = await household.waitingWall();
  await household.askNewCode(wall.cookie);
  const code = codeOn(await household.page(wall.cookie)) ?? "";
  assert.deepEqual(await household.listed(), [code]);

  assert.equal(await household.approve(wall.code), 400);
  assert.equal(await household.approveTyped(wall.code), 400);
  assert.match(await household.refusedApproval(wall.code), /This request approved nothing\. That wall display may already be approved, or its code expired or was replaced by a new one\./);
  assert.equal(await household.status(wall.cookie), 204);

  assert.equal(await household.approve(code), 303);
  assert.equal(await household.status(wall.cookie), 200);
  assert.equal((await household.send("/wall/calendar", wall.cookie)).status, 200);
});

test("a wall display takes a new code twelve times in a row, each a different one, and has one code and one place all along", async (t) => {
  const household = await claimedHousehold(t);
  const wall = await household.waitingWall();
  for (let waiting = 1; waiting < 5; waiting++) await household.waitingWall();
  const codes = [wall.code];
  for (let taken = 0; taken < 12; taken++) {
    household.pass(1_000);
    assert.equal((await household.askNewCode(wall.cookie)).status, 303);
    codes.push(codeOn(await household.page(wall.cookie)) ?? "");
    assert.equal(household.stored().codes, 5);
    assert.equal((await household.connect()).status, 429);
  }
  assert.equal(new Set(codes).size, 13);
  for (const old of codes.slice(0, -1)) assert.equal(await household.approve(old), 400);

  // The one place is free again once the display is approved.
  assert.equal(await household.approve(codes[12]), 303);
  assert.equal((await household.connect()).status, 303);
  assert.equal((await household.connect()).status, 429);
});

test("a new code keeps the place of the wall display for its own 5 minutes, and not beyond them", async (t) => {
  const household = await claimedHousehold(t);
  const wall = await household.waitingWall();
  household.pass(fiveMinutes - 2);
  await household.askNewCode(wall.cookie);
  household.pass(1);
  for (let waiting = 1; waiting < 5; waiting++) await household.waitingWall();

  // The first code's 5 minutes pass, and the place is still taken.
  household.pass(1);
  assert.equal((await household.connect()).status, 429);
  household.pass(fiveMinutes - 3);
  assert.equal((await household.connect()).status, 429);
  household.pass(1);
  assert.equal((await household.connect()).status, 303);
  assert.equal((await household.connect()).status, 429);
});

test("the page warns in a status message in the code's last minute, saying how long is left, and says nothing before", async (t) => {
  const household = await claimedHousehold(t);
  const wall = await household.waitingWall();
  let leftNow = fiveMinutes;
  const said = async (left: number) => {
    household.pass(leftNow - left);
    leftNow = left;
    return warningOn(await household.page(wall.cookie));
  };
  assert.equal(await said(fiveMinutes), "");
  assert.equal(await said(60_001), "");
  for (const [left, time] of [[60_000, "1 minute"], [30_001, "1 minute"], [30_000, "30 seconds"], [20_000, "30 seconds"], [10_000, "10 seconds"], [1, "10 seconds"]] as const) {
    assert.equal(await said(left), `This code expires in less than ${time}. To go on, choose Show a new code.`, `${left} ms left`);
  }
});

test("once the code has expired, the page offers Show a new code rather than the server address form, also after others asked and after a restart, and one press shows a code", async (t) => {
  const household = await claimedHousehold(t);
  const wall = await household.waitingWall();
  household.pass(fiveMinutes);
  const offersNewCode = async () => {
    const page = await household.page(wall.cookie);
    assert.match(page, /<h1>Pairing code expired<\/h1>/);
    assert.match(page, /<button type="submit">Show a new code<\/button>/);
    assert.doesNotMatch(page, /serverUrl|<output/);
  };
  await offersNewCode();
  await household.waitingWall(otherAddress);
  await offersNewCode();
  household.pass(24 * 60 * 60_000);
  await household.restart();
  await household.waitingWall(otherAddress);
  await offersNewCode();
  assert.equal(await household.approve(wall.code), 400);

  assert.equal((await household.askNewCode(wall.cookie)).status, 303);
  const code = codeOn(await household.page(wall.cookie));
  assert.ok(code && code !== wall.code);
  assert.equal(await household.approve(wall.code), 400);
  assert.equal(await household.approve(code), 303);
  assert.equal((await household.send("/wall/calendar", wall.cookie)).status, 200);
});

test("only the wall display that holds the pending pairing can replace its code: no cookie, another display's, an unknown one or another origin changes nothing of it", async (t) => {
  const household = await claimedHousehold(t);
  const wall = await household.waitingWall();
  const other = await household.waitingWall();

  assert.equal((await household.askNewCode("")).headers.get("location"), "/wall");
  assert.equal((await household.askNewCode(`__Host-openskyframe-wall=${"A".repeat(43)}`)).headers.get("location"), "/wall");
  assert.equal((await household.post(newCode, {}, { cookie: wall.cookie, from: "https://other.example" })).status, 403);
  assert.equal((await household.send(newCode, wall.cookie)).status, 404);
  assert.deepEqual(await household.listed(), [wall.code, other.code]);
  assert.equal(household.stored().displays, 2);

  // The other display replaces its own code alone, whatever code it names.
  await household.post(newCode, { code: wall.code, chosenCode: wall.code }, { cookie: other.cookie });
  assert.equal(codeOn(await household.page(wall.cookie)), wall.code);
  assert.notEqual(codeOn(await household.page(other.cookie)), other.code);
});

test("an answer that replaced a code sets the display's own cookie again for a full year, by Show a new code or by the connect form after an expiry, and no other answer sets one", async (t) => {
  const household = await claimedHousehold(t);
  const connected = await household.connect();
  const [set] = connected.headers.getSetCookie();
  assert.match(set, /; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=31536000$/);
  const cookie = set.split(";")[0];
  const sets = async (answer: Promise<Response>) => (await answer).headers.getSetCookie();

  assert.deepEqual(await sets(household.askNewCode(cookie)), [set]);
  household.pass(300 * 24 * 60 * 60_000);
  assert.deepEqual(await sets(household.askNewCode(cookie)), [set]);
  household.pass(fiveMinutes);
  assert.deepEqual(await sets(household.connect(wallAddress, cookie)), [set]);

  // Nothing is replaced: the connect form while a code is good, a connection without an address, an unknown display, an approved one.
  assert.deepEqual(await sets(household.connect(wallAddress, cookie)), []);
  assert.deepEqual(await sets(household.askNewCode(cookie, null)), []);
  assert.deepEqual(await sets(household.askNewCode(`__Host-openskyframe-wall=${"A".repeat(43)}`)), []);
  // The administrator signs in anew, months later.
  await household.restart();
  assert.equal(await household.approve(codeOn(await household.page(cookie)) ?? ""), 303);
  assert.deepEqual(await sets(household.askNewCode(cookie)), []);
});

test("two presses at once, and a connect form posted with them, end with one code, the one that the page shows, while the code is good and after it expired", async (t) => {
  for (const passed of [0, fiveMinutes]) {
    const household = await claimedHousehold(t);
    const wall = await household.waitingWall();
    household.pass(passed);

    const pressed = await Promise.all([
      household.connect(wallAddress, wall.cookie), household.askNewCode(wall.cookie), household.askNewCode(wall.cookie), household.connect(wallAddress, wall.cookie),
    ]);

    assert.deepEqual(pressed.map(({ status }) => status), [303, 303, 303, 303]);
    // Whatever cookie an answer sets, it is the one that the display has.
    for (const { headers } of pressed) for (const set of headers.getSetCookie()) assert.equal(set.split(";")[0], wall.cookie);
    const code = codeOn(await household.page(wall.cookie)) ?? "";
    assert.deepEqual(await household.listed(), [code]);
    assert.deepEqual(household.stored(), { codes: 1, displays: 1 });
    // It has one place: four more can wait.
    for (let waiting = 1; waiting < 5; waiting++) await household.waitingWall();
    assert.equal((await household.connect()).status, 429);
  }
});

test("a press that arrives after the approval leaves the wall display paired and opens its calendar, and an approval that arrives after the press is refused", async (t) => {
  const household = await claimedHousehold(t);
  const approvedFirst = await household.waitingWall();
  assert.equal(await household.approve(approvedFirst.code), 303);
  const late = await household.askNewCode(approvedFirst.cookie);
  assert.equal(late.headers.get("location"), "/wall");
  assert.equal((await household.send("/wall", approvedFirst.cookie)).headers.get("location"), "/wall/calendar");
  assert.equal(household.stored().codes, 0);

  const pressedFirst = await household.waitingWall();
  await household.askNewCode(pressedFirst.cookie);
  assert.equal(await household.approve(pressedFirst.code), 400);
  assert.equal(await household.status(pressedFirst.cookie), 204);

  // At the same moment: either the approval holds or the new code does, never both.
  for (const pressLeads of [true, false]) {
    const wall = await household.waitingWall();
    const press = () => household.askNewCode(wall.cookie);
    const approval = () => household.approve(wall.code);
    await Promise.all(pressLeads ? [press(), approval()] : [approval(), press()]);
    const paired = await household.status(wall.cookie) === 200;
    const code = paired ? undefined : codeOn(await household.page(wall.cookie));
    assert.ok(paired || (code && code !== wall.code));
    assert.equal(await household.approve(wall.code), 400);
  }
});

test("a revoked wall display cannot take a code with its old credential: its page asks for the server address", async (t) => {
  const household = await claimedHousehold(t);
  const wall = await household.waitingWall();
  await household.approve(wall.code);
  await household.revoke(1);

  assert.equal((await household.askNewCode(wall.cookie)).headers.get("location"), "/wall");
  assert.match(await household.page(wall.cookie), /name="serverUrl"/);
  assert.deepEqual(household.stored(), { codes: 0, displays: 0 });
});

test("with every place of its address taken, an expired wall display is refused a new code and still offers one, and a connection that tells no address gets none", async (t) => {
  const household = await claimedHousehold(t);
  const wall = await household.waitingWall();
  household.pass(fiveMinutes);
  for (let waiting = 0; waiting < 5; waiting++) await household.waitingWall();

  const refused = await household.askNewCode(wall.cookie);
  assert.equal(refused.status, 429);
  const page = await refused.text();
  assert.match(page, tooMany);
  assert.match(page, />Show a new code<\/button>/);
  assert.doesNotMatch(page, /<output|serverUrl/);
  assert.equal(household.stored().codes, 5);

  assert.equal((await household.askNewCode(wall.cookie, null)).status, 429);
  // From an address with a place it gets one.
  assert.equal((await household.askNewCode(wall.cookie, otherAddress)).status, 303);
  assert.ok(codeOn(await household.page(wall.cookie)));
});

test("a wall display whose place a restart cleared takes one again with a new code, and keeps the code it shows when there is none", async (t) => {
  const household = await claimedHousehold(t);
  const first = await household.waitingWall();
  const second = await household.waitingWall();
  await household.restart();
  for (let waiting = 0; waiting < 4; waiting++) await household.waitingWall();

  assert.equal((await household.askNewCode(first.cookie)).status, 303);
  assert.equal((await household.connect()).status, 429);
  const refused = await household.askNewCode(second.cookie);
  assert.equal(refused.status, 429);
  const page = await refused.text();
  assert.match(page, tooMany);
  assert.equal(codeOn(page), second.code);
  assert.equal(await household.approve(second.code), 303);
});

test("a wall display that took a new code is listed after those that asked before it did", async (t) => {
  const household = await claimedHousehold(t);
  const first = await household.waitingWall();
  household.pass(60_000);
  const second = await household.waitingWall();
  household.pass(60_000);
  await household.askNewCode(first.cookie);
  assert.deepEqual(await household.listed(), [second.code, codeOn(await household.page(first.cookie))]);
});

test("at most 100 wall displays with an expired code are kept, the latest, so that a flood of requests does not fill the database", async (t) => {
  const household = await claimedHousehold(t);
  const early = await household.waitingWall();
  household.pass(1);
  for (let asked = 0; asked < 150; asked++) await household.connect(`10.1.0.${asked}`);
  household.pass(fiveMinutes);
  const last = await household.waitingWall();
  assert.equal(household.stored().displays, 101);
  assert.match(await household.page(early.cookie), /name="serverUrl"/);
  assert.equal(await household.status(last.cookie), 204);
});

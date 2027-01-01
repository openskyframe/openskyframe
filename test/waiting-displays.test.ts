// The wall displays waiting to pair, as Household administration lists them, and the approval of one the administrator
// chose there by the pairing code the wall shows, without typing it; and how many may wait from one address.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import { openAdministration } from "../src/administration.ts";
import { openBackupArchive } from "../src/backup-archive.ts";
import { addressPlaces } from "../src/display-pairing.ts";
import { operationalLog } from "../src/operational-log.ts";
import { startAdministrationServer } from "../src/server.ts";
import { privateDataDirectory, recordedPasswordCost, withDatabase } from "./recorded-household.ts";
import { testCertificates } from "./test-certificates.ts";

const origin = "https://192.168.50.20:8443";
const password = "window garden night lamp";
const fiveMinutes = 5 * 60_000;

/** A claimed household with an administrator signed in, no wall display paired, and a clock the test moves. */
async function claimedHousehold(t: TestContext) {
  let clock = Date.parse("2027-06-10T19:03:00Z");
  const directory = privateDataDirectory(t);
  const lines: string[] = [];
  const app = openAdministration({
    directory, origin, passwordCost: recordedPasswordCost, now: () => clock, log: operationalLog((line) => lines.push(line)),
  });
  t.after(() => app.close());
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string> | [string, string][], cookie = "", formOrigin = origin) => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: formOrigin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0] ?? "";
  /** Asks for a pairing code over a connection from `address`, with the headers a client may add to its request. */
  const ask = (address: string, { cookie = "", headers = {} }: { cookie?: string; headers?: Record<string, string> } = {}) => app.handle(new Request(origin + "/wall/connect", {
    method: "POST", headers: { Origin: origin, Cookie: cookie, ...headers }, body: new URLSearchParams({ serverUrl: origin }),
  }), address);
  let asked = 0;
  return {
    send, post, admin, ask, directory, lines,
    pass(milliseconds: number) { clock += milliseconds; },
    /** A wall display that asks to be paired, from an address of its own unless given: its cookie, and its code as its own page shows it. */
    async waitingWall(address = `10.0.${asked >> 8}.${asked++ & 255}`) {
      const cookie = (await ask(address)).headers.get("set-cookie")?.split(";")[0] ?? "";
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
  assert.match(await again.text(), /role="alert"[^>]*>This request approved nothing\. That wall display may already be approved, or its code expired or was replaced by a new one\./);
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

test("Household administration lists at most 10 waiting wall displays and says how many more are waiting", async (t) => {
  const household = await claimedHousehold(t);
  const codes: string[] = [];
  for (let asked = 0; asked < 10; asked++) codes.push((await household.waitingWall()).code);
  const ten = await household.administration();
  assert.deepEqual(waitingDisplays(ten).map(({ code }) => code), codes);
  assert.doesNotMatch(ten, /more wall display|not listed/i);

  await household.waitingWall();
  assert.match(await household.administration(), /<p>1 more wall display is waiting to pair\. If the wall shows a code that is not listed, type it under Pairing code\.<\/p>/);
  await household.waitingWall();
  await household.waitingWall();
  const thirteen = await household.administration();
  assert.deepEqual(waitingDisplays(thirteen).map(({ code }) => code), codes);
  assert.match(thirteen, /<p>3 more wall displays are waiting to pair\. If the wall shows a code that is not listed, type it under Pairing code\.<\/p>/);

  // One listed is approved: the next takes its place in the list, and 2 more wait.
  assert.equal((await household.post("/admin/displays", { code: codes[0] }, household.admin)).status, 303);
  assert.match(await household.administration(), /<p>2 more wall displays are waiting to pair\./);
});

test("with several thousand wall displays waiting, Household administration stays small, keeps the typed code before the list, and typing the code of a display that is not listed approves it", async (t) => {
  const household = await claimedHousehold(t);
  await household.waitingWall();
  const oneWaiting = (await household.administration()).length;
  for (let asked = 0; asked < 4000; asked++) await household.ask(`10.1.${asked >> 8}.${asked & 255}`);
  const wall = await household.waitingWall();

  const page = await household.administration();
  assert.equal(waitingDisplays(page).length, 10);
  assert.ok(!page.includes(wall.code));
  assert.ok(page.length < oneWaiting + 10_000, `Expected a small page, not ${page.length} characters against ${oneWaiting} with one waiting`);
  assert.ok(page.indexOf('name="code"') < page.indexOf("<h3>Waiting to pair</h3>"), "Expected the typed code before the list");

  assert.equal((await household.post("/admin/displays", { code: wall.code }, household.admin)).status, 303);
  assert.equal((await household.send("/wall/calendar", wall.cookie)).status, 200);
});

const refusal = /<p class="error" role="alert"[^>]*>Too many wall displays are waiting to pair\. Try again in a few minutes\.<\/p>/;
const wallAddress = "192.168.50.31";
const otherAddress = "192.168.50.32";

test("with 5 wall displays waiting from one address, a sixth from there is refused with no code, no cookie and nothing stored, while another address still gets a code, also with 50 waiting in all", async (t) => {
  const household = await claimedHousehold(t);
  const codes: string[] = [];
  for (let asked = 0; asked < 5; asked++) codes.push((await household.waitingWall(wallAddress)).code);

  const refused = await household.ask(wallAddress);

  assert.equal(refused.status, 429);
  assert.deepEqual(refused.headers.getSetCookie(), []);
  assert.equal(refused.headers.get("location"), null);
  assert.equal(refused.headers.get("refresh"), null);
  const page = await refused.text();
  assert.match(page, /<h1[^>]*>Connect this wall display<\/h1>/);
  assert.match(page, refusal);
  assert.doesNotMatch(page, /<output|<code>|http-equiv/);
  // The address the person entered is kept, so that pressing the button again is enough.
  assert.match(page, new RegExp(`<input name="serverUrl"[^>]* value="${origin}"`));
  assert.deepEqual(waitingDisplays(await household.administration()).map(({ code }) => code), codes);

  codes.push((await household.waitingWall(otherAddress)).code);
  assert.deepEqual(waitingDisplays(await household.administration()).map(({ code }) => code), codes);
  for (let waiting = 6; waiting < 50; waiting++) await household.waitingWall();
  assert.match(await household.administration(), /<p>40 more wall displays are waiting to pair\./);
  await household.waitingWall(otherAddress);
  assert.equal((await household.ask(wallAddress)).status, 429);
});

test("a place becomes free for the next wall display from an address when one waiting there is approved and when one's code expires", async (t) => {
  const household = await claimedHousehold(t);
  const walls = [await household.waitingWall(wallAddress)];
  household.pass(60_000);
  while (walls.length < 5) walls.push(await household.waitingWall(wallAddress));
  assert.equal((await household.ask(wallAddress)).status, 429);

  assert.equal((await household.post("/admin/displays", { code: walls[4].code }, household.admin)).status, 303);
  await household.waitingWall(wallAddress);
  assert.equal((await household.ask(wallAddress)).status, 429);

  // The first asked a minute before the others: its code expires alone, to the millisecond.
  household.pass(fiveMinutes - 60_000 - 1);
  assert.equal((await household.ask(wallAddress)).status, 429);
  household.pass(1);
  await household.waitingWall(wallAddress);
  assert.equal((await household.ask(wallAddress)).status, 429);
});

test("a waiting wall display that asks again keeps its code and its one place, and a paired one takes no place", async (t) => {
  const household = await claimedHousehold(t);
  const wall = await household.waitingWall(wallAddress);
  for (let again = 0; again < 6; again++) {
    const asked = await household.ask(wallAddress, { cookie: wall.cookie });
    assert.equal(asked.status, 303);
    assert.deepEqual(asked.headers.getSetCookie(), []);
  }
  assert.ok((await (await household.send("/wall", wall.cookie)).text()).includes(wall.code));
  for (let waiting = 1; waiting < 5; waiting++) await household.waitingWall(wallAddress);
  // With every place taken, it still keeps its own.
  assert.equal((await household.ask(wallAddress, { cookie: wall.cookie })).status, 303);
  assert.ok((await (await household.send("/wall", wall.cookie)).text()).includes(wall.code));
  assert.equal((await household.ask(wallAddress)).status, 429);

  assert.equal((await household.post("/admin/displays", { code: wall.code }, household.admin)).status, 303);
  assert.equal((await household.ask(wallAddress, { cookie: wall.cookie })).status, 303);
  await household.waitingWall(wallAddress);
  assert.equal((await household.ask(wallAddress)).status, 429);
});

test("a request is counted under the address of its connection, whatever forwarded-address header it carries", async (t) => {
  const household = await claimedHousehold(t);
  for (let asked = 0; asked < 5; asked++) {
    const headers = { "X-Forwarded-For": `203.0.113.${asked}`, Forwarded: `for=203.0.113.${asked}` };
    assert.equal((await household.ask(wallAddress, { headers })).status, 303);
  }

  for (const [name, value] of [["X-Forwarded-For", "203.0.113.90"], ["Forwarded", "for=203.0.113.90"]]) {
    assert.equal((await household.ask(wallAddress, { headers: { [name]: value } })).status, 429, name);
    assert.equal((await household.ask(otherAddress, { headers: { "X-Forwarded-For": wallAddress, Forwarded: `for=${wallAddress}` } })).status, 303);
  }
});

test("an IPv4 address counts as the same one in its IPv6 form", async (t) => {
  const household = await claimedHousehold(t);
  for (const address of [wallAddress, `::ffff:${wallAddress}`, `::FFFF:${wallAddress}`, wallAddress, `::ffff:${wallAddress}`]) {
    assert.equal((await household.ask(address)).status, 303, address);
  }
  for (const address of [wallAddress, `::ffff:${wallAddress}`]) assert.equal((await household.ask(address)).status, 429, address);
  assert.equal((await household.ask(`::ffff:${otherAddress}`)).status, 303);
  assert.equal((await household.ask("fd00::31")).status, 303);
});

test("after a restart the wall displays that were waiting keep their codes and take no place, so that 5 more can wait from their address", async (t) => {
  const directory = privateDataDirectory(t);
  let app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());
  const ask = () => app.handle(new Request(origin + "/wall/connect", {
    method: "POST", headers: { Origin: origin }, body: new URLSearchParams({ serverUrl: origin }),
  }), wallAddress);
  await app.handle(new Request(origin + "/setup", {
    method: "POST", headers: { Origin: origin }, body: new URLSearchParams({ setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" }),
  }));
  const fiveGetACode = async () => {
    const answers = [];
    for (let asked = 0; asked < 6; asked++) answers.push(await ask());
    assert.deepEqual(answers.map(({ status }) => status), [303, 303, 303, 303, 303, 429]);
    return answers.slice(0, 5).map((answer) => answer.headers.get("set-cookie")?.split(";")[0] ?? "");
  };
  const status = async (cookie: string) => (await app.handle(new Request(origin + "/wall/pairing-status", { headers: { Cookie: cookie } }), wallAddress)).status;
  const before = await fiveGetACode();

  app.close();
  app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });

  const after = await fiveGetACode();
  for (const cookie of [...before, ...after]) assert.equal(await status(cookie), 204);
});

test("of 8 wall displays that ask from one address at the same moment, 5 get a code", async (t) => {
  const household = await claimedHousehold(t);
  const answers = await Promise.all(Array.from({ length: 8 }, () => household.ask(wallAddress)));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [303, 303, 303, 303, 303, 429, 429, 429]);
  assert.equal(waitingDisplays(await household.administration()).length, 5);
});

test("an address is held only while a wall display waits from it: it goes when the last one is approved, and when the last code expires though nobody asks again", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2027-06-10T19:03:00Z") });
  const places = addressPlaces(Date.now);
  const expiresAt = Date.now() + fiveMinutes;
  places.take("first", wallAddress, expiresAt);
  places.take("second", `::ffff:${wallAddress}`, expiresAt);
  places.take("third", otherAddress, expiresAt);
  assert.equal(places.addressesHeld(), 2);

  places.free("third");
  assert.equal(places.addressesHeld(), 1);
  places.free("first");
  assert.equal(places.addressesHeld(), 1);

  t.mock.timers.tick(fiveMinutes - 1);
  assert.equal(places.addressesHeld(), 1);
  t.mock.timers.tick(1);
  assert.equal(places.addressesHeld(), 0);
});

test("a place lasts as long as its pairing code when the clock is set back meanwhile, and no longer", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let clock = Date.parse("2027-06-10T19:03:00Z");
  const places = addressPlaces(() => clock);
  for (const display of ["1", "2", "3", "4", "5"]) places.take(display, wallAddress, clock + fiveMinutes);
  const pass = (milliseconds: number) => {
    clock += milliseconds;
    t.mock.timers.tick(milliseconds);
  };

  // An hour back: the codes now last an hour and five minutes.
  clock -= 60 * 60_000;
  for (let minutes = 0; minutes < 60; minutes += 5) {
    pass(fiveMinutes);
    assert.equal(places.hasFree(wallAddress), false, `${minutes + 5} minutes later`);
  }
  pass(fiveMinutes - 1);
  assert.equal(places.addressesHeld(), 1);
  pass(1);
  assert.equal(places.addressesHeld(), 0);
});

test("a waiting wall display's place does not keep a server that is stopping alive", () => {
  // Node names the timers that keep the process alive, and none that does not.
  const timers = () => process.getActiveResourcesInfo().filter((name) => name === "Timeout").length;
  const before = timers();
  const places = addressPlaces(Date.now);
  places.take("first", wallAddress, Date.now() + fiveMinutes);
  const after = timers();
  places.free("first");
  assert.equal(after, before);
});

/** Every file below a directory, its bytes as text, by path. */
function filesBelow(directory: string) {
  return (readdirSync(directory, { recursive: true }) as string[]).map((file) => join(directory, file))
    .filter((file) => statSync(file).isFile()).map((file) => [file, readFileSync(file, "latin1")] as const);
}

test("the address a wall display asks from is on no page, in no line of the operational log, not in the Diagnostics report, in no file of the data directory and not in a Backup archive", async (t) => {
  const household = await claimedHousehold(t);
  const { send, post, admin, directory, lines } = household;
  const addresses = ["203.0.113.77", "2001:db8:77::1"];
  const holdNone = (what: string, text: string) => {
    for (const address of addresses) assert.ok(!text.includes(address), `${address} in ${what}`);
  };
  const confirming = await (await post("/admin/backups/recovery-key", {}, admin)).text();
  const recoveryKey = /<code class="recovery-key">([^<]+)<\/code>/.exec(confirming)?.[1] ?? "";
  assert.equal((await post("/admin/backups/recovery-key/confirm", { recoveryKey }, admin)).status, 303);

  const walls = [];
  for (const address of addresses) {
    for (let asked = 0; asked < 5; asked++) walls.push(await household.waitingWall(address));
    const refused = await household.ask(address);
    assert.equal(refused.status, 429);
    holdNone("the refusal", await refused.text() + JSON.stringify([...refused.headers]));
  }
  assert.equal((await post("/admin/displays", { code: walls[0].code }, admin)).status, 303);

  for (const path of ["/admin", "/admin/diagnostics"]) holdNone(path, await (await send(path, admin)).text());
  for (const wall of walls.slice(0, 2)) holdNone("a wall page", await (await send("/wall", wall.cookie)).text());
  const report = await send("/admin/diagnostics/report", admin);
  assert.equal(report.status, 200);
  holdNone("the Diagnostics report", await report.text());

  assert.equal((await post("/admin/backups", {}, admin)).status, 303);
  const archives = filesBelow(join(directory, "backups")).map(([file]) => file).filter((file) => file.endsWith(".age"));
  assert.equal(archives.length, 1);
  const opened = join(privateDataDirectory(t), "opened.sqlite3");
  await openBackupArchive({ archive: archives[0], recoveryKey, to: opened });
  holdNone("the Backup archive", readFileSync(opened, "latin1"));
  for (const [file, bytes] of filesBelow(directory)) holdNone(file, bytes);
  assert.ok(lines.some((line) => line.includes("backup")), "Expected the operational log to be captured");
  holdNone("the operational log", lines.join("\n"));
});

/** A claimed household on an HTTPS listener of its own, and the ways a test's client asks it. */
async function listeningHousehold(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-waiting-"));
  const certificates = testCertificates(directory);
  const ca = readFileSync(certificates.caPath);
  const data = join(directory, "data");
  const server = await startAdministrationServer({ directory: data, host: "127.0.0.1", port: 0, ...certificates });
  t.after(async () => {
    await server.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const headers = { Origin: server.origin, "Content-Type": "application/x-www-form-urlencoded", "X-Forwarded-For": "203.0.113.90" };
  const post = (path: string, fields: Record<string, string>, localAddress = "127.0.0.1") => new Promise<number | undefined>((resolve, reject) => {
    const asked = httpsRequest(server.origin + path, { method: "POST", ca, localAddress, agent: false, headers }, (reply) => {
      reply.resume();
      resolve(reply.statusCode);
    });
    asked.on("error", reject);
    asked.end(new URLSearchParams(fields).toString());
  });
  assert.equal(await post("/setup", { setupCode: server.setupCode ?? "", password, timezone: "America/Chicago" }), 303);
  const body = new URLSearchParams({ serverUrl: server.origin }).toString();
  const lines = Object.entries({ Host: new URL(server.origin).host, ...headers, "Content-Length": body.length }).map(([name, value]) => `${name}: ${value}`);
  const resetRequest = ["POST /wall/connect HTTP/1.1", ...lines, "", body].join("\r\n");
  return {
    connect: (address = "127.0.0.1") => post("/wall/connect", { serverUrl: server.origin }, address),
    /**
     * Asks for a pairing code `times` times, each time resetting the connection as soon as the request is sent. The client
     * is a process of its own: from the server's own process, no timing of the reset showed the server a missing address
     * together with a whole request.
     */
    connectAndReset: (times: number) => promisify(execFile)(process.execPath, ["--input-type=module", "--eval", `
      import { connect as connectTcp } from "node:net";
      import { connect as connectTls } from "node:tls";
      const [port, times, request] = process.argv.slice(1);
      await Promise.all(Array.from({ length: Number(times) }, () => new Promise((resolve) => {
        const socket = connectTcp(Number(port), "127.0.0.1").on("error", () => {});
        const secured = connectTls({ socket, rejectUnauthorized: false }, () => secured.write(request, () => socket.resetAndDestroy()));
        secured.on("error", () => {}).on("close", resolve);
      })));
    `, new URL(server.origin).port, String(times), resetRequest], { timeout: 20_000 }),
    waiting: () => withDatabase(data, (database) => Number(database.prepare("SELECT COUNT(*) AS count FROM wall_display").get()?.count)),
  };
}

test("the server counts wall displays by the address each connection comes from", async (t) => {
  const { connect } = await listeningHousehold(t);
  const answers = await Promise.all(Array.from({ length: 7 }, () => connect()));
  assert.deepEqual(answers.sort(), [303, 303, 303, 303, 303, 429, 429]);
  assert.equal(await connect("127.0.0.2"), 303);
  assert.equal(await connect(), 429);
});

test("a client that resets its connection as it asks, whose address the server can no longer tell, takes no place beyond the 5 of its address", async (t) => {
  const { connect, connectAndReset, waiting } = await listeningHousehold(t);
  for (let asked = 0; asked < 5; asked++) assert.equal(await connect(), 303);
  assert.equal(await connect(), 429);

  await connectAndReset(30);
  // The server has read them all once it has answered what was asked after them, and a moment more.
  assert.equal(await connect(), 429);
  await wait(300);
  assert.equal(waiting(), 5);
});

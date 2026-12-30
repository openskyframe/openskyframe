// Changing the administrator password in Household administration (#520): requests to the app's handler, on a household
// with a paired wall display, a series and a shared list. The clock the limit on wrong passwords runs on is driven by
// the test, and no test waits.
//
// Requests that a test posts in one statement reach their password check in the order they were posted, and all of
// them before the first check ends: a check ends on a later turn of the event loop than the one that posted them.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { runCommand } from "../src/command.ts";
import { operationalLog } from "../src/operational-log.ts";
import { updateHoldFile } from "../src/updates.ts";
import { privateDataDirectory } from "./recorded-household.ts";
import { lesson, minute, origin, password, postedBy, seriesHousehold, storedEvents, withFields, wrongPassword } from "./series-fixture.ts";
import { destination, destinationFiles, setUpBackups } from "./update-household.ts";

const newPassword = "orchard ladder copper rain";
const changePath = "/admin/password";
const sessionCookie = "__Host-openskyframe-admin";
const browserCookie = "__Host-openskyframe-browser";
const changedNotice = /<p role="status">Administrator password changed\. Every other browser was signed out\.<\/p>/;

/** The cookies a browser holds after a reply, as it sends them back: those the reply sets over those it had. */
function cookiesAfter(reply: Response, had = "") {
  const held = new Map(had.split("; ").filter(Boolean).map((cookie) => [cookie.split("=")[0], cookie]));
  for (const set of reply.headers.getSetCookie()) held.set(set.split("=")[0], set.split(";")[0]);
  return [...held.values()].join("; ");
}
const cookieNamed = (cookies: string, name: string) => cookies.split("; ").find((cookie) => cookie.startsWith(name + "=")) ?? "";

/** The sign-in page as a change without a session is answered with it. */
const askedToSignIn = /<h1>Administrator sign-in<\/h1>\s*<p class="error" role="alert" id="page-error">Sign in to change the administrator password\. If you have just changed it, sign in with the new password\.<\/p>\s*<form method="post" action="\/sign-in">/;

type Typed = { current?: string; next?: string; again?: string };

/** A wait limit that passes as soon as a check begins to wait, and the limits asked of it, in milliseconds. */
function waitLimitThatPassesAtOnce() {
  const waits: number[] = [];
  return {
    waits,
    timer(elapsed: () => void, milliseconds: number) {
      waits.push(milliseconds);
      queueMicrotask(elapsed);
      return () => {};
    },
  };
}

async function passwordHousehold(t: TestContext, passwordWaitTimer?: ReturnType<typeof waitLimitThatPassesAtOnce>["timer"]) {
  const lines: string[] = [];
  const household = await seriesHousehold(t, { log: operationalLog((line) => lines.push(line)), passwordWaitTimer });
  const { post, send, directory, wall } = household;
  const signIn = (typed: string, cookies = "") => post("/sign-in", { password: typed }, cookies);
  /** A browser the administrator has just signed in from: every cookie it holds, its session's and its recognition's. */
  async function browser(typed = password) {
    const reply = await signIn(typed);
    assert.equal(reply.status, 303);
    return cookiesAfter(reply);
  }
  /** Posts the change from a browser, with the new password typed twice unless the test types something else. */
  const change = (cookies: string, { current = password, next = newPassword, again = next }: Typed = {}) =>
    post(changePath, { currentPassword: current, newPassword: next, repeatedPassword: again }, cookies);
  /**
   * Posts a change with the correct current password, and returns while that is being checked: a sign-in posted after
   * it has been told that the turn is taken.
   */
  async function changeBeingChecked(cookies: string) {
    const reply = change(cookies);
    assert.equal((await signIn(password)).status, 429, "the change's check is running");
    return { reply };
  }
  /** Asserts that a change was made, and gives the cookies its browser holds then. */
  async function changed(reply: Response, had: string) {
    assert.equal(reply.status, 303, await reply.clone().text());
    assert.equal(reply.headers.get("location"), "/admin?password=changed#administrator-password");
    return cookiesAfter(reply, had);
  }
  /** Asserts that a password signs in and that another is refused as wrong, each in a browser with no cookie. */
  async function assertInForce(inForce: string, refused: string) {
    assert.equal((await signIn(refused)).status, 401, "the password not in force");
    assert.equal((await signIn(inForce)).status, 303, "the password in force");
  }
  /** Asserts that a reply shows administration with an error above the field named, which alone is marked, and no password typed. */
  async function assertErrorAt(reply: Response, field: string, status: number, message: RegExp) {
    assert.equal(reply.status, status);
    const page = await reply.text();
    assert.match(page, /<h1>Household administration<\/h1>/);
    const alerts = page.match(/<p class="error" role="alert" id="page-error">[^<]*<\/p>/g) ?? [];
    assert.equal(alerts.length, 1);
    assert.match(alerts[0], message);
    const invalid = page.match(/<[^>]*aria-invalid="true"[^>]*>/g) ?? [];
    assert.equal(invalid.length, 1);
    assert.match(invalid[0], new RegExp(`name="${field}"`));
    assert.match(invalid[0], /aria-describedby="page-error/);
    assert.match(page, new RegExp(`id="page-error">[^<]*</p>\\s*<label>[^<]*<input[^>]*name="${field}"`), "the error stands directly above its field");
    for (const input of page.match(/<input[^>]*type="password"[^>]*>/g) ?? []) assert.doesNotMatch(input, /\svalue=/);
    return page;
  }
  const title = () => storedEvents(directory).find(({ id }) => id === lesson)?.title;
  /** Opens the lesson's series form at the wall display, and gives what posts it renamed with a password. */
  async function seriesEdit(renamed = "Cello lesson", display = wall) {
    const { path, fields } = await household.openSeriesForm("2027-06-14", display);
    return (typed: string) => post(path, withFields(fields, { title: renamed, password: typed }), display);
  }
  return { ...household, lines, signIn, browser, change, changeBeingChecked, changed, assertInForce, assertErrorAt, title, seriesEdit };
}

/** The one record of the household as stored. */
function storedPassword(directory: string) {
  const database = new DatabaseSync(join(directory, "household.sqlite3"));
  try {
    const row = database.prepare("SELECT administrator_hash AS hash, administrator_salt AS salt FROM household").get();
    return { hash: String(row?.hash), salt: String(row?.salt) };
  } finally {
    database.close();
  }
}

test("administration has a form for the administrator password: the current one, and a new one typed twice, each masked and empty, with the rule for a new one and what a restore brings back", async (t) => {
  const { send, browser } = await passwordHousehold(t);
  const page = await (await send("/admin", await browser())).text();

  const section = page.match(/<h2 id="administrator-password">Administrator password<\/h2>([\s\S]*?)(?=<h2>)/)?.[1] ?? "";
  const { path, fields } = postedBy(section.replaceAll(/<input[^>]*autocomplete="username"[^>]*>/g, ""));
  assert.equal(path, changePath);
  assert.deepEqual(fields, [["currentPassword", ""], ["newPassword", ""], ["repeatedPassword", ""]]);
  assert.deepEqual([...section.matchAll(/<label>([^<]+)<input name="(\w+)" type="password"[^>]*autocomplete="([\w-]+)"/g)].map(([, ...found]) => found), [
    ["Current password", "currentPassword", "current-password"],
    ["New password", "newPassword", "new-password"],
    ["New password again", "repeatedPassword", "new-password"],
  ]);
  assert.match(section, /Use 15 to 256 characters\./);
  assert.match(section, /A backup archive made before the change brings the old password back when it is restored\./);
});

test("after a change with the correct current password the next sign-in with the new password succeeds and the next one with the old password is refused as wrong", async (t) => {
  const { browser, change, changed, signIn, directory } = await passwordHousehold(t);
  const here = await browser();
  const before = storedPassword(directory);

  await changed(await change(here), here);

  assert.equal((await signIn(newPassword)).status, 303);
  const old = await signIn(password);
  assert.equal(old.status, 401);
  assert.match(await old.text(), /The password is incorrect\./);
  const after = storedPassword(directory);
  assert.notEqual(after.hash, before.hash);
  assert.notEqual(after.salt, before.salt, "a new salt");
});

test("when the change is answered, administration opens in this browser without a new sign-in and says that the password was changed, in a new session that lasts as one from a sign-in does", async (t) => {
  const { browser, change, changed, send, pass } = await passwordHousehold(t);
  const signedIn = await browser();
  const day = 24 * 60 * minute;
  // Six days on, one a day, so that the session from the sign-in would end at its cap a day later.
  for (let days = 1; days <= 6; days++) {
    pass(day - 1);
    assert.equal((await send("/admin", signedIn)).status, 200);
  }

  const reply = await change(signedIn);

  const here = await changed(reply, signedIn);
  // The one cookie of the reply: the old session's is not sent again beside it.
  assert.equal(reply.headers.getSetCookie().length, 1);
  assert.equal(reply.headers.getSetCookie()[0].replace(/=[\w-]{43};/, "=TOKEN;"),
    `${sessionCookie}=TOKEN; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=86400`);
  assert.notEqual(cookieNamed(here, sessionCookie), cookieNamed(signedIn, sessionCookie));
  const opened = await send(reply.headers.get("location") ?? "", here);
  assert.equal(opened.status, 200);
  assert.match(await opened.text(), changedNotice);
  assert.doesNotMatch(await (await send("/admin", here)).text(), changedNotice);
  for (let days = 1; days <= 6; days++) {
    pass(day - 1);
    assert.equal((await send("/admin", here)).status, 200, `${days} days after the change`);
  }
  pass(day);
  assert.equal((await send("/admin", here)).status, 303, "7 days after the change");
});

test("once the change is answered, a request from another signed-in browser and one with this browser's cookie from before it are treated as signed out, and change nothing", async (t) => {
  const { browser, change, changed, send, post, admin } = await passwordHousehold(t);
  const [here, other] = [await browser(), await browser()];
  for (const cookies of [here, other, admin]) assert.equal((await send("/admin", cookies)).status, 200);

  const now = await changed(await change(here), here);

  for (const [whose, cookies] of [["another browser", other], ["the first browser", admin], ["this browser before the change", here]]) {
    const page = await send("/admin", cookies);
    assert.equal(page.status, 303, whose);
    assert.equal(page.headers.get("location"), "/sign-in", whose);
    assert.deepEqual(page.headers.getSetCookie(), [], whose);
    assert.equal((await post("/admin/calendar", { visibility: "busy" }, cookies)).status, 403, whose);
    assert.equal((await change(cookies, { current: newPassword, next: password })).status, 403, whose);
    assert.equal((await send("/admin/diagnostics", cookies)).headers.get("location"), "/sign-in", whose);
  }
  assert.equal((await send("/admin", now)).status, 200);
});

test("after the change a browser that was recognized before still has its own count at sign-in, and a paired wall display still opens the calendar", async (t) => {
  const { browser, change, changed, signIn, send, wall } = await passwordHousehold(t);
  const [here, other] = [await browser(), await browser()];
  const recognized = cookieNamed(other, browserCookie);
  assert.ok(recognized);

  const now = await changed(await change(here), here);

  // The shared count in a refusal period: only a recognized browser is still asked.
  for (let count = 1; count <= 5; count++) assert.equal((await signIn(wrongPassword)).status, 401);
  assert.equal((await signIn(newPassword)).status, 429);
  assert.equal((await signIn(newPassword, recognized)).status, 303, "another browser recognized before");
  assert.equal((await signIn(newPassword, cookieNamed(now, browserCookie))).status, 303, "this browser");
  const calendar = await send("/wall/calendar?month=2027-06", wall);
  assert.equal(calendar.status, 200);
  assert.match(await calendar.text(), /Piano lesson/);
});

test("after the change a series edit, a series deletion and a list deletion at a wall display each refuse the old password and accept the new one", async (t) => {
  const { browser, change, changed, editSeries, title, open, addresses, post, send, wall, directory } = await passwordHousehold(t);
  const list = randomUUID();
  assert.equal((await post("/wall/lists", { requestId: list, name: "Groceries" }, wall)).status, 303);
  const here = await browser();
  await changed(await change(here), here);

  assert.equal((await editSeries({ title: "Cello lesson" }, password)).status, 401);
  assert.equal(title(), "Piano lesson");
  assert.equal((await editSeries({ title: "Cello lesson" }, newPassword)).status, 303);
  assert.equal(title(), "Cello lesson");

  const listPage = await (await send(`/wall/lists/view?list=${list}`, wall)).text();
  const deleteList = listPage.match(/<a[^>]*href="([^"]+)"[^>]*>Delete list</)?.[1].replaceAll("&amp;", "&");
  assert.ok(deleteList);
  for (const [address, stored] of [
    [addresses(lesson, "2027-06-14").seriesDeletion, () => title() !== undefined],
    [deleteList, async () => (await send(`/wall/lists/view?list=${list}`, wall)).status === 200],
  ] as const) {
    const { path, fields } = await open(address);
    assert.equal((await post(path, withFields(fields, { password }), wall)).status, 401, address);
    assert.equal(await stored(), true, address);
    assert.equal((await post(path, withFields(fields, { password: newPassword }), wall)).status, 303, address);
    assert.equal(await stored(), false, address);
  }
  assert.ok(directory);
});

test("a series edit that waits its turn while the password is changed is checked against the new one: with the old password it is refused and stores nothing", async (t) => {
  const { browser, change, changed, seriesEdit, title } = await passwordHousehold(t);
  const here = await browser();
  const edit = await seriesEdit();

  const [reply, waited] = await Promise.all([change(here), edit(password)]);

  await changed(reply, here);
  assert.equal(waited.status, 401);
  assert.match(await waited.text(), /The administrator password is incorrect\. Nothing was changed\./);
  assert.equal(title(), "Piano lesson");
});

test("a series edit that waits its turn while the password is changed is stored with the new password", async (t) => {
  const { browser, change, changed, seriesEdit, title } = await passwordHousehold(t);
  const here = await browser();
  const edit = await seriesEdit();

  const [reply, waited] = await Promise.all([change(here), edit(newPassword)]);

  await changed(reply, here);
  assert.equal(waited.status, 303);
  assert.equal(title(), "Cello lesson");
});

test("a wrong current password, one of no possible length and none at all are each answered with an error at the current password's field, and the old password still signs in", async (t) => {
  const { browser, change, assertErrorAt, assertInForce, send } = await passwordHousehold(t);
  const here = await browser();

  for (const current of [wrongPassword, "short", ""]) {
    await assertErrorAt(await change(here, { current }), "currentPassword", 401, /The current password is incorrect\. The password was not changed\./);
  }

  assert.equal((await send("/admin", here)).status, 200, "the session goes on");
  await assertInForce(password, newPassword);
});

test("the fifth wrong current password in a row starts a refusal period: the next change is refused even with the correct one and told how long is left, and so is a sign-in from that browser, until the minute has passed", async (t) => {
  const { browser, change, changed, assertErrorAt, signIn, pass } = await passwordHousehold(t);
  const here = await browser();
  const recognized = cookieNamed(here, browserCookie);
  for (let count = 1; count <= 5; count++) assert.equal((await change(here, { current: wrongPassword })).status, 401, `wrong password ${count}`);

  const refused = await change(here);

  assert.equal(refused.headers.get("retry-after"), "60");
  await assertErrorAt(refused, "currentPassword", 429, /Too many wrong passwords were entered in this browser\. The password was not changed\. Try again in 1 minute\./);
  const atSignIn = await signIn(password, recognized);
  assert.equal(atSignIn.status, 429);
  assert.match(await atSignIn.text(), /Too many wrong passwords were entered in this browser\. Try again in 1 minute\./);
  assert.equal((await signIn(password)).status, 303, "another browser is not refused");
  pass(minute - 1);
  assert.equal((await change(here)).headers.get("retry-after"), "1");
  pass(1);
  await changed(await change(here), here);
});

test("wrong passwords at the sign-in page and wrong current passwords from one browser add to one count, which a correct current password clears", async (t) => {
  const { browser, change, changed, signIn } = await passwordHousehold(t);
  const here = await browser();
  const recognized = cookieNamed(here, browserCookie);
  for (let count = 1; count <= 2; count++) assert.equal((await signIn(wrongPassword, recognized)).status, 401);
  for (let count = 1; count <= 2; count++) assert.equal((await change(here, { current: wrongPassword })).status, 401);
  const now = await changed(await change(here), here);

  for (let count = 1; count <= 3; count++) assert.equal((await signIn(wrongPassword, recognized)).status, 401);
  assert.equal((await change(now, { current: wrongPassword })).status, 401);
  assert.equal((await signIn(wrongPassword, recognized)).status, 401, "the fifth");
  assert.equal((await change(now, { current: newPassword, next: password })).status, 429);
});

test("in a browser that is signed in and not recognized, wrong current passwords are counted with those of every browser that is not", async (t) => {
  const { browser, change, assertErrorAt, signIn } = await passwordHousehold(t);
  const session = cookieNamed(await browser(), sessionCookie);
  for (let count = 1; count <= 4; count++) assert.equal((await signIn(wrongPassword)).status, 401);
  assert.equal((await change(session, { current: wrongPassword })).status, 401);

  await assertErrorAt(await change(session), "currentPassword", 429,
    /Too many wrong passwords were entered in browsers the administrator has not signed in from before, which this one counts with\. The password was not changed\. Try again in 1 minute\./);
  assert.equal((await signIn(password)).status, 429);
});

test("a new password of 14 or of 257 characters is refused with an error at its field and changes nothing, and one of 15 and one of 256 are accepted", async (t) => {
  const { browser, change, changed, assertErrorAt, assertInForce, send } = await passwordHousehold(t);
  let here = await browser();
  for (const length of [14, 257]) {
    const next = "n".repeat(length);
    await assertErrorAt(await change(here, { next }), "newPassword", 400, /Use a new password of 15 to 256 characters\. The password was not changed\./);
    await assertInForce(password, next);
    assert.equal((await send("/admin", here)).status, 200);
  }

  let current = password;
  for (const length of [15, 256]) {
    const next = "n".repeat(length);
    here = await changed(await change(here, { current, next }), here);
    await assertInForce(next, current);
    current = next;
  }
});

test("two new passwords that differ are refused with an error at the second's field, change nothing, and count nothing against the current password", async (t) => {
  const { browser, change, changed, assertErrorAt, assertInForce } = await passwordHousehold(t);
  const here = await browser();

  for (const again of [newPassword + " ", newPassword.toUpperCase(), ""]) {
    await assertErrorAt(await change(here, { again }), "repeatedPassword", 400, /The two new passwords are not the same\. The password was not changed\./);
  }
  for (let count = 1; count <= 5; count++) assert.equal((await change(here, { current: wrongPassword, again: "another" })).status, 400);

  await assertInForce(password, newPassword);
  await changed(await change(here), here);
});

test("a new password with a space at its start and end is stored as typed", async (t) => {
  const { browser, change, changed, assertInForce } = await passwordHousehold(t);
  const here = await browser();
  const next = `  ${newPassword} `;

  await changed(await change(here, { next }), here);

  await assertInForce(next, newPassword);
});

test("a change posted without an administrator session, from a wall display, or from another origin is refused and changes nothing", async (t) => {
  const { app, browser, change, assertInForce, wall, directory } = await passwordHousehold(t);
  const here = await browser();
  const before = storedPassword(directory);

  for (const [from, cookies] of [["no cookie", ""], ["a recognized browser", cookieNamed(here, browserCookie)], ["a wall display", wall]]) {
    const refused = await change(cookies);
    assert.equal(refused.status, 403, from);
    // Every one of them is told the same, whatever has happened to the password.
    assert.match(await refused.text(), askedToSignIn, from);
  }
  const body = () => new URLSearchParams({ currentPassword: password, newPassword, repeatedPassword: newPassword });
  for (const from of ["https://192.168.50.20:9443", "https://example.test", "null", undefined]) {
    const refused = await app.handle(new Request(origin + changePath, {
      method: "POST", headers: { Cookie: here, ...(from === undefined ? {} : { Origin: from }) }, body: body(),
    }));
    assert.equal(refused.status, 403, `from ${from}`);
  }
  assert.equal((await app.handle(new Request(`${origin}${changePath}?${body()}`, { headers: { Cookie: here } }))).status, 404, "asked with GET");

  assert.deepEqual(storedPassword(directory), before);
  await assertInForce(password, newPassword);
});

const writePause = "The household is being updated. Nothing was changed. Try again in a few minutes.";

test("while writes are paused a change is refused with the write pause's message and status, checks and counts no password, and the old password still signs in", async (t) => {
  const { browser, change, changed, signIn, send, directory } = await passwordHousehold(t);
  const here = await browser();
  writeFileSync(join(directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });

  for (const current of [wrongPassword, wrongPassword, wrongPassword, wrongPassword, wrongPassword, password]) {
    const paused = await change(here, { current });
    assert.equal(paused.status, 503);
    assert.ok((await paused.text()).includes(writePause));
  }
  assert.equal((await signIn(newPassword)).status, 401);
  assert.equal((await signIn(password)).status, 303);
  assert.equal((await send("/admin", here)).status, 200);

  rmSync(join(directory, updateHoldFile));
  await changed(await change(here), here);
});

test("a write pause that begins while the current password is being checked refuses the change before it is stored", async (t) => {
  const { browser, changeBeingChecked, send, assertInForce, directory } = await passwordHousehold(t);
  const here = await browser();
  const posted = await changeBeingChecked(here);
  writeFileSync(join(directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });

  const paused = await posted.reply;
  assert.equal(paused.status, 503);
  assert.ok((await paused.text()).includes(writePause));
  await assertInForce(password, newPassword);
  assert.equal((await send("/admin", here)).status, 200);
});

test("a change posted while another password is being checked waits its turn and is made, and a sign-in posted after it is not checked ahead of it", async (t) => {
  const { browser, change, changed, signIn, seriesEdit, assertInForce, title } = await passwordHousehold(t);
  const here = await browser();
  const edit = await seriesEdit();

  const [atWall, reply, late] = await Promise.all([edit(password), change(here), signIn(password)]);

  assert.equal(atWall.status, 303);
  assert.equal(title(), "Cello lesson");
  await changed(reply, here);
  assert.equal(late.status, 429);
  await assertInForce(newPassword, password);
});

test("a change gets through while eight clients post correct sign-ins without pause", { timeout: 60_000 }, async (t) => {
  const { browser, change, changed, signIn, assertInForce } = await passwordHousehold(t);
  const here = await browser();
  let stopped = false;
  const statuses: number[] = [];
  const clients = Array.from({ length: 8 }, async () => {
    while (!stopped) {
      const { status } = await signIn(password);
      statuses.push(status);
      // The client whose check has ended posts again at once, and so takes the turn before anything else arrives. The
      // others give a turn of the event loop, on which a check can end.
      if (status === 429) await new Promise((resolve) => setImmediate(resolve));
    }
  });
  while (statuses.filter((status) => status === 303).length < 10) await new Promise((resolve) => setImmediate(resolve));

  const reply = await change(here).finally(() => { stopped = true; });

  await Promise.all(clients);
  assert.ok(statuses.includes(429), "the turn was taken again and again");
  await changed(reply, here);
  await assertInForce(newPassword, password);
});

test("a change whose turn does not come within ten seconds is told to try again: nothing is changed and nothing is counted", async (t) => {
  const limit = waitLimitThatPassesAtOnce();
  const { browser, change, changed, seriesEdit, assertErrorAt, assertInForce, title } = await passwordHousehold(t, limit.timer);
  const here = await browser();
  for (let count = 1; count <= 4; count++) assert.equal((await change(here, { current: wrongPassword })).status, 401);
  for (const [renamed, current] of [["Cello lesson", password], ["Violin lesson", wrongPassword]]) {
    const edit = await seriesEdit(renamed);

    const [atWall, busy] = await Promise.all([edit(password), change(here, { current })]);

    assert.equal(atWall.status, 303);
    assert.equal(title(), renamed);
    assert.equal(busy.headers.get("retry-after"), "5");
    await assertErrorAt(busy, "currentPassword", 429, /Another password is being checked\. The password was not changed\. Try again\./);
  }
  assert.deepEqual(limit.waits, [10_000, 10_000]);
  await assertInForce(password, newPassword);
  // Four wrong ones were counted. Had the one that waited been, it would have started a refusal period.
  await changed(await change(here), here);
});

test("two changes wait at most, one from each browser, and a further one is told to try again at once, unchecked and uncounted", async (t) => {
  const { browser, change, changed, seriesEdit } = await passwordHousehold(t);
  const [first, second, third] = [await browser(), await browser(), await browser()];
  const wrong = { current: wrongPassword };
  const edit = await seriesEdit();

  const replies = await Promise.all([edit(password), change(first, wrong), change(first, { current: wrongPassword + "es" }), change(second, wrong), change(third, wrong)]);

  assert.deepEqual(replies.map(({ status }) => status), [303, 401, 429, 401, 429]);
  // The third browser's was not counted: four more wrong ones are allowed, and then the correct one.
  for (let count = 1; count <= 4; count++) assert.equal((await change(third, wrong)).status, 401);
  await changed(await change(third), third);
});

test("a change has a place to wait while four wall displays' checks wait, and takes none of theirs", async (t) => {
  const { browser, change, changed, pairWall, seriesEdit, signIn, wall } = await passwordHousehold(t);
  const here = await browser();
  const walls = [wall, await pairWall(), await pairWall(), await pairWall()];
  const edits = [];
  for (const [at, display] of walls.entries()) edits.push(await seriesEdit(`Lesson ${at}`, display));
  const again = [];
  for (const [at, display] of walls.entries()) again.push(await seriesEdit(`Lesson ${at}`, display));

  const [signedIn, reply, ...atWalls] = await Promise.all([signIn(password), change(here), ...edits.map((edit) => edit(newPassword))]);
  assert.equal(signedIn.status, 303);
  const now = await changed(reply, here);
  // All four were checked, against the new password: the first is stored and the others find the series changed.
  assert.deepEqual(atWalls.map(({ status }) => status), [303, 409, 409, 409]);

  const [, ...after] = await Promise.all([signIn(newPassword), ...again.map((edit) => edit(password)), change(now, { current: newPassword, next: password })]);
  assert.equal(after.at(-1)?.status, 303, "a change behind four wall displays");
});

test("a change that waits is refused unchecked, and changes nothing, when its session signs out, when its browser's refusal period begins and when writes are paused meanwhile", async (t) => {
  const { browser, change, post, signIn, seriesEdit, assertErrorAt, assertInForce, directory } = await passwordHousehold(t);
  const recognized = (cookies: string) => cookieNamed(cookies, browserCookie);
  /** Posts a change that waits behind a wall display's check, and does something while it waits. */
  async function whileWaiting(here: string, renamed: string, task: () => unknown) {
    const edit = await seriesEdit(renamed);
    const [running, reply] = [edit(password), change(here)];
    // Told once the turn is taken; the change was posted before, so it waits by then.
    assert.equal((await signIn(password)).status, 429);
    await task();
    assert.equal((await running).status, 303);
    return reply;
  }
  const signedOut = await browser();
  assert.equal((await whileWaiting(signedOut, "Lesson 1", () => post("/sign-out", {}, signedOut))).status, 403);

  const guessing = await browser();
  for (let count = 1; count <= 4; count++) assert.equal((await signIn("", recognized(guessing))).status, 401);
  const refused = await whileWaiting(guessing, "Lesson 2", () => signIn("", recognized(guessing)));
  assert.equal(refused.headers.get("retry-after"), "60");
  await assertErrorAt(refused, "currentPassword", 429, /Too many wrong passwords were entered in this browser\./);

  const paused = await whileWaiting(await browser(), "Lesson 3", () =>
    writeFileSync(join(directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 })).catch((error) => error);
  rmSync(join(directory, updateHoldFile), { force: true });
  assert.ok(paused instanceof Response && paused.status === 503, String(paused));

  await assertInForce(password, newPassword);
});

test("of two changes posted at once from two browsers the first is made, and the second finds its session ended when its turn comes, also when it was typed with the new password", async (t) => {
  const { browser, change, changed, assertInForce } = await passwordHousehold(t);
  const otherPassword = "velvet anchor maple stone";
  let [current, next] = [password, newPassword];
  for (const typed of ["the password in force", "the one the first change sets"]) {
    const [here, other] = [await browser(current), await browser(current)];

    const [first, second] = await Promise.all([
      change(here, { current, next }), change(other, { current: typed === "the password in force" ? current : next, next: otherPassword }),
    ]);

    await changed(first, here);
    assert.equal(second.status, 403, typed);
    assert.deepEqual(second.headers.getSetCookie(), [], typed);
    await assertInForce(next, otherPassword);
    [current, next] = [next, current];
  }
});

test("a double press makes one change, and either answer alone leads to administration, which says that the password was changed, in the browser's one new session", async (t) => {
  const { browser, change, changed, send, assertInForce } = await passwordHousehold(t);
  const [here, other] = [await browser(), await browser()];

  // The browser gives up the first request as it sends the second, so either answer may be the one it never gets.
  const presses = await Promise.all([change(here), change(here), change(here)]);

  const held = [];
  for (const reply of presses) {
    assert.equal(reply.headers.getSetCookie().length, 1);
    held.push(await changed(reply, here));
  }
  assert.equal(new Set(held).size, 1, "one session");
  assert.match(await (await send("/admin?password=changed", held[0])).text(), changedNotice);
  for (const cookies of [here, other]) assert.equal((await send("/admin", cookies)).headers.get("location"), "/sign-in");
  await assertInForce(newPassword, password);
});

test("a double press with a wrong current password is counted once, and both answers say so", async (t) => {
  const { browser, change, changed, assertErrorAt } = await passwordHousehold(t);
  const here = await browser();
  for (let count = 1; count <= 3; count++) assert.equal((await change(here, { current: wrongPassword })).status, 401);

  for (const reply of await Promise.all([change(here, { current: wrongPassword }), change(here, { current: wrongPassword })])) {
    await assertErrorAt(reply, "currentPassword", 401, /The current password is incorrect\./);
  }

  await changed(await change(here), here);
});

test("a press that comes once the change is made, and its answer lost, lands on the sign-in page, which says to use the new password, and is answered as anybody without a session is", async (t) => {
  const { browser, change, assertInForce, directory } = await passwordHousehold(t);
  const here = await browser();
  const stranger = await (await change("")).text();
  assert.equal((await change(here)).status, 303);
  const stored = storedPassword(directory);

  const late = await change(here);

  assert.equal(late.status, 403);
  assert.deepEqual(late.headers.getSetCookie(), []);
  const page = await late.text();
  assert.match(page, askedToSignIn);
  assert.equal(page, stranger);
  assert.equal(await (await change("")).text(), stranger, "the same after a change as before it");
  assert.deepEqual(storedPassword(directory), stored);
  await assertInForce(newPassword, password);
});

test("a double press that waits its turn waits as one change, and leaves the other place to wait free", async (t) => {
  const { browser, change, changed, seriesEdit, assertInForce } = await passwordHousehold(t);
  const [here, other] = [await browser(), await browser()];
  const edit = await seriesEdit();

  const [edited, first, second, elsewhere] = await Promise.all([edit(password), change(here), change(here), change(other)]);

  assert.equal(edited.status, 303);
  assert.equal(await changed(first, here), await changed(second, here));
  // It had a place, and found its session ended when its turn came.
  assert.equal(elsewhere.status, 403);
  await assertInForce(newPassword, password);
});

test("a press sent with the first answer's cookie, while the browser still shows the form, is told that the password was changed, and stores and counts nothing", async (t) => {
  const { browser, change, changed, signIn, directory } = await passwordHousehold(t);
  const here = await browser();
  const now = await changed(await change(here), here);
  const stored = storedPassword(directory);

  for (let press = 1; press <= 5; press++) assert.equal(await changed(await change(now), now), now);

  assert.deepEqual(storedPassword(directory), stored);
  assert.equal((await signIn(newPassword, now)).status, 303, "no refusal period began");
});

test("a repeat of a change is known only by everything typed: a guess at either password in the session the change opened is checked and counted, and after five even the repeat is refused", async (t) => {
  const { browser, change, changed, directory } = await passwordHousehold(t);
  const here = await browser();
  const now = await changed(await change(here), here);
  const stored = storedPassword(directory);

  const guesses = [{ next: password }, { next: newPassword + "s" }, { current: wrongPassword }, { current: wrongPassword }, { next: wrongPassword }];
  for (const guess of guesses) assert.equal((await change(now, guess)).status, 401);
  assert.equal((await change(now)).status, 429);
  assert.deepEqual(storedPassword(directory), stored);
});

test("a repeat of a running change is joined only from the browser it came from: the same wrong password from one that copied the session is counted there too", async (t) => {
  const { browser, change, signIn } = await passwordHousehold(t);
  const here = await browser();
  const copied = cookieNamed(here, sessionCookie);
  for (let count = 1; count <= 4; count++) assert.equal((await signIn("")).status, 401);

  const wrong = { current: wrongPassword };
  assert.deepEqual((await Promise.all([change(here, wrong), change(copied, wrong)])).map(({ status }) => status), [401, 401]);

  assert.equal((await signIn(password)).status, 429, "the count of browsers that are not recognized");
});

test("of two changes posted at once the second is made when the first had a wrong current password", async (t) => {
  const { browser, change, changed, assertInForce } = await passwordHousehold(t);
  const [here, other] = [await browser(), await browser()];

  const [first, second] = await Promise.all([change(here, { current: wrongPassword }), change(other)]);

  assert.equal(first.status, 401);
  await changed(second, other);
  await assertInForce(newPassword, password);
});

test("the current password typed again as the new one is accepted, stored with a new salt, and signs out every other browser", async (t) => {
  const { browser, change, changed, send, signIn, directory } = await passwordHousehold(t);
  const [here, other] = [await browser(), await browser()];
  const before = storedPassword(directory);

  const now = await changed(await change(here, { next: password }), here);

  assert.notEqual(storedPassword(directory).salt, before.salt);
  for (const cookies of [here, other]) assert.equal((await send("/admin", cookies)).headers.get("location"), "/sign-in");
  assert.equal((await send("/admin", now)).status, 200);
  assert.equal((await signIn(password)).status, 303);
});

test("a sign-in with the old password that is being checked when a change arrives opens a session that the change then ends", async (t) => {
  const { browser, change, changed, signIn, send } = await passwordHousehold(t);
  const here = await browser();

  const [signedIn, reply] = await Promise.all([signIn(password), change(here)]);

  assert.equal(signedIn.status, 303);
  await changed(reply, here);
  assert.equal((await send("/admin", cookiesAfter(signedIn))).headers.get("location"), "/sign-in");
});

test("a change whose session signs out while its password is being checked is refused and changes nothing", async (t) => {
  const { browser, changeBeingChecked, post, assertInForce } = await passwordHousehold(t);
  const here = await browser();
  const posted = await changeBeingChecked(here);

  assert.equal((await post("/sign-out", {}, here)).status, 303);

  const reply = await posted.reply;
  assert.equal(reply.status, 403);
  assert.deepEqual(reply.headers.getSetCookie(), []);
  await assertInForce(password, newPassword);
});

test("when the household database cannot store the new password, the old one stays in force and every session goes on", async (t) => {
  const { browser, change, changed, send, assertInForce, directory } = await passwordHousehold(t);
  const [here, other] = [await browser(), await browser()];
  const database = new DatabaseSync(join(directory, "household.sqlite3"));
  t.after(() => database.close());
  database.exec("CREATE TRIGGER refused BEFORE UPDATE ON household BEGIN SELECT RAISE(ABORT, 'refused'); END");

  await assert.rejects(change(here));

  for (const cookies of [here, other]) assert.equal((await send("/admin", cookies)).status, 200);
  await assertInForce(password, newPassword);
  database.exec("DROP TRIGGER refused");
  // The turn was passed on.
  await changed(await change(here), here);
});

test("when the store says that it stored no new password, the change is answered with an error, the old password stays in force and every session goes on", async (t) => {
  const { browser, change, send, assertInForce, directory } = await passwordHousehold(t);
  const [here, other] = [await browser(), await browser()];
  const before = storedPassword(directory);
  // The database stands in for a store that has nothing to change: it skips the update, and says that no row changed.
  const database = new DatabaseSync(join(directory, "household.sqlite3"));
  t.after(() => database.close());
  database.exec("CREATE TRIGGER skipped BEFORE UPDATE ON household BEGIN SELECT RAISE(IGNORE); END");

  const reply = await change(here);

  assert.equal(reply.status, 500);
  assert.match(await reply.text(), /<p class="error" role="alert" id="page-error">The password could not be stored\. It was not changed\.<\/p>/);
  assert.deepEqual(storedPassword(directory), before);
  for (const cookies of [here, other]) assert.equal((await send("/admin", cookies)).status, 200);
  await assertInForce(password, newPassword);
});

test("after a change and a server restart the new password signs in, the old one does not, and no session from before opens administration", async (t) => {
  const { browser, change, changed, send, restart, assertInForce } = await passwordHousehold(t);
  const here = await browser();
  const now = await changed(await change(here), here);

  restart();

  await assertInForce(newPassword, password);
  for (const cookies of [here, now]) assert.equal((await send("/admin", cookies)).headers.get("location"), "/sign-in");
});

test("a household restored from an archive made before the change signs in with the old password, and one restored from an archive made after it with the new one, also after a restart", async (t) => {
  const household = await passwordHousehold(t);
  const { browser, change, changed, post, pass, directory } = household;
  let here = await browser();
  const recoveryKey = await setUpBackups({ ...household, close() {}, signIn: async () => here });
  const backUp = async () => {
    const before = destinationFiles(directory);
    assert.equal((await post("/admin/backups", {}, here)).status, 303);
    const [name] = destinationFiles(directory).filter((archive) => !before.includes(archive));
    assert.ok(name, "Expected a new archive");
    return join(destination(directory), name);
  };
  const madeBefore = await backUp();
  here = await changed(await change(here), here);
  pass(minute);
  const madeAfter = await backUp();

  for (const [archive, inForce, refused] of [[madeBefore, password, newPassword], [madeAfter, newPassword, password]]) {
    const restored = privateDataDirectory(t);
    const { status, output } = await runCommand(["restore", archive], {
      input: Readable.from([recoveryKey + "\n"]), environment: { OPENSKYFRAME_DATA_DIR: restored },
    });
    assert.equal(status, 0, output);
    for (const start of ["the first start", "a restart"]) {
      const app = openAdministration({ directory: restored, origin, passwordCost: 1024 });
      try {
        const signIn = async (typed: string) => (await app.handle(new Request(origin + "/sign-in", {
          method: "POST", headers: { Origin: origin }, body: new URLSearchParams({ password: typed }),
        }))).status;
        assert.deepEqual([await signIn(refused), await signIn(inForce)], [401, 303], start);
      } finally {
        app.close();
      }
    }
  }
});

test("no password and no hash appears in an answer, in an address, in the operational log or in the diagnostics report after a refused and after a successful change", async (t) => {
  const { browser, change, changed, send, seriesEdit, lines, directory, pass } = await passwordHousehold(t, waitLimitThatPassesAtOnce().timer);
  const here = await browser();
  const before = storedPassword(directory);
  const short = "fourteen chars";
  const again = "saddle pepper window noon";
  const edit = await seriesEdit();
  const [, busy] = await Promise.all([edit(password), change(here)]);
  const replies = [
    busy, await change(here, { next: short }), await change(here, { again }),
    await change(here, { current: wrongPassword }),
  ];
  assert.deepEqual(replies.map(({ status }) => status), [429, 400, 400, 401]);
  for (let count = 2; count <= 5; count++) await change(here, { current: wrongPassword });
  replies.push(await change(here), await send("/admin/diagnostics/report", here));
  assert.equal(replies[4].status, 429);
  pass(minute);
  const reply = await change(here);
  const now = await changed(reply, here);
  replies.push(reply, await send(reply.headers.get("location") ?? "", now), await send("/admin/diagnostics/report", now), await send("/admin/diagnostics", now));
  const after = storedPassword(directory);

  const answered = await Promise.all(replies.map(async (each) => `${each.status} ${JSON.stringify([...each.headers])} ${await each.text()}`));
  assert.ok(lines.length > 0);
  const secrets = [password, newPassword, wrongPassword, short, again].flatMap((secret) =>
    [secret, encodeURIComponent(secret), secret.replaceAll(" ", "+")]).concat(before.hash, before.salt, after.hash, after.salt);
  for (const said of [...answered, ...lines]) {
    for (const secret of secrets) assert.ok(!said.includes(secret), `Expected no secret in ${said.slice(0, 200)}`);
  }
});

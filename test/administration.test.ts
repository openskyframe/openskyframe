import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { withoutCalendarBehind } from "./panel-markup.ts";
import { openAdministration } from "../src/administration.ts";
import { wallHooks } from "../src/browser/wall-markup.ts";

const origin = "https://192.168.50.20:8443";
const password = "window garden night lamp";

function form(path: string, fields: Record<string, string>, formOrigin = origin, cookie = "") {
  return new Request(origin + path, {
    method: "POST",
    headers: { Origin: formOrigin, Cookie: cookie },
    body: new URLSearchParams(fields),
  });
}

function householdFixture(t: TestContext, now?: () => number) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  let app = openAdministration({ directory, origin, now });
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    get app() { return app; },
    directory,
    restart() {
      app.close();
      app = openAdministration({ directory, origin, now });
      return app;
    },
  };
}

test("the first-run form asks for the installer code without revealing it", async (t) => {
  const { app } = householdFixture(t);
  const response = await app.handle(new Request(origin + "/setup"));
  const page = await response.text();

  assert.equal(response.status, 200);
  assert.match(page, /Claim this installation/);
  assert.match(page, /name="setupCode"/);
  assert.ok(app.setupCode);
  assert.ok(!page.includes(app.setupCode));
});

test("a connect request sent from a page of another origin is refused and asks for no pairing code, the packaged client's setup screen included", async (t) => {
  const { app } = householdFixture(t);
  await app.handle(form("/setup", { setupCode: app.setupCode ?? "", password, timezone: "UTC" }));
  const fields = { serverUrl: origin };

  for (const otherOrigin of ["http://127.0.0.1:47380", "https://another.example", "null"]) {
    const refused = await app.handle(form("/wall/connect", fields, otherOrigin));
    assert.equal(refused.status, 403, otherOrigin);
    assert.equal(refused.headers.get("set-cookie"), null, otherOrigin);
  }
  const withoutOrigin = await app.handle(new Request(origin + "/wall/connect", { method: "POST", body: new URLSearchParams(fields) }));
  assert.equal(withoutOrigin.status, 403);
  assert.equal(withoutOrigin.headers.get("set-cookie"), null);
  // The same request from the server's own page is answered with a pairing code.
  const accepted = await app.handle(form("/wall/connect", fields));
  assert.equal(accepted.status, 303);
  assert.match(accepted.headers.get("set-cookie") ?? "", /HttpOnly/);
});

test("only a signed-in administrator can pair a wall display, and its access survives a server restart", async (t) => {
  const fixture = householdFixture(t);
  let { app } = fixture;
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, cookie = "") => app.handle(form(path, fields, origin, cookie));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const signIn = () => post("/sign-in", { password });
  let admin = (await signIn()).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin);

  assert.equal((await send("/wall/calendar")).status, 403);
  assert.equal((await send("/wall/calendar", admin)).status, 403);
  assert.equal((await post("/wall/connect", { serverUrl: "https://another.example" })).status, 400);
  const connect = await post("/wall/connect", { serverUrl: origin + "/" });
  const wallCookie = connect.headers.get("set-cookie") ?? "";
  assert.match(wallCookie, /Secure/);
  assert.match(wallCookie, /HttpOnly/);
  assert.match(wallCookie, /Max-Age=[1-9]/);
  const wall = wallCookie.split(";")[0];
  const waiting = await (await send("/wall", wall)).text();
  const code = waiting.match(/<code[^>]*>([A-F0-9-]+)<\/code>/)?.[1];
  assert.ok(code);
  assert.equal((await send("/wall/calendar", wall)).status, 403);
  assert.equal((await send("/wall/pairing-status", wall)).status, 204);
  assert.equal((await post("/admin/displays", { code }, wall)).status, 403);
  assert.equal((await post("/admin/displays", { code }, admin)).status, 303);
  assert.equal((await post("/admin/displays", { code }, admin)).status, 400);
  assert.equal((await send("/wall/pairing-status", wall)).status, 200);
  assert.equal((await send("/wall", wall)).headers.get("location"), "/wall/calendar");
  assert.equal((await send("/admin", wall)).headers.get("location"), "/sign-in");
  assert.match(await (await send("/wall/calendar", wall)).text(), /No events this month/);

  app = fixture.restart();
  assert.equal((await send("/wall/calendar", wall)).status, 200);
  assert.equal((await send("/", wall)).headers.get("location"), "/wall/calendar");
  admin = (await signIn()).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin);
  const management = await (await send("/admin", admin)).text();
  const displayId = management.match(/name="displayId" value="(\d+)"/)?.[1];
  assert.ok(displayId);
  assert.equal((await post("/admin/displays/revoke", { displayId }, wall)).status, 403);
  assert.equal((await post("/admin/displays/revoke", { displayId }, admin)).status, 303);
  const revokedCalendar = await send("/wall/calendar", wall);
  assert.equal(revokedCalendar.status, 303);
  assert.equal(revokedCalendar.headers.get("location"), "/wall");
  assert.equal((await send("/", wall)).headers.get("location"), "/wall");
  assert.equal((await send("/wall/snapshot", wall)).status, 403);
  assert.equal((await send("/wall/pairing-status", wall)).status, 410);
  assert.match(await (await send("/wall", wall)).text(), /Server URL/);
});

test("only a signed-in administrator can save calendar visibility and wall editing permission", async (t) => {
  const fixture = householdFixture(t);
  let { app } = fixture;
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, cookie = "", formOrigin = origin) =>
    app.handle(form(path, fields, formOrigin, cookie));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const signIn = async () => {
    const cookie = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    return cookie;
  };
  let admin = await signIn();
  assert.equal((await post("/admin/calendar", { visibility: "busy-only", wallEditing: "on" })).status, 403);
  assert.equal((await post("/admin/calendar", { visibility: "busy-only", wallEditing: "on" }, admin, "https://other.example")).status, 403);
  assert.equal((await post("/admin/calendar", { visibility: "busy-only", wallEditing: "on" }, admin)).status, 303);
  assert.equal((await post("/admin/calendar", { visibility: "unknown" }, admin)).status, 400);

  app = fixture.restart();
  assert.equal((await post("/admin/calendar", { visibility: "hidden" }, admin)).status, 403);
  admin = await signIn();
  const settings = await (await send("/admin", admin)).text();
  assert.match(settings, /value="busy-only" selected/);
  assert.match(settings, /name="wallEditing" checked/);
});

test("busy-only wall reads include both endpoint dates for events across midnight", async (t) => {
  const { app, directory } = householdFixture(t);
  const send = (path: string, cookie: string) => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, cookie = "") => app.handle(form(path, fields, origin, cookie));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
  const wall = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin);
  assert.ok(wall);
  const waiting = await (await send("/wall", wall)).text();
  const code = waiting.match(/<code>([A-F0-9-]+)<\/code>/)?.[1];
  assert.ok(code);
  assert.equal((await post("/admin/displays", { code }, admin)).status, 303);

  const database = new DatabaseSync(join(directory, "household.sqlite3"));
  try {
    database.exec(`
      INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location)
      VALUES ('private-id', 'timed', '2027-05-15T04:00:00.000Z', '2027-05-16T06:00:00.000Z',
              'Private event', 'Private notes', 'Private place'),
             ('bad-id', 'timed', 'a', 'b', 'Malformed event', '', '');
    `);
  } finally {
    database.close();
  }

  const snapshotPath = "/wall/snapshot?month=2027-05";
  assert.equal((await send(snapshotPath, admin)).status, 403);
  assert.equal((await send(snapshotPath, "")).status, 403);

  await post("/admin/calendar", { visibility: "busy-only", wallEditing: "on" }, admin);
  const response = await send("/wall/calendar?month=2027-05", wall);
  const busy = await response.text();
  assert.match(busy, /Calendar read-only/);
  // The month view's one layout check: an entry sits in its day's cell, one line of its start and "Busy" (#134).
  // Which dates and clock times an occurrence has is asserted as table rows in test/event-timing.test.ts.
  assert.match(busy, new RegExp([
    'datetime="2027-05-14">14</time></a>', '<ul class="events"><li data-more-on-date hidden="">(?:(?!</li>)[\\s\\S])*</li><li><strong><span class="event-title">Busy</span></strong><span class="event-timing">',
    '<time datetime="2027-05-15T04:00:00\\.000Z">May 14, 11:00\\sPM</time></span></li>',
  ].join("\\s*")));
  // Its card in the agenda carries its start and its end.
  const agenda = await (await send("/wall/calendar?view=agenda&date=2027-05-14", wall)).text();
  assert.match(agenda, new RegExp([
    '<span class="event-title">Busy</span></strong><div class="event-timing">',
    '<time datetime="2027-05-15T04:00:00\\.000Z">May 14, 11:00\\sPM</time>', '<span aria-hidden="true">–</span>',
    '<time datetime="2027-05-16T06:00:00\\.000Z">May 16, 1:00\\sAM</time>',
  ].join("\\s*")));
  assert.doesNotMatch(busy, /private-id|Private event|Private notes|Private place|Malformed event|datetime="a"/);

  const snapshotResponse = await send(snapshotPath, wall);
  assert.equal(snapshotResponse.status, 200);
  assert.equal(snapshotResponse.headers.get("cache-control"), "no-store");
  const snapshot = await snapshotResponse.json();
  assert.equal(snapshot.expiresAt - snapshot.refreshedAt, 24 * 60 * 60 * 1000);
  assert.match(snapshot.calendarHtml, /Busy/);
  assert.match(snapshot.calendarHtml, /2027-05-15T04:00:00.000Z/);
  assert.doesNotMatch(snapshot.calendarHtml, /private-id|Private event|Private notes|Private place|Add event/);

  await post("/admin/calendar", { visibility: "hidden", wallEditing: "on" }, admin);
  const hidden = await (await send("/wall/calendar?month=2027-05", wall)).text();
  assert.match(hidden, /Calendar read-only/);
  assert.doesNotMatch(hidden, /Busy|Private event|2027-05-15T04:00:00.000Z/);

  const concealed = await (await send(snapshotPath, wall)).json();
  assert.doesNotMatch(concealed.calendarHtml, /Busy|Private event|2027-05-15T04:00:00.000Z/);

  await post("/admin/calendar", { visibility: "public", wallEditing: "on" }, admin);
  const full = await (await send("/wall/calendar?month=2027-05", wall)).text();
  assert.match(full, /Calendar editing permitted/);
  assert.match(full, /Private event/);
  // The month leaves an entry's notes and location to its details (#134).
  assert.doesNotMatch(full, /Private notes|Private place|Malformed event/);
});

test("a paired wall can save a native event exactly once while both permissions are granted", async (t) => {
  const fixture = householdFixture(t);
  let { app } = fixture;
  const send = (path: string, cookie: string) => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, cookie = "", formOrigin = origin) =>
    app.handle(form(path, fields, formOrigin, cookie));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
  const wall = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin);
  assert.ok(wall);
  const waiting = await (await send("/wall", wall)).text();
  const code = waiting.match(/<code>([A-F0-9-]+)<\/code>/)?.[1];
  assert.ok(code);
  assert.equal((await post("/admin/displays", { code }, admin)).status, 303);

  const event = {
    requestId: "0ab4a840-193a-4a96-b24a-6b861207cd20",
    title: "Family picnic", kind: "all-day", date: "2027-05-14", month: "2027-05",
  };
  assert.equal((await post("/wall/events", event, wall)).status, 403);
  for (const visibility of ["busy-only", "hidden"]) {
    assert.equal((await post("/admin/calendar", { visibility, wallEditing: "on" }, admin)).status, 303);
    assert.equal((await post("/wall/events", event, wall)).status, 403);
  }
  assert.equal((await post("/admin/calendar", { visibility: "public", wallEditing: "on" }, admin)).status, 303);
  assert.equal((await post("/wall/events", event, admin)).status, 403);
  assert.equal((await post("/wall/events", event, wall, "https://other.example")).status, 403);

  // Which dates and clock times are refused, and with which message, is asserted as table rows in
  // test/event-timing.test.ts. One refusal of timing is posted here, to show that it reaches the add form.
  for (const [fields, error] of [
    [{ title: "Family\0picnic" }, /Remove null characters/],
    [{ kind: "timed", month: "2027-03", startsAt: "2027-03-14T02:30", endsAt: "2027-03-14T03:30" },
      /<p class="error" role="alert" id="page-error">Choose a valid start and end in the selected timezone\.<\/p>/],
  ] as const) {
    const refused = await post("/wall/events", { ...event, ...fields }, wall);
    assert.equal(refused.status, 400);
    const invalid = await refused.text();
    assert.match(invalid, error);
    assert.doesNotMatch(invalid, /Event saved/);
  }
  assert.doesNotMatch(await (await send("/wall/calendar?month=2027-03", wall)).text(), /Family picnic/);

  const before = await (await send("/wall/calendar?month=2027-05", wall)).text();
  assert.doesNotMatch(before, /Family picnic|Event saved/);
  const saved = await post("/wall/events", event, wall);
  assert.equal(saved.status, 303);
  const location = saved.headers.get("location");
  assert.ok(location);
  assert.match(await (await send(location, wall)).text(), /Event saved/);
  assert.doesNotMatch(await (await send(location, wall)).text(), /Event saved/);
  assert.equal((await post("/wall/events", event, wall)).status, 303);
  assert.equal((await post("/wall/events", { ...event, title: "Different event" }, wall)).status, 409);

  app = fixture.restart();
  const month = await (await send("/wall/calendar?month=2027-05", wall)).text();
  assert.equal(month.match(/>Family picnic</g)?.length, 1);
  assert.doesNotMatch(month, /Different event|Event saved/);
});

test("a pairing code expires and the month view follows the household date across a year boundary", async (t) => {
  const { app } = householdFixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-01-01T03:00:00Z") });
  const post = (path: string, fields: Record<string, string>, cookie = "") => app.handle(form(path, fields, origin, cookie));
  const send = async (path: string, cookie: string) => {
    const response = await app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
    return response.text();
  };
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin);

  async function startPairing() {
    const response = await post("/wall/connect", { serverUrl: origin });
    const cookie = response.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    const code = (await send("/wall", cookie)).match(/<code[^>]*>([A-F0-9-]+)<\/code>/)?.[1];
    assert.ok(code);
    return { cookie, code };
  }

  const expired = await startPairing();
  t.mock.timers.tick(5 * 60 * 1000);
  assert.equal((await post("/admin/displays", { code: expired.code }, admin)).status, 400);
  assert.match(await send("/wall", expired.cookie), /Show a new code/);
  const { code, cookie } = await startPairing();
  assert.equal((await post("/admin/displays", { code }, admin)).status, 303);

  const december = await send("/wall/calendar", cookie);
  assert.match(december, /<h1 aria-label="December 2025"/);
  assert.match(december, /aria-current="date"[^>]*datetime="2025-12-31"/);
  assert.match(december, /href="\/wall\/calendar\?month=2026-01"[^>]*><span class="visually-hidden">Next month<\/span>/);
  const january = await send("/wall/calendar?month=2026-01", cookie);
  assert.match(january, /<h1 aria-label="January 2026"/);
  assert.match(january, /href="\/wall\/calendar\?month=2025-12"[^>]*><span class="visually-hidden">Previous month<\/span>/);
  assert.match(january, /href="\/wall\/calendar"[^>]*>Today/);
});

test("only the installer code can claim the installation once", async (t) => {
  const { app } = householdFixture(t);
  const fields = { password, timezone: "America/Chicago" };
  assert.equal((await app.handle(form("/setup", fields))).status, 400);
  assert.equal((await app.handle(form("/setup", { ...fields, setupCode: "wrong" }))).status, 400);

  const claim = form("/setup", { ...fields, setupCode: app.setupCode ?? "" });
  assert.equal((await app.handle(claim.clone())).headers.get("location"), "/sign-in");
  assert.equal((await app.handle(claim)).status, 409);
  assert.equal((await app.handle(new Request(origin + "/setup"))).headers.get("location"), "/sign-in");
});

test("the installer claim accepts same-origin browser forms only", async (t) => {
  const { app } = householdFixture(t);
  const fields = { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" };
  assert.equal((await app.handle(form("/setup", fields, "https://different.example"))).status, 403);
  const plain = new Request(origin + "/setup", {
    method: "POST", headers: { Origin: origin }, body: new URLSearchParams(fields).toString(),
  });
  assert.equal((await app.handle(plain)).status, 415);
  assert.equal((await app.handle(new Request(origin + "/setup"))).status, 200);
});

test("the administrator signs in with the saved password after the server restarts", async (t) => {
  const fixture = householdFixture(t);
  let { app } = fixture;
  const setupCode = app.setupCode ?? "";
  const claim = await app.handle(form("/setup", { setupCode, password, timezone: "America/Chicago" }));
  assert.equal(claim.status, 303);

  app = fixture.restart();
  assert.equal(app.setupCode, undefined);
  assert.equal((await app.handle(new Request(origin + "/admin"))).headers.get("location"), "/sign-in");
  assert.equal((await app.handle(form("/sign-in", { password: "a different long password" }))).status, 401);

  const signIn = await app.handle(form("/sign-in", { password }));
  assert.equal(signIn.headers.get("location"), "/admin");
  const sessionCookie = signIn.headers.get("set-cookie") ?? "";
  assert.match(sessionCookie, /\bSecure\b/);
  assert.match(sessionCookie, /\bHttpOnly\b/);
  const cookie = sessionCookie.split(";")[0];
  const workspace = () => app.handle(new Request(origin + "/admin", { headers: { cookie } }));
  assert.match(await (await workspace()).text(), /America\/Chicago/);

  const signOut = await app.handle(new Request(origin + "/sign-out", {
    method: "POST", headers: { Origin: origin, cookie },
  }));
  assert.equal(signOut.headers.get("location"), "/sign-in");
  assert.equal((await workspace()).headers.get("location"), "/sign-in");
});

/**
 * A household with one event, whose date is always January 14, 2027: months before the events of these tests, so that the
 * widgets beside a calendar view never show one that the view does not, or one that it shows too (#567).
 */
async function nativeEventFixture(t: TestContext) {
  const fixture = householdFixture(t, () => Date.parse("2027-01-14T18:00:00Z"));
  const send = (path: string, cookie = "") =>
    fixture.app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, cookie = "", formOrigin = origin) =>
    fixture.app.handle(form(path, fields, formOrigin, cookie));
  await post("/setup", { setupCode: fixture.app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin);
  async function pairWall() {
    const wall = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0];
    assert.ok(wall);
    const code = (await (await send("/wall", wall)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1];
    assert.ok(code);
    assert.equal((await post("/admin/displays", { code }, admin)).status, 303);
    return wall;
  }
  const wall = await pairWall();
  const setAccess = async (visibility: string, wallEditing: boolean) => {
    assert.equal((await post("/admin/calendar", { visibility, ...(wallEditing ? { wallEditing: "on" } : {}) }, admin)).status, 303);
  };
  await setAccess("public", true);
  const original = {
    requestId: "a84ad401-58aa-41b4-9834-df55a84ca64e",
    title: "Family picnic",
    notes: "Bring a blanket",
    kind: "all-day",
    date: "2027-05-14",
    month: "2027-05",
  };
  const saved = await post("/wall/events", original, wall);
  assert.equal(saved.status, 303);
  return { ...fixture, send, post, admin, wall, pairWall, setAccess, original };
}

/** The address of the link whose text is `name`: an event's entry is found by its title, without the day it is on. */
function linkTo(page: string, name: string) {
  const link = Array.from(page.matchAll(/<a[^>]+href="([^"]+)"[^>]*>(?:<span class="event-title">)?([^<]+)</g))
    .find((match) => match[2] === name)?.[1];
  assert.ok(link, `Expected a link to ${name}`);
  return link.replaceAll("&amp;", "&");
}

test("each day of an event across midnight names its details disclosure in the agenda after its own title, which says the day", async (t) => {
  const { send, post, wall } = await nativeEventFixture(t);
  assert.equal((await post("/wall/events", {
    requestId: "5d0c7f0e-6a55-4c1e-9d55-0a4a1c0e7b11", title: "Night shift", notes: "Bring a lamp", kind: "timed",
    timezone: "America/Chicago", startsAt: "2027-05-20T22:00", endsAt: "2027-05-21T02:00", month: "2027-05",
  }, wall)).status, 303);
  // The month leaves an entry's details to its event view, and the agenda shows them (#134).
  const month = await (await send("/wall/calendar?view=agenda&date=2027-05-14", wall)).text();
  // The picnic on May 14, and the night shift on May 20 and May 21: each entry's link, and its disclosure after it.
  const names = Array.from(month.matchAll(/<a href="\/wall\/events\/[^"]*"[^>]*aria-label="([^"]+)">[\s\S]*?<summary aria-label="([^"]+) Details">Details<\/summary>/g),
    ([, link, disclosure]) => {
      assert.equal(disclosure, link);
      return link.replace(/\s/g, " ");
    });
  assert.deepEqual(names, [
    "Family picnic, Friday, May 14", "Night shift, Thursday, May 20, starting May 20, 10:00 PM", "Night shift, Friday, May 21, starting May 20, 10:00 PM",
  ]);
});

test("a wall can inspect a native event when it has full-detail visibility", async (t) => {
  const { send, wall, setAccess } = await nativeEventFixture(t);
  await setAccess("public", false);
  const month = await (await send("/wall/calendar?month=2027-05", wall)).text();
  const eventPath = linkTo(month, "Family picnic");
  const details = await send(eventPath, wall);
  assert.equal(details.status, 200);
  const page = await details.text();
  assert.match(page, /Family picnic/);
  assert.match(page, /Bring a blanket/);
  assert.doesNotMatch(page, />Edit</);
  assert.equal((await send(eventPath)).status, 403);
  const publicSnapshot = await (await send("/wall/snapshot?month=2027-05", wall)).text();
  assert.match(publicSnapshot, /Family picnic/);
  assert.doesNotMatch(publicSnapshot, /\/wall\/events|a84ad401/);

  for (const visibility of ["busy-only", "hidden"]) {
    await setAccess(visibility, true);
    const denied = await send(eventPath, wall);
    assert.equal(denied.status, 403);
    assert.doesNotMatch(await denied.text(), /Family picnic|Bring a blanket/);
    const snapshot = await (await send("/wall/snapshot?month=2027-05", wall)).text();
    assert.doesNotMatch(snapshot, /Family picnic|Bring a blanket|a84ad401/);
  }
});

test("a saved all-day range is viewable and its edit form, which holds its first and last day, shortens it", async (t) => {
  const { send, post, wall, directory, original } = await nativeEventFixture(t);
  const database = new DatabaseSync(join(directory, "household.sqlite3"));
  try {
    database.prepare("UPDATE native_calendar_events SET ends_at = ? WHERE id = ?").run("2027-05-17", original.requestId);
  } finally {
    database.close();
  }
  const month = await (await send("/wall/calendar?month=2027-05", wall)).text();
  const details = linkTo(month, "Family picnic");
  const page = await (await send(details, wall)).text();
  // The event details' one layout check: the page carries the event's timing in words.
  assert.match(page, /<p>May 14.*16, 2027 · All day<\/p>/);
  const edit = linkTo(page, "Edit");
  const opened = await send(edit, wall);
  assert.equal(opened.status, 200);
  const form = await opened.text();
  assert.match(form, /name="date" required value="2027-05-14">/);
  assert.match(form, /name="lastDate" required value="2027-05-16">/);
  const { path, revision } = eventForm(form);
  assert.equal((await post(path, { ...original, revision, lastDate: "2027-05-15" }, wall)).status, 303);
  assert.match(await (await send(details, wall)).text(), /<p>May 14.*15, 2027 · All day<\/p>/);
});

function eventForm(page: string) {
  const path = page.match(/<form method="post" action="([^"]+)"/)?.[1];
  const revision = page.match(/<input type="hidden" name="revision" value="([^"]+)"/)?.[1];
  assert.ok(path);
  assert.ok(revision);
  return { path: path.replaceAll("&amp;", "&"), revision };
}

test("editing keeps the native event identity, rejects stale writes, and moves the event after a restart", async (t) => {
  const { send, post, wall, pairWall, setAccess, restart } = await nativeEventFixture(t);
  const otherWall = await pairWall();
  const may = "/wall/calendar?month=2027-05";
  const details = linkTo(await (await send(may, wall)).text(), "Family picnic");
  const edit = linkTo(await (await send(details, wall)).text(), "Edit");
  const first = await (await send(edit, wall)).text();
  assert.match(first, /value="Family picnic"/);
  const { path, revision } = eventForm(first);
  assert.equal(eventForm(await (await send(edit, otherWall)).text()).revision, revision);
  const valid = {
    revision, title: "Summer picnic", kind: "timed", startsAt: "2027-06-03T16:00",
    endsAt: "2027-06-03T17:00", timezone: "America/New_York", location: "Garden", notes: "Bring a picnic basket",
  };

  const invalid = await post(path, { ...valid, endsAt: "2027-06-03T15:00" }, wall);
  assert.equal(invalid.status, 400);
  const invalidPage = await invalid.text();
  assert.match(invalidPage, /The end must be after the start/);
  assert.match(invalidPage, /value="Summer picnic"/);
  assert.match(await (await send(details, wall)).text(), /Family picnic/);

  await setAccess("public", false);
  assert.equal((await post(path, valid, wall)).status, 403);
  await setAccess("busy-only", true);
  const denied = await post(path, valid, wall);
  assert.equal(denied.status, 403);
  assert.doesNotMatch(await denied.text(), /Summer picnic|Family picnic/);
  await setAccess("public", true);
  assert.equal((await post(path, valid, "", origin)).status, 403);
  assert.equal((await post(path, valid, wall, "https://another.example")).status, 403);

  const saved = await post(path, valid, wall);
  assert.equal(saved.status, 303);
  const afterSave = saved.headers.get("location");
  assert.ok(afterSave);
  assert.match(afterSave, /month=2027-06/);
  assert.match(await (await send(afterSave, wall)).text(), /Event saved/);
  assert.doesNotMatch(await (await send(may, wall)).text(), /Family picnic|Summer picnic/);

  const stale = await post(path, { ...valid, title: "My stale draft" }, otherWall);
  assert.equal(stale.status, 409);
  const conflict = await stale.text();
  assert.match(conflict, /Another wall display changed this event\. Review the current event before saving your changes\./);
  assert.match(conflict, /Summer picnic/);
  assert.match(conflict, /value="My stale draft"/);
  assert.notEqual(eventForm(conflict).revision, revision);

  restart();
  const june = await (await send("/wall/calendar?month=2027-06", wall)).text();
  assert.equal(june.match(/>Summer picnic</g)?.length, 1);
  assert.doesNotMatch(june, /My stale draft/);
  const revisedDetails = await (await send(details, wall)).text();
  assert.match(revisedDetails, /Summer picnic/);
  assert.match(revisedDetails, /Bring a picnic basket/);
  const reopened = await (await send(edit, wall)).text();
  // The edit form's one layout check: the saved start fills its field in the event timezone, which is selected.
  assert.match(reopened, /name="startsAt" required value="2027-06-03T16:00"/);
  assert.match(reopened, /<option selected>America\/New_York<\/option>/);
});

test("deleting requires current wall permission and a current confirmation and survives restart", async (t) => {
  const { send, post, wall, admin, pairWall, setAccess, restart, original } = await nativeEventFixture(t);
  const otherWall = await pairWall();
  const month = "/wall/calendar?month=2027-05";
  const details = linkTo(await (await send(month, wall)).text(), "Family picnic");
  const page = await (await send(details, wall)).text();
  const deletePath = linkTo(page, "Delete");
  const confirm = await (await send(deletePath, wall)).text();
  assert.match(confirm, /Family picnic/);
  assert.match(confirm, /Native calendar/);
  assert.match(confirm, /only this event/);
  assert.match(await (await send(linkTo(confirm, "Cancel"), wall)).text(), /Family picnic/);
  const { path, revision } = eventForm(confirm);

  await setAccess("public", false);
  assert.equal((await post(path, { revision }, wall)).status, 403);
  assert.doesNotMatch(await (await send(details, wall)).text(), />Delete</);
  await setAccess("hidden", true);
  const hidden = await post(path, { revision }, wall);
  assert.equal(hidden.status, 403);
  assert.doesNotMatch(await hidden.text(), /Family picnic/);
  await setAccess("public", true);

  const edit = eventForm(await (await send(linkTo(page, "Edit"), otherWall)).text());
  assert.equal((await post(edit.path, { ...original, title: "Updated picnic", revision: edit.revision }, otherWall)).status, 303);
  const stale = await post(path, { revision }, wall);
  assert.equal(stale.status, 409);
  const reviewed = await stale.text();
  assert.match(reviewed, /Another wall display changed this event\. Review the current event before confirming deletion\./);
  assert.match(reviewed, /Updated picnic/);
  const current = eventForm(reviewed);
  assert.notEqual(current.revision, revision);

  assert.equal((await post("/admin/displays/revoke", { displayId: "2" }, admin)).status, 303);
  assert.equal((await post(current.path, { revision: current.revision }, otherWall)).status, 403);
  const deleted = await post(current.path, { revision: current.revision }, wall);
  assert.equal(deleted.status, 303);
  const returned = deleted.headers.get("location");
  assert.ok(returned);
  assert.match(await (await send(returned, wall)).text(), /Event deleted/);
  assert.doesNotMatch(await (await send(returned, wall)).text(), /Event deleted/);
  assert.equal((await post(current.path, { revision: current.revision }, wall)).status, 404);

  restart();
  assert.equal((await post("/wall/events", original, wall)).status, 409);
  assert.doesNotMatch(await (await send(month, wall)).text(), /Updated picnic|Family picnic/);
  const removed = await send(details, wall);
  assert.equal(removed.status, 404);
  assert.match(await removed.text(), /Event no longer available/);
});

test("editing a timed event keeps a saved event timezone that the household timezone list does not offer", async (t) => {
  const { send, post, wall, directory, original } = await nativeEventFixture(t);
  const details = linkTo(await (await send("/wall/calendar?month=2027-05", wall)).text(), "Family picnic");
  const edit = linkTo(await (await send(details, wall)).text(), "Edit");
  const timed = {
    title: "Family picnic", kind: "timed", startsAt: "2027-05-14T16:00", endsAt: "2027-05-14T17:30",
    timezone: "America/Los_Angeles", location: "", notes: "Bring a blanket",
  };
  const allDay = eventForm(await (await send(edit, wall)).text());
  assert.equal((await post(allDay.path, { ...timed, revision: allDay.revision }, wall)).status, 303);
  // An event saved under a runtime that listed this name for the same zone.
  const database = new DatabaseSync(join(directory, "household.sqlite3"));
  try {
    database.prepare("UPDATE native_calendar_events SET timezone = ? WHERE id = ?").run("US/Pacific", original.requestId);
  } finally {
    database.close();
  }

  const opened = await (await send(edit, wall)).text();
  assert.match(opened, /<option selected>US\/Pacific<\/option>/);
  assert.equal(opened.match(/<option selected>/g)?.length, 1);

  const unchanged = { ...timed, timezone: "US/Pacific" };
  const retitled = await post(allDay.path, { ...unchanged, title: "Spring picnic", revision: eventForm(opened).revision }, wall);
  assert.equal(retitled.status, 303);
  const kept = await (await send(details, wall)).text();
  assert.match(kept, /Spring picnic/);
  assert.match(kept, /Event timezone: US\/Pacific/);

  const current = eventForm(await (await send(edit, wall)).text());
  const unlisted = await post(current.path, { ...unchanged, timezone: "US/Eastern", revision: current.revision }, wall);
  assert.equal(unlisted.status, 400);
  const rejected = await unlisted.text();
  assert.match(rejected, /Choose a valid event type and timezone\./);
  assert.match(rejected, /<option>US\/Pacific<\/option>/);
  assert.match(await (await send(details, wall)).text(), /Event timezone: US\/Pacific/);

  const moved = await post(current.path, { ...unchanged, timezone: "America/New_York", revision: current.revision }, wall);
  assert.equal(moved.status, 303);
  assert.match(await (await send(details, wall)).text(), /Event timezone: America\/New_York/);
  const reopened = await (await send(edit, wall)).text();
  assert.match(reopened, /<option selected>America\/New_York<\/option>/);
  assert.doesNotMatch(reopened, /US\/Pacific/);
});

test("a draft whose event timezone is no longer offered asks the household to choose one on the stale and invalid pages", async (t) => {
  const { send, post, wall, pairWall, directory, original } = await nativeEventFixture(t);
  const otherWall = await pairWall();
  const details = linkTo(await (await send("/wall/calendar?month=2027-05", wall)).text(), "Family picnic");
  const edit = linkTo(await (await send(details, wall)).text(), "Edit");
  const timed = {
    title: "Family picnic", kind: "timed", startsAt: "2027-05-14T16:00", endsAt: "2027-05-14T17:30",
    timezone: "America/Los_Angeles", location: "", notes: "Bring a blanket",
  };
  const allDay = eventForm(await (await send(edit, wall)).text());
  assert.equal((await post(allDay.path, { ...timed, revision: allDay.revision }, wall)).status, 303);
  // An event saved under a runtime that listed this name for the same zone.
  const database = new DatabaseSync(join(directory, "household.sqlite3"));
  try {
    database.prepare("UPDATE native_calendar_events SET timezone = ? WHERE id = ?").run("US/Pacific", original.requestId);
  } finally {
    database.close();
  }
  const opened = eventForm(await (await send(edit, wall)).text());
  const draft = {
    ...timed, title: "My picnic draft", startsAt: "2027-05-14T15:00", endsAt: "2027-05-14T18:00",
    timezone: "US/Pacific", location: "Lake shore", notes: "Bring two blankets",
  };

  // While the saved event still has the unlisted timezone, a refused draft keeps it selected and gains no extra option.
  const stillSaved = await post(opened.path, { ...draft, endsAt: "2027-05-14T14:00", revision: opened.revision }, wall);
  assert.equal(stillSaved.status, 400);
  const stillSavedPage = await stillSaved.text();
  assert.match(stillSavedPage, /<option selected>US\/Pacific<\/option>/);
  assert.equal(stillSavedPage.match(/<option[^>]* selected>[^<]*\//g)?.length, 1);
  assert.doesNotMatch(stillSavedPage, /<option value=""/);

  const moved = await post(opened.path, { ...timed, timezone: "America/New_York", revision: opened.revision }, otherWall);
  assert.equal(moved.status, 303);

  const choose = /<select name="timezone" required>\s*<option value="" selected>Choose a timezone: US\/Pacific is no longer available for this event<\/option>/;
  const draftAsTyped = (page: string) => {
    assert.match(page, choose);
    assert.doesNotMatch(page, /<option selected>/);
    assert.doesNotMatch(page, /<option[^>]*>US\/Pacific<\/option>/);
    assert.match(page, /name="title" required maxlength="\d+" value="My picnic draft"/);
    assert.match(page, /name="startsAt" required value="2027-05-14T15:00"/);
    assert.match(page, /name="endsAt" required value="2027-05-14T18:00"/);
    assert.match(page, /name="location" maxlength="\d+" value="Lake shore"/);
    assert.match(page, />\nBring two blankets<\/textarea>/);
    assert.match(page, /<option value="timed">Timed<\/option>\s*<option value="all-day">All day<\/option>/);
  };

  const stale = await post(opened.path, { ...draft, revision: opened.revision }, wall);
  assert.equal(stale.status, 409);
  const conflict = await stale.text();
  assert.match(conflict, /Another wall display changed this event\./);
  draftAsTyped(conflict);

  const current = eventForm(conflict);
  const invalid = await post(current.path, { ...draft, revision: current.revision }, wall);
  assert.equal(invalid.status, 400);
  const invalidPage = await invalid.text();
  assert.match(invalidPage, /Choose a valid event type and timezone\./);
  draftAsTyped(invalidPage);

  // The form as the browser would send it if the required select were bypassed.
  const unchosen = await post(current.path, { ...draft, timezone: "", revision: current.revision }, wall);
  assert.equal(unchosen.status, 400);
  const unchosenPage = await unchosen.text();
  assert.match(unchosenPage, /Choose a valid event type and timezone\./);
  // No timezone was posted, so there is none to name.
  assert.match(unchosenPage, /<select name="timezone" required>\s*<option value="" selected>Choose a timezone<\/option>/);
  const kept = await (await send(details, wall)).text();
  assert.match(kept, /Family picnic/);
  assert.match(kept, /Event timezone: America\/New_York/);
  assert.doesNotMatch(kept, /My picnic draft|Lake shore/);
  assert.equal(eventForm(await (await send(edit, wall)).text()).revision, current.revision);

  // A draft holding a listed timezone is rendered as before on the stale page.
  const listed = await post(opened.path, { ...draft, timezone: "America/Chicago", revision: opened.revision }, wall);
  assert.equal(listed.status, 409);
  const listedPage = await listed.text();
  assert.match(listedPage, /<option selected>America\/Chicago<\/option>/);
  assert.equal(listedPage.match(/<option[^>]* selected>[^<]*\//g)?.length, 1);
  assert.doesNotMatch(listedPage, /<option value=""/);
});

test("an add form posted with an event timezone that is not offered, or with none, asks only for a timezone", async (t) => {
  const { post, wall } = await nativeEventFixture(t);
  const draft = {
    requestId: "c1f0b6de-6d3f-4f4e-8a0a-1f3f5a6f9b02", title: "Swimming", kind: "timed", month: "2027-05",
    startsAt: "2027-05-20T16:00", endsAt: "2027-05-20T17:00", location: "", notes: "",
  };

  for (const timezone of ["US/Pacific", ""]) {
    const refused = await post("/wall/events", { ...draft, timezone }, wall);
    assert.equal(refused.status, 400, timezone);
    const page = withoutCalendarBehind(await refused.text());
    assert.match(page, /Choose a valid event type and timezone\./, timezone);
    // There is no event yet, and the timezone was never offered: the option names neither.
    assert.match(page, /<select name="timezone" required>\s*<option value="" selected>Choose a timezone<\/option>/, timezone);
    assert.doesNotMatch(page, /no longer available|US\/Pacific/, timezone);
    assert.doesNotMatch(page, /<option selected>/, timezone);
    assert.match(page, /name="title" required maxlength="\d+" value="Swimming"/, timezone);
  }
});

/** Puts the clock every `new Date()` and `Date.now()` reads under the test's control, for a request that must read it once. */
function clockFixture(t: TestContext) {
  const SystemDate = Date;
  let read = () => SystemDate.now();
  class ControlledDate extends SystemDate {
    constructor(...given: unknown[]) {
      if (given.length) super(...(given as [number]));
      else super(read());
    }
    static now() { return read(); }
  }
  globalThis.Date = ControlledDate as DateConstructor;
  t.after(() => { globalThis.Date = SystemDate; });
  return {
    stopAt(instant: number) { read = () => instant; },
    // Each reading of the clock is a millisecond after the one before it.
    advanceFrom(instant: number) {
      let next = instant;
      read = () => next++;
    },
  };
}

test("a request for the current month that straddles household midnight shows one date's month, today and revision", async (t) => {
  // The household date changes from May 31 to June 1, 2027 at 05:00 UTC in America/Chicago.
  const midnight = Date.UTC(2027, 5, 1, 5);
  const clock = clockFixture(t);
  clock.stopAt(midnight - 60_000);
  const { app } = householdFixture(t);
  const send = (path: string, cookie: string) => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, cookie = "") => app.handle(form(path, fields, origin, cookie));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
  const wall = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin);
  assert.ok(wall);
  const code = (await (await send("/wall", wall)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1];
  assert.ok(code);
  assert.equal((await post("/admin/displays", { code }, admin)).status, 303);

  const today = (html: string) => html.match(/aria-current="date" datetime="([^"]+)"/)?.[1];
  const snapshot = async () => {
    const { month, revision, calendarHtml } = await (await send("/wall/snapshot", wall)).json();
    return { month, revision, today: today(calendarHtml) };
  };
  const monthPage = async () => {
    const page = await (await send("/wall/calendar", wall)).text();
    return {
      title: page.match(/<h1 aria-label="([^"]+)"/)?.[1],
      revision: page.match(new RegExp(`${wallHooks.calendarRevision}="([^"]+)"`))?.[1],
      today: today(page),
    };
  };
  const may = { snapshot: await snapshot(), page: await monthPage() };
  clock.stopAt(midnight);
  const june = { snapshot: await snapshot(), page: await monthPage() };
  assert.deepEqual(may.snapshot, { month: "2027-05", revision: may.page.revision, today: "2027-05-31" });
  assert.deepEqual(may.page, { title: "May 2027", revision: may.snapshot.revision, today: "2027-05-31" });
  assert.deepEqual(june.snapshot, { month: "2027-06", revision: june.page.revision, today: "2027-06-01" });
  assert.deepEqual(june.page, { title: "June 2027", revision: june.snapshot.revision, today: "2027-06-01" });
  assert.notEqual(may.snapshot.revision, june.snapshot.revision);

  // Midnight falls after the first reading of the clock, then after the second, and so on past the last reading of a request.
  for (let readingsBeforeMidnight = 1; readingsBeforeMidnight <= 40; readingsBeforeMidnight++) {
    clock.advanceFrom(midnight - readingsBeforeMidnight);
    const replied = await snapshot();
    assert.deepEqual(replied, replied.month === "2027-05" ? may.snapshot : june.snapshot, `snapshot, ${readingsBeforeMidnight}`);
    clock.advanceFrom(midnight - readingsBeforeMidnight);
    const shown = await monthPage();
    assert.deepEqual(shown, shown.title === "May 2027" ? may.page : june.page, `month view, ${readingsBeforeMidnight}`);
  }
});

// --- Series (#62) ---

const repeatMarker = '<span role="img" aria-label="Repeats">↻</span>';

/** The cards in each day's cell that has any, by date: each card's title, whether it carries the repeat marker, and its link. */
function cardsByDate(page: string) {
  const cells = page.matchAll(/<time class="day-number"[^>]* datetime="([^"]+)">\d+<\/time>(?:<\/a>)?\s*<ul class="events">(.*?)<\/ul>/gs);
  // A date's "+N more" is not a card, and a card the server writes for the script to draw is one.
  const more = new RegExp(`<li ${wallHooks.moreOnDate}[^>]*>.*?</li>`, "s");
  return Object.fromEntries(Array.from(cells, ([, date, cards]) => [date, cards.replace(more, "").split(/<li(?: hidden="")?>/).slice(1).map((card) => ({
    title: card.match(/<span class="event-title">([^<]+)<\/span>/)?.[1],
    repeats: card.includes(repeatMarker),
    link: card.match(/<a [^>]*href="([^"]+)"/)?.[1].replaceAll("&amp;", "&"),
  }))]));
}

/** The dates of a month view on which an event's title is on a card. */
function datesShowing(page: string, title: string) {
  return Object.entries(cardsByDate(page)).filter(([, cards]) => cards.some((card) => card.title === title)).map(([date]) => date);
}

function storedEvents(directory: string) {
  const database = new DatabaseSync(join(directory, "household.sqlite3"));
  try {
    return database.prepare(`
      SELECT id, kind, starts_at, ends_at, title, recurrence_frequency, recurrence_weekdays, recurrence_end_date, recurrence_count
      FROM native_calendar_events ORDER BY title
    `).all();
  } finally {
    database.close();
  }
}

// A timed event from 4:00 PM to 5:00 PM on Thursday June 10, 2027 in America/Chicago, as the add form posts it.
const lessonDraft = {
  title: "Piano lesson", kind: "timed", month: "2027-06", timezone: "America/Chicago",
  startsAt: "2027-06-10T16:00", endsAt: "2027-06-10T17:00", location: "", notes: "",
};

function multipleValues(fields: Record<string, string>, name: string, values: string[]) {
  const body = new URLSearchParams(fields);
  for (const value of values) body.append(name, value);
  return body;
}

test("posting the add form with each Repeats value stores one event with the id the form sent, shown on each expected date of that month and of a later month", async (t) => {
  const { send, post, wall, directory } = await nativeEventFixture(t);
  const june = (days: number[]) => days.map((dayOfMonth) => `2027-06-${String(dayOfMonth).padStart(2, "0")}`);
  const september = (days: number[]) => days.map((dayOfMonth) => `2027-09-${String(dayOfMonth).padStart(2, "0")}`);
  const range = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, index) => first + index);
  const rows = [
    { repeats: "none", id: "11111111-1111-4111-8111-111111111110", stored: null, inJune: june([10]), inSeptember: [] },
    { repeats: "daily", id: "11111111-1111-4111-8111-111111111111", stored: "daily", inJune: june(range(10, 30)), inSeptember: september(range(1, 30)) },
    { repeats: "weekly", id: "11111111-1111-4111-8111-111111111112", stored: "weekly", inJune: june([10, 17, 24]), inSeptember: september([2, 9, 16, 23, 30]) },
    { repeats: "monthly", id: "11111111-1111-4111-8111-111111111113", stored: "monthly", inJune: june([10]), inSeptember: september([10]) },
    { repeats: "yearly", id: "11111111-1111-4111-8111-111111111114", stored: "yearly", inJune: june([10]), inSeptember: [] },
  ];

  for (const row of rows) {
    const saved = await post("/wall/events", { ...lessonDraft, title: `Repeats ${row.repeats}`, requestId: row.id, repeats: row.repeats, ends: "never" }, wall);
    assert.equal(saved.status, 303, row.repeats);
    assert.match(saved.headers.get("location") ?? "", /^\/wall\/calendar\?month=2027-06&saved=/, row.repeats);
  }

  const stored = storedEvents(directory).filter(({ title }) => String(title).startsWith("Repeats "));
  assert.deepEqual(stored.map(({ id, recurrence_frequency: frequency }) => [id, frequency]).sort(), rows.map((row) => [row.id, row.stored]));
  const [juneView, septemberView, nextJune] = await Promise.all(["2027-06", "2027-09", "2028-06"].map(async (month) =>
    (await send(`/wall/calendar?month=${month}`, wall)).text()));
  // June 10 holds all five, more than a day's cell draws: its cell shows two and "+3 more", and its day view all five.
  // "+N more" heads the date's list, as it is drawn beside its number or above its entries.
  assert.match(juneView, /datetime="2027-06-10">10<\/time><\/a>\s*<ul class="events"><li data-more-on-date><a [^>]*><span>\+3 more<\/span><\/a><\/li>/);
  const tenth = await (await send("/wall/calendar?view=day&date=2027-06-10", wall)).text();
  for (const row of rows) {
    const onTenth = tenth.includes(`<span class="event-title">Repeats ${row.repeats}</span>`) ? ["2027-06-10"] : [];
    assert.deepEqual([...new Set([...onTenth, ...datesShowing(juneView, `Repeats ${row.repeats}`)])].sort(), row.inJune, row.repeats);
    assert.deepEqual(datesShowing(septemberView, `Repeats ${row.repeats}`), row.inSeptember, row.repeats);
  }
  // A year on, the yearly series is on its date again, the monthly one too, and the single event is not.
  assert.deepEqual(datesShowing(nextJune, "Repeats yearly"), ["2028-06-10"]);
  assert.deepEqual(datesShowing(nextJune, "Repeats monthly"), ["2028-06-10"]);
  assert.deepEqual(datesShowing(nextJune, "Repeats none"), []);
});

test("posting Weekly without the start date's weekday selected stores a rule that includes it", async (t) => {
  const { send, wall, directory, app } = await nativeEventFixture(t);
  const body = multipleValues({ ...lessonDraft, requestId: "22222222-2222-4222-8222-222222222221", repeats: "weekly", ends: "never" }, "weekdays", ["monday", "saturday"]);

  const saved = await app.handle(new Request(origin + "/wall/events", { method: "POST", headers: { Origin: origin, Cookie: wall }, body }));

  assert.equal(saved.status, 303);
  // June 10, 2027 is a Thursday.
  assert.equal(storedEvents(directory).find(({ title }) => title === "Piano lesson")?.recurrence_weekdays, "monday,thursday,saturday");
  assert.deepEqual(datesShowing(await (await send("/wall/calendar?month=2027-06", wall)).text(), "Piano lesson"),
    ["2027-06-10", "2027-06-12", "2027-06-14", "2027-06-17", "2027-06-19", "2027-06-21", "2027-06-24", "2027-06-26", "2027-06-28"]);
});

test("posting a count of 0 or 1000 is refused with the draft kept, and a count of 1 and of 999 is accepted", async (t) => {
  const { send, post, wall, directory } = await nativeEventFixture(t);
  const draft = { ...lessonDraft, repeats: "daily", ends: "after-count" };

  for (const count of ["0", "1000"]) {
    const refused = await post("/wall/events", { ...draft, requestId: "33333333-3333-4333-8333-333333333330", count }, wall);
    assert.equal(refused.status, 400, count);
    const page = await refused.text();
    assert.match(page, /<p class="error" role="alert" id="page-error">Enter a number of occurrences from 1 to 999\.<\/p>/, count);
    assert.match(page, /name="title" required maxlength="\d+" value="Piano lesson"/, count);
    assert.match(page, /name="startsAt" required value="2027-06-10T16:00"/, count);
    assert.match(page, /<option value="daily" selected>Daily<\/option>/, count);
    assert.match(page, /<option value="after-count" selected>After a number of occurrences<\/option>/, count);
    assert.match(page, new RegExp(`name="count"[^>]* value="${count}"`), count);
    assert.match(page, /name="requestId" value="33333333-3333-4333-8333-333333333330"/, count);
  }
  assert.equal(storedEvents(directory).some(({ title }) => title === "Piano lesson"), false);

  assert.equal((await post("/wall/events", { ...draft, title: "Once", requestId: "33333333-3333-4333-8333-333333333331", count: "1" }, wall)).status, 303);
  assert.equal((await post("/wall/events", { ...draft, title: "Often", requestId: "33333333-3333-4333-8333-333333333332", count: "999" }, wall)).status, 303);
  assert.deepEqual(storedEvents(directory).filter(({ title }) => title === "Once" || title === "Often").map(({ title, recurrence_count: count }) => [title, count]),
    [["Often", 999], ["Once", 1]]);
  const june = await (await send("/wall/calendar?month=2027-06", wall)).text();
  assert.deepEqual(datesShowing(june, "Once"), ["2027-06-10"]);
  assert.equal(cardsByDate(june)["2027-06-10"].find((card) => card.title === "Once")?.repeats, true);
});

test("posting Ends \"On a date\" with a date before the start date is refused as a validation error with the draft kept, and nothing is stored", async (t) => {
  const { post, wall, directory } = await nativeEventFixture(t);
  const before = storedEvents(directory);

  const refused = await post("/wall/events", {
    ...lessonDraft, requestId: "44444444-4444-4444-8444-444444444441", repeats: "weekly", ends: "on-date", endDate: "2027-06-09",
  }, wall);

  assert.equal(refused.status, 400);
  const page = await refused.text();
  assert.match(page, /<p class="error" role="alert" id="page-error">The series cannot end before its first occurrence\.<\/p>/);
  assert.match(page, /name="title" required maxlength="\d+" value="Piano lesson"/);
  assert.match(page, /<option value="weekly" selected>Weekly<\/option>/);
  assert.match(page, /<option value="on-date" selected>On a date<\/option>/);
  assert.match(page, /name="endDate"[^>]* value="2027-06-09"/);
  assert.deepEqual(storedEvents(directory), before);
});

test("for each frequency a series whose occurrence lasts exactly as long as the shortest gap of its rule is refused at save with the draft kept, and one a minute shorter is saved", async (t) => {
  const { post, wall, directory, app } = await nativeEventFixture(t);
  const before = storedEvents(directory);
  // Each starts at 4:00 PM on Thursday June 10, 2027. The weekly one repeats on Thursday and Saturday, two days apart.
  const rows = [
    { repeats: "daily", weekdays: [], exactly: "2027-06-11T16:00", shorter: "2027-06-11T15:59" },
    { repeats: "weekly", weekdays: ["saturday"], exactly: "2027-06-12T16:00", shorter: "2027-06-12T15:59" },
    { repeats: "monthly", weekdays: [], exactly: "2027-07-08T16:00", shorter: "2027-07-08T15:59" },
    { repeats: "yearly", weekdays: [], exactly: "2028-06-09T16:00", shorter: "2028-06-09T15:59" },
  ];
  const postDraft = (row: (typeof rows)[number], endsAt: string, requestId: string) => app.handle(new Request(origin + "/wall/events", {
    method: "POST", headers: { Origin: origin, Cookie: wall },
    body: multipleValues({ ...lessonDraft, title: `Long ${row.repeats}`, endsAt, requestId, repeats: row.repeats, ends: "never" }, "weekdays", row.weekdays),
  }));

  for (const [index, row] of rows.entries()) {
    const refused = await postDraft(row, row.exactly, `55555555-5555-4555-8555-55555555555${index}`);
    assert.equal(refused.status, 400, row.repeats);
    const page = await refused.text();
    assert.match(page, /<p class="error" role="alert" id="page-error">An occurrence of this series would still be going when the next one starts\. Shorten the event or repeat it less often\.<\/p>/, row.repeats);
    assert.match(page, new RegExp(`name="title" required maxlength="\\d+" value="Long ${row.repeats}"`), row.repeats);
    assert.match(page, new RegExp(`name="endsAt" required value="${row.exactly}"`), row.repeats);
    assert.match(page, new RegExp(`<option value="${row.repeats}" selected>`), row.repeats);
    for (const weekday of row.weekdays) assert.match(page, new RegExp(`name="weekdays" value="${weekday}" checked`), row.repeats);
  }
  assert.deepEqual(storedEvents(directory), before);

  for (const [index, row] of rows.entries()) {
    assert.equal((await postDraft(row, row.shorter, `55555555-5555-4555-8555-55555555556${index}`)).status, 303, row.repeats);
  }
  assert.deepEqual(storedEvents(directory).filter(({ title }) => String(title).startsWith("Long ")).map(({ recurrence_frequency: frequency }) => frequency),
    ["daily", "monthly", "weekly", "yearly"]);
});

test("an all-day series is saved with a single date", async (t) => {
  const { send, post, wall, directory } = await nativeEventFixture(t);

  const saved = await post("/wall/events", {
    requestId: "66666666-6666-4666-8666-666666666661", title: "Birthday", kind: "all-day", date: "2027-06-21", month: "2027-06",
    repeats: "yearly", ends: "on-date", endDate: "2029-06-21",
  }, wall);

  assert.equal(saved.status, 303);
  assert.deepEqual({ ...storedEvents(directory).find(({ title }) => title === "Birthday") }, {
    id: "66666666-6666-4666-8666-666666666661", kind: "all-day", starts_at: "2027-06-21", ends_at: "2027-06-22", title: "Birthday",
    recurrence_frequency: "yearly", recurrence_weekdays: null, recurrence_end_date: "2029-06-21", recurrence_count: null,
  });
  for (const [month, dates] of [["2028-06", ["2028-06-21"]], ["2029-06", ["2029-06-21"]], ["2030-06", []]] as const) {
    assert.deepEqual(datesShowing(await (await send(`/wall/calendar?month=${month}`, wall)).text(), "Birthday"), dates, month);
  }
});

test("events stored before series existed are shown as single events with no repeat marker, and their links are what they were", async (t) => {
  const { send, wall, directory, restart } = await nativeEventFixture(t);
  // The picnic the fixture saved, and a row written as the server wrote it before this work: no column of a recurrence rule is named.
  const database = new DatabaseSync(join(directory, "household.sqlite3"));
  database.exec(`
    INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
    VALUES ('3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b', 'timed', '2027-05-10T19:00:00.000Z', '2027-05-10T20:00:00.000Z', 'Dentist', '', '', 'America/Chicago')
  `);
  database.close();
  restart();

  const may = await (await send("/wall/calendar?month=2027-05", wall)).text();

  assert.deepEqual(cardsByDate(may), {
    "2027-05-10": [{ title: "Dentist", repeats: false, link: "/wall/events/view?event=3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b&month=2027-05" }],
    "2027-05-14": [{ title: "Family picnic", repeats: false, link: "/wall/events/view?event=a84ad401-58aa-41b4-9834-df55a84ca64e&month=2027-05" }],
  });
  assert.doesNotMatch(may, /aria-label="Repeats"|occurrence=/);
  const details = withoutCalendarBehind(await (await send("/wall/events/view?event=3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b&month=2027-05", wall)).text());
  assert.match(details, />Edit<\/a>/);
  assert.doesNotMatch(details, /Every |data-occurrence/);
});

async function seriesFixture(t: TestContext) {
  const fixture = await nativeEventFixture(t);
  const lesson = "77777777-7777-4777-8777-777777777771";
  // Mondays and Thursdays from 4:00 PM to 5:00 PM in America/Chicago, from Thursday June 10 until June 30, 2027.
  const body = multipleValues({ ...lessonDraft, notes: "Bring the blue book", requestId: lesson, repeats: "weekly", ends: "on-date", endDate: "2027-06-30" }, "weekdays", ["monday"]);
  const saved = await fixture.app.handle(new Request(origin + "/wall/events", { method: "POST", headers: { Origin: origin, Cookie: fixture.wall }, body }));
  assert.equal(saved.status, 303);
  return { ...fixture, lesson };
}

const lessonDates = ["2027-06-10", "2027-06-14", "2027-06-17", "2027-06-21", "2027-06-24", "2027-06-28"];

test("each occurrence's month card carries the repeat marker with its accessible name and a link with event, month and occurrence, and a single event's card and link are what they were", async (t) => {
  const { send, post, wall, lesson } = await seriesFixture(t);
  assert.equal((await post("/wall/events", {
    requestId: "77777777-7777-4777-8777-777777777772", title: "Dentist", kind: "all-day", date: "2027-06-14", month: "2027-06",
  }, wall)).status, 303);

  const june = await (await send("/wall/calendar?month=2027-06", wall)).text();

  const cards = cardsByDate(june);
  assert.deepEqual(Object.keys(cards), lessonDates);
  for (const date of lessonDates) {
    assert.deepEqual(cards[date].find((card) => card.title === "Piano lesson"),
      { title: "Piano lesson", repeats: true, link: `/wall/events/view?event=${lesson}&month=2027-06&occurrence=${date}` }, date);
  }
  assert.deepEqual(cards["2027-06-14"].find((card) => card.title === "Dentist"),
    { title: "Dentist", repeats: false, link: "/wall/events/view?event=77777777-7777-4777-8777-777777777772&month=2027-06" });
  assert.equal(june.split(repeatMarker).length - 1, lessonDates.length);
  // The month leaves the disclosures to the event view; in the agenda each occurrence's is named after its own entry,
  // with its day (#134).
  assert.doesNotMatch(june, /<summary/);
  const agenda = await (await send("/wall/calendar?view=agenda&date=2027-06-01", wall)).text();
  const disclosures = Array.from(agenda.matchAll(/<summary aria-label="([^"]+)">/g), (match) => match[1]);
  assert.equal(new Set(disclosures).size, disclosures.length);
  assert.deepEqual(disclosures.map((name) => name.replace(/\s/g, " ")), lessonDates.filter((date) => date < "2027-06-29")
    .map((date) => `Piano lesson, ${new Date(date + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" })}, starting 4:00 PM Details`));
});

test("the disconnected calendar snapshot kept by the wall display carries the same repeat marker on each occurrence", async (t) => {
  const { send, wall } = await seriesFixture(t);

  const reply = JSON.parse(await (await send("/wall/snapshot?month=2027-06", wall)).text());

  const cards = cardsByDate(reply.calendarHtml);
  assert.deepEqual(Object.keys(cards), lessonDates);
  for (const date of lessonDates) assert.deepEqual(cards[date], [{ title: "Piano lesson", repeats: true, link: undefined }], date);
});

test("on a busy-only calendar an occurrence of a series is shown in the month view with no repeat marker, and its details contain no description of the rule in words", async (t) => {
  const { send, wall, setAccess, lesson } = await seriesFixture(t);
  await setAccess("busy-only", true);

  // What the month view shows of the calendar: the page up to its script.
  const junePage = await (await send("/wall/calendar?month=2027-06", wall)).text();
  const june = junePage.slice(0, junePage.lastIndexOf("<script>"));
  const details = await send(`/wall/events/view?event=${lesson}&month=2027-06&occurrence=2027-06-14`, wall);
  const snapshot = await (await send(`/wall/snapshot?event=${lesson}&month=2027-06&occurrence=2027-06-14&revision=x`, wall)).text();

  const cards = cardsByDate(june);
  assert.deepEqual(Object.keys(cards), lessonDates);
  for (const date of lessonDates) assert.deepEqual(cards[date], [{ title: "Busy", repeats: false, link: undefined }], date);
  assert.doesNotMatch(june, /Repeats|↻|Piano lesson|occurrence=/);
  assert.equal(details.status, 403);
  const page = await details.text();
  assert.doesNotMatch(page, /Every |Monday|Thursday|until|Piano lesson|June/);
  assert.doesNotMatch(snapshot, /Repeats|↻|Piano lesson|Every week/);
  assert.equal(JSON.parse(snapshot).eventState, "restricted");
});

test("the details page of an occurrence contains the rule in words and that occurrence's own date and time", async (t) => {
  const { send, wall, lesson } = await seriesFixture(t);

  const details = await send(`/wall/events/view?event=${lesson}&month=2027-06&occurrence=2027-06-21`, wall);

  assert.equal(details.status, 200);
  const page = withoutCalendarBehind(await details.text());
  assert.match(page, /<h1>Piano lesson<\/h1>/);
  assert.match(page, /<p>Every week on Monday and Thursday, until June 30, 2027<\/p>/);
  assert.match(page, /<p>Jun 21, 2027, 4:00\s[–-]\s5:00\sPM \(America\/Chicago\)<\/p>/);
  assert.doesNotMatch(page, /Jun 10, 2027/);
  assert.match(page, /Bring the blue book/);
  assert.match(page, new RegExp(`${wallHooks.detailsOccurrence}="2027-06-21"`));
  assert.match(page, /<a class="cancel" href="\/wall\/calendar\?month=2027-06">Return to calendar<\/a>/);
});

test("the details page of an occurrence whose event timezone is not the household timezone names that timezone after the rule in words", async (t) => {
  const { send, post, wall } = await nativeEventFixture(t);
  const call = "77777777-7777-4777-8777-777777777773";
  // 4:00 PM on Thursdays in America/New_York, which a household in America/Chicago reads as 3:00 PM.
  assert.equal((await post("/wall/events", {
    ...lessonDraft, title: "Call", timezone: "America/New_York", requestId: call, repeats: "weekly", ends: "on-date", endDate: "2027-06-30",
  }, wall)).status, 303);

  const page = withoutCalendarBehind(await (await send(`/wall/events/view?event=${call}&month=2027-06&occurrence=2027-06-17`, wall)).text());

  assert.match(page, /<p>Every week on Thursday, until June 30, 2027 \(in America\/New_York\)<\/p>/);
  assert.match(page, /<p>Jun 17, 2027, 3:00\s[–-]\s4:00\sPM \(America\/Chicago\)<\/p>/);
});

test("a request for a series' details without occurrence, or with a date on which the series has no occurrence, is answered as missing", async (t) => {
  const { send, wall, lesson } = await seriesFixture(t);
  const noOccurrence = [
    "", "&occurrence=", "&occurrence=2027-06-15", "&occurrence=2027-06-07", "&occurrence=2027-07-01", "&occurrence=2027-06-31",
    "&occurrence=June%2014",
  ];

  for (const occurrence of noOccurrence) {
    const answered = await send(`/wall/events/view?event=${lesson}&month=2027-06${occurrence}`, wall);
    assert.equal(answered.status, 404, occurrence);
    const page = await answered.text();
    // The page names what was asked about: an occurrence, when the request named one by a date.
    assert.match(page, occurrence === "" ? /<h1>Event no longer available<\/h1>/ : /<h1>Occurrence no longer available<\/h1>/, occurrence);
    assert.doesNotMatch(page, /Piano lesson|Every week/, occurrence);
  }
  assert.equal((await send(`/wall/events/view?event=${lesson}&month=2027-06&occurrence=2027-06-14`, wall)).status, 200);
});

test("a request for a single event's details with occurrence added is answered as it is without it", async (t) => {
  const { send, wall, original } = await nativeEventFixture(t);
  const address = `/wall/events/view?event=${original.requestId}&month=2027-05`;

  const without = await send(address, wall);
  const withOccurrence = await send(address + "&occurrence=2027-05-14", wall);
  const withAnotherDate = await send(address + "&occurrence=2031-01-01", wall);

  assert.equal(without.status, 200);
  const page = withoutCalendarBehind(await without.text());
  assert.match(page, /Family picnic/);
  assert.equal(withOccurrence.status, 200);
  assert.equal(withoutCalendarBehind(await withOccurrence.text()), page);
  assert.equal(withoutCalendarBehind(await withAnotherDate.text()), page);
});

test("a series is not changed or deleted through a single event's edit form or delete confirmation, and at the addresses of the entire-series actions a post that carries no administrator password is refused as a wrong password, to a page and to a script alike, and stores nothing", async (t) => {
  const { send, wall, pairWall, lesson, directory, app } = await seriesFixture(t);
  const before = storedEvents(directory);
  assert.deepEqual({ ...before.find(({ id }) => id === lesson) }, {
    id: lesson, kind: "timed", starts_at: "2027-06-10T21:00:00.000Z", ends_at: "2027-06-10T22:00:00.000Z", title: "Piano lesson",
    recurrence_frequency: "weekly", recurrence_weekdays: "monday,thursday", recurrence_end_date: "2027-06-30", recurrence_count: null,
  });
  // The revision the series has now, so that no post is refused merely for being out of date.
  const details = withoutCalendarBehind(await (await send(`/wall/events/view?event=${lesson}&month=2027-06&occurrence=2027-06-14`, wall)).text());
  const revision = details.match(new RegExp(`${wallHooks.detailsRevision}="([^"]+)"`))?.[1];
  assert.ok(revision && revision !== "initial");
  const change = { ...lessonDraft, title: "Changed", startsAt: "2027-06-11T16:00", endsAt: "2027-06-11T17:00", event: lesson, revision };
  const wrongPassword = /<p class="error" role="alert" id="page-error" data-mutation-error>The administrator password is incorrect\. Nothing was changed\.<\/p>/;
  let judged = 0;

  for (const [path, heading] of [["/wall/events/edit", "Edit entire series"], ["/wall/events/delete", "Delete entire series"]]) {
    assert.equal((await send(`${path}?event=${lesson}&month=2027-06`, wall)).status, 404, path);
    // The entire-series address opens the page that asks for the administrator password.
    const opened = await send(`${path}?event=${lesson}&month=2027-06&occurrence=2027-06-14&scope=series`, wall);
    assert.equal(opened.status, 200, path);
    const page = await opened.text();
    assert.match(page, new RegExp(`<h1>${heading}</h1>`), path);
    assert.match(page, /<input type="password" name="password"/, path);
    assert.doesNotMatch(page, /cannot be changed or deleted here yet/, path);
    // Posted with no scope, which is answered as missing, with the scope of the entire series, which is refused for
    // want of the password, and with that scope under the address of one occurrence: a post names its scope in its form.
    // The password is posted empty, as a form does that has the field, or not at all.
    for (const [occurrence, scope, passwordField] of [
      ["", undefined, {}], ["&occurrence=2027-06-14", undefined, {}],
      ["&occurrence=2027-06-14&scope=series", "series", {}], ["&occurrence=2027-06-14&scope=series", "series", { password: "" }],
      ["&occurrence=2027-06-14&scope=occurrence", "series", {}], ["&occurrence=2027-06-14&scope=occurrence", "series", { password: "" }],
    ] as const) {
      for (const accept of ["text/html", "application/json"]) {
        // Each post comes from a wall display of its own, which has no wrong password behind it: what refuses it is
        // the missing password, and never the limit on wrong passwords.
        const display = await pairWall();
        const posted = await app.handle(new Request(`${origin}${path}?event=${lesson}&month=2027-06${occurrence}`, {
          method: "POST", headers: { Origin: origin, Cookie: display, Accept: accept },
          body: new URLSearchParams({ ...change, ...(scope ? { scope } : {}), ...passwordField }),
        }));
        const label = `${path}${occurrence} with ${JSON.stringify(passwordField)} as ${accept}`;
        const body = await posted.text();
        if (scope) {
          assert.equal(posted.status, 401, label);
          assert.match(body, wrongPassword, label);
          assert.match(body, new RegExp(`<h1>${heading}</h1>`), label);
          assert.doesNotMatch(body, /Too many wrong passwords/, label);
          judged++;
        } else {
          assert.equal(posted.status, 404, label);
        }
        assert.equal(posted.headers.get("location"), null, label);
        assert.equal(posted.headers.get("set-cookie"), null, label);
        assert.doesNotMatch(body, /\{"location"|Another wall display changed this event/, label);
        // The series is as it was after each post: its timing, its title and the four columns of its recurrence rule.
        assert.deepEqual(storedEvents(directory), before, label);
        assert.deepEqual(storedExceptions(directory), [], label);
      }
    }
  }
  // Each route, with the password empty and absent, under both addresses, as a page and as a script.
  assert.equal(judged, 16);
  const after = withoutCalendarBehind(await (await send(`/wall/events/view?event=${lesson}&month=2027-06&occurrence=2027-06-14`, wall)).text());
  assert.match(after, new RegExp(`${wallHooks.detailsRevision}="${revision}"`));
});

test("a request to change or delete an occurrence whose scope is absent, or is anything but exactly occurrence or series, is answered as missing, and a single event's is answered whatever scope it names, except that exactly series on its edit address opens the form that makes it repeat", async (t) => {
  const { send, wall, lesson, original, directory, app } = await seriesFixture(t);
  const before = storedEvents(directory);
  const details = withoutCalendarBehind(await (await send(`/wall/events/view?event=${lesson}&month=2027-06&occurrence=2027-06-14`, wall)).text());
  const revision = seriesRevision(details);
  const change = { ...lessonDraft, title: "Changed", startsAt: "2027-06-14T18:00", endsAt: "2027-06-14T19:00", event: lesson, revision, occurrence: "2027-06-14" };
  const noScope = ["", "&scope=", "&scope=everything", "&scope=Occurrence", "&scope=SERIES", "&scope=occurrence%20", "&scope=occurrence&scope=series",
    "&scope=series&scope=occurrence", "&scope=occurrence&scope=occurrence", "&scope=series&scope=series"];
  // What a form posts as its scope: no field, or the fields given.
  const noScopeField: string[][] = [[], [""], ["everything"], ["Occurrence"], ["SERIES"], ["occurrence", "series"], ["series", "occurrence"],
    ["occurrence", "occurrence"], ["series", "series"]];

  for (const path of ["/wall/events/edit", "/wall/events/delete"]) {
    const address = `${path}?event=${lesson}&month=2027-06&occurrence=2027-06-14`;
    for (const scope of noScope) {
      const opened = await send(address + scope, wall);
      assert.equal(opened.status, 404, path + scope);
      const page = await opened.text();
      assert.match(page, /<h1>Occurrence no longer available<\/h1>/, path + scope);
      assert.doesNotMatch(page, /<form|Piano lesson|entire series/, path + scope);
    }
    assert.equal((await send(address + "&scope=occurrence", wall)).status, 200, path);
    assert.match(await (await send(address + "&scope=series", wall)).text(), /<h1>(?:Edit|Delete) entire series<\/h1>/, path);

    // A post names its scope in its form, whatever its address says.
    for (const scopes of noScopeField) {
      for (const accept of ["text/html", "application/json"]) {
        const posted = await app.handle(new Request(origin + address + "&scope=occurrence", {
          method: "POST", headers: { Origin: origin, Cookie: wall, Accept: accept }, body: multipleValues(change, "scope", scopes),
        }));
        const label = `${path} posting scope ${JSON.stringify(scopes)} as ${accept}`;
        assert.equal(posted.status, 404, label);
        // A page to the browser, and to the wall display's script the change reply that says the same (#41).
        if (accept === "application/json") assert.equal(await posted.text(), '{"outcome":"missing"}', label);
        else assert.match(await posted.text(), /<h1>Occurrence no longer available<\/h1>/, label);
        assert.equal(posted.headers.get("location"), null, label);
        assert.deepEqual(storedEvents(directory), before, label);
        assert.deepEqual(storedExceptions(directory), [], label);
      }
    }
  }
  assert.equal(seriesRevision(withoutCalendarBehind(await (await send(`/wall/events/view?event=${lesson}&month=2027-06&occurrence=2027-06-14`, wall)).text())), revision);

  // A single event is its own occurrence: its form and its confirmation open whatever scope the address names.
  for (const path of ["/wall/events/edit", "/wall/events/delete"]) {
    const address = `${path}?event=${original.requestId}&month=2027-05`;
    const page = withoutCalendarBehind(await (await send(address, wall)).text());
    for (const scope of ["&scope=occurrence", "&scope=series", "&scope=everything", "&scope=Series", "&scope=occurrence&scope=series", "&scope=series&scope=series"]) {
      const opened = await send(address + scope, wall);
      assert.equal(opened.status, 200, path + scope);
      // Only the edit address with exactly series is another page: the form that makes the event repeat.
      if (path === "/wall/events/edit" && scope === "&scope=series") assert.match(await opened.text(), /<h1>Make this repeat<\/h1>/);
      else assert.equal(withoutCalendarBehind(await opened.text()), page, path + scope);
    }
  }
  const { revision: picnicRevision } = eventForm(await (await send(`/wall/events/edit?event=${original.requestId}&month=2027-05`, wall)).text());
  const renamed = await app.handle(new Request(`${origin}/wall/events/edit?event=${original.requestId}&month=2027-05`, {
    method: "POST", headers: { Origin: origin, Cookie: wall },
    body: new URLSearchParams({ ...original, title: "Family lunch", event: original.requestId, revision: picnicRevision, scope: "everything" }),
  }));
  assert.equal(renamed.status, 303);
  assert.ok(storedEvents(directory).some(({ title }) => title === "Family lunch"));
});

test("the add form posted without JavaScript saves the same series as the form its script has tidied", async (t) => {
  const { post, wall, directory, app } = await nativeEventFixture(t);
  const rule = (title: string) => {
    const { recurrence_frequency, recurrence_weekdays, recurrence_end_date, recurrence_count, starts_at, ends_at } =
      storedEvents(directory).find((event) => event.title === title) ?? {};
    return { recurrence_frequency, recurrence_weekdays, recurrence_end_date, recurrence_count, starts_at, ends_at };
  };
  const send = (fields: Record<string, string>, weekdays: string[]) => app.handle(new Request(origin + "/wall/events", {
    method: "POST", headers: { Origin: origin, Cookie: wall }, body: multipleValues(fields, "weekdays", weekdays),
  }));

  // Without JavaScript every control is posted: an empty end date beside the count, and the start date's weekday
  // only if the person ticked it. With it, the hidden controls are disabled and the start date's weekday is too.
  assert.equal((await send({
    ...lessonDraft, title: "Without JavaScript", requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
    date: "2027-06-10", repeats: "weekly", ends: "after-count", endDate: "", count: "8",
  }, ["monday", "thursday"])).status, 303);
  assert.equal((await send({
    ...lessonDraft, title: "With JavaScript", requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2", repeats: "weekly", ends: "after-count", count: "8",
  }, ["monday"])).status, 303);
  // Without JavaScript a field of a choice that was not made can hold anything: it is not read.
  assert.equal((await post("/wall/events", {
    ...lessonDraft, title: "Stray fields", requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
    repeats: "daily", weekdays: "someday", ends: "never", endDate: "not a date", count: "0",
  }, wall)).status, 303);
  assert.equal((await post("/wall/events", {
    ...lessonDraft, title: "Not repeating", requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4",
    repeats: "none", weekdays: "someday", ends: "after-count", endDate: "not a date", count: "0",
  }, wall)).status, 303);

  assert.deepEqual(rule("Without JavaScript"), rule("With JavaScript"));
  assert.equal(rule("With JavaScript").recurrence_weekdays, "monday,thursday");
  assert.equal(rule("With JavaScript").recurrence_count, 8);
  assert.deepEqual(rule("Stray fields"), { ...rule("With JavaScript"), recurrence_frequency: "daily", recurrence_weekdays: null, recurrence_count: null });
  assert.deepEqual(rule("Not repeating"), { ...rule("Stray fields"), recurrence_frequency: null });
});

test("a number left in the count field does not stop a series that never ends, or an event that does not repeat, from being saved", async (t) => {
  const { post, wall, directory } = await nativeEventFixture(t);
  const stray = { ends: "never", endDate: "", count: "1000" };

  assert.equal((await post("/wall/events", { ...lessonDraft, title: "Never ends", requestId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1", repeats: "daily", ...stray }, wall)).status, 303);
  assert.equal((await post("/wall/events", { ...lessonDraft, title: "Once only", requestId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2", repeats: "none", ...stray, count: "2.5" }, wall)).status, 303);
  // The same number is refused where it is read.
  assert.equal((await post("/wall/events", { ...lessonDraft, title: "Counted", requestId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3", repeats: "daily", ...stray, ends: "after-count" }, wall)).status, 400);

  assert.deepEqual(storedEvents(directory).filter(({ title }) => ["Never ends", "Once only", "Counted"].includes(String(title)))
    .map(({ title, recurrence_frequency: frequency, recurrence_count: count }) => [title, frequency, count]),
    [["Never ends", "daily", null], ["Once only", null, null]]);
});

test("the edit form of a single event leaves it a single event, whatever recurrence fields are posted with it", async (t) => {
  const { send, post, wall, directory, original } = await nativeEventFixture(t);
  const address = `/wall/events/edit?event=${original.requestId}&month=2027-05`;
  const revision = (await (await send(address, wall)).text()).match(/name="revision" value="([^"]+)"/)?.[1] ?? "";

  const saved = await post(address, {
    month: "2027-05", event: original.requestId, revision, kind: "all-day", title: "Family picnic", date: "2027-05-15",
    repeats: "daily", ends: "after-count", count: "5",
  }, wall);

  assert.equal(saved.status, 303);
  const stored = storedEvents(directory).find(({ title }) => title === "Family picnic");
  assert.deepEqual([stored?.starts_at, stored?.recurrence_frequency, stored?.recurrence_count], ["2027-05-15", null, null]);
  assert.deepEqual(datesShowing(await (await send("/wall/calendar?month=2027-05", wall)).text(), "Family picnic"), ["2027-05-15"]);
});

test("with a start date on the 31st and Monthly chosen, the editor's message about months without an occurrence is present", async (t) => {
  const { send, post, wall } = await nativeEventFixture(t);
  const message = /<p class="help" role="status" data-months-without-occurrence>Some months have no 31st\. This series does not occur in those months\.<\/p>/;
  const draft = {
    ...lessonDraft, requestId: "88888888-8888-4888-8888-888888888881", month: "2027-05", startsAt: "2027-05-31T16:00", endsAt: "2027-05-31T17:00",
    repeats: "monthly", ends: "after-count", count: "0",
  };

  // The form is shown again with the draft: here because its count is refused.
  const monthlyOn31st = await (await post("/wall/events", draft, wall)).text();
  const monthlyOn28th = await (await post("/wall/events", { ...draft, startsAt: "2027-05-28T16:00", endsAt: "2027-05-28T17:00" }, wall)).text();
  const weeklyOn31st = await (await post("/wall/events", { ...draft, repeats: "weekly" }, wall)).text();
  const allDayOn30th = await (await post("/wall/events", { ...draft, kind: "all-day", date: "2027-05-30" }, wall)).text();
  const opened = await (await send("/wall/events/new?month=2027-05", wall)).text();

  assert.match(monthlyOn31st, message);
  assert.match(allDayOn30th, /data-months-without-occurrence>Some months have no 30th\. This series does not occur in those months\.<\/p>/);
  for (const page of [monthlyOn28th, weeklyOn31st, opened]) assert.match(page, /<p class="help" role="status" data-months-without-occurrence hidden><\/p>/);
  // Without JavaScript nothing shows or hides that message as the person chooses, so the form says the rule itself.
  for (const page of [monthlyOn31st, opened]) {
    assert.match(page, /<noscript><p class="help">A monthly series on the 29th, 30th or 31st does not occur in a month without that date\.[^<]*<\/p><\/noscript>/);
  }
  // The series is saved all the same once its count is valid, and has no occurrence in June.
  assert.equal((await post("/wall/events", { ...draft, count: "3" }, wall)).status, 303);
  assert.deepEqual(datesShowing(await (await send("/wall/calendar?month=2027-06", wall)).text(), "Piano lesson"), []);
  assert.deepEqual(datesShowing(await (await send("/wall/calendar?month=2027-07", wall)).text(), "Piano lesson"), ["2027-07-31"]);
});

test("with a start date on February 29 and Yearly chosen, the editor's message that the series occurs only in leap years is present", async (t) => {
  const { send, post, wall } = await nativeEventFixture(t);
  const message = /<p class="help" role="status" data-months-without-occurrence>Only leap years have a February 29\. This series occurs only in leap years\.<\/p>/;
  const draft = {
    ...lessonDraft, requestId: "88888888-8888-4888-8888-888888888882", month: "2028-02", startsAt: "2028-02-29T16:00", endsAt: "2028-02-29T17:00",
    repeats: "yearly", ends: "after-count", count: "0",
  };

  // The form is shown again with the draft: here because its count is refused.
  const yearlyOnLeapDay = await (await post("/wall/events", draft, wall)).text();
  const yearlyOn28th = await (await post("/wall/events", { ...draft, startsAt: "2028-02-28T16:00", endsAt: "2028-02-28T17:00" }, wall)).text();
  const weeklyOnLeapDay = await (await post("/wall/events", { ...draft, repeats: "weekly" }, wall)).text();
  const allDayOnLeapDay = await (await post("/wall/events", { ...draft, kind: "all-day", date: "2028-02-29" }, wall)).text();
  const opened = await (await send("/wall/events/new?month=2028-02", wall)).text();

  assert.match(yearlyOnLeapDay, message);
  assert.match(allDayOnLeapDay, message);
  for (const page of [yearlyOn28th, weeklyOnLeapDay, opened]) assert.match(page, /<p class="help" role="status" data-months-without-occurrence hidden><\/p>/);
  // Without JavaScript nothing shows or hides that message as the person chooses, so the form says the rule itself.
  for (const page of [yearlyOnLeapDay, opened]) {
    assert.match(page, /<noscript><p class="help">[^<]*A yearly series on February 29 occurs only in leap years\.<\/p><\/noscript>/);
  }
  // The series is saved all the same once its count is valid, and has no occurrence in 2029.
  assert.equal((await post("/wall/events", { ...draft, count: "3" }, wall)).status, 303);
  assert.deepEqual(datesShowing(await (await send("/wall/calendar?month=2029-02", wall)).text(), "Piano lesson"), []);
  assert.deepEqual(datesShowing(await (await send("/wall/calendar?month=2029-03", wall)).text(), "Piano lesson"), []);
  assert.deepEqual(datesShowing(await (await send("/wall/calendar?month=2032-02", wall)).text(), "Piano lesson"), ["2032-02-29"]);
});

test("the add form offers the recurrence controls, each with its own accessible name, and the edit form of a single event has none", async (t) => {
  const { send, wall, original } = await nativeEventFixture(t);

  const add = await (await send("/wall/events/new?month=2027-06", wall)).text();
  const edit = await (await send(`/wall/events/edit?event=${original.requestId}&month=2027-05`, wall)).text();

  assert.deepEqual(Array.from(add.match(/<label>Repeats<select name="repeats"[^>]*>(.*?)<\/select>/s)?.[1].matchAll(/<option value="([^"]+)"( selected)?>([^<]+)</g) ?? [],
    ([, value, selected, label]) => [value, label, selected !== undefined]),
    [["none", "Does not repeat", true], ["daily", "Daily", false], ["weekly", "Weekly", false], ["monthly", "Monthly", false], ["yearly", "Yearly", false]]);
  assert.deepEqual(Array.from(add.matchAll(/<label class="checkbox"[^>]*><input type="checkbox" name="weekdays" value="([a-z]+)">([A-Za-z]+)<\/label>/g), ([, value, label]) => [value, label]),
    [["sunday", "Sunday"], ["monday", "Monday"], ["tuesday", "Tuesday"], ["wednesday", "Wednesday"], ["thursday", "Thursday"], ["friday", "Friday"], ["saturday", "Saturday"]]);
  assert.deepEqual(Array.from(add.match(/<label>Ends<select name="ends"[^>]*>(.*?)<\/select>/s)?.[1].matchAll(/<option value="([^"]+)"( selected)?>([^<]+)</g) ?? [],
    ([, value, selected, label]) => [value, label, selected !== undefined]),
    [["never", "Never", true], ["on-date", "On a date", false], ["after-count", "After a number of occurrences", false]]);
  assert.match(add, /<label>End date<input type="date" name="endDate"/);
  assert.match(add, /<label>Number of occurrences<input name="count" inputmode="numeric"[^>]* aria-describedby="count-help"/);
  assert.match(add, /<div id="count-help" class="help">From 1 to 999\.<\/div>/);
  // Without JavaScript every recurrence control is sent whatever it holds, so the browser must have no reason to
  // hold the form back over one of them: none is required, and none limits what it holds.
  const recurrenceControls = Array.from(add.matchAll(/<(?:input|select)[^>]* name="(?:repeats|weekdays|ends|endDate|count)"[^>]*>/g), ([control]) => control);
  assert.equal(recurrenceControls.length, 11);
  for (const control of recurrenceControls) {
    assert.doesNotMatch(control, /\b(?:required|min|max|step|pattern|minlength|maxlength)\b(?!-)|type="number"/, control);
  }
  assert.doesNotMatch(add, /name="(?:dayOfMonth|monthDay|interval)"/);
  assert.doesNotMatch(withoutCalendarBehind(edit), /name="(?:repeats|weekdays|ends|endDate|count|password)"|Repeats|Weekdays/);
});

test("a snapshot request with event, month and occurrence is answered with the keys and version the snapshot reply has today", async (t) => {
  const { send, wall, lesson } = await seriesFixture(t);
  const ask = async (query: string) => JSON.parse(await (await send("/wall/snapshot?" + query, wall)).text());
  const keys = ["version", "title", "month", "calendarHtml", "refreshedAt", "expiresAt", "householdTimezone", "canEdit", "revision", "appearance", "idleSettings", "eventState", "perimeterHtml"];
  const occurrence = `event=${lesson}&month=2027-06&occurrence=2027-06-14`;
  const { revision } = await ask("month=2027-06");
  const details = withoutCalendarBehind(await (await send("/wall/events/view?" + occurrence, wall)).text());
  const seriesRevision = details.match(new RegExp(`${wallHooks.detailsRevision}="([^"]+)"`))?.[1];
  assert.ok(seriesRevision);

  const current = await ask(`${occurrence}&revision=${seriesRevision}`);
  const changed = await ask(`${occurrence}&revision=out-of-date`);

  for (const reply of [current, changed]) {
    assert.deepEqual(Object.keys(reply), keys);
    assert.equal(reply.version, 1);
    assert.equal(reply.month, "2027-06");
    assert.equal(reply.revision, revision);
  }
  assert.equal(current.eventState, "current");
  assert.equal(changed.eventState, "changed");
  // A series asked about without an occurrence, or on a date it has none, is missing, as its details page is.
  assert.equal((await ask(`event=${lesson}&month=2027-06&revision=x`)).eventState, "missing");
  assert.equal((await ask(`event=${lesson}&month=2027-06&occurrence=2027-06-15&revision=x`)).eventState, "missing");
  assert.deepEqual(Object.keys(await ask(`event=${lesson}&month=2027-06&occurrence=2027-06-15&revision=x`)), keys);
});

test("a wall display whose calendar is not wall-editable cannot create a series, as it cannot create an event", async (t) => {
  const { send, post, wall, setAccess, directory, pairWall } = await nativeEventFixture(t);
  const before = storedEvents(directory);
  const series = { ...lessonDraft, requestId: "99999999-9999-4999-8999-999999999991", repeats: "weekly", ends: "never" };

  for (const [visibility, wallEditing] of [["public", false], ["busy-only", true], ["hidden", true]] as const) {
    await setAccess(visibility, wallEditing);
    const refused = await post("/wall/events", series, wall);
    assert.equal(refused.status, 403, visibility);
    assert.match(await refused.text(), /Calendar is read-only/, visibility);
    assert.equal((await send("/wall/events/new?month=2027-06", wall)).status, 403, visibility);
  }
  await setAccess("public", true);
  // A display that is not paired, and a request from another origin.
  assert.equal((await post("/wall/events", series, "")).status, 403);
  assert.equal((await post("/wall/events", series, wall, "https://other.example")).status, 403);
  assert.deepEqual(storedEvents(directory), before);

  assert.equal((await post("/wall/events", series, await pairWall())).status, 303);
  assert.equal(storedEvents(directory).length, before.length + 1);
});

test("package.json has no dependencies field", async () => {
  const { readFileSync } = await import("node:fs");
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

  assert.equal(Object.hasOwn(manifest, "dependencies"), false);
});

// --- One occurrence of a series (#63) ---

/** Every recurrence exception the household has stored, in the order of their series and dates. */
function storedExceptions(directory: string) {
  const database = new DatabaseSync(join(directory, "household.sqlite3"));
  try {
    return database.prepare(`
      SELECT series_id, original_date, cancelled, starts_at, ends_at, title, notes, location
      FROM native_calendar_recurrence_exceptions ORDER BY series_id, original_date
    `).all().map((row) => ({ ...row }));
  } finally {
    database.close();
  }
}

/** Every link of a page: its accessible name, which is its text, and its address. */
function linksOf(page: string) {
  return Array.from(page.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([^<]+)<\/a>/g), ([, href, name]) => ({ name, href: href.replaceAll("&amp;", "&") }));
}

function seriesRevision(page: string) {
  const revision = page.match(new RegExp(`${wallHooks.detailsRevision}="([^"]+)"`))?.[1];
  assert.ok(revision);
  return revision;
}

type SeriesFixture = Awaited<ReturnType<typeof seriesFixture>>;

function occurrenceAddresses(lesson: string, date: string, month = "2027-06") {
  const occurrence = `event=${lesson}&month=${month}&occurrence=${date}`;
  return {
    details: `/wall/events/view?${occurrence}`,
    edit: `/wall/events/edit?${occurrence}&scope=occurrence`,
    cancel: `/wall/events/delete?${occurrence}&scope=occurrence`,
  };
}

/** What the occurrence form of the lesson on a date posts as the server rendered it: every field it holds, by name. */
async function openOccurrenceForm({ send, wall, lesson }: SeriesFixture, date: string, display = wall) {
  const opened = await send(occurrenceAddresses(lesson, date).edit, display);
  assert.equal(opened.status, 200, date);
  const page = await opened.text();
  const fields = Object.fromEntries(Array.from(withoutCalendarBehind(page).matchAll(/<input[^>]* name="([^"]+)"[^>]* value="([^"]*)"/g), ([, name, value]) => [name, value]));
  fields.notes = page.match(/<textarea name="notes"[^>]*>\n([^<]*)<\/textarea>/)?.[1] ?? "";
  return { page, path: eventForm(page).path, fields };
}

/** Changes the lesson's occurrence on a date from a wall display, at the revision the series has now. */
async function changeOccurrence(fixture: SeriesFixture, date: string, change: Record<string, string>, display = fixture.wall) {
  const { path, fields } = await openOccurrenceForm(fixture, date, display);
  return fixture.post(path, { ...fields, ...change }, display);
}

/** Cancels the occurrence of a series on a date from a wall display, at the revision the series has now. */
async function cancelOccurrence({ send, post, wall }: SeriesFixture, series: string, date: string, display = wall) {
  const confirmation = await (await send(occurrenceAddresses(series, date).cancel, display)).text();
  const { path, revision } = eventForm(confirmation);
  return post(path, { month: "2027-06", event: series, revision, occurrence: date, scope: "occurrence" }, display);
}

// The lesson of June 17 moved to 6:30 PM on June 18 and held as a recital.
const recital = { title: "Recital", startsAt: "2027-06-18T18:30", endsAt: "2027-06-18T20:00", location: "Town hall", notes: "Bring the black folder" };
const storedRecital = {
  original_date: "2027-06-17", cancelled: 0, starts_at: "2027-06-18T23:30:00.000Z", ends_at: "2027-06-19T01:00:00.000Z",
  title: "Recital", notes: "Bring the black folder", location: "Town hall",
};

test("the details page of an occurrence offers \"Edit this occurrence\", \"Edit entire series\" and the same pair for delete as four separate links whose addresses differ by scope, and the details page of a single event names no occurrence", async (t) => {
  const { send, wall, lesson, original, setAccess } = await seriesFixture(t);
  const occurrence = `event=${lesson}&month=2027-06&occurrence=2027-06-21`;

  const page = withoutCalendarBehind(await (await send(`/wall/events/view?${occurrence}`, wall)).text());
  const single = withoutCalendarBehind(await (await send(`/wall/events/view?event=${original.requestId}&month=2027-05`, wall)).text());

  assert.deepEqual(linksOf(page), [
    { name: "Edit this occurrence", href: `/wall/events/edit?${occurrence}&scope=occurrence` },
    { name: "Edit entire series", href: `/wall/events/edit?${occurrence}&scope=series` },
    { name: "Delete this occurrence", href: `/wall/events/delete?${occurrence}&scope=occurrence` },
    { name: "Delete entire series", href: `/wall/events/delete?${occurrence}&scope=series` },
    { name: "Return to calendar", href: "/wall/calendar?month=2027-06" },
  ]);
  assert.deepEqual(linksOf(single), [
    { name: "Edit", href: `/wall/events/edit?event=${original.requestId}&month=2027-05` },
    { name: "Make this repeat", href: `/wall/events/edit?event=${original.requestId}&month=2027-05&scope=series` },
    { name: "Delete", href: `/wall/events/delete?event=${original.requestId}&month=2027-05` },
    { name: "Return to calendar", href: "/wall/calendar?month=2027-05" },
  ]);
  assert.doesNotMatch(single, /occurrence|entire series/i);
  // A wall display that may not edit is offered none of the four.
  await setAccess("public", false);
  assert.deepEqual(linksOf(withoutCalendarBehind(await (await send(`/wall/events/view?${occurrence}`, wall)).text())).map(({ name }) => name), ["Return to calendar"]);
});

test("the occurrence form contains no recurrence control, no event type control, no event timezone control and no password field, and it posts scope with the value occurrence", async (t) => {
  const fixture = await seriesFixture(t);

  const { page, path, fields } = await openOccurrenceForm(fixture, "2027-06-17");

  assert.match(page, /<h1>Edit this occurrence<\/h1>/);
  assert.doesNotMatch(page, /name="(?:repeats|weekdays|ends|endDate|count|kind|timezone|password)"/);
  assert.doesNotMatch(withoutCalendarBehind(page), /<select|type="password"|Repeats|Weekdays|Event type|<label>Event timezone/);
  assert.equal(page.match(/<input type="hidden" name="scope" value="([^"]*)">/)?.[1], "occurrence");
  assert.equal(page.split('name="scope"').length - 1, 1);
  assert.equal(path, occurrenceAddresses(fixture.lesson, "2027-06-17").edit);
  // The form holds this occurrence's own start and end, in the series' event timezone, and the series' details.
  const { revision, ...shown } = fields;
  assert.ok(revision);
  assert.deepEqual(shown, {
    month: "2027-06", event: fixture.lesson, occurrence: "2027-06-17", scope: "occurrence",
    title: "Piano lesson", startsAt: "2027-06-17T16:00", endsAt: "2027-06-17T17:00", location: "", notes: "Bring the blue book",
  });
  assert.match(page, /Times are in the series' event timezone, America\/Chicago\./);
  assert.equal(linksOf(page).find(({ name }) => name === "Cancel")?.href, occurrenceAddresses(fixture.lesson, "2027-06-17").details);
});

test("changing one occurrence's start, end, title, notes and location is stored, and the month view shows the replacement on its new date, no occurrence on the original date, and every other occurrence of the series unchanged", async (t) => {
  const fixture = await seriesFixture(t);
  const { send, wall, lesson, directory, setAccess } = fixture;
  const before = storedEvents(directory);

  const saved = await changeOccurrence(fixture, "2027-06-17", recital);

  assert.equal(saved.status, 303);
  const receipt = saved.headers.get("location") ?? "";
  assert.match(receipt, /^\/wall\/calendar\?month=2027-06&saved=/);
  assert.match(await (await send(receipt, wall)).text(), /<p class="receipt" role="status">Occurrence saved\.<\/p>/);
  assert.deepEqual(storedExceptions(directory), [{ series_id: lesson, ...storedRecital }]);
  // The series itself is as it was: its timing, its title and its recurrence rule.
  assert.deepEqual(storedEvents(directory), before);
  const cards = cardsByDate(await (await send("/wall/calendar?month=2027-06", wall)).text());
  assert.deepEqual(Object.keys(cards), ["2027-06-10", "2027-06-14", "2027-06-18", "2027-06-21", "2027-06-24", "2027-06-28"]);
  assert.deepEqual(cards["2027-06-18"], [{ title: "Recital", repeats: true, link: `/wall/events/view?event=${lesson}&month=2027-06&occurrence=2027-06-17` }]);
  for (const date of lessonDates.filter((date) => date !== "2027-06-17")) {
    assert.deepEqual(cards[date], [{ title: "Piano lesson", repeats: true, link: occurrenceAddresses(lesson, date).details }], date);
  }
  // The replacement is complete: the month's entry shows its own time, and the agenda's card and the details its
  // own location and notes, and none of the series'.
  const june = await (await send("/wall/calendar?month=2027-06", wall)).text();
  assert.match(june, /<time datetime="2027-06-18T23:30:00.000Z">6:30\sPM<\/time>/);
  const agenda = await (await send("/wall/calendar?view=agenda&date=2027-06-01", wall)).text();
  assert.match(agenda, /<div role="paragraph">Town hall<\/div><div role="paragraph">Bring the black folder<\/div>/);
  const details = withoutCalendarBehind(await (await send(occurrenceAddresses(lesson, "2027-06-17").details, wall)).text());
  assert.match(details, /<h1>Recital<\/h1>/);
  assert.match(details, /<p>Jun 18, 2027, 6:30\s[–-]\s8:00\sPM \(America\/Chicago\)<\/p>/);
  assert.match(details, /<p>Location: Town hall<\/p>/);
  assert.match(details, /Bring the black folder/);
  assert.doesNotMatch(details, /Piano lesson|Bring the blue book|Jun 17/);
  // The form opens on the replacement, and a busy-only calendar shows when it is and nothing else of it.
  const { fields } = await openOccurrenceForm(fixture, "2027-06-17");
  assert.deepEqual([fields.title, fields.startsAt, fields.endsAt, fields.location, fields.notes],
    ["Recital", "2027-06-18T18:30", "2027-06-18T20:00", "Town hall", "Bring the black folder"]);
  await setAccess("busy-only", true);
  const busyPage = await (await send("/wall/calendar?month=2027-06", wall)).text();
  const busy = busyPage.slice(0, busyPage.lastIndexOf("<script>"));
  assert.deepEqual(Object.keys(cardsByDate(busy)), ["2027-06-10", "2027-06-14", "2027-06-18", "2027-06-21", "2027-06-24", "2027-06-28"]);
  assert.doesNotMatch(busy, /Recital|Town hall|black folder|occurrence=/);
});

test("an occurrence moved to another month appears once in that month, and its link there carries the original date as occurrence and the month it is now shown in as month", async (t) => {
  const fixture = await seriesFixture(t);
  const { send, wall, lesson } = fixture;

  const saved = await changeOccurrence(fixture, "2027-06-17", { startsAt: "2027-07-08T16:00", endsAt: "2027-07-08T17:00" });

  assert.equal(saved.status, 303);
  // The receipt is shown in the month the occurrence moved to.
  assert.match(saved.headers.get("location") ?? "", /^\/wall\/calendar\?month=2027-07&saved=/);
  const july = await (await send("/wall/calendar?month=2027-07", wall)).text();
  const link = `/wall/events/view?event=${lesson}&month=2027-07&occurrence=2027-06-17`;
  assert.deepEqual(cardsByDate(july), { "2027-07-08": [{ title: "Piano lesson", repeats: true, link }] });
  assert.equal(july.split(">Piano lesson</span>").length - 1, 1);
  assert.deepEqual(datesShowing(await (await send("/wall/calendar?month=2027-06", wall)).text(), "Piano lesson"),
    lessonDates.filter((date) => date !== "2027-06-17"));
  const details = await send(link, wall);
  assert.equal(details.status, 200);
  const page = await details.text();
  assert.match(page, /<p>Jul 8, 2027, 4:00\s[–-]\s5:00\sPM \(America\/Chicago\)<\/p>/);
  assert.match(page, new RegExp(`${wallHooks.detailsOccurrence}="2027-06-17"`));
  assert.match(page, new RegExp(`${wallHooks.detailsMonth}="2027-07"`));
});

test("an occurrence moved to a date after the series' end date, and one moved to a date before the series' first occurrence, each appear in the month view for the period they now fall in, in a month that holds no other occurrence of the series", async (t) => {
  const fixture = await seriesFixture(t);
  const { send, wall, lesson } = fixture;

  // The series runs from June 10 until June 30, 2027.
  const later = await changeOccurrence(fixture, "2027-06-28", { startsAt: "2027-09-03T16:00", endsAt: "2027-09-03T17:00" });
  const earlier = await changeOccurrence(fixture, "2027-06-10", { startsAt: "2027-04-02T09:00", endsAt: "2027-04-02T10:00" });

  assert.deepEqual([later.status, earlier.status], [303, 303]);
  const month = async (name: string) => cardsByDate(await (await send(`/wall/calendar?month=${name}`, wall)).text());
  assert.deepEqual(await month("2027-09"), {
    "2027-09-03": [{ title: "Piano lesson", repeats: true, link: `/wall/events/view?event=${lesson}&month=2027-09&occurrence=2027-06-28` }],
  });
  assert.deepEqual(await month("2027-04"), {
    "2027-04-02": [{ title: "Piano lesson", repeats: true, link: `/wall/events/view?event=${lesson}&month=2027-04&occurrence=2027-06-10` }],
  });
  assert.deepEqual(Object.keys(await month("2027-06")), ["2027-06-14", "2027-06-17", "2027-06-21", "2027-06-24"]);
  // The months between hold nothing of the series.
  for (const name of ["2027-03", "2027-05", "2027-07", "2027-08", "2027-10"]) {
    assert.deepEqual(datesShowing(await (await send(`/wall/calendar?month=${name}`, wall)).text(), "Piano lesson"), [], name);
  }
});

test("the details page of a changed occurrence says that it differs from the series, and the details page of an unchanged occurrence does not", async (t) => {
  const fixture = await seriesFixture(t);
  const { send, wall, lesson } = fixture;
  assert.equal((await changeOccurrence(fixture, "2027-06-17", recital)).status, 303);

  const changed = withoutCalendarBehind(await (await send(occurrenceAddresses(lesson, "2027-06-17").details, wall)).text());
  const unchanged = await (await send(occurrenceAddresses(lesson, "2027-06-21").details, wall)).text();

  assert.match(changed, /<p>This occurrence was changed and differs from the series\.<\/p>/);
  // It still belongs to the series, whose recurrence rule the page describes.
  assert.match(changed, /<p>Every week on Monday and Thursday, until June 30, 2027<\/p>/);
  assert.doesNotMatch(unchanged, /differs from the series/);
  assert.match(unchanged, /<p>Every week on Monday and Thursday, until June 30, 2027<\/p>/);
});

test("posting an occurrence form unchanged stores no exception, and the series' revision is what it was", async (t) => {
  const fixture = await seriesFixture(t);
  const { send, post, wall, lesson, directory } = fixture;
  const details = occurrenceAddresses(lesson, "2027-06-17").details;
  const revision = seriesRevision(await (await send(details, wall)).text());
  const { path, fields } = await openOccurrenceForm(fixture, "2027-06-17");
  assert.equal(fields.revision, revision);

  // As the form was rendered, and with space around what was typed, which is not kept.
  const unchanged = await post(path, fields, wall);
  const padded = await post(path, { ...fields, title: "  Piano lesson ", notes: "Bring the blue book\n" }, wall);

  assert.deepEqual([unchanged.status, padded.status], [303, 303]);
  assert.match(unchanged.headers.get("location") ?? "", /^\/wall\/calendar\?month=2027-06&saved=/);
  assert.deepEqual(storedExceptions(directory), []);
  const after = await (await send(details, wall)).text();
  assert.equal(seriesRevision(after), revision);
  assert.doesNotMatch(after, /differs from the series/);

  // A changed occurrence posted again as it is now stores nothing more, and the revision stays where the change left it.
  assert.equal((await changeOccurrence(fixture, "2027-06-17", recital)).status, 303);
  const changedRevision = seriesRevision(await (await send(details, wall)).text());
  assert.notEqual(changedRevision, revision);
  assert.equal((await changeOccurrence(fixture, "2027-06-17", {})).status, 303);
  assert.equal(seriesRevision(await (await send(details, wall)).text()), changedRevision);
  assert.deepEqual(storedExceptions(directory), [{ series_id: lesson, ...storedRecital }]);
});

/**
 * A daily series in America/Chicago, the household timezone, from November 5, 2027. Clocks there go from 2:00 AM back
 * to 1:00 AM on November 7, so the hour from 1:00 to 2:00 happens twice on that date.
 */
async function fallBackSeriesFixture(t: TestContext, startsAt: string, endsAt: string) {
  const fixture = await seriesFixture(t);
  const show = "77777777-7777-4777-8777-777777777781";
  assert.equal((await fixture.post("/wall/events", {
    ...lessonDraft, title: "Late show", month: "2027-11", requestId: show, startsAt, endsAt, repeats: "daily", ends: "never",
  }, fixture.wall)).status, 303);
  const details = occurrenceAddresses(show, "2027-11-07", "2027-11").details;
  const revision = async () => seriesRevision(await (await fixture.send(details, fixture.wall)).text());
  return { ...fixture, lesson: show, show, details, revision };
}

test("an occurrence that ends in the hour the clocks repeat is posted unchanged and nothing is stored, the series' revision is what it was, and a second edit of it once changed stores nothing more", async (t) => {
  // From 12:30 AM for an hour and a half: on November 7 that is 05:30Z to 07:00Z, which is the second 1:00 AM.
  const fixture = await fallBackSeriesFixture(t, "2027-11-05T00:30", "2027-11-05T02:00");
  const { send, post, wall, show, directory, details, revision } = fixture;
  const before = await revision();
  const { path, fields } = await openOccurrenceForm(fixture, "2027-11-07");
  assert.deepEqual([fields.startsAt, fields.endsAt], ["2027-11-07T00:30", "2027-11-07T01:00"]);

  const unchanged = await post(path, fields, wall);

  assert.equal(unchanged.status, 303);
  assert.deepEqual(storedExceptions(directory), []);
  assert.equal(await revision(), before);
  const page = await (await send(details, wall)).text();
  assert.doesNotMatch(page, /differs from the series/);
  assert.match(page, /<p>Nov 7, 2027, 12:30\s[–-]\s1:00\sAM \(America\/Chicago\)<\/p>/);

  // Changed once, by its title alone, it holds its own instants, and its form posted as it is filled stores nothing more.
  assert.equal((await changeOccurrence(fixture, "2027-11-07", { title: "Late show, extended" })).status, 303);
  const changed = { series_id: show, original_date: "2027-11-07", cancelled: 0, starts_at: "2027-11-07T05:30:00.000Z",
    ends_at: "2027-11-07T07:00:00.000Z", title: "Late show, extended", notes: "", location: "" };
  assert.deepEqual(storedExceptions(directory), [changed]);
  const afterChange = await revision();
  const again = await openOccurrenceForm(fixture, "2027-11-07");
  assert.deepEqual([again.fields.startsAt, again.fields.endsAt], ["2027-11-07T00:30", "2027-11-07T01:00"]);
  assert.equal((await post(again.path, again.fields, wall)).status, 303);
  assert.equal(await revision(), afterChange);
  assert.deepEqual(storedExceptions(directory), [changed]);
  // Changed a second time, by its notes alone, it still ends at its own end.
  assert.equal((await changeOccurrence(fixture, "2027-11-07", { notes: "Doors at midnight" })).status, 303);
  assert.deepEqual(storedExceptions(directory), [{ ...changed, notes: "Doors at midnight" }]);
});

test("a change to the title alone of an occurrence that touches the hour the clocks repeat is stored with the occurrence's own start and end", async (t) => {
  // From 1:30 AM for 45 minutes: on November 7 that is 06:30Z, the first 1:30 AM, to 07:15Z, the second 1:15 AM.
  const fixture = await fallBackSeriesFixture(t, "2027-11-05T01:30", "2027-11-05T02:15");
  const { post, wall, show, directory, revision } = fixture;
  const before = await revision();
  const { path, fields } = await openOccurrenceForm(fixture, "2027-11-07");
  assert.deepEqual([fields.startsAt, fields.endsAt], ["2027-11-07T01:30", "2027-11-07T01:15"]);

  const unchanged = await post(path, fields, wall);
  assert.equal(unchanged.status, 303);
  assert.deepEqual(storedExceptions(directory), []);
  assert.equal(await revision(), before);

  const renamed = await post(path, { ...fields, title: "Night bus" }, wall);

  assert.equal(renamed.status, 303);
  assert.deepEqual(storedExceptions(directory), [{
    series_id: show, original_date: "2027-11-07", cancelled: 0, starts_at: "2027-11-07T06:30:00.000Z", ends_at: "2027-11-07T07:15:00.000Z",
    title: "Night bus", notes: "", location: "",
  }]);
  assert.notEqual(await revision(), before);
});

test("an occurrence form that is invalid is refused with the draft kept, and nothing is stored", async (t) => {
  const fixture = await seriesFixture(t);
  const { directory } = fixture;

  const endsBeforeStart = await changeOccurrence(fixture, "2027-06-17", { ...recital, endsAt: "2027-06-18T18:00" });
  const untitled = await changeOccurrence(fixture, "2027-06-17", { ...recital, title: " " });

  assert.equal(endsBeforeStart.status, 400);
  const page = await endsBeforeStart.text();
  assert.match(page, /The end must be after the start\./);
  assert.match(page, /<h1>Edit this occurrence<\/h1>/);
  assert.match(page, /name="title" required maxlength="120" value="Recital"/);
  assert.match(page, /name="startsAt" required value="2027-06-18T18:30"/);
  assert.match(page, /<input type="hidden" name="scope" value="occurrence">/);
  assert.equal(untitled.status, 400);
  assert.deepEqual(storedExceptions(directory), []);
});

test("cancelling one occurrence removes it from the month view and leaves the series' other occurrences, and the confirmation page names the occurrence and says that only this occurrence is removed", async (t) => {
  const fixture = await seriesFixture(t);
  const { send, post, wall, lesson, directory } = fixture;
  const before = storedEvents(directory);
  const { cancel, details } = occurrenceAddresses(lesson, "2027-06-17");

  const opened = await send(cancel, wall);
  const confirmation = await opened.text();
  const { path, revision } = eventForm(confirmation);
  const cancelled = await post(path, { month: "2027-06", event: lesson, revision, occurrence: "2027-06-17", scope: "occurrence" }, wall);

  assert.equal(opened.status, 200);
  assert.match(confirmation, /<h1>Delete this occurrence<\/h1>/);
  // What will be removed, named by its title and its own date and time, on the calendar it is on (ADR-0002).
  assert.match(confirmation, /<h2>Piano lesson<\/h2>\s*<p>Native calendar<\/p>\s*<p>Jun 17, 2027, 4:00\s[–-]\s5:00\sPM \(America\/Chicago\)<\/p>/);
  assert.match(confirmation, /<p>This removes only this occurrence\. Every other occurrence of the series stays\.<\/p>/);
  assert.doesNotMatch(withoutCalendarBehind(confirmation), /only this event|password/i);
  assert.match(confirmation, /<input type="hidden" name="occurrence" value="2027-06-17">\s*<input type="hidden" name="scope" value="occurrence">/);
  assert.match(confirmation, /<button class="delete-event" type="submit">Delete occurrence<\/button>/);
  assert.equal(path, cancel);
  assert.equal(linksOf(confirmation).find(({ name }) => name === "Cancel")?.href, details);
  assert.equal(cancelled.status, 303);
  const receipt = cancelled.headers.get("location") ?? "";
  assert.match(receipt, /^\/wall\/calendar\?month=2027-06&saved=/);
  const june = await (await send(receipt, wall)).text();
  assert.match(june, /<p class="receipt" role="status">Occurrence cancelled\.<\/p>/);
  assert.deepEqual(datesShowing(june, "Piano lesson"), lessonDates.filter((date) => date !== "2027-06-17"));
  assert.deepEqual(Object.keys(cardsByDate(june)), lessonDates.filter((date) => date !== "2027-06-17"));
  assert.deepEqual(storedExceptions(directory), [{
    series_id: lesson, original_date: "2027-06-17", cancelled: 1, starts_at: null, ends_at: null, title: null, notes: null, location: null,
  }]);
  // The series is otherwise untouched.
  assert.deepEqual(storedEvents(directory), before);
});

test("after every occurrence of a series with a count is cancelled, the series is still stored, and the month view shows none of its occurrences", async (t) => {
  const fixture = await seriesFixture(t);
  const { send, post, wall, directory } = fixture;
  const practice = "77777777-7777-4777-8777-777777777774";
  assert.equal((await post("/wall/events", { ...lessonDraft, title: "Practice", requestId: practice, repeats: "daily", ends: "after-count", count: "3" }, wall)).status, 303);
  const june = async () => (await send("/wall/calendar?month=2027-06", wall)).text();
  assert.deepEqual(datesShowing(await june(), "Practice"), ["2027-06-10", "2027-06-11", "2027-06-12"]);

  for (const date of ["2027-06-10", "2027-06-11", "2027-06-12"]) {
    assert.equal((await cancelOccurrence(fixture, practice, date)).status, 303, date);
  }

  // No fourth date takes the place of a cancelled one, in June or later.
  assert.deepEqual(datesShowing(await june(), "Practice"), []);
  assert.deepEqual(datesShowing(await (await send("/wall/calendar?month=2027-07", wall)).text(), "Practice"), []);
  assert.deepEqual(storedEvents(directory).filter(({ id }) => id === practice).map((row) => ({ ...row })), [{
    id: practice, kind: "timed", starts_at: "2027-06-10T21:00:00.000Z", ends_at: "2027-06-10T22:00:00.000Z", title: "Practice",
    recurrence_frequency: "daily", recurrence_weekdays: null, recurrence_end_date: null, recurrence_count: 3,
  }]);
  assert.equal(storedExceptions(directory).filter((row) => row.series_id === practice && row.cancelled === 1).length, 3);
  // The other series is as it was.
  assert.deepEqual(datesShowing(await june(), "Piano lesson"), lessonDates);
});

test("a request for the details of a cancelled occurrence, or for a date on which the series has no occurrence, is answered as missing, and so is its form, its confirmation and a change posted to either", async (t) => {
  const fixture = await seriesFixture(t);
  const { send, post, wall, lesson, directory } = fixture;
  const { fields } = await openOccurrenceForm(fixture, "2027-06-21");
  assert.equal((await cancelOccurrence(fixture, lesson, "2027-06-17")).status, 303);
  const stored = storedExceptions(directory);
  const revision = seriesRevision(await (await send(occurrenceAddresses(lesson, "2027-06-21").details, wall)).text());

  // June 17 was cancelled, and the series has no occurrence on Tuesday June 15.
  for (const date of ["2027-06-17", "2027-06-15"]) {
    const { details, edit, cancel } = occurrenceAddresses(lesson, date);
    for (const address of [details, edit, cancel]) {
      const answered = await send(address, wall);
      assert.equal(answered.status, 404, address);
      const page = await answered.text();
      assert.match(page, /<h1>Occurrence no longer available<\/h1>/, address);
      assert.doesNotMatch(page, /Piano lesson|<form/, address);
    }
    const change = { ...fields, ...recital, revision, occurrence: date };
    assert.equal((await post(edit, change, wall)).status, 404, date);
    assert.equal((await post(cancel, change, wall)).status, 404, date);
  }
  assert.deepEqual(storedExceptions(directory), stored);
  assert.equal(seriesRevision(await (await send(occurrenceAddresses(lesson, "2027-06-21").details, wall)).text()), revision);
});

test("two wall displays open occurrence forms for different occurrences of one series, and after the first saves the second's post is refused: the reply shows the second's draft as typed and the current state, and nothing is stored", async (t) => {
  const fixture = await seriesFixture(t);
  const { post, wall, pairWall, lesson, directory } = fixture;
  const otherWall = await pairWall();
  const first = await openOccurrenceForm(fixture, "2027-06-17", wall);
  const second = await openOccurrenceForm(fixture, "2027-06-21", otherWall);
  assert.equal(first.fields.revision, second.fields.revision);
  const draft = { title: "My stale draft", startsAt: "2027-06-22T10:15", endsAt: "2027-06-22T11:45", location: "Library", notes: "Second display's notes" };

  assert.equal((await post(first.path, { ...first.fields, ...recital }, wall)).status, 303);
  const stored = storedExceptions(directory);
  const refused = await post(second.path, { ...second.fields, ...draft }, otherWall);

  assert.equal(refused.status, 409);
  const page = await refused.text();
  assert.match(page, /Another wall display changed this series\. Review the current occurrence before saving your changes\./);
  // The draft as typed.
  assert.match(page, /name="title" required maxlength="120" value="My stale draft"/);
  assert.match(page, /name="startsAt" required value="2027-06-22T10:15"/);
  assert.match(page, /name="endsAt" required value="2027-06-22T11:45"/);
  assert.match(page, /name="location" maxlength="160" value="Library"/);
  assert.match(page, />\nSecond display's notes<\/textarea>/);
  // The current state: the occurrence this form is about, as the series has it now, and the series' revision now.
  assert.match(page, /<h2>Current occurrence<\/h2>\s*<p><strong>Piano lesson<\/strong><\/p>\s*<p>Native calendar<\/p>\s*<p>Jun 21, 2027, 4:00\s[–-]\s5:00\sPM \(America\/Chicago\)<\/p>/);
  const current = eventForm(page);
  assert.notEqual(current.revision, second.fields.revision);
  assert.deepEqual(storedExceptions(directory), stored);
  assert.equal(stored.length, 1);

  // A cancellation confirmed on the old revision is refused the same way, and the reviewed draft can then be saved.
  const staleCancellation = await post(occurrenceAddresses(lesson, "2027-06-24").cancel,
    { month: "2027-06", event: lesson, revision: second.fields.revision, occurrence: "2027-06-24", scope: "occurrence" }, otherWall);
  assert.equal(staleCancellation.status, 409);
  const reviewed = await staleCancellation.text();
  assert.match(reviewed, /Another wall display changed this series\. Review the current occurrence before confirming deletion\./);
  assert.match(reviewed, /<h2>Piano lesson<\/h2>\s*<p>Native calendar<\/p>\s*<p>Jun 24, 2027/);
  assert.equal(eventForm(reviewed).revision, current.revision);
  assert.deepEqual(storedExceptions(directory), stored);
  assert.equal((await post(current.path, { ...second.fields, ...draft, revision: current.revision }, otherWall)).status, 303);
  assert.deepEqual(storedExceptions(directory).map((row) => row.original_date), ["2027-06-17", "2027-06-21"]);
});

test("a snapshot request with occurrence is answered current while nothing changed, changed after any occurrence of the same series is changed or cancelled, and missing for a cancelled occurrence, with the keys and version the reply had", async (t) => {
  const fixture = await seriesFixture(t);
  const { send, wall, lesson } = fixture;
  const keys = ["version", "title", "month", "calendarHtml", "refreshedAt", "expiresAt", "householdTimezone", "canEdit", "revision", "appearance", "idleSettings", "eventState", "perimeterHtml"];
  const revisionNow = async () => seriesRevision(await (await send(occurrenceAddresses(lesson, "2027-06-14").details, wall)).text());
  const ask = async (date: string, revision: string) =>
    JSON.parse(await (await send(`/wall/snapshot?event=${lesson}&month=2027-06&occurrence=${date}&revision=${revision}`, wall)).text());
  const opened = await revisionNow();

  const untouched = await ask("2027-06-14", opened);
  assert.equal((await changeOccurrence(fixture, "2027-06-17", recital)).status, 303);
  const afterChange = await ask("2027-06-14", opened);
  const afterChangeRevision = await revisionNow();
  const reopened = await ask("2027-06-14", afterChangeRevision);
  // The changed occurrence is asked about by its original date, and exists at the series' revision.
  const changedOccurrence = await ask("2027-06-17", afterChangeRevision);
  assert.equal((await cancelOccurrence(fixture, lesson, "2027-06-21")).status, 303);
  const afterCancellation = await ask("2027-06-14", afterChangeRevision);
  const cancelled = await ask("2027-06-21", await revisionNow());
  const cancelledAtOldRevision = await ask("2027-06-21", opened);

  assert.deepEqual([untouched, afterChange, reopened, changedOccurrence, afterCancellation, cancelled, cancelledAtOldRevision].map((reply) => reply.eventState),
    ["current", "changed", "current", "current", "changed", "missing", "missing"]);
  for (const reply of [untouched, afterChange, reopened, changedOccurrence, afterCancellation, cancelled, cancelledAtOldRevision]) {
    assert.deepEqual(Object.keys(reply), keys);
    assert.equal(reply.version, 1);
    assert.equal(reply.canEdit, true);
  }
  // The calendar the reply carries shows the replacement and leaves the cancelled occurrence out.
  assert.deepEqual(Object.keys(cardsByDate(cancelled.calendarHtml)), ["2027-06-10", "2027-06-14", "2027-06-18", "2027-06-24", "2027-06-28"]);
});

test("a wall display whose calendar is no longer wall-editable is refused when it posts an occurrence change or cancellation, and nothing is stored", async (t) => {
  const fixture = await seriesFixture(t);
  const { send, post, wall, admin, lesson, directory, setAccess } = fixture;
  const { path, fields } = await openOccurrenceForm(fixture, "2027-06-17");
  const { cancel, edit } = occurrenceAddresses(lesson, "2027-06-17");
  const change = { ...fields, ...recital };
  const cancellation = { month: "2027-06", event: lesson, revision: fields.revision, occurrence: "2027-06-17", scope: "occurrence" };
  const revision = fields.revision;

  for (const [visibility, wallEditing] of [["public", false], ["busy-only", true], ["hidden", true]] as const) {
    await setAccess(visibility, wallEditing);
    for (const [address, posted] of [[path, change], [cancel, cancellation]] as const) {
      for (const accept of ["text/html", "application/json"]) {
        const refused = await fixture.app.handle(new Request(origin + address, {
          method: "POST", headers: { Origin: origin, Cookie: wall, Accept: accept }, body: new URLSearchParams(posted),
        }));
        assert.equal(refused.status, 403, `${address} with ${visibility} as ${accept}`);
        assert.equal(refused.headers.get("location"), null);
        assert.doesNotMatch(await refused.text(), /Piano lesson|Recital|"location"/, `${address} with ${visibility}`);
      }
    }
    assert.equal((await send(edit, wall)).status, 403, visibility);
    assert.equal((await send(cancel, wall)).status, 403, visibility);
  }
  await setAccess("public", true);
  // A display that is not paired, a request from another origin, and a display whose pairing was revoked.
  assert.equal((await post(path, change, "")).status, 403);
  assert.equal((await post(path, change, wall, "https://other.example")).status, 403);
  assert.equal((await post("/admin/displays/revoke", { displayId: "1" }, admin)).status, 303);
  assert.equal((await post(path, change, wall)).status, 403);
  assert.equal((await post(cancel, cancellation, wall)).status, 403);

  assert.deepEqual(storedExceptions(directory), []);
  const other = await fixture.pairWall();
  assert.equal(seriesRevision(await (await send(occurrenceAddresses(lesson, "2027-06-17").details, other)).text()), revision);
});

test("a changed occurrence and a cancelled occurrence persist across a server restart", async (t) => {
  const fixture = await seriesFixture(t);
  const { send, wall, lesson, directory, restart } = fixture;
  assert.equal((await changeOccurrence(fixture, "2027-06-17", recital)).status, 303);
  assert.equal((await cancelOccurrence(fixture, lesson, "2027-06-21")).status, 303);
  const before = { june: cardsByDate(await (await send("/wall/calendar?month=2027-06", wall)).text()), stored: storedExceptions(directory) };

  restart();

  const june = cardsByDate(await (await send("/wall/calendar?month=2027-06", wall)).text());
  assert.deepEqual(june, before.june);
  assert.deepEqual(Object.keys(june), ["2027-06-10", "2027-06-14", "2027-06-18", "2027-06-24", "2027-06-28"]);
  assert.equal(june["2027-06-18"][0].title, "Recital");
  assert.deepEqual(storedExceptions(directory), before.stored);
  assert.match(withoutCalendarBehind(await (await send(occurrenceAddresses(lesson, "2027-06-17").details, wall)).text()), /differs from the series/);
  assert.equal((await send(occurrenceAddresses(lesson, "2027-06-21").details, wall)).status, 404);
});

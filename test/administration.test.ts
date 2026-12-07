import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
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

function householdFixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  let app = openAdministration({ directory, origin });
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    get app() { return app; },
    directory,
    restart() {
      app.close();
      app = openAdministration({ directory, origin });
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
  assert.match(busy, /Read-only/);
  // The month view's one layout check: a card sits in its day's cell and carries the occurrence's start and end.
  // Which dates and clock times an occurrence has is asserted as table rows in test/event-timing.test.ts.
  assert.match(busy, new RegExp([
    'datetime="2027-05-14">14</time>', '<ul class="events"><li><strong>Busy</strong><div class="event-timing">',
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
  assert.match(hidden, /Read-only/);
  assert.doesNotMatch(hidden, /Busy|Private event|2027-05-15T04:00:00.000Z/);

  const concealed = await (await send(snapshotPath, wall)).json();
  assert.doesNotMatch(concealed.calendarHtml, /Busy|Private event|2027-05-15T04:00:00.000Z/);

  await post("/admin/calendar", { visibility: "public", wallEditing: "on" }, admin);
  const full = await (await send("/wall/calendar?month=2027-05", wall)).text();
  assert.match(full, /Wall editing permitted/);
  assert.match(full, /Private event/);
  assert.match(full, /Private notes/);
  assert.match(full, /Private place/);
  assert.doesNotMatch(full, /Malformed event/);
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
      /<p class="error" role="alert">Choose a valid start and end in the selected timezone\.<\/p>/],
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
  assert.equal(month.match(/Family picnic/g)?.length, 1);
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
  assert.match(await send("/wall", expired.cookie), /Server URL/);
  const { code, cookie } = await startPairing();
  assert.equal((await post("/admin/displays", { code }, admin)).status, 303);

  const december = await send("/wall/calendar", cookie);
  assert.match(december, /<h1>December 2025<\/h1>/);
  assert.match(december, /aria-current="date"[^>]*datetime="2025-12-31"/);
  assert.match(december, /href="\/wall\/calendar\?month=2026-01"[^>]*>Next month/);
  const january = await send("/wall/calendar?month=2026-01", cookie);
  assert.match(january, /<h1>January 2026<\/h1>/);
  assert.match(january, /href="\/wall\/calendar\?month=2025-12"[^>]*>Previous month/);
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

async function nativeEventFixture(t: TestContext) {
  const fixture = householdFixture(t);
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

function linkTo(page: string, name: string) {
  const link = Array.from(page.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([^<]+)<\/a>/g))
    .find((match) => match[2] === name)?.[1];
  assert.ok(link, `Expected a link to ${name}`);
  return link.replaceAll("&amp;", "&");
}

test("each day of an event across midnight names its details disclosure after its own title link", async (t) => {
  const { send, post, wall } = await nativeEventFixture(t);
  assert.equal((await post("/wall/events", {
    requestId: "5d0c7f0e-6a55-4c1e-9d55-0a4a1c0e7b11", title: "Night shift", notes: "Bring a lamp", kind: "timed",
    timezone: "America/Chicago", startsAt: "2027-05-20T22:00", endsAt: "2027-05-21T02:00", month: "2027-05",
  }, wall)).status, 303);
  const month = await (await send("/wall/calendar?month=2027-05", wall)).text();
  const ids = Array.from(month.matchAll(/ id="([^"]+)"/g), (match) => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  const disclosures = Array.from(month.matchAll(/<summary id="([^"]+)" aria-labelledby="([^" ]+) ([^"]+)">Details<\/summary>/g));
  // The picnic on May 14, and the night shift on May 20 and May 21.
  assert.equal(disclosures.length, 3);
  const titles = disclosures.map(([, disclosure, title, self]) => {
    assert.equal(self, disclosure);
    return month.match(new RegExp(`<a id="${title}" [^>]*>([^<]+)</a>`))?.[1];
  });
  assert.deepEqual(titles, ["Family picnic", "Night shift", "Night shift"]);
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

test("a saved all-day range remains viewable and cannot be shortened by the single-date editor", async (t) => {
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
  assert.doesNotMatch(page, />Edit</);
  const edit = details.replace("/view?", "/edit?");
  assert.equal((await send(edit, wall)).status, 409);
  assert.equal((await post(edit, { ...original, title: "New details" }, wall)).status, 409);
  assert.match(await (await send(details, wall)).text(), /May 14.*16, 2027/);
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
  assert.equal(june.match(/Summer picnic/g)?.length, 1);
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
    const page = await refused.text();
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
      title: page.match(/<h1>([^<]+)<\/h1>/)?.[1],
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

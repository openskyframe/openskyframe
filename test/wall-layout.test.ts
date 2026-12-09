// The household's layout of the wall display, as far as it is stored so far: the navigation bar's position, and the
// destinations the bar leads to. Requests to the application's handler; what is observed is the next calendar page
// and the next snapshot reply.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { recordedDatabase } from "./database-recording.ts";
import { privateDataDirectory, recordedPasswordCost, recordedWall, writeDatabase } from "./recorded-household.ts";
import { origin, password } from "./series-fixture.ts";

type Options = Parameters<typeof openAdministration>[0];
type Application = ReturnType<typeof openAdministration>;

function requests(application: () => Application) {
  return {
    send: (path: string, cookie = "") => application().handle(new Request(origin + path, { headers: { Cookie: cookie } })),
    post: (path: string, fields: Record<string, string>, cookie = "") => application().handle(new Request(origin + path, {
      method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
    })),
  };
}

const cookieOf = (response: Response) => response.headers.get("set-cookie")?.split(";")[0] ?? "";

/** A claimed household with one paired wall display and its administrator signed in, which a test may restart. */
async function household(t: TestContext, options: Partial<Options> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const open = () => openAdministration({ directory, origin, passwordCost: recordedPasswordCost, ...options });
  let app = open();
  t.after(() => app.close());
  const { send, post } = requests(() => app);
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = cookieOf(await post("/sign-in", { password }));
  const wall = cookieOf(await post("/wall/connect", { serverUrl: origin + "/" }));
  const waiting = await (await send("/wall", wall)).text();
  await post("/admin/displays", { code: waiting.match(/<code>([A-F0-9-]+)<\/code>/)?.[1] ?? "" }, admin);
  return {
    send, post, admin, wall,
    async calendar(path = "/wall/calendar?month=2027-06") {
      const response = await send(path, wall);
      assert.equal(response.status, 200);
      return response.text();
    },
    async snapshot() {
      const response = await send("/wall/snapshot?month=2027-06", wall);
      assert.equal(response.status, 200);
      return response.json() as Promise<{ calendarHtml: string; revision: string }>;
    },
    moveNavigationBar(position: string, cookie = admin) {
      return post("/admin/layout/navigation", { position }, cookie);
    },
    restart() {
      app.close();
      app = open();
    },
  };
}

/** The navigation bar of a page, and where it sits in the document beside the calendar's centre. */
function navigationBarOf(page: string) {
  const bars = Array.from(page.matchAll(/<nav class="navigation-bar"[^>]*>[\s\S]*?<\/nav>/g));
  assert.equal(bars.length, 1, "Expected one navigation bar");
  const [bar] = bars;
  const centre = page.indexOf("<main");
  return {
    markup: bar[0],
    place: bar.index < centre ? "before the calendar" : "after the calendar",
    name: bar[0].match(/aria-label="([^"]*)"/)?.[1],
    links: Array.from(bar[0].matchAll(/<a href="([^"]*)"([^>]*)>([^<]*)<\/a>/g), ([, href, attributes, label]) =>
      ({ href, label, current: /aria-current="page"/.test(attributes) })),
  };
}

test("a household that has stored no layout gets the calendar page with one navigation bar after the calendar, holding the calendar marked as current, named apart from the calendar's own navigation", async (t) => {
  const home = await household(t);

  const page = await home.calendar();
  const bar = navigationBarOf(page);

  assert.equal(bar.place, "after the calendar");
  assert.deepEqual(bar.links, [{ href: "/wall/calendar", label: "Calendar", current: true }]);
  const calendarNavigation = page.match(/<nav aria-label="([^"]*)">/)?.[1];
  assert.equal(calendarNavigation, "Calendar navigation");
  assert.ok(bar.name);
  assert.notEqual(bar.name, calendarNavigation);
});

test("the first focusable element of the calendar page is a skip link whose target is the centre", async (t) => {
  const home = await household(t);

  const page = await home.calendar();
  const firstFocusable = page.slice(page.indexOf("<body")).match(/<(a|button|input|select|textarea|summary)\b[^>]*>/)?.[0] ?? "";
  const target = firstFocusable.match(/href="#([^"]+)"/)?.[1];

  assert.ok(target, `Expected a skip link first, found ${firstFocusable}`);
  assert.match(page, new RegExp(`<main id="${target}"[ >]`));
});

test("posting the position top with an administrator session stores it, and the next calendar page has the bar before the calendar", async (t) => {
  const home = await household(t);

  const response = await home.moveNavigationBar("top");

  assert.equal(response.status, 303);
  assert.equal(navigationBarOf(await home.calendar()).place, "before the calendar");
  assert.equal(navigationBarOf(await home.calendar("/wall/calendar?month=2027-07")).place, "before the calendar");
});

test("posting a position without an administrator session is answered 403, and an unknown position is refused, and neither stores anything", async (t) => {
  const home = await household(t);

  assert.equal((await home.moveNavigationBar("top", "")).status, 403);
  assert.equal((await home.moveNavigationBar("top", home.wall)).status, 403);
  const unknown = await home.moveNavigationBar("left");
  assert.equal(unknown.status, 400);
  assert.match(await unknown.text(), /Choose top or bottom for the navigation bar\./);

  assert.equal(navigationBarOf(await home.calendar()).place, "after the calendar");
  const before = await home.snapshot();
  assert.equal((await home.moveNavigationBar("")).status, 400);
  assert.equal((await home.snapshot()).revision, before.revision);
});

test("the household administration page offers the navigation bar's position with the stored one chosen", async (t) => {
  const home = await household(t);
  const chosen = async () => (await (await home.send("/admin", home.admin)).text())
    .match(/<select name="position">[\s\S]*?<option value="([^"]+)" selected>/)?.[1];

  assert.equal(await chosen(), "bottom");
  await home.moveNavigationBar("top");
  assert.equal(await chosen(), "top");
});

test("the navigation bar's position survives closing and reopening the household's data", async (t) => {
  const home = await household(t);
  await home.moveNavigationBar("top");

  home.restart();

  assert.equal(navigationBarOf(await home.calendar()).place, "before the calendar");
});

test("the revision in the snapshot reply differs before and after the navigation bar moves, with the calendar unchanged", async (t) => {
  const home = await household(t);
  const before = await home.snapshot();

  await home.moveNavigationBar("top");
  const moved = await home.snapshot();
  await home.moveNavigationBar("bottom");
  const movedBack = await home.snapshot();

  assert.equal(moved.calendarHtml, before.calendarHtml);
  assert.notEqual(moved.revision, before.revision);
  assert.notEqual(movedBack.revision, moved.revision);
  // The page carries the revision the reply does, so a page shown before the move is told to reload.
  assert.match(await home.calendar(), new RegExp(`data-calendar-revision="${movedBack.revision}"`));
});

test("a destination registered as turned off is absent from the navigation bar, and those turned on follow the calendar in their declared order", async (t) => {
  const home = await household(t, {
    navigationDestinations: [
      { name: "meals", label: "Meals", address: "/wall/meals", order: 30, turnedOn: () => true },
      { name: "chores", label: "Chores", address: "/wall/chores", order: 10, turnedOn: () => true },
      { name: "lists", label: "Lists", address: "/wall/lists", order: 20, turnedOn: () => false },
    ],
  });

  assert.deepEqual(navigationBarOf(await home.calendar()).links, [
    { href: "/wall/calendar", label: "Calendar", current: true },
    { href: "/wall/chores", label: "Chores", current: false },
    { href: "/wall/meals", label: "Meals", current: false },
  ]);
});

test("a database at the schema version before the layout is brought forward at start and shows the navigation bar at the bottom", async (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-8"));
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());

  const response = await requests(() => app).send("/wall/calendar?month=2027-06", recordedWall);

  assert.equal(response.status, 200);
  assert.equal(navigationBarOf(await response.text()).place, "after the calendar");
});

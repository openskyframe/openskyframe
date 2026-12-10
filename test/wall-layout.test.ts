// The household's layout of the wall display, as far as it is stored so far: the navigation bar's position, and the
// destinations the bar leads to. Requests to the application's handler; what is observed is the next calendar page
// and the next snapshot reply.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { defaultRegions, prepareWallLayout, type RegionLayout, type RegionName } from "../src/wall-layout.ts";
import { registeredWidgetTypes, type WidgetType } from "../src/wall-widgets.ts";
import { recordedDatabase } from "./database-recording.ts";
import { pressed } from "./layout-editor-form.ts";
import { privateDataDirectory, recordedPasswordCost, recordedWall, withDatabase, writeDatabase } from "./recorded-household.ts";
import { origin, password } from "./series-fixture.ts";

type Options = Parameters<typeof openAdministration>[0];
type Application = ReturnType<typeof openAdministration>;

function requests(application: () => Application) {
  return {
    send: (path: string, cookie = "") => application().handle(new Request(origin + path, { headers: { Cookie: cookie } })),
    post: (path: string, fields: Record<string, string> | [string, string][], cookie = "") => application().handle(new Request(origin + path, {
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
    async snapshot(month = "2027-06") {
      const response = await send(`/wall/snapshot?month=${month}`, wall);
      assert.equal(response.status, 200);
      return response.json() as Promise<{ version: number; calendarHtml: string; revision: string; perimeterHtml: string }>;
    },
    /** Moves the navigation bar in the layout editor and saves, as the administrator does. */
    async moveNavigationBar(position: string, cookie = admin) {
      const editor = await (await send("/admin/layout", admin)).text();
      return post("/admin/layout", pressed(editor, "Save wall layout", { navigation: position }), cookie);
    },
    restart() {
      app.close();
      app = open();
    },
    /** Stores the regions given directly in the household's data, as the layout editor will, while the server is stopped. */
    storeRegions(regions: Partial<Record<RegionName, RegionLayout>>) {
      app.close();
      withDatabase(directory, (database) => prepareWallLayout(database).storeRegions({ ...defaultRegions, ...regions }));
      app = open();
    },
    /** Stores events directly in the household's native calendar, as another writer of the household database would. */
    storeEvents(statements: string) {
      withDatabase(directory, (database) => database.exec(statements));
    },
    setVisibility(visibility: string) {
      return post("/admin/calendar", { visibility }, admin);
    },
    /** The layout as it is stored, read while the server is stopped. */
    storedLayout() {
      app.close();
      const layout = withDatabase(directory, (database) => prepareWallLayout(database).read());
      app = open();
      return layout;
    },
  };
}

/** The regions of a page, each with its accessible name and its widgets' types, states and headings, in document order. */
function regionsOf(page: string) {
  return Array.from(page.matchAll(/<aside class="region" data-region="([^"]+)"[^>]*aria-label="([^"]+)">([\s\S]*?)<\/aside>/g), ([, region, name, content]) => ({
    region, name,
    widgets: Array.from(content.matchAll(/<section class="widget" data-widget="([^"]+)"[^>]*data-widget-state="([^"]+)" aria-labelledby="([^"]+)"><p class="widget-title" id="\3">([\s\S]*?)<\/p>([\s\S]*?)<\/section>/g),
      ([, type, state, , heading, body]) => ({
        type, state, heading: heading.replace(/<[^>]*>/g, ""), body,
        headingLink: heading.match(/^<a href="([^"]*)" aria-label="([^"]*)">/)?.slice(1, 3) ?? null,
      })),
  }));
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

test("a household that has stored no layout gets the calendar page with one navigation bar after the calendar, holding the calendar marked as current and the registered Chores, Lists and Meals, named apart from the calendar's own navigation", async (t) => {
  const home = await household(t);

  const page = await home.calendar();
  const bar = navigationBarOf(page);

  assert.equal(bar.place, "after the calendar");
  assert.deepEqual(bar.links, [
    { href: "/wall/calendar", label: "Calendar", current: true },
    { href: "/wall/chores", label: "Chores", current: false },
    { href: "/wall/lists", label: "Lists", current: false },
    { href: "/wall/meals", label: "Meals", current: false },
  ]);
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
  assert.match(await unknown.text(), /There is no navigation bar position named “left”: choose top or bottom\./);

  assert.equal(navigationBarOf(await home.calendar()).place, "after the calendar");
  const before = await home.snapshot();
  assert.equal((await home.moveNavigationBar("")).status, 400);
  assert.equal((await home.snapshot()).revision, before.revision);
});

test("the layout editor offers the navigation bar's position with the stored one chosen", async (t) => {
  const home = await household(t);
  const chosen = async () => (await (await home.send("/admin/layout", home.admin)).text())
    .match(/<select name="navigation">[\s\S]*?<option value="([^"]+)" selected>/)?.[1];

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

test("the default calendar page has one right region, named as a landmark, holding the clock, Up next and the agenda in that order, each headed by its display title, and no other region", async (t) => {
  const home = await household(t);

  const regions = regionsOf(await home.calendar());

  assert.deepEqual(regions.map(({ region, name, widgets }) => ({ region, name, widgets: widgets.map(({ type, heading }) => ({ type, heading })) })), [
    { region: "right", name: "Right region", widgets: [{ type: "clock", heading: "Clock" }, { type: "upcoming", heading: "Up next" }, { type: "agenda", heading: "Today" }] },
  ]);
});

test("the clock's markup holds the household date and no time text, says it shows the date, and is a link to the calendar's current month", async (t) => {
  // 11:30 PM on June 9 in Chicago is June 10 in UTC: the date is the household's.
  const home = await household(t, { now: () => Date.UTC(2027, 5, 10, 4, 30) });

  const [{ widgets: [clock] }] = regionsOf(await home.calendar());

  assert.equal(clock.body, '<a class="clock" href="/wall/calendar" data-clock="America/Chicago" data-clock-shows="date"><time class="clock-time" data-clock-time hidden></time>'
    + '<time class="clock-date" data-clock-date datetime="2027-06-09">Wednesday, June 9</time></a>');
});

test("a registered widget type whose rendering throws is shown in that widget's error state with visible text, beside the other widgets and the calendar, and the page answers 200", async (t) => {
  const broken: WidgetType = {
    type: "broken", title: "Broken", fits: { column: { small: 1 } }, options: [], available: () => true, keptWhileDisconnected: false,
    examples: [], render: () => { throw new Error("rendering failed"); },
  };
  const home = await household(t, { widgetTypes: [...registeredWidgetTypes, broken], now: () => Date.UTC(2027, 5, 10, 17) });
  home.storeRegions({ right: { on: true, size: "medium", placements: [
    { type: "broken", size: "small", options: {} }, { type: "clock", size: "medium", options: {} },
  ] } });

  const page = await home.calendar();

  const [{ widgets }] = regionsOf(page);
  assert.deepEqual(widgets.map(({ type, state, body }) => ({ type, state, text: body.replace(/<[^>]*>/g, "") })), [
    { type: "broken", state: "error", text: "Broken could not be shown." },
    { type: "clock", state: "ready", text: "Thursday, June 10" },
  ]);
  assert.match(page, /<table aria-label="June 2027 calendar">/);
});

test("a placement whose type is not registered is rendered as nothing and stays in the stored layout", async (t) => {
  const home = await household(t);
  const placements = [{ type: "chores", size: "medium", options: { which: "kitchen" } }, { type: "clock", size: "small", options: {} }] as const;
  home.storeRegions({ left: { on: true, size: "wide", placements }, right: { on: false, size: "medium", placements: [] } });

  const regions = regionsOf(await home.calendar());

  assert.deepEqual(regions.map(({ region, widgets }) => ({ region, types: widgets.map(({ type }) => type) })), [{ region: "left", types: ["clock"] }]);
  assert.deepEqual(home.storedLayout().regions.left.placements, placements);
});

test("storing regions changes the revision the calendar page and the snapshot reply carry, and they agree", async (t) => {
  const home = await household(t);
  const before = await home.snapshot();

  home.storeRegions({ right: { on: true, size: "wide", placements: [{ type: "clock", size: "small", options: {} }] } });
  const after = await home.snapshot();

  assert.equal(after.calendarHtml, before.calendarHtml);
  assert.notEqual(after.revision, before.revision);
  assert.match(await home.calendar(), new RegExp(`data-calendar-revision="${after.revision}"`));
});

test("the calendar page with its regions has no style attribute and no style block beyond those it has without them, and the same content security policy", async (t) => {
  const home = await household(t);
  const withRegions = await home.send("/wall/calendar?month=2027-06", home.wall);
  const regionsPage = await withRegions.text();
  home.storeRegions({ right: { on: false, size: "medium", placements: [] } });
  const without = await home.send("/wall/calendar?month=2027-06", home.wall);
  const plainPage = await without.text();
  const styleBlocks = (page: string) => Array.from(page.matchAll(/<style[^>]*>[\s\S]*?<\/style>/g), ([block]) => block);

  assert.equal(regionsOf(regionsPage).length, 1);
  assert.equal(regionsOf(plainPage).length, 0);
  assert.doesNotMatch(regionsPage, /\sstyle=/);
  assert.deepEqual(styleBlocks(regionsPage), styleBlocks(plainPage));
  assert.equal(withRegions.headers.get("content-security-policy"), without.headers.get("content-security-policy"));
});

test("a household database from before the regions is brought forward at start, keeps its navigation bar at the top and shows the default right region", async (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-9"));
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());

  const response = await requests(() => app).send("/wall/calendar?month=2027-06", recordedWall);

  assert.equal(response.status, 200);
  const page = await response.text();
  assert.equal(navigationBarOf(page).place, "before the calendar");
  assert.deepEqual(regionsOf(page).map(({ region, widgets }) => ({ region, types: widgets.map(({ type }) => type) })), [{ region: "right", types: ["clock", "upcoming", "agenda"] }]);
});

// Noon on Thursday, June 10, 2027, in Chicago.
const noon = () => Date.UTC(2027, 5, 10, 17);
const dentistId = "3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b";
const pianoId = "5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e";
// A dentist's appointment at 9:00 AM tomorrow, and a piano lesson every day at 4:00 PM from yesterday.
const dentistAndPiano = `
  INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
  VALUES ('${dentistId}', 'timed', '2027-06-11T14:00:00.000Z', '2027-06-11T15:00:00.000Z', 'Dentist', 'Bring forms', 'Main Street', 'America/Chicago');
  INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone,
    recurrence_frequency, recurrence_weekdays, recurrence_end_date, recurrence_count)
  VALUES ('${pianoId}', 'timed', '2027-06-09T21:00:00.000Z', '2027-06-09T22:00:00.000Z', 'Piano lesson', '', '', 'America/Chicago',
    'daily', NULL, NULL, NULL);`;

/** A page's markup without its script, which is the same on every wall page. */
const markupOf = (page: string) => page.replace(/<script>[\s\S]*?<\/script>/g, "");

/** The Up next widget of a page: its entries, each with whether it is shown, its link, its text and whether it carries the repeat marker. */
function upNextOf(page: string) {
  const widget = regionsOf(page).flatMap(({ widgets }) => widgets).find(({ type }) => type === "upcoming");
  assert.ok(widget, "Expected the Up next widget");
  const entries = Array.from(widget.body.matchAll(/<li ([^>]*)>([\s\S]*?)<\/li>/g), ([, attributes, entry]) => ({
    shown: !/\shidden(?=[\s>]|$)/.test(` ${attributes}`),
    link: entry.match(/<a [^>]*href="([^"]*)"/)?.[1]?.replaceAll("&amp;", "&"),
    text: entry.replace(/<span[^>]*\shidden[^>]*>[^<]*<\/span>/g, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim(),
    repeats: entry.includes('aria-label="Repeats"'),
  }));
  return { ...widget, entries, shown: entries.filter(({ shown }) => shown) };
}

test("on a public calendar each shown entry of Up next links to its occurrence's details, with the occurrence's date for a series, and a series carries the repeat marker", async (t) => {
  const home = await household(t, { now: noon });
  home.storeEvents(dentistAndPiano);

  const { shown } = upNextOf(await home.calendar());

  assert.deepEqual(shown.map(({ link, text, repeats }) => ({ link, text: text.replace(/\s/g, " "), repeats })), [
    { link: `/wall/events/view?event=${pianoId}&month=2027-06&occurrence=2027-06-10`, text: "Today 4:00 PM – 5:00 PM Piano lesson ↻", repeats: true },
    { link: `/wall/events/view?event=${dentistId}&month=2027-06`, text: "Tomorrow 9:00 AM – 10:00 AM Dentist", repeats: false },
    { link: `/wall/events/view?event=${pianoId}&month=2027-06&occurrence=2027-06-11`, text: "Tomorrow 4:00 PM – 5:00 PM Piano lesson ↻", repeats: true },
    { link: `/wall/events/view?event=${pianoId}&month=2027-06&occurrence=2027-06-12`, text: "Saturday, June 12 4:00 PM – 5:00 PM Piano lesson ↻", repeats: true },
  ]);
  for (const { link } of shown) assert.equal((await home.send(link ?? "", home.wall)).status, 200, link);
});

test("on a busy-only calendar each entry of Up next says Busy with its time, and has no link, and the page has no title and no repeat marker anywhere", async (t) => {
  const home = await household(t, { now: noon });
  home.storeEvents(dentistAndPiano);
  assert.equal((await home.setVisibility("busy-only")).status, 303);

  const page = await home.calendar();
  const { entries, shown } = upNextOf(page);

  assert.deepEqual(shown.map(({ text }) => text.replace(/\s/g, " ")), [
    "Today 4:00 PM – 5:00 PM Busy", "Tomorrow 9:00 AM – 10:00 AM Busy", "Tomorrow 4:00 PM – 5:00 PM Busy", "Saturday, June 12 4:00 PM – 5:00 PM Busy",
  ]);
  assert.ok(entries.every(({ link }) => link === undefined));
  // The markup, without the script every wall page carries.
  assert.doesNotMatch(markupOf(page), /Dentist|Piano lesson|Repeats|↻|events\/view/);
});

test("on a hidden calendar Up next says Nothing coming up, and the page holds no title, time or count of the hidden events", async (t) => {
  const home = await household(t, { now: noon });
  home.storeEvents(dentistAndPiano);
  assert.equal((await home.setVisibility("hidden")).status, 303);

  const page = await home.calendar();
  const widget = upNextOf(page);

  assert.equal(widget.state, "empty");
  assert.deepEqual(widget.entries, []);
  assert.equal(widget.body.replace(/<[^>]*>/g, ""), "Nothing coming up.");
  assert.doesNotMatch(markupOf(page), /Dentist|Piano lesson|Busy|4:00|9:00|2027-06-11T|data-entry/);
});

test("after an administrator changes visibility from public to hidden, the next snapshot reply has a different revision, though the month it shows has no event", async (t) => {
  const home = await household(t, { now: noon });
  home.storeEvents(dentistAndPiano);
  const before = await home.snapshot("2027-05");

  assert.equal((await home.setVisibility("hidden")).status, 303);
  const after = await home.snapshot("2027-05");

  assert.equal(after.calendarHtml, before.calendarHtml);
  assert.notEqual(after.revision, before.revision);
});

test("Up next shows 2, 4 or 6 entries in a column at small, medium and large, and keeps the further candidates to the end of the next household date, marked not shown", async (t) => {
  const home = await household(t, { now: noon });
  // Every hour from 1:00 PM today to 10:00 PM tomorrow, and one at 9:00 AM on Saturday.
  const hours = Array.from({ length: 34 }, (_, index) => Date.UTC(2027, 5, 10, 18 + index));
  home.storeEvents(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES
    ${[...hours, Date.UTC(2027, 5, 12, 14)].map((start, index) => `('hour-${index}', 'timed', '${new Date(start).toISOString()}',
      '${new Date(start + 30 * 60_000).toISOString()}', 'Event ${index}', '', '', 'America/Chicago')`).join(",")};`);

  for (const [size, count] of [["small", 2], ["medium", 4], ["large", 6]] as const) {
    home.storeRegions({ right: { on: true, size: "medium", placements: [{ type: "upcoming", size, options: {} }] } });
    const { entries, shown } = upNextOf(await home.calendar());

    assert.deepEqual(shown.map(({ text }) => text.replace(/^.* /, "")), Array.from({ length: count }, (_, index) => `${index}`), size);
    // The rest of today and tomorrow, up to 20 beyond those shown; Saturday's is not kept.
    assert.equal(entries.length, count + 20, size);
    assert.ok(entries.every(({ text }) => /^(Today|Tomorrow) /.test(text)), size);
  }
});

/** The agenda widget of a page: its heading's link, its entries, those shown, and its last line, if it is shown. */
function agendaOf(page: string) {
  const widget = regionsOf(page).flatMap(({ widgets }) => widgets).find(({ type }) => type === "agenda");
  assert.ok(widget, "Expected the agenda widget");
  const entries = Array.from(widget.body.matchAll(/<li ([^>]*)>([\s\S]*?)<\/li>/g), ([, attributes, entry]) => ({
    shown: !/\shidden(?=[\s>]|$)/.test(` ${attributes}`),
    link: entry.match(/<a [^>]*href="([^"]*)"/)?.[1]?.replaceAll("&amp;", "&"),
    text: entry.replace(/<span[^>]*\shidden[^>]*>[^<]*<\/span>/g, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().replace(/\s/g, " "),
  }));
  const more = widget.body.match(/<a ([^>]*data-entries-more[^>]*)>([^<]*)<\/a>/);
  return {
    ...widget, entries, shown: entries.filter(({ shown }) => shown),
    more: more && !/\shidden(?=[\s>]|$)/.test(` ${more[1]}`) ? { text: more[2], link: more[1].match(/href="([^"]*)"/)?.[1] } : null,
  };
}

test("the agenda's heading links to today in the calendar, and with more of today's occurrences remaining than it shows, its last line states how many and links there too", async (t) => {
  const home = await household(t, { now: noon });
  // An all-day event today, and an event every hour from 1:00 PM to 9:00 PM today.
  const hours = Array.from({ length: 9 }, (_, index) => Date.UTC(2027, 5, 10, 18 + index));
  home.storeEvents(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES
    ('field-day', 'all-day', '2027-06-10', '2027-06-11', 'Field day', '', '', NULL),
    ${hours.map((start, index) => `('hour-${index}', 'timed', '${new Date(start).toISOString()}',
      '${new Date(start + 30 * 60_000).toISOString()}', 'Event ${index}', '', '', 'America/Chicago')`).join(",")};`);

  const agenda = agendaOf(await home.calendar());

  assert.deepEqual(agenda.headingLink, ["/wall/calendar", "Today in the calendar"]);
  assert.deepEqual(agenda.shown.map(({ text }) => text), [
    "All day Field day", "1:00 PM – 1:30 PM Event 0", "2:00 PM – 2:30 PM Event 1", "3:00 PM – 3:30 PM Event 2",
  ]);
  assert.deepEqual(agenda.more, { text: "6 more today", link: "/wall/calendar" });
  for (const link of ["/wall/calendar", ...agenda.shown.map(({ link }) => link ?? "")]) assert.equal((await home.send(link, home.wall)).status, 200, link);
});

test("on a busy-only calendar each entry of the agenda says Busy with its time, and has no link, and the page has no title and no repeat marker anywhere", async (t) => {
  const home = await household(t, { now: noon });
  home.storeEvents(dentistAndPiano);
  assert.equal((await home.setVisibility("busy-only")).status, 303);

  const page = await home.calendar();
  const { entries, shown } = agendaOf(page);

  assert.deepEqual(shown.map(({ text }) => text), ["4:00 PM – 5:00 PM Busy"]);
  assert.ok(entries.every(({ link }) => link === undefined));
  assert.doesNotMatch(markupOf(page), /Dentist|Piano lesson|Repeats|↻|events\/view/);
});

test("on a hidden calendar the agenda says Nothing more today, and the page holds no title, time or count of the hidden events", async (t) => {
  const home = await household(t, { now: noon });
  home.storeEvents(dentistAndPiano);
  assert.equal((await home.setVisibility("hidden")).status, 303);

  const page = await home.calendar();
  const agenda = agendaOf(page);

  assert.equal(agenda.state, "empty");
  assert.deepEqual(agenda.entries, []);
  assert.equal(agenda.more, null);
  assert.equal(agenda.body.replace(/<[^>]*>/g, ""), "Nothing more today.");
  assert.doesNotMatch(markupOf(page), /Dentist|Piano lesson|Busy|4:00|9:00|2027-06-11T|data-entry|\d more today/);
});

// #142: the regions in the disconnected calendar snapshot.

/** Each widget of some regions by its type, with its state and its text as the household reads it. */
const widgetTexts = (markup: string) => regionsOf(markup).flatMap(({ region, widgets }) => widgets.map(({ type, state, heading, body }) => ({
  region, type, state, heading,
  text: body.replace(/<[^>]*\shidden[^>]*>[^<]*<\/[a-z]+>/g, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim(),
})));

test("the snapshot reply ends with perimeterHtml at version 1, holding the regions with each widget's text as the page has it, no link and no form, and the agenda's last line", async (t) => {
  const home = await household(t, { now: noon });
  home.storeEvents(dentistAndPiano);
  // Nine more events today, so that the agenda has a last line.
  home.storeEvents(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES
    ${Array.from({ length: 9 }, (_, index) => `('hour-${index}', 'timed', '${new Date(Date.UTC(2027, 5, 10, 18 + index)).toISOString()}',
      '${new Date(Date.UTC(2027, 5, 10, 18 + index, 30)).toISOString()}', 'Event ${index}', '', '', 'America/Chicago')`).join(",")};`);

  const reply = await home.snapshot();
  const page = await home.calendar();

  assert.equal(Object.keys(reply).at(-1), "perimeterHtml");
  assert.equal(reply.version, 1);
  assert.deepEqual(widgetTexts(reply.perimeterHtml), widgetTexts(page));
  assert.deepEqual(widgetTexts(reply.perimeterHtml).map(({ type }) => type), ["clock", "upcoming", "agenda"]);
  assert.match(reply.perimeterHtml, /<span class="entries-more" data-entries-more>6 more today<\/span>/);
  assert.match(reply.perimeterHtml, /<li data-entry [^>]*><span class="entry">/);
  assert.doesNotMatch(reply.perimeterHtml, /<a\b|href=|<form|<button|<input/);
});

test("on a busy-only calendar the snapshot reply's perimeterHtml holds no title, and on a hidden calendar no entry", async (t) => {
  const home = await household(t, { now: noon });
  home.storeEvents(dentistAndPiano);

  assert.equal((await home.setVisibility("busy-only")).status, 303);
  const busy = (await home.snapshot()).perimeterHtml;
  assert.match(busy, /Busy/);
  assert.doesNotMatch(busy, /Dentist|Piano lesson|Repeats|↻/);

  assert.equal((await home.setVisibility("hidden")).status, 303);
  const hidden = (await home.snapshot()).perimeterHtml;
  assert.deepEqual(widgetTexts(hidden).map(({ type, text }) => ({ type, text })), [
    { type: "clock", text: "Thursday, June 10" },
    { type: "upcoming", text: "Nothing coming up." },
    { type: "agenda", text: "Nothing more today." },
  ]);
  assert.doesNotMatch(hidden, /data-entry\b|Busy|Dentist|Piano lesson|4:00|9:00/);
});

test("a registered widget type that declares no kept content is its title and Unavailable while disconnected in the snapshot reply's perimeterHtml", async (t) => {
  const chores: WidgetType = {
    type: "chores", title: "Chores", fits: { column: { small: 1 } }, options: [], available: () => true, keptWhileDisconnected: false,
    examples: [],
    render: () => ({ state: "ready", content: '<form method="post" action="/chores"><button>Mark the dishes done</button></form>' }),
  };
  const home = await household(t, { widgetTypes: [...registeredWidgetTypes, chores], now: noon });
  home.storeRegions({ right: { on: true, size: "medium", placements: [
    { type: "chores", size: "small", options: {} }, { type: "clock", size: "small", options: {} },
  ] } });

  const page = await home.calendar();
  const { perimeterHtml } = await home.snapshot();

  assert.match(page, /Mark the dishes done/);
  assert.deepEqual(widgetTexts(perimeterHtml), [
    { region: "right", type: "chores", state: "disconnected", heading: "Chores", text: "Unavailable while disconnected" },
    { region: "right", type: "clock", state: "ready", heading: "Clock", text: "Thursday, June 10" },
  ]);
  assert.doesNotMatch(perimeterHtml, /dishes|<form|<button/);
});

test("with every region off the snapshot reply's perimeterHtml is empty", async (t) => {
  const home = await household(t, { now: noon });
  home.storeRegions({ right: { on: false, size: "medium", placements: [] } });

  assert.equal((await home.snapshot()).perimeterHtml, "");
});

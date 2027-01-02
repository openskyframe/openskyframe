// A household with one paired wall display that may edit the native calendar, for the request-level tests of the
// pages about an entire series. Its administrator password is hashed at a small cost, so that a test spends its
// time on what it tests, and the clock that the limit on wrong passwords runs on moves only when the test says so.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";

export const origin = "https://192.168.50.20:8443";
export const password = "window garden night lamp";
/** A password of a length an administrator password can have, which is not the administrator's. */
export const wrongPassword = "harbour kettle violin moss";
export const minute = 60_000;

export type Fields = [name: string, value: string][];

function unescaped(value: string) {
  return value.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}

/** An attribute of a tag: its value, an empty string when it is there without one, and nothing when it is not there. */
function attribute(tag: string, name: string) {
  const found = tag.match(new RegExp(`\\s${name}(?:="([^"]*)")?(?=[\\s>])`));
  return found ? unescaped(found[1] ?? "") : undefined;
}

/**
 * What a browser without JavaScript posts for a page's form as the server rendered it, and where: every field
 * that is not in a disabled group, in the order of the page, with a checkbox only when it is ticked. A page with
 * a second form names it by its id.
 */
export function postedBy(page: string, { id }: { id?: string } = {}) {
  // The page's first form, or the one with the id given.
  const form = Array.from(page.matchAll(/<form method="post" action="([^"]+)"([^>]*)>([\s\S]*?)<\/form>/g), ([, action, attributes, content]) =>
    [attributes, action, content]).find(([attributes]) => id === undefined || attribute(`<form${attributes}>`, "id") === id);
  assert.ok(form, "Expected a form");
  const enabled = form[2].replace(/<fieldset[^>]*\sdisabled[^>]*>[\s\S]*?<\/fieldset>/g, "");
  const fields: Fields = [];
  for (const [control] of enabled.matchAll(/<input[^>]*>|<select[^>]*>[\s\S]*?<\/select>|<textarea[^>]*>[\s\S]*?<\/textarea>/g)) {
    const tag = control.slice(0, control.indexOf(">") + 1);
    const name = attribute(tag, "name");
    assert.ok(name, `Expected a name on ${tag}`);
    if (control.startsWith("<input")) {
      if (attribute(tag, "type") !== "checkbox" || attribute(tag, "checked") !== undefined) fields.push([name, attribute(tag, "value") ?? ""]);
    } else if (control.startsWith("<select")) {
      const options = Array.from(control.matchAll(/<option([^>]*)>([^<]*)<\/option>/g), ([, attributes, text]) =>
        ({ selected: /\sselected/.test(attributes), value: attribute(`<option${attributes}>`, "value") ?? unescaped(text) }));
      fields.push([name, (options.find(({ selected }) => selected) ?? options[0]).value]);
    } else {
      fields.push([name, unescaped(control.slice(control.indexOf(">") + 1, -"</textarea>".length).replace(/^\n/, ""))]);
    }
  }
  return { path: unescaped(form[1]), fields };
}

/** The fields with some of them given other values: one value, several, or none, which takes the field away. */
export function withFields(fields: Fields, changes: Record<string, string | string[] | undefined>): Fields {
  const kept = fields.filter(([name]) => !(name in changes));
  const added = Object.entries(changes).flatMap(([name, value]) =>
    value === undefined ? [] : [value].flat().map((each): [string, string] => [name, each]));
  return [...kept, ...added];
}

/** Fields in the order of their names, for comparing what two forms post whatever order each posts it in. */
export function sortedFields(fields: Fields) {
  return [...fields].sort((a, b) => (a.join() < b.join() ? -1 : 1));
}

export function fieldValues(fields: Fields, name: string) {
  return fields.filter(([field]) => field === name).map(([, value]) => value);
}

/** The administrator password field of a page as the server sent it. */
export function passwordFieldOf(page: string) {
  const fields = page.match(/<input[^>]* name="password"[^>]*>/g) ?? [];
  assert.equal(fields.length, 1, "Expected one password field");
  return fields[0];
}

const repeatMarker = '<span role="img" aria-label="Repeats">↻</span>';

/** The cards in each day's cell that has any, by date, without the meals the meal overlay lists after them: each card's title, whether it carries the repeat marker, and its timing. */
export function cardsByDate(page: string) {
  const cells = page.matchAll(/<time class="day-number"[^>]* datetime="([^"]+)">\d+<\/time>(?:<\/a>)?\s*<ul class="events">(.*?)<\/ul>(?:<ul class="meals"[^>]*>.*?<\/ul>)?<\/td>/gs);
  return Object.fromEntries(Array.from(cells, ([, date, cards]) => [date, cards.split("<li>").slice(1).map((card) => ({
    title: card.match(/<span class="event-title">([^<]+)<\/span>/)?.[1],
    repeats: card.includes(repeatMarker),
    starts: card.match(/<time datetime="[^"]+">([^<]+)<\/time>/)?.[1].replace(/\s/g, " "),
  }))] as const).filter(([, dated]) => dated.length));
}

/** The dates of a month view on which an event's title is on a card. */
export function datesShowing(page: string, title: string) {
  return Object.entries(cardsByDate(page)).filter(([, cards]) => cards.some((card) => card.title === title)).map(([date]) => date);
}

/** Every link of a page: its text, and its address. An event's entry is given by its title, without the day it is on. */
export function linksOf(page: string) {
  return Array.from(page.matchAll(/<a[^>]+href="([^"]+)"[^>]*>(?:<span class="(?:event-title|visually-hidden)">)?([^<]+)</g), ([, href, name]) => ({ name, href: unescaped(href) }));
}

/** A calendar view's toolbar, apart from the links the regions and the navigation bar add. */
export function toolbarOf(page: string) {
  // What a calendar view's head holds for a script that fails has a header too.
  const main = page.slice(page.indexOf("<main"));
  return main.slice(main.indexOf("<header"), main.indexOf("</header>"));
}

/**
 * A wall page without its calendar-only switch's return address, which is the address the page was asked for (spec
 * #82), without the view of that address in the ones its switches are posted to (#470), and without the calendar view
 * its navigation bar carries to the other destinations, which is the view that address names, with or without its date
 * (the owner's ruling: follow today), and without the address that the message of a script that failed opens again, so
 * that two addresses of the one calendar view can be compared.
 */
export function withoutReturnAddress(page: string) {
  return page.replace(/<input type="hidden" name="returnTo" value="[^"]*">/g, "")
    .replace(/(<form method="post" action="\/wall\/(?:calendar-only|meals\/overlay))\?[^"]*"/g, '$1"')
    .replace(/<a class="retry" href="[^"]*">/, '<a class="retry">')
    .replace(/<nav class="navigation-bar"[\s\S]*?<\/nav>/, (bar) => bar.replace(/href="([^"?]+)\?[^"]*"/g, 'href="$1"'));
}

function rows(directory: string, query: string) {
  const database = new DatabaseSync(join(directory, "household.sqlite3"));
  try {
    return database.prepare(query).all().map((row) => ({ ...row }));
  } finally {
    database.close();
  }
}

export function storedEvents(directory: string) {
  return rows(directory, `
    SELECT id, kind, starts_at, ends_at, title, notes, location, timezone,
      recurrence_frequency, recurrence_weekdays, recurrence_end_date, recurrence_count
    FROM native_calendar_events ORDER BY title, id
  `);
}

export function storedExceptions(directory: string) {
  return rows(directory, `
    SELECT series_id, original_date, cancelled, starts_at, ends_at, title, notes, location
    FROM native_calendar_recurrence_exceptions ORDER BY series_id, original_date
  `);
}

export const lesson = "77777777-7777-4777-8777-777777777771";
export const picnic = "a84ad401-58aa-41b4-9834-df55a84ca64e";
/** The dates of the lesson's occurrences: Mondays and Thursdays from June 10 until June 30, 2027. */
export const lessonDates = ["2027-06-10", "2027-06-14", "2027-06-17", "2027-06-21", "2027-06-24", "2027-06-28"];
// The lesson of June 14 moved to 6:30 PM on June 18 and held as a recital.
export const recital = { title: "Recital", startsAt: "2027-06-18T18:30", endsAt: "2027-06-18T20:00", location: "Town hall", notes: "Bring the black folder" };

/**
 * The household, with two things on its native calendar: a picnic, an all-day event on May 14, 2027, and a piano
 * lesson, a series on Mondays and Thursdays from 4:00 PM to 5:00 PM in America/Chicago, from Thursday June 10
 * until June 30, 2027. A test of how a password check waits its turn brings the timer that runs the wait limit.
 */
export async function seriesHousehold(
  t: TestContext,
  { passwordWaitTimer, profileDeletionChecks, log }: Pick<Parameters<typeof openAdministration>[0], "passwordWaitTimer" | "profileDeletionChecks" | "log"> = {},
) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  let time = Date.UTC(2027, 0, 4, 12);
  const open = () => openAdministration({ directory, origin, now: () => time, passwordCost: 1024, passwordWaitTimer, profileDeletionChecks, log });
  let app = open();
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string> | Fields, cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin);
  async function pairWall() {
    const display = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0];
    assert.ok(display);
    const code = (await (await send("/wall", display)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1];
    assert.ok(code);
    assert.equal((await post("/admin/displays", { code }, admin)).status, 303);
    return display;
  }
  const wall = await pairWall();
  const setAccess = async (visibility: string, wallEditing: boolean) => {
    assert.equal((await post("/admin/calendar", { visibility, ...(wallEditing ? { wallEditing: "on" } : {}) }, admin)).status, 303);
  };
  await setAccess("public", true);
  const picnicRequest = { requestId: picnic, title: "Family picnic", notes: "Bring a blanket", kind: "all-day", date: "2027-05-14", month: "2027-05" };
  assert.equal((await post("/wall/events", picnicRequest, wall)).status, 303);
  const lessonRequest: Fields = Object.entries({
    requestId: lesson, title: "Piano lesson", kind: "timed", month: "2027-06", timezone: "America/Chicago",
    startsAt: "2027-06-10T16:00", endsAt: "2027-06-10T17:00", location: "", notes: "Bring the blue book",
    repeats: "weekly", weekdays: "monday", ends: "on-date", endDate: "2027-06-30",
  });
  assert.equal((await post("/wall/events", lessonRequest, wall)).status, 303);

  /** The addresses about an event, reached from a month: about one occurrence of a series when a date is given. */
  function addresses(id: string, date?: string, month = "2027-06") {
    const about = `event=${id}&month=${month}${date === undefined ? "" : `&occurrence=${date}`}`;
    return {
      details: `/wall/events/view?${about}`,
      seriesForm: `/wall/events/edit?${about}&scope=series`,
      seriesDeletion: `/wall/events/delete?${about}&scope=series`,
      occurrenceForm: `/wall/events/edit?${about}&scope=occurrence`,
      occurrenceCancellation: `/wall/events/delete?${about}&scope=occurrence`,
    };
  }
  /** Opens a page with a form and reads what it would post. */
  async function open_(path: string, display = wall) {
    const opened = await send(path, display);
    const page = await opened.text();
    assert.equal(opened.status, 200, path);
    return { page, ...postedBy(page) };
  }
  /** The series form of the lesson, opened from its occurrence on a date. */
  const openSeriesForm = (date = "2027-06-14", display = wall) => open_(addresses(lesson, date).seriesForm, display);
  /**
   * Posts the lesson's series form, opened now from the occurrence on June 14 unless another is given, with some
   * of its fields changed and the password typed into it.
   */
  async function editSeries(changes: Record<string, string | string[] | undefined>, typed: string | undefined = password, { date = "2027-06-14", display = wall } = {}) {
    const { path, fields } = await openSeriesForm(date, display);
    return post(path, withFields(fields, { ...changes, password: typed }), display);
  }
  /** Changes the lesson's occurrence on a date, at the revision the series has now. No password is asked for. */
  async function changeOccurrence(date: string, change: Record<string, string | string[]>, display = wall) {
    const { path, fields } = await open_(addresses(lesson, date).occurrenceForm, display);
    assert.equal((await post(path, withFields(fields, change), display)).status, 303, date);
  }
  /** Cancels the lesson's occurrence on a date, at the revision the series has now. No password is asked for. */
  async function cancelOccurrence(date: string, display = wall) {
    const { path, fields } = await open_(addresses(lesson, date).occurrenceCancellation, display);
    assert.equal((await post(path, fields, display)).status, 303, date);
  }
  const monthView = async (month = "2027-06", display = wall) => (await send(`/wall/calendar?month=${month}`, display)).text();
  /**
   * The agenda view from a date, which lists the 28 days from it with each event's whole card: its timing, its
   * profile labels and its details, which a month entry no longer carries (#134).
   */
  const agendaView = async (date = "2027-06-01", display = wall) => (await send(`/wall/calendar?view=agenda&date=${date}`, display)).text();

  return {
    get app() { return app; },
    directory, send, post, admin, wall, pairWall, setAccess, addresses, open: open_, openSeriesForm, editSeries, changeOccurrence,
    cancelOccurrence, monthView, agendaView,
    /** The server stops and starts again on the same household. */
    restart() {
      app.close();
      app = open();
    },
    /** The server stops, a command does its work on the data directory, and the server starts again. */
    async whileStopped<Result>(work: () => Promise<Result>) {
      app.close();
      try {
        return await work();
      } finally {
        app = open();
      }
    },
    /** Lets time pass on the clock that the limit on wrong passwords runs on. */
    pass(duration: number) { time += duration; },
  };
}

export type SeriesHousehold = Awaited<ReturnType<typeof seriesHousehold>>;

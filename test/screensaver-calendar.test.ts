// What a screensaver is told of the month view: read from the markup of the recorded month pages and snapshot
// replies, it is everything the view shows of its dates and entries, and nothing it is never given.
import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutOnPage } from "../src/browser/month-layout.ts";
import type { CalendarPlace } from "../src/browser/screensaver.ts";
import { monthCalendar } from "../src/browser/screensaver-calendar.ts";
import { emptyMessage } from "../src/filtered-calendar.ts";
import { hookSelector, wallHooks } from "../src/browser/wall-markup.ts";
import { markupTree, type MarkupElement } from "./markup-tree.ts";
import { recorded, recordedFiles } from "./wall-recording.ts";

const pages = recordedFiles(recorded, "wall-pages/");
const monthPages = Object.keys(pages).filter((name) => name.startsWith("month-view"));

function calendarOf(page: string) {
  const calendar = markupTree(page).querySelector(hookSelector(wallHooks.pairedCalendar));
  assert.ok(calendar);
  return calendar;
}
/** Markup without its hidden list items, each with the lists it holds, as a profile's labels are. */
function withoutHidden(markup: string) {
  let kept = markup;
  for (let start = kept.search(/<li\b[^>]* hidden="">/); start !== -1; start = kept.search(/<li\b[^>]* hidden="">/)) {
    const tags = /<li\b|<\/li>/g;
    tags.lastIndex = start;
    for (let depth = 0, tag = tags.exec(kept); tag; tag = tags.exec(kept)) {
      depth += tag[0] === "</li>" ? -1 : 1;
      if (depth === 0) break;
    }
    kept = kept.slice(0, start) + kept.slice(tags.lastIndex);
  }
  return kept;
}

const read = (name: string) => monthCalendar(calendarOf(pages[name]), "the title");
const dayOf = (name: string, date: string) => read(name).days.find((day) => day.date === date);

test("June shows its dates in weeks from Sunday, with today and the weekends among them", () => {
  const june = read("month-view");

  assert.equal(june.view, "month");
  assert.equal(june.title, "the title");
  assert.deepEqual(june.weekdays, ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);
  // June 1, 2027 is a Tuesday, and the month has 30 dates in five weeks.
  assert.equal(june.days.length, 35);
  assert.deepEqual(june.days.map(({ day }) => day), [null, null, ...Array.from({ length: 30 }, (_, index) => index + 1), null, null, null]);
  assert.equal(june.days[2].date, "2027-06-01");
  assert.equal(june.days[31].date, "2027-06-30");
  assert.deepEqual(june.days.filter(({ today }) => today).map(({ date }) => date), ["2027-06-10"]);
  assert.deepEqual(june.days.filter(({ weekend, day }) => weekend && day).map(({ day }) => day), [5, 6, 12, 13, 19, 20, 26, 27]);
});

test("an entry has its title and its time as the month writes them, the time it starts (#134), without the mark of one that repeats", () => {
  const [dentist] = dayOf("month-view", "2027-06-10")?.events ?? [];
  assert.equal(dentist.title, 'Dentist & "checkup"');
  assert.equal(dentist.time, "2:00 PM");
  assert.equal(dentist.allDay, false);
  assert.deepEqual([dentist.from, dentist.to, dentist.profiles], [null, null, []]);

  const [holiday] = dayOf("month-view", "2027-06-21")?.events ?? [];
  assert.deepEqual([holiday.title, holiday.time, holiday.allDay], ["School holiday", "All day", true]);

  const [lesson] = dayOf("month-view-with-series", "2027-07-05")?.events ?? [];
  assert.deepEqual([lesson.title, lesson.time, lesson.allDay], ["Piano lesson", "4:00 PM", false]);
  const [birthday] = dayOf("month-view-with-series", "2027-07-10")?.events ?? [];
  assert.deepEqual([birthday.title, birthday.time, birthday.allDay], ["Birthday", "All day", true]);

  const shift = dayOf("month-view-with-profiles", "2027-08-11")?.events.find(({ title }) => title === "Night shift");
  assert.equal(shift?.time, "Aug 11, 10:00 PM");
});

test("an entry names nobody it is for, as the month leaves its profiles to its details (#134)", () => {
  const { days, profiles } = read("month-view-with-profiles");
  const camp = days.find(({ date }) => date === "2027-08-11")?.events.find(({ title }) => title === "Camp");

  assert.deepEqual(camp?.profiles, []);
  assert.deepEqual(profiles, []);
});

test("a date with more entries than the month draws gives the count of its +N more", () => {
  const tenth = dayOf("month-view-with-profiles", "2027-08-10");

  assert.deepEqual(tenth?.events.map(({ title }) => title), ["Grandparents visit", "Bin day"]);
  assert.equal(tenth?.more, 4);
  assert.equal(dayOf("month-view-with-profiles", "2027-08-09")?.more, 0);
});

test("a date tells only what it draws once the page has fitted its week: not the entries it hides, and the count of its +N more", () => {
  const calendar = calendarOf(pages["month-view-with-profiles"]);
  const cell = Array.from(calendar.querySelectorAll("tbody td")).find((td) => td.querySelector(".day-number")?.getAttribute("datetime") === "2027-08-10");
  assert.ok(cell);
  // The page's script draws one entry of the six and counts five, as on a week too low for more.
  const [first, ...rest] = cell.querySelectorAll(".events li").filter((entry) => !entry.hasAttribute(wallHooks.moreOnDate));
  first.attributes.delete("hidden");
  for (const entry of rest) entry.attributes.set("hidden", "");
  const more = cell.querySelector(hookSelector(wallHooks.moreOnDate));
  assert.ok(more);
  const words = more.querySelector("span");
  assert.ok(words);
  words.children.splice(0, words.children.length, "+5 more");

  const tenth = monthCalendar(calendar, "").days.find(({ date }) => date === "2027-08-10");
  assert.deepEqual(tenth?.events.map(({ title }) => title), ["Grandparents visit"]);
  assert.equal(tenth?.more, 5);
});

test("a reply, which is as the server wrote it, is told as a page of this display draws it once its script has fitted its weeks: with more entries of a date or fewer, and none that the page does not draw", () => {
  const written = calendarOf(pages["month-view-with-profiles"]);
  const tenthIn = (place: CalendarPlace) => monthCalendar(written, "", (dates) => layoutOnPage(dates, place)?.dates).days.find(({ date }) => date === "2027-08-10");
  const wide: CalendarPlace = { rem: 18, calendar: { x: 24, y: 113, width: 1576, bottom: 970 }, title: { x: 57, y: 33 } };
  const upright: CalendarPlace = { ...wide, calendar: { ...wide.calendar, width: 1032, bottom: 113 + 1553 } };

  // August 2027 is in five weeks. The server writes two of the six entries.
  assert.deepEqual([tenthIn(wide)?.events.length, tenthIn(wide)?.more], [1, 5]);
  assert.deepEqual([tenthIn(upright)?.events.length, tenthIn(upright)?.more], [3, 3]);
  assert.deepEqual(tenthIn(upright)?.events.slice(0, 2).map(({ title }) => title), ["Grandparents visit", "Bin day"]);
  // A page too low to fit them draws them as the server does.
  assert.deepEqual([tenthIn({ ...wide, calendar: { ...wide.calendar, leastWeek: 132 } })].map((day) => [day?.events.length, day?.more]), [[2, 4]]);
});

test("a month with nothing in it is told with what the page says of that, and any other with nothing said", () => {
  const says = emptyMessage({ inPeriod: [], occurrences: [] }, "this month");
  const page = pages["month-view-with-profiles"];
  assert.ok(says);
  assert.equal(read("month-view-with-profiles").empty, "");
  assert.equal(monthCalendar(calendarOf(page.replace("</table>", `</table>${says}`)), "").empty, "No events this month.");
});

test("each recorded month page gives every date, today, weekend, entry and +N more count that it shows", () => {
  assert.ok(monthPages.length >= 13, "The recorded month pages were not found");
  for (const name of monthPages) {
    const markup = pages[name];
    const { days } = read(name);
    // Counted in the markup's text, apart from the elements the reader follows.
    const dates = [...markup.matchAll(/class="day-number"( aria-current="date")? datetime="([\d-]+)"/g)];
    assert.ok(dates.length >= 28, name);
    assert.deepEqual(days.filter(({ date }) => date).map(({ date }) => date), dates.map(([, , date]) => date), name);
    assert.deepEqual(days.filter(({ today }) => today).map(({ date }) => date), dates.filter(([, today]) => today).map(([, , date]) => date), name);
    assert.deepEqual(days.filter(({ date }) => !date).length, markup.split('<td class="outside">').length - 1, name);
    for (const { date, weekend } of days) if (date) assert.equal(weekend, [0, 6].includes(new Date(date).getUTCDay()), `${name}: ${date}`);
    // What a cell shows: the entries the server writes hidden, for the page's script to draw where they fit, are not.
    const cells = markup.slice(markup.indexOf("<tbody>"), markup.indexOf("</tbody>")).split("</td>").slice(0, -1)
      .map(withoutHidden);
    assert.equal(days.length, cells.length, name);
    cells.forEach((cell, index) => {
      const titles = [...cell.matchAll(/class="event-title">([^<]*)</g)].map(([, text]) => text);
      const escaped = days[index].events.map((entry) => entry.title.replaceAll("&", "&amp;").replaceAll('"', "&quot;"));
      assert.deepEqual(escaped, titles, `${name}: ${days[index].date}`);
      assert.equal(days[index].more, Number(/>\+(\d+) more</.exec(cell)?.[1] ?? 0), `${name}: ${days[index].date}`);
      const names = [...cell.matchAll(/class="profile-label profile-(\w+)">/g)].length;
      assert.equal(days[index].events.flatMap(({ profiles }) => profiles).length, names, `${name}: ${days[index].date}`);
    });
  }
});

test("a screensaver is given no location, note, meal, link or identifier of an event, whatever the month shows", () => {
  const withheld = {
    "month-view-with-meals": ["Tacos", "Apples", "Dinner", "Snack"],
    "month-view-with-series": ["Repeats", "↻"],
    "month-view-with-profile-hidden": ["Hidden:"],
    "month-view-with-lists-widgets": ["Milk", "Groceries"],
  };
  for (const [name, words] of Object.entries(withheld)) {
    for (const word of words) {
      const text = markupTree(pages[name]);
      const attributes = (element: MarkupElement): string => [...element.attributes.values(), ...element.children.map((child) => typeof child === "string" ? child : attributes(child))].join(" ");
      assert.ok(attributes(text).includes(word), `${name} was expected to hold ${word}`);
      assert.ok(!JSON.stringify(read(name)).includes(word), `${name}: ${word}`);
    }
  }
  for (const name of monthPages) {
    const given = JSON.stringify(read(name));
    assert.doesNotMatch(given, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/, name);
    assert.doesNotMatch(given, /\/wall|href/, name);
  }
});

test("an entry keeps its identifier while it does not change, and two alike on one date have their own", () => {
  const once = read("month-view-with-profiles").days.flatMap(({ events }) => events.map(({ id }) => id));
  const again = read("month-view-with-profiles").days.flatMap(({ events }) => events.map(({ id }) => id));
  assert.deepEqual(once, again);
  assert.equal(new Set(once).size, once.length);

  const twice = pages["month-view"].replace(/(<ul class="events">(?:<li data-more-on-date[^>]*>[\s\S]*?<\/li>)?)(<li>[\s\S]*?<\/li>)/, "$1$2$2");
  const ids = monthCalendar(calendarOf(twice), "").days.flatMap(({ events }) => events.map(({ id }) => id));
  assert.equal(ids.length, read("month-view").days.flatMap(({ events }) => events).length + 1);
  assert.equal(new Set(ids).size, ids.length);
});

test("an entry that was added has an identifier no other entry had, and the others keep theirs, whatever their titles say", () => {
  type Shown = [title: string, isFor?: string];
  const monthOf = (...entries: Shown[]) => {
    const items = entries.map(([title, isFor]) => `<li><span class="event-title">${title}</span>${isFor ? `<span class="profile-label profile-teal">${isFor}</span>` : ""}</li>`);
    return monthCalendar(markupTree(`<table><tbody><tr><td><time class="day-number" datetime="2027-06-01">1</time><ul class="events">${items.join("")}</ul></td></tr></tbody></table>`), "")
      .days[0].events.map(({ id }) => id);
  };
  for (const [name, before, added, at] of [
    ["another title", [["Dentist"], ["Swimming"]], ["Bins"], 0],
    ["one like another", [["Dentist"], ["Swimming"]], ["Dentist"], 1],
    ["a title that reads like the count of one that is there twice", [["Dentist"], ["Dentist"]], ["Dentist · 2"], 0],
    ["a title that reads like whom another is for", [["Dentist · Juno"]], ["Dentist", "Juno"], 0],
    ["the same title for someone else", [["Dentist", "Juno"]], ["Dentist", "Otis"], 0],
  ] as [string, Shown[], Shown, number][]) {
    const ids = monthOf(...before);
    const after = monthOf(...before.toSpliced(at, 0, added));
    assert.equal(new Set(after).size, after.length, name);
    assert.deepEqual(ids.filter((id) => !after.includes(id)), [], name);
    assert.equal(after.filter((id) => !ids.includes(id)).length, 1, name);
    // Each entry, and not only the set of them, keeps its own, where they can be told apart.
    if (name !== "one like another") assert.deepEqual(after.toSpliced(at, 1), ids, name);
  }
});

test("the calendar a snapshot reply carries, which has no links, gives what the recorded page of the same month gives, title and all", () => {
  const replies = recordedFiles(recorded, "snapshot-replies/");
  for (const [reply, page] of [
    ["no-event", "month-view"], ["meals-shown", "month-view-with-meals"], ["meals-widget", "month-view-with-meals-widget"],
    ["lists-widgets", "month-view-with-lists-widgets"], ["filtered-display", "month-view-with-profile-hidden"],
    ["month-with-crowded-dates", "month-view-with-crowded-dates"], ["occurrence-current", "month-view-with-series"],
    ["series-changed-after-cancellation", "month-view-with-recurrence-exceptions"],
  ]) {
    const { title, calendarHtml, revision } = JSON.parse(replies[reply]);
    // They show the same state of the calendar.
    assert.ok(pages[page].includes(revision), `${reply} and ${page}`);
    const heading = markupTree(pages[page]).querySelector("h1")?.getAttribute("aria-label") ?? "";
    assert.deepEqual(monthCalendar(markupTree(calendarHtml), title), monthCalendar(calendarOf(pages[page]), heading), reply);
  }
});

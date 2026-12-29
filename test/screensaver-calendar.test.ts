// What a screensaver is told of a calendar view: read from the markup of the recorded pages and snapshot replies, it is
// everything the view shows of its dates and entries, and nothing it is never given.
import assert from "node:assert/strict";
import { test } from "node:test";
import { monthCalendar, viewCalendar } from "../src/browser/screensaver-calendar.ts";
import { continuesText } from "../src/event-card.ts";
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

test("a date tells only what it draws once the page has fitted its week: not the entries it hides, but how many those are, without the meals that its +N more counts with them", () => {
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
  // With two meals that the page hides too, which a picture is not told of.
  words.children.splice(0, words.children.length, "+7 more");

  const tenth = monthCalendar(calendar, "").days.find(({ date }) => date === "2027-08-10");
  assert.deepEqual(tenth?.events.map(({ title }) => title), ["Grandparents visit"]);
  assert.equal(tenth?.more, 5);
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

const viewPages = Object.keys(pages).filter((name) => /^(?:week|day|agenda)-view/.test(name));
type OtherView = "week" | "day" | "agenda";
const readView = (name: string, kind = name.split("-")[0] as OtherView, page = pages[name]) => viewCalendar(kind, calendarOf(page), "the title");
const onDate = (name: string, date: string) => readView(name).days.find((day) => day.date === date);
/** How the server writes words into its markup. */
const written = (words: string) => words.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

/** That a view's calendar tells every date, entry and count of its markup, counted in its text, apart from the elements the reader follows. */
function assertTellsAll(name: string, markup: string, { days }: ReturnType<typeof viewCalendar>) {
  // From each date's heading to the next.
  const dates = markup.split("<h2").slice(1);
  assert.equal(days.length, dates.length, name);
  dates.forEach((dated, index) => {
    const [, date, today, words] = /<time datetime="([\d-]+)"( aria-current="date")?>(?:<span class="full-date">)?([^<]+)</.exec(dated) ?? [];
    const day = days[index];
    const at = `${name}: ${date}`;
    assert.deepEqual([day.date, day.heading, day.today, day.day], [date, words, today !== undefined, Number(date.slice(8))], at);
    assert.equal(day.weekend, [0, 6].includes(new Date(date).getUTCDay()), at);
    assert.deepEqual(day.events.map((entry) => written(entry.title)), [...dated.matchAll(/class="event-title">([^<]*)</g)].map(([, text]) => text), at);
    const more = [...dated.matchAll(/<span>(\d+) more<\/span>/g)].map(([, count]) => Number(count));
    assert.deepEqual((day.counts ?? []).map((count) => count.more), more, at);
    assert.equal(day.more, more.reduce((sum, count) => sum + count, 0), at);
    assert.equal(day.events.flatMap(({ profiles }) => profiles).length, [...dated.matchAll(/class="profile-label profile-(\w+)">/g)].length, at);
  });
}

test("each recorded week, day and agenda page gives every date heading, today, weekend, entry and N more count that it shows", () => {
  assert.deepEqual(viewPages.sort(), ["agenda-view", "agenda-view-busy-only", "agenda-view-with-meals", "agenda-view-with-profiles", "day-view", "day-view-busy-only", "day-view-with-meals", "day-view-with-profiles",
    "week-view", "week-view-busy-only", "week-view-with-meals", "week-view-with-profile-hidden", "week-view-with-profiles"]);
  for (const name of viewPages) {
    const given = readView(name);
    assert.deepEqual([given.view, given.title, given.weekdays], [name.split("-")[0], "the title", []], name);
    assertTellsAll(name, pages[name].slice(pages[name].indexOf("data-paired-calendar"), pages[name].indexOf("</main>")), given);
  }
  assert.ok(viewPages.flatMap((name) => readView(name).days).some(({ more }) => more > 0), "No recorded page has a count");
  // None of them was recorded on a date that it shows: the server marks today so in every view.
  for (const kind of ["week", "day", "agenda"] as const) {
    const page = pages[`${kind}-view-with-profiles`].replace('<time datetime="2027-08-10">', '<time datetime="2027-08-10" aria-current="date">');
    assert.deepEqual(readView("", kind, page).days.filter(({ today }) => today).map(({ date }) => date), ["2027-08-10"], kind);
  }
});

test("a block of the week and of the day has its minutes of the day, and what stands in the all-day region or in the agenda has none", () => {
  for (const name of ["week-view-with-profiles", "day-view-with-profiles"]) {
    const events = onDate(name, "2027-08-10")?.events ?? [];
    const swimming = events.find(({ title }) => title === "Swimming");
    assert.deepEqual([swimming?.time, swimming?.from, swimming?.to, swimming?.allDay], ["4:00 PM – 5:00 PM", 16 * 60, 17 * 60, false], name);
    assert.deepEqual(swimming?.profiles, ["Parent", 'Teen & "co"'], name);
    const bins = events.find(({ title }) => title === "Bin day");
    assert.deepEqual([bins?.time, bins?.from, bins?.to, bins?.allDay], ["All day", null, null, true], name);
  }
  // A timed event of a day or longer stands in the all-day region, with its times.
  const camping = onDate("week-view-with-profiles", "2027-08-12")?.events.find(({ title }) => title === "Camping trip");
  assert.deepEqual([camping?.time, camping?.from, camping?.to, camping?.allDay], ["Aug 12, 8:00 AM – Aug 13, 2:00 PM", null, null, false]);
  assert.deepEqual(readView("agenda-view-with-profiles").days.flatMap(({ events }) => events).filter(({ from, to }) => from !== null || to !== null), []);
  assert.ok(readView("agenda-view-with-profiles").days.flatMap(({ events }) => events).some(({ time }) => time === "4:00 PM – 5:00 PM"));
});

test("an occurrence that crosses midnight has a part on each date, with that date's minutes", () => {
  const parts = readView("week-view-with-profiles").days.flatMap(({ date, events }) => events.filter(({ title }) => title === "Night shift").map(({ from, to, time }) => ({ date, from, to, time })));
  const time = "Aug 11, 10:00 PM – Aug 12, 1:00 AM";
  assert.deepEqual(parts, [{ date: "2027-08-11", from: 22 * 60, to: 24 * 60, time }, { date: "2027-08-12", from: 0, to: 60, time }]);

  // One that ends as a date does ends at its last minute, and one that is there all day from the date before into the next has all of it.
  const page = pages["day-view-with-profiles"];
  const block = (times: string, continues = "") => readView("", "day", page.replace(/<ol class="blocks">[\s\S]*?<\/ol>/, `<ol class="blocks"><li data-start-step="0" data-end-step="96"><strong><span class="event-title">Late</span></strong><div class="event-timing">${times}</div>${continues}</li></ol>`))
    .days[0].events.filter(({ title }) => title === "Late").map(({ from, to }) => [from, to]);
  const words = (from: string, to: string) => `<time datetime="a">${from}</time> <span aria-hidden="true">–</span> <time datetime="b">${to}</time>`;
  assert.deepEqual(block(words("9:15 PM", "12:00 AM")), [[21 * 60 + 15, 24 * 60]]);
  assert.deepEqual(block(words("12:30 AM", "12:45 PM")), [[30, 12 * 60 + 45]]);
  const both = continuesText({ start: 0, end: 24 * 60 }, true, true);
  assert.deepEqual(block(words("Aug 9, 11:00 PM", "Aug 11, 10:59 PM"), `<p class="continues">${both}</p>`), [[0, 24 * 60]]);
});

test("a count beside the hours has the minutes that it stands for, and one in the all-day region has none", () => {
  assert.deepEqual(onDate("week-view-with-profiles", "2027-08-10")?.counts, [{ more: 3, from: null, to: null }]);
  const page = pages["day-view-with-profiles"].replace("<ol class=\"blocks\">", `<ol class="blocks"><li class="more" data-start-step="36" data-end-step="42" data-column="5" data-columns="6"><span>2 more</span></li>`);
  const [day] = readView("", "day", page).days;
  assert.deepEqual([day.counts, day.more], [[{ more: 2, from: 9 * 60, to: 10 * 60 + 30 }], 2]);
});

test("the week and the day tell the hours that they show and what each is called, and the agenda has none", () => {
  const day = readView("day-view-with-profiles").hours;
  assert.deepEqual([day?.first, day?.labels.length, day?.labels[0], day?.labels.at(-1)], [7, 14, "7 AM", "8 PM"]);
  // An event that goes on after midnight has the week begin there.
  const week = readView("week-view-with-profiles").hours;
  assert.deepEqual([week?.first, week?.labels.length, week?.labels[12]], [0, 24, "12 PM"]);
  assert.equal(readView("agenda-view").hours, undefined);
});

test("a busy-only week, day and agenda give entries titled Busy with their times and nobody they are for", () => {
  for (const kind of ["week", "day", "agenda"]) {
    const { days, profiles } = readView(`${kind}-view-busy-only`);
    const events = days.flatMap(({ events }) => events);
    assert.ok(events.length > 0, kind);
    for (const { title, time, profiles } of events) {
      assert.deepEqual([title, profiles], ["Busy", []], kind);
      assert.match(time, /\d:\d\d [AP]M – |^All day/, kind);
    }
    if (kind !== "agenda") assert.ok(events.some(({ from, to }) => from !== null && to !== null && from < to), kind);
    assert.deepEqual(profiles, [], kind);
  }
});

test("a display with a profile filter gives only the entries that its page shows, and not what the page says is hidden", () => {
  const titles = (name: string) => readView(name).days.flatMap(({ events }) => events.map(({ title }) => title));
  const [filtered, all] = [titles("week-view-with-profile-hidden"), titles("week-view-with-profiles")];
  assert.ok(filtered.length > 0 && filtered.length < all.length, `${filtered.length} of ${all.length}`);
  const gone = [...new Set(all.filter((title) => !filtered.includes(title)))];
  assert.ok(gone.length > 0);
  const given = JSON.stringify(readView("week-view-with-profile-hidden"));
  for (const title of gone) assert.ok(!given.includes(JSON.stringify(title).slice(1, -1)), title);
  assert.ok(pages["week-view-with-profile-hidden"].includes("Hidden:") && !given.includes("Hidden:"));
});

test("a screensaver is given no location, note, link or identifier of an event by the week, the day or the agenda", () => {
  assert.ok(pages["day-view-with-profiles"].includes("Pool") && pages["agenda-view-with-profiles"].includes("Bring towels"));
  for (const name of viewPages) {
    const given = JSON.stringify(readView(name));
    for (const word of ["Pool", "Bring towels", "Lake", "Details", "Continues", "Repeats", "↻"]) assert.ok(!given.includes(word), `${name}: ${word}`);
    assert.doesNotMatch(given, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}|\/wall|href/, name);
    const ids = readView(name).days.flatMap(({ events }) => events.map(({ id }) => id));
    assert.equal(new Set(ids).size, ids.length, name);
  }
});

test("the meals of a week, a day and an agenda are none of what a screensaver is given, and stand apart from the entries it reads", () => {
  for (const kind of ["week", "day", "agenda"] as const) {
    const name = `${kind}-view-with-meals`;
    const calendar = calendarOf(pages[name]);
    const entries = Array.from(calendar.querySelectorAll(".meals .meal-entry"), ({ textContent }) => textContent);
    assert.ok(entries.length >= 2, `${name} was expected to hold meals`);
    const given = readView(name);
    for (const word of [...entries, "Dinner", "Snack"]) assert.ok(!JSON.stringify(given).includes(word), `${name}: ${word}`);
    // The reader takes an entry from a date's events by its title. No meal is in such a list or has such a title.
    assert.ok(Array.from(calendar.querySelectorAll(".event-title")).length > 0, `${name} was expected to hold events`);
    for (const inside of [".events .meals", ".events .meal-entry", ".meals .event-title", ".meals .events"]) {
      assert.equal(Array.from(calendar.querySelectorAll(inside)).length, 0, `${name}: ${inside}`);
    }
    // All else is as on the same page without its meals, but for a date that an agenda lists for them alone, which has its heading and nothing else.
    const without = readView("", kind, pages[name].replaceAll(/<ul class="meals"[\s\S]*?<\/ul>/g, ""));
    assert.deepEqual(given, without, name);
    assert.ok(given.days.some(({ events }) => events.length > 0), name);
  }
  const mealsAlone = viewCalendar("agenda", markupTree('<div><ol class="agenda"><li><h2><time datetime="2027-06-10">Thursday, June 10</time></h2><ul class="meals"><li><span class="meal-entry">Tacos</span></li></ul></li></ol></div>'), "");
  assert.deepEqual(mealsAlone.days.map(({ heading, events, more, nothing }) => ({ heading, events, more, nothing })), [{ heading: "Thursday, June 10", events: [], more: 0, nothing: undefined }]);
});

test("a week, a day and an agenda with nothing in them are told with what the page says of that", () => {
  for (const [kind, when] of [["week", "this week"], ["day", "on this day"], ["agenda", "in these four weeks"]] as const) {
    const says = emptyMessage({ inPeriod: [], occurrences: [] }, when);
    assert.ok(says);
    assert.equal(viewCalendar(kind, markupTree(`<div>${says}</div>`), "").empty, `No events ${when}.`);
    assert.equal(readView(`${kind}-view-with-profiles`).empty, "");
  }
});

test("a date of the agenda with nothing on it is told with what the page says of that, and no other date is", () => {
  const today = `<ol class="agenda"><li><h2><time datetime="2027-06-10" aria-current="date">Thursday, June 10</time></h2><p class="nothing-scheduled">Nothing scheduled today.</p></li></ol>`;
  assert.equal(viewCalendar("agenda", markupTree(`<div>${today}</div>`), "").days[0].nothing, "Nothing scheduled today.");
  for (const name of viewPages) for (const { heading, nothing } of readView(name).days) assert.equal(nothing, undefined, heading);
});

test("the week, day and agenda that a snapshot reply carries, without links, give every date, entry and count of it too", () => {
  const replies = recordedFiles(recorded, "snapshot-replies/");
  for (const kind of ["week", "day", "agenda"] as const) {
    const { view, title, calendarHtml } = JSON.parse(replies[kind]);
    assert.equal(view, kind);
    assertTellsAll(kind, calendarHtml, viewCalendar(kind, markupTree(calendarHtml), title));
  }
});

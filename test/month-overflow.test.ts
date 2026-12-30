// Request-level tests of a crowded day in the month view (#135): a day cell draws at most three entries, and a date
// with more draws its first two in the order the agenda lists a date and a "+N more" control that opens its day view.
// The server writes the rest hidden, with a hidden "+N more" on a date that draws all it has, so that the wall page's
// script can draw as many as the date's week holds (#134, test/browser/month-fit.test.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { moreOnDateName, wallHooks } from "../src/browser/wall-markup.ts";
import { stylesheet } from "../src/stylesheet.ts";
import { lesson, recital, seriesHousehold, type SeriesHousehold } from "./series-fixture.ts";

/** Adds a single event to the household's calendar from the wall display. */
async function addEvent(household: SeriesHousehold, fields: Record<string, string>) {
  const response = await household.post("/wall/events", {
    requestId: crypto.randomUUID(), location: "", notes: "", timezone: "America/Chicago", month: "2027-06", ...fields,
  }, household.wall);
  assert.equal(response.status, 303, fields.title);
}

/** Adds a timed event of an hour on a date in June 2027, starting at an hour of the household's clock. */
const addTimed = (household: SeriesHousehold, title: string, date: string, hour: number, fields: Record<string, string> = {}) => {
  const at = (hours: number) => `${date}T${String(hours).padStart(2, "0")}:00`;
  return addEvent(household, { title, kind: "timed", startsAt: at(hour), endsAt: at(hour + 1), ...fields });
};

/** The calendar element of a live page, or the calendar of a snapshot reply. */
function calendarOf(page: string) {
  return page.match(/<div class="calendar"[^>]*>([\s\S]*?)<\/div>\s*<\/main>/)?.[1] ?? page;
}

type More = { text: string; href: string | undefined; name: string | undefined; markup: string };

/** Each entry a date's cell writes, drawn or hidden. */
function itemsOf(page: string, date: string) {
  const cell = calendarOf(page).match(new RegExp(`<td>(?:(?!</td>)[\\s\\S])*?datetime="${date}"[\\s\\S]*?</td>`))?.[0] ?? "";
  const list = cell.match(/<ul class="events">([\s\S]*?)<\/ul>/)?.[1] ?? "";
  return Array.from(list.matchAll(/<li(?: [^>]*)?>[\s\S]*?<\/li>/g), ([item]) => item);
}

const titleOf = (item: string) => item.match(/<span class="event-title">([^<]+)<\/span>/)?.[1] ?? "";
const isMore = (item: string) => item.startsWith(`<li ${wallHooks.moreOnDate}`);

/** The title of every card a date's cell writes, in order, those it draws and those it hides. */
const writtenCards = (page: string, date: string) => itemsOf(page, date).filter((item) => !isMore(item)).map(titleOf);

/** What a date's cell draws: the title of each card, in order, and its "+N more" control, if it has one. */
function cellOf(page: string, date: string): { cards: string[]; more: More | undefined } {
  const items = itemsOf(page, date).filter((item) => !/^<li\b[^>]* hidden="">/.test(item));
  const more = items.find(isMore);
  return {
    cards: items.filter((item) => item !== more).map(titleOf),
    more: more === undefined ? undefined : {
      text: more.replace(/<[^>]+>/g, "").trim(),
      href: more.match(/href="([^"]+)"/)?.[1].replaceAll("&amp;", "&"),
      name: more.match(/aria-label="([^"]+)"/)?.[1],
      markup: more,
    },
  };
}

test("a date with three occurrences shows three cards and no control; one with four shows two cards and \"+2 more\", and one with seven two cards and \"+5 more\"", async (t) => {
  const household = await seriesHousehold(t);
  for (const hour of [9, 10, 11]) await addTimed(household, `Tuesday ${hour}`, "2027-06-15", hour);
  for (const hour of [9, 10, 11, 12]) await addTimed(household, `Wednesday ${hour}`, "2027-06-16", hour);
  for (const hour of [8, 9, 10, 11, 12, 13, 14]) await addTimed(household, `Friday ${hour}`, "2027-06-18", hour);

  const june = await household.monthView();

  assert.deepEqual(cellOf(june, "2027-06-15"), { cards: ["Tuesday 9", "Tuesday 10", "Tuesday 11"], more: undefined });
  const wednesday = cellOf(june, "2027-06-16");
  assert.deepEqual(wednesday.cards, ["Wednesday 9", "Wednesday 10"]);
  assert.equal(wednesday.more?.text, "+2 more");
  const friday = cellOf(june, "2027-06-18");
  assert.deepEqual(friday.cards, ["Friday 8", "Friday 9"]);
  assert.equal(friday.more?.text, "+5 more");
  // Every card is written, the ones not drawn hidden, and each date with a card begins with "+N more", hidden on one
  // that draws all it has.
  assert.deepEqual(writtenCards(june, "2027-06-18"), [8, 9, 10, 11, 12, 13, 14].map((hour) => `Friday ${hour}`));
  assert.match(itemsOf(june, "2027-06-15").at(0) ?? "", new RegExp(`^<li ${wallHooks.moreOnDate} hidden=""><a [^>]*aria-label="\\+0 more: 0 events, Tuesday, June 15"><span>\\+0 more</span></a></li>$`));
  // A date with one occurrence is as it was.
  assert.deepEqual(cellOf(june, "2027-06-21"), { cards: ["Piano lesson"], more: undefined });
});

test("a crowded date shows its all-day occurrence and its earliest timed one for events stored in another order, and a date with two occurrences stored later-first lists the earlier first", async (t) => {
  const household = await seriesHousehold(t);
  // The calendar answers in the order of each event's start and then its identifier: the lesson, a series from June
  // 10, comes before anything stored on a later date, and the event stored first here starts latest.
  await addTimed(household, "Evening walk", "2027-06-14", 19);
  await addTimed(household, "Haircut", "2027-06-14", 9);
  await addEvent(household, { title: "Camp", kind: "all-day", date: "2027-06-12", lastDate: "2027-06-14" });
  await addTimed(household, "Coffee", "2027-06-10", 11);

  const june = await household.monthView();

  // June 14: the lesson at 4:00 PM, the walk at 7:00 PM, the haircut at 9:00 AM and the camp all day, in that order of answer.
  const monday = cellOf(june, "2027-06-14");
  assert.deepEqual(monday.cards, ["Camp", "Haircut"]);
  assert.equal(monday.more?.text, "+2 more");
  // June 10: the lesson at 4:00 PM is answered before the coffee at 11:00 AM.
  assert.deepEqual(cellOf(june, "2027-06-10"), { cards: ["Coffee", "Piano lesson"], more: undefined });
});

test("an all-day event over three dates counts on each of them: the date that also has three timed occurrences shows it, the earliest timed one and \"+2 more\"", async (t) => {
  const household = await seriesHousehold(t);
  await addEvent(household, { title: "Grandparents visit", kind: "all-day", date: "2027-06-15", lastDate: "2027-06-17" });
  for (const hour of [15, 8, 12]) await addTimed(household, `Errand ${hour}`, "2027-06-16", hour);

  const june = await household.monthView();

  assert.deepEqual(cellOf(june, "2027-06-15"), { cards: ["Grandparents visit"], more: undefined });
  const wednesday = cellOf(june, "2027-06-16");
  assert.deepEqual(wednesday.cards, ["Grandparents visit", "Errand 8"]);
  assert.equal(wednesday.more?.text, "+2 more");
  // June 17 also has the lesson: two occurrences, both shown.
  assert.deepEqual(cellOf(june, "2027-06-17"), { cards: ["Grandparents visit", "Piano lesson"], more: undefined });
});

test("the control links to the day view of its date, which holds every occurrence it counted, and two crowded dates' controls are named apart by their count and date", async (t) => {
  const household = await seriesHousehold(t);
  for (const hour of [9, 10, 11, 12]) await addTimed(household, `Wednesday ${hour}`, "2027-06-16", hour);
  for (const hour of [8, 9, 10, 11, 12, 13, 14]) await addTimed(household, `Friday ${hour}`, "2027-06-18", hour);

  const june = await household.monthView();
  const wednesday = cellOf(june, "2027-06-16").more;
  const friday = cellOf(june, "2027-06-18").more;

  assert.equal(wednesday?.href, "/wall/calendar?view=day&date=2027-06-16");
  assert.equal(wednesday?.name, "+2 more: 2 events, Wednesday, June 16");
  assert.equal(friday?.href, "/wall/calendar?view=day&date=2027-06-18");
  assert.equal(friday?.name, "+5 more: 5 events, Friday, June 18");
  // Each name differs from the date's own link, named "Wednesday, June 16, 2027", and from every other control's.
  const names = Array.from(june.matchAll(/<(?:a|summary)\b[^>]*aria-label="([^"]+)"/g), ([, name]) => name);
  assert.deepEqual(names.filter((name, at) => names.indexOf(name) !== at), []);
  assert.ok(names.includes("Wednesday, June 16, 2027"));

  const day = await (await household.send(wednesday?.href ?? "", household.wall)).text();
  const titles = Array.from(day.matchAll(/<span class="event-title">([^<]+)<\/span>/g), ([, title]) => title);
  assert.deepEqual(titles, ["Wednesday 9", "Wednesday 10", "Wednesday 11", "Wednesday 12"]);
});

test("with calendar visibility busy-only a crowded date shows two Busy cards and the control, and nothing about what it counts; with hidden there is no control", async (t) => {
  const household = await seriesHousehold(t);
  // June 14 has the lesson, an occurrence of a series, and three more with a location and notes.
  for (const hour of [9, 10, 11]) {
    await addTimed(household, `Appointment ${hour}`, "2027-06-14", hour, { location: "Main Street", notes: "Bring the forms" });
  }
  await household.setAccess("busy-only", false);

  const busy = await household.monthView();
  const monday = cellOf(busy, "2027-06-14");
  assert.deepEqual(monday.cards, ["Busy", "Busy"]);
  assert.equal(monday.more?.text, "+2 more");
  assert.equal(monday.more?.href, "/wall/calendar?view=day&date=2027-06-14");
  assert.equal(monday.more?.name, "+2 more: 2 events, Monday, June 14");
  const shown = busy.slice(busy.indexOf("<main"), busy.indexOf("</main>"));
  for (const detail of ["Appointment", "Piano lesson", "Main Street", "Bring the", "Repeats", lesson, "/wall/events/"]) {
    assert.equal(shown.includes(detail), false, detail);
  }
  // The control carries nothing but its count and its date: no time, title or identifier of what it counts.
  assert.doesNotMatch(monday.more?.markup ?? "", /\d:\d\d|<time|event=/);

  await household.setAccess("hidden", false);
  const hidden = await household.monthView();
  assert.equal(calendarOf(hidden).includes(wallHooks.moreOnDate), false);
  assert.doesNotMatch(calendarOf(hidden), /more/);
  assert.match(hidden, /No events this month\./);
});

test("the snapshot reply for a month with a crowded date holds \"+N more\" for it as text, and contains no link", async (t) => {
  const household = await seriesHousehold(t);
  for (const hour of [9, 10, 11, 12, 13]) await addTimed(household, `Wednesday ${hour}`, "2027-06-16", hour);

  const { calendarHtml } = await (await household.send("/wall/snapshot?month=2027-06", household.wall)).json();

  const wednesday = cellOf(calendarHtml, "2027-06-16");
  assert.deepEqual(wednesday.cards, ["Wednesday 9", "Wednesday 10"]);
  assert.equal(wednesday.more?.text, "+3 more");
  assert.equal(wednesday.more?.href, undefined);
  assert.doesNotMatch(calendarHtml, /<a\b|href=/);
});

test("a cancelled occurrence is not counted, and a changed one is counted on the date its replacement falls on", async (t) => {
  const household = await seriesHousehold(t);
  // June 17 has the lesson and three more; June 18 has three, and the lesson of June 14 is moved there as a recital.
  for (const hour of [9, 10, 11]) await addTimed(household, `Thursday ${hour}`, "2027-06-17", hour);
  for (const hour of [9, 10, 11]) await addTimed(household, `Friday ${hour}`, "2027-06-18", hour);
  assert.equal(cellOf(await household.monthView(), "2027-06-17").more?.text, "+2 more");

  await household.cancelOccurrence("2027-06-17");
  await household.changeOccurrence("2027-06-14", recital);
  const june = await household.monthView();

  assert.deepEqual(cellOf(june, "2027-06-17"), { cards: ["Thursday 9", "Thursday 10", "Thursday 11"], more: undefined });
  const friday = cellOf(june, "2027-06-18");
  assert.deepEqual(friday.cards, ["Friday 9", "Friday 10"]);
  assert.equal(friday.more?.text, "+2 more");
  assert.deepEqual(cellOf(june, "2027-06-14"), { cards: [], more: undefined });
});

test("the control is a declared markup hook that the one stylesheet draws, with no style attribute", async (t) => {
  const household = await seriesHousehold(t);
  for (const hour of [9, 10, 11, 12]) await addTimed(household, `Wednesday ${hour}`, "2027-06-16", hour);

  const more = cellOf(await household.monthView(), "2027-06-16").more;

  assert.match(more?.markup ?? "", new RegExp(`^<li ${wallHooks.moreOnDate}><a [^>]*><span>\\+2 more</span></a></li>$`));
  assert.ok(stylesheet.includes(`[${wallHooks.moreOnDate}]`));
});

test("the name of \"+N more\" starts with the words it shows and says the events, the meals or both that it counts, each in the singular or plural", () => {
  assert.equal(moreOnDateName(1, 2), "+3 more: 1 event and 2 meals");
  assert.equal(moreOnDateName(2, 1), "+3 more: 2 events and 1 meal");
  assert.equal(moreOnDateName(1, 0), "+1 more: 1 event");
  assert.equal(moreOnDateName(4, 0), "+4 more: 4 events");
  assert.equal(moreOnDateName(0, 1), "+1 more: 1 meal");
  assert.equal(moreOnDateName(0, 4), "+4 more: 4 meals");
});

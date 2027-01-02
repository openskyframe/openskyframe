// Request-level tests of opening a day (#133): a day's number in the month view, a day's heading in the week view and
// a date heading in the agenda view each link to the day view of its date, named by its full date. In a snapshot,
// where nothing is a link, each is plain text.
import assert from "node:assert/strict";
import { test } from "node:test";
import { dateOf, dayOf } from "../src/browser/calendar-date.ts";
import { lessonDates, seriesHousehold, type SeriesHousehold } from "./series-fixture.ts";

const fullDate = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

/** The calendar element of a live page: what the view shows, without its toolbar. */
function calendarOf(page: string) {
  return page.match(/<div class="calendar"[^>]*>([\s\S]*?)<\/div>\s*<\/main>/)?.[1] ?? "";
}

/** Each link in some markup to a day view: the date it opens, its accessible name and the date of the time it wraps. */
function dayLinksOf(markup: string) {
  return Array.from(markup.matchAll(/<a href="\/wall\/calendar\?view=day&amp;date=([^"]+)" aria-label="([^"]+)">\s*<time [^>]*datetime="([^"]+)"[^>]*>(?:[^<]|<\/?span\b[^>]*>)*<\/time>\s*<\/a>/g),
    ([, date, name, shown]) => ({ date, name, shown }));
}

/** The links a list of dates is expected to have: each to its day view, named by its full date. */
const linksTo = (dates: readonly string[]) => dates.map((date) => ({ date, name: fullDate.format(new Date(date)), shown: date }));

const datesFrom = (first: string, count: number) => Array.from({ length: count }, (_, index) => dateOf(dayOf(first) + index));

const pageOf = async ({ send, wall }: SeriesHousehold, query: string) => (await send(`/wall/calendar?${query}`, wall)).text();
const snapshotOf = async ({ send, wall }: SeriesHousehold, query: string) => (await send(`/wall/snapshot?${query}`, wall)).json();

test("every date of the month view links to the day view of that date, named by its full date, and a date outside the month has no link", async (t) => {
  const household = await seriesHousehold(t);

  const june = calendarOf(await pageOf(household, "month=2027-06"));
  assert.deepEqual(dayLinksOf(june), linksTo(datesFrom("2027-06-01", 30)));
  // The month begins on a Tuesday and ends on a Wednesday: its first and last weeks hold dates outside it, which are empty.
  assert.equal(Array.from(june.matchAll(/<td class="outside"><\/td>/g)).length, 2 + 3);
  // A date's number is its link's only content, and the date's cards follow the link.
  assert.match(june, /<td><a href="\/wall\/calendar\?view=day&amp;date=2027-06-10" aria-label="Thursday, June 10, 2027"><time class="day-number" datetime="2027-06-10">10<\/time><\/a>\s*<ul class="events">[\s\S]*?Piano lesson/);

  // Today keeps its mark inside its link.
  const january = calendarOf(await pageOf(household, "month=2027-01"));
  assert.deepEqual(dayLinksOf(january), linksTo(datesFrom("2027-01-01", 31)));
  assert.match(january, /<a href="\/wall\/calendar\?view=day&amp;date=2027-01-04" aria-label="Monday, January 4, 2027"><time class="day-number" aria-current="date" datetime="2027-01-04">4<\/time><\/a>/);
});

test("every day heading of the week view links to the day view of that date, named by its full date", async (t) => {
  const household = await seriesHousehold(t);

  const week = calendarOf(await pageOf(household, "view=week&date=2027-06-16"));
  assert.deepEqual(dayLinksOf(week), linksTo(datesFrom("2027-06-13", 7)));
  assert.match(week, /<h2 aria-label="Wednesday, June 16"><a href="\/wall\/calendar\?view=day&amp;date=2027-06-16" aria-label="Wednesday, June 16, 2027"><time datetime="2027-06-16"><span class="full-date">Wednesday, June 16<\/span><span class="short-date"><span class="short-weekday">We<span class="third-letter">d<\/span><\/span> 16<\/span><\/time><\/a><\/h2>/);

  // A week across New Year, with today in it, names each date in full and keeps today's mark.
  const newYear = calendarOf(await pageOf(household, "view=week&date=2027-01-04"));
  assert.deepEqual(dayLinksOf(newYear), linksTo(datesFrom("2027-01-03", 7)));
  assert.match(newYear, /aria-label="Monday, January 4, 2027"><time datetime="2027-01-04" aria-current="date"><span class="full-date">Monday, January 4<\/span><span class="short-date"><span class="short-weekday">Mo<span class="third-letter">n<\/span><\/span> 4<\/span><\/time><\/a><\/h2>/);
});

test("every date heading of the agenda view links to the day view of that date, named by its full date", async (t) => {
  const household = await seriesHousehold(t);

  const agenda = calendarOf(await pageOf(household, "view=agenda&date=2027-06-01"));
  assert.deepEqual(dayLinksOf(agenda), linksTo(lessonDates.filter((date) => date <= "2027-06-28")));
  assert.match(agenda, /<h2><a href="\/wall\/calendar\?view=day&amp;date=2027-06-10" aria-label="Thursday, June 10, 2027"><time datetime="2027-06-10">Thursday, June 10<\/time><\/a><\/h2>/);

  // Today's section, with nothing on it, is linked too and keeps its mark.
  const today = calendarOf(await pageOf(household, "view=agenda&date=2027-01-01"));
  assert.deepEqual(dayLinksOf(today), linksTo(["2027-01-04"]));
  assert.match(today, /<time datetime="2027-01-04" aria-current="date">Monday, January 4<\/time><\/a><\/h2>/);
});

test("no two of a view's links to a day view share a name, and none shares a name with any other control of the view", async (t) => {
  const household = await seriesHousehold(t);
  for (const query of ["month=2027-06", "view=week&date=2027-06-16", "view=agenda&date=2027-06-01"]) {
    const page = await pageOf(household, query);
    const names = Array.from(page.matchAll(/<(?:a|summary)\b[^>]*aria-label="([^"]+)"/g), ([, name]) => name);
    assert.deepEqual(names.filter((name, at) => names.indexOf(name) !== at), [], query);
  }
});

test("the snapshot reply of the month, week and agenda views contains no link, and each date there is plain text", async (t) => {
  const household = await seriesHousehold(t);
  for (const [query, dates] of [
    ["month=2027-06", datesFrom("2027-06-01", 30)],
    ["view=week&date=2027-06-16", datesFrom("2027-06-13", 7)],
    ["view=agenda&date=2027-06-01", lessonDates.filter((date) => date <= "2027-06-28")],
  ] as const) {
    assert.ok(dayLinksOf(await pageOf(household, query)).length, query);
    const { calendarHtml } = await snapshotOf(household, query);
    assert.doesNotMatch(calendarHtml, /<a\b|href=/, query);
    const shown = Array.from(calendarHtml.matchAll(/<time [^>]*datetime="([^"]+)"[^>]*>(?:[^<]|<\/?span\b[^>]*>)*<\/time>/g), ([, date]) => date as string);
    assert.deepEqual(dates.filter((date) => !shown.includes(date)), [], query);
  }
});

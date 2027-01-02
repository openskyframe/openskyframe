// Request-level tests of the week view (#132): the seven household dates from Sunday to Saturday as columns against
// one shared set of hours, with an all-day region across the top in which an all-day event over several dates is one entry.
import assert from "node:assert/strict";
import { test } from "node:test";
import { wallHooks, weekViewHookValues } from "../src/browser/wall-markup.ts";
import { stylesheet } from "../src/stylesheet.ts";
import { lesson as lessonId, linksOf, postedBy, recital, seriesHousehold, toolbarOf, withoutReturnAddress, type SeriesHousehold } from "./series-fixture.ts";

/** Adds a single event to the household's calendar from the wall display. */
async function addEvent(household: SeriesHousehold, fields: Record<string, string>) {
  const response = await household.post("/wall/events", {
    requestId: crypto.randomUUID(), location: "", notes: "", timezone: "America/Chicago", month: "2027-03", ...fields,
  }, household.wall);
  assert.equal(response.status, 303, fields.title);
}

/** An event identifier that sorts by the number given, so that the order of the calendar's answer is known. */
const ordered = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;

const weekPage = async ({ send, wall }: SeriesHousehold, date?: string) =>
  (await send(`/wall/calendar?view=week${date === undefined ? "" : `&date=${date}`}`, wall)).text();

/** The text of some markup, with its tags left out and its spaces made plain. */
function text(markup: string) {
  return markup.replace(/<span role="img"[^>]*>.<\/span>/gu, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

/** The calendar element of a live page: what the week view shows. */
function calendarOf(page: string) {
  return page.match(/<div class="calendar"[^>]*>([\s\S]*?)<\/div>\s*<\/main>/)?.[1] ?? "";
}

/** The dates of the week, in the order of the markup: each one's date and its heading's name. */
function datesOf(page: string) {
  return Array.from(calendarOf(page).matchAll(/<h2 aria-label="([^"]+)">(?:<a [^>]*>)?<time datetime="([^"]+)"[^>]*>(?:[^<]|<\/?span\b[^>]*>)*<\/time>(?:<\/a>)?<\/h2>/g), ([, name, date]) => [date, name]);
}

/** What the dates' headings show, in the order of the markup: each one's full date and its short form for a narrow column. */
function shownDatesOf(page: string) {
  return Array.from(calendarOf(page).matchAll(/<h2 [^>]*>(?:<a [^>]*>)?<time [^>]*><span class="full-date">([^<]+)<\/span><span class="short-date"><span class="short-weekday">([^<]+)<span class="third-letter">([^<]+)<\/span><\/span>([^<]+)<\/span><\/time>(?:<\/a>)?<\/h2>/g),
    ([, full, two, third, number]) => [full, two + third + number]);
}

test("a week view with a Wednesday date holds the seven dates from the Sunday before to the Saturday after and is headed by that view period in words; a week across New Year names both years", async (t) => {
  const household = await seriesHousehold(t);

  const page = await weekPage(household, "2027-06-16");
  assert.match(page, /<h1 aria-label="June 13 – 19, 2027"/);
  assert.deepEqual(datesOf(page), [
    ["2027-06-13", "Sunday, June 13"], ["2027-06-14", "Monday, June 14"], ["2027-06-15", "Tuesday, June 15"],
    ["2027-06-16", "Wednesday, June 16"], ["2027-06-17", "Thursday, June 17"], ["2027-06-18", "Friday, June 18"],
    ["2027-06-19", "Saturday, June 19"],
  ]);
  assert.deepEqual(shownDatesOf(page), [
    ["Sunday, June 13", "Sun 13"], ["Monday, June 14", "Mon 14"], ["Tuesday, June 15", "Tue 15"], ["Wednesday, June 16", "Wed 16"],
    ["Thursday, June 17", "Thu 17"], ["Friday, June 18", "Fri 18"], ["Saturday, June 19", "Sat 19"],
  ]);

  const newYear = await weekPage(household, "2027-12-29");
  assert.match(newYear, /<h1 aria-label="December 26, 2027 – January 1, 2028"/);
  assert.deepEqual(datesOf(newYear).map(([date]) => date),
    ["2027-12-26", "2027-12-27", "2027-12-28", "2027-12-29", "2027-12-30", "2027-12-31", "2028-01-01"]);
});

/** The markup of one date of the week: its heading, its entries of the all-day region and its timed region. */
function dateOf(page: string, date: string) {
  return calendarOf(page).match(new RegExp(`<li data-day-of-week="\\d">(?:(?!<li data-day-of-week)[\\s\\S])*?<time datetime="${date}"[\\s\\S]*?</ol></li>`))?.[0] ?? "";
}

type Entry = { text: string; hooks: Record<string, string>; href: string | undefined; name: string | undefined };

/** Each entry of a list, in the order of the markup: its text, its markup hooks, its link and the link's accessible name. */
function entriesOf(list: string): Entry[] {
  return Array.from(list.matchAll(/<li( class="more")?((?: data-[a-z-]+="[^"]*")*)>([\s\S]*?)<\/li>/g), ([, , hooks, content]) => ({
    text: text(content),
    hooks: Object.fromEntries(Array.from(hooks.matchAll(/(data-[a-z-]+)="([^"]*)"/g), ([, name, value]) => [name, value])),
    href: content.match(/href="([^"]+)"/)?.[1].replaceAll("&amp;", "&"),
    name: content.match(/aria-label="([^"]+)"/)?.[1],
  }));
}

/** The entries of the all-day region written under a date: those whose first date in the week it is, and its "N more". */
function allDayOf(page: string, date: string) {
  return entriesOf(dateOf(page, date).match(/<ul class="lanes"[^>]*>([\s\S]*?)<\/ul>/)?.[1] ?? "");
}

/** The blocks and "N more" entries of a date's timed region. */
function blocksOf(page: string, date: string) {
  return entriesOf(dateOf(page, date).match(/<ol class="blocks"[^>]*>([\s\S]*?)<\/ol>/)?.[1] ?? "");
}

test("a week with a clock change in America/Chicago holds seven dates and every occurrence stored in it, each with its true times written", async (t) => {
  const household = await seriesHousehold(t);
  // Clocks go forward at 2:00 AM on Sunday March 14, 2027, and back at 2:00 AM on Sunday November 7, 2027.
  await addEvent(household, { title: "Early flight", kind: "timed", startsAt: "2027-03-14T01:30", endsAt: "2027-03-14T03:30" });
  await addEvent(household, { title: "Breakfast", kind: "timed", startsAt: "2027-03-14T08:00", endsAt: "2027-03-14T09:00" });
  await addEvent(household, { title: "Monday meeting", kind: "timed", startsAt: "2027-03-15T10:00", endsAt: "2027-03-15T11:00" });
  await addEvent(household, { title: "Night feed", kind: "timed", startsAt: "2027-11-07T00:30", endsAt: "2027-11-07T02:30", month: "2027-11" });
  await addEvent(household, { title: "Saturday market", kind: "timed", startsAt: "2027-11-13T09:00", endsAt: "2027-11-13T10:00", month: "2027-11" });

  const spring = await weekPage(household, "2027-03-17");
  assert.equal(datesOf(spring).length, 7);
  assert.deepEqual(blocksOf(spring, "2027-03-14").map(({ text }) => text), ["Early flight 1:30 AM – 3:30 AM", "Breakfast 8:00 AM – 9:00 AM"]);
  assert.match(spring, /<time datetime="2027-03-14T07:30:00.000Z">1:30\sAM<\/time>[\s\S]*<time datetime="2027-03-14T08:30:00.000Z">3:30\sAM<\/time>/);
  assert.deepEqual(blocksOf(spring, "2027-03-15").map(({ text }) => text), ["Monday meeting 10:00 AM – 11:00 AM"]);

  const autumn = await weekPage(household, "2027-11-10");
  assert.deepEqual(datesOf(autumn).map(([date]) => date),
    ["2027-11-07", "2027-11-08", "2027-11-09", "2027-11-10", "2027-11-11", "2027-11-12", "2027-11-13"]);
  assert.deepEqual(blocksOf(autumn, "2027-11-07").map(({ text }) => text), ["Night feed 12:30 AM – 2:30 AM"]);
  assert.match(autumn, /<time datetime="2027-11-07T05:30:00.000Z">12:30\sAM<\/time>[\s\S]*<time datetime="2027-11-07T08:30:00.000Z">2:30\sAM<\/time>/);
  assert.deepEqual(blocksOf(autumn, "2027-11-13").map(({ text }) => text), ["Saturday market 9:00 AM – 10:00 AM"]);
});

test("an all-day event from Tuesday to Thursday is one entry under Tuesday naming its dates and spanning three; one from the week before and one into the week after each say so", async (t) => {
  const household = await seriesHousehold(t);
  await addEvent(household, { title: "Grandparents visit", kind: "all-day", date: "2027-03-09", lastDate: "2027-03-11" });
  await addEvent(household, { title: "Ski trip", kind: "all-day", date: "2027-03-04", lastDate: "2027-03-08" });
  await addEvent(household, { title: "Spring break", kind: "all-day", date: "2027-03-12", lastDate: "2027-03-16" });

  const page = await weekPage(household, "2027-03-10");

  assert.equal(page.match(/<span class="event-title">Grandparents visit</g)?.length, 1);
  assert.deepEqual(allDayOf(page, "2027-03-09").map(({ text, hooks }) => [text, hooks[wallHooks.days]]),
    [["Grandparents visit All day, March 9 – 11, 2027", "3"]]);
  assert.deepEqual(allDayOf(page, "2027-03-07").map(({ text, hooks }) => [text, hooks[wallHooks.days]]),
    [["Ski trip All day, March 4 – 8, 2027 Continues from before the week", "2"]]);
  assert.deepEqual(allDayOf(page, "2027-03-12").map(({ text, hooks }) => [text, hooks[wallHooks.days]]),
    [["Spring break All day, March 12 – 16, 2027 Continues after the week", "2"]]);
  for (const date of ["2027-03-08", "2027-03-10", "2027-03-11", "2027-03-13"]) assert.deepEqual(allDayOf(page, date), [], date);
});

test("three all-day events sharing a date are in three lanes; with five on one date two are drawn and the date carries \"3 more\" leading to its day view", async (t) => {
  const household = await seriesHousehold(t);
  await addEvent(household, { title: "Long holiday", kind: "all-day", date: "2027-03-08", lastDate: "2027-03-10" });
  for (const [index, title] of ["Bin day", "Library books due"].entries()) {
    await addEvent(household, { requestId: ordered(index), title, kind: "all-day", date: "2027-03-09" });
  }
  for (const [index, title] of ["One", "Two", "Three", "Four", "Five"].entries()) {
    await addEvent(household, { requestId: ordered(10 + index), title: `Fair ${title}`, kind: "all-day", date: "2027-03-12" });
  }

  const page = await weekPage(household, "2027-03-10");

  assert.match(page, /<div class="week-view" data-lanes="3" role="group" aria-label="Week, March 7 – 13, 2027" tabindex="0" data-all-day-scrolls>/);
  assert.deepEqual(allDayOf(page, "2027-03-08").map(({ text, hooks }) => [text.split(" All")[0], hooks[wallHooks.lane]]), [["Long holiday", "0"]]);
  assert.deepEqual(allDayOf(page, "2027-03-09").map(({ text, hooks }) => [text.split(" All")[0], hooks[wallHooks.lane]]),
    [["Bin day", "1"], ["Library books due", "2"]]);
  assert.deepEqual(allDayOf(page, "2027-03-12").map(({ text, hooks, href, name }) => ({ text, lane: hooks[wallHooks.lane], href, name })), [
    { text: "Fair One All day", lane: "0", href: allDayOf(page, "2027-03-12")[0].href, name: "Fair One, Friday, March 12" },
    { text: "Fair Two All day", lane: "1", href: allDayOf(page, "2027-03-12")[1].href, name: "Fair Two, Friday, March 12" },
    { text: "3 more", lane: "2", href: "/wall/calendar?view=day&date=2027-03-12", name: "3 more all-day events, Friday, March 12" },
  ]);
  assert.doesNotMatch(page, /Fair Three|Fair Four|Fair Five/);
});

test("a day with three overlapping timed occurrences draws one of them and \"2 more\" leading to its day view, and no two \"N more\" on the page share an accessible name", async (t) => {
  const household = await seriesHousehold(t);
  for (const date of ["2027-03-09", "2027-03-10"]) {
    for (const [title, start, end] of [["Swimming", "09:00", "10:30"], ["Optician", "10:00", "11:00"], ["Call with school", "10:15", "10:45"]]) {
      await addEvent(household, { title, kind: "timed", startsAt: `${date}T${start}`, endsAt: `${date}T${end}` });
    }
  }
  await addEvent(household, { title: "Lunch", kind: "timed", startsAt: "2027-03-10T12:00", endsAt: "2027-03-10T13:00" });
  await addEvent(household, { title: "Dinner", kind: "timed", startsAt: "2027-03-10T12:30", endsAt: "2027-03-10T13:30" });
  await addEvent(household, { title: "Late call", kind: "timed", startsAt: "2027-03-10T12:45", endsAt: "2027-03-10T13:15" });
  for (const title of ["One", "Two", "Three", "Four"]) await addEvent(household, { title: `Fair ${title}`, kind: "all-day", date: "2027-03-10" });

  const page = await weekPage(household, "2027-03-10");

  assert.deepEqual(blocksOf(page, "2027-03-09").map(({ text, hooks, href }) => ({ text, column: hooks[wallHooks.column], columns: hooks[wallHooks.columns], href: href?.replace(/event=[^&]+/, "event=…") })), [
    { text: "Swimming 9:00 AM – 10:30 AM", column: "0", columns: "2", href: "/wall/events/view?event=…&month=2027-03&view=week&date=2027-03-10" },
    { text: "2 more", column: "1", columns: "2", href: "/wall/calendar?view=day&date=2027-03-09" },
  ]);
  const names = Array.from(calendarOf(page).matchAll(/<li class="more"[^>]*><a [^>]*aria-label="([^"]+)"/g), ([, name]) => name);
  assert.deepEqual(names, [
    "2 more from 9:00 AM, Tuesday, March 9",
    "2 more all-day events, Wednesday, March 10",
    "2 more from 9:00 AM, Wednesday, March 10",
    "2 more from 12:00 PM, Wednesday, March 10",
  ]);
});

test("with one occurrence at 5:30 on one date only, every date of the week shows the hours from 5:00", async (t) => {
  const household = await seriesHousehold(t);
  await addEvent(household, { title: "Early train", kind: "timed", startsAt: "2027-03-11T05:30", endsAt: "2027-03-11T06:30" });
  await addEvent(household, { title: "Morning swim", kind: "timed", startsAt: "2027-03-08T09:00", endsAt: "2027-03-08T10:00" });

  const page = await weekPage(household, "2027-03-10");

  const firstHours = Array.from(calendarOf(page).matchAll(/<ol class="(blocks|hours)" data-first-hour="(\d+)"/g), ([, list, hour]) => [list, hour]);
  assert.deepEqual(firstHours, [...Array(7).fill(["blocks", "5"]), ["hours", "5"]]);
  const labels = Array.from((calendarOf(page).match(/<ol class="hours"[^>]*>([\s\S]*?)<\/ol>/)?.[1] ?? "").matchAll(/<li data-start-step="(\d+)">([^<]*)<\/li>/g),
    ([, step, label]) => [Number(step), label.replace(/\s/g, " ")]);
  assert.deepEqual(labels[0], [20, "5 AM"]);
  assert.deepEqual(labels.at(-1), [80, "8 PM"]);
});

test("the markup reads in order: for each date its heading, its all-day entries, then its timed entries by start; today's heading is marked as the current date", async (t) => {
  const household = await seriesHousehold(t);
  await addEvent(household, { title: "Afternoon walk", kind: "timed", startsAt: "2027-01-05T15:00", endsAt: "2027-01-05T16:00", month: "2027-01" });
  await addEvent(household, { title: "Morning swim", kind: "timed", startsAt: "2027-01-05T09:00", endsAt: "2027-01-05T10:00", month: "2027-01" });
  await addEvent(household, { title: "Bin day", kind: "all-day", date: "2027-01-05", month: "2027-01" });
  await addEvent(household, { title: "Club", kind: "timed", startsAt: "2027-01-04T18:00", endsAt: "2027-01-04T19:00", month: "2027-01" });

  // The household date is Monday January 4, 2027.
  const page = await weekPage(household);
  assert.match(page, /<h1 aria-label="January 3 – 9, 2027"/);
  const order = Array.from(calendarOf(page).matchAll(/<time datetime="(\d{4}-\d{2}-\d{2})"[^>]*>|<span class="event-title">([^<]+)/g),
    ([, date, title]) => date ?? title);
  assert.deepEqual(order, ["2027-01-03", "2027-01-04", "Club", "2027-01-05", "Bin day", "Morning swim", "Afternoon walk", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09"]);
  assert.match(calendarOf(page), /<h2 aria-label="Monday, January 4"><a href="\/wall\/calendar\?view=day&amp;date=2027-01-04" aria-label="Monday, January 4, 2027"><time datetime="2027-01-04" aria-current="date"><span class="full-date">Monday, January 4<\/span><span class="short-date"><span class="short-weekday">Mo<span class="third-letter">n<\/span><\/span> 4<\/span><\/time><\/a><\/h2>/);
  assert.equal(calendarOf(page).match(/aria-current/g)?.length, 1);
  // Another date of the week differs in its anchor date, where the page names it, and in the address the calendar-only
  // switch returns to; the page's revision, which covers the regions and their links to the view, differs with them.
  const comparable = (shown: string) => withoutReturnAddress(shown).replace(/data-calendar-revision="[^"]*"/, "");
  assert.equal(comparable(await weekPage(household, "2027-01-06")), comparable(page.replace("/wall/calendar?view=week&amp;date=2027-01-04", "/wall/calendar?view=week&amp;date=2027-01-06")
    .replaceAll("view=week&amp;date=2027-01-04", "view=week&amp;date=2027-01-06").replace('data-paired-calendar="week:2027-01-04"', 'data-paired-calendar="week:2027-01-06"')));
});

test("a week with no occurrence says so, the week view carries no style attribute, and the declaration holds every lane, date and span an entry can carry, each with its rule", async (t) => {
  const household = await seriesHousehold(t);

  const page = await weekPage(household, "2027-02-10");

  assert.match(calendarOf(page), /<p class="empty">No events this week\.<\/p>/);
  // The week's grid scrolls, and with the regions beside it on the disconnected calendar page it holds nothing else the
  // keyboard can reach, so it is a keyboard stop of its own: a group named once, by the week it shows.
  assert.match(calendarOf(page), /<div class="week-view" data-lanes="0" role="group" aria-label="Week, February 7 – 13, 2027" tabindex="0" data-all-day-scrolls>\s*<ol class="week">/);
  const withoutScript = page.replace(/<script>[\s\S]*?<\/script>|<noscript>[\s\S]*?<\/noscript>/g, "");
  assert.doesNotMatch(withoutScript, /\sstyle=|<style/);
  const range = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, index) => first + index);
  assert.deepEqual(weekViewHookValues, {
    [wallHooks.lanes]: range(0, 3), [wallHooks.dayOfWeek]: range(0, 6), [wallHooks.lane]: range(0, 2), [wallHooks.days]: range(1, 7),
  });
  for (const [name, values] of Object.entries(weekViewHookValues)) {
    for (const value of values) assert.ok(stylesheet.includes(`[${name}="${value}"]`), `${name}="${value}"`);
  }
});

test("with calendar visibility busy-only every block and entry reads Busy with its time and nothing else, and with hidden the page is the empty week", async (t) => {
  const household = await seriesHousehold(t);
  await household.changeOccurrence("2027-06-14", recital);
  await addEvent(household, { title: "Dentist", kind: "timed", startsAt: "2027-06-17T09:00", endsAt: "2027-06-17T10:00", location: "Main Street", notes: "Bring the forms", month: "2027-06" });
  await addEvent(household, { title: "Camp", kind: "all-day", date: "2027-06-15", lastDate: "2027-06-16", notes: "Sleeping bag", month: "2027-06" });
  const emptyWeek = calendarOf(await weekPage(household, "2027-02-10"));
  await household.setAccess("busy-only", false);

  const busy = await weekPage(household, "2027-06-16");
  assert.deepEqual(allDayOf(busy, "2027-06-15").map(({ text, href }) => ({ text, href })), [{ text: "Busy All day, June 15 – 16, 2027", href: undefined }]);
  assert.deepEqual(blocksOf(busy, "2027-06-17").map(({ text, href }) => ({ text, href })), [
    { text: "Busy 9:00 AM – 10:00 AM", href: undefined }, { text: "Busy 4:00 PM – 5:00 PM", href: undefined },
  ]);
  assert.deepEqual(blocksOf(busy, "2027-06-18").map(({ text, href }) => ({ text, href })), [{ text: "Busy 6:30 PM – 8:00 PM", href: undefined }]);
  const shown = busy.slice(busy.indexOf("<main"), busy.indexOf("</main>"));
  for (const detail of ["Dentist", "Recital", "Camp", "Piano lesson", "Main Street", "Town hall", "Bring the", "Sleeping bag", "Repeats", lessonId, "/wall/events/view", "<details"]) {
    assert.equal(shown.includes(detail), false, detail);
  }

  await household.setAccess("hidden", false);
  const hidden = await weekPage(household, "2027-06-16");
  const anyWeek = (markup: string) => markup.replace(/\d{4}-\d{2}-\d{2}|[A-Z][a-z]+day, [A-Z][a-z]+ \d+|[A-Z][a-z]+ \d+ – \d+, \d{4}|(?<=<\/span><\/span> )\d+/g, "…");
  assert.equal(anyWeek(calendarOf(hidden)), anyWeek(emptyWeek));
  assert.match(hidden, /No events this week\./);
  assert.doesNotMatch(hidden, /Busy|Add event/);
});

/** The view selector's links: each one's name and address. */
function selectorOf(page: string) {
  const selector = page.match(/<span class="view-selector"[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? "";
  return Array.from(selector.matchAll(/<a href="([^"]+)"( aria-current="page")?>([^<]+)<\/a>/g), ([, href, current, name]) =>
    ({ name, href: href.replaceAll("&amp;", "&"), current: Boolean(current) }));
}

test("Previous week and Next week lead across a month and a year boundary, Today leads to the week view with no date, and neither leads to a week wholly outside the dates a wall display can show", async (t) => {
  const household = await seriesHousehold(t);
  const steps = async (date: string) => linksOf(toolbarOf(await weekPage(household, date))).filter(({ name }) => /Previous|Today|Next/.test(name));

  assert.deepEqual(await steps("2027-12-29"), [
    { name: "Previous week", href: "/wall/calendar?view=week&date=2027-12-19" },
    { name: "Today", href: "/wall/calendar?view=week" },
    { name: "Next week", href: "/wall/calendar?view=week&date=2028-01-02" },
  ]);
  assert.deepEqual((await steps("2027-07-01"))[0], { name: "Previous week", href: "/wall/calendar?view=week&date=2027-06-20" });
  assert.deepEqual((await steps("2027-01-05"))[0], { name: "Previous week", href: "/wall/calendar?view=week&date=2026-12-27" });
  // January 1, 1000 is a Wednesday (in the calendar every date here is written in): its week is cut to the four
  // dates from it, and the week after leads back to them.
  const first = await weekPage(household, "1000-01-02");
  assert.match(first, /<h1 aria-label="January 1 – 4, 1000"/);
  assert.deepEqual(datesOf(first).map(([date]) => date), ["1000-01-01", "1000-01-02", "1000-01-03", "1000-01-04"]);
  assert.deepEqual((await steps("1000-01-02")).map(({ name }) => name), ["Today", "Next week"]);
  assert.deepEqual((await steps("1000-01-08"))[0], { name: "Previous week", href: "/wall/calendar?view=week&date=1000-01-01" });
  assert.deepEqual((await steps("9999-12-30")).map(({ name }) => name), ["Previous week", "Today"]);
});

test("Week is in the selector of every view, which names all four; switching to the week carries today or the period's first date, and from a week the selector opens the day, the agenda and the month at the date it carries", async (t) => {
  const household = await seriesHousehold(t);
  const selector = async (address: string) => selectorOf(await (await household.send(address, household.wall)).text());
  const week = (selected: Awaited<ReturnType<typeof selector>>) => selected.find(({ name }) => name === "Week");

  // The household date is Monday January 4, 2027.
  for (const address of ["/wall/calendar", "/wall/calendar?view=day&date=2027-06-20", "/wall/calendar?view=agenda&date=2027-06-20", "/wall/calendar?view=week&date=2027-06-20"]) {
    assert.deepEqual((await selector(address)).map(({ name }) => name), ["Month", "Week", "Day", "Agenda"], address);
  }
  assert.deepEqual(week(await selector("/wall/calendar")), { name: "Week", href: "/wall/calendar?view=week&date=2027-01-04", current: false });
  assert.deepEqual(week(await selector("/wall/calendar?month=2027-06")), { name: "Week", href: "/wall/calendar?view=week&date=2027-06-01", current: false });
  assert.deepEqual(week(await selector("/wall/calendar?view=agenda&date=2026-12-20")), { name: "Week", href: "/wall/calendar?view=week&date=2027-01-04", current: false });
  assert.deepEqual(week(await selector("/wall/calendar?view=agenda&date=2027-06-20")), { name: "Week", href: "/wall/calendar?view=week&date=2027-06-20", current: false });
  assert.deepEqual(week(await selector("/wall/calendar?view=day&date=2027-06-23")), { name: "Week", href: "/wall/calendar?view=week&date=2027-06-23", current: false });

  assert.deepEqual(await selector("/wall/calendar?view=week&date=2027-06-23"), [
    { name: "Month", href: "/wall/calendar?month=2027-06", current: false },
    { name: "Week", href: "/wall/calendar?view=week&date=2027-06-23", current: true },
    { name: "Day", href: "/wall/calendar?view=day&date=2027-06-20", current: false },
    { name: "Agenda", href: "/wall/calendar?view=agenda&date=2027-06-20", current: false },
  ]);
  assert.deepEqual(await selector("/wall/calendar?view=week&date=2027-01-01"), [
    { name: "Month", href: "/wall/calendar?month=2026-12", current: false },
    { name: "Week", href: "/wall/calendar?view=week&date=2027-01-01", current: true },
    { name: "Day", href: "/wall/calendar?view=day&date=2026-12-27", current: false },
    { name: "Agenda", href: "/wall/calendar?view=agenda&date=2026-12-27", current: false },
  ]);
  assert.deepEqual((await selector("/wall/calendar?view=week&date=2027-01-06")).slice(2).map(({ href }) => href),
    ["/wall/calendar?view=day&date=2027-01-04", "/wall/calendar?view=agenda&date=2027-01-04"]);
});

test("Add event is on the week view only when wall editing is permitted, and the add form it opens starts on today in this week and on the week's first date in another", async (t) => {
  const household = await seriesHousehold(t);
  const addEventLink = async (date: string) => linksOf(await weekPage(household, date)).find(({ name }) => name === "Add event");

  const other = await addEventLink("2027-06-23");
  assert.ok(other);
  const form = await (await household.send(other.href, household.wall)).text();
  assert.match(form, /name="startsAt"[^>]* value="2027-06-20T09:00"/);
  assert.match(form, /name="date"[^>]* value="2027-06-20"/);
  assert.match(form, /name="view" value="week"/);
  const current = await addEventLink("2027-01-08");
  assert.ok(current);
  assert.match(await (await household.send(current.href, household.wall)).text(), /name="date"[^>]* value="2027-01-04"/);

  await household.setAccess("public", false);
  const readOnly = await weekPage(household, "2027-06-23");
  assert.equal(linksOf(readOnly).some(({ name }) => name === "Add event"), false);
  assert.match(readOnly, /Calendar read-only/);
});

test("a block links to its event's details with view=week and the week's anchor date, and deleting that event redirects to that week with its receipt", async (t) => {
  const household = await seriesHousehold(t);
  await addEvent(household, { title: "Dentist", kind: "timed", startsAt: "2027-03-10T14:00", endsAt: "2027-03-10T15:00", location: "Main Street" });
  const [block] = blocksOf(await weekPage(household, "2027-03-12"), "2027-03-10");
  assert.equal(block.text, "Dentist 2:00 PM – 3:00 PM");
  assert.match(block.href ?? "", /^\/wall\/events\/view\?event=[^&]+&month=2027-03&view=week&date=2027-03-12$/);

  const details = await (await household.send(block.href ?? "", household.wall)).text();
  const deletion = linksOf(details).find(({ name }) => name === "Delete");
  assert.ok(deletion);
  const { path, fields } = postedBy(await (await household.send(deletion.href, household.wall)).text());
  const deleted = await household.post(path, fields, household.wall);

  assert.equal(deleted.status, 303);
  const landing = deleted.headers.get("location") ?? "";
  assert.match(landing, /^\/wall\/calendar\?view=week&date=2027-03-12&saved=[\w-]+$/);
  const page = await (await household.send(landing, household.wall)).text();
  assert.match(page, /<p class="receipt" role="status">Event deleted\.<\/p>/);
  assert.match(page, /<h1 aria-label="March 7 – 13, 2027"/);
  assert.doesNotMatch(calendarOf(page), /Dentist/);
});

test("a snapshot request for a week is answered with its calendar without links, its view and date, and the page's revision", async (t) => {
  const household = await seriesHousehold(t);
  const page = await weekPage(household, "2027-06-16");
  assert.match(page, /href="\/wall\/events\/view\?/);

  const reply = await (await household.send("/wall/snapshot?view=week&date=2027-06-16", household.wall)).json();

  assert.deepEqual(Object.keys(reply), ["version", "title", "view", "date", "calendarHtml", "refreshedAt", "expiresAt", "householdTimezone", "canEdit", "revision", "appearance", "idleSettings", "perimeterHtml"]);
  assert.deepEqual([reply.version, reply.title, reply.view, reply.date], [1, "June 13 – 19, 2027", "week", "2027-06-16"]);
  assert.equal(reply.revision, page.match(/data-calendar-revision="([^"]+)"/)?.[1]);
  assert.match(reply.calendarHtml, /Piano lesson/);
  assert.doesNotMatch(reply.calendarHtml, /<a\b|href=/);
});

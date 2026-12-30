// Request-level tests of the day view (#131): the calendar view of one household date, with an all-day region above
// a timed region in which each timed occurrence is a block placed against the hours of the day.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { test } from "node:test";
import { timedRegionHookValues, wallHooks } from "../src/browser/wall-markup.ts";
import { stylesheet } from "../src/stylesheet.ts";
import { lesson as lessonId, linksOf, postedBy, recital, seriesHousehold, toolbarOf, withoutReturnAddress, type SeriesHousehold } from "./series-fixture.ts";

/** Adds a single event to the household's calendar from the wall display. */
async function addEvent(household: SeriesHousehold, fields: Record<string, string>) {
  const response = await household.post("/wall/events", {
    requestId: crypto.randomUUID(), location: "", notes: "", timezone: "America/Chicago", month: "2027-03", ...fields,
  }, household.wall);
  assert.equal(response.status, 303, fields.title);
}

const dayPage = async ({ send, wall }: SeriesHousehold, date?: string) =>
  (await send(`/wall/calendar?view=day${date === undefined ? "" : `&date=${date}`}`, wall)).text();

/** The text of some markup, with its tags left out and its spaces made plain. */
function text(markup: string) {
  return markup.replace(/<span role="img"[^>]*>.<\/span>/u, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

/** The calendar element of a live page: what the day view shows. */
function calendarOf(page: string) {
  return page.match(/<div class="calendar"[^>]*>([\s\S]*?)<\/div>\s*<\/main>/)?.[1] ?? "";
}

function allDayRegionOf(page: string) {
  return page.match(/<div class="all-day-region">([\s\S]*?)<\/div>\s*<div class="timed-region"/)?.[1] ?? "";
}

function timedRegionOf(page: string) {
  return page.match(/<div class="timed-region"[\s\S]*?<\/ol>\s*<\/div>/)?.[0] ?? "";
}

/** Each entry of the all-day region: its text. */
function allDayEntries(page: string) {
  return allDayRegionOf(page).split("<li>").slice(1).map(text);
}

type Block = { text: string; hooks: Record<string, string>; href: string | undefined };

/** Each block and "N more" entry of the timed region, in the order of the markup: its text, its markup hooks and its link. */
function blocksOf(page: string): Block[] {
  const list = timedRegionOf(page).match(/<ol class="blocks"[^>]*>([\s\S]*?)<\/ol>/)?.[1] ?? "";
  return Array.from(list.matchAll(/<li( class="more")?((?: data-[a-z-]+="[^"]*")*)>([\s\S]*?)<\/li>/g), ([, , hooks, content]) => ({
    text: text(content),
    hooks: Object.fromEntries(Array.from(hooks.matchAll(/(data-[a-z-]+)="([^"]*)"/g), ([, name, value]) => [name, value])),
    href: content.match(/href="([^"]+)"/)?.[1].replaceAll("&amp;", "&"),
  }));
}

/** The hours the timed region labels, in order. */
function hourLabelsOf(page: string) {
  const hours = timedRegionOf(page).match(/<ol class="hours"[^>]*>([\s\S]*?)<\/ol>/)?.[1] ?? "";
  return Array.from(hours.matchAll(/<li data-start-step="(\d+)">([^<]*)<\/li>/g), ([, step, label]) => [Number(step), label.replace(/\s/g, " ")]);
}

test("a day view with a date is headed by that date and its weekday and holds exactly that date's occurrences; with no date it is the household's current date", async (t) => {
  const household = await seriesHousehold(t);

  const june14 = await dayPage(household, "2027-06-14");
  assert.match(june14, /<h1 aria-label="Monday, June 14, 2027"/);
  assert.deepEqual(blocksOf(june14).map(({ text }) => text), ["Piano lesson 4:00 PM – 5:00 PM"]);
  assert.match(june14, /<title>Monday, June 14, 2027 · OpenSkyframe<\/title>/);
  // The lesson's occurrence of June 10 and the picnic of May 14 are on other dates.
  assert.equal(june14.match(/<span class="event-title">Piano lesson</g)?.length, 1);
  assert.doesNotMatch(june14, /Family picnic/);

  // The household date is January 4, 2027.
  const current = await dayPage(household);
  assert.match(current, /<h1 aria-label="Monday, January 4, 2027"/);
  assert.match(calendarOf(current), /<time datetime="2027-01-04" aria-current="date">Monday, January 4<\/time>/);
  assert.match(calendarOf(current), /<p class="empty">No events on this day\.<\/p>/);
  // The pages differ only in the address the calendar-only switch returns to, which is the one asked for.
  assert.equal(withoutReturnAddress(await dayPage(household, "2027-01-04")), withoutReturnAddress(current));
  for (const date of ["2027-02-30", "0999-12-31", "10000-01-01", "", "tomorrow"]) {
    assert.equal(withoutReturnAddress(await dayPage(household, date)), withoutReturnAddress(current), date);
  }
  assert.doesNotMatch(calendarOf(june14), /aria-current|class="empty"/);
});

test("the markup reads in order: the all-day entries, then the timed entries by start, whatever order they were stored in", async (t) => {
  const household = await seriesHousehold(t);
  await addEvent(household, { title: "Afternoon walk", kind: "timed", startsAt: "2027-03-10T15:00", endsAt: "2027-03-10T16:00" });
  await addEvent(household, { title: "Morning swim", kind: "timed", startsAt: "2027-03-10T09:00", endsAt: "2027-03-10T10:00" });
  await addEvent(household, { title: "Bin day", kind: "all-day", date: "2027-03-10" });

  const page = await dayPage(household, "2027-03-10");

  const titles = Array.from(calendarOf(page).matchAll(/<span class="event-title">([^<]+)/g), ([, title]) => title);
  assert.deepEqual(titles, ["Bin day", "Morning swim", "Afternoon walk"]);
  assert.deepEqual(allDayEntries(page), ["Bin day All day"]);
  assert.deepEqual(blocksOf(page).map(({ text }) => text), ["Morning swim 9:00 AM – 10:00 AM", "Afternoon walk 3:00 PM – 4:00 PM"]);
});

test("an all-day occurrence is in the all-day region and not the timed region, and a timed occurrence of 30 hours is in the all-day region with its dated start and end on each date it occupies", async (t) => {
  const household = await seriesHousehold(t);
  await addEvent(household, { title: "Grandparents visit", kind: "all-day", date: "2027-03-04", lastDate: "2027-03-06" });
  await addEvent(household, { title: "Road trip", kind: "timed", startsAt: "2027-03-05T20:00", endsAt: "2027-03-07T02:00" });

  for (const date of ["2027-03-05", "2027-03-06"]) {
    const page = await dayPage(household, date);
    assert.deepEqual(allDayEntries(page), ["Grandparents visit All day, March 4 – 6, 2027", "Road trip Mar 5, 8:00 PM – Mar 7, 2:00 AM"], date);
    assert.deepEqual(blocksOf(page), [], date);
    assert.doesNotMatch(timedRegionOf(page), /Grandparents|Road trip/, date);
  }
  const lastDate = await dayPage(household, "2027-03-07");
  assert.deepEqual(allDayEntries(lastDate), ["Road trip Mar 5, 8:00 PM – Mar 7, 2:00 AM"]);
});

test("the hours shown run from 7:00 to 21:00 for a day with one occurrence at 9:00, and from 5:00 to 24:00 for one with an occurrence at 5:30 and one ending at 23:15", async (t) => {
  const household = await seriesHousehold(t);
  await addEvent(household, { title: "Morning swim", kind: "timed", startsAt: "2027-03-10T09:00", endsAt: "2027-03-10T10:00" });
  await addEvent(household, { title: "Early train", kind: "timed", startsAt: "2027-03-11T05:30", endsAt: "2027-03-11T06:30" });
  await addEvent(household, { title: "Late film", kind: "timed", startsAt: "2027-03-11T21:00", endsAt: "2027-03-11T23:15" });
  const hours = (first: number, last: number) => Array.from({ length: last - first }, (_, index) => {
    const hour = first + index;
    return [hour * 4, `${hour % 12 || 12} ${hour < 12 ? "AM" : "PM"}`];
  });

  const usual = await dayPage(household, "2027-03-10");
  assert.match(usual, /<div class="timed-region" data-first-hour="7"[ >]/);
  assert.deepEqual(hourLabelsOf(usual), hours(7, 21));

  const widened = await dayPage(household, "2027-03-11");
  assert.match(widened, /<div class="timed-region" data-first-hour="5"[ >]/);
  assert.deepEqual(hourLabelsOf(widened), hours(5, 24));
});

// Found by the accessibility audit when spec #80 flowed down. The all-day region scrolls with the timed region (#473).
test("the all-day and timed regions are together one named keyboard stop, so that they can be scrolled from the keyboard on a date without a timed event", async (t) => {
  const household = await seriesHousehold(t);
  const page = await dayPage(household, "2027-03-10");
  assert.match(page, /<div class="meals-and-hours" role="group" aria-label="All-day and timed regions, Wednesday, March 10" tabindex="0">\s*<div class="all-day-region">/);
  assert.equal(calendarOf(page).match(/tabindex="0"/g)?.length, 1);
});

// The owner's decision on the day view's doubled name: the timed region has a name, so the list of timed
// events inside it carries no name of its own, and a screen reader announces the region once.
test("the list of timed events in the day view's timed region carries no name of its own, and the region keeps its name", async (t) => {
  const household = await seriesHousehold(t);
  await addEvent(household, { title: "Morning swim", kind: "timed", startsAt: "2027-03-10T09:00", endsAt: "2027-03-10T10:00" });
  const page = await dayPage(household, "2027-03-10");
  assert.match(page, /<div class="timed-region" data-first-hour="7" role="group" aria-label="Timed region, Wednesday, March 10">\s*<ol class="blocks">/);
  assert.match(page, /Morning swim/);
  assert.doesNotMatch(page, /aria-label="Timed events, Wednesday, March 10"/);
});

test("an occurrence continuing from the day before, or into the next, says so in words and writes its full start and end", async (t) => {
  const household = await seriesHousehold(t);
  await addEvent(household, { title: "Night shift", kind: "timed", startsAt: "2027-03-05T22:00", endsAt: "2027-03-06T01:00" });

  const [first] = blocksOf(await dayPage(household, "2027-03-05"));
  assert.equal(first.text, "Night shift Mar 5, 10:00 PM – Mar 6, 1:00 AM Continues into the next day");
  assert.deepEqual([first.hooks[wallHooks.startStep], first.hooks[wallHooks.endStep]], ["88", "96"]);
  const [second] = blocksOf(await dayPage(household, "2027-03-06"));
  assert.equal(second.text, "Night shift Mar 5, 10:00 PM – Mar 6, 1:00 AM Continues from the day before");
  assert.deepEqual([second.hooks[wallHooks.startStep], second.hooks[wallHooks.endStep]], ["0", "4"]);
  assert.match(await dayPage(household, "2027-03-06"), /<div class="timed-region" data-first-hour="0"[ >]/);
});

test("overlapping occurrences are side by side, a block shows its title, time, repeat marker and location, and links to its details from this day", async (t) => {
  const household = await seriesHousehold(t);
  await household.changeOccurrence("2027-06-14", { ...recital, startsAt: "2027-06-14T16:30", endsAt: "2027-06-14T18:00" });
  await addEvent(household, { title: "Dentist", kind: "timed", startsAt: "2027-06-14T16:00", endsAt: "2027-06-14T17:00", location: "Main Street", notes: "Bring the forms", month: "2027-06" });

  const page = await dayPage(household, "2027-06-14");

  const blocks = blocksOf(page);
  assert.deepEqual(blocks.map(({ text, hooks }) => ({ text, hooks })), [
    { text: "Dentist 4:00 PM – 5:00 PM Main Street", hooks: { "data-start-step": "64", "data-end-step": "68", "data-column": "0", "data-columns": "2" } },
    { text: "Recital 4:30 PM – 6:00 PM Town hall", hooks: { "data-start-step": "66", "data-end-step": "72", "data-column": "1", "data-columns": "2" } },
  ]);
  assert.match(page, /aria-label="Repeats"/);
  assert.doesNotMatch(calendarOf(page), /Bring the forms|Bring the black folder|<details/);
  assert.match(blocks[0].href ?? "", /^\/wall\/events\/view\?event=[^&]+&month=2027-06&view=day&date=2027-06-14$/);
  assert.equal(blocks[1].href, `/wall/events/view?event=${lessonId}&month=2027-06&view=day&date=2027-06-14&occurrence=2027-06-14`);
});

test("a block links to its event's details with view=day and its date, and saving that event redirects to that day with its receipt", async (t) => {
  const household = await seriesHousehold(t);
  await addEvent(household, { title: "Dentist", kind: "timed", startsAt: "2027-03-10T14:00", endsAt: "2027-03-10T15:00" });
  const [block] = blocksOf(await dayPage(household, "2027-03-10"));
  assert.match(block.href ?? "", /[?&]view=day&date=2027-03-10(&|$)/);

  const details = await (await household.send(block.href ?? "", household.wall)).text();
  const edit = linksOf(details).find(({ name }) => name === "Edit");
  assert.ok(edit);
  assert.match(edit.href, /[?&]view=day&date=2027-03-10(&|$)/);
  const { path, fields } = postedBy(await (await household.send(edit.href, household.wall)).text());
  const saved = await household.post(path, fields.map(([name, value]): [string, string] => [name, name === "title" ? "Dentist, moved" : value]), household.wall);

  assert.equal(saved.status, 303);
  const landing = saved.headers.get("location") ?? "";
  assert.match(landing, /^\/wall\/calendar\?view=day&date=2027-03-10&saved=[\w-]+$/);
  const page = await (await household.send(landing, household.wall)).text();
  assert.match(page, /<p class="receipt" role="status">Event saved\.<\/p>/);
  assert.match(page, /<h1 aria-label="Wednesday, March 10, 2027"/);
  assert.match(calendarOf(page), /Dentist, moved/);
});

test("with calendar visibility busy-only each block reads Busy with its time and nothing else, and with hidden the page is the empty day", async (t) => {
  const household = await seriesHousehold(t);
  await household.changeOccurrence("2027-06-14", recital);
  await addEvent(household, { title: "Dentist", kind: "timed", startsAt: "2027-06-18T09:00", endsAt: "2027-06-18T10:00", location: "Main Street", notes: "Bring the forms", month: "2027-06" });
  const emptyDay = calendarOf(await dayPage(household, "2027-06-19"));
  await household.setAccess("busy-only", false);

  const busy = await dayPage(household, "2027-06-18");
  assert.deepEqual(blocksOf(busy).map(({ text, href }) => ({ text, href })), [
    { text: "Busy 9:00 AM – 10:00 AM", href: undefined },
    { text: "Busy 6:30 PM – 8:00 PM", href: undefined },
  ]);
  const shown = busy.slice(busy.indexOf("<main"), busy.indexOf("</main>"));
  for (const detail of ["Dentist", "Recital", "Main Street", "Town hall", "Bring the", "Repeats", lessonId, "/wall/events/view", "<details"]) {
    assert.equal(shown.includes(detail), false, detail);
  }

  await household.setAccess("hidden", false);
  const hidden = await dayPage(household, "2027-06-18");
  assert.equal(calendarOf(hidden).replace(/2027-06-18|Friday, June 18/g, "THE DATE"), emptyDay.replace(/2027-06-19|Saturday, June 19/g, "THE DATE"));
  assert.match(hidden, /No events on this day\./);
  assert.doesNotMatch(hidden, /Busy|Add event/);
});

/** The view selector's links: each one's name and address. */
function selectorOf(page: string) {
  const selector = page.match(/<span class="view-selector"[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? "";
  return Array.from(selector.matchAll(/<a href="([^"]+)"( aria-current="page")?>([^<]+)<\/a>/g), ([, href, current, name]) =>
    ({ name, href: href.replaceAll("&amp;", "&"), current: Boolean(current) }));
}

test("Previous day and Next day lead across a month and a year boundary, Today leads to the day view with no date, and neither leads outside the dates a wall display can show", async (t) => {
  const household = await seriesHousehold(t);
  const steps = async (date: string) => linksOf(toolbarOf(await dayPage(household, date))).filter(({ name }) => /Previous|Today|Next/.test(name));

  assert.deepEqual(await steps("2027-12-31"), [
    { name: "Previous day", href: "/wall/calendar?view=day&date=2027-12-30" },
    { name: "Today", href: "/wall/calendar?view=day" },
    { name: "Next day", href: "/wall/calendar?view=day&date=2028-01-01" },
  ]);
  assert.deepEqual((await steps("2028-03-01"))[0], { name: "Previous day", href: "/wall/calendar?view=day&date=2028-02-29" });
  assert.deepEqual((await steps("2027-01-01"))[0], { name: "Previous day", href: "/wall/calendar?view=day&date=2026-12-31" });
  assert.deepEqual((await steps("1000-01-01")).map(({ name }) => name), ["Today", "Next day"]);
  assert.deepEqual((await steps("9999-12-31")).map(({ name }) => name), ["Previous day", "Today"]);
});

test("Day is in the selector of every view; from a month not containing today it carries the first of the month, and from a day the selector opens the month containing it and the agenda from it", async (t) => {
  const household = await seriesHousehold(t);
  const selector = async (address: string) => selectorOf(await (await household.send(address, household.wall)).text());
  const day = async (address: string) => (await selector(address)).find(({ name }) => name === "Day");

  // The household date is January 4, 2027.
  assert.deepEqual(await day("/wall/calendar"), { name: "Day", href: "/wall/calendar?view=day&date=2027-01-04", current: false });
  assert.deepEqual(await day("/wall/calendar?month=2027-06"), { name: "Day", href: "/wall/calendar?view=day&date=2027-06-01", current: false });
  assert.deepEqual(await day("/wall/calendar?view=agenda&date=2026-12-20"), { name: "Day", href: "/wall/calendar?view=day&date=2027-01-04", current: false });
  assert.deepEqual(await day("/wall/calendar?view=agenda&date=2027-06-20"), { name: "Day", href: "/wall/calendar?view=day&date=2027-06-20", current: false });
  assert.deepEqual(await selector("/wall/calendar?view=day&date=2027-06-20"), [
    { name: "Month", href: "/wall/calendar?month=2027-06", current: false },
    { name: "Week", href: "/wall/calendar?view=week&date=2027-06-20", current: false },
    { name: "Day", href: "/wall/calendar?view=day&date=2027-06-20", current: true },
    { name: "Agenda", href: "/wall/calendar?view=agenda&date=2027-06-20", current: false },
  ]);
});

test("Add event is on the day view only when wall editing is permitted, and the add form it opens starts on that day", async (t) => {
  const household = await seriesHousehold(t);
  const addEventLink = linksOf(await dayPage(household, "2027-06-20")).find(({ name }) => name === "Add event");
  assert.ok(addEventLink);

  const form = await (await household.send(addEventLink.href, household.wall)).text();
  assert.match(form, /name="startsAt"[^>]* value="2027-06-20T09:00"/);
  assert.match(form, /name="date"[^>]* value="2027-06-20"/);
  assert.match(form, /name="view" value="day"/);

  await household.setAccess("public", false);
  const readOnly = await dayPage(household, "2027-06-20");
  assert.equal(linksOf(readOnly).some(({ name }) => name === "Add event"), false);
  assert.match(readOnly, /Calendar read-only/);
});

test("on the dates the clocks change in America/Chicago, a 1:30 to 3:30 occurrence is present with those times, and one from the first 1:30 to the second is present at the minimum height", async (t) => {
  const household = await seriesHousehold(t);
  await addEvent(household, { title: "Night feed", kind: "timed", startsAt: "2027-03-14T01:30", endsAt: "2027-03-14T03:30" });
  // A form cannot name the second 1:30 of November 7: the event is stored as a wall display would read it back.
  const database = new DatabaseSync(join(household.directory, "household.sqlite3"));
  try {
    database.exec(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
      VALUES ('5f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0', 'timed', '2027-11-07T06:30:00.000Z', '2027-11-07T07:30:00.000Z', 'Night feed', '', '', 'America/Chicago')`);
  } finally {
    database.close();
  }

  const forward = await dayPage(household, "2027-03-14");
  assert.deepEqual(blocksOf(forward).map(({ text, hooks }) => [text, hooks[wallHooks.startStep], hooks[wallHooks.endStep]]),
    [["Night feed 1:30 AM – 3:30 AM", "6", "14"]]);
  // The hour the clocks skip is an empty band.
  assert.deepEqual(hourLabelsOf(forward).slice(0, 3), [[4, "1 AM"], [8, ""], [12, "3 AM"]]);

  const back = await dayPage(household, "2027-11-07");
  assert.deepEqual(blocksOf(back).map(({ text, hooks }) => [text, hooks[wallHooks.startStep], hooks[wallHooks.endStep]]),
    [["Night feed 1:30 AM – 1:30 AM", "6", "10"]]);
  assert.match(back, /<time datetime="2027-11-07T06:30:00.000Z">1:30\sAM<\/time>[\s\S]*<time datetime="2027-11-07T07:30:00.000Z">1:30\sAM<\/time>/);
});

test("the day view carries no style attribute; a block from 9:10 to 9:50 carries the hooks of the 9:00 and 10:00 steps with 9:10 and 9:50 written, and the declaration holds every step, column and column count a block can carry", async (t) => {
  const household = await seriesHousehold(t);
  await addEvent(household, { title: "Call", kind: "timed", startsAt: "2027-03-10T09:10", endsAt: "2027-03-10T09:50" });

  const page = await dayPage(household, "2027-03-10");

  const withoutScript = page.replace(/<script>[\s\S]*?<\/script>|<noscript>[\s\S]*?<\/noscript>/g, "");
  assert.doesNotMatch(withoutScript, /\sstyle=|<style/);
  assert.deepEqual(blocksOf(page).map(({ text, hooks }) => ({ text, hooks })), [{
    text: "Call 9:10 AM – 9:50 AM",
    hooks: { [wallHooks.startStep]: "36", [wallHooks.endStep]: "40", [wallHooks.column]: "0", [wallHooks.columns]: "1" },
  }]);
  // Every step of the day, every column of the six the day view allows and every column count, each with its rule.
  const range = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, index) => first + index);
  assert.deepEqual(timedRegionHookValues, {
    [wallHooks.firstHour]: range(0, 7), [wallHooks.startStep]: range(0, 95), [wallHooks.endStep]: range(1, 96),
    [wallHooks.column]: range(0, 5), [wallHooks.columns]: range(1, 6),
  });
  for (const [name, values] of Object.entries(timedRegionHookValues)) {
    for (const value of values) {
      assert.ok(stylesheet.includes(`[${name}="${value}"]`), `${name}="${value}"`);
    }
  }
});

test("six occurrences overlapping are each drawn, and eight give five blocks and \"3 more\" for the group's extent, named with the date and leading to the agenda from it", async (t) => {
  const household = await seriesHousehold(t);
  const overlapping = async (date: string, count: number) => {
    for (let index = 0; index < count; index++) {
      const hour = String(9 + index).padStart(2, "0");
      await addEvent(household, { title: `Meeting ${index + 1}`, kind: "timed", startsAt: `${date}T${hour}:00`, endsAt: `${date}T18:00` });
    }
  };
  await overlapping("2027-03-10", 6);
  await overlapping("2027-03-11", 8);

  const six = blocksOf(await dayPage(household, "2027-03-10"));
  assert.deepEqual(six.map(({ text, hooks }) => [text.split(" ")[1], hooks[wallHooks.column], hooks[wallHooks.columns]]),
    [["1", "0", "6"], ["2", "1", "6"], ["3", "2", "6"], ["4", "3", "6"], ["5", "4", "6"], ["6", "5", "6"]]);

  const page = await dayPage(household, "2027-03-11");
  const eight = blocksOf(page);
  assert.deepEqual(eight.slice(0, -1).map(({ text, hooks }) => [text.split(" ")[1], hooks[wallHooks.column]]),
    [["1", "0"], ["2", "1"], ["3", "2"], ["4", "3"], ["5", "4"]]);
  assert.deepEqual(eight.at(-1), {
    text: "3 more",
    hooks: { [wallHooks.startStep]: "36", [wallHooks.endStep]: "72", [wallHooks.column]: "5", [wallHooks.columns]: "6" },
    href: "/wall/calendar?view=agenda&date=2027-03-11",
  });
  assert.match(page, /<a href="\/wall\/calendar\?view=agenda&amp;date=2027-03-11" aria-label="3 more from 9:00 AM, Thursday, March 11"><span>3 more<\/span><\/a>/);
});

test("two groups that each need \"N more\" on one date are named from each group's drawn start, so that their names differ", async (t) => {
  const household = await seriesHousehold(t);
  for (const [first, end] of [[7, "13:00"], [14, "20:00"]] as const) {
    for (let index = 0; index < 7; index++) {
      const hour = String(first + Math.floor(index / 2)).padStart(2, "0");
      await addEvent(household, {
        title: `Session ${first}-${index + 1}`, kind: "timed", startsAt: `2027-03-12T${hour}:${index % 2 ? "15" : "00"}`, endsAt: `2027-03-12T${end}`,
      });
    }
  }

  const page = await dayPage(household, "2027-03-12");

  const names = Array.from(page.matchAll(/<li class="more"[^>]*><a [^>]*aria-label="([^"]+)"/g), ([, name]) => name.replace(/\s/g, " "));
  assert.deepEqual(names, ["2 more from 7:00 AM, Friday, March 12", "2 more from 2:00 PM, Friday, March 12"]);
});

test("a snapshot request for a day is answered with its calendar without links, its view and date, and the page's revision", async (t) => {
  const household = await seriesHousehold(t);
  const page = await dayPage(household, "2027-06-14");
  assert.match(page, /href="\/wall\/events\/view\?/);

  const reply = await (await household.send("/wall/snapshot?view=day&date=2027-06-14", household.wall)).json();

  assert.deepEqual(Object.keys(reply), ["version", "title", "view", "date", "calendarHtml", "refreshedAt", "expiresAt", "householdTimezone", "canEdit", "revision", "appearance", "idleSettings", "perimeterHtml"]);
  assert.deepEqual([reply.version, reply.title, reply.view, reply.date], [1, "Monday, June 14, 2027", "day", "2027-06-14"]);
  assert.equal(reply.revision, page.match(/data-calendar-revision="([^"]+)"/)?.[1]);
  assert.match(reply.calendarHtml, /Piano lesson/);
  assert.doesNotMatch(reply.calendarHtml, /<a\b|href=/);
});

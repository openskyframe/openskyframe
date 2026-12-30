// Request-level tests of the agenda view (#128): the calendar view that lists occurrences in order under date
// headings for the 28 household dates from its anchor date.
import assert from "node:assert/strict";
import { test } from "node:test";
import { lesson as lessonId, lessonDates, linksOf, recital, seriesHousehold, toolbarOf, withoutReturnAddress } from "./series-fixture.ts";

/** The dates of an agenda's sections, in the order of the page. */
function sectionDates(page: string) {
  return Array.from(page.matchAll(/<h2>(?:<a [^>]*>)?<time datetime="([^"]+)"/g), ([, date]) => date);
}

test("an agenda with a date is headed by its 28 dates and has a section for exactly each date in them with an occurrence, in order", async (t) => {
  const { send, wall } = await seriesHousehold(t);

  const page = await (await send("/wall/calendar?view=agenda&date=2027-06-01", wall)).text();

  assert.match(page, /<h1 aria-label="June 1 – 28, 2027"/);
  // The lesson's occurrences fall on Mondays and Thursdays from June 10; the picnic on May 14 is outside.
  assert.deepEqual(sectionDates(page), lessonDates.filter((date) => date <= "2027-06-28"));
  assert.doesNotMatch(page, /Family picnic/);
  // Every rule of the agenda is in the one stylesheet: the page, its inline script and the page shell's block that
  // reveals it without scripts aside, has no style of its own.
  const withoutScript = page.replace(/<script>[\s\S]*?<\/script>|<noscript>[\s\S]*?<\/noscript>/g, "");
  assert.doesNotMatch(withoutScript, /\sstyle=|<style/);

  const acrossMonths = await (await send("/wall/calendar?view=agenda&date=2027-06-20", wall)).text();
  assert.match(acrossMonths, /<h1 aria-label="June 20 – July 17, 2027"/);
  assert.deepEqual(sectionDates(acrossMonths), ["2027-06-21", "2027-06-24", "2027-06-28"]);
  const acrossYears = await (await send("/wall/calendar?view=agenda&date=2027-12-20", wall)).text();
  assert.match(acrossYears, /<h1 aria-label="December 20, 2027 – January 16, 2028"/);
  assert.match(acrossYears, /<p class="empty">No events in these four weeks\.<\/p>/);
  assert.deepEqual(linksOf(acrossYears).filter(({ name }) => /Previous|Next/.test(name)), [
    { name: "Previous four weeks", href: "/wall/calendar?view=agenda&date=2027-11-22" },
    { name: "Next four weeks", href: "/wall/calendar?view=agenda&date=2028-01-17" },
  ]);
});

/** Each section's date with its entries: each entry's title, whether it carries the repeat marker, and its timing in words. */
type Entry = { title: string | undefined; repeats: boolean; timing: string | undefined };

function entriesByDate(page: string): Record<string, Entry[]> {
  return Object.fromEntries(page.split("<li><h2>").slice(1).map((section) => {
    const date = section.match(/^(?:<a [^>]*>)?<time datetime="([^"]+)"/)?.[1];
    const list = section.match(/<ul class="events">([\s\S]*?)<\/ul>/)?.[1] ?? "";
    return [date, list.split("<li>").slice(1).map((card) => ({
      title: card.match(/<span class="event-title">([^<]+)/)?.[1],
      repeats: card.includes('aria-label="Repeats"'),
      timing: card.match(/<div class="event-timing">([\s\S]*?)<\/div>/)?.[1]
        .replace(/<span role="img"[^>]*>.<\/span>/u, "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
    }))];
  }));
}

/** The value of the calendar element's revision on a live page. */
function revisionOf(page: string) {
  return page.match(/data-calendar-revision="([^"]+)"/)?.[1];
}

/** Adds a single event to the household's calendar from the wall display. */
async function addEvent(household: Awaited<ReturnType<typeof seriesHousehold>>, fields: Record<string, string>) {
  const response = await household.post("/wall/events", {
    requestId: crypto.randomUUID(), location: "", notes: "", timezone: "America/Chicago", month: "2027-03", ...fields,
  }, household.wall);
  assert.equal(response.status, 303, fields.title);
}

test("an agenda with no date, or an impossible one, starts on the household's current date in the household timezone", async (t) => {
  const { send, wall, pass } = await seriesHousehold(t);
  // 2:00 AM on January 5 in UTC is 8:00 PM on January 4 in America/Chicago.
  pass(14 * 60 * 60 * 1000);
  const page = async (address: string) => withoutReturnAddress(await (await send(address, wall)).text());

  const current = await page("/wall/calendar?view=agenda");
  assert.match(current, /<h1 aria-label="January 4 – 31, 2027"/);
  assert.deepEqual(sectionDates(current), ["2027-01-04"]);
  assert.equal(await page("/wall/calendar?view=agenda&date=2027-01-04"), current);
  for (const date of ["2027-02-30", "2027-13-01", "0999-12-31", "10000-01-01", "2027-1-5", "", "tomorrow"]) {
    assert.equal(await page(`/wall/calendar?view=agenda&date=${date}`), current, date);
  }
  // A month in the address does not decide the agenda's date.
  assert.equal(await page("/wall/calendar?view=agenda&month=2027-06"), current);
});

test("within one date the agenda lists all-day occurrences first, then timed ones by start, whatever order they were stored in", async (t) => {
  const household = await seriesHousehold(t);
  await addEvent(household, { title: "Afternoon walk", kind: "timed", startsAt: "2027-03-10T15:00", endsAt: "2027-03-10T16:00" });
  await addEvent(household, { title: "Morning swim", kind: "timed", startsAt: "2027-03-10T09:00", endsAt: "2027-03-10T10:00" });
  await addEvent(household, { title: "Late dinner", kind: "timed", startsAt: "2027-03-10T19:00", endsAt: "2027-03-10T20:00" });
  await addEvent(household, { title: "Bin day", kind: "all-day", date: "2027-03-10" });

  const page = await (await household.send("/wall/calendar?view=agenda&date=2027-03-01", household.wall)).text();

  assert.deepEqual(entriesByDate(page)["2027-03-10"].map(({ title }) => title), ["Bin day", "Morning swim", "Afternoon walk", "Late dinner"]);
});

test("within one date a timed occurrence of 24 hours or longer is listed with the all-day occurrences, before the timed ones, in the agenda and in a month's day cell", async (t) => {
  const household = await seriesHousehold(t);
  await addEvent(household, { title: "Bin day", kind: "all-day", date: "2027-03-10" });
  await addEvent(household, { title: "Morning swim", kind: "timed", startsAt: "2027-03-10T09:00", endsAt: "2027-03-10T10:00" });
  await addEvent(household, { title: "Road trip", kind: "timed", startsAt: "2027-03-10T20:00", endsAt: "2027-03-12T02:00" });

  const page = await (await household.send("/wall/calendar?view=agenda&date=2027-03-01", household.wall)).text();
  const month = await (await household.send("/wall/calendar?month=2027-03", household.wall)).text();

  assert.deepEqual(entriesByDate(page)["2027-03-10"].map(({ title }) => title), ["Bin day", "Road trip", "Morning swim"]);
  const cell = month.match(/datetime="2027-03-10">10<\/time>(?:<\/a>)?\s*<ul class="events">([\s\S]*?)<\/ul>/)?.[1] ?? "";
  assert.deepEqual(Array.from(cell.matchAll(/<span class="event-title">([^<]+)/g), ([, title]) => title), ["Bin day", "Road trip", "Morning swim"]);
});

test("an all-day event over three dates and a timed occurrence crossing midnight are listed under each date they occupy, with the full start and end", async (t) => {
  const household = await seriesHousehold(t);
  await addEvent(household, { title: "Grandparents visit", kind: "all-day", date: "2027-03-01", lastDate: "2027-03-03" });
  await addEvent(household, { title: "Night shift", kind: "timed", startsAt: "2027-03-05T22:00", endsAt: "2027-03-06T01:00" });

  const page = await (await household.send("/wall/calendar?view=agenda&date=2027-03-02", household.wall)).text();

  const visit = { title: "Grandparents visit", repeats: false, timing: "All day, March 1 – 3, 2027" };
  const shift = { title: "Night shift", repeats: false, timing: "Mar 5, 10:00 PM – Mar 6, 1:00 AM" };
  assert.deepEqual(entriesByDate(page), {
    "2027-03-02": [visit], "2027-03-03": [visit], "2027-03-05": [shift], "2027-03-06": [shift],
  });
});

test("an occurrence of a series carries the repeat marker, a changed occurrence is listed where its replacement falls, and a cancelled one is absent", async (t) => {
  const household = await seriesHousehold(t);
  await household.changeOccurrence("2027-06-14", recital);
  await household.cancelOccurrence("2027-06-21");

  const page = await (await household.send("/wall/calendar?view=agenda&date=2027-06-01", household.wall)).text();

  const lesson = { title: "Piano lesson", repeats: true, timing: "4:00 PM – 5:00 PM" };
  assert.deepEqual(entriesByDate(page), {
    "2027-06-10": [lesson], "2027-06-17": [lesson],
    "2027-06-18": [{ title: "Recital", repeats: true, timing: "6:30 PM – 8:00 PM" }],
    "2027-06-24": [lesson], "2027-06-28": [lesson],
  });
  assert.match(page, /Town hall/);
  assert.match(page, /Bring the black folder/);
});

test("today's section is there, marked as the current date, and says nothing is scheduled; an agenda without today has no empty section", async (t) => {
  const { send, wall } = await seriesHousehold(t);

  const withToday = await (await send("/wall/calendar?view=agenda&date=2026-12-20", wall)).text();
  assert.deepEqual(sectionDates(withToday), ["2027-01-04"]);
  assert.match(withToday, /<h2><a href="\/wall\/calendar\?view=day&amp;date=2027-01-04" aria-label="Monday, January 4, 2027"><time datetime="2027-01-04" aria-current="date">Monday, January 4<\/time><\/a><\/h2>\s*<p class="nothing-scheduled">Nothing scheduled today\.<\/p>/);
  assert.match(withToday, /<p class="empty">No events in these four weeks\.<\/p>/);

  const withoutToday = await (await send("/wall/calendar?view=agenda&date=2027-06-01", wall)).text();
  assert.doesNotMatch(withoutToday, /Nothing scheduled|aria-current="date"|class="empty"/);
});

test("on a busy-only calendar each entry is Busy with its time and nothing else, and on a hidden calendar the agenda is empty", async (t) => {
  const { send, wall, setAccess, changeOccurrence } = await seriesHousehold(t);
  await changeOccurrence("2027-06-14", recital);
  await setAccess("busy-only", false);

  const busy = await (await send("/wall/calendar?view=agenda&date=2027-06-01", wall)).text();
  const entries = entriesByDate(busy);
  assert.deepEqual(Object.keys(entries), ["2027-06-10", "2027-06-17", "2027-06-18", "2027-06-21", "2027-06-24", "2027-06-28"]);
  for (const [date, listed] of Object.entries(entries)) {
    const timing = date === "2027-06-18" ? "6:30 PM – 8:00 PM" : "4:00 PM – 5:00 PM";
    assert.deepEqual(listed, [{ title: "Busy", repeats: false, timing }], date);
  }
  // The page's script, served inline, is not what the page shows.
  const shown = busy.slice(busy.indexOf("<main"), busy.indexOf("</main>"));
  for (const detail of ["Piano lesson", "Recital", "Town hall", "Bring the", "Repeats", lessonId, "/wall/events/view", "<details"]) {
    assert.equal(shown.includes(detail), false, detail);
  }

  await setAccess("hidden", false);
  const hidden = await (await send("/wall/calendar?view=agenda&date=2027-06-01", wall)).text();
  assert.deepEqual(sectionDates(hidden), []);
  assert.match(hidden, /<p class="empty">No events in these four weeks\.<\/p>/);
  assert.doesNotMatch(hidden, /Busy|Add event/);
});

test("Previous and Next lead to the agendas 28 dates earlier and later, are named for four weeks, and stop at the dates a wall display can show", async (t) => {
  const { send, wall } = await seriesHousehold(t);
  const steps = async (date: string) => {
    const page = await (await send(`/wall/calendar?view=agenda&date=${date}`, wall)).text();
    return { heading: page.match(/<h1 aria-label="([^"]+)"/)?.[1], links: linksOf(toolbarOf(page)).filter(({ name }) => /Previous|Today|Next/.test(name)) };
  };

  assert.deepEqual(await steps("2028-01-10"), { heading: "January 10 – February 6, 2028", links: [
    { name: "Previous four weeks", href: "/wall/calendar?view=agenda&date=2027-12-13" },
    { name: "Today", href: "/wall/calendar?view=agenda" },
    { name: "Next four weeks", href: "/wall/calendar?view=agenda&date=2028-02-07" },
  ] });
  // An agenda that reaches past the end of 9999 lists only the dates inside, and has no Next.
  assert.deepEqual(await steps("9999-12-10"), { heading: "December 10 – 31, 9999", links: [
    { name: "Previous four weeks", href: "/wall/calendar?view=agenda&date=9999-11-12" },
    { name: "Today", href: "/wall/calendar?view=agenda" },
  ] });
  assert.equal((await steps("9999-12-04")).links.at(-1)?.name, "Today");
  assert.equal((await steps("9999-12-03")).links.at(-1)?.href, "/wall/calendar?view=agenda&date=9999-12-31");
  // Before the start of 1000, Previous leads to its first date, and from there there is none.
  assert.deepEqual((await steps("1000-01-20")).links[0], { name: "Previous four weeks", href: "/wall/calendar?view=agenda&date=1000-01-01" });
  assert.equal((await steps("1000-01-01")).links[0].name, "Today");
});

/** The view selector's links: each one's name, address and whether it is marked as the open view. */
function selectorOf(page: string) {
  const selector = page.match(/<span class="view-selector"[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? "";
  return Array.from(selector.matchAll(/<a href="([^"]+)"( aria-current="page")?>([^<]+)<\/a>/g), ([, href, current, name]) =>
    ({ name, href: href.replaceAll("&amp;", "&"), current: Boolean(current) }));
}

test("the month view and the agenda each carry the view selector, with the open view marked and the other at the date switching carries", async (t) => {
  const { send, wall } = await seriesHousehold(t);
  const selector = async (address: string) => selectorOf(await (await send(address, wall)).text());

  // The household date is January 4, 2027.
  assert.deepEqual(await selector("/wall/calendar"), [
    { name: "Month", href: "/wall/calendar?month=2027-01", current: true },
    { name: "Week", href: "/wall/calendar?view=week&date=2027-01-04", current: false },
    { name: "Day", href: "/wall/calendar?view=day&date=2027-01-04", current: false },
    { name: "Agenda", href: "/wall/calendar?view=agenda&date=2027-01-04", current: false },
  ]);
  assert.deepEqual(await selector("/wall/calendar?month=2027-06"), [
    { name: "Month", href: "/wall/calendar?month=2027-06", current: true },
    { name: "Week", href: "/wall/calendar?view=week&date=2027-06-01", current: false },
    { name: "Day", href: "/wall/calendar?view=day&date=2027-06-01", current: false },
    { name: "Agenda", href: "/wall/calendar?view=agenda&date=2027-06-01", current: false },
  ]);
  // An agenda that contains today opens today's month, even when it starts in another; one that does not, its first date's.
  assert.deepEqual(await selector("/wall/calendar?view=agenda&date=2026-12-20"), [
    { name: "Month", href: "/wall/calendar?month=2027-01", current: false },
    { name: "Week", href: "/wall/calendar?view=week&date=2027-01-04", current: false },
    { name: "Day", href: "/wall/calendar?view=day&date=2027-01-04", current: false },
    { name: "Agenda", href: "/wall/calendar?view=agenda&date=2026-12-20", current: true },
  ]);
  assert.deepEqual((await selector("/wall/calendar?view=agenda&date=2027-06-20"))[0], { name: "Month", href: "/wall/calendar?month=2027-06", current: false });
});

test("Add event is on the agenda only when wall editing is permitted, and the add form it opens starts on today when the agenda's four weeks contain it and on the agenda's first date otherwise", async (t) => {
  const { send, wall, setAccess } = await seriesHousehold(t);
  const agenda = await (await send("/wall/calendar?view=agenda&date=2027-06-20", wall)).text();
  const addEvent = linksOf(agenda).find(({ name }) => name === "Add event");
  assert.ok(addEvent);

  const form = await (await send(addEvent.href, wall)).text();
  assert.match(form, /name="startsAt"[^>]* value="2027-06-20T09:00"/);
  assert.match(form, /name="date"[^>]* value="2027-06-20"/);
  assert.match(form, /name="month"[^>]* value="2027-06"/);

  // The household date is January 4, 2027, the fourth of the agenda's dates from January 1.
  const withToday = await (await send("/wall/calendar?view=agenda&date=2027-01-01", wall)).text();
  const addToday = linksOf(withToday).find(({ name }) => name === "Add event");
  assert.ok(addToday);
  const todayForm = await (await send(addToday.href, wall)).text();
  assert.match(todayForm, /name="startsAt"[^>]* value="2027-01-04T09:00"/);
  assert.match(todayForm, /name="date"[^>]* value="2027-01-04"/);
  // Its last date is January 28; an agenda from December 8, 2026 ends on January 4 and still contains today.
  for (const [date, startsOn] of [["2026-12-08", "2027-01-04"], ["2026-12-07", "2026-12-07"], ["2027-01-05", "2027-01-05"]]) {
    const agendaFrom = await (await send(`/wall/calendar?view=agenda&date=${date}`, wall)).text();
    const add = linksOf(agendaFrom).find(({ name }) => name === "Add event");
    assert.ok(add, date);
    assert.match(await (await send(add.href, wall)).text(), new RegExp(`name="date"[^>]* value="${startsOn}"`), date);
  }

  await setAccess("public", false);
  const readOnly = await (await send("/wall/calendar?view=agenda&date=2027-06-20", wall)).text();
  assert.equal(linksOf(readOnly).some(({ name }) => name === "Add event"), false);
  assert.match(readOnly, /Calendar read-only/);
});

test("a snapshot request for an agenda is answered with its calendar and the page's revision, and a household date later with another", async (t) => {
  const { send, wall, pass } = await seriesHousehold(t);
  const page = await (await send("/wall/calendar?view=agenda&date=2027-06-01", wall)).text();

  const reply = await (await send("/wall/snapshot?view=agenda&date=2027-06-01", wall)).json();
  assert.equal(reply.title, "June 1 – 28, 2027");
  assert.equal(reply.revision, revisionOf(page));
  assert.deepEqual(sectionDates(reply.calendarHtml), sectionDates(page));
  assert.doesNotMatch(reply.calendarHtml, /<a\b/);

  pass(24 * 60 * 60 * 1000);
  const nextDay = await (await send("/wall/snapshot?view=agenda&date=2027-06-01", wall)).json();
  assert.notEqual(nextDay.revision, reply.revision);
});

// #129: the snapshot reply names the agenda, so that a wall display keeps it and returns to it.
test("a snapshot reply for an agenda carries its view and date and contains no link, and a reply for a month has exactly the keys it has today", async (t) => {
  const { send, wall } = await seriesHousehold(t);
  const ask = async (query: string) => (await send("/wall/snapshot?" + query, wall)).json();
  const page = await (await send("/wall/calendar?view=agenda&date=2027-06-01", wall)).text();
  assert.match(page, /href="\/wall\/events\/view\?/);

  const agenda = await ask("view=agenda&date=2027-06-01");
  assert.deepEqual(Object.keys(agenda), ["version", "title", "view", "date", "calendarHtml", "refreshedAt", "expiresAt", "householdTimezone", "canEdit", "revision", "appearance", "idleSettings", "perimeterHtml"]);
  assert.deepEqual([agenda.version, agenda.view, agenda.date], [1, "agenda", "2027-06-01"]);
  assert.deepEqual(sectionDates(agenda.calendarHtml), lessonDates.filter((date) => date <= "2027-06-28"));
  assert.doesNotMatch(agenda.calendarHtml, /<a\b|href=/);

  const month = await ask("month=2027-06");
  assert.deepEqual(Object.keys(month), ["version", "title", "month", "calendarHtml", "refreshedAt", "expiresAt", "householdTimezone", "canEdit", "revision", "appearance", "idleSettings", "perimeterHtml"]);
  assert.deepEqual([month.version, month.month], [1, "2027-06"]);
});

test("after calendar visibility is changed to hidden, the next snapshot reply for the agenda holds no event and has a different revision", async (t) => {
  const { send, wall, setAccess } = await seriesHousehold(t);
  const ask = async () => (await send("/wall/snapshot?view=agenda&date=2027-06-01", wall)).json();
  const shown = await ask();
  assert.match(shown.calendarHtml, /Piano lesson/);

  await setAccess("hidden", false);
  const hidden = await ask();

  assert.deepEqual(sectionDates(hidden.calendarHtml), []);
  assert.match(hidden.calendarHtml, /No events in these four weeks\./);
  assert.doesNotMatch(hidden.calendarHtml, /Piano lesson|Busy/);
  assert.deepEqual([hidden.view, hidden.date], ["agenda", "2027-06-01"]);
  assert.notEqual(hidden.revision, shown.revision);
});

test("a receipt is shown once on the agenda when the agenda is the page its address lands on", async (t) => {
  const household = await seriesHousehold(t);
  const saved = await household.post("/wall/events", {
    requestId: crypto.randomUUID(), title: "Bin day", kind: "all-day", date: "2027-03-10", location: "", notes: "", month: "2027-03",
  }, household.wall);
  const token = new URLSearchParams((saved.headers.get("location") ?? "").split("?")[1]).get("saved");
  assert.ok(token);
  const agenda = `/wall/calendar?view=agenda&date=2027-03-01&saved=${token}`;

  assert.match(await (await household.send(agenda, household.wall)).text(), /<p class="receipt" role="status">Event saved\.<\/p>/);
  assert.doesNotMatch(await (await household.send(agenda, household.wall)).text(), /class="receipt"/);
});

test("no calendar view writes an element that Firefox measures for its Reader View into an entry, while what an entry says is still a paragraph to a screen reader", async (t) => {
  const household = await seriesHousehold(t);
  const { send, wall } = household;
  // Its hours cross midnight, so that a block of it also says that it continues.
  await addEvent(household, {
    title: "Night train", kind: "timed", startsAt: "2027-06-14T22:00", endsAt: "2027-06-15T06:00", location: "Platform 4", notes: "Bring\nthe tickets",
  });
  const said = (text: string) => new RegExp(`<div (?:class="[a-z]+" )?role="paragraph">${text}</div>`);

  // Once a page is painted, Firefox reads the place of every p, pre and article to tell whether the page suits its Reader
  // View. In closed Details, each read lays the page out again: thousands of them held a full agenda for 9 seconds.
  for (const view of ["agenda", "week", "day"]) {
    const page = await (await send(`/wall/calendar?view=${view}&date=2027-06-14`, wall)).text();
    const entries = Array.from(page.matchAll(/<li[^>]*><strong>[\s\S]*?<\/li>/g), ([entry]) => entry);
    const train = entries.filter((entry) => entry.includes("Night train"));
    assert.notEqual(train.length, 0, view);
    assert.deepEqual(entries.filter((entry) => /<(?:p|pre|article)\b/.test(entry)), [], view);
    if (view === "agenda") for (const entry of train) for (const text of ["Platform 4", "Bring\nthe tickets"]) assert.match(entry, said(text));
    else assert.match(train[0] ?? "", said("Continues into the next day"), view);
    if (view === "day") assert.match(train[0] ?? "", said("Platform 4"));
  }
});

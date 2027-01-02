// Editing and deleting an entire series at the wall display with the administrator password (#64): requests to the
// app's handler. The limit on wrong passwords is in test/series-password-limit.test.ts.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { test } from "node:test";
import { withoutCalendarBehind } from "./panel-markup.ts";
import {
  cardsByDate, datesShowing, fieldValues, lesson, lessonDates, linksOf, origin, password, passwordFieldOf, picnic, postedBy, recital,
  seriesHousehold, sortedFields, storedEvents, storedExceptions, withFields, wrongPassword, type Fields,
} from "./series-fixture.ts";

const storedLesson = {
  id: lesson, kind: "timed", starts_at: "2027-06-10T21:00:00.000Z", ends_at: "2027-06-10T22:00:00.000Z", title: "Piano lesson",
  notes: "Bring the blue book", location: "", timezone: "America/Chicago",
  recurrence_frequency: "weekly", recurrence_weekdays: "monday,thursday", recurrence_end_date: "2027-06-30", recurrence_count: null,
};
const wrongPasswordMessage = /<p class="error" role="alert" id="page-error" data-mutation-error>The administrator password is incorrect\. Nothing was changed\.<\/p>/;

function lessonRow(directory: string) {
  return storedEvents(directory).find(({ id }) => id === lesson);
}

/**
 * What a form posts, in the order of its field names: without its password, which a page never carries, and
 * without what only the review page adds.
 */
function draftOf(fields: Fields) {
  return sortedFields(fields.filter(([name]) => name !== "password" && name !== "reviewed"));
}

function assertPasswordFieldIsEmpty(page: string) {
  const field = passwordFieldOf(page);
  assert.match(field, /type="password"/);
  // The field asks the browser neither to fill in a saved password nor to offer the one typed for saving.
  assert.match(field, /\sautocomplete="new-password"[\s>]/);
  assert.doesNotMatch(field, /\svalue=/);
}

test("a valid series edit posted with the correct password is stored, every occurrence in the month view reflects it including occurrences before today, and the reply sets no administrator session cookie: the wall display's next request to /admin is treated as signed out", async (t) => {
  const { send, post, wall, open, directory } = await seriesHousehold(t);
  // A lesson every Monday since January 6, 2020: most of its occurrences are before today.
  const club = "77777777-7777-4777-8777-777777777772";
  assert.equal((await post("/wall/events", {
    requestId: club, title: "Chess club", kind: "timed", month: "2020-01", timezone: "America/Chicago",
    startsAt: "2020-01-06T16:00", endsAt: "2020-01-06T17:00", location: "", notes: "", repeats: "weekly", ends: "never",
  }, wall)).status, 303);
  const { path, fields } = await open(`/wall/events/edit?event=${club}&month=2020-01&occurrence=2020-01-13&scope=series`);
  assert.ok(Date.now() > Date.UTC(2020, 1, 1));

  const saved = await post(path, withFields(fields, { title: "Go club", startsAt: "2020-01-06T17:30", endsAt: "2020-01-06T18:15", location: "Library", password }), wall);

  assert.equal(saved.status, 303);
  assert.equal(saved.headers.get("set-cookie"), null);
  const location = saved.headers.get("location") ?? "";
  assert.match(location, /^\/wall\/calendar\?month=2020-01&saved=/);
  assert.deepEqual({ ...storedEvents(directory).find(({ id }) => id === club) }, {
    id: club, kind: "timed", starts_at: "2020-01-06T23:30:00.000Z", ends_at: "2020-01-07T00:15:00.000Z", title: "Go club", notes: "",
    location: "Library", timezone: "America/Chicago",
    recurrence_frequency: "weekly", recurrence_weekdays: "monday", recurrence_end_date: null, recurrence_count: null,
  });
  // The first month of the series, which is long past, and a month years after today.
  const january2020 = await (await send(location, wall)).text();
  assert.match(january2020, /<p class="receipt" role="status">Series saved\.<\/p>/);
  for (const [page, mondays] of [
    [january2020, ["2020-01-06", "2020-01-13", "2020-01-20", "2020-01-27"]],
    [await (await send("/wall/calendar?month=2035-03", wall)).text(), ["2035-03-05", "2035-03-12", "2035-03-19", "2035-03-26"]],
  ] as const) {
    assert.deepEqual(datesShowing(page, "Go club"), mondays);
    assert.deepEqual(datesShowing(page, "Chess club"), []);
    for (const date of mondays) assert.deepEqual(cardsByDate(page)[date], [{ title: "Go club", repeats: true, starts: "5:30 PM" }], date);
  }
  // No administrator session was left on the wall display.
  const administration = await send("/admin", wall);
  assert.equal(administration.status, 303);
  assert.equal(administration.headers.get("location"), "/sign-in");
});

test("a series edit posted with a wrong password, or with none, stores nothing: the reply shows the series form with every drafted value as posted, and its password field has no value", async (t) => {
  const { post, wall, openSeriesForm, directory } = await seriesHousehold(t);
  const { path, fields } = await openSeriesForm();
  const draft = withFields(fields, {
    title: "Cello lesson", startsAt: "2027-06-10T17:15", endsAt: "2027-06-10T18:45", timezone: "America/Denver", location: "Room 4",
    notes: "Bring the bow\r\nand rosin", weekdays: ["tuesday", "thursday", "saturday"], ends: "after-count", endDate: "2027-08-31", count: "12",
  });
  const before = storedEvents(directory);

  for (const typed of [wrongPassword, "", undefined, "short", password + " "]) {
    const refused = await post(path, withFields(draft, { password: typed }), wall);
    const label = `typed ${JSON.stringify(typed)}`;

    assert.equal(refused.status, 401, label);
    assert.equal(refused.headers.get("location"), null, label);
    assert.equal(refused.headers.get("set-cookie"), null, label);
    const page = await refused.text();
    assert.match(page, /<h1>Edit entire series<\/h1>/, label);
    assert.match(page, wrongPasswordMessage, label);
    // Every drafted value as posted, at the address and the revision the form had.
    const shown = postedBy(page);
    assert.equal(shown.path, path, label);
    assert.deepEqual(draftOf(shown.fields), draftOf(draft), label);
    assert.deepEqual(fieldValues(shown.fields, "password"), [""], label);
    assertPasswordFieldIsEmpty(page);
    if (typed) assert.ok(!withoutCalendarBehind(page).includes(typed), label);
    assert.deepEqual(storedEvents(directory), before, label);
  }
});

test("the series form contains the sentence saying the edit changes every occurrence including past ones, and the pointer to ending the series and creating a new one, and its address and the series deletion confirmation's carry scope=series", async (t) => {
  const { send, wall, addresses, open } = await seriesHousehold(t);
  const details = await (await send(addresses(lesson, "2027-06-14").details, wall)).text();
  const links = Object.fromEntries(linksOf(details).map(({ name, href }) => [name, href]));
  assert.equal(links["Edit entire series"], `/wall/events/edit?event=${lesson}&month=2027-06&occurrence=2027-06-14&scope=series`);
  assert.equal(links["Delete entire series"], `/wall/events/delete?event=${lesson}&month=2027-06&occurrence=2027-06-14&scope=series`);

  const form = await open(links["Edit entire series"]);
  const confirmation = await open(links["Delete entire series"]);

  assert.match(form.page, /<p>This changes every occurrence of the series, including past ones\. An occurrence that was changed or cancelled on its own stays as it is\. To change only later occurrences, end this series on a date and create a new one\.<\/p>/);
  assert.doesNotMatch(form.page, /Choose how often this event repeats/);
  // Each posts to its own address, which carries the scope, and posts the scope as a field too.
  assert.equal(form.path, links["Edit entire series"]);
  assert.equal(confirmation.path, links["Delete entire series"]);
  for (const { fields } of [form, confirmation]) {
    assert.deepEqual(fieldValues(fields, "scope"), ["series"]);
    assert.deepEqual(fieldValues(fields, "occurrence"), ["2027-06-14"]);
    assert.deepEqual(fieldValues(fields, "event"), [lesson]);
  }
  // The series form is filled from the series: its first occurrence and its recurrence rule.
  assert.deepEqual(Object.fromEntries(form.fields.filter(([name]) => name !== "weekdays" && name !== "revision")), {
    month: "2027-06", event: lesson, occurrence: "2027-06-14", scope: "series", title: "Piano lesson", kind: "timed",
    startsAt: "2027-06-10T16:00", endsAt: "2027-06-10T17:00", timezone: "America/Chicago", repeats: "weekly", ends: "on-date",
    endDate: "2027-06-30", count: "", location: "", notes: "Bring the blue book", password: "",
  });
  assert.deepEqual(fieldValues(form.fields, "weekdays"), ["monday", "thursday"]);
  assert.match(form.page, /<label>Administrator password<input type="password" name="password" required maxlength="256" autocomplete="new-password" autocapitalize="none" spellcheck="false" aria-describedby="password-help"><\/label>/);
  assert.match(form.page, /<div id="password-help" class="help">The password authorizes this edit only\. It does not sign this wall display in\.<\/div>/);
  assert.match(form.page, /<button type="submit">Save series<\/button>/);
  assert.equal(linksOf(form.page).find(({ name }) => name === "Cancel")?.href, addresses(lesson, "2027-06-14").details);
});

test("the confirmation page for a series deletion names the series, says that every occurrence is removed, and contains the password field, with no value", async (t) => {
  const { addresses, open } = await seriesHousehold(t);

  const { page, fields } = await open(addresses(lesson, "2027-06-21").seriesDeletion);

  assert.match(page, /<h1>Delete entire series<\/h1>/);
  assert.match(page, /<h2>Piano lesson<\/h2>\s*<p>Native calendar<\/p>\s*<p>First occurrence: Jun 10, 2027, 4:00\s[–-]\s5:00\sPM \(America\/Chicago\)<\/p>\s*<p>Every week on Monday and Thursday, until June 30, 2027<\/p>/);
  assert.match(page, /<p>This removes every occurrence of the series, including past occurrences and occurrences that were changed\.<\/p>/);
  assert.match(page, /<label>Administrator password<input type="password" name="password" required/);
  assertPasswordFieldIsEmpty(page);
  assert.match(page, /<button class="delete-event" type="submit">Delete series<\/button>/);
  assert.deepEqual(fields.map(([name]) => name), ["month", "revision", "event", "occurrence", "scope", "password"]);
  assert.equal(linksOf(page).find(({ name }) => name === "Cancel")?.href, addresses(lesson, "2027-06-21").details);
});

test("a single event's details page on a wall-editable calendar offers \"Make this repeat\" at an address that carries scope=series, which opens the series form with the recurrence controls and the password field, prefilled from the event with Repeats at \"Does not repeat\"", async (t) => {
  const { send, wall, addresses, open } = await seriesHousehold(t);
  const details = withoutCalendarBehind(await (await send(addresses(picnic, undefined, "2027-05").details, wall)).text());
  assert.deepEqual(linksOf(details).map(({ name }) => name), ["Edit", "Make this repeat", "Delete", "Return to calendar"]);
  const makeRepeat = linksOf(details).find(({ name }) => name === "Make this repeat")?.href;
  assert.equal(makeRepeat, `/wall/events/edit?event=${picnic}&month=2027-05&scope=series`);

  const { page, path, fields } = await open(makeRepeat);

  assert.match(page, /<h1>Make this repeat<\/h1>/);
  assert.equal(path, makeRepeat);
  assert.match(page, /<select name="repeats">\s*<option value="none" selected>Does not repeat<\/option>\s*<option value="daily">Daily<\/option>\s*<option value="weekly">Weekly<\/option>\s*<option value="monthly">Monthly<\/option>\s*<option value="yearly">Yearly<\/option>/);
  assert.equal(page.match(/<input type="checkbox" name="weekdays"/g)?.length, 7);
  assert.doesNotMatch(page, /name="weekdays"[^>]* checked/);
  assert.match(page, /<select name="ends">\s*<option value="never" selected>Never<\/option>/);
  assert.match(page, /name="endDate"/);
  assert.match(page, /name="count"/);
  assertPasswordFieldIsEmpty(page);
  // It says what saving does to this event, which is not yet a series: not what the series form says of one.
  assert.match(page, /<p>Native calendar<\/p>\s*<p>Choose how often this event repeats: saving then makes it a series that starts on the event's own date\.<\/p>/);
  assert.doesNotMatch(page, /every occurrence of the series|end this series|create a new one|changed or cancelled on its own/);
  assert.deepEqual(Object.fromEntries(fields.filter(([name]) => name !== "revision")), {
    month: "2027-05", event: picnic, scope: "series", title: "Family picnic", kind: "all-day", date: "2027-05-14", lastDate: "2027-05-14",
    repeats: "none", ends: "never", endDate: "", count: "", location: "", notes: "Bring a blanket", password: "",
  });
  assert.equal(linksOf(page).find(({ name }) => name === "Cancel")?.href, addresses(picnic, undefined, "2027-05").details);
});

test("the details page of an event on a calendar that is not wall-editable offers neither Edit nor \"Make this repeat\" and its series form is refused, and the ordinary edit form of a single event contains no recurrence control and no password field, and saves without a password", async (t) => {
  const { send, post, wall, addresses, open, setAccess, directory } = await seriesHousehold(t);
  // A calendar that is not wall-editable offers no action at all.
  await setAccess("public", false);
  assert.deepEqual(linksOf(withoutCalendarBehind(await (await send(addresses(picnic, undefined, "2027-05").details, wall)).text())).map(({ name }) => name), ["Return to calendar"]);
  assert.equal((await send(addresses(picnic, undefined, "2027-05").seriesForm, wall)).status, 403);
  await setAccess("public", true);

  const { page, path, fields } = await open(`/wall/events/edit?event=${picnic}&month=2027-05`);
  assert.match(page, /<h1>Edit event<\/h1>/);
  assert.doesNotMatch(page, /name="(?:repeats|weekdays|ends|endDate|count|password|scope)"|type="password"|Administrator password/);
  assert.deepEqual(fields.map(([name]) => name), ["month", "revision", "event", "title", "kind", "date", "lastDate", "location", "notes"]);
  assert.equal((await post(path, withFields(fields, { title: "Family lunch" }), wall)).status, 303);
  assert.equal(storedEvents(directory).find(({ id }) => id === picnic)?.title, "Family lunch");
});

test("recurrence fields posted to a single event's ordinary edit route are not read: with no scope, with scope only in the address and with scope twice the event is saved as a single event with no recurrence rule, whatever those fields hold, and with scope=series in the form and no password the post is refused as a wrong password and nothing is stored", async (t) => {
  const { send, post, wall, pairWall, addresses, open, monthView, directory } = await seriesHousehold(t);
  const ordinary = `/wall/events/edit?event=${picnic}&month=2027-05`;
  const storedPicnic = {
    id: picnic, kind: "all-day", starts_at: "2027-05-14", ends_at: "2027-05-15", title: "Family picnic", notes: "Bring a blanket", location: "",
    timezone: null, recurrence_frequency: null, recurrence_weekdays: null, recurrence_end_date: null, recurrence_count: null,
  };
  const picnicRow = () => ({ ...storedEvents(directory).find(({ id }) => id === picnic) });
  assert.deepEqual(picnicRow(), storedPicnic);
  // What a series form would store as a rule, and what it would refuse.
  const weekly = { repeats: "weekly", weekdays: ["monday", "friday"], ends: "on-date", endDate: "2027-12-31", count: "5" };
  const yearly = { repeats: "yearly", weekdays: undefined, ends: "after-count", endDate: "", count: "3" };
  const refusedByASeriesForm = { repeats: "hourly", weekdays: ["someday"], ends: "after-count", endDate: "not a date", count: "0" };

  const posts: [about: string, address: string, recurrence: Record<string, string | string[] | undefined>, scope: string | string[] | undefined][] = [
    ["no scope", ordinary, weekly, undefined],
    ["no scope, and a rule the series form refuses", ordinary, refusedByASeriesForm, undefined],
    ["scope only in the address", ordinary + "&scope=series", yearly, undefined],
    ["scope only in the address, and a rule the series form refuses", ordinary + "&scope=series", refusedByASeriesForm, undefined],
    ["scope twice", ordinary, weekly, ["series", "series"]],
    ["scope twice, in the address too", ordinary + "&scope=series", yearly, ["series", "series"]],
    ["an empty scope", ordinary, yearly, ""],
  ];
  for (const [about, address, recurrence, scope] of posts) {
    const { fields } = await open(ordinary);
    const title = `Picnic, posted with ${about}`;

    const saved = await post(address, withFields(fields, { ...recurrence, title, scope, password: undefined }), wall);

    assert.equal(saved.status, 303, about);
    assert.match(await (await send(saved.headers.get("location") ?? "", wall)).text(), /<p class="receipt" role="status">Event saved\.<\/p>/, about);
    assert.deepEqual(picnicRow(), { ...storedPicnic, title }, about);
    assert.deepEqual(storedExceptions(directory), [], about);
    // It stays a single event: one card with no repeat marker, none a week or a year later, and a single event's details.
    assert.deepEqual(cardsByDate(await monthView("2027-05")), { "2027-05-14": [{ title, repeats: false, starts: undefined }] }, about);
    assert.deepEqual(datesShowing(await monthView("2028-05"), title), [], about);
    const details = await send(addresses(picnic, undefined, "2027-05").details, wall);
    assert.equal(details.status, 200, about);
    assert.deepEqual(linksOf(withoutCalendarBehind(await details.text())).map(({ name }) => name), ["Edit", "Make this repeat", "Delete", "Return to calendar"], about);
  }

  // With the scope of the entire series in the form, the post is a series edit, which needs the password.
  const before = storedEvents(directory);
  for (const typed of [undefined, ""]) {
    for (const address of [ordinary, ordinary + "&scope=series"]) {
      // Each from a wall display with no wrong password behind it.
      const display = await pairWall();
      const { fields } = await open(ordinary, display);
      const refused = await post(address, withFields(fields, { ...yearly, title: "Yearly picnic", scope: "series", password: typed }), display);
      const label = `${address} typed ${JSON.stringify(typed)}`;
      assert.equal(refused.status, 401, label);
      assert.match(await refused.text(), wrongPasswordMessage, label);
      assert.equal(refused.headers.get("location"), null, label);
      assert.deepEqual(storedEvents(directory), before, label);
    }
  }
});

test("turning an existing single event into a series, changing a series' recurrence rule, and removing it are each refused without the correct password and stored with it, and the single event keeps its id when it becomes a series", async (t) => {
  const { post, wall, addresses, open, openSeriesForm, directory } = await seriesHousehold(t);
  const refusedThenStored = async (path: string, change: Fields, about: string) => {
    const before = storedEvents(directory);
    for (const typed of [undefined, "", wrongPassword]) {
      const refused = await post(path, withFields(change, { password: typed }), wall);
      assert.equal(refused.status, 401, `${about} typed ${JSON.stringify(typed)}`);
      assert.match(await refused.text(), wrongPasswordMessage, about);
      assert.deepEqual(storedEvents(directory), before, about);
    }
    const stored = await post(path, withFields(change, { password }), wall);
    assert.equal(stored.status, 303, about);
    assert.equal(stored.headers.get("set-cookie"), null, about);
  };

  // The picnic becomes a yearly series.
  const makeRepeat = await open(addresses(picnic, undefined, "2027-05").seriesForm);
  await refusedThenStored(makeRepeat.path, withFields(makeRepeat.fields, { repeats: "yearly" }), "turning an event into a series");
  assert.deepEqual({ ...storedEvents(directory).find(({ title }) => title === "Family picnic") }, {
    id: picnic, kind: "all-day", starts_at: "2027-05-14", ends_at: "2027-05-15", title: "Family picnic", notes: "Bring a blanket",
    location: "", timezone: null, recurrence_frequency: "yearly", recurrence_weekdays: null, recurrence_end_date: null, recurrence_count: null,
  });
  assert.equal(storedEvents(directory).length, 2);

  // The lesson's rule changes from weekly on Monday and Thursday to daily for 4 occurrences.
  const changeRule = await openSeriesForm("2027-06-14");
  await refusedThenStored(changeRule.path, withFields(changeRule.fields, { repeats: "daily", weekdays: undefined, ends: "after-count", count: "4" }), "changing the rule");
  assert.deepEqual({ ...lessonRow(directory) }, {
    ...storedLesson, recurrence_frequency: "daily", recurrence_weekdays: null, recurrence_end_date: null, recurrence_count: 4,
  });

  // The lesson's rule is removed.
  const removeRule = await openSeriesForm("2027-06-11");
  await refusedThenStored(removeRule.path, withFields(removeRule.fields, { repeats: "none" }), "removing the rule");
  assert.deepEqual({ ...lessonRow(directory) }, {
    ...storedLesson, recurrence_frequency: null, recurrence_weekdays: null, recurrence_end_date: null, recurrence_count: null,
  });
});

test("an old timed event with no stored event timezone, turned into a series, is stored with the household timezone of that moment as its event timezone", async (t) => {
  const { send, post, wall, addresses, open, monthView, directory } = await seriesHousehold(t);
  // Stored before events kept an event timezone: 9:00 AM to 10:00 AM in America/Chicago on Wednesday May 5, 2027.
  const checkup = "77777777-7777-4777-8777-777777777774";
  const database = new DatabaseSync(join(directory, "household.sqlite3"));
  database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title) VALUES (?, 'timed', '2027-05-05T14:00:00.000Z', '2027-05-05T15:00:00.000Z', 'Checkup')").run(checkup);
  database.close();
  assert.equal(storedEvents(directory).find(({ id }) => id === checkup)?.timezone, null);
  const details = await (await send(addresses(checkup, undefined, "2027-05").details, wall)).text();

  const { page, path, fields } = await open(linksOf(details).find(({ name }) => name === "Make this repeat")?.href ?? "");
  // The form offers the household timezone, and is posted as it was filled apart from Repeats.
  assert.match(page, /<option selected>America\/Chicago<\/option>/);
  assert.deepEqual(fieldValues(fields, "timezone"), ["America/Chicago"]);
  const saved = await post(path, withFields(fields, { repeats: "monthly", password }), wall);

  assert.equal(saved.status, 303);
  assert.deepEqual({ ...storedEvents(directory).find(({ id }) => id === checkup) }, {
    id: checkup, kind: "timed", starts_at: "2027-05-05T14:00:00.000Z", ends_at: "2027-05-05T15:00:00.000Z", title: "Checkup", notes: "",
    location: "", timezone: "America/Chicago", recurrence_frequency: "monthly", recurrence_weekdays: null, recurrence_end_date: null, recurrence_count: null,
  });
  // The series keeps its clock time in that timezone: 9:00 AM in June too, and in January, when the clocks differ.
  assert.deepEqual(cardsByDate(await monthView("2027-06"))["2027-06-05"], [{ title: "Checkup", repeats: true, starts: "9:00 AM" }]);
  assert.deepEqual(cardsByDate(await monthView("2028-01"))["2028-01-05"], [{ title: "Checkup", repeats: true, starts: "9:00 AM" }]);
  // Posted without a timezone field at all, an event is still stored with the household timezone.
  const untimed = "77777777-7777-4777-8777-777777777775";
  const again = new DatabaseSync(join(directory, "household.sqlite3"));
  again.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title) VALUES (?, 'timed', '2027-05-06T14:00:00.000Z', '2027-05-06T15:00:00.000Z', 'Haircut')").run(untimed);
  again.close();
  const second = await open(addresses(untimed, undefined, "2027-05").seriesForm);
  assert.equal((await post(second.path, withFields(second.fields, { repeats: "daily", timezone: undefined, password }), wall)).status, 303);
  assert.equal(storedEvents(directory).find(({ id }) => id === untimed)?.timezone, "America/Chicago");
});

test("a series edit that would make the series overlap itself is refused with the draft kept, before the password is checked", async (t) => {
  const { post, wall, openSeriesForm, editSeries, directory } = await seriesHousehold(t);
  const { path, fields } = await openSeriesForm();
  // Monday and Thursday are three days apart: an occurrence of three days is still going when the next one starts.
  const draft = withFields(fields, { title: "Piano camp", endsAt: "2027-06-13T16:00" });

  // Five times with a wrong password: were it checked, the fifth would start a refusal period.
  for (const typed of [wrongPassword, wrongPassword, "", "short", wrongPassword]) {
    const refused = await post(path, withFields(draft, { password: typed }), wall);
    assert.equal(refused.status, 400);
    const page = await refused.text();
    assert.match(page, /<p class="error" role="alert" id="page-error" data-mutation-error>An occurrence of this series would still be going when the next one starts\. Shorten the event or repeat it less often\.<\/p>/);
    assert.doesNotMatch(page, /password is incorrect|Too many wrong passwords/);
    assert.deepEqual(draftOf(postedBy(page).fields), draftOf(draft));
    assertPasswordFieldIsEmpty(page);
    assert.deepEqual({ ...lessonRow(directory) }, storedLesson);
  }
  // With the correct password it is still refused, and one a minute shorter is stored.
  assert.equal((await post(path, withFields(draft, { password }), wall)).status, 400);
  assert.equal((await editSeries({ title: "Piano camp", endsAt: "2027-06-13T15:59" })).status, 303);
  assert.equal(lessonRow(directory)?.ends_at, "2027-06-13T20:59:00.000Z");
});

/** Where a reply sends the wall display, without the receipt it draws at random. */
function destinationOf(reply: Response) {
  return (reply.headers.get("location") ?? "").replace(/&saved=[0-9a-f-]{36}$/, "&saved=");
}

test("a series form posted with nothing changed stores nothing and asks for no password: with a wrong password, an empty one or none it is answered as a save is, the series keeps its revision, no password is checked and no wrong password is counted", async (t) => {
  // The timer that would run the wait of a password check: none is asked for, even while another password is checked.
  const waits: number[] = [];
  const household = await seriesHousehold(t, { passwordWaitTimer: (_elapsed, milliseconds) => { waits.push(milliseconds); return () => undefined; } });
  const { post, wall, openSeriesForm, monthView, directory } = household;
  await household.changeOccurrence("2027-06-14", recital);
  await household.cancelOccurrence("2027-06-17");
  const { path, fields } = await openSeriesForm("2027-06-24");
  const before = { events: storedEvents(directory), exceptions: storedExceptions(directory) };

  // As it was filled, and as someone might retype what it was filled with: what would be stored is what is stored.
  const unchanged: [about: string, posted: Fields][] = [
    ["as it was filled, with no password field", withFields(fields, { password: undefined })],
    ["as it was filled, with an empty password", withFields(fields, { password: "" })],
    ["as it was filled, with a wrong password", withFields(fields, { password: wrongPassword })],
    ["with spaces around the title and the notes", withFields(fields, { title: "  Piano lesson ", notes: "Bring the blue book\n", password: wrongPassword })],
    ["with the weekdays in another order", withFields(fields, { weekdays: ["thursday", "monday"], password: wrongPassword })],
    ["without the start date's weekday, which is always included", withFields(fields, { weekdays: ["monday"], password: wrongPassword })],
    ["with a count left in the field that Ends on a date does not read", withFields(fields, { count: "7", password: wrongPassword })],
    ["with the correct password", withFields(fields, { password })],
  ];
  for (const [about, posted] of unchanged) {
    // Posted while a sign-in's password is being checked: a password check would have to wait its turn.
    const [signedIn, answered] = await Promise.all([post("/sign-in", { password }), post(path, posted, wall)]);

    assert.equal(signedIn.status, 303, about);
    assert.equal(answered.status, 303, about);
    assert.equal(destinationOf(answered), "/wall/calendar?month=2027-06&saved=", about);
    assert.equal(answered.headers.get("set-cookie"), null, about);
    assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, before, about);
    // The series is at the revision the form was opened at.
    assert.deepEqual(fieldValues((await openSeriesForm("2027-06-24")).fields, "revision"), fieldValues(fields, "revision"), about);
  }
  assert.deepEqual(waits, []);
  assert.equal(unchanged.filter(([, posted]) => fieldValues(posted, "password")[0] !== password).length, 7);

  // Seven of them carried no password or a wrong one, and none was counted: a fifth wrong password would have
  // started a refusal period, and this edit, at the revision the form was opened at, is stored.
  const saved = await post(path, withFields(fields, { title: "Cello lesson", password }), wall);
  assert.equal(saved.status, 303);
  // An unchanged post goes where a save goes.
  assert.equal(destinationOf(saved), "/wall/calendar?month=2027-06&saved=");
  assert.equal(lessonRow(directory)?.title, "Cello lesson");
  assert.deepEqual(storedExceptions(directory), before.exceptions);
  assert.deepEqual(datesShowing(await monthView(), "Recital"), ["2027-06-18"]);
});

test("a \"Make this repeat\" form left on \"Does not repeat\" with nothing else changed stores nothing and asks for no password: the event stays a single event at its revision, and an old timed event keeps having no stored event timezone", async (t) => {
  const { send, post, wall, addresses, open, directory } = await seriesHousehold(t);
  // Stored before events kept an event timezone: its form is filled with the household timezone.
  const checkup = "77777777-7777-4777-8777-777777777774";
  const database = new DatabaseSync(join(directory, "household.sqlite3"));
  database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title) VALUES (?, 'timed', '2027-05-05T14:00:00.000Z', '2027-05-05T15:00:00.000Z', 'Checkup')").run(checkup);
  database.close();
  const before = storedEvents(directory);

  for (const id of [picnic, checkup]) {
    const { path, fields } = await open(addresses(id, undefined, "2027-05").seriesForm);
    assert.deepEqual(fieldValues(fields, "repeats"), ["none"]);
    // Whatever the recurrence controls that "Does not repeat" does not read are left holding.
    for (const posted of [withFields(fields, { password: undefined }), withFields(fields, { weekdays: ["friday"], ends: "after-count", count: "3", password: wrongPassword })]) {
      const answered = await post(path, posted, wall);
      assert.equal(answered.status, 303, id);
      assert.equal(destinationOf(answered), "/wall/calendar?month=2027-05&saved=", id);
      assert.match(await (await send(answered.headers.get("location") ?? "", wall)).text(), /<p class="receipt" role="status">Event saved\.<\/p>/, id);
      assert.deepEqual(storedEvents(directory), before, id);
      assert.deepEqual(fieldValues((await open(path)).fields, "revision"), fieldValues(fields, "revision"), id);
    }
    // With Repeats changed it is a series edit, which needs the password.
    const refused = await post(path, withFields(fields, { repeats: "yearly", password: undefined }), wall);
    assert.equal(refused.status, 401, id);
    assert.match(await refused.text(), wrongPasswordMessage, id);
    assert.deepEqual(storedEvents(directory), before, id);
  }
});

test("a series form posted with nothing changed is still answered as missing when its series is gone and as stale when its series changed, and is not refused in a refusal period, which refuses only what would be stored", async (t) => {
  const household = await seriesHousehold(t);
  const { post, wall, pairWall, addresses, open, openSeriesForm, directory } = household;
  const otherWall = await pairWall();
  const opened = await openSeriesForm("2027-06-14");
  const unchanged = withFields(opened.fields, { password: undefined });

  // A fifth wrong password starts a refusal period at this wall display.
  for (let count = 1; count <= 5; count++) assert.equal((await post(opened.path, withFields(opened.fields, { title: "Cello lesson", password: wrongPassword }), wall)).status, 401);
  assert.equal((await post(opened.path, withFields(opened.fields, { title: "Cello lesson", password }), wall)).status, 429);
  const during = await post(opened.path, unchanged, wall);
  assert.equal(during.status, 303);
  assert.equal(during.headers.get("retry-after"), null);

  // Another wall display cancels an occurrence: the form is out of date, and says so whatever it holds.
  await household.cancelOccurrence("2027-06-21", otherWall);
  const stored = { events: storedEvents(directory), exceptions: storedExceptions(directory) };
  const stale = await post(opened.path, unchanged, wall);
  assert.equal(stale.status, 409);
  assert.match(await stale.text(), /Another wall display changed this series\. Review the current series before saving your changes\./);
  assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, stored);

  // The series is deleted from the other wall display: the form is about nothing there is.
  const deletion = await open(addresses(lesson, "2027-06-24").seriesDeletion, otherWall);
  assert.equal((await post(deletion.path, withFields(deletion.fields, { password }), otherWall)).status, 303);
  const missing = await post(opened.path, unchanged, wall);
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /<h1>Series no longer available<\/h1>/);
});

/** The lesson with three recurrence exceptions: June 14 held as a recital on June 18, and June 17 and June 21 cancelled. */
async function lessonWithExceptions(t: Parameters<typeof seriesHousehold>[0]) {
  const household = await seriesHousehold(t);
  await household.changeOccurrence("2027-06-14", recital);
  await household.cancelOccurrence("2027-06-17");
  await household.cancelOccurrence("2027-06-21");
  return household;
}

test("a series edit that changes only the clock time, the title, the notes, the location or the end condition leaves every exception stored whose date is still part of the series, and no review step is shown", async (t) => {
  const { editSeries, monthView, directory } = await lessonWithExceptions(t);
  const exceptions = storedExceptions(directory);
  assert.deepEqual(exceptions.map((row) => [row.original_date, row.cancelled]), [["2027-06-14", 0], ["2027-06-17", 1], ["2027-06-21", 1]]);

  for (const [what, change] of [
    ["the clock time", { startsAt: "2027-06-10T17:30", endsAt: "2027-06-10T18:15" }],
    ["the title", { title: "Cello lesson" }],
    ["the notes", { notes: "Bring the bow" }],
    ["the location", { location: "Room 4" }],
    ["the end condition, to a later date", { endDate: "2027-07-31" }],
    ["the end condition, to a count that still reaches each exception", { ends: "after-count", count: "5" }],
    ["the end condition, to never", { ends: "never" }],
    ["all of them at once", { title: "Violin lesson", notes: "", location: "Hall", startsAt: "2027-06-10T09:00", endsAt: "2027-06-10T09:30", ends: "on-date", endDate: "2027-06-28" }],
  ] as const) {
    const saved = await editSeries(change);
    assert.equal(saved.status, 303, what);
    assert.deepEqual(storedExceptions(directory), exceptions, what);
  }
  assert.deepEqual({ ...lessonRow(directory) }, {
    ...storedLesson, starts_at: "2027-06-10T14:00:00.000Z", ends_at: "2027-06-10T14:30:00.000Z", title: "Violin lesson", notes: "", location: "Hall",
    recurrence_end_date: "2027-06-28",
  });
  // The exceptions still apply: the recital is where it was moved to, and the cancelled dates are empty.
  const june = await monthView();
  assert.deepEqual(datesShowing(june, "Violin lesson"), ["2027-06-10", "2027-06-24", "2027-06-28"]);
  assert.deepEqual(datesShowing(june, "Recital"), ["2027-06-18"]);
});

const recitalListed = /<li><strong>Monday, June 14, 2027<\/strong>: this date is no longer part of the series\. It was changed to “Recital”, Jun 18, 2027, 6:30\s[–-]\s8:00\sPM \(America\/Chicago\), at Town hall\.<\/li>/;
const june21Listed = /<li><strong>Monday, June 21, 2027<\/strong>: this date is no longer part of the series\. It was cancelled\.<\/li>/;

/** The dates a review lists, each with the reason it gives for it. */
function listed(page: string) {
  return Array.from(page.matchAll(/<li><strong>([^<]+)<\/strong>: ([^.]+)\. /g), ([, date, reason]) => [date, reason]);
}

function listedDates(page: string) {
  return listed(page).map(([date]) => date);
}

const dateGone = "this date is no longer part of the series";
const timesNoLongerFit = "this occurrence's times no longer fit the series";

test("a series edit that removes a weekday on which an exception sits is answered with the review step, which lists that exception with its date and what was changed, carries the drafted change and an empty password field, offers no way to keep an exception, and stores nothing", async (t) => {
  const { post, wall, openSeriesForm, addresses, directory } = await lessonWithExceptions(t);
  const before = { events: storedEvents(directory), exceptions: storedExceptions(directory) };
  const { path, fields } = await openSeriesForm("2027-06-24");
  // Thursday only: the exceptions of Monday June 14 and Monday June 21 lose their dates, and June 17's keeps its.
  const draft = withFields(fields, { title: "Cello lesson", weekdays: ["thursday"], notes: "Bring the bow", password });

  const answered = await post(path, draft, wall);

  assert.equal(answered.status, 428);
  assert.equal(answered.headers.get("location"), null);
  const page = await answered.text();
  assert.match(page, /<h1>Review occurrences this edit removes<\/h1>/);
  assert.match(page, /<p>2 occurrences of “Piano lesson” that were changed or cancelled on their own no longer fit the series as you edited it:<\/p>/);
  assert.match(page, recitalListed);
  assert.match(page, june21Listed);
  assert.deepEqual(listedDates(page), ["Monday, June 14, 2027", "Monday, June 21, 2027"]);
  assert.equal(page.split("this date is no longer part of the series").length - 1, 2);
  assert.match(page, /<p>Saving the series removes these changes\. They cannot be kept\.<\/p>/);
  // Nothing is stored at that point.
  assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, before);
  // The page carries the drafted change, at the series form's address, and a password field with no value.
  const review = postedBy(page);
  assert.equal(review.path, path);
  assert.deepEqual(Object.fromEntries(draftOf(review.fields)), Object.fromEntries(draftOf(withFields(draft, { date: "", lastDate: "", count: "" }))));
  assert.deepEqual(fieldValues(review.fields, "weekdays"), ["thursday"]);
  assert.deepEqual(fieldValues(review.fields, "reviewed"), ["2027-06-14,2027-06-21"]);
  assert.deepEqual(fieldValues(review.fields, "password"), [""]);
  assertPasswordFieldIsEmpty(page);
  assert.ok(!page.includes(password));
  // No way to keep an exception as its own event: the one thing to fill in is the password, one button saves the
  // series, the other goes back to the series form, and the links lead away without saving.
  const controls = withoutCalendarBehind(page).match(/<(?:input|select|textarea|button)[^>]*>/g) ?? [];
  assert.deepEqual(controls.filter((control) => !control.startsWith('<input type="hidden"')).map((control) => control.replace(/ style="[^"]*"/, "")),
    [passwordFieldOf(page), '<button type="submit">', '<button class="cancel" type="submit" form="back-to-series-form">']);
  assert.match(page, /<button type="submit">Save series and remove these changes<\/button>/);
  assert.match(page, /<button class="cancel" type="submit" form="back-to-series-form"[^>]*>Cancel<\/button>/);
  assert.deepEqual(linksOf(withoutCalendarBehind(page)), [
    { name: "Return to the calendar", href: "/wall/calendar?month=2027-06" },
    { name: "View calendar in another tab", href: "/wall/calendar?month=2027-06" },
  ]);
  // The second form is the one Cancel sends: the draft, to the series form's address, and no password.
  assert.equal(withoutCalendarBehind(page).match(/<form/g)?.length, 2);
  const cancel = postedBy(page, { id: "back-to-series-form" });
  assert.equal(cancel.path, path);
  assert.deepEqual(draftOf(cancel.fields.filter(([name]) => name !== "back")), draftOf(review.fields));
  assert.deepEqual(fieldValues(cancel.fields, "back"), ["form"]);
  assert.deepEqual(cancel.fields.filter(([name]) => name === "password" || name === "reviewed"), []);
  assert.doesNotMatch(page.slice(page.indexOf('id="back-to-series-form"')), /type="password"/);
});

test("Cancel on the series review returns to the series form with the draft kept: the browser posts the draft without a password, the reply is the series form holding every drafted value and an empty password field, nothing is stored, no password is checked or counted, and saving from that form leads to the review again", async (t) => {
  const { post, wall, openSeriesForm, pass, directory } = await lessonWithExceptions(t);
  const before = { events: storedEvents(directory), exceptions: storedExceptions(directory) };
  const { path, fields } = await openSeriesForm("2027-06-24");
  const draft = withFields(fields, {
    title: "Cello lesson", weekdays: ["thursday"], notes: "Bring the bow\r\nand rosin", location: "Room 4", startsAt: "2027-06-10T17:15", endsAt: "2027-06-10T18:45",
    ends: "after-count", count: "6", password,
  });
  const reviewPage = await (await post(path, draft, wall)).text();
  const review = postedBy(reviewPage);
  const cancel = postedBy(reviewPage, { id: "back-to-series-form" });

  const returned = await post(cancel.path, cancel.fields, wall);

  assert.equal(returned.status, 200);
  assert.equal(returned.headers.get("location"), null);
  assert.equal(returned.headers.get("set-cookie"), null);
  const page = await returned.text();
  assert.match(page, /<h1>Edit entire series<\/h1>/);
  // No refusal is shown: nothing was refused.
  assert.match(page, /<p class="error" role="alert" id="page-error" data-mutation-error hidden><\/p>/);
  const shown = postedBy(page);
  assert.equal(shown.path, path);
  // Every drafted value, as the series form posts it: the end date it was opened with is still in its field.
  assert.deepEqual(Object.fromEntries(draftOf(shown.fields)), Object.fromEntries(draftOf(draft)));
  assert.deepEqual(fieldValues(shown.fields, "weekdays"), ["thursday"]);
  assertPasswordFieldIsEmpty(page);
  assert.ok(!page.includes(password));
  assert.equal(linksOf(page).find(({ name }) => name === "Cancel")?.href, `/wall/events/view?event=${lesson}&month=2027-06&occurrence=2027-06-24`);
  assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, before);

  // A password sent along with it is neither checked nor counted nor shown: six such posts start no refusal period.
  for (const typed of [wrongPassword, wrongPassword, "", "short", wrongPassword, wrongPassword]) {
    const again = await post(cancel.path, withFields(cancel.fields, { password: typed }), wall);
    assert.equal(again.status, 200, `typed ${JSON.stringify(typed)}`);
    const formAgain = await again.text();
    assertPasswordFieldIsEmpty(formAgain);
    if (typed) assert.ok(!withoutCalendarBehind(formAgain).includes(typed));
  }
  // Saved from the form it returned to, the draft is reviewed again, and the review is saved with the password.
  const reviewedAgain = await post(shown.path, withFields(shown.fields, { password }), wall);
  assert.equal(reviewedAgain.status, 428);
  assert.deepEqual(postedBy(await reviewedAgain.text()), review);
  // In a refusal period too, Cancel returns to the form: only the post that would save is refused.
  for (let count = 1; count <= 5; count++) assert.equal((await post(review.path, withFields(review.fields, { password: wrongPassword }), wall)).status, 401);
  assert.equal((await post(review.path, withFields(review.fields, { password }), wall)).status, 429);
  assert.equal((await post(cancel.path, cancel.fields, wall)).status, 200);
  assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, before);
  pass(60_000);
  assert.equal((await post(review.path, withFields(review.fields, { password }), wall)).status, 303);
  assert.equal(lessonRow(directory)?.title, "Cello lesson");
});

test("a series form that is out of date and posted by a script that never heard the answer to an earlier save is answered without saying who changed it, and its page says nothing of a lost answer to the next post (#456)", async (t) => {
  const household = await seriesHousehold(t);
  const { post, wall, openSeriesForm } = household;
  const { path, fields } = await openSeriesForm("2027-06-24");
  const draft = withFields(fields, { title: "Cello lesson", password });
  assert.equal((await post(path, draft, wall)).status, 303);

  const stale = await post(path, withFields(draft, { answerLost: "yes" }), wall);
  assert.equal(stale.status, 409);
  const page = await stale.text();
  // The page's scripts have the words of the event forms in them.
  assert.doesNotMatch(page.replace(/<script[\s\S]*?<\/script>/g, ""), /Another wall display/);
  assert.match(page, /data-mutation-error>This series has changed since you opened this form\. Review the current series before saving your changes\.<\/p>/);
  assert.match(page, /<h2>Current series<\/h2>/);
  assert.deepEqual(fieldValues(postedBy(page).fields, "answerLost"), []);

  // The form that makes a single event repeat names the event.
  const repeat = await household.open(`/wall/events/edit?event=${picnic}&month=2027-05&scope=series`);
  const event = await post(repeat.path, withFields(repeat.fields, { revision: "out-of-date", answerLost: "yes" }), wall);
  assert.equal(event.status, 409);
  assert.match(await event.text(), /data-mutation-error>This event has changed since you opened this form\. Review the current event before saving your changes\.<\/p>/);

  // The save whose answer was lost made the event a series: the next post of the same form is answered about the series.
  const weekly = withFields(repeat.fields, { repeats: "weekly", password });
  assert.equal((await post(repeat.path, weekly, wall)).status, 303);
  const series = await post(repeat.path, withFields(weekly, { answerLost: "yes" }), wall);
  assert.equal(series.status, 409);
  assert.match(await series.text(), /data-mutation-error>This series has changed since you opened this form\. Review the current series before saving your changes\.<\/p>/);
});

test("Cancel on a series review that is out of date returns to the series form with the draft and the current series, as a stale save does, and on one whose series is gone it is answered as missing", async (t) => {
  const household = await lessonWithExceptions(t);
  const { post, wall, pairWall, openSeriesForm, addresses, open, directory } = household;
  const otherWall = await pairWall();
  const { path, fields } = await openSeriesForm("2027-06-24");
  const draft = withFields(fields, { title: "Cello lesson", weekdays: ["thursday"], password });
  const cancel = postedBy(await (await post(path, draft, wall)).text(), { id: "back-to-series-form" });

  await household.cancelOccurrence("2027-06-28", otherWall);
  const stored = { events: storedEvents(directory), exceptions: storedExceptions(directory) };
  const stale = await post(cancel.path, cancel.fields, wall);

  assert.equal(stale.status, 409);
  const page = await stale.text();
  assert.match(page, /<h1>Edit entire series<\/h1>/);
  assert.match(page, /Another wall display changed this series\. Review the current series before saving your changes\./);
  assert.match(page, /<h2>Current series<\/h2>/);
  // After a save on the review whose answer was lost the change may be that save's own (#456).
  const afterLostAnswer = await (await post(cancel.path, withFields(cancel.fields, { answerLost: "yes" }), wall)).text();
  assert.match(afterLostAnswer, /data-mutation-error>This series has changed since you opened this form\. Review the current series before saving your changes\.<\/p>/);
  const shown = postedBy(page);
  assert.deepEqual(draftOf(shown.fields).filter(([name]) => name !== "revision"), draftOf(draft).filter(([name]) => name !== "revision"));
  assert.notDeepEqual(fieldValues(shown.fields, "revision"), fieldValues(fields, "revision"));
  assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, stored);

  const deletion = await open(addresses(lesson, "2027-06-24").seriesDeletion, otherWall);
  assert.equal((await post(deletion.path, withFields(deletion.fields, { password }), otherWall)).status, 303);
  const missing = await post(cancel.path, cancel.fields, wall);
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /<h1>Series no longer available<\/h1>/);
});

test("the review page posted with the correct password typed there stores the edit and removes the listed exceptions; posted with a wrong one it stores nothing, is shown again with its list intact and its password field with no value, and the attempt counts as a failure", async (t) => {
  const { post, wall, openSeriesForm, monthView, pass, directory } = await lessonWithExceptions(t);
  const before = { events: storedEvents(directory), exceptions: storedExceptions(directory) };
  const { path, fields } = await openSeriesForm("2027-06-24");
  const first = await (await post(path, withFields(fields, { title: "Cello lesson", weekdays: ["thursday"], password }), wall)).text();
  const review = postedBy(first);

  // A wrong password on the review page, five times: each is refused as a wrong password.
  for (const attempt of [1, 2, 3, 4, 5]) {
    const refused = await post(review.path, withFields(review.fields, { password: wrongPassword }), wall);
    assert.equal(refused.status, 401, `attempt ${attempt}`);
    const page = await refused.text();
    assert.match(page, /<h1>Review occurrences this edit removes<\/h1>/);
    assert.match(page, wrongPasswordMessage);
    assert.match(page, recitalListed);
    assert.match(page, june21Listed);
    assert.deepEqual(listedDates(page), ["Monday, June 14, 2027", "Monday, June 21, 2027"]);
    assert.deepEqual(postedBy(page), review);
    assertPasswordFieldIsEmpty(page);
    assert.ok(!page.includes(wrongPassword));
    assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, before);
  }
  // They were counted: the fifth started a refusal period, in which the correct password is refused unchecked.
  const during = await post(review.path, withFields(review.fields, { password }), wall);
  assert.equal(during.status, 429);
  assert.match(await during.text(), /Too many wrong passwords were entered at this wall display\./);
  assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, before);
  pass(60_000);

  const saved = await post(review.path, withFields(review.fields, { password }), wall);

  assert.equal(saved.status, 303);
  assert.equal(saved.headers.get("set-cookie"), null);
  assert.deepEqual({ ...lessonRow(directory) }, { ...storedLesson, title: "Cello lesson", recurrence_weekdays: "thursday" });
  // The listed exceptions are gone, and the one whose date is still part of the series is kept.
  assert.deepEqual(storedExceptions(directory).map((row) => [row.original_date, row.cancelled]), [["2027-06-17", 1]]);
  const june = await monthView();
  assert.deepEqual(datesShowing(june, "Cello lesson"), ["2027-06-10", "2027-06-24"]);
  assert.deepEqual(datesShowing(june, "Recital"), []);
});

test("a series edit that needs a review and is first posted with a wrong password is answered with the review step and not with a wrong-password refusal, the password posted first appears nowhere in the review page, and five such first posts followed by the review page posted with the correct password are accepted", async (t) => {
  const { post, wall, openSeriesForm, directory } = await lessonWithExceptions(t);
  const { path, fields } = await openSeriesForm();
  const draft = withFields(fields, { weekdays: ["thursday"] });
  let review: ReturnType<typeof postedBy> | undefined;

  for (const typed of [wrongPassword, "first wrong password typed", "", "short", wrongPassword]) {
    const answered = await post(path, withFields(draft, { password: typed }), wall);
    assert.equal(answered.status, 428, `typed ${JSON.stringify(typed)}`);
    const page = await answered.text();
    assert.match(page, /<h1>Review occurrences this edit removes<\/h1>/);
    assert.doesNotMatch(page, /password is incorrect|Too many wrong passwords/);
    assert.match(page, /<p class="error" role="alert" id="page-error" data-mutation-error hidden><\/p>/);
    if (typed) assert.ok(!withoutCalendarBehind(page).includes(typed), `typed ${JSON.stringify(typed)}`);
    assertPasswordFieldIsEmpty(page);
    review = postedBy(page);
  }
  assert.ok(review);
  // Had any of the five been checked, this post would be refused for too many wrong passwords.
  const saved = await post(review.path, withFields(review.fields, { password }), wall);

  assert.equal(saved.status, 303);
  assert.equal(lessonRow(directory)?.recurrence_weekdays, "thursday");
  assert.deepEqual(storedExceptions(directory).map((row) => row.original_date), ["2027-06-17"]);
});

test("a review page that does not list what the edit now leaves unmatched is answered with the review step again, and nothing is stored", async (t) => {
  const { post, wall, openSeriesForm, directory } = await lessonWithExceptions(t);
  const before = { events: storedEvents(directory), exceptions: storedExceptions(directory) };
  const { path, fields } = await openSeriesForm();
  const draft = withFields(fields, { weekdays: ["thursday"], password });

  for (const reviewed of ["", "2027-06-14", "2027-06-21,2027-06-14", "2027-06-14,2027-06-17,2027-06-21", "all"]) {
    const answered = await post(path, withFields(draft, { reviewed }), wall);
    assert.equal(answered.status, 428, reviewed);
    assert.deepEqual(fieldValues(postedBy(await answered.text()).fields, "reviewed"), ["2027-06-14,2027-06-21"], reviewed);
    assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, before, reviewed);
  }
  // An edit that leaves nothing unmatched is saved whatever it says was reviewed.
  assert.equal((await post(path, withFields(fields, { title: "Cello lesson", reviewed: "2027-06-14", password }), wall)).status, 303);
});

test("a series edit that changes the event type is answered with a review step that lists every changed exception and no cancelled exception, saying of each that its times no longer fit the series, and after it is confirmed the cancelled dates still have no occurrence", async (t) => {
  const household = await lessonWithExceptions(t);
  const { post, wall, openSeriesForm, monthView, directory } = household;
  await household.changeOccurrence("2027-06-24", { title: "Duet", startsAt: "2027-06-24T15:00", endsAt: "2027-06-24T16:00" });
  const { path, fields } = await openSeriesForm("2027-06-28");
  // All day, on the same weekdays from the same date: every date of an exception is still part of the series.
  const draft = withFields(fields, { kind: "all-day", date: "2027-06-10", startsAt: undefined, endsAt: undefined, timezone: undefined, password });

  const answered = await post(path, draft, wall);

  assert.equal(answered.status, 428);
  const page = await answered.text();
  // Both dates are still part of the series: it is their own times that no longer fit it, and the review says so.
  assert.deepEqual(listed(page), [["Monday, June 14, 2027", timesNoLongerFit], ["Thursday, June 24, 2027", timesNoLongerFit]]);
  assert.match(page, /<li><strong>Monday, June 14, 2027<\/strong>: this occurrence's times no longer fit the series\. It was changed to “Recital”, Jun 18, 2027, 6:30\s[–-]\s8:00\sPM \(America\/Chicago\), at Town hall\.<\/li>/);
  assert.match(page, /<li><strong>Thursday, June 24, 2027<\/strong>: this occurrence's times no longer fit the series\. It was changed to “Duet”, Jun 24, 2027, 3:00\s[–-]\s4:00\sPM \(America\/Chicago\)\.<\/li>/);
  assert.doesNotMatch(withoutCalendarBehind(page), /June 17|June 21|It was cancelled|this date is no longer part of the series/);
  assert.equal(lessonRow(directory)?.kind, "timed");
  assert.equal(storedExceptions(directory).length, 4);

  const review = postedBy(page);
  const saved = await post(review.path, withFields(review.fields, { password }), wall);

  assert.equal(saved.status, 303);
  assert.deepEqual({ ...lessonRow(directory) }, { ...storedLesson, kind: "all-day", starts_at: "2027-06-10", ends_at: "2027-06-11", timezone: null });
  assert.deepEqual(storedExceptions(directory).map((row) => [row.original_date, row.cancelled]), [["2027-06-17", 1], ["2027-06-21", 1]]);
  // June 17 and June 21 were cancelled, and still have no occurrence. June 14 and June 24 follow the series again.
  const june = await monthView();
  assert.deepEqual(datesShowing(june, "Piano lesson"), ["2027-06-10", "2027-06-14", "2027-06-24", "2027-06-28"]);
  assert.deepEqual(datesShowing(june, "Recital"), []);
  assert.deepEqual(datesShowing(june, "Duet"), []);
  for (const date of ["2027-06-17", "2027-06-21"]) assert.equal(cardsByDate(june)[date], undefined, date);
});

test("a review says of each exception why it no longer matches: of a changed occurrence whose date is still part of a series that turned between timed and all-day, that its times no longer fit the series, and of one whose date the edit removed, changed or cancelled, that the date is no longer part of the series", async (t) => {
  const household = await lessonWithExceptions(t);
  const { post, wall, openSeriesForm, directory } = household;
  await household.changeOccurrence("2027-06-24", { title: "Duet", startsAt: "2027-06-24T15:00", endsAt: "2027-06-24T16:00" });
  const { path, fields } = await openSeriesForm("2027-06-28");
  const allDay = { kind: "all-day", date: "2027-06-10", startsAt: undefined, endsAt: undefined, timezone: undefined, password };

  // All day, and on Thursdays only: the recital's Monday and the cancelled Monday are no longer dates of the series.
  const thursdays = await (await post(path, withFields(fields, { ...allDay, weekdays: ["thursday"] }), wall)).text();
  assert.deepEqual(listed(thursdays), [
    ["Monday, June 14, 2027", dateGone], ["Monday, June 21, 2027", dateGone], ["Thursday, June 24, 2027", timesNoLongerFit],
  ]);
  assert.match(thursdays, recitalListed);
  assert.match(thursdays, june21Listed);

  // All day, and no longer repeating: no date is part of a series any more, whatever became of the times.
  const once = await (await post(path, withFields(fields, { ...allDay, repeats: "none" }), wall)).text();
  assert.deepEqual(listed(once), [
    ["Monday, June 14, 2027", dateGone], ["Thursday, June 17, 2027", dateGone], ["Monday, June 21, 2027", dateGone], ["Thursday, June 24, 2027", dateGone],
  ]);

  // Back from all-day to timed, the other way round: the series is first made all-day, where an occurrence is changed.
  const review = postedBy(thursdays);
  assert.equal((await post(review.path, withFields(review.fields, { password }), wall)).status, 303);
  assert.equal(lessonRow(directory)?.kind, "all-day");
  const allDayForm = await household.open(household.addresses(lesson, "2027-06-10").occurrenceForm);
  assert.equal((await post(allDayForm.path, withFields(allDayForm.fields, { title: "Open day", date: "2027-06-11" }), wall)).status, 303);
  const again = await openSeriesForm("2027-06-24");
  const timed = await post(again.path, withFields(again.fields, {
    kind: "timed", startsAt: "2027-06-10T16:00", endsAt: "2027-06-10T17:00", timezone: "America/Chicago", password,
  }), wall);
  assert.equal(timed.status, 428);
  const timedReview = await timed.text();
  assert.deepEqual(listed(timedReview), [["Thursday, June 10, 2027", timesNoLongerFit]]);
  assert.match(timedReview, /<li><strong>Thursday, June 10, 2027<\/strong>: this occurrence's times no longer fit the series\. It was changed to “Open day”, June 11, 2027 · All day\.<\/li>/);
});

test("after a series edit that changes the event type of a series whose every exception is a changed occurrence, no recurrence exception is stored", async (t) => {
  const household = await seriesHousehold(t);
  const { post, wall, openSeriesForm, directory } = household;
  await household.changeOccurrence("2027-06-14", recital);
  await household.changeOccurrence("2027-06-24", { title: "Duet" });
  assert.equal(storedExceptions(directory).length, 2);
  const { path, fields } = await openSeriesForm("2027-06-28");
  const first = await post(path, withFields(fields, { kind: "all-day", date: "2027-06-10", password }), wall);
  assert.equal(first.status, 428);
  const review = postedBy(await first.text());

  assert.equal((await post(review.path, withFields(review.fields, { password }), wall)).status, 303);

  assert.deepEqual(storedExceptions(directory), []);
  assert.equal(lessonRow(directory)?.kind, "all-day");
});

test("posting the series form of a series with no exception with Repeats at \"Does not repeat\" and the correct password stores a single event with the series' id and the first occurrence's timing, shown once in the month view with no repeat marker, and no review step is shown", async (t) => {
  const { send, wall, editSeries, monthView, addresses, directory } = await seriesHousehold(t);

  const saved = await editSeries({ repeats: "none" }, password, { date: "2027-06-21" });

  assert.equal(saved.status, 303);
  assert.match(await (await send(saved.headers.get("location") ?? "", wall)).text(), /<p class="receipt" role="status">Event saved\.<\/p>/);
  assert.deepEqual({ ...lessonRow(directory) }, {
    ...storedLesson, recurrence_frequency: null, recurrence_weekdays: null, recurrence_end_date: null, recurrence_count: null,
  });
  assert.equal(storedEvents(directory).length, 2);
  const june = await monthView();
  assert.deepEqual(cardsByDate(june), { "2027-06-10": [{ title: "Piano lesson", repeats: false, starts: "4:00 PM" }] });
  assert.equal((await monthView("2027-07")).includes("Piano lesson"), false);
  // It is a single event again: its details are reached without an occurrence, and offer what a single event's do.
  const details = withoutCalendarBehind(await (await send(addresses(lesson).details, wall)).text());
  assert.deepEqual(linksOf(details).map(({ name }) => name), ["Edit", "Make this repeat", "Delete", "Return to calendar"]);
});

test("setting Repeats to \"Does not repeat\" on the series form of a series that has a changed first occurrence and a cancelled later occurrence is answered with a review step that lists both, and after it is confirmed both exceptions are gone and the single event has the series' id and the first occurrence's original timing, not the replacement's", async (t) => {
  const household = await seriesHousehold(t);
  const { post, wall, monthView, directory } = household;
  await household.changeOccurrence("2027-06-10", { title: "Trial lesson", startsAt: "2027-06-11T17:00", endsAt: "2027-06-11T17:30" });
  await household.cancelOccurrence("2027-06-21");
  const before = { events: storedEvents(directory), exceptions: storedExceptions(directory) };

  const answered = await household.editSeries({ repeats: "none" });

  assert.equal(answered.status, 428);
  const page = await answered.text();
  assert.deepEqual(listedDates(page), ["Thursday, June 10, 2027", "Monday, June 21, 2027"]);
  assert.match(page, /<li><strong>Thursday, June 10, 2027<\/strong>: this date is no longer part of the series\. It was changed to “Trial lesson”, Jun 11, 2027, 5:00\s[–-]\s5:30\sPM \(America\/Chicago\)\.<\/li>/);
  assert.match(page, june21Listed);
  assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, before);

  const review = postedBy(page);
  const saved = await post(review.path, withFields(review.fields, { password }), wall);

  assert.equal(saved.status, 303);
  assert.deepEqual(storedExceptions(directory), []);
  assert.deepEqual({ ...lessonRow(directory) }, {
    ...storedLesson, recurrence_frequency: null, recurrence_weekdays: null, recurrence_end_date: null, recurrence_count: null,
  });
  const june = await monthView();
  assert.deepEqual(cardsByDate(june), { "2027-06-10": [{ title: "Piano lesson", repeats: false, starts: "4:00 PM" }] });
});

test("a changed occurrence keeps its own title after the series' title is edited", async (t) => {
  const household = await seriesHousehold(t);
  await household.changeOccurrence("2027-06-14", recital);

  assert.equal((await household.editSeries({ title: "Cello lesson", location: "Room 4" }, password, { date: "2027-06-21" })).status, 303);

  const june = await household.monthView();
  assert.deepEqual(datesShowing(june, "Recital"), ["2027-06-18"]);
  assert.deepEqual(datesShowing(june, "Cello lesson"), lessonDates.filter((date) => date !== "2027-06-14"));
  assert.deepEqual(datesShowing(june, "Piano lesson"), []);
  const details = await (await household.send(household.addresses(lesson, "2027-06-14").details, household.wall)).text();
  assert.match(details, /<h1>Recital<\/h1>/);
  assert.match(details, /<p>Location: Town hall<\/p>/);
});

test("deleting a series with the correct password removes the series and its exceptions, the month view shows none of its occurrences, and a repeat of the original create request does not bring the event back; with a wrong password nothing is removed", async (t) => {
  const household = await lessonWithExceptions(t);
  const { send, post, wall, addresses, open, monthView, directory } = household;
  // Another series with an exception of its own, which stays.
  const club = "77777777-7777-4777-8777-777777777772";
  const clubRequest = {
    requestId: club, title: "Chess club", kind: "all-day", month: "2027-06", date: "2027-06-08", location: "", notes: "", repeats: "weekly", ends: "never",
  };
  assert.equal((await post("/wall/events", clubRequest, wall)).status, 303);
  const clubCancellation = await open(addresses(club, "2027-06-15").occurrenceCancellation);
  assert.equal((await post(clubCancellation.path, clubCancellation.fields, wall)).status, 303);
  const before = { events: storedEvents(directory), exceptions: storedExceptions(directory) };
  assert.equal(before.exceptions.length, 4);
  const { path, fields } = await open(addresses(lesson, "2027-06-24").seriesDeletion);

  for (const typed of [wrongPassword, "", undefined]) {
    const refused = await post(path, withFields(fields, { password: typed }), wall);
    assert.equal(refused.status, 401, `typed ${JSON.stringify(typed)}`);
    const page = await refused.text();
    assert.match(page, /<h1>Delete entire series<\/h1>/);
    assert.match(page, wrongPasswordMessage);
    assert.match(page, /<h2>Piano lesson<\/h2>/);
    assertPasswordFieldIsEmpty(page);
    assert.deepEqual(postedBy(page), { path, fields });
    assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, before);
  }

  const deleted = await post(path, withFields(fields, { password }), wall);

  assert.equal(deleted.status, 303);
  assert.equal(deleted.headers.get("set-cookie"), null);
  const june = await (await send(deleted.headers.get("location") ?? "", wall)).text();
  assert.match(june, /<p class="receipt" role="status">Series deleted\.<\/p>/);
  assert.deepEqual(storedEvents(directory).map(({ title }) => title), ["Chess club", "Family picnic"]);
  // No recurrence exception of the deleted series remains, and the other series keeps its own.
  assert.deepEqual(storedExceptions(directory).map((row) => [row.series_id, row.original_date]), [[club, "2027-06-15"]]);
  for (const month of ["2027-06", "2027-07"]) {
    const page = await monthView(month);
    assert.deepEqual(datesShowing(page, "Piano lesson"), [], month);
    assert.deepEqual(datesShowing(page, "Recital"), [], month);
  }
  assert.equal((await send(addresses(lesson, "2027-06-24").details, wall)).status, 404);
  // The create request that made the series, sent again: the deleted event stays deleted.
  const again = await post("/wall/events", Object.entries({
    requestId: lesson, title: "Piano lesson", kind: "timed", month: "2027-06", timezone: "America/Chicago",
    startsAt: "2027-06-10T16:00", endsAt: "2027-06-10T17:00", location: "", notes: "Bring the blue book",
    repeats: "weekly", weekdays: "monday", ends: "on-date", endDate: "2027-06-30",
  }), wall);
  assert.equal(again.status, 409);
  assert.deepEqual(storedEvents(directory).map(({ title }) => title), ["Chess club", "Family picnic"]);
  assert.deepEqual(datesShowing(await monthView(), "Piano lesson"), []);
});

test("a series form opened before another wall display changed one occurrence is refused as stale when posted: the reply shows the draft and the current state, and nothing is stored", async (t) => {
  const household = await seriesHousehold(t);
  const { post, wall, pairWall, openSeriesForm, addresses, open, directory } = household;
  const otherWall = await pairWall();
  const { path, fields } = await openSeriesForm("2027-06-14");
  const deletion = await open(addresses(lesson, "2027-06-14").seriesDeletion);
  const draft = withFields(fields, { title: "My stale draft", startsAt: "2027-06-10T10:15", endsAt: "2027-06-10T11:45", location: "Library", weekdays: ["thursday", "friday"], password });

  await household.changeOccurrence("2027-06-21", recital, otherWall);
  const stored = { events: storedEvents(directory), exceptions: storedExceptions(directory) };
  const refused = await post(path, draft, wall);

  assert.equal(refused.status, 409);
  const page = await refused.text();
  assert.match(page, /<h1>Edit entire series<\/h1>/);
  assert.match(page, /<p class="error" role="alert" id="page-error" data-mutation-error>Another wall display changed this series\. Review the current series before saving your changes\.<\/p>/);
  // The draft as typed, with an empty password field.
  const shown = postedBy(page);
  assert.deepEqual(draftOf(shown.fields).filter(([name]) => name !== "revision"), draftOf(draft).filter(([name]) => name !== "revision"));
  assertPasswordFieldIsEmpty(page);
  assert.ok(!page.includes(password));
  // The current state: the series as it is now, and its revision now.
  assert.match(page, /<div data-reviewed-event>\s*<h2>Current series<\/h2>\s*<p><strong>Piano lesson<\/strong><\/p>\s*<p>Native calendar<\/p>\s*<p>First occurrence: Jun 10, 2027, 4:00\s[–-]\s5:00\sPM \(America\/Chicago\)<\/p>\s*<p>Every week on Monday and Thursday, until June 30, 2027<\/p>/);
  assert.notDeepEqual(fieldValues(shown.fields, "revision"), fieldValues(fields, "revision"));
  assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, stored);

  // A deletion confirmed on the old revision is refused the same way, with the correct password.
  const staleDeletion = await post(deletion.path, withFields(deletion.fields, { password }), wall);
  assert.equal(staleDeletion.status, 409);
  const reviewed = await staleDeletion.text();
  assert.match(reviewed, /<p class="error" role="alert" id="page-error" data-mutation-error>Another wall display changed this series\. Review the current series before confirming deletion\.<\/p>/);
  assert.deepEqual(fieldValues(postedBy(reviewed).fields, "revision"), fieldValues(shown.fields, "revision"));
  assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, stored);

  // The reviewed draft, posted at the series' revision now, is then stored. Monday June 21's exception loses its date.
  const review = await post(shown.path, withFields(shown.fields, { password }), wall);
  assert.equal(review.status, 428);
  const confirmed = postedBy(await review.text());
  assert.equal((await post(confirmed.path, withFields(confirmed.fields, { password }), wall)).status, 303);
  assert.equal(lessonRow(directory)?.title, "My stale draft");
  assert.deepEqual(storedExceptions(directory), []);
});

test("a series form, the review of its edit and a series deletion confirmation, each opened from an occurrence that another wall display then cancelled, are refused as stale when posted and not as missing: each reply shows the draft or the confirmation with the current state, nothing is stored, and the pages open again at the same address", async (t) => {
  const household = await seriesHousehold(t);
  const { send, post, wall, pairWall, openSeriesForm, addresses, open, directory } = household;
  const otherWall = await pairWall();
  await household.cancelOccurrence("2027-06-21");
  // All three are opened from the occurrence of June 14.
  const { path, fields } = await openSeriesForm("2027-06-14");
  const deletion = await open(addresses(lesson, "2027-06-14").seriesDeletion);
  const draft = withFields(fields, { title: "My stale draft", location: "Library", weekdays: ["thursday"], password });
  const reviewing = await post(path, draft, wall);
  assert.equal(reviewing.status, 428);
  const review = postedBy(await reviewing.text());
  assert.deepEqual(fieldValues(review.fields, "reviewed"), ["2027-06-21"]);

  // Another wall display cancels that very occurrence.
  await household.cancelOccurrence("2027-06-14", otherWall);
  assert.equal((await send(addresses(lesson, "2027-06-14").details, wall)).status, 404);
  const stored = { events: storedEvents(directory), exceptions: storedExceptions(directory) };
  const staleMessage = /<p class="error" role="alert" id="page-error" data-mutation-error>Another wall display changed this series\. Review the current series before saving your changes\.<\/p>/;
  const currentSeries = /<div data-reviewed-event>\s*<h2>Current series<\/h2>\s*<p><strong>Piano lesson<\/strong><\/p>\s*<p>Native calendar<\/p>\s*<p>First occurrence: Jun 10, 2027, 4:00\s[–-]\s5:00\sPM \(America\/Chicago\)<\/p>\s*<p>Every week on Monday and Thursday, until June 30, 2027<\/p>/;

  let shown: ReturnType<typeof postedBy> | undefined;
  for (const [about, posted] of [["the series form", draft], ["the review", withFields(review.fields, { password })]] as const) {
    const refused = await post(path, posted, wall);
    assert.equal(refused.status, 409, about);
    const page = await refused.text();
    assert.match(page, /<h1>Edit entire series<\/h1>/, about);
    assert.match(page, staleMessage, about);
    assert.match(page, currentSeries, about);
    // The draft as typed, at the same address, with the series' revision now and an empty password field.
    shown = postedBy(page);
    assert.equal(shown.path, path, about);
    assert.deepEqual(draftOf(shown.fields).filter(([name]) => name !== "revision"), draftOf(draft).filter(([name]) => name !== "revision"), about);
    assert.notDeepEqual(fieldValues(shown.fields, "revision"), fieldValues(fields, "revision"), about);
    assertPasswordFieldIsEmpty(page);
    assert.ok(!page.includes(password), about);
    assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, stored, about);
  }
  assert.ok(shown);

  const staleDeletion = await post(deletion.path, withFields(deletion.fields, { password }), wall);
  assert.equal(staleDeletion.status, 409);
  const confirmation = await staleDeletion.text();
  assert.match(confirmation, /<h1>Delete entire series<\/h1>/);
  assert.match(confirmation, /<p class="error" role="alert" id="page-error" data-mutation-error>Another wall display changed this series\. Review the current series before confirming deletion\.<\/p>/);
  assert.match(confirmation, /<h2>Piano lesson<\/h2>/);
  assert.equal(postedBy(confirmation).path, deletion.path);
  assert.deepEqual(fieldValues(postedBy(confirmation).fields, "revision"), fieldValues(shown.fields, "revision"));
  assertPasswordFieldIsEmpty(confirmation);
  assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, stored);

  // Both pages open again from the cancelled occurrence, and from a date the series has no occurrence on.
  for (const date of ["2027-06-14", "2027-06-15"]) {
    assert.match((await open(addresses(lesson, date).seriesForm)).page, /<h1>Edit entire series<\/h1>/, date);
    assert.match((await open(addresses(lesson, date).seriesDeletion)).page, /<h1>Delete entire series<\/h1>/, date);
  }
  // The reviewed draft, posted at the series' revision now, is reviewed and stored: both cancelled Mondays are unmatched.
  const again = await post(shown.path, withFields(shown.fields, { password }), wall);
  assert.equal(again.status, 428);
  const confirmed = postedBy(await again.text());
  assert.deepEqual(fieldValues(confirmed.fields, "reviewed"), ["2027-06-14,2027-06-21"]);
  assert.equal((await post(confirmed.path, withFields(confirmed.fields, { password }), wall)).status, 303);
  assert.equal(lessonRow(directory)?.title, "My stale draft");
  assert.deepEqual(storedExceptions(directory), []);
});

function cancelOf(page: string) {
  return linksOf(page).find(({ name }) => name === "Cancel")?.href;
}

test("Cancel on a series form and on a series deletion confirmation leads back to the occurrence the page was opened from while that occurrence occurs, moved or not, and to the month view that contains its date when it was cancelled or its date is no longer part of the series", async (t) => {
  const household = await seriesHousehold(t);
  const { send, wall, addresses, open } = household;
  await household.changeOccurrence("2027-06-14", recital);
  await household.cancelOccurrence("2027-06-21");
  const pages = (date: string, month?: string) => [addresses(lesson, date, month).seriesForm, addresses(lesson, date, month).seriesDeletion];

  // June 10 follows the series and June 14 was moved to June 18: each still occurs, and its details are there.
  for (const date of ["2027-06-10", "2027-06-14"]) {
    for (const path of pages(date)) {
      const back = cancelOf((await open(path)).page);
      assert.equal(back, addresses(lesson, date).details, path);
      assert.equal((await send(back ?? "", wall)).status, 200, path);
    }
  }
  // June 21 was cancelled, and the series has no occurrence on June 15 or on July 1, after its end: Cancel leads to
  // the month that contains the date, whatever month the page was reached from, and not to a page that is missing.
  for (const [date, reachedFrom, month] of [
    ["2027-06-21", "2027-06", "2027-06"], ["2027-06-15", "2027-06", "2027-06"], ["2027-06-21", "2027-07", "2027-06"], ["2027-07-01", "2027-06", "2027-07"],
  ]) {
    assert.equal((await send(addresses(lesson, date, reachedFrom).details, wall)).status, 404, date);
    for (const path of pages(date, reachedFrom)) {
      const back = cancelOf((await open(path)).page);
      assert.equal(back, `/wall/calendar?month=${month}`, path);
      const calendar = await send(back ?? "", wall);
      assert.equal(calendar.status, 200, path);
      assert.match(await calendar.text(), new RegExp(`data-paired-calendar="${month}"`), path);
    }
  }
  // A single event that is to repeat has no occurrence to go back to: Cancel leads to the event.
  assert.equal(cancelOf((await open(addresses(picnic, undefined, "2027-05").seriesForm)).page), addresses(picnic, undefined, "2027-05").details);
});

test("Cancel on a series page that is shown again leads where the occurrence it was opened from is now: to the month view once that occurrence was cancelled, whether the page is shown again as out of date, when it was posted or while its password was being checked, or after a wrong password", async (t) => {
  const household = await seriesHousehold(t);
  const { post, wall, pairWall, addresses, open, openSeriesForm } = household;
  const otherWall = await pairWall();
  const june = "/wall/calendar?month=2027-06";
  const staleSeries = /Another wall display changed this series\./;
  const form = await openSeriesForm("2027-06-14");
  const deletion = await open(addresses(lesson, "2027-06-14").seriesDeletion);
  assert.equal(cancelOf(form.page), addresses(lesson, "2027-06-14").details);
  const cancellation = await open(addresses(lesson, "2027-06-14").occurrenceCancellation, otherWall);

  // The other wall display cancels the occurrence while this one's password is being checked: the series edit and
  // the series deletion each pass the check of their revision, and are found out of date when they would be stored.
  const [edit, cancelled] = await Promise.all([
    post(form.path, withFields(form.fields, { title: "Cello lesson", password }), wall), post(cancellation.path, cancellation.fields, otherWall),
  ]);
  assert.equal(cancelled.status, 303);
  assert.equal(edit.status, 409);
  const editAgain = await edit.text();
  assert.match(editAgain, staleSeries);
  assert.equal(cancelOf(editAgain), june);

  // Posted at the old revision, each is out of date at once.
  for (const [about, posted] of [
    ["the series form", post(form.path, withFields(form.fields, { title: "Cello lesson", password }), wall)],
    ["the series deletion confirmation", post(deletion.path, withFields(deletion.fields, { password }), wall)],
  ] as const) {
    const refused = await posted;
    assert.equal(refused.status, 409, about);
    const page = await refused.text();
    assert.match(page, staleSeries, about);
    assert.equal(cancelOf(page), june, about);
  }

  // At the revision the series has now, with a wrong password: shown again, and Cancel still leads to the month view.
  const current = postedBy(editAgain);
  const wrong = await post(current.path, withFields(current.fields, { password: wrongPassword }), wall);
  assert.equal(wrong.status, 401);
  assert.equal(cancelOf(await wrong.text()), june);
  const currentDeletion = await open(addresses(lesson, "2027-06-14").seriesDeletion);
  assert.equal(cancelOf(currentDeletion.page), june);
  const wrongDeletion = await post(currentDeletion.path, withFields(currentDeletion.fields, { password: wrongPassword }), wall);
  assert.equal(wrongDeletion.status, 401);
  assert.equal(cancelOf(await wrongDeletion.text()), june);

  // A deletion confirmation opened from June 24, whose occurrence the other wall display cancels during the check.
  const later = await open(addresses(lesson, "2027-06-24").seriesDeletion);
  assert.equal(cancelOf(later.page), addresses(lesson, "2027-06-24").details);
  const laterCancellation = await open(addresses(lesson, "2027-06-24").occurrenceCancellation, otherWall);
  const [deleting, cancelledLater] = await Promise.all([
    post(later.path, withFields(later.fields, { password }), wall), post(laterCancellation.path, laterCancellation.fields, otherWall),
  ]);
  assert.equal(cancelledLater.status, 303);
  assert.equal(deleting.status, 409);
  assert.equal(cancelOf(await deleting.text()), june);
});

test("Cancel on the series form that a \"Make this repeat\" form is shown again as, once the event became a series, leads to the series' first occurrence, and to the month view that contains its date when that occurrence was cancelled", async (t) => {
  const household = await seriesHousehold(t);
  const { post, wall, pairWall, addresses, open } = household;
  const otherWall = await pairWall();
  const first = await open(addresses(picnic, undefined, "2027-05").seriesForm);
  const second = await open(addresses(picnic, undefined, "2027-05").seriesForm);
  assert.equal((await post(first.path, withFields(first.fields, { repeats: "yearly", password }), otherWall)).status, 303);

  const stale = await post(first.path, withFields(first.fields, { repeats: "monthly", password }), wall);
  assert.equal(stale.status, 409);
  assert.equal(cancelOf(await stale.text()), addresses(picnic, "2027-05-14", "2027-05").details);

  const cancellation = await open(addresses(picnic, "2027-05-14", "2027-05").occurrenceCancellation, otherWall);
  assert.equal((await post(cancellation.path, cancellation.fields, otherWall)).status, 303);
  const staleAgain = await post(second.path, withFields(second.fields, { repeats: "monthly", password }), wall);
  assert.equal(staleAgain.status, 409);
  assert.equal(cancelOf(await staleAgain.text()), "/wall/calendar?month=2027-05");
});

test("a \"Make this repeat\" form opened before another wall display made the event a series is refused as stale when posted and not as missing: the reply shows the draft and the current series, nothing is stored, and the reviewed draft is then saved", async (t) => {
  const household = await seriesHousehold(t);
  const { send, post, wall, pairWall, addresses, open, directory } = household;
  const otherWall = await pairWall();
  const makeRepeat = await open(addresses(picnic, undefined, "2027-05").seriesForm);
  const draft = withFields(makeRepeat.fields, { title: "Family picnic, every month", repeats: "monthly", notes: "Bring two blankets", password });

  const elsewhere = await open(addresses(picnic, undefined, "2027-05").seriesForm, otherWall);
  assert.equal((await post(elsewhere.path, withFields(elsewhere.fields, { repeats: "yearly", password }), otherWall)).status, 303);
  const stored = storedEvents(directory);
  const refused = await post(makeRepeat.path, draft, wall);

  assert.equal(refused.status, 409);
  const page = await refused.text();
  assert.match(page, /<h1>Edit entire series<\/h1>/);
  assert.match(page, /<p class="error" role="alert" id="page-error" data-mutation-error>Another wall display changed this series\. Review the current series before saving your changes\.<\/p>/);
  assert.match(page, /<div data-reviewed-event>\s*<h2>Current series<\/h2>\s*<p><strong>Family picnic<\/strong><\/p>\s*<p>Native calendar<\/p>\s*<p>First occurrence: May 14, 2027 · All day<\/p>\s*<p>Every year on May 14<\/p>/);
  const shown = postedBy(page);
  const withoutAddress = (fields: Fields) => draftOf(fields).filter(([name]) => name !== "revision" && name !== "occurrence");
  assert.deepEqual(withoutAddress(shown.fields), withoutAddress(draft));
  assertPasswordFieldIsEmpty(page);
  assert.ok(!page.includes(password));
  assert.deepEqual(storedEvents(directory), stored);
  // The form is now the series form, reached from the series' first occurrence.
  assert.equal(shown.path, addresses(picnic, "2027-05-14", "2027-05").seriesForm);
  assert.deepEqual(fieldValues(shown.fields, "occurrence"), ["2027-05-14"]);
  // A link to the series without an occurrence stays missing, and so does a post at the series' revision now.
  assert.equal((await send(makeRepeat.path, wall)).status, 404);
  const unaddressed = await post(makeRepeat.path, withFields(shown.fields, { occurrence: undefined, password }), wall);
  assert.equal(unaddressed.status, 404);
  assert.match(await unaddressed.text(), /<h1>Series no longer available<\/h1>/);
  assert.deepEqual(storedEvents(directory), stored);

  assert.equal((await post(shown.path, withFields(shown.fields, { password }), wall)).status, 303);
  assert.equal(storedEvents(directory).find(({ id }) => id === picnic)?.recurrence_frequency, "monthly");
  assert.equal(storedEvents(directory).find(({ id }) => id === picnic)?.title, "Family picnic, every month");
});

test("a snapshot request from an open series page is answered changed, not missing, after the occurrence in its address was cancelled, current at the series' revision now, and missing only when its address names no date or the series no longer exists; from a \"Make this repeat\" form it is answered changed once the event is a series", async (t) => {
  const household = await seriesHousehold(t);
  const { send, post, wall, addresses, open } = household;
  const ask = async (query: string, id = lesson, month = "2027-06") =>
    JSON.parse(await (await send(`/wall/snapshot?event=${id}&month=${month}${query}`, wall)).text()).eventState;
  const revisionOf = async (path: string) => fieldValues((await open(path)).fields, "revision")[0];
  const opened = await revisionOf(addresses(lesson, "2027-06-14").seriesForm);
  const picnicForm = await open(addresses(picnic, undefined, "2027-05").seriesForm);
  const picnicOpened = fieldValues(picnicForm.fields, "revision")[0];
  assert.equal(await ask(`&occurrence=2027-06-14&revision=${opened}&scope=series`), "current");
  assert.equal(await ask(`&revision=${picnicOpened}&scope=series`, picnic, "2027-05"), "current");

  await household.cancelOccurrence("2027-06-14");
  const now = await revisionOf(addresses(lesson, "2027-06-24").seriesForm);

  assert.equal(await ask(`&occurrence=2027-06-14&revision=${opened}&scope=series`), "changed");
  assert.equal(await ask(`&occurrence=2027-06-14&revision=${now}&scope=series`), "current");
  // A date the series has no occurrence on is no different: the page is about the series.
  assert.equal(await ask(`&occurrence=2027-06-15&revision=${now}&scope=series`), "current");
  // An occurrence page of the cancelled occurrence is told it is missing, as before.
  assert.equal(await ask(`&occurrence=2027-06-14&revision=${opened}`), "missing");
  assert.equal(await ask(`&occurrence=2027-06-14&revision=${opened}&scope=occurrence`), "missing");
  // No date, or what is not one, names no page about the series.
  for (const occurrence of ["&occurrence=", "&occurrence=2027-6-14", "&occurrence=2027-02-30", "&occurrence=tomorrow", ""]) {
    assert.equal(await ask(`${occurrence}&revision=${now}&scope=series`), "missing", occurrence);
  }
  for (const occurrence of ["&occurrence=", "&occurrence=2027-6-14"]) assert.equal(await ask(`${occurrence}&revision=${opened}&scope=series`), "missing", occurrence);

  // The picnic becomes a series: the form that was opened to make it repeat is out of date, not without its event.
  assert.equal((await post(picnicForm.path, withFields(picnicForm.fields, { repeats: "yearly", password }), wall)).status, 303);
  assert.equal(await ask(`&revision=${picnicOpened}&scope=series`, picnic, "2027-05"), "changed");
  assert.equal(await ask(`&revision=${picnicOpened}`, picnic, "2027-05"), "missing");

  const deletion = await open(addresses(lesson, "2027-06-24").seriesDeletion);
  assert.equal((await post(deletion.path, withFields(deletion.fields, { password }), wall)).status, 303);
  assert.equal(await ask(`&occurrence=2027-06-14&revision=${now}&scope=series`), "missing");
});

test("a snapshot request from an open occurrence page is answered changed after a series edit, and missing when the edit removed that occurrence's exception as unmatched or the series was deleted, with the keys and version the reply had", async (t) => {
  const household = await lessonWithExceptions(t);
  const { send, post, wall, addresses, open } = household;
  const keys = ["version", "title", "month", "calendarHtml", "refreshedAt", "expiresAt", "householdTimezone", "canEdit", "revision", "appearance", "idleSettings", "eventState", "perimeterHtml"];
  const revisionNow = async () => (await household.openSeriesForm("2027-06-24")).fields.find(([name]) => name === "revision")?.[1] ?? "";
  const ask = async (date: string, revision: string) =>
    JSON.parse(await (await send(`/wall/snapshot?event=${lesson}&month=2027-06&occurrence=${date}&revision=${revision}`, wall)).text());
  const opened = await revisionNow();
  const replies = [await ask("2027-06-14", opened), await ask("2027-06-24", opened)];

  // A series edit that keeps every exception: the title only.
  assert.equal((await household.editSeries({ title: "Cello lesson" }, password, { date: "2027-06-24" })).status, 303);
  replies.push(await ask("2027-06-14", opened), await ask("2027-06-24", opened));
  const renamed = await revisionNow();
  replies.push(await ask("2027-06-14", renamed));
  // A series edit that removes Monday: the changed occurrence of June 14 is unmatched, and removed on confirmation.
  const review = postedBy(await (await household.editSeries({ weekdays: ["thursday"] }, password, { date: "2027-06-24" })).text());
  assert.equal((await post(review.path, withFields(review.fields, { password }), wall)).status, 303);
  replies.push(await ask("2027-06-14", renamed), await ask("2027-06-24", renamed), await ask("2027-06-24", await revisionNow()));
  // The series is deleted.
  const deletion = await open(addresses(lesson, "2027-06-24").seriesDeletion);
  assert.equal((await post(deletion.path, withFields(deletion.fields, { password }), wall)).status, 303);
  replies.push(await ask("2027-06-24", renamed), await ask("2027-06-14", opened));

  assert.deepEqual(replies.map((reply) => reply.eventState),
    ["current", "current", "changed", "changed", "current", "missing", "changed", "current", "missing", "missing"]);
  for (const reply of replies) {
    assert.deepEqual(Object.keys(reply), keys);
    assert.equal(reply.version, 1);
    assert.ok(!JSON.stringify(reply).includes(password));
  }
});

test("the password does not appear in the snapshot reply or anywhere in a page returned after a post: after a wrong password, an invalid edit, a review, a refusal for too many wrong passwords, a stale form and a deletion", async (t) => {
  const household = await lessonWithExceptions(t);
  const { send, post, wall, addresses, open, openSeriesForm, directory } = household;
  // Passwords that are not words of any page.
  const typed = ["zebra-quartz-lantern-91", "copper-anchor-meadow-52", "velvet-harbor-signal-37", "x9!"];
  const returned: string[] = [];
  const collect = async (response: Response, status: number, label: string) => {
    assert.equal(response.status, status, label);
    returned.push(await response.text());
    return returned.at(-1) ?? "";
  };
  const { path, fields } = await openSeriesForm();
  const deletion = await open(addresses(lesson, "2027-06-14").seriesDeletion);

  await collect(await post(path, withFields(fields, { title: "Cello lesson", password: typed[0] }), wall), 401, "a wrong password");
  await collect(await post(path, withFields(fields, { title: "", password: typed[1] }), wall), 400, "an invalid edit");
  await collect(await post(path, withFields(fields, { title: "", password }), wall), 400, "an invalid edit with the correct password");
  const review = postedBy(await collect(await post(path, withFields(fields, { weekdays: ["thursday"], password: typed[2] }), wall), 428, "a review"));
  await collect(await post(path, withFields(fields, { weekdays: ["thursday"], password }), wall), 428, "a review with the correct password");
  await collect(await post(review.path, withFields(review.fields, { password: typed[1] }), wall), 401, "a wrong password on the review page");
  await collect(await post(deletion.path, withFields(deletion.fields, { password: typed[2] }), wall), 401, "a wrong password on the deletion");
  await collect(await post(path, withFields(fields, { revision: "out-of-date", password }), wall), 409, "a stale form");
  await collect(await post(deletion.path, withFields(deletion.fields, { revision: "out-of-date", password }), wall), 409, "a stale deletion");
  await collect(await post(path, withFields(fields, { title: "Cello lesson", password: typed[3] }), wall), 401, "a password of the wrong length");
  await collect(await post(path, withFields(fields, { title: "Cello lesson", password: typed[0] }), wall), 401, "the fifth wrong password");
  // The display is now in a refusal period.
  await collect(await post(path, withFields(fields, { title: "Cello lesson", password }), wall), 429, "a refused edit");
  await collect(await post(review.path, withFields(review.fields, { password }), wall), 429, "a refused review");
  await collect(await post(deletion.path, withFields(deletion.fields, { password }), wall), 429, "a refused deletion");
  returned.push(await (await send(`/wall/snapshot?event=${lesson}&month=2027-06&occurrence=2027-06-14&revision=${fieldValues(fields, "revision")[0]}`, wall)).text());
  returned.push(await (await send("/wall/snapshot?month=2027-06", wall)).text());
  returned.push(await household.monthView());
  household.pass(60_000);
  const saved = await post(path, withFields(fields, { title: "Cello lesson", password }), wall);
  assert.equal(saved.status, 303);
  returned.push(await (await send(saved.headers.get("location") ?? "", wall)).text(), saved.headers.get("location") ?? "");

  assert.equal(returned.length, 19);
  for (const [index, page] of returned.entries()) {
    for (const secret of [password, ...typed]) assert.ok(!page.includes(secret), `reply ${index} carries a password`);
    assert.doesNotMatch(page, /name="password"[^>]*\svalue=/, `reply ${index}`);
  }
  // Nor is it stored with the household's calendar.
  assert.ok(!JSON.stringify([storedEvents(directory), storedExceptions(directory)]).includes(password));
});

test("a request about an entire series is answered as missing when its address names no occurrence date, or names what is not a date, and a missing page names what was asked about: the series, the occurrence, or the event", async (t) => {
  const household = await lessonWithExceptions(t);
  const { send, post, wall, addresses, open, directory } = household;
  const before = { events: storedEvents(directory), exceptions: storedExceptions(directory) };
  const { fields } = await household.openSeriesForm("2027-06-24");

  // No date at all, an empty one, and four that are not calendar dates.
  for (const date of [undefined, "", "2027-6-14", "2027-02-30", "2027-06-14T16:00", "tomorrow"]) {
    for (const path of [addresses(lesson, date).seriesForm, addresses(lesson, date).seriesDeletion]) {
      const opened = await send(path, wall);
      assert.equal(opened.status, 404, path);
      assert.match(await opened.text(), /<h1>Series no longer available<\/h1>/, path);
      const posted = await post(path, withFields(fields, { title: "Changed", occurrence: date, password }), wall);
      assert.equal(posted.status, 404, path);
      assert.match(await posted.text(), /<h1>Series no longer available<\/h1>/, path);
    }
  }
  // June 15 is no date of the series, and June 21 was cancelled: neither has an occurrence to show or to change.
  for (const date of ["2027-06-15", "2027-06-21"]) {
    for (const path of [addresses(lesson, date).details, addresses(lesson, date).occurrenceForm, addresses(lesson, date).occurrenceCancellation]) {
      const opened = await send(path, wall);
      assert.equal(opened.status, 404, path);
      assert.match(await opened.text(), /<h1>Occurrence no longer available<\/h1>/, path);
    }
  }
  assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, before);
  const missing = "00000000-0000-4000-8000-000000000000";
  for (const [path, title] of [
    [addresses(missing, undefined).details, "Event"], [`/wall/events/edit?event=${missing}&month=2027-06`, "Event"],
    [`/wall/events/delete?event=${missing}&month=2027-06`, "Event"], [addresses(lesson, undefined).details, "Event"],
    [addresses(missing, "2027-06-14").details, "Occurrence"], [addresses(missing, "2027-06-14").seriesForm, "Series"],
  ]) {
    const opened = await send(path, wall);
    assert.equal(opened.status, 404, path);
    assert.match(await opened.text(), new RegExp(`<h1>${title} no longer available</h1>`), path);
  }
  // The series deleted while its form and its confirmation are open elsewhere: each post is answered as missing.
  const form = await household.openSeriesForm("2027-06-24");
  const deletion = await open(addresses(lesson, "2027-06-24").seriesDeletion);
  assert.equal((await post(deletion.path, withFields(deletion.fields, { password }), wall)).status, 303);
  for (const { path, fields: late } of [form, deletion]) {
    const posted = await post(path, withFields(late, { password }), wall);
    assert.equal(posted.status, 404);
    assert.match(await posted.text(), /<h1>Series no longer available<\/h1>/);
  }
});

test("a wall display whose calendar is no longer wall-editable is refused when it posts a series edit or a series deletion with the correct password, and nothing is stored", async (t) => {
  const household = await lessonWithExceptions(t);
  const { post, wall, addresses, open, setAccess, directory } = household;
  const form = await household.openSeriesForm("2027-06-24");
  const deletion = await open(addresses(lesson, "2027-06-24").seriesDeletion);
  const before = { events: storedEvents(directory), exceptions: storedExceptions(directory) };

  for (const [visibility, editing, status] of [["public", false, 403], ["busy-only", true, 403], ["hidden", true, 403]] as const) {
    await setAccess(visibility, editing);
    for (const { path, fields } of [form, deletion]) {
      const refused = await post(path, withFields(fields, { title: "Changed", password }), wall);
      assert.equal(refused.status, status, `${visibility} ${path}`);
      assert.equal(refused.headers.get("location"), null);
    }
    assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, before, visibility);
  }
  // An unpaired browser is refused too.
  const unpaired = await household.app.handle(new Request(origin + form.path, {
    method: "POST", headers: { Origin: origin }, body: new URLSearchParams(withFields(form.fields, { password })),
  }));
  assert.equal(unpaired.status, 403);
  assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, before);
});

test("a series form posted with untouched start and end keeps its first occurrence's own instants where the clocks go back and show an hour twice", async (t) => {
  const { post, wall, open, directory } = await seriesHousehold(t);
  // The clocks in America/Chicago go back at 2:00 AM on November 7, 2027. This series' first occurrence runs from
  // the first 1:30 AM to the second 1:15 AM: 45 minutes, which its form shows as Start 01:30 and End 01:15.
  const watch = "77777777-7777-4777-8777-777777777776";
  assert.equal((await post("/wall/events", {
    requestId: watch, title: "Night watch", kind: "timed", month: "2027-11", timezone: "America/Chicago",
    startsAt: "2027-11-06T01:30", endsAt: "2027-11-06T02:15", location: "", notes: "", repeats: "none",
  }, wall)).status, 303);
  const database = new DatabaseSync(join(directory, "household.sqlite3"));
  database.prepare("UPDATE native_calendar_events SET starts_at = '2027-11-07T06:30:00.000Z', ends_at = '2027-11-07T07:15:00.000Z' WHERE id = ?").run(watch);
  database.close();
  const { path, fields } = await open(`/wall/events/edit?event=${watch}&month=2027-11&scope=series`);
  assert.deepEqual([fieldValues(fields, "startsAt"), fieldValues(fields, "endsAt")], [["2027-11-07T01:30"], ["2027-11-07T01:15"]]);

  const saved = await post(path, withFields(fields, { title: "Night watch, weekly", repeats: "weekly", password }), wall);

  assert.equal(saved.status, 303);
  assert.deepEqual({ ...storedEvents(directory).find(({ id }) => id === watch) }, {
    id: watch, kind: "timed", starts_at: "2027-11-07T06:30:00.000Z", ends_at: "2027-11-07T07:15:00.000Z", title: "Night watch, weekly", notes: "",
    location: "", timezone: "America/Chicago", recurrence_frequency: "weekly", recurrence_weekdays: "sunday", recurrence_end_date: null, recurrence_count: null,
  });
});

test("a start that the clocks skip is refused on the occurrence form in words that name the series' event timezone and do not speak of a selected timezone, which that form has no control for, and on the series form in words that speak of the selected timezone", async (t) => {
  const { post, wall, open, addresses, openSeriesForm, directory } = await seriesHousehold(t);
  // The clocks in America/Chicago go forward at 2:00 AM on March 12, 2028: there is no 2:30 AM that day.
  const skipped = { startsAt: "2028-03-12T02:30", endsAt: "2028-03-12T03:30" };
  const occurrenceForm = await open(addresses(lesson, "2027-06-14").occurrenceForm);
  const seriesForm = await openSeriesForm();

  const onOccurrenceForm = await post(occurrenceForm.path, withFields(occurrenceForm.fields, skipped), wall);
  const onSeriesForm = await post(seriesForm.path, withFields(seriesForm.fields, { ...skipped, password }), wall);

  assert.equal(onOccurrenceForm.status, 400);
  const occurrencePage = await onOccurrenceForm.text();
  assert.match(occurrencePage, /<p class="error" role="alert" id="page-error" data-mutation-error>Choose a valid start and end in the series' event timezone, America\/Chicago\.<\/p>/);
  assert.doesNotMatch(occurrencePage, /selected timezone|name="timezone"/);
  assert.equal(onSeriesForm.status, 400);
  const seriesPage = await onSeriesForm.text();
  assert.match(seriesPage, /<p class="error" role="alert" id="page-error" data-mutation-error>Choose a valid start and end in the selected timezone\.<\/p>/);
  assert.match(seriesPage, /<select name="timezone"/);
  assert.deepEqual(storedExceptions(directory), []);
  assert.deepEqual({ ...lessonRow(directory) }, storedLesson);
});

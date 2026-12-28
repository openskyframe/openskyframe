// Request-level tests of editing an all-day event over several days at a wall-editable calendar: its edit form, the
// series form and "Make this repeat", each with a first day and a last day, and the occurrence form, which keeps one date.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { withoutCalendarBehind } from "./panel-markup.ts";
import {
  datesShowing, linksOf, origin, password, postedBy, seriesHousehold, storedEvents, storedExceptions, withFields, wrongPassword, type Fields,
} from "./series-fixture.ts";

const trip = "c0ffee00-1111-4222-8333-444444444451";
const market = "c0ffee00-1111-4222-8333-444444444452";
const shift = "c0ffee00-1111-4222-8333-444444444453";
const singleDayMessage = /<p class="error" role="alert" id="page-error" data-mutation-error>An all-day event that repeats is on a single day\. Set the last day to the first day, or choose Does not repeat\.<\/p>/;
// Intl writes the dash of a range of dates between thin spaces on some runtimes and plain spaces on others.
const range = (from: string, to: string) => new RegExp(`<p>${from}\\s–\\s${to} · All day</p>`);

/**
 * The household of the series fixture with a camping trip on its native calendar: an all-day event from Friday
 * June 18 to Sunday June 20, 2027.
 */
async function household(t: TestContext) {
  const fixture = await seriesHousehold(t);
  const add = async (fields: Record<string, string>) => assert.equal((await fixture.post("/wall/events", { month: "2027-06", ...fields }, fixture.wall)).status, 303);
  await add({ requestId: trip, title: "Camping trip", kind: "all-day", date: "2027-06-18", lastDate: "2027-06-20", location: "Lake shore", notes: "Bring the tent" });
  const stored = (id: string) => storedEvents(fixture.directory).filter((event) => event.id === id)
    .map(({ kind, starts_at, ends_at, timezone, recurrence_frequency }) => ({ kind, starts_at, ends_at, timezone, recurrence_frequency }));
  const editForm = (id: string, display = fixture.wall) => fixture.open(`/wall/events/edit?event=${id}&month=2027-06`, display);
  return { ...fixture, add, stored, editForm };
}

/** The all-day fields a form holds, whether or not the form shows them: its first day and its last day. */
function allDayFields(page: string) {
  return {
    date: page.match(/<label>First day<input type="date" name="date" required value="([^"]*)"><\/label>/)?.[1],
    lastDate: page.match(/<label>Last day<input type="date" name="lastDate" required value="([^"]*)"><\/label>/)?.[1],
  };
}

const value = (fields: Fields, name: string) => fields.find(([field]) => field === name)?.[1];

test("the details page of an all-day event over several days offers Edit, \"Make this repeat\", Delete and \"Return to calendar\", and its edit form opens with status 200 and the stored first and last day in its fields", async (t) => {
  const { send, wall, addresses } = await household(t);

  const details = withoutCalendarBehind(await (await send(addresses(trip).details, wall)).text());
  const links = linksOf(details);
  const edit = links.find(({ name }) => name === "Edit")?.href;
  assert.ok(edit);
  const form = await send(edit, wall);

  assert.deepEqual(links.map(({ name }) => name), ["Edit", "Make this repeat", "Delete", "Return to calendar"]);
  assert.equal(form.status, 200);
  const page = await form.text();
  assert.match(page, /<h1>Edit event<\/h1>/);
  assert.match(page, /<label>First day<input type="date" name="date" required value="2027-06-18"><\/label>\s*<label>Last day<input type="date" name="lastDate" required value="2027-06-20"><\/label>/);
});

test("changing the last day on the edit form shows the event on its new days only in the month view, and the event keeps its id", async (t) => {
  const { post, wall, editForm, monthView, stored } = await household(t);
  const { path, fields } = await editForm(trip);

  const saved = await post(path, withFields(fields, { lastDate: "2027-06-19" }), wall);

  assert.equal(saved.status, 303);
  assert.deepEqual(datesShowing(await monthView("2027-06"), "Camping trip"), ["2027-06-18", "2027-06-19"]);
  assert.deepEqual(stored(trip), [{ kind: "all-day", starts_at: "2027-06-18", ends_at: "2027-06-20", timezone: null, recurrence_frequency: null }]);
});

test("the edit form of an all-day event over several days posted with nothing changed leaves the stored start and end what they were", async (t) => {
  const { post, wall, editForm, stored, directory } = await household(t);
  const before = storedEvents(directory);
  const { path, fields } = await editForm(trip);

  const saved = await post(path, fields, wall);

  assert.equal(saved.status, 303);
  assert.deepEqual(stored(trip), [{ kind: "all-day", starts_at: "2027-06-18", ends_at: "2027-06-21", timezone: null, recurrence_frequency: null }]);
  assert.deepEqual(storedEvents(directory), before);
});

test("a last day before the first day on the edit form is refused with status 400 and its message, the draft is shown again, and the stored event is unchanged", async (t) => {
  const { post, wall, editForm, directory } = await household(t);
  const before = storedEvents(directory);
  const { path, fields } = await editForm(trip);

  const refused = await post(path, withFields(fields, { title: "Fishing trip", date: "2027-06-25", lastDate: "2027-06-24" }), wall);

  assert.equal(refused.status, 400);
  const page = await refused.text();
  assert.match(page, /<p class="error" role="alert" id="page-error" data-mutation-error>The last day cannot be before the first day\.<\/p>/);
  assert.match(page, /name="title" required maxlength="\d+" value="Fishing trip"/);
  assert.match(page, /<option value="all-day" selected>All day<\/option>/);
  assert.deepEqual(allDayFields(page), { date: "2027-06-25", lastDate: "2027-06-24" });
  assert.match(page, /name="location" maxlength="\d+" value="Lake shore"/);
  assert.match(page, /<textarea name="notes"[^>]*>\nBring the tent<\/textarea>/);
  assert.deepEqual(storedEvents(directory), before);
});

test("the edit form of a timed event holds in its all-day fields the start date and the date of its last moment in its event timezone: of an event over two nights its third date, and of an event that ends at midnight the day before that midnight", async (t) => {
  const { add, send, wall } = await household(t);
  // The household timezone is America/Chicago. Each event is written in Asia/Tokyo, where it lies on later dates
  // than in the household timezone: 8:00 PM on June 10 in Tokyo is 6:00 AM on June 10 in Chicago.
  const rows = [
    { name: "over two nights", id: shift, startsAt: "2027-06-10T20:00", endsAt: "2027-06-12T06:00", date: "2027-06-10", lastDate: "2027-06-12" },
    { name: "ending at midnight", id: market, startsAt: "2027-06-10T20:00", endsAt: "2027-06-12T00:00", date: "2027-06-10", lastDate: "2027-06-11" },
  ];

  for (const { name, id, startsAt, endsAt, date, lastDate } of rows) {
    await add({ requestId: id, title: name, kind: "timed", timezone: "Asia/Tokyo", startsAt, endsAt });

    const form = await send(`/wall/events/edit?event=${id}&month=2027-06`, wall);

    assert.equal(form.status, 200, name);
    const page = await form.text();
    assert.match(page, /<option selected>Asia\/Tokyo<\/option>/, name);
    assert.deepEqual(allDayFields(page), { date, lastDate }, name);
  }
});

test("a timed event switched to all-day over several days on its edit form is stored with those dates and no event timezone, and an all-day event over several days switched to timed is stored with the instants of its start and end", async (t) => {
  const { add, post, wall, editForm, stored, monthView } = await household(t);
  await add({ requestId: shift, title: "Night shifts", kind: "timed", timezone: "America/Chicago", startsAt: "2027-06-08T22:00", endsAt: "2027-06-10T06:00" });

  const timed = await editForm(shift);
  const toAllDay = await post(timed.path, withFields(timed.fields, {
    kind: "all-day", startsAt: undefined, endsAt: undefined, timezone: undefined, date: "2027-06-08", lastDate: "2027-06-10",
  }), wall);
  const allDay = await editForm(trip);
  const toTimed = await post(allDay.path, withFields(allDay.fields, {
    kind: "timed", date: undefined, lastDate: undefined, timezone: "America/Chicago", startsAt: "2027-06-18T15:00", endsAt: "2027-06-20T11:00",
  }), wall);

  assert.equal(toAllDay.status, 303);
  assert.deepEqual(stored(shift), [{ kind: "all-day", starts_at: "2027-06-08", ends_at: "2027-06-11", timezone: null, recurrence_frequency: null }]);
  assert.equal(toTimed.status, 303);
  assert.deepEqual(stored(trip), [{
    kind: "timed", starts_at: "2027-06-18T20:00:00.000Z", ends_at: "2027-06-20T16:00:00.000Z", timezone: "America/Chicago", recurrence_frequency: null,
  }]);
  const june = await monthView("2027-06");
  assert.deepEqual(datesShowing(june, "Night shifts"), ["2027-06-08", "2027-06-09", "2027-06-10"]);
  assert.deepEqual(datesShowing(june, "Camping trip"), ["2027-06-18", "2027-06-19", "2027-06-20"]);
});

test("\"Make this repeat\" opens the series form of an all-day event over several days with status 200 and its first and last day, and the form posted with Repeats \"Weekly\" and the correct password is refused with status 400 and the single-day message: nothing is stored and no wrong password is counted", async (t) => {
  const { send, post, wall, addresses, directory, stored } = await household(t);
  const before = storedEvents(directory);
  const details = await (await send(addresses(trip).details, wall)).text();
  const makeRepeat = linksOf(details).find(({ name }) => name === "Make this repeat")?.href;
  assert.equal(makeRepeat, addresses(trip).seriesForm);

  const opened = await send(makeRepeat, wall);
  assert.equal(opened.status, 200);
  const page = await opened.text();
  assert.match(page, /<h1>Make this repeat<\/h1>/);
  assert.deepEqual(allDayFields(page), { date: "2027-06-18", lastDate: "2027-06-20" });
  const { path, fields } = postedBy(page);
  const weekly = (typed: string) => post(path, withFields(fields, { repeats: "weekly", password: typed }), wall);

  const refused = await weekly(password);

  assert.equal(refused.status, 400);
  const refusedPage = await refused.text();
  assert.match(refusedPage, singleDayMessage);
  assert.deepEqual(allDayFields(refusedPage), { date: "2027-06-18", lastDate: "2027-06-20" });
  assert.deepEqual(storedEvents(directory), before);
  // The password of a refused draft is not checked: five wrong ones start no refusal period, as five that were
  // counted would, so the same draft on a single day is then saved with the correct password.
  for (let attempt = 1; attempt <= 5; attempt++) {
    const again = await weekly(wrongPassword);
    assert.equal(again.status, 400, `wrong password ${attempt}`);
    assert.match(await again.text(), singleDayMessage, `wrong password ${attempt}`);
  }
  assert.deepEqual(storedEvents(directory), before);
  assert.equal((await post(path, withFields(fields, { repeats: "weekly", lastDate: "2027-06-18", password }), wall)).status, 303);
  assert.deepEqual(stored(trip), [{ kind: "all-day", starts_at: "2027-06-18", ends_at: "2027-06-19", timezone: null, recurrence_frequency: "weekly" }]);
});

test("the series form of an all-day series posted with Repeats \"Does not repeat\", a last day after the first and the correct password stores a single event over those days under the series' id: at once when no recurrence exception is left unmatched, and after the series review when one is", async (t) => {
  const fixture = await household(t);
  const { add, post, wall, addresses, open, stored, monthView, directory } = fixture;
  // A market every Saturday from June 5, 2027: an all-day series, which is on a single date.
  await add({ requestId: market, title: "Market day", kind: "all-day", date: "2027-06-05", repeats: "weekly", ends: "never" });
  const seriesForm = addresses(market, "2027-06-12").seriesForm;
  const widened = { repeats: "none", date: "2027-06-05", lastDate: "2027-06-07", password };

  // The series form of an all-day series has the first day and the last day, which is its first.
  const opened = await open(seriesForm);
  assert.match(opened.page, /<h1>Edit entire series<\/h1>/);
  assert.deepEqual(allDayFields(opened.page), { date: "2027-06-05", lastDate: "2027-06-05" });
  // While it repeats, a last day after the first is refused, and nothing is stored.
  const refused = await post(opened.path, withFields(opened.fields, { ...widened, repeats: "weekly" }), wall);
  assert.equal(refused.status, 400);
  assert.match(await refused.text(), singleDayMessage);
  assert.deepEqual(stored(market), [{ kind: "all-day", starts_at: "2027-06-05", ends_at: "2027-06-06", timezone: null, recurrence_frequency: "weekly" }]);

  // With one occurrence cancelled, the edit leaves a recurrence exception unmatched and is reviewed first.
  const cancellation = await open(addresses(market, "2027-06-19").occurrenceCancellation);
  assert.equal((await post(cancellation.path, cancellation.fields, wall)).status, 303);
  const form = await open(seriesForm);
  const review = await post(form.path, withFields(form.fields, widened), wall);
  assert.equal(review.status, 428);
  const reviewPage = await review.text();
  assert.match(reviewPage, /<h1>Review occurrences this edit removes<\/h1>/);
  assert.deepEqual(stored(market), [{ kind: "all-day", starts_at: "2027-06-05", ends_at: "2027-06-06", timezone: null, recurrence_frequency: "weekly" }]);
  const reviewed = postedBy(reviewPage);
  assert.equal(value(reviewed.fields, "lastDate"), "2027-06-07");
  // The review's Cancel returns to the series form with the drafted first and last day.
  const back = postedBy(reviewPage, { id: "back-to-series-form" });
  assert.deepEqual(allDayFields(await (await post(back.path, back.fields, wall)).text()), { date: "2027-06-05", lastDate: "2027-06-07" });

  const saved = await post(reviewed.path, withFields(reviewed.fields, { password }), wall);

  assert.equal(saved.status, 303);
  assert.deepEqual(stored(market), [{ kind: "all-day", starts_at: "2027-06-05", ends_at: "2027-06-08", timezone: null, recurrence_frequency: null }]);
  assert.deepEqual(storedExceptions(directory).filter(({ series_id }) => series_id === market), []);
  assert.deepEqual(datesShowing(await monthView("2027-06"), "Market day"), ["2027-06-05", "2027-06-06", "2027-06-07"]);

  // A series with no recurrence exception needs no review: the same edit is stored by the one post.
  await add({ requestId: shift, title: "Bin day", kind: "all-day", date: "2027-06-22", repeats: "weekly", ends: "never" });
  const bins = await open(addresses(shift, "2027-06-22").seriesForm);
  const atOnce = await post(bins.path, withFields(bins.fields, { repeats: "none", lastDate: "2027-06-23", password }), wall);
  assert.equal(atOnce.status, 303);
  assert.deepEqual(stored(shift), [{ kind: "all-day", starts_at: "2027-06-22", ends_at: "2027-06-24", timezone: null, recurrence_frequency: null }]);
  assert.deepEqual(datesShowing(await monthView("2027-06"), "Bin day"), ["2027-06-22", "2027-06-23"]);
});

test("the occurrence form of an all-day series has no \"Last day\" field, and a post to it that carries lastDate stores a one-date replacement", async (t) => {
  const { add, post, wall, addresses, open, directory, monthView } = await household(t);
  await add({ requestId: market, title: "Market day", kind: "all-day", date: "2027-06-05", repeats: "weekly", ends: "never" });

  const { page, path, fields } = await open(addresses(market, "2027-06-12").occurrenceForm);
  assert.match(page, /<h1>Edit this occurrence<\/h1>/);
  assert.match(page, /<label>Date<input type="date" name="date" required value="2027-06-12"><\/label>/);
  assert.doesNotMatch(page, /Last day|First day|name="lastDate"/);
  assert.equal(fields.some(([name]) => name === "lastDate"), false);

  const saved = await post(path, withFields(fields, { date: "2027-06-13", lastDate: "2027-06-16" }), wall);

  assert.equal(saved.status, 303);
  assert.deepEqual(storedExceptions(directory).filter(({ series_id }) => series_id === market)
    .map(({ original_date, cancelled, starts_at, ends_at }) => ({ original_date, cancelled, starts_at, ends_at })),
  [{ original_date: "2027-06-12", cancelled: 0, starts_at: "2027-06-13", ends_at: "2027-06-14" }]);
  assert.deepEqual(datesShowing(await monthView("2027-06"), "Market day"), ["2027-06-05", "2027-06-13", "2027-06-19", "2027-06-26"]);
});

test("no request about an all-day event over several days is answered with the \"Editing unavailable\" page: its edit form and its series form open, and a post to each is answered as any event's is", async (t) => {
  const { send, post, wall, addresses, editForm } = await household(t);
  const { path, fields } = await editForm(trip);
  const replies = [
    await send(path, wall),
    await send(addresses(trip).seriesForm, wall),
    await post(path, withFields(fields, { revision: "out-of-date" }), wall),
    await post(addresses(trip).seriesForm, withFields(fields, { revision: "out-of-date", scope: "series" }), wall),
    await post(addresses(trip).seriesForm, withFields(fields, { scope: "series", repeats: "none", password }), wall),
    await post(path, fields, wall),
  ];

  assert.deepEqual(replies.map(({ status }) => status), [200, 200, 409, 409, 303, 303]);
  for (const reply of replies) {
    const page = await reply.text();
    assert.doesNotMatch(page, /Editing unavailable|spans several days/);
    // The two that are out of date are the stale pages, which show the current event.
    if (reply.status === 409) assert.match(page, /<h2>Current event<\/h2>/);
  }
});

test("a save from one wall display after a second wall display changed the all-day event is answered with the stale page, which shows the current event with its date range and keeps the draft's first and last day", async (t) => {
  const { post, wall, pairWall, editForm, stored } = await household(t);
  const second = await pairWall();
  const first = await editForm(trip);
  const other = await editForm(trip, second);
  assert.equal((await post(other.path, withFields(other.fields, { title: "Canoe trip", date: "2027-06-25", lastDate: "2027-06-27" }), second)).status, 303);

  const stale = await post(first.path, withFields(first.fields, { date: "2027-06-17", lastDate: "2027-06-21" }), wall);

  assert.equal(stale.status, 409);
  const page = await stale.text();
  assert.match(page, /Another wall display changed this event\. Review the current event before saving your changes\./);
  const panel = page.match(/<div data-reviewed-event>([\s\S]*?)<\/div>/)?.[1] ?? "";
  assert.match(panel, /<h2>Current event<\/h2>\s*<p><strong>Canoe trip<\/strong><\/p>/);
  assert.match(panel, range("June 25", "27, 2027"));
  assert.deepEqual(allDayFields(page), { date: "2027-06-17", lastDate: "2027-06-21" });
  assert.match(page, /name="title" required maxlength="\d+" value="Camping trip"/);
  assert.deepEqual(stored(trip), [{ kind: "all-day", starts_at: "2027-06-25", ends_at: "2027-06-28", timezone: null, recurrence_frequency: null }]);

});

test("the wall display's request for the current event to the edit form of an all-day event over several days, a GET that asks for JSON, is answered stale (409) once a second wall display changed it, with the stale page's message, a current-event panel that shows the date range now and the revision now, and nothing is stored", async (t) => {
  const fixture = await household(t);
  const { send, post, wall, pairWall, editForm, addresses, directory } = fixture;
  const second = await pairWall();
  const other = await editForm(trip, second);
  assert.equal((await post(other.path, withFields(other.fields, { title: "Canoe trip", date: "2027-06-25", lastDate: "2027-06-27" }), second)).status, 303);
  const revision = (await (await send(addresses(trip).details, wall)).text()).match(/data-revision="([^"]+)"/)?.[1];
  assert.ok(revision);
  const before = { events: storedEvents(directory), exceptions: storedExceptions(directory) };

  const answered = await fixture.app.handle(new Request(`${origin}/wall/events/edit?event=${trip}&month=2027-06`, {
    headers: { Cookie: wall, Accept: "application/json" },
  }));

  assert.equal(answered.status, 409);
  assert.match(answered.headers.get("content-type") ?? "", /^application\/json\b/);
  const reply = JSON.parse(await answered.text());
  assert.deepEqual(Object.keys(reply).sort(), ["currentEventHtml", "message", "messageAfterLostAnswer", "outcome", "revision"]);
  assert.equal(reply.outcome, "stale");
  assert.equal(reply.message, "Another wall display changed this event. Review the current event before saving your changes.");
  assert.match(reply.currentEventHtml, /^<h2>Current event<\/h2>\s*<p><strong>Canoe trip<\/strong><\/p>/);
  assert.match(reply.currentEventHtml, range("June 25", "27, 2027"));
  assert.equal(reply.revision, revision);
  assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, before);
});

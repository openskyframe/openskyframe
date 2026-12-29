// The change reply (#41): what the server answers to a change the wall display's script sends, which is a single
// event's edit or deletion, the occurrence form or the occurrence cancellation, posted asking for JSON. Requests to
// the app's handler. What the wall display does with the reply is in test/wall-connection-forms.test.ts.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { ChangeReply } from "../src/browser/change-reply.ts";
import {
  lesson, origin, password, picnic, seriesHousehold, storedEvents, storedExceptions, withFields, wrongPassword,
  type Fields, type SeriesHousehold,
} from "./series-fixture.ts";

const noSuchEvent = "00000000-0000-4000-8000-000000000000";
const statusOf = { applied: 200, invalid: 400, stale: 409, missing: 404, "not-permitted": 403, paused: 503 };
const titleNeeded = "Enter a title and keep the event details within the field limits.";
const receipt = (month: string) => new RegExp(`^/wall/calendar\\?month=${month}&saved=[0-9a-f-]{36}$`);

/** Posts a form as the wall display's script does, asking for JSON, or as the browser does when `accept` says so. */
function send(household: SeriesHousehold, path: string, fields: Fields, { display = household.wall, accept = "application/json" } = {}) {
  return household.app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: display, ...(accept ? { Accept: accept } : {}) }, body: new URLSearchParams(fields),
  }));
}

/** Asserts the status and the JSON content type of a change reply, and gives its body as it was sent. */
async function changeReply(response: Response, outcome: ChangeReply["outcome"], label: string): Promise<Record<string, string>> {
  assert.equal(response.status, statusOf[outcome], label);
  assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/, label);
  assert.equal(response.headers.get("location"), null, label);
  const body = JSON.parse(await response.text());
  assert.equal(body.outcome, outcome, label);
  return body;
}

/** Asserts that a reply is an HTML page with a status, and gives the page. */
async function page(response: Response, status: number, label: string) {
  assert.equal(response.status, status, label);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/, label);
  const sent = await response.text();
  assert.match(sent, /^<!doctype html>/i, label);
  assert.doesNotMatch(sent, /"outcome"/, label);
  return sent;
}

/** The content of the current-event panel of a page, as a browser would hand it over. */
function currentEventPanel(sent: string) {
  const panel = sent.match(/<div data-reviewed-event>([\s\S]*?)<\/div>/)?.[1].trim();
  assert.ok(panel, "Expected a current-event panel with an event in it");
  return panel;
}

function stored(household: SeriesHousehold) {
  return { events: storedEvents(household.directory), exceptions: storedExceptions(household.directory) };
}

/** The revision an event's details page carries now. */
async function revisionNow(household: SeriesHousehold, details: string) {
  const revision = (await (await household.send(details, household.wall)).text()).match(/data-revision="([^"]+)"/)?.[1];
  assert.ok(revision);
  return revision;
}

type Form = {
  /** What the form is called in a failure. */
  name: string;
  /** Where the form is opened and posted. */
  path: string;
  /** The same address about an event or an occurrence there is none of. */
  missingPath: string;
  /** The details page of what the form changes. */
  details: string;
  /** What the stale page says. */
  staleMessage: string;
  /** What the stale reply gives the form to say in its place after the answer to its own save was lost. */
  afterLostAnswer?: string;
  /** What the current-event panel names. */
  shows: RegExp;
  /** A change that validation refuses, for a form that has fields to validate. */
  invalid?: Record<string, string>;
  /** A change that is stored. */
  change: Record<string, string>;
  receiptMonth: string;
};

const picnicAbout = `event=${picnic}&month=2027-05`;
const occurrenceAbout = `event=${lesson}&month=2027-06&occurrence=2027-06-17&scope=occurrence`;
// June 15, 2027 is a Tuesday: the lesson, on Mondays and Thursdays, has no occurrence on it.
const noOccurrenceAbout = `event=${lesson}&month=2027-06&occurrence=2027-06-15&scope=occurrence`;
const occurrenceDetails = `/wall/events/view?event=${lesson}&month=2027-06&occurrence=2027-06-17`;

const forms: Form[] = [
  {
    name: "a single event's edit form", path: `/wall/events/edit?${picnicAbout}`, missingPath: `/wall/events/edit?event=${noSuchEvent}&month=2027-05`,
    details: `/wall/events/view?${picnicAbout}`,
    staleMessage: "Another wall display changed this event. Review the current event before saving your changes.",
    afterLostAnswer: "This event has changed since you opened this form. Review the current event before saving your changes.",
    shows: /<h2>Current event<\/h2>[\s\S]*Family picnic/, invalid: { title: "" }, change: { title: "Picnic by the lake" }, receiptMonth: "2027-05",
  },
  {
    name: "a single event's deletion confirmation", path: `/wall/events/delete?${picnicAbout}`,
    missingPath: `/wall/events/delete?event=${noSuchEvent}&month=2027-05`, details: `/wall/events/view?${picnicAbout}`,
    staleMessage: "Another wall display changed this event. Review the current event before confirming deletion.",
    shows: /<h2>Family picnic<\/h2>[\s\S]*This removes only this event\./, change: {}, receiptMonth: "2027-05",
  },
  {
    name: "the occurrence form", path: `/wall/events/edit?${occurrenceAbout}`, missingPath: `/wall/events/edit?${noOccurrenceAbout}`,
    details: occurrenceDetails,
    staleMessage: "Another wall display changed this series. Review the current occurrence before saving your changes.",
    afterLostAnswer: "This series has changed since you opened this form. Review the current occurrence before saving your changes.",
    shows: /<h2>Current occurrence<\/h2>[\s\S]*Piano lesson/, invalid: { title: "" }, change: { title: "Recital" }, receiptMonth: "2027-06",
  },
  {
    name: "the occurrence cancellation", path: `/wall/events/delete?${occurrenceAbout}`, missingPath: `/wall/events/delete?${noOccurrenceAbout}`,
    details: occurrenceDetails,
    staleMessage: "Another wall display changed this series. Review the current occurrence before confirming deletion.",
    shows: /<h2>Piano lesson<\/h2>[\s\S]*This removes only this occurrence\./, change: {}, receiptMonth: "2027-06",
  },
];

/** What the stale reply to a form says of the change. A deletion's says nothing of a lost answer. */
const staleWords = ({ staleMessage, afterLostAnswer }: Form) =>
  ({ outcome: "stale", message: staleMessage, ...(afterLostAnswer ? { messageAfterLostAnswer: afterLostAnswer } : {}) });

for (const form of forms) {
  test(`${form.name} posted asking for JSON is answered with a change reply for each outcome it can have, with that outcome's status and a JSON content type, and nothing is stored unless the change was applied`, async (t) => {
    const household = await seriesHousehold(t);
    const { fields } = await household.open(form.path);
    const revision = await revisionNow(household, form.details);
    const before = stored(household);
    const outOfDate = withFields(fields, { ...form.change, revision: "out-of-date" });

    if (form.invalid) {
      const invalid = await changeReply(await send(household, form.path, withFields(fields, form.invalid)), "invalid", "invalid");
      assert.deepEqual(invalid, { outcome: "invalid", message: titleNeeded });
      assert.deepEqual(stored(household), before, "invalid");
    }

    // The stale reply carries what the stale page shows: its message, the content of its current-event panel,
    // and the revision the event has now.
    const stalePage = await page(await send(household, form.path, outOfDate, { accept: "" }), 409, "the stale page");
    const stale = await changeReply(await send(household, form.path, outOfDate), "stale", "stale");
    assert.deepEqual(stale, { ...staleWords(form), currentEventHtml: currentEventPanel(stalePage), revision });
    assert.ok(stalePage.includes(`<p class="error" role="alert" id="page-error" data-mutation-error>${form.staleMessage}</p>`));
    assert.match(stale.currentEventHtml, form.shows);
    assert.deepEqual(stored(household), before, "stale");

    const missing = await changeReply(await send(household, form.missingPath, withFields(fields, form.change)), "missing", "missing");
    assert.deepEqual(missing, { outcome: "missing" });
    assert.deepEqual(stored(household), before, "missing");

    // Not permitted: wall editing is off, event details are restricted, or the wall display is not paired.
    for (const [visibility, wallEditing] of [["public", false], ["busy-only", true], ["hidden", true]] as const) {
      await household.setAccess(visibility, wallEditing);
      const refused = await changeReply(await send(household, form.path, withFields(fields, form.change)), "not-permitted", visibility);
      assert.deepEqual(refused, { outcome: "not-permitted" }, visibility);
    }
    await household.setAccess("public", true);
    const unpaired = await changeReply(await send(household, form.path, withFields(fields, form.change), { display: "" }), "not-permitted", "unpaired");
    assert.deepEqual(unpaired, { outcome: "not-permitted" });
    assert.deepEqual(stored(household), before, "not permitted");

    const applied = await changeReply(await send(household, form.path, withFields(fields, form.change)), "applied", "applied");
    assert.deepEqual(Object.keys(applied), ["outcome", "location"]);
    assert.match(applied.location, receipt(form.receiptMonth));
    assert.notDeepEqual(stored(household), before, "applied");
  });

  test(`${form.name} posted without asking for JSON is answered with a page for each of the same cases, and with a redirect once applied`, async (t) => {
    const household = await seriesHousehold(t);
    const { fields } = await household.open(form.path);
    const before = stored(household);

    for (const accept of ["", "text/html", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"]) {
      if (form.invalid) {
        assert.match(await page(await send(household, form.path, withFields(fields, form.invalid), { accept }), 400, accept), new RegExp(titleNeeded.replaceAll(".", "\\.")));
      }
      const stale = await page(await send(household, form.path, withFields(fields, { ...form.change, revision: "out-of-date" }), { accept }), 409, accept);
      assert.ok(stale.includes(form.staleMessage), accept);
      assert.match(await page(await send(household, form.missingPath, withFields(fields, form.change), { accept }), 404, accept), /no longer available/);
      await household.setAccess("public", false);
      assert.match(await page(await send(household, form.path, withFields(fields, form.change), { accept }), 403, accept), /Calendar is read-only/);
      await household.setAccess("public", true);
      assert.match(await page(await send(household, form.path, withFields(fields, form.change), { accept, display: "" }), 403, accept), /Display access required/);
    }
    assert.deepEqual(stored(household), before);

    const applied = await send(household, form.path, withFields(fields, form.change), { accept: "" });
    assert.equal(applied.status, 303);
    assert.match(applied.headers.get("location") ?? "", receipt(form.receiptMonth));
    assert.equal(await applied.text(), "");
  });
}

test("the occurrence form posted with nothing changed is answered applied, and stores nothing", async (t) => {
  const household = await seriesHousehold(t);
  const { fields } = await household.open(forms[2].path);
  const before = stored(household);

  const applied = await changeReply(await send(household, forms[2].path, fields), "applied", "unchanged");

  assert.match(applied.location, receipt("2027-06"));
  assert.deepEqual(stored(household), before);
});

test("the occurrence form and the occurrence cancellation are answered stale when another occurrence of the series changed and when the series changed, each time with the occurrence as it is now and the series' revision now", async (t) => {
  const household = await seriesHousehold(t);
  const other = await household.pairWall();
  const [edit, cancellation] = [forms[2], forms[3]];
  const opened = { edit: (await household.open(edit.path)).fields, cancellation: (await household.open(cancellation.path)).fields };
  const post = async (label: string) => {
    const before = stored(household);
    const revision = await revisionNow(household, occurrenceDetails);
    const replies = [
      await changeReply(await send(household, edit.path, withFields(opened.edit, { title: "Recital" })), "stale", label),
      await changeReply(await send(household, cancellation.path, opened.cancellation), "stale", label),
    ];
    assert.deepEqual(replies.map((reply) => reply.message), [edit.staleMessage, cancellation.staleMessage], label);
    for (const reply of replies) assert.equal(reply.revision, revision, label);
    assert.deepEqual(stored(household), before, label);
    return replies;
  };

  // Another wall display moves the occurrence of June 21: the series has one revision for all its occurrences.
  await household.changeOccurrence("2027-06-21", { startsAt: "2027-06-22T16:00", endsAt: "2027-06-22T17:00" }, other);
  for (const reply of await post("another occurrence changed")) assert.match(reply.currentEventHtml, /Piano lesson/);

  // Another wall display, with the administrator password, renames the series.
  assert.equal((await household.editSeries({ title: "Cello lesson" }, password, { display: other })).status, 303);
  for (const reply of await post("the series changed")) {
    assert.match(reply.currentEventHtml, /Cello lesson/);
    assert.doesNotMatch(reply.currentEventHtml, /Piano lesson/);
  }

  // The next press carries the revision the reply gave, and is applied.
  const revision = await revisionNow(household, occurrenceDetails);
  const applied = await changeReply(await send(household, cancellation.path, withFields(opened.cancellation, { revision })), "applied", "the next press");
  assert.match(applied.location, receipt("2027-06"));
});

test("the occurrence form and the occurrence cancellation are answered missing for an occurrence that was cancelled and for a date that is no longer part of the series, whatever revision they carry", async (t) => {
  const household = await seriesHousehold(t);
  const other = await household.pairWall();
  const about = (date: string) => household.addresses(lesson, date);
  const open = async (date: string) => ({
    edit: await household.open(about(date).occurrenceForm), cancellation: await household.open(about(date).occurrenceCancellation),
  });
  const thursday = await open("2027-06-17");
  const monday = await open("2027-06-14");
  const assertMissing = async ({ edit, cancellation }: Awaited<ReturnType<typeof open>>, label: string) => {
    const before = stored(household);
    const revision = await revisionNow(household, about("2027-06-10").details);
    for (const { path, fields } of [edit, cancellation]) {
      for (const carried of [fields, withFields(fields, { revision })]) {
        assert.deepEqual(await changeReply(await send(household, path, withFields(carried, { title: "Recital" })), "missing", label), { outcome: "missing" });
      }
    }
    assert.deepEqual(stored(household), before, label);
  };

  await household.cancelOccurrence("2027-06-17", other);
  await assertMissing(thursday, "a cancelled occurrence");

  // The series is held on Thursdays only from now on: Monday June 14 is no longer part of it.
  assert.equal((await household.editSeries({ weekdays: "thursday" }, password, { display: other })).status, 303);
  await assertMissing(monday, "a date no longer part of the series");
});

/** A wait limit that never passes: a password check that waits its turn waits until the check ahead of it ends. */
function waitLimitThatNeverPasses() {
  return () => () => undefined;
}

test("the series form, the series review and the series deletion confirmation posted asking for JSON are still answered with a page for each refusal: 400, 404, 409, 401, 428, 429 with Retry-After and 503 with Retry-After", async (t) => {
  const household = await seriesHousehold(t, { passwordWaitTimer: waitLimitThatNeverPasses() });
  // A cancelled Monday, which an edit that keeps Thursdays only leaves unmatched: that edit needs the series review.
  await household.cancelOccurrence("2027-06-21");
  const form = await household.openSeriesForm();
  const deletion = await household.open(household.addresses(lesson, "2027-06-14").seriesDeletion);
  const gone = (path: string) => path.replace(lesson, noSuchEvent);
  const rename = withFields(form.fields, { title: "Cello lesson", password });
  const thursdays = withFields(form.fields, { weekdays: "thursday", password });
  const reviewed = withFields(thursdays, { reviewed: "2027-06-21" });
  const confirmed = withFields(deletion.fields, { password });
  const before = stored(household);
  const pages = [
    { name: "the series form", path: form.path, fields: rename, heading: /<h1>Edit entire series<\/h1>/ },
    { name: "the series review", path: form.path, fields: reviewed, heading: /<h1>Review occurrences this edit removes<\/h1>/ },
    { name: "the series deletion confirmation", path: deletion.path, fields: confirmed, heading: /<h1>Delete entire series<\/h1>/ },
  ];

  // An invalid edit, and an edit that leaves a recurrence exception unmatched and was not reviewed, or was reviewed
  // for other exceptions than it leaves unmatched. A deletion has neither.
  assert.match(await page(await send(household, form.path, withFields(rename, { title: "" })), 400, "an invalid series form"), pages[0].heading);
  assert.match(await page(await send(household, form.path, withFields(reviewed, { title: "" })), 400, "an invalid series review"), pages[0].heading);
  assert.match(await page(await send(household, form.path, thursdays), 428, "a series form that needs the review"), pages[1].heading);
  assert.match(await page(await send(household, form.path, withFields(thursdays, { reviewed: "2027-06-14" })), 428, "a series review of other exceptions"), pages[1].heading);

  for (const { name, path, fields, heading } of pages) {
    assert.match(await page(await send(household, gone(path), fields), 404, name), /<h1>Series no longer available<\/h1>/);
    const stale = await page(await send(household, path, withFields(fields, { revision: "out-of-date" })), 409, name);
    assert.match(stale, /Another wall display changed this series\./, name);

    // A wrong password, from a wall display that has none behind it.
    const wrong = await send(household, path, withFields(fields, { password: wrongPassword }), { display: await household.pairWall() });
    assert.match(await page(wrong, 401, name), heading, name);
    assert.equal(wrong.headers.get("retry-after"), null, name);

    // Another password is being checked, and this wall display already has one waiting its turn.
    const waiting = await household.pairWall();
    const attempt = () => send(household, path, withFields(fields, { password: wrongPassword }), { display: waiting });
    const [signedIn, waited, busy] = await Promise.all([household.post("/sign-in", { password }), attempt(), attempt()]);
    assert.equal(signedIn.status, 303, name);
    assert.equal(waited.status, 401, name);
    const busyPage = await page(busy, 503, name);
    assert.match(busyPage, /Another password is being checked\. Nothing was changed\. Try again\./, name);
    assert.match(busyPage, heading, name);
    assert.equal(busy.headers.get("retry-after"), "5", name);

    // A refusal period, which the fifth consecutive wrong password at a wall display starts.
    const refusedDisplay = await household.pairWall();
    for (let wrongPasswords = 1; wrongPasswords <= 5; wrongPasswords++) {
      assert.equal((await send(household, deletion.path, withFields(confirmed, { password: wrongPassword }), { display: refusedDisplay })).status, 401, name);
    }
    const refused = await send(household, path, fields, { display: refusedDisplay });
    assert.match(await page(refused, 429, name), /Too many wrong passwords were entered at this wall display\./, name);
    assert.equal(refused.headers.get("retry-after"), "60", name);
  }
  assert.deepEqual(stored(household), before);
});

test("a post asking for JSON that names no scope of a change to a series, or more than one, is answered missing as a change reply, and one that names the entire series is answered with a page", async (t: TestContext) => {
  const household = await seriesHousehold(t);
  const { path, fields } = await household.open(forms[2].path);
  const before = stored(household);

  for (const scopes of [undefined, "", "everything", ["occurrence", "series"]]) {
    const reply = await changeReply(await send(household, path, withFields(fields, { title: "Recital", scope: scopes })), "missing", JSON.stringify(scopes));
    assert.deepEqual(reply, { outcome: "missing" });
  }
  // The occurrence form has no event type control, so its fields are not a valid series form: the series form's page says so.
  const series = await page(await send(household, path, withFields(fields, { title: "Recital", scope: "series", password: wrongPassword })), 400, "the entire series");
  assert.match(series, /<h1>Edit entire series<\/h1>/);
  assert.deepEqual(stored(household), before);
});

// The request for the current event (#105): a GET to the form's own address that asks for JSON. It sends no
// change, and is answered with the change reply a change at another revision would be answered with.

/** Asks a form's address as the wall display's script does for the current event, or as the browser does when `accept` says so. */
function ask(household: SeriesHousehold, path: string, { display = household.wall, accept = "application/json" } = {}) {
  return household.app.handle(new Request(origin + path, { headers: { Cookie: display, ...(accept ? { Accept: accept } : {}) } }));
}

for (const form of forms) {
  test(`a GET that asks for JSON to the address of ${form.name} is answered stale (409) with the message its stale page shows, the current event's HTML and the event's revision now, and nothing is stored or deleted`, async (t) => {
    const household = await seriesHousehold(t);
    const { fields } = await household.open(form.path);
    const revision = await revisionNow(household, form.details);
    const before = stored(household);

    const reply = await changeReply(await ask(household, form.path), "stale", "the current event");

    // What the stale page shows for the same event: its error line and the content of its current-event panel.
    const stalePage = await page(await send(household, form.path, withFields(fields, { ...form.change, revision: "out-of-date" }), { accept: "" }), 409, "the stale page");
    assert.ok(stalePage.includes(`<p class="error" role="alert" id="page-error" data-mutation-error>${form.staleMessage}</p>`));
    assert.deepEqual(reply, { ...staleWords(form), currentEventHtml: currentEventPanel(stalePage), revision });
    assert.match(reply.currentEventHtml, form.shows);
    assert.deepEqual(stored(household), before);
    assert.equal(await revisionNow(household, form.details), revision);
  });

  test(`a GET that does not ask for JSON to the address of ${form.name} is answered with the form page, byte for byte the same whatever else it accepts`, async (t) => {
    const household = await seriesHousehold(t);
    const before = stored(household);

    const formPage = await page(await ask(household, form.path, { accept: "" }), 200, "no Accept");
    for (const accept of ["text/html", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "*/*", "application/json, text/html"]) {
      assert.equal(await page(await ask(household, form.path, { accept }), 200, accept), formPage, accept);
    }

    assert.match(formPage, /<form method="post" action="[^"]+"[^>]* data-event-mutation="(?:Saving|Deleting)" hidden>/);
    assert.doesNotMatch(formPage, /data-mutation-error>[^<]/);
    assert.deepEqual(stored(household), before);
  });

  test(`the request for the current event to the address of ${form.name} is answered missing (404) once what it is about is gone, and not-permitted (403) once the calendar is read-only`, async (t) => {
    const household = await seriesHousehold(t);
    const before = stored(household);

    assert.deepEqual(await changeReply(await ask(household, form.missingPath), "missing", "none there"), { outcome: "missing" });

    // Not permitted: wall editing is off, event details are restricted, or the wall display is not paired.
    for (const [visibility, wallEditing] of [["public", false], ["busy-only", true], ["hidden", true]] as const) {
      await household.setAccess(visibility, wallEditing);
      assert.deepEqual(await changeReply(await ask(household, form.path), "not-permitted", visibility), { outcome: "not-permitted" }, visibility);
    }
    await household.setAccess("public", true);
    assert.deepEqual(await changeReply(await ask(household, form.path, { display: "" }), "not-permitted", "unpaired"), { outcome: "not-permitted" });
    assert.deepEqual(stored(household), before);

    // Another wall display deletes the event, or cancels the occurrence.
    const other = await household.pairWall();
    const deletion = await household.open(form.path.replace("/wall/events/edit", "/wall/events/delete"));
    assert.equal((await send(household, deletion.path, deletion.fields, { display: other, accept: "" })).status, 303);
    assert.notDeepEqual(stored(household), before);
    assert.deepEqual(await changeReply(await ask(household, form.path), "missing", "deleted"), { outcome: "missing" });
  });
}

test("a GET that asks for JSON to the address of a page about an entire series is answered with that page: the series form, the form that makes a single event repeat and the series deletion confirmation", async (t) => {
  const household = await seriesHousehold(t);
  const about = household.addresses(lesson, "2027-06-17");
  const before = stored(household);

  for (const path of [about.seriesForm, about.seriesDeletion, `/wall/events/edit?${picnicAbout}&scope=series`]) {
    const asked = await page(await ask(household, path), 200, path);
    assert.equal(asked, await page(await ask(household, path, { accept: "" }), 200, path), path);
    assert.match(asked, /name="password"/, path);
  }
  assert.deepEqual(stored(household), before);
});

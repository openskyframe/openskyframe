// Request-level tests of the return view (#130): an event page opened from a calendar view leads back to that view
// at the date it was opened from, by every way out.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  fieldValues, lesson, linksOf, password, postedBy, seriesHousehold, withFields, wrongPassword, type SeriesHousehold,
} from "./series-fixture.ts";

const agenda = "/wall/calendar?view=agenda&date=2027-06-20";
const fromAgenda = "month=2027-06&view=agenda&date=2027-06-20";
const dentist = "3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b";

/** The series household with a single timed event too: a dentist appointment on June 22, 2027. */
async function household(t: TestContext) {
  const opened = await seriesHousehold(t);
  const saved = await opened.post("/wall/events", {
    requestId: dentist, title: "Dentist", kind: "timed", timezone: "America/Chicago", month: "2027-06",
    startsAt: "2027-06-22T09:00", endsAt: "2027-06-22T10:00", location: "", notes: "",
  }, opened.wall);
  assert.equal(saved.status, 303);
  return opened;
}

/** The addresses of the pages about the dentist appointment and about the lesson's occurrence on a date, opened from the agenda. */
function pagesFromAgenda(date = "2027-06-24") {
  const single = `event=${dentist}&${fromAgenda}`;
  const occurrence = `event=${lesson}&${fromAgenda}&occurrence=${date}`;
  return {
    details: `/wall/events/view?${single}`,
    editForm: `/wall/events/edit?${single}`,
    deleteConfirmation: `/wall/events/delete?${single}`,
    occurrenceDetails: `/wall/events/view?${occurrence}`,
    occurrenceForm: `/wall/events/edit?${occurrence}&scope=occurrence`,
    occurrenceCancellation: `/wall/events/delete?${occurrence}&scope=occurrence`,
    seriesForm: `/wall/events/edit?${occurrence}&scope=series`,
    seriesDeletion: `/wall/events/delete?${occurrence}&scope=series`,
  };
}

async function pageAt({ send, wall }: SeriesHousehold, address: string, status = 200) {
  const response = await send(address, wall);
  assert.equal(response.status, status, address);
  return response.text();
}

function linkNamed(page: string, name: string) {
  const found = linksOf(page).find((link) => link.name === name);
  assert.ok(found, `Expected a link named ${name}`);
  return found.href;
}

/** Follows a redirect that carries a receipt: where it leads, and the receipts the page there shows on two requests. */
async function landing(opened: SeriesHousehold, response: Response) {
  assert.equal(response.status, 303);
  const location = response.headers.get("location") ?? "";
  const shown = async () => Array.from((await pageAt(opened, location)).matchAll(/<p class="receipt" role="status">([^<]+)<\/p>/g), ([, text]) => text);
  return { to: location.replace(/&saved=[0-9a-f-]{36}$/, "&saved=…"), first: await shown(), again: await shown() };
}

test("an entry on the agenda links to its details with month, view and date, an occurrence's with its occurrence too, and a month view's link is unchanged", async (t) => {
  const opened = await household(t);

  const page = await pageAt(opened, agenda);

  assert.deepEqual(linksOf(page).filter(({ name }) => name === "Piano lesson" || name === "Dentist").map(({ href }) => href), [
    `/wall/events/view?event=${lesson}&${fromAgenda}&occurrence=2027-06-21`,
    `/wall/events/view?event=${dentist}&${fromAgenda}`,
    `/wall/events/view?event=${lesson}&${fromAgenda}&occurrence=2027-06-24`,
    `/wall/events/view?event=${lesson}&${fromAgenda}&occurrence=2027-06-28`,
  ]);
  const month = await opened.monthView();
  assert.ok(linksOf(month).some(({ href }) => href === `/wall/events/view?event=${lesson}&month=2027-06&occurrence=2027-06-21`));
  assert.ok(linksOf(month).some(({ href }) => href === `/wall/events/view?event=${dentist}&month=2027-06`));
});

test("the details reached from the agenda return to the agenda at its date, and their edit and delete links carry the same view and date", async (t) => {
  const opened = await household(t);
  const pages = pagesFromAgenda();

  const details = await pageAt(opened, pages.details);
  assert.equal(linkNamed(details, "Return to calendar"), agenda);
  assert.equal(linkNamed(details, "Edit"), pages.editForm);
  assert.equal(linkNamed(details, "Make this repeat"), `/wall/events/edit?event=${dentist}&${fromAgenda}&scope=series`);
  assert.equal(linkNamed(details, "Delete"), pages.deleteConfirmation);

  const occurrence = await pageAt(opened, pages.occurrenceDetails);
  assert.equal(linkNamed(occurrence, "Return to calendar"), agenda);
  assert.equal(linkNamed(occurrence, "Edit this occurrence"), pages.occurrenceForm);
  assert.equal(linkNamed(occurrence, "Edit entire series"), pages.seriesForm);
  assert.equal(linkNamed(occurrence, "Delete this occurrence"), pages.occurrenceCancellation);
  assert.equal(linkNamed(occurrence, "Delete entire series"), pages.seriesDeletion);
});

test("the edit form, the delete confirmation, the occurrence form and the occurrence cancellation carry the view and date and Cancel back through the details to the agenda", async (t) => {
  const opened = await household(t);
  const pages = pagesFromAgenda();

  for (const [form, details] of [
    [pages.editForm, pages.details], [pages.deleteConfirmation, pages.details],
    [pages.occurrenceForm, pages.occurrenceDetails], [pages.occurrenceCancellation, pages.occurrenceDetails],
  ]) {
    const page = await pageAt(opened, form);
    const { path, fields } = postedBy(page);
    assert.equal(path, form);
    assert.deepEqual([fieldValues(fields, "month"), fieldValues(fields, "view"), fieldValues(fields, "viewDate")], [["2027-06"], ["agenda"], ["2027-06-20"]], form);
    assert.equal(linkNamed(page, "Cancel"), details, form);
    assert.equal(linkNamed(page, "Return to the calendar"), agenda, form);
    assert.equal(linkNamed(await pageAt(opened, details), "Return to calendar"), agenda, form);
  }
});

test("saving, deleting, saving an occurrence and cancelling an occurrence from the agenda each land on the agenda at its date, with the receipt shown once", async (t) => {
  const opened = await household(t);
  const pages = pagesFromAgenda();
  const send = async (form: string, changes: Record<string, string> = {}) => {
    const { path, fields } = postedBy(await pageAt(opened, form));
    return landing(opened, await opened.post(path, withFields(fields, changes), opened.wall));
  };
  const onAgenda = (receipt: string) => ({ to: agenda + "&saved=…", first: [receipt], again: [] });

  // Moved to another month, the saved event still lands on the agenda it was opened from.
  assert.deepEqual(await send(pages.editForm, { startsAt: "2027-09-01T09:00", endsAt: "2027-09-01T10:00" }), onAgenda("Event saved."));
  assert.deepEqual(await send(pages.occurrenceForm, { title: "Lesson with a guest" }), onAgenda("Occurrence saved."));
  assert.deepEqual(await send(pagesFromAgenda("2027-06-28").occurrenceCancellation), onAgenda("Occurrence cancelled."));
  assert.deepEqual(await send(pages.deleteConfirmation), onAgenda("Event deleted."));
});

test("a series edit and a series deletion with the administrator password land on the agenda, and the series review and a refused series form keep the view and date", async (t) => {
  const opened = await household(t);
  const pages = pagesFromAgenda();
  const keepsReturnView = (page: string, name: string) => {
    const { path, fields } = postedBy(page);
    assert.equal(path, pages.seriesForm, name);
    assert.deepEqual([fieldValues(fields, "view"), fieldValues(fields, "viewDate")], [["agenda"], ["2027-06-20"]], name);
  };
  await opened.changeOccurrence("2027-06-14", { title: "Recital" });

  const { path, fields } = postedBy(await pageAt(opened, pages.seriesForm));
  const wrong = await opened.post(path, withFields(fields, { title: "Piano", password: wrongPassword }), opened.wall);
  assert.equal(wrong.status, 401);
  keepsReturnView(await wrong.text(), "the series form after a wrong password");
  // Tuesdays leave the changed occurrence of June 14 unmatched, so the edit is reviewed first.
  const review = await opened.post(path, withFields(fields, { weekdays: "tuesday", password }), opened.wall);
  assert.equal(review.status, 428);
  const reviewed = await review.text();
  keepsReturnView(reviewed, "the series review");
  keepsReturnView(reviewed.replace(/<form[\s\S]*?<\/form>/, ""), "the series review's Cancel");
  const saved = await opened.post(path, withFields(postedBy(reviewed).fields, { password }), opened.wall);
  assert.deepEqual(await landing(opened, saved), { to: agenda + "&saved=…", first: ["Series saved."], again: [] });

  const deletion = postedBy(await pageAt(opened, pagesFromAgenda("2027-06-22").seriesDeletion));
  const deleted = await opened.post(deletion.path, withFields(deletion.fields, { password }), opened.wall);
  assert.deepEqual(await landing(opened, deleted), { to: agenda + "&saved=…", first: ["Series deleted."], again: [] });
});

test("Cancel on a series form reached from an occurrence that has since been cancelled leads to the agenda at that occurrence's date", async (t) => {
  const opened = await household(t);
  await opened.cancelOccurrence("2027-06-24");

  const page = await pageAt(opened, pagesFromAgenda("2027-06-24").seriesForm);

  assert.equal(linkNamed(page, "Cancel"), "/wall/calendar?view=agenda&date=2027-06-24");
  assert.equal(linkNamed(await pageAt(opened, `/wall/events/edit?event=${lesson}&month=2027-06&occurrence=2027-06-24&scope=series`), "Cancel"),
    "/wall/calendar?month=2027-06");
});

test("the add form opened from the agenda posts back to the agenda at its date, and a refused post shows the form again with both fields kept", async (t) => {
  const opened = await household(t);
  const form = await pageAt(opened, linkNamed(await pageAt(opened, agenda), "Add event"));
  const { path, fields } = postedBy(form);
  assert.deepEqual([fieldValues(fields, "month"), fieldValues(fields, "view"), fieldValues(fields, "viewDate")], [["2027-06"], ["agenda"], ["2027-06-20"]]);
  assert.equal(linkNamed(form, "Cancel"), agenda);

  const refused = await opened.post(path, withFields(fields, { title: "" }), opened.wall);
  assert.equal(refused.status, 400);
  const again = await refused.text();
  assert.deepEqual(postedBy(again).fields.filter(([name]) => name === "view" || name === "viewDate"), [["view", "agenda"], ["viewDate", "2027-06-20"]]);
  assert.equal(linkNamed(again, "Cancel"), agenda);

  const saved = await opened.post(path, withFields(fields, { title: "Swim", startsAt: "2027-08-02T09:00", endsAt: "2027-08-02T10:00" }), opened.wall);
  assert.deepEqual(await landing(opened, saved), { to: agenda + "&saved=…", first: ["Event saved."], again: [] });
});

test("a missing event, a restricted event and a read-only calendar each answer with a page that leads back to the agenda", async (t) => {
  const opened = await household(t);
  const returnLink = (page: string) => linkNamed(page, "Return to calendar");
  const missing = `/wall/events/view?event=00000000-0000-4000-8000-000000000000&${fromAgenda}`;

  assert.equal(returnLink(await pageAt(opened, missing, 404)), agenda);
  const edit = postedBy(await pageAt(opened, pagesFromAgenda().editForm));
  await opened.setAccess("public", false);
  const readOnly = await opened.post(edit.path, edit.fields, opened.wall);
  assert.equal(readOnly.status, 403);
  assert.equal(returnLink(await readOnly.text()), agenda);
  const add = await opened.post("/wall/events", { requestId: crypto.randomUUID(), title: "Swim", month: "2027-06", view: "agenda", viewDate: "2027-06-20" }, opened.wall);
  assert.equal(add.status, 403);
  assert.equal(returnLink(await add.text()), agenda);
  await opened.setAccess("busy-only", true);
  assert.equal(returnLink(await pageAt(opened, pagesFromAgenda().details, 403)), agenda);
});

test("an event address with an unknown view or an invalid date is answered as one with its month alone", async (t) => {
  const opened = await household(t);
  for (const path of ["view", "edit", "delete"]) {
    const monthAlone = await pageAt(opened, `/wall/events/${path}?event=${dentist}&month=2027-06`);
    for (const named of ["view=fortnight&date=2027-06-20", "view=agenda&date=2027-02-30", "view=agenda", "date=2027-06-20", "view=month&date=2027-06-20"]) {
      assert.equal(await pageAt(opened, `/wall/events/${path}?event=${dentist}&month=2027-06&${named}`), monthAlone, `${path} ${named}`);
    }
  }
  const add = await opened.post("/wall/events", {
    requestId: crypto.randomUUID(), title: "Swim", kind: "timed", timezone: "America/Chicago", month: "2027-06",
    view: "fortnight", viewDate: "2027-06-20", startsAt: "2027-08-02T09:00", endsAt: "2027-08-02T10:00", location: "", notes: "",
  }, opened.wall);
  assert.equal((await landing(opened, add)).to, "/wall/calendar?month=2027-08&saved=…");
});

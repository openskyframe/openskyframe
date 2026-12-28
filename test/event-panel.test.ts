// Request-level tests of the calendar behind an event panel (#353): every page of an event form is served with the
// calendar view it leads back to, as that view is now, behind it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { withoutCalendarBehind } from "./panel-markup.ts";
import { fieldValues, lesson, postedBy, seriesHousehold, withFields, wrongPassword, type SeriesHousehold } from "./series-fixture.ts";

/** The calendar behind the panel of a page: the view it is of, its revision, and all of its markup. */
function behind(page: string) {
  const markup = page.slice(withoutCalendarBehind(page).length, page.lastIndexOf("<script>"));
  const [, view] = markup.match(/^<div class="wall-calendar" data-calendar-behind="([^"]*)" inert aria-hidden="true">/) ?? [];
  return { view, revision: markup.match(/ data-calendar-behind-view="[^"]*"[^>]* data-calendar-revision="([^"]+)"/)?.[1], markup };
}

async function pageAt({ send, wall }: SeriesHousehold, address: string) {
  const response = await send(address, wall);
  assert.equal(response.status, 200, address);
  return response.text();
}

test("every page that shows, adds, edits or deletes an event has the calendar view it leads back to behind it, at the revision the view's own snapshot has", async (t) => {
  const opened = await seriesHousehold(t);
  for (const [view, query] of [["2027-06", "month=2027-06"], ["agenda:2027-06-20", "month=2027-06&view=agenda&date=2027-06-20"]]) {
    const snapshot = await (await opened.send(`/wall/snapshot?${query}`, opened.wall)).json() as { revision: string };
    for (const address of [
      `/wall/events/new?${query}`,
      `/wall/events/view?event=${lesson}&${query}&occurrence=2027-06-24`,
      ...["edit", "delete"].flatMap((path) => ["occurrence", "series"].map((scope) =>
        `/wall/events/${path}?event=${lesson}&${query}&occurrence=2027-06-24&scope=${scope}`)),
    ]) {
      const drawn = behind(await pageAt(opened, address));
      assert.equal(drawn.view, view, address);
      assert.match(drawn.markup, /Piano lesson/, address);
      assert.match(drawn.markup, /<nav class="navigation-bar"/, address);
      assert.equal(drawn.revision, snapshot.revision, address);
      // It is no page of its own: nothing that a script looks for on a calendar view, and no way past it.
      assert.doesNotMatch(drawn.markup, /data-paired-calendar|skip-link/, address);
    }
  }
});

test("a form that is refused, and the review of a series edit, are answered with the calendar behind them too", async (t) => {
  const opened = await seriesHousehold(t);
  const form = postedBy(await pageAt(opened, `/wall/events/edit?event=${lesson}&month=2027-06&occurrence=2027-06-24&scope=series`));
  const refused = await opened.post(form.path, withFields(form.fields, { title: "Violin lesson", password: wrongPassword }), opened.wall);
  assert.equal(refused.status, 401);
  const page = await refused.text();
  assert.equal(behind(page).view, "2027-06");
  assert.match(page, /<form [^>]*data-draft-open/);

  // Markup that somebody typed is not taken for the calendar's place.
  const typed = '<div class="wall-calendar" data-calendar-behind="2027-06" inert aria-hidden="true">';
  const add = postedBy(await pageAt(opened, "/wall/events/new?month=2027-06"));
  const answer = await opened.post(add.path, withFields(add.fields, { title: typed, startsAt: "" }), opened.wall);
  assert.equal(answer.status, 400);
  const invalid = await answer.text();
  assert.deepEqual(fieldValues(postedBy(invalid).fields, "title"), [typed]);
  assert.match(behind(invalid).markup, /Piano lesson/);
});

test("a form that was opened and not posted yet says of no draft that it is open", async (t) => {
  const opened = await seriesHousehold(t);
  assert.doesNotMatch(await pageAt(opened, "/wall/events/new?month=2027-06"), /<form [^>]*data-draft-open/);
});

test("an event's details on a wall display that may not edit are over their calendar too, and offer the way back to it alone", async (t) => {
  const opened = await seriesHousehold(t);
  const address = `/wall/events/view?event=${lesson}&month=2027-06&occurrence=2027-06-24`;
  const actionsOf = (page: string) => [...withoutCalendarBehind(page).matchAll(/<a [^>]*>([^<]*)<\/a>/g)].map(([, name]) => name);
  assert.deepEqual(actionsOf(await pageAt(opened, address)),
    ["Edit this occurrence", "Edit entire series", "Delete this occurrence", "Delete entire series", "Return to calendar"]);
  await opened.setAccess("public", false);
  const page = await pageAt(opened, address);
  assert.deepEqual(actionsOf(page), ["Return to calendar"]);
  assert.match(behind(page).markup, /Piano lesson/);
});

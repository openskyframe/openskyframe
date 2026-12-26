// Household profiles on the series fixture's household: profiles added in administration, and what the wall pages
// show of them, read as a wall display reads them.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { withDatabase } from "./recorded-household.ts";
import { fieldValues, linksOf, seriesHousehold, withFields, type Fields, type SeriesHousehold } from "./series-fixture.ts";

export const newEvent = "/wall/events/new?month=2027-06";
export const unknownProfile = "00000000-0000-4000-8000-000000000000";

/** The series fixture's household with profiles added in administration, in the order given. */
export function householdWith(t: TestContext, ...names: string[]) {
  return householdOpenedWith(t, {}, ...names);
}

/** The same household, its application opened with the options given. */
export async function householdOpenedWith(t: TestContext, options: Parameters<typeof seriesHousehold>[1], ...names: string[]) {
  const home = await seriesHousehold(t, options);
  for (const [index, name] of names.entries()) {
    assert.equal((await home.post("/admin/profiles", { name, colour: ["teal", "rose", "moss"][index % 3] }, home.admin)).status, 303, name);
  }
  const page = await (await home.send("/admin/profiles", home.admin)).text();
  /** The identity of the profile with the name given, as the page writes the name. */
  const id = (name: string) => {
    const found = page.match(new RegExp(`profile=([0-9a-f-]+)" aria-label="Edit ${name}"`))?.[1];
    assert.ok(found, name);
    return found;
  };
  /** Posts the add form, opened now, with some of its fields changed. */
  async function add(changes: Record<string, string | string[] | undefined>) {
    const { fields } = await home.open(newEvent);
    return home.post("/wall/events", withFields(fields, changes), home.wall);
  }
  /** The address of the details of the event with the title given, from the month view, and of its edit form. */
  async function addressesOf(title: string, month = "2027-06") {
    const details = linksOf(await home.monthView(month)).find(({ name }) => name === title)?.href;
    assert.ok(details, title);
    return { details, editForm: details.replace("/view?", "/edit?") };
  }
  const details = async (title: string) => (await home.send((await addressesOf(title)).details, home.wall)).text();
  const openEditForm = async (title: string) => home.open((await addressesOf(title)).editForm);
  return { ...home, get app() { return home.app; }, id, add, addressesOf, details, openEditForm };
}

/** The names in a list of profile labels whose accessible name is "For", or nothing when there is no such list. */
export function namesFor(markup: string) {
  const list = markup.match(/<ul class="profile-labels" aria-label="For">(.*?)<\/ul>/s)?.[1];
  return list && Array.from(list.matchAll(/<li[^>]*><span class="profile-label profile-[a-z]+">([^<]+)<\/span><\/li>/g), ([, name]) => name);
}

/** The cards of a month view, a snapshot's calendar or an agenda view that have the title given, each from its start to the next card's. */
export function cardsOf(calendar: string, title: string) {
  return calendar.split("<li>").slice(1).filter((card) => card.includes(`>${title}<`));
}

export function cardOf(calendar: string, title: string) {
  const cards = cardsOf(calendar, title);
  assert.equal(cards.length, 1, `Expected one card for ${title}`);
  return cards[0];
}

/** The profile checkboxes of a form, in order: each one's value, its label as text, and whether it is ticked. */
export function checkboxes(page: string) {
  return Array.from(page.matchAll(/<label class="checkbox"><input type="checkbox" name="profiles" value="([^"]+)"( checked)?>(.*?)<\/label>/g),
    ([, value, ticked, label]) => ({ value, name: label.replace(/<[^>]+>/g, ""), ticked: ticked !== undefined }));
}

export function ticked(page: string) {
  return checkboxes(page).filter((checkbox) => checkbox.ticked).map(({ name }) => name);
}

export function errorOf(page: string) {
  return page.match(/<p class="error" role="alert"[^>]*>([^<]+)<\/p>/)?.[1] ?? "";
}

/** The panel that shows an event as it is now, beside a form that is out of date. */
export function currentEvent(page: string) {
  return page.match(/<div data-reviewed-event>([\s\S]*?)<\/div>/)?.[1] ?? "";
}

export const revisionOf = (fields: Fields) => fieldValues(fields, "revision")[0];

export function assignmentRows(home: Pick<SeriesHousehold, "directory">) {
  return withDatabase(home.directory, (database) => database.prepare("SELECT event_id, profile_id FROM native_calendar_event_profiles").all().length);
}

export async function saved(response: Response | Promise<Response>) {
  const answer = await response;
  assert.equal(answer.status, 303);
}

export async function snapshot(home: Pick<SeriesHousehold, "send" | "wall">, month = "2027-06") {
  const response = await home.send(`/wall/snapshot?month=${month}`, home.wall);
  assert.equal(response.status, 200);
  return response.json() as Promise<Record<string, unknown> & { calendarHtml: string; revision: string; version: number }>;
}

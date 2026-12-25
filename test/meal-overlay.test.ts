import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { updateHoldFile } from "../src/updates.ts";
import { recordedDatabase } from "./database-recording.ts";
import { privateDataDirectory, recordedPasswordCost, recordedWall, withDatabase, writeDatabase } from "./recorded-household.ts";
import { origin, password, postedBy, withFields } from "./series-fixture.ts";

const june = "/wall/calendar?month=2027-06";
const overlay = "/wall/meals/overlay";
// Thursday, June 10, 2027, at noon in America/Chicago.
const thursdayNoon = Date.UTC(2027, 5, 10, 17);

function slotAddress(date: string, slot: string) {
  return `/wall/meals/slot?meal-date=${date}&slot=${slot}`;
}

/** A claimed household in America/Chicago with one paired wall display, no events and an empty meal plan. */
async function overlayHousehold(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  const open = () => openAdministration({ directory, origin, passwordCost: 1024, now: () => thursdayNoon });
  let app = open();
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string> | [string, string][], cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin);

  /** Pairs another wall display and gives its cookie. */
  async function pairDisplay() {
    const display = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0];
    assert.ok(display);
    const code = (await (await send("/wall", display)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1];
    assert.ok(code);
    assert.equal((await post("/admin/displays", { code }, admin)).status, 303);
    return display;
  }
  const wall = await pairDisplay();

  /** Opens a slot's form at an address, fills it with an entry and posts it. */
  async function plan(date: string, slot: string, entry: string, address = slotAddress(date, slot)) {
    const opened = await send(address, wall);
    assert.equal(opened.status, 200, `${date} ${slot}`);
    const { path, fields } = postedBy(await opened.text());
    return post(path, withFields(fields, { entry }), wall);
  }

  return {
    directory, admin, wall, send, post, pairDisplay, plan,
    page: async (path = june, cookie = wall) => (await send(path, cookie)).text(),
    /** Posts the state the meal overlay's control asks for, from the calendar address given. */
    switchOverlay: (state: string, returnTo = june, cookie = wall) => post(overlay, { overlay: state, returnTo }, cookie),
    async addEvent(title: string, startsAt: string, endsAt: string) {
      await post("/admin/calendar", { visibility: "public", wallEditing: "on" }, admin);
      const response = await post("/wall/events", {
        month: "2027-06", requestId: crypto.randomUUID(), kind: "timed", title, location: "", notes: "", timezone: "America/Chicago", startsAt, endsAt,
      }, wall);
      assert.equal(response.status, 303, title);
    },
    restart() {
      app.close();
      app = open();
    },
  };
}

interface ShownMeal {
  slot: string;
  entry: string;
  href?: string;
  label?: string;
}

/** What each date of a month page or snapshot shows: its event titles, and its meals in the list after them. */
function daysShown(page: string) {
  const cells = page.matchAll(/<td>(?:<a [^>]*>)?<time class="day-number"[^>]* datetime="([^"]+)">\d+<\/time>(?:<\/a>)?\s*((?:(?!<\/td>)[\s\S])*)<\/td>/g);
  return Object.fromEntries(Array.from(cells, ([, date, content]) => {
    const events = Array.from(content.matchAll(/<span class="event-title">([^<]+)<\/span>/g), ([, title]) => title);
    const mealList = content.match(/<ul class="meals" aria-label="Meals">(.*?)<\/ul>$/s)?.[1];
    const meals = Array.from((mealList ?? "").matchAll(
      /<li>(?:<a href="([^"]+)" aria-label="([^"]+)">)?<span class="meal-slot-name">([^<]+)<\/span> <span class="meal-entry">([^<]*)<\/span>(?:<\/a>)?<\/li>/g),
    ([, href, label, slot, entry]): ShownMeal => ({ slot, entry, ...(href ? { href: href.replaceAll("&amp;", "&"), label } : {}) }));
    return [date, { events, meals, mealsLast: mealList === undefined || content.trimEnd().endsWith("</ul>") }];
  }));
}

/** The meals of each date that shows any, by date. */
function mealsByDate(page: string) {
  return Object.fromEntries(Object.entries(daysShown(page)).filter(([, { meals }]) => meals.length).map(([date, { meals }]) => [date, meals]));
}

function overlayControl(page: string) {
  const form = page.match(/<form method="post" action="\/wall\/meals\/overlay" class="meal-overlay-switch">(.*?)<\/form>/)?.[1];
  if (!form) return undefined;
  return {
    asks: form.match(/name="overlay" value="([^"]+)"/)?.[1],
    returnTo: form.match(/name="returnTo" value="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&"),
    button: form.match(/<button type="submit"[^>]*>([^<]+)<\/button>/)?.[1],
    pressed: form.match(/<button type="submit" aria-pressed="([^"]+)"/)?.[1],
    // Named apart from the navigation bar's Meals link, its name starting with the word it shows.
    name: form.match(/<button type="submit"[^>]* aria-label="([^"]+)"/)?.[1],
  };
}

function pageRevision(page: string) {
  const revision = page.match(/data-calendar-revision="([^"]+)"/)?.[1];
  assert.ok(revision);
  return revision;
}

function storedOverlay(directory: string) {
  return withDatabase(directory, (database) => database.prepare("SELECT singleton, shown FROM meal_overlay").all().map((row) => ({ ...row })));
}

test("a new household's month view shows no meals and a toggle button named Meals, not pressed, which posts shown and the month it is on", async (t) => {
  const home = await overlayHousehold(t);
  await home.plan("2027-06-10", "dinner", "Tacos");

  const page = await home.page();

  assert.deepEqual(mealsByDate(page), {});
  assert.doesNotMatch(page, /class="meals"/);
  assert.deepEqual(overlayControl(page), { asks: "shown", returnTo: june, button: "Meals", pressed: "false", name: "Meals on the calendar" });
  assert.deepEqual(storedOverlay(home.directory), []);
});

test("posting shown redirects to the same month, which shows each date's filled slots after its events in slot order, and the toggle button Meals is pressed", async (t) => {
  const home = await overlayHousehold(t);
  await home.addEvent("Dentist", "2027-06-10T09:00", "2027-06-10T10:00");
  // Saved out of slot order, so that the order shown is the slots' and not the saves'.
  await home.plan("2027-06-10", "snack", "Apples");
  await home.plan("2027-06-10", "dinner", "Tacos & \"rice\"");
  await home.plan("2027-06-10", "breakfast", "Pancakes");
  await home.plan("2027-06-10", "lunch", "Soup");
  await home.plan("2027-06-21", "dinner", "Pizza");

  const response = await home.switchOverlay("shown");

  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), june);
  const page = await home.page();
  const days = daysShown(page);
  assert.deepEqual(days["2027-06-10"].events, ["Dentist"]);
  assert.deepEqual(days["2027-06-10"].meals.map(({ slot, entry }) => [slot, entry]),
    [["Breakfast", "Pancakes"], ["Lunch", "Soup"], ["Dinner", "Tacos &amp; &quot;rice&quot;"], ["Snack", "Apples"]]);
  assert.ok(days["2027-06-10"].mealsLast, "Expected the meals after the date's events");
  assert.match(page, /<ul class="events">(?:(?!<\/td>)[\s\S])*<\/ul><ul class="meals"/);
  assert.deepEqual(days["2027-06-21"].meals.map(({ slot, entry }) => [slot, entry]), [["Dinner", "Pizza"]]);
  assert.deepEqual(overlayControl(page), { asks: "hidden", returnTo: june, button: "Meals", pressed: "true", name: "Meals on the calendar" });
});

test("posting hidden redirects to the same month with no meals, and the plan page still shows every entry", async (t) => {
  const home = await overlayHousehold(t);
  await home.plan("2027-06-10", "dinner", "Tacos");
  await home.plan("2027-06-12", "lunch", "Soup");
  await home.switchOverlay("shown");

  const response = await home.switchOverlay("hidden");

  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), june);
  const page = await home.page();
  assert.deepEqual(mealsByDate(page), {});
  assert.equal(overlayControl(page)?.pressed, "false");
  const plan = await home.page("/wall/meals?week=2027-06-10");
  assert.match(plan, /<span class="meal-slot-name">Dinner<\/span> <span class="meal-entry">Tacos<\/span>/);
  assert.match(plan, /<span class="meal-slot-name">Lunch<\/span> <span class="meal-entry">Soup<\/span>/);
});

test("the control returns to the calendar address it was pressed on, and to the calendar's own address when it names another", async (t) => {
  const home = await overlayHousehold(t);

  for (const [returnTo, expected] of [
    ["/wall/calendar?month=2027-09", "/wall/calendar?month=2027-09"], ["/wall/calendar", "/wall/calendar"],
    ["/wall/meals", "/wall/calendar"], ["https://elsewhere.example/wall/calendar", "/wall/calendar"], ["//elsewhere.example/wall/calendar", "/wall/calendar"],
  ]) {
    const response = await home.switchOverlay("shown", returnTo);
    assert.equal(response.status, 303, returnTo);
    assert.equal(response.headers.get("location"), expected, returnTo);
  }
  // The control of a month view opened with no month returns to that address.
  assert.equal(overlayControl(await home.page("/wall/calendar"))?.returnTo, "/wall/calendar");
});

test("posting the state the household already has stores nothing and is answered with the same redirect", async (t) => {
  const home = await overlayHousehold(t);

  const hiddenAgain = await home.switchOverlay("hidden");

  assert.equal(hiddenAgain.status, 303);
  assert.equal(hiddenAgain.headers.get("location"), june);
  assert.deepEqual(storedOverlay(home.directory), []);
  await home.switchOverlay("shown");
  const stored = storedOverlay(home.directory);
  const shownAgain = await home.switchOverlay("shown");
  assert.equal(shownAgain.status, 303);
  assert.equal(shownAgain.headers.get("location"), june);
  assert.deepEqual(storedOverlay(home.directory), stored);
  assert.deepEqual(stored, [{ singleton: 1, shown: 1 }]);
});

test("a post that asks for neither state, or for both, is refused with status 400 and nothing stored", async (t) => {
  const home = await overlayHousehold(t);

  const posts: [string, string][][] = [[["overlay", "on"]], [], [["overlay", "shown"], ["overlay", "hidden"]]];
  for (const fields of posts) {
    const response = await home.post(overlay, fields, home.wall);
    assert.equal(response.status, 400, JSON.stringify(fields));
    const page = await response.text();
    assert.match(page, /id="page-error"[^>]*>Choose whether to show meals on the calendar or hide them. Nothing was changed.</);
    assert.match(page, /<a href="\/wall\/calendar">Return to calendar<\/a>/);
  }
  assert.deepEqual(storedOverlay(home.directory), []);
});

test("the control posted while writes are paused is refused with status 503 and nothing stored", async (t) => {
  const home = await overlayHousehold(t);
  writeFileSync(join(home.directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: thursdayNoon }), { mode: 0o600 });

  const response = await home.switchOverlay("shown");

  assert.equal(response.status, 503);
  assert.deepEqual(storedOverlay(home.directory), []);
});

test("the setting is the same for a second paired wall display, and after the store is closed and opened again", async (t) => {
  const home = await overlayHousehold(t);
  await home.plan("2027-06-10", "dinner", "Tacos");
  const second = await home.pairDisplay();

  await home.switchOverlay("shown");

  const expected = { "2027-06-10": [{ slot: "Dinner", entry: "Tacos" }] };
  const withoutLinks = (page: string) => Object.fromEntries(Object.entries(mealsByDate(page))
    .map(([date, meals]) => [date, meals.map(({ slot, entry }) => ({ slot, entry }))]));
  assert.deepEqual(withoutLinks(await home.page(june, second)), expected);
  home.restart();
  assert.deepEqual(withoutLinks(await home.page()), expected);
  assert.deepEqual(withoutLinks(await home.page(june, second)), expected);
  // Hidden from the second display, it is hidden on the first.
  await home.switchOverlay("hidden", june, second);
  assert.deepEqual(mealsByDate(await home.page()), {});
});

test("the overlay control is refused for a wall display that is not paired, one waiting for approval, and one whose pairing was revoked", async (t) => {
  const home = await overlayHousehold(t);
  const waiting = (await home.post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(waiting);
  const revoked = await home.pairDisplay();
  const admin = await (await home.send("/admin", home.admin)).text();
  const displayIds = Array.from(admin.matchAll(/name="displayId" value="(\d+)"/g), ([, id]) => id);
  assert.equal((await home.post("/admin/displays/revoke", { displayId: displayIds.at(-1) ?? "" }, home.admin)).status, 303);

  for (const [who, cookie] of [["no display", ""], ["waiting", waiting], ["revoked", revoked]]) {
    const response = await home.switchOverlay("shown", june, cookie);
    assert.equal(response.status, 403, who);
    assert.match(await response.text(), /Display access required/, who);
  }
  assert.deepEqual(storedOverlay(home.directory), []);
  assert.equal(overlayControl(await home.page())?.pressed, "false");
});

test("empty slots are not rendered in the month view: neither a slot never saved nor one that was cleared", async (t) => {
  const home = await overlayHousehold(t);
  await home.plan("2027-06-10", "dinner", "Tacos");
  await home.plan("2027-06-11", "lunch", "Soup");
  await home.plan("2027-06-11", "lunch", "   ");
  await home.switchOverlay("shown");

  const days = daysShown(await home.page());

  assert.deepEqual(days["2027-06-10"].meals.map(({ slot }) => slot), ["Dinner"]);
  assert.deepEqual(days["2027-06-11"].meals, []);
  assert.deepEqual(Object.keys(mealsByDate(await home.page())), ["2027-06-10"]);
  assert.doesNotMatch(await home.page(), /meal-entry empty/);
});

test("a meal in the month view is marked as a meal by its slot's name and its own list, and has none of the markup of an event", async (t) => {
  const home = await overlayHousehold(t);
  await home.addEvent("Dinner with friends", "2027-06-10T18:00", "2027-06-10T20:00");
  await home.plan("2027-06-10", "dinner", "Tacos");
  await home.switchOverlay("shown");

  const page = await home.page();

  const cell = page.match(/datetime="2027-06-10">10<\/time>((?:(?!<\/td>)[\s\S])*)<\/td>/)?.[1] ?? "";
  const meals = cell.match(/<ul class="meals" aria-label="Meals">(.*?)<\/ul>/s)?.[1] ?? "";
  assert.match(meals, /<span class="meal-slot-name">Dinner<\/span> <span class="meal-entry">Tacos<\/span>/);
  assert.doesNotMatch(meals, /<strong>|event-title|event-timing|<details|<time/);
  const events = cell.match(/<ul class="events">(.*?)<\/ul>/s)?.[1] ?? "";
  assert.doesNotMatch(events, /Tacos|meal-/);
});

test("each meal in the live month view links to its slot form, named by its slot, its entry and its date, and saving or cancelling that form returns to the month", async (t) => {
  const home = await overlayHousehold(t);
  await home.plan("2027-07-02", "dinner", "Tacos");
  await home.switchOverlay("shown");
  const july = "/wall/calendar?month=2027-07";

  const [meal] = mealsByDate(await home.page(july))["2027-07-02"];

  // The form's address carries the month as the meals pages carry a calendar view, and says it was opened from it.
  assert.equal(meal.href, `${slotAddress("2027-07-02", "dinner")}&from=calendar&month=2027-07`);
  assert.equal(meal.label, "Dinner, Tacos, Friday, July 2");
  const form = await home.page(meal.href);
  assert.match(form, new RegExp(`<a class="cancel" href="${july.replace(/[?]/g, "\\?")}">Cancel</a>`));
  const saved = await home.plan("2027-07-02", "dinner", "Pizza", meal.href);
  assert.equal(saved.status, 303);
  assert.equal(saved.headers.get("location"), july);
  assert.equal(mealsByDate(await home.page(july))["2027-07-02"][0].entry, "Pizza");
  // An unchanged save returns there too, and a form whose address carries no view a wall display can show returns to
  // the calendar's own address.
  const unchanged = await home.plan("2027-07-02", "dinner", "Pizza", meal.href);
  assert.equal(unchanged.headers.get("location"), july);
  for (const carried of ["month=//elsewhere.example", "view=week&date=https://elsewhere.example/", "returnTo=https%3A%2F%2Felsewhere.example%2F"]) {
    const elsewhere = await home.plan("2027-07-02", "dinner", "Soup", `${slotAddress("2027-07-02", "dinner")}&from=calendar&${carried}`);
    assert.equal(elsewhere.headers.get("location"), "/wall/calendar", carried);
  }
  // A form opened from the plan returns to the plan's week, as before.
  const fromPlan = await home.plan("2027-07-02", "dinner", "Tacos");
  assert.equal(fromPlan.headers.get("location"), "/wall/meals?week=2027-06-27");
});

test("a slot form opened from the month view keeps the month to return to when a save is refused as stale or invalid", async (t) => {
  const home = await overlayHousehold(t);
  await home.plan("2027-06-10", "dinner", "Tacos");
  await home.switchOverlay("shown");
  const [meal] = mealsByDate(await home.page())["2027-06-10"];
  const opened = postedBy(await home.page(meal.href));
  await home.plan("2027-06-10", "dinner", "Pizza");

  const stale = await home.post(opened.path, withFields(opened.fields, { entry: "Soup" }), home.wall);

  assert.equal(stale.status, 409);
  const page = await stale.text();
  const again = postedBy(page);
  assert.equal(again.path, meal.href);
  assert.match(page, /<a class="cancel" href="\/wall\/calendar\?month=2027-06">Cancel<\/a>/);
  const current = postedBy(await home.page(meal.href));
  const refused = await home.post(current.path, withFields(current.fields, { entry: "x".repeat(201) }), home.wall);
  assert.equal(refused.status, 400);
  assert.equal(postedBy(await refused.text()).path, meal.href);
  const savedAfterReview = await home.post(again.path, again.fields, home.wall);
  assert.equal(savedAfterReview.headers.get("location"), june);
});

test("with the overlay shown, meals are rendered when the native calendar's visibility is hidden and when it is busy-only, and the control is there when wall editing is not permitted", async (t) => {
  const home = await overlayHousehold(t);
  await home.addEvent("Dentist", "2027-06-10T09:00", "2027-06-10T10:00");
  await home.plan("2027-06-10", "dinner", "Tacos");
  await home.switchOverlay("shown");

  for (const visibility of ["hidden", "busy-only", "public"]) {
    assert.equal((await home.post("/admin/calendar", { visibility }, home.admin)).status, 303, visibility);
    const page = await home.page();
    assert.match(page, /Calendar read-only/, visibility);
    assert.deepEqual(mealsByDate(page)["2027-06-10"]?.map(({ slot, entry }) => [slot, entry]), [["Dinner", "Tacos"]], visibility);
    assert.equal(overlayControl(page)?.pressed, "true", visibility);
  }
  await home.switchOverlay("hidden");
  assert.equal(overlayControl(await home.page())?.pressed, "false");
});

test("the calendar revision of a month changes when a shown entry in it is saved or cleared and when the setting changes, and not when an entry is saved while the overlay is hidden", async (t) => {
  const home = await overlayHousehold(t);
  const revisions = async () => {
    const reply = await (await home.send("/wall/snapshot?month=2027-06", home.wall)).json() as { revision: string };
    const page = pageRevision(await home.page());
    assert.equal(reply.revision, page, "Expected the snapshot reply to repeat the month view's revision");
    return page;
  };
  const initial = await revisions();

  await home.plan("2027-06-10", "dinner", "Tacos");
  assert.equal(await revisions(), initial, "Expected no change for an entry saved while the overlay is hidden");
  await home.switchOverlay("shown");
  const shown = await revisions();
  assert.notEqual(shown, initial, "Expected a change when the overlay is shown");
  await home.plan("2027-06-10", "dinner", "Pizza");
  const changed = await revisions();
  assert.notEqual(changed, shown, "Expected a change when a shown entry is saved");
  await home.plan("2027-06-10", "dinner", "");
  const cleared = await revisions();
  assert.notEqual(cleared, changed, "Expected a change when a shown entry is cleared");
  // An entry in another month is not shown in June, and leaves June's revision as it is.
  await home.plan("2027-07-01", "lunch", "Soup");
  assert.equal(await revisions(), cleared);
  await home.switchOverlay("hidden");
  assert.equal(await revisions(), initial, "Expected the revision of the hidden overlay again");
});

test("a snapshot reply for a month with the overlay shown carries the meals in its calendar content without links, and keeps its keys and its version", async (t) => {
  const home = await overlayHousehold(t);
  await home.addEvent("Dentist", "2027-06-10T09:00", "2027-06-10T10:00");
  await home.plan("2027-06-10", "dinner", "Tacos");
  await home.plan("2027-06-10", "breakfast", "Pancakes");
  const hidden = await (await home.send("/wall/snapshot?month=2027-06", home.wall)).json() as Record<string, unknown>;
  await home.switchOverlay("shown");

  const reply = await (await home.send("/wall/snapshot?month=2027-06", home.wall)).json() as Record<string, unknown>;

  assert.deepEqual(Object.keys(reply), Object.keys(hidden));
  assert.equal(reply.version, 1);
  assert.equal(typeof reply.calendarHtml, "string");
  const calendarHtml = String(reply.calendarHtml);
  assert.deepEqual(mealsByDate(calendarHtml), { "2027-06-10": [{ slot: "Breakfast", entry: "Pancakes" }, { slot: "Dinner", entry: "Tacos" }] });
  assert.deepEqual(daysShown(calendarHtml)["2027-06-10"].events, ["Dentist"]);
  assert.doesNotMatch(calendarHtml, /<a\b|<form|<button|aria-pressed|Show meals|Hide meals/);
  assert.doesNotMatch(String(hidden.calendarHtml), /class="meals"/);
});

test("a database at the schema version before the meal overlay is brought forward at start with meals hidden and every saved entry kept", async (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-18"));
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());
  const send = (path: string) => app.handle(new Request(origin + path, { headers: { Cookie: recordedWall } }));

  const page = await (await send(june)).text();

  assert.deepEqual(mealsByDate(page), {});
  assert.equal(overlayControl(page)?.pressed, "false");
  assert.deepEqual(withDatabase(directory, (database) => database.prepare("SELECT date, slot, entry FROM meal_slots ORDER BY date, slot").all().map((row) => ({ ...row }))), [
    { date: "2027-06-06", slot: "breakfast", entry: "Pancakes" },
    { date: "2027-06-10", slot: "dinner", entry: "Tacos, rice and salad" },
    { date: "2027-06-10", slot: "lunch", entry: null },
  ]);
  const switched = await app.handle(new Request(origin + overlay, {
    method: "POST", headers: { Origin: origin, Cookie: recordedWall }, body: new URLSearchParams({ overlay: "shown", returnTo: june }),
  }));
  assert.equal(switched.status, 303);
  assert.deepEqual(Object.fromEntries(Object.entries(mealsByDate(await (await send(june)).text()))
    .map(([date, meals]) => [date, meals.map(({ slot, entry }) => `${slot}: ${entry}`)])), {
    "2027-06-06": ["Breakfast: Pancakes"], "2027-06-10": ["Dinner: Tacos, rice and salad"],
  });
});

test("the recorded database at the schema version of the meal overlay shows its meals on the month view", async (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-19"));
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());

  const page = await (await app.handle(new Request(origin + june, { headers: { Cookie: recordedWall } }))).text();

  assert.deepEqual(Object.keys(mealsByDate(page)), ["2027-06-06", "2027-06-10"]);
  assert.equal(overlayControl(page)?.pressed, "true");
});

// --- The meal overlay beside spec #81's calendar views (owner's ruling on the spec #86 flow-down: month view only) ---

test("with the overlay shown, the week, day and agenda views draw no meal and no control to show or hide them, and their snapshot replies carry no meal, until #179", async (t) => {
  const home = await overlayHousehold(t);
  await home.plan("2027-06-10", "dinner", "Tacos");
  await home.switchOverlay("shown");
  assert.equal(mealsByDate(await home.page())["2027-06-10"]?.[0].entry, "Tacos");

  for (const view of ["week", "day", "agenda"]) {
    for (const query of [`view=${view}&date=2027-06-10`, `view=${view}`]) {
      const page = await home.page(`/wall/calendar?${query}`);
      assert.equal(overlayControl(page), undefined, query);
      assert.doesNotMatch(page, /class="meals"|Tacos/, query);
      const reply = await (await home.send(`/wall/snapshot?${query}`, home.wall)).json() as { calendarHtml: string };
      assert.doesNotMatch(reply.calendarHtml, /class="meals"|Tacos/, query);
    }
  }
});

test("the overlay's control posted with the address of a week, day or agenda view returns there, with or without its date", async (t) => {
  const home = await overlayHousehold(t);
  for (const returnTo of [
    "/wall/calendar?view=week&date=2027-06-23", "/wall/calendar?view=day&date=2027-06-23", "/wall/calendar?view=agenda&date=2027-06-23",
    "/wall/calendar?view=week", "/wall/calendar?view=day", "/wall/calendar?view=agenda",
  ]) {
    const response = await home.switchOverlay("shown", returnTo);
    assert.equal(response.status, 303, returnTo);
    assert.equal(response.headers.get("location"), returnTo);
  }
});

test("a crowded date's meals sit outside its capped entries: they count neither toward the three entries it draws nor in its \"+N more\", and every meal is shown (#135)", async (t) => {
  const home = await overlayHousehold(t);
  for (let hour = 8; hour < 15; hour++) {
    await home.addEvent(`Errand ${hour - 7}`, `2027-06-23T${String(hour).padStart(2, "0")}:00`, `2027-06-23T${String(hour).padStart(2, "0")}:30`);
  }
  for (const slot of ["breakfast", "lunch", "dinner", "snack"]) await home.plan("2027-06-23", slot, `${slot} entry`);
  await home.switchOverlay("shown");

  const page = await home.page();
  const cell = page.match(/datetime="2027-06-23">23<\/time><\/a>((?:(?!<\/td>)[\s\S])*)<\/td>/)?.[1] ?? "";
  const entries = cell.match(/<ul class="events">(.*?)<\/ul>/s)?.[1] ?? "";
  // It writes all seven errands, of which it draws two, and "+5 more" (#134).
  assert.equal(entries.match(/<li\b/g)?.length, 8);
  assert.equal(entries.match(/<li\b(?![^>]* hidden="")/g)?.length, 3);
  assert.match(entries, /\+5 more/);
  assert.doesNotMatch(entries, /entry/);
  assert.deepEqual(daysShown(page)["2027-06-23"].meals.map(({ slot }) => slot), ["Breakfast", "Lunch", "Dinner", "Snack"]);
});

test("the overlay's control is a toggle button named Meals beside the view selector, which posts the switch with no script and is pressed while the overlay is shown (owner's decision on the spec #86 flow-down)", async (t) => {
  const home = await overlayHousehold(t);
  for (const [shown, pressed, asks] of [[false, "false", "shown"], [true, "true", "hidden"]] as const) {
    if (shown) await home.switchOverlay("shown");
    const page = await home.page();
    const toolbar = page.match(/<nav aria-label="Calendar navigation">([\s\S]*?)<\/nav>/)?.[1] ?? "";
    // The view selector's group, then the toggle, then the month steps.
    assert.match(toolbar, /<span class="view-selector" role="group" aria-label="Calendar view">[\s\S]*?<\/span>\s*<form method="post" action="\/wall\/meals\/overlay" class="meal-overlay-switch">[\s\S]*?<\/form>\s*<span class="month-steps">/);
    const form = toolbar.match(/<form method="post" action="\/wall\/meals\/overlay" class="meal-overlay-switch">([\s\S]*?)<\/form>/)?.[1] ?? "";
    assert.equal(form, `<input type="hidden" name="overlay" value="${asks}"><input type="hidden" name="returnTo" value="/wall/calendar?month=2027-06"><button type="submit" aria-pressed="${pressed}" aria-label="Meals on the calendar">Meals</button>`);
  }
});

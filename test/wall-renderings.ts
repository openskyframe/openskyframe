import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mock } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { disconnectedCalendarPage } from "../src/calendar-view.ts";
import { updateHoldFile } from "../src/updates.ts";
import { pressed } from "./layout-editor-form.ts";

const origin = "https://192.168.50.20:8443";
const password = "window garden night lamp";
const dentist = "3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b";
const eventQuery = `event=${dentist}&month=2027-06`;
const lesson = "5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e";
const occurrenceQuery = `event=${lesson}&month=2027-07&occurrence=2027-07-14`;
const noEvent = "00000000-0000-4000-8000-000000000000";
const noEventQuery = `event=${noEvent}&month=2027-06`;
const swimming = "8e7d6c5b-4a3f-4e2d-9c1b-0a9f8e7d6c5b";
const parent = "3b7e2c90-5d14-4f6a-9e21-8c0d4a6f1b57";
const teen = "c41f8a2e-7b63-4d09-a5e8-2f9d6b0c3e71";
const grandparent = "9f0e1d2c-3b4a-4596-8778-695a4b3c2d1e";
const holiday = "7a1c9d2e-0b3f-4c5d-8e6f-2a3b4c5d6e7f";
const wateredPlants = "a7b8c9d0-e1f2-4a3b-9c4d-5e6f7a8b9c0d";
const sweptKitchen = "d0e1f2a3-b4c5-4d6e-8f7a-8b9c0d1e2f3a";

/**
 * Removes what differs between two runs on purpose: inline script text and inline style text, so that neither a
 * script nor a styling change touches a recorded page, and the values the server draws at random, which
 * are an add form's request id, a pairing code, a chore definition's identity, the revision of an event or a list that
 * was changed through the server, and the revision of a week of the meal plan, which is drawn from its slots' revisions.
 */
export function comparable(page: string) {
  return page
    .replace(/(<script(?![^>]*\ssrc=)[^>]*>)[\s\S]*?(<\/script>)/g, "$1$2")
    .replace(/(<style[^>]*>)[\s\S]*?(<\/style>)/g, "$1$2")
    .replace(/(name="requestId" value=")[0-9a-f-]{36}"/, '$1random"')
    .replace(/(name="chore" value=")[0-9a-f-]{36}"/g, '$1random"')
    .replace(/(data-revision="|data-lists-revision="|name="revision" value=")[0-9a-f-]{36}(?=[".])/g, "$1random")
    .replace(/(data-meal-plan-revision=")[\w-]{43}(?=[".])/g, "$1random")
    .replace(/(<output[^>]*><code>)[A-F0-9-]{14}(<\/code>)/, "$1RANDOM$2");
}

/**
 * Removes from a change reply the values the server draws at random: the token of the receipt an applied change is
 * given, and the revision of a list that was changed through the server.
 */
export function comparableChangeReply(reply: string) {
  return reply.replace(/(&saved=)[0-9a-f-]{36}"/, '$1random"').replace(/("revision":")[0-9a-f-]{36}"/, '$1random"');
}

/** A script of a page: its address, or how it opens when it is inline, and its text. */
export type PageScript = { script: string; text: string };

/**
 * Every wall page, every kind of snapshot reply, every change reply and the current-state reply of an event, a list
 * and a meal slot, for one fixed household on one fixed day,
 * each exactly as the server sends it apart from what `comparable` and `comparableChangeReply` remove. And the scripts
 * of each page, which `comparable` leaves out.
 */
export async function wallRenderings() {
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 5, 10, 17) });
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  let app = openAdministration({ directory, origin });
  try {
    const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
    const post = (path: string, fields: Record<string, string> | [string, string][], cookie = "") => app.handle(new Request(origin + path, {
      method: "POST",
      headers: { Origin: origin, Cookie: cookie },
      body: new URLSearchParams(fields),
    }));
    const cookie = (response: Response) => response.headers.get("set-cookie")?.split(";")[0] ?? "";
    const pages: Record<string, string> = {};
    const replies: Record<string, string> = {};
    const scripts: Record<string, PageScript[]> = {};
    const keepPage = async (name: string, text: string) => {
      pages[name] = comparable(text);
      scripts[name] = await Promise.all(Array.from(text.matchAll(/(<script[^>]*>)([\s\S]*?)<\/script>/g), async ([, script, inline]) => {
        const address = / src="([^"]+)"/.exec(script)?.[1];
        if (address === undefined) return { script, text: inline };
        const sent = await send(address);
        assert.equal(sent.status, 200, address);
        return { script: address, text: await sent.text() };
      }));
    };
    const page = async (name: string, response: Response | Promise<Response>, status = 200) => {
      const sent = await response;
      assert.equal(sent.status, status, name);
      await keepPage(name, await sent.text());
    };
    const changeReplies: Record<string, string> = {};
    // A change as the wall display's script sends it: the form's fields, posted asking for JSON.
    const change = async (name: string, path: string, fields: Record<string, string>, status: number) => {
      const sent = await app.handle(new Request(origin + path, {
        method: "POST", headers: { Origin: origin, Cookie: wall, Accept: "application/json" }, body: new URLSearchParams(fields),
      }));
      assert.equal(sent.status, status, name);
      changeReplies[name] = comparableChangeReply(await sent.text());
    };
    // A request for the current event as the wall display's script sends it: a GET to a form's own address, asking for JSON.
    const askForCurrentEvent = async (name: string, path: string) => {
      const sent = await app.handle(new Request(origin + path, { headers: { Cookie: wall, Accept: "application/json" } }));
      assert.equal(sent.status, 409, name);
      changeReplies[name] = comparableChangeReply(await sent.text());
    };
    const reply = async (name: string, query: string) => {
      const sent = await send("/wall/snapshot?" + query, wall);
      assert.equal(sent.status, 200, name);
      replies[name] = await sent.text();
    };

    await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
    const admin = cookie(await post("/sign-in", { password }));
    await page("connect", send("/wall"));
    await page("display-access-required", send("/wall/calendar"), 403);
    const wall = cookie(await post("/wall/connect", { serverUrl: origin + "/" }));
    const waiting = await send("/wall", wall);
    const waitingPage = await waiting.clone().text();
    await page("pairing-code", waiting);
    await post("/admin/displays", { code: waitingPage.match(/<code>([A-F0-9-]+)<\/code>/)?.[1] ?? "" }, admin);
    await post("/admin/calendar", { visibility: "public", wallEditing: "on" }, admin);

    const database = new DatabaseSync(join(directory, "household.sqlite3"));
    try {
      database.exec(`
        INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
        VALUES ('${dentist}', 'timed', '2027-06-10T19:00:00.000Z', '2027-06-10T20:00:00.000Z',
                'Dentist & "checkup"', 'Bring <forms>', 'Main Street', 'America/Chicago'),
               ('${holiday}', 'all-day', '2027-06-21', '2027-06-22', 'School holiday', '', '', NULL);
        -- Thursday August 12, 2027, for the day view: three timed events that chain, a night shift that continues
        -- from the day before, stargazing that continues into the next day, a fair all day and a camping trip of 30 hours.
        INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
        VALUES ('1a2b3c4d-0001-4e5f-8a9b-0c1d2e3f4a51', 'timed', '2027-08-12T14:00:00.000Z', '2027-08-12T15:30:00.000Z', 'Swimming', 'Bring goggles', '', 'America/Chicago'),
               ('1a2b3c4d-0002-4e5f-8a9b-0c1d2e3f4a52', 'timed', '2027-08-12T15:00:00.000Z', '2027-08-12T16:00:00.000Z', 'Optician', '', 'Main Street', 'America/Chicago'),
               ('1a2b3c4d-0003-4e5f-8a9b-0c1d2e3f4a53', 'timed', '2027-08-12T15:15:00.000Z', '2027-08-12T15:45:00.000Z', 'Call with school', '', '', 'America/Chicago'),
               ('1a2b3c4d-0004-4e5f-8a9b-0c1d2e3f4a54', 'timed', '2027-08-12T03:00:00.000Z', '2027-08-12T06:00:00.000Z', 'Night shift', '', '', 'America/Chicago'),
               ('1a2b3c4d-0005-4e5f-8a9b-0c1d2e3f4a55', 'timed', '2027-08-13T04:00:00.000Z', '2027-08-13T06:00:00.000Z', 'Stargazing', '', '', 'America/Chicago'),
               ('1a2b3c4d-0006-4e5f-8a9b-0c1d2e3f4a56', 'all-day', '2027-08-12', '2027-08-13', 'Summer fair', '', '', NULL),
               ('1a2b3c4d-0007-4e5f-8a9b-0c1d2e3f4a57', 'timed', '2027-08-12T13:00:00.000Z', '2027-08-13T19:00:00.000Z', 'Camping trip', '', 'Lake', 'America/Chicago');
        -- The rest of the week of August 8, 2027, for the week view: a beach holiday that began the week before, a
        -- visit from Monday to Wednesday, and four more all-day events on Tuesday, which has five.
        INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
        VALUES ('1a2b3c4d-0008-4e5f-8a9b-0c1d2e3f4a58', 'all-day', '2027-08-06', '2027-08-10', 'Beach holiday', '', '', NULL),
               ('1a2b3c4d-0009-4e5f-8a9b-0c1d2e3f4a59', 'all-day', '2027-08-09', '2027-08-12', 'Grandparents visit', '', '', NULL),
               ('1a2b3c4d-0010-4e5f-8a9b-0c1d2e3f4a60', 'all-day', '2027-08-10', '2027-08-11', 'Bin day', '', '', NULL),
               ('1a2b3c4d-0011-4e5f-8a9b-0c1d2e3f4a61', 'all-day', '2027-08-10', '2027-08-11', 'Library books due', '', '', NULL),
               ('1a2b3c4d-0012-4e5f-8a9b-0c1d2e3f4a62', 'all-day', '2027-08-10', '2027-08-11', 'Plant sale', '', '', NULL),
               ('1a2b3c4d-0013-4e5f-8a9b-0c1d2e3f4a63', 'all-day', '2027-08-10', '2027-08-11', 'Street party', '', '', NULL);
        -- Two series, both from July 2027 so that June shows single events only: a lesson on Mondays and Wednesdays
        -- from 4:00 PM to 5:00 PM in America/Chicago until July 21, and a birthday every year.
        INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone,
          recurrence_frequency, recurrence_weekdays, recurrence_end_date, recurrence_count)
        VALUES ('${lesson}', 'timed', '2027-07-05T21:00:00.000Z', '2027-07-05T22:00:00.000Z',
                'Piano lesson', 'Bring the blue book', '', 'America/Chicago', 'weekly', 'monday,wednesday', '2027-07-21', NULL),
               ('9c8b7a6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d', 'all-day', '2027-07-10', '2027-07-11', 'Birthday', '', '', NULL,
                'yearly', NULL, NULL, NULL);
      `);
    } finally {
      database.close();
    }

    await page("month-view", send("/wall/calendar?month=2027-06", wall));
    // The same month in calendar-only mode, stored directly under a fixed revision so that the page's revision is
    // the same on every run; then the household has stored no layout again, as before.
    const layoutTable = (statements: string) => {
      const opened = new DatabaseSync(join(directory, "household.sqlite3"));
      try {
        opened.exec(statements);
      } finally {
        opened.close();
      }
    };
    layoutTable("INSERT INTO wall_layout (singleton, navigation_position, calendar_only, revision) VALUES (1, 'bottom', 1, 'calendar-only')");
    await page("month-view-calendar-only", send("/wall/calendar?month=2027-06", wall));
    layoutTable("DELETE FROM wall_layout");
    // Lists: the index with none, then with two, one of which has items in the order they were added and one checked.
    await page("lists-index-empty", send("/wall/lists", wall));
    const groceries = "6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d";
    for (const [requestId, name] of [[groceries, "Groceries & \"essentials\""], ["1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b", "Packing"]]) {
      assert.equal((await post("/wall/lists", { requestId, name }, wall)).status, 303, name);
    }
    const eggs = "5c6d7e8f-9a0b-4c1d-8e2f-3a4b5c6d7e8f";
    for (const [requestId, text] of [["3a4b5c6d-7e8f-4a9b-8c0d-1e2f3a4b5c6d", "Milk"], ["4b5c6d7e-8f9a-4b0c-9d1e-2f3a4b5c6d7e", "Bread <wholemeal>"],
      [eggs, "Eggs & \"free range\""]]) {
      assert.equal((await post("/wall/lists/items", { list: groceries, requestId, text }, wall)).status, 303, text);
    }
    // One item checked off, so that the list page shows both of its sections.
    assert.equal((await post("/wall/lists/items/check", { list: groceries, item: eggs }, wall)).status, 303);
    await page("lists-index", send("/wall/lists", wall));
    await page("list-page", send(`/wall/lists/view?list=${groceries}`, wall));
    // The lists widget, stored directly under a fixed revision: in the left region, one for Groceries, one for Packing,
    // which has no items, and one for a list that was deleted; and the snapshot reply, which holds nothing of them
    // but their title. Then the household has stored no layout again, as before.
    layoutTable(`
      INSERT INTO wall_layout (singleton, navigation_position, calendar_only, revision) VALUES (1, 'bottom', 0, 'lists-widget');
      INSERT INTO wall_layout_region (region, turned_on, size) VALUES ('top', 0, 'medium'), ('right', 0, 'medium'), ('bottom', 0, 'medium'), ('left', 1, 'medium');
      INSERT INTO wall_widget_placement (region, position, type, size, options) VALUES
        ('left', 0, 'lists', 'medium', '{"list":"${groceries}"}'),
        ('left', 1, 'lists', 'small', '{"list":"1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b"}'),
        ('left', 2, 'lists', 'small', '{"list":"${noEvent}"}');`);
    await page("month-view-with-lists-widgets", send("/wall/calendar?month=2027-06", wall));
    await reply("lists-widgets", "month=2027-06");
    layoutTable("DELETE FROM wall_widget_placement; DELETE FROM wall_layout_region; DELETE FROM wall_layout");
    // The forms that rename a list and edit an item, then each after a save from a page that held an older revision.
    const milk = "3a4b5c6d-7e8f-4a9b-8c0d-1e2f3a4b5c6d";
    await page("rename-list-form", send(`/wall/lists/rename?list=${groceries}`, wall));
    await page("item-form", send(`/wall/lists/items/edit?list=${groceries}&item=${milk}`, wall));
    await page("rename-list-form-after-stale-save",
      post("/wall/lists/rename", { list: groceries, revision: "out-of-date", name: "Saturday <market>" }, wall), 409);
    await page("item-form-after-stale-save",
      post("/wall/lists/items/edit", { list: groceries, item: milk, revision: "out-of-date", text: "2 litres of \"milk\"" }, wall), 409);
    // The rename and item forms as the wall display's script sends them: refused because the list changed, refused
    // as invalid, and about an item that is not there; and the rename form's request for the list as it is now.
    const renaming = { list: groceries, revision: "out-of-date", name: "Saturday <market>" };
    const editing = { list: groceries, item: milk, revision: "out-of-date", text: "2 litres of \"milk\"" };
    await change("rename-list-form-stale", "/wall/lists/rename?list=" + groceries, renaming, 409);
    await change("item-form-stale", `/wall/lists/items/edit?list=${groceries}&item=${milk}`, editing, 409);
    await askForCurrentEvent("rename-list-form-current-list", "/wall/lists/rename?list=" + groceries);
    // The list's revision as the rename form's request for the list as it is now gives it.
    const listRevisionNow = async () => (await (await app.handle(new Request(origin + "/wall/lists/rename?list=" + groceries, {
      headers: { Cookie: wall, Accept: "application/json" },
    }))).json()).revision as string;
    const listRevision = await listRevisionNow();
    await change("rename-list-form-invalid", "/wall/lists/rename?list=" + groceries, { ...renaming, revision: listRevision, name: " " }, 400);
    await change("item-form-invalid", `/wall/lists/items/edit?list=${groceries}&item=${milk}`, { ...editing, revision: listRevision, text: "" }, 400);
    await change("rename-list-form-missing", "/wall/lists/rename?list=" + noEvent, { ...renaming, list: noEvent }, 404);
    await change("item-form-missing", `/wall/lists/items/edit?list=${groceries}&item=${noEvent}`, { ...editing, item: noEvent }, 404);
    // The list page after a move from a page that held an older revision, and the confirmation that removes the checked items.
    await page("list-page-after-stale-move", post("/wall/lists/items/move-down", { list: groceries, item: milk, revision: "out-of-date" }, wall), 409);
    await page("remove-checked-confirmation", send(`/wall/lists/remove-checked?list=${groceries}`, wall));
    // The About page as a paired wall display is sent it, opened from the navigation bar of the month view of June.
    await page("about", send("/about?month=2027-06", wall));
    // The confirmation that deletes the list, then after a post from a confirmation drawn before the list changed,
    // and after a wrong password, which is the wall display's first. After too many wrong passwords is below, once
    // the series pages have added theirs to the same count.
    await page("list-deletion-confirmation", send(`/wall/lists/delete?list=${groceries}`, wall));
    await page("list-deletion-confirmation-after-stale-deletion",
      post("/wall/lists/delete", { list: groceries, revision: "out-of-date", password: "" }, wall), 409);
    await page("list-deletion-confirmation-after-wrong-password",
      post("/wall/lists/delete", { list: groceries, revision: listRevision, password: "" }, wall), 401);
    // The layout editor in administration, as opened, and answered to a Save whose right region would need more
    // units than the top and bottom regions leave it.
    const editor = await send("/admin/layout", admin);
    const opened = await editor.clone().text();
    await page("layout-editor", editor);
    await page("layout-editor-after-refused-save", post("/admin/layout", pressed(opened, "Save wall layout", { "top.on": "on", "bottom.on": "on" }), admin), 400);
    // Meals: a slot's form, then the week with entries and empty slots, then the form after a stale save against an
    // entry changed since it was opened and against a slot cleared since then.
    const dinner = "/wall/meals/slot?meal-date=2027-06-10&slot=dinner";
    const lunch = "/wall/meals/slot?meal-date=2027-06-10&slot=lunch";
    await page("meal-slot-form", send(dinner, wall));
    for (const [address, entry] of [[dinner, "Tacos & \"rice\""], [lunch, "Soup <tomato>"], ["/wall/meals/slot?meal-date=2027-06-06&slot=breakfast", "Pancakes"]]) {
      assert.equal((await post(address, { revision: "initial", entry }, wall)).status, 303, entry);
    }
    await page("meal-plan", send("/wall/meals", wall));
    await page("meal-slot-form-after-stale-save", post(dinner, { revision: "initial", entry: "Pizza" }, wall), 409);
    // The slot's form as the wall display's script sends it (#178): refused because the slot changed, refused as
    // invalid, and about an address that names no slot; and its request for the slot as it is now.
    const dinnerRevisionNow = async () => (await (await app.handle(new Request(origin + dinner, {
      headers: { Cookie: wall, Accept: "application/json" },
    }))).json()).revision as string;
    await change("meal-slot-form-stale", dinner, { revision: "initial", entry: "Pizza" }, 409);
    await askForCurrentEvent("meal-slot-form-current-entry", dinner);
    await change("meal-slot-form-invalid", dinner, { revision: await dinnerRevisionNow(), entry: "Pizza\nand salad" }, 400);
    await change("meal-slot-form-missing", "/wall/meals/slot?meal-date=2027-02-30&slot=dinner", { revision: "initial", entry: "Pizza" }, 404);
    const lunchRevision = (await (await send(lunch, wall)).text()).match(/name="revision" value="([^"]+)"/)?.[1] ?? "";
    assert.equal((await post(lunch, { revision: lunchRevision, entry: "" }, wall)).status, 303);
    await page("meal-slot-form-after-stale-save-against-a-cleared-slot", post(lunch, { revision: lunchRevision, entry: "Salad" }, wall), 409);
    // The meal overlay shown: each calendar view with each date's filled meal slots after its events, and the snapshot
    // replies whose calendar content carries them without links; then hidden again, so that no other page shows them.
    // June 10 has an event, the dinner and a snack, which follow it in slot order.
    assert.equal((await post("/wall/meals/slot?meal-date=2027-06-10&slot=snack", { revision: "initial", entry: "Apples" }, wall)).status, 303);
    assert.equal((await post("/wall/meals/overlay", { overlay: "shown", returnTo: "/wall/calendar?month=2027-06" }, wall)).status, 303);
    await page("month-view-with-meals", send("/wall/calendar?month=2027-06", wall));
    await reply("meals-shown", "month=2027-06");
    for (const view of ["week", "day", "agenda"]) {
      await page(`${view}-view-with-meals`, send(`/wall/calendar?view=${view}&date=2027-06-10`, wall));
      await reply(`${view}-with-meals`, `view=${view}&date=2027-06-10`);
    }
    assert.equal((await post("/wall/meals/overlay", { overlay: "hidden", returnTo: "/wall/calendar?month=2027-06" }, wall)).status, 303);
    // The meals widget, stored directly under a fixed revision, in the left region: on June 10, the recorded
    // household's date, with that date's meals, and the snapshot reply, which holds nothing of it but its title; then
    // with those meals moved to the day before, so that nothing is planned today, and back again, and the household's layout as it was, as before.
    layoutTable(`
      INSERT INTO wall_layout (singleton, navigation_position, calendar_only, revision) VALUES (1, 'bottom', 0, 'meals-widget');
      INSERT INTO wall_layout_region (region, turned_on, size) VALUES ('top', 0, 'medium'), ('right', 0, 'medium'), ('bottom', 0, 'medium'), ('left', 1, 'medium');
      INSERT INTO wall_widget_placement (region, position, type, size, options) VALUES ('left', 0, 'meals', 'medium', '{}');`);
    await page("month-view-with-meals-widget", send("/wall/calendar?month=2027-06", wall));
    await reply("meals-widget", "month=2027-06");
    layoutTable("UPDATE meal_slots SET date = '2027-06-09' WHERE date = '2027-06-10'");
    await page("month-view-with-empty-meals-widget", send("/wall/calendar?month=2027-06", wall));
    layoutTable("UPDATE meal_slots SET date = '2027-06-10' WHERE date = '2027-06-09'");
    layoutTable("DELETE FROM wall_widget_placement; DELETE FROM wall_layout_region; DELETE FROM wall_layout");
    // Chores: the page with none, then with an open occurrence of a chore whose title and notes need escaping, then
    // with it completed at noon in the household timezone.
    await page("chores-empty", send("/wall/chores", wall));
    assert.equal((await post("/admin/chores", { title: "Feed the cat & \"fish\"", notes: "Half a scoop <dry>", schedule: "daily" }, admin)).status, 303);
    const chores = await (await send("/wall/chores", wall)).text();
    await page("chores-open", send("/wall/chores", wall));
    const chore = chores.match(/name="chore" value="([^"]+)"/)?.[1] ?? "";
    assert.equal((await post("/wall/chores/completion", { chore, date: "2027-06-10", state: "completed" }, wall)).status, 303);
    await page("chores-completed", send("/wall/chores", wall));
    // Then with due and overdue occurrences: a chore scheduled every day from June 8 that nobody completed, and a
    // weekly one on Tuesdays and Thursdays from then whose overdue occurrence on June 8 was completed today.
    const choreDatabase = new DatabaseSync(join(directory, "household.sqlite3"));
    try {
      choreDatabase.exec(`
        INSERT INTO chore_definitions (id, title, notes, schedule, first_date, weekdays, caught_up_to, revision) VALUES
          ('${wateredPlants}', 'Water the plants', '', 'daily', '2027-06-08', '', NULL, 'b8c9d0e1-f2a3-4b4c-8d5e-6f7a8b9c0d1e'),
          ('${sweptKitchen}', 'Sweep the kitchen', 'Under the table too', 'weekly', '2027-06-08', 'tuesday,thursday', NULL, 'c9d0e1f2-a3b4-4c5d-9e6f-7a8b9c0d1e2f');
      `);
    } finally {
      choreDatabase.close();
    }
    assert.equal((await send("/wall/chores", wall)).status, 200);
    assert.equal((await post("/wall/chores/completion", { chore: sweptKitchen, date: "2027-06-08", state: "completed" }, wall)).status, 303);
    await page("chores-due-and-overdue", send("/wall/chores", wall));
    // Then with the overdue occurrence of Water the plants on June 8 skipped by the administrator.
    assert.equal((await post("/admin/chores/skip", { chore: wateredPlants, date: "2027-06-08" }, admin)).status, 303);
    await page("chores-skipped", send("/wall/chores", wall));
    // The layout editor at the wall display: with no wall PIN set; then, with one set, the month view that offers
    // "Edit layout", the editor as opened, after a wrong PIN, and in the refusal period the fifth wrong PIN starts.
    // The wall PIN is removed again after, so that no other page offers "Edit layout".
    await page("wall-layout-editor-without-wall-pin", send("/wall/layout", wall));
    assert.equal((await post("/admin/wall-pin", { pin: "2468" }, admin)).status, 303);
    await page("month-view-with-wall-pin", send("/wall/calendar?month=2027-06", wall));
    const wallEditor = await send("/wall/layout", wall);
    const wallOpened = await wallEditor.clone().text();
    await page("wall-layout-editor", wallEditor);
    const withoutClock = await (await post("/wall/layout", pressed(wallOpened, "Remove Clock from the right region"), wall)).text();
    const saveWithoutClock = (pin: string) => post("/wall/layout", pressed(withoutClock, "Save wall layout", { pin }), wall);
    await page("wall-layout-editor-after-wrong-pin", saveWithoutClock("1357"), 401);
    for (const failure of [2, 3, 4, 5]) assert.equal((await saveWithoutClock("1357")).status, 401, `wrong PIN ${failure}`);
    await page("wall-layout-editor-in-refusal-period", saveWithoutClock("2468"), 429);
    assert.equal((await post("/admin/wall-pin/remove", {}, admin)).status, 303);
    await page("add-form", send("/wall/events/new?month=2027-06", wall));
    await page("edit-form", send("/wall/events/edit?" + eventQuery, wall));
    const moved = {
      month: "2027-06", event: dentist, revision: "out-of-date", kind: "timed", title: "Dentist, moved",
      location: "Main Street", notes: "", timezone: "America/Chicago", startsAt: "2027-06-11T14:00", endsAt: "2027-06-11T15:00",
    };
    await page("edit-form-after-stale-save", post("/wall/events/edit?" + eventQuery, moved, wall), 409);
    // The same posts as the wall display's script sends them, each answered with a change reply: out of date,
    // invalid, and about an event there is none of.
    await change("edit-form-stale", "/wall/events/edit?" + eventQuery, moved, 409);
    // The request for the current event to the same form's address, which sends no change: the event as it is now.
    await askForCurrentEvent("edit-form-current-event", "/wall/events/edit?" + eventQuery);
    await change("edit-form-invalid", "/wall/events/edit?" + eventQuery, { ...moved, revision: "initial", endsAt: "2027-06-11T13:00" }, 400);
    await change("edit-form-missing", "/wall/events/edit?" + noEventQuery, { ...moved, event: noEvent }, 404);
    await page("delete-confirmation", send("/wall/events/delete?" + eventQuery, wall));
    const staleDeletion = { month: "2027-06", event: dentist, revision: "out-of-date" };
    await page("delete-confirmation-after-stale-delete", post("/wall/events/delete?" + eventQuery, staleDeletion, wall), 409);
    await change("delete-confirmation-stale", "/wall/events/delete?" + eventQuery, staleDeletion, 409);
    await change("delete-confirmation-missing", "/wall/events/delete?" + noEventQuery, { ...staleDeletion, event: noEvent }, 404);
    await page("event-details", send("/wall/events/view?" + eventQuery, wall));
    await page("month-view-with-series", send("/wall/calendar?month=2027-07", wall));
    await page("occurrence-details", send("/wall/events/view?" + occurrenceQuery, wall));
    await page("add-form-after-refused-series", post("/wall/events", {
      month: "2027-07", requestId: "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a", kind: "timed", title: "Rent", location: "", notes: "",
      timezone: "America/Chicago", startsAt: "2027-07-31T09:00", endsAt: "2027-07-31T09:30",
      repeats: "monthly", weekdays: "friday", ends: "after-count", endDate: "", count: "1000",
    }, wall), 400);
    await keepPage("disconnected-calendar", disconnectedCalendarPage("the page's script", "the stylesheet"));

    await reply("no-event", "month=2027-06");
    await reply("event-current", eventQuery + "&revision=initial");
    await reply("event-changed", eventQuery + "&revision=out-of-date");
    await reply("event-missing", noEventQuery + "&revision=initial");
    await reply("occurrence-current", occurrenceQuery + "&revision=initial");
    await reply("occurrence-changed", occurrenceQuery + "&revision=out-of-date");
    // A series asked about with no occurrence, and on a date on which it has none.
    await reply("occurrence-missing-without-a-date", `event=${lesson}&month=2027-07&revision=initial`);
    await reply("occurrence-missing-on-another-date", `event=${lesson}&month=2027-07&occurrence=2027-07-13&revision=initial`);

    // One occurrence of the lesson: its form and its cancellation, each as opened and as answered to a post that is out of date.
    // The entire series: its form and its deletion confirmation, each as opened and as answered to a post that is
    // out of date, and the form that makes a single event repeat.
    const seriesChange = occurrenceQuery + "&scope=series";
    const staleSeries = { month: "2027-07", event: lesson, revision: "out-of-date", occurrence: "2027-07-14", scope: "series" };
    await page("series-form", send("/wall/events/edit?" + seriesChange, wall));
    await page("series-form-after-stale-save", post("/wall/events/edit?" + seriesChange, [
      ...Object.entries({
        ...staleSeries, kind: "timed", title: "Cello lesson", location: "Room 2", notes: "", timezone: "America/Chicago",
        startsAt: "2027-07-05T16:30", endsAt: "2027-07-05T17:30", repeats: "weekly", ends: "after-count", endDate: "2027-07-21", count: "8",
        password: "typed with the stale form",
      }), ["weekdays", "monday"], ["weekdays", "friday"],
    ], wall), 409);
    await page("series-deletion-confirmation", send("/wall/events/delete?" + seriesChange, wall));
    await page("series-deletion-confirmation-after-stale-deletion", post("/wall/events/delete?" + seriesChange, {
      ...staleSeries, password: "typed with the stale confirmation",
    }, wall), 409);
    await page("make-this-repeat-form", send("/wall/events/edit?" + eventQuery + "&scope=series", wall));
    const occurrenceChange = occurrenceQuery + "&scope=occurrence";
    const stale = { month: "2027-07", event: lesson, revision: "out-of-date", occurrence: "2027-07-14", scope: "occurrence" };
    await page("occurrence-form", send("/wall/events/edit?" + occurrenceChange, wall));
    const movedOccurrence = {
      ...stale, title: "Piano lesson, moved", location: "Room 2", notes: "", startsAt: "2027-07-15T16:30", endsAt: "2027-07-15T17:30",
    };
    await page("occurrence-form-after-stale-save", post("/wall/events/edit?" + occurrenceChange, movedOccurrence, wall), 409);
    // The same posts as the wall display's script sends them: out of date, invalid, and about a date on which the
    // series has no occurrence, which is Tuesday July 13.
    const noOccurrence = (path: string) => `${path}?event=${lesson}&month=2027-07&occurrence=2027-07-13&scope=occurrence`;
    await change("occurrence-form-stale", "/wall/events/edit?" + occurrenceChange, movedOccurrence, 409);
    await change("occurrence-form-invalid", "/wall/events/edit?" + occurrenceChange, { ...movedOccurrence, revision: "initial", endsAt: "2027-07-15T16:00" }, 400);
    await change("occurrence-form-missing", noOccurrence("/wall/events/edit"), { ...movedOccurrence, occurrence: "2027-07-13" }, 404);
    await page("occurrence-cancellation", send("/wall/events/delete?" + occurrenceChange, wall));
    await page("occurrence-cancellation-after-stale-cancellation", post("/wall/events/delete?" + occurrenceChange, stale, wall), 409);
    await change("occurrence-cancellation-stale", "/wall/events/delete?" + occurrenceChange, stale, 409);
    await change("occurrence-cancellation-missing", noOccurrence("/wall/events/delete"), { ...stale, occurrence: "2027-07-13" }, 404);
    // Two recurrence exceptions, saved as a wall display saves them after everything above was rendered: the lesson
    // of Wednesday July 7 is held as a recital at 6:30 PM on Thursday July 8, and the lesson of Monday July 19 is
    // cancelled. Each save gives the series a new revision, drawn at random.
    const revisionNow = async () => (await (await send("/wall/events/edit?" + seriesChange, wall)).text())
      .match(/name="revision" value="([^"]+)"/)?.[1] ?? "";
    const recital = await post(`/wall/events/edit?event=${lesson}&month=2027-07&occurrence=2027-07-07&scope=occurrence`, {
      month: "2027-07", event: lesson, revision: "initial", occurrence: "2027-07-07", scope: "occurrence",
      title: "Recital", location: "Town hall", notes: "", startsAt: "2027-07-08T18:30", endsAt: "2027-07-08T20:00",
    }, wall);
    assert.equal(recital.status, 303, "the changed occurrence");
    const cancellation = await post(`/wall/events/delete?event=${lesson}&month=2027-07&occurrence=2027-07-19&scope=occurrence`, {
      month: "2027-07", event: lesson, revision: await revisionNow(), occurrence: "2027-07-19", scope: "occurrence",
    }, wall);
    assert.equal(cancellation.status, 303, "the cancelled occurrence");
    await page("month-view-with-recurrence-exceptions", send("/wall/calendar?month=2027-07", wall));
    // The agenda of the four weeks from June 20: the holiday, the lesson's occurrences with the recital in place of
    // July 7's, and the birthday. The lesson cancelled on July 19 is outside them.
    await page("agenda-view", send("/wall/calendar?view=agenda&date=2027-06-20", wall));
    // The snapshot reply for that agenda, which names it by its view and date.
    await reply("agenda", "view=agenda&date=2027-06-20");
    // An occurrence's details and the holiday's edit form, each opened from that agenda: they lead back to it.
    const fromAgenda = "month=2027-06&view=agenda&date=2027-06-20";
    await page("occurrence-details-from-agenda", send(`/wall/events/view?event=${lesson}&${fromAgenda}&occurrence=2027-07-05`, wall));
    await page("edit-form-from-agenda", send(`/wall/events/edit?event=${holiday}&${fromAgenda}`, wall));
    // The day view of August 12: overlapping blocks, parts that cross midnight, and an all-day region holding the
    // fair and the camping trip; and its snapshot reply, which contains no link.
    await page("day-view", send("/wall/calendar?view=day&date=2027-08-12", wall));
    await reply("day", "view=day&date=2027-08-12");
    // The week of August 8: a spanning all-day entry, one from the week before, Tuesday's "3 more", and on Thursday
    // three overlapping blocks drawn as one and "2 more"; and its snapshot reply, which contains no link.
    await page("week-view", send("/wall/calendar?view=week&date=2027-08-11", wall));
    await reply("week", "view=week&date=2027-08-11");
    // The month of August: Tuesday the 10th has six all-day events and Thursday the 12th eight occurrences, each
    // drawn as its first two and "+N more"; and its snapshot reply, in which "+N more" is text.
    await page("month-view-with-crowded-dates", send("/wall/calendar?month=2027-08", wall));
    await reply("month-with-crowded-dates", "month=2027-08");
    await page("changed-occurrence-details", send(`/wall/events/view?event=${lesson}&month=2027-07&occurrence=2027-07-07`, wall));
    await reply("occurrence-missing-after-cancellation", `event=${lesson}&month=2027-07&occurrence=2027-07-19&revision=initial`);
    // The series form opened from that cancelled occurrence: its Cancel leads to the month view, as the occurrence
    // has no details to go back to.
    await page("series-form-from-cancelled-occurrence", send(`/wall/events/edit?event=${lesson}&month=2027-07&occurrence=2027-07-19&scope=series`, wall));
    // A page about the entire series that was reached from that cancelled occurrence: its series is there, and changed.
    await reply("series-changed-after-cancellation", `event=${lesson}&month=2027-07&occurrence=2027-07-19&revision=initial&scope=series`);
    // A series edit that leaves both exceptions unmatched: on Tuesdays only, from Tuesday July 6. It is answered
    // with the review, and the review posted without the password is answered with the review again.
    const series = { month: "2027-07", event: lesson, revision: await revisionNow(), occurrence: "2027-07-14", scope: "series" };
    const tuesdays = {
      ...series, kind: "timed", title: "Piano lesson", location: "", notes: "Bring the blue book", timezone: "America/Chicago",
      startsAt: "2027-07-06T16:00", endsAt: "2027-07-06T17:00", repeats: "weekly", weekdays: "tuesday", ends: "on-date", endDate: "2027-07-21", count: "",
    };
    await page("series-review", post("/wall/events/edit?" + seriesChange, { ...tuesdays, password: "typed before the review" }, wall), 428);
    const reviewed = { ...tuesdays, reviewed: "2027-07-07,2027-07-19", password: "" };
    await page("series-review-after-wrong-password", post("/wall/events/edit?" + seriesChange, reviewed, wall), 401);
    // Cancel on the review: the series form again, holding the draft.
    await page("series-form-after-review-cancel", post("/wall/events/edit?" + seriesChange, { ...tuesdays, back: "form" }, wall));
    // A series edit that needs no review, and a series deletion, each posted without the password. With the review
    // and the list deletion above, the third of these is the wall display's fifth wrong password, which starts a
    // refusal period.
    const renamed = { ...tuesdays, title: "Cello lesson", startsAt: "2027-07-05T16:00", endsAt: "2027-07-05T17:00", weekdays: "wednesday", password: "" };
    await page("series-form-after-wrong-password", post("/wall/events/edit?" + seriesChange, renamed, wall), 401);
    await page("series-deletion-confirmation-after-wrong-password", post("/wall/events/delete?" + seriesChange, { ...series, password: "" }, wall), 401);
    for (const failure of [5]) assert.equal((await post("/wall/events/delete?" + seriesChange, { ...series, password: "" }, wall)).status, 401, `failure ${failure}`);
    await page("series-form-after-too-many-wrong-passwords", post("/wall/events/edit?" + seriesChange, { ...renamed, password }, wall), 429);
    await page("series-review-after-too-many-wrong-passwords", post("/wall/events/edit?" + seriesChange, { ...reviewed, password }, wall), 429);
    await page("series-deletion-confirmation-after-too-many-wrong-passwords",
      post("/wall/events/delete?" + seriesChange, { ...series, password }, wall), 429);
    await page("list-deletion-confirmation-after-too-many-wrong-passwords",
      post("/wall/lists/delete", { list: groceries, revision: await listRevisionNow(), password }, wall), 429);
    await post("/admin/calendar", { visibility: "busy-only", wallEditing: "on" }, admin);
    await reply("event-restricted", eventQuery + "&revision=initial");
    await page("agenda-view-busy-only", send("/wall/calendar?view=agenda&date=2027-06-20", wall));
    await page("day-view-busy-only", send("/wall/calendar?view=day&date=2027-08-12", wall));
    await page("week-view-busy-only", send("/wall/calendar?view=week&date=2027-08-11", wall));
    // The four changes the wall display's script sends, each refused because event details are restricted now, and
    // then each applied once the calendar may be edited again. They are sent last: every page and every other reply
    // above was rendered before any of them changed the calendar.
    const occurrenceOn = (date: string) => `event=${lesson}&month=2027-07&occurrence=${date}&scope=occurrence`;
    const heldLesson = async (date: string) => ({ month: "2027-07", event: lesson, revision: await revisionNow(), occurrence: date, scope: "occurrence" });
    const changes = async (outcome: string, status: number) => {
      await change(`edit-form-${outcome}`, "/wall/events/edit?" + eventQuery, { ...moved, revision: "initial" }, status);
      await change(`delete-confirmation-${outcome}`, `/wall/events/delete?event=${holiday}&month=2027-06`, { month: "2027-06", event: holiday, revision: "initial" }, status);
      await change(`occurrence-form-${outcome}`, "/wall/events/edit?" + occurrenceOn("2027-07-14"), {
        ...await heldLesson("2027-07-14"), title: "Piano lesson, moved", location: "Room 2", notes: "", startsAt: "2027-07-15T16:30", endsAt: "2027-07-15T17:30",
      }, status);
      await change(`occurrence-cancellation-${outcome}`, "/wall/events/delete?" + occurrenceOn("2027-07-12"), await heldLesson("2027-07-12"), status);
    };
    await changes("not-permitted", 403);
    await post("/admin/calendar", { visibility: "public", wallEditing: "on" }, admin);
    // Each refused again while an update hold is in place, as one is between preparing and ending an update.
    writeFileSync(join(directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });
    await changes("paused", 503);
    const listChanges = async (outcome: string, status: number) => {
      await change(`rename-list-form-${outcome}`, "/wall/lists/rename?list=" + groceries,
        { list: groceries, revision: await listRevisionNow(), name: "Saturday market" }, status);
      // Each applied change replaces the list's revision, so each change holds the revision as it is now.
      await change(`item-form-${outcome}`, `/wall/lists/items/edit?list=${groceries}&item=${milk}`,
        { list: groceries, item: milk, revision: await listRevisionNow(), text: "Oat milk" }, status);
    };
    await listChanges("paused", 503);
    const mealChange = async (outcome: string, status: number) =>
      change(`meal-slot-form-${outcome}`, dinner, { revision: await dinnerRevisionNow(), entry: "Pizza" }, status);
    await mealChange("paused", 503);
    rmSync(join(directory, updateHoldFile));
    await changes("applied", 200);
    // Last of all, the household gains three profiles, and August an event for two of them, an all-day event for one
    // and an event for none: everything above was rendered for a household without profiles.
    const profiled = new DatabaseSync(join(directory, "household.sqlite3"));
    try {
      profiled.exec(`
        INSERT INTO household_profiles (id, name, colour, position)
        VALUES ('${parent}', 'Parent', 'teal', 1), ('${teen}', 'Teen & "co"', 'rose', 2), ('${grandparent}', 'Grandparent', 'slate', 3);
        INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
        VALUES ('${swimming}', 'timed', '2027-08-10T21:00:00.000Z', '2027-08-10T22:00:00.000Z', 'Swimming', 'Bring towels', 'Pool', 'America/Chicago'),
               ('6d5c4b3a-2f1e-4d0c-9b8a-7f6e5d4c3b2a', 'all-day', '2027-08-11', '2027-08-12', 'Camp', '', '', NULL),
               ('1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', 'timed', '2027-08-12T14:00:00.000Z', '2027-08-12T15:00:00.000Z', 'Plumber', '', '', 'America/Chicago');
        INSERT INTO native_calendar_event_profiles (event_id, profile_id)
        VALUES ('${swimming}', '${teen}'), ('${swimming}', '${parent}'), ('6d5c4b3a-2f1e-4d0c-9b8a-7f6e5d4c3b2a', '${grandparent}');
      `);
    } finally {
      profiled.close();
    }
    await page("month-view-with-profiles", send("/wall/calendar?month=2027-08", wall));
    // The same profiles in the other calendar views: the week of the swimming block and the camp's bar, the camp's
    // date in the day view's all-day region, and the agenda over them.
    await page("week-view-with-profiles", send("/wall/calendar?view=week&date=2027-08-10", wall));
    await page("day-view-with-profiles", send("/wall/calendar?view=day&date=2027-08-10", wall));
    await page("agenda-view-with-profiles", send("/wall/calendar?view=agenda&date=2027-08-10", wall));
    await page("add-form-with-profiles", send("/wall/events/new?month=2027-08", wall));
    await page("event-details-with-profiles", send(`/wall/events/view?event=${swimming}&month=2027-08`, wall));
    // Then the lesson is for Parent and its recital of July 7, a changed occurrence, for Teen: the series form, the
    // recital's occurrence form, and the review of an edit on Tuesdays only, drafted for Grandparent, which lists the
    // recital with its own profile.
    const assigned = new DatabaseSync(join(directory, "household.sqlite3"));
    try {
      assigned.exec(`
        INSERT INTO native_calendar_event_profiles (event_id, profile_id) VALUES ('${lesson}', '${parent}');
        INSERT INTO native_calendar_exception_profiles (series_id, original_date, profile_id) VALUES ('${lesson}', '2027-07-07', '${teen}');
      `);
    } finally {
      assigned.close();
    }
    await page("series-form-with-profiles", send("/wall/events/edit?" + seriesChange, wall));
    await page("occurrence-form-with-profiles", send(`/wall/events/edit?event=${lesson}&month=2027-07&occurrence=2027-07-07&scope=occurrence`, wall));
    await page("series-review-with-profiles", post("/wall/events/edit?" + seriesChange, {
      ...tuesdays, revision: await revisionNow(), profiles: grandparent, password: "",
    }, wall), 428);
    // Last, the profile filter on July, where the lesson is for Parent, its recital for Teen and the birthday for no
    // one: the month with the filter bar and nothing hidden, the same month with Parent hidden, which leaves the
    // recital and the birthday, and the snapshot reply of the display so filtered.
    await page("month-view-with-profile-filter", send("/wall/calendar?month=2027-07", wall));
    assert.equal((await post("/wall/profile-filter", { month: "2027-07", hide: parent }, wall)).status, 303, "the filter hides Parent");
    await page("month-view-with-profile-hidden", send("/wall/calendar?month=2027-07", wall));
    await page("week-view-with-profile-hidden", send("/wall/calendar?view=week&date=2027-07-07", wall));
    await reply("filtered-display", "month=2027-07");
    // The chores page grouped by assignee, now that the household has profiles: a chore for Parent and one for Teen
    // beside the shared chores of above, each under a heading for its assignee; then filtered to Teen, whose name
    // needs escaping.
    assert.equal((await post("/admin/chores", { title: "Make the bed", notes: "", schedule: "daily", assignee: parent }, admin)).status, 303);
    assert.equal((await post("/admin/chores", { title: "Take the bins out", notes: "", schedule: "daily", assignee: teen }, admin)).status, 303);
    await page("chores-grouped", send("/wall/chores", wall));
    await page("chores-filtered", send(`/wall/chores?profile=${teen}`, wall));
    await listChanges("applied", 200);
    await mealChange("applied", 200);
    // The display with night hours, which its page and its snapshot reply say, and without them again.
    const idle = { displayId: "1", whenIdle: "both", screensaverAfter: "10", darkAfter: "360" };
    assert.equal((await post("/admin/displays/idle", { ...idle, nightFrom: "22:00", nightTo: "06:00" }, admin)).status, 303);
    await page("month-view-with-night-hours", send("/wall/calendar?month=2027-06", wall));
    await reply("display-with-night-hours", "month=2027-06");
    assert.equal((await post("/admin/displays/idle", { ...idle, nightFrom: "", nightTo: "" }, admin)).status, 303);
    // Last, the same server started with a screensaver plugin, which a page says of the display.
    app.close();
    app = openAdministration({ directory, origin, screensaverPlugin: "export function start() {}" });
    await page("month-view-with-screensaver-plugin", send("/wall/calendar?month=2027-06", wall));
    // Another display, whose pairing code expires: the household's clock moves for nothing else.
    const unapproved = cookie(await post("/wall/connect", { serverUrl: origin + "/" }));
    mock.timers.setTime(Date.now() + 5 * 60_000);
    await page("pairing-code-expired", send("/wall", unapproved));
    return { pages, scripts, replies, changeReplies };
  } finally {
    app.close();
    rmSync(directory, { recursive: true, force: true });
    mock.timers.reset();
  }
}

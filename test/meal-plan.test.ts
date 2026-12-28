import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { disconnectedPageReturnView } from "../src/browser/wall-addresses.ts";
import { updateHoldFile } from "../src/updates.ts";
import { recordedDatabase } from "./database-recording.ts";
import { privateDataDirectory, recordedPasswordCost, recordedWall, withDatabase, writeDatabase } from "./recorded-household.ts";
import { fieldValues, linksOf, origin, password, postedBy, withFields, type Fields } from "./series-fixture.ts";

const meals = "/wall/meals";
// Thursday, June 10, 2027, at noon in America/Chicago.
const thursdayNoon = Date.UTC(2027, 5, 10, 17);
// Household midnight between Saturday, June 12 and Sunday, June 13, 2027 in America/Chicago (CDT, five hours behind UTC).
const sundayMidnight = Date.UTC(2027, 5, 13, 5);

function slotAddress(date: string, slot: string) {
  return `/wall/meals/slot?meal-date=${date}&slot=${slot}`;
}

/** A claimed household in America/Chicago with one paired wall display and an empty meal plan, on a clock the test moves. */
async function mealsHousehold(t: TestContext, { now = thursdayNoon } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  const clock = { now };
  const open = () => openAdministration({ directory, origin, passwordCost: 1024, now: () => clock.now });
  let app = open();
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string> | Fields, cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin);
  const wall = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(wall);
  const code = (await (await send("/wall", wall)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1];
  assert.ok(code);
  assert.equal((await post("/admin/displays", { code }, admin)).status, 303);

  /** Opens a slot's form and reads what it would post. */
  async function openSlot(date: string, slot: string) {
    const opened = await send(slotAddress(date, slot), wall);
    assert.equal(opened.status, 200, `${date} ${slot}`);
    const page = await opened.text();
    return { page, ...postedBy(page) };
  }
  /** Fills a form as it was opened with an entry and posts it. */
  function save(form: { path: string; fields: Fields }, entry: string) {
    return post(form.path, withFields(form.fields, { entry }), wall);
  }
  /** Opens a slot's form, fills it with an entry and posts it. */
  async function plan(date: string, slot: string, entry: string) {
    return save(await openSlot(date, slot), entry);
  }

  /** A request as the wall display's script sends it, asking for JSON: a save when fields are given, and otherwise a GET. */
  async function script(path: string, fields?: Record<string, string> | Fields, cookie: string = wall ?? "") {
    const sent = await app.handle(new Request(origin + path, {
      method: fields ? "POST" : "GET",
      headers: { Origin: origin, Cookie: cookie, Accept: "application/json" },
      ...(fields ? { body: new URLSearchParams(fields) } : {}),
    }));
    return { status: sent.status, body: await sent.json() as Record<string, string> };
  }

  return {
    directory, admin, wall, clock, send, post, openSlot, save, plan, script,
    page: async (path = meals) => (await send(path, wall)).text(),
    restart() {
      app.close();
      app = open();
    },
  };
}

interface ShownSlot {
  name: string;
  entry?: string;
  href?: string;
  labelledBy?: string;
}

/** The plan as a page shows it: each date, whether it is marked as today, and its slots in order. */
function planShown(page: string) {
  return Array.from(page.matchAll(/<section class="meal-day[^"]*" aria-labelledby="([^"]+)">([\s\S]*?)<\/section>/g), ([, dateId, day]) => {
    const heading = day.match(/<h2 id="([^"]+)"><time datetime="([^"]+)"([^>]*)>([^<]*)<\/time>([^<]*(?:<span[^>]*>[^<]*<\/span>)?)<\/h2>/);
    assert.ok(heading, day);
    assert.equal(heading[1], dateId);
    const slots = Array.from(day.matchAll(/<li><a id="([^"]+)" href="([^"]+)" aria-labelledby="([^"]+)"><span class="meal-slot-name">([^<]+)<\/span> <span class="meal-entry( empty)?">([^<]*)<\/span><\/a><\/li>/g),
      ([, id, href, labelledBy, name, empty, entry]): ShownSlot => ({
        name, href: href.replaceAll("&amp;", "&"), labelledBy: labelledBy === `${dateId} ${id}` ? "date and slot" : labelledBy,
        ...(empty ? {} : { entry }),
      }));
    return {
      date: heading[2], label: heading[4],
      today: heading[3].includes('aria-current="date"') && heading[5].includes("Today"),
      slots,
    };
  });
}

/** The entry shown in one slot of a plan page, or nothing when the slot shows as empty. */
function entryShown(page: string, date: string, slot: string) {
  const day = planShown(page).find((shown) => shown.date === date);
  assert.ok(day, `Expected ${date} in the plan`);
  const shown = day.slots.find(({ name }) => name.toLowerCase() === slot);
  assert.ok(shown, `Expected ${slot} on ${date}`);
  assert.equal(shown.href, slotAddress(date, slot), "Expected the slot to stay pressable");
  return shown.entry;
}

function fieldValue(page: string, name: string) {
  return page.match(new RegExp(`<input[^>]* name="${name}"[^>]* value="([^"]*)"`))?.[1];
}

/** The error line's words, when it is shown. */
function errorOf(page: string) {
  return page.match(/<p class="error" role="alert" id="page-error" data-mutation-error>([^<]+)<\/p>/)?.[1];
}

/** The meal entry the panel of what is reviewed shows, when it is shown. */
function currentShown(page: string) {
  return page.match(/<div class="current-meal" data-reviewed-event>\s*<h2>Current meal entry<\/h2>\s*<p>([^<]*)<\/p>\s*<\/div>/)?.[1];
}

function storedSlots(directory: string) {
  return withDatabase(directory, (database) =>
    database.prepare("SELECT date, slot, entry, revision FROM meal_slots ORDER BY date, slot").all().map((row) => ({ ...row })));
}

const june6Week = ["2027-06-06", "2027-06-07", "2027-06-08", "2027-06-09", "2027-06-10", "2027-06-11", "2027-06-12"];
const june13Week = ["2027-06-13", "2027-06-14", "2027-06-15", "2027-06-16", "2027-06-17", "2027-06-18", "2027-06-19"];

test("Meals from a paired wall display is the week that contains the current household date, Sunday first, with breakfast, lunch, dinner and snack for each date", async (t) => {
  const home = await mealsHousehold(t);

  const response = await home.send(meals, home.wall);
  const page = await response.text();

  assert.equal(response.status, 200);
  assert.match(page, /<h1>Meals, [^<]+<\/h1>/);
  assert.match(page, /<h1>Meals, June 6 to 12, 2027<\/h1>/);
  const plan = planShown(page);
  assert.deepEqual(plan.map(({ date }) => date), june6Week);
  assert.deepEqual(plan.map(({ label }) => label), [
    "Sunday, June 6", "Monday, June 7", "Tuesday, June 8", "Wednesday, June 9", "Thursday, June 10", "Friday, June 11", "Saturday, June 12",
  ]);
  for (const { date, slots } of plan) {
    assert.deepEqual(slots, ["breakfast", "lunch", "dinner", "snack"].map((slot) => ({
      name: slot[0].toUpperCase() + slot.slice(1), href: slotAddress(date, slot), labelledBy: "date and slot",
    })), date);
  }
  assert.deepEqual(plan.filter(({ today }) => today).map(({ date }) => date), ["2027-06-10"]);
});

test("with the clock just before and just after household midnight on a Saturday, the plan shows the earlier and the later week, with that date marked as today", async (t) => {
  const home = await mealsHousehold(t, { now: sundayMidnight - 1 });

  const before = planShown(await home.page());
  home.clock.now = sundayMidnight;
  const after = planShown(await home.page());

  assert.deepEqual(before.map(({ date }) => date), june6Week);
  assert.deepEqual(before.filter(({ today }) => today).map(({ date }) => date), ["2027-06-12"]);
  assert.deepEqual(after.map(({ date }) => date), june13Week);
  assert.deepEqual(after.filter(({ today }) => today).map(({ date }) => date), ["2027-06-13"]);
});

test("saving text to a slot redirects to the plan for that slot's week, which shows the entry in that slot", async (t) => {
  const home = await mealsHousehold(t);

  const saved = await home.plan("2027-06-15", "dinner", "  Tacos, rice & <salad>  ");

  assert.equal(saved.status, 303);
  const location = saved.headers.get("location") ?? "";
  assert.equal(location, "/wall/meals?week=2027-06-13");
  const page = await home.page(location);
  assert.deepEqual(planShown(page).map(({ date }) => date), june13Week);
  assert.equal(entryShown(page, "2027-06-15", "dinner"), "Tacos, rice &amp; &lt;salad&gt;");
  assert.equal(entryShown(page, "2027-06-15", "lunch"), undefined);
  assert.equal(entryShown(await home.page(), "2027-06-10", "dinner"), undefined);
});

test("saving text that is empty after trimming to a filled slot clears it, and the plan shows the slot empty and still pressable", async (t) => {
  const home = await mealsHousehold(t);
  await home.plan("2027-06-10", "lunch", "Soup");

  const cleared = await home.plan("2027-06-10", "lunch", " \t ");

  assert.equal(cleared.status, 303);
  assert.equal(cleared.headers.get("location"), "/wall/meals?week=2027-06-06");
  assert.equal(entryShown(await home.page(), "2027-06-10", "lunch"), undefined);
  const form = await home.openSlot("2027-06-10", "lunch");
  assert.equal(fieldValue(form.page, "entry"), "");
});

test("an entry longer than 200 characters after trimming, or with a line break, is refused with status 400, the text kept as typed, and nothing stored", async (t) => {
  const home = await mealsHousehold(t);
  const longest = "p".repeat(199) + "é";

  for (const [typed, error] of [
    [longest + "!", "Enter a meal entry of up to 200 characters."],
    ["Tacos\nrice", "Enter the meal entry on one line."],
    ["Tacos\r\nrice", "Enter the meal entry on one line."],
  ]) {
    const refused = await home.plan("2027-06-10", "dinner", typed);
    const page = await refused.text();
    assert.equal(refused.status, 400, typed);
    assert.equal(errorOf(page), error, typed);
    assert.equal(fieldValues(postedBy(page).fields, "entry")[0], typed, typed);
    assert.equal(fieldValue(page, "revision"), "initial", typed);
  }
  assert.deepEqual(storedSlots(home.directory), []);
  // Two hundred characters after trimming, one of them outside ASCII, is an entry a slot can hold.
  assert.equal((await home.plan("2027-06-10", "dinner", ` ${longest} `)).status, 303);
  assert.equal(entryShown(await home.page(), "2027-06-10", "dinner"), longest);
});

test("a save posted with a revision that is not the slot's is answered with status 409, the typed text in the field, the current entry for review and its revision in the form, and nothing stored", async (t) => {
  const home = await mealsHousehold(t);
  const mine = await home.openSlot("2027-06-10", "dinner");
  assert.equal((await home.plan("2027-06-10", "dinner", "Pizza")).status, 303);
  const stored = storedSlots(home.directory);

  const stale = await home.save(mine, "Tacos");

  assert.equal(stale.status, 409);
  const page = await stale.text();
  assert.equal(fieldValue(page, "entry"), "Tacos");
  assert.equal(currentShown(page), "Pizza");
  assert.equal(errorOf(page), "Another wall display changed this meal slot. Review the current meal entry before saving yours.");
  assert.equal(fieldValue(page, "revision"), stored[0].revision);
  assert.deepEqual(storedSlots(home.directory), stored);
  assert.equal(entryShown(await home.page(), "2027-06-10", "dinner"), "Pizza");
  // The field is marked as the one the error is about, as it is for an entry that cannot be stored (#453).
  assert.match(page, /<input name="entry"[^>]* aria-describedby="page-error meal-entry-help" aria-invalid="true"/);
});

test("when the slot was cleared meanwhile, the stale save's reply says the slot is now empty", async (t) => {
  const home = await mealsHousehold(t);
  await home.plan("2027-06-10", "dinner", "Pizza");
  const mine = await home.openSlot("2027-06-10", "dinner");
  await home.plan("2027-06-10", "dinner", "");

  const stale = await home.save(mine, "Tacos");

  assert.equal(stale.status, 409);
  const page = await stale.text();
  assert.equal(currentShown(page), "This meal slot is now empty.");
  assert.equal(errorOf(page), "Another wall display cleared this meal slot, which is now empty. Save to plan your meal entry in it.");
  assert.equal(fieldValue(page, "entry"), "Tacos");
  assert.equal(entryShown(await home.page(), "2027-06-10", "dinner"), undefined);
});

test("posting the form of a stale save's reply again, unchanged, saves the draft", async (t) => {
  const home = await mealsHousehold(t);
  const mine = await home.openSlot("2027-06-10", "dinner");
  await home.plan("2027-06-10", "dinner", "Pizza");
  const reply = postedBy(await (await home.save(mine, "Tacos")).text());

  const again = await home.post(reply.path, reply.fields, home.wall);

  assert.equal(again.status, 303);
  assert.equal(again.headers.get("location"), "/wall/meals?week=2027-06-06");
  assert.equal(entryShown(await home.page(), "2027-06-10", "dinner"), "Tacos");
});

test("a form opened on a never-saved slot is refused as stale after someone else filled the slot and cleared it", async (t) => {
  const home = await mealsHousehold(t);
  const mine = await home.openSlot("2027-06-10", "snack");
  assert.equal(fieldValue(mine.page, "revision"), "initial");
  await home.plan("2027-06-10", "snack", "Apples");
  await home.plan("2027-06-10", "snack", "");

  const stale = await home.save(mine, "Grapes");

  assert.equal(stale.status, 409);
  assert.equal(currentShown(await stale.text()), "This meal slot is now empty.");
  assert.equal(entryShown(await home.page(), "2027-06-10", "snack"), undefined);
});

test("a save that would store what is stored already stores nothing, keeps the revision and redirects as a save does", async (t) => {
  const home = await mealsHousehold(t);
  await home.plan("2027-06-10", "breakfast", "Pancakes");
  const stored = storedSlots(home.directory);

  const unchanged = await home.plan("2027-06-10", "breakfast", " Pancakes ");
  const emptyOnEmpty = await home.plan("2027-06-11", "breakfast", "");

  for (const response of [unchanged, emptyOnEmpty]) {
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "/wall/meals?week=2027-06-06");
  }
  assert.deepEqual(storedSlots(home.directory), stored);
  assert.equal(fieldValue((await home.openSlot("2027-06-10", "breakfast")).page, "revision"), stored[0].revision);
});

test("a slot address with a date that is not a calendar date or a slot name that is not one of the four is answered with status 404", async (t) => {
  const home = await mealsHousehold(t);
  const form = await home.openSlot("2027-06-10", "dinner");

  for (const [date, slot] of [["2027-02-30", "dinner"], ["2027-6-10", "dinner"], ["", "dinner"], ["2027-06-10", "supper"], ["2027-06-10", "Dinner"], ["2027-06-10", ""]]) {
    const address = slotAddress(date, slot);
    for (const response of [await home.send(address, home.wall), await home.post(address, withFields(form.fields, { entry: "Tacos" }), home.wall)]) {
      assert.equal(response.status, 404, address);
      assert.deepEqual(linksOf(await response.text()), [{ name: "Return to Meals", href: "/wall/meals" }], address);
    }
  }
  assert.equal((await home.send("/wall/meals/slot", home.wall)).status, 404);
  assert.deepEqual(storedSlots(home.directory), []);
});

test("every meals address answers a wall display that is not paired, one whose pairing was revoked, and a household that is not claimed, as the calendar's addresses do", async (t) => {
  const home = await mealsHousehold(t);
  await home.plan("2027-06-10", "dinner", "Pizza");
  const form = await home.openSlot("2027-06-10", "dinner");
  const answer = async (response: Response | Promise<Response>) => {
    const sent = await response;
    const page = await sent.text();
    return { status: sent.status, location: sent.headers.get("location"), clears: page.includes("data-clear-calendar-snapshot"), pizza: page.includes("Pizza") };
  };

  // Without a wall display's credential at all.
  const unknown = { ...await answer(home.send("/wall/calendar")), pizza: false };
  for (const response of [home.send(meals), home.send(form.path), home.post(form.path, withFields(form.fields, { entry: "Tacos" }))]) {
    assert.deepEqual(await answer(response), unknown);
  }
  // A paired display whose pairing is revoked between rendering a form and posting it.
  assert.equal((await home.post("/admin/displays/revoke", { displayId: "1" }, home.admin)).status, 303);
  const revoked = await answer(home.send("/wall/calendar", home.wall));
  assert.deepEqual(revoked, { status: 303, location: "/wall", clears: false, pizza: false });
  assert.deepEqual(await answer(home.send(meals, home.wall)), revoked);
  assert.deepEqual(await answer(home.send(form.path, home.wall)), revoked);
  assert.deepEqual(await answer(home.post(form.path, withFields(form.fields, { entry: "Tacos" }), home.wall)),
    { status: 403, location: null, clears: true, pizza: false });
  assert.deepEqual(storedSlots(home.directory).map(({ entry }) => entry), ["Pizza"]);
});

test("a household that is not claimed answers every meals address as it answers the calendar", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  const app = openAdministration({ directory, origin, passwordCost: 1024 });
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const answer = async (request: Request) => {
    const sent = await app.handle(request);
    return { status: sent.status, clears: (await sent.text()).includes("data-clear-calendar-snapshot") };
  };
  const calendar = await answer(new Request(origin + "/wall/calendar"));

  assert.deepEqual(calendar, { status: 403, clears: true });
  assert.deepEqual(await answer(new Request(origin + meals)), calendar);
  for (const path of [slotAddress("2027-06-10", "dinner"), slotAddress("2027-02-30", "dinner")]) {
    assert.deepEqual(await answer(new Request(origin + path)), calendar, path);
    assert.deepEqual(await answer(new Request(origin + path, {
      method: "POST", headers: { Origin: origin }, body: new URLSearchParams({ revision: "initial", entry: "Tacos" }),
    })), calendar, path);
  }
});

test("saving a slot succeeds when the native calendar's visibility is hidden and when wall editing is not permitted", async (t) => {
  const home = await mealsHousehold(t);

  for (const [settings, entry] of [[{ visibility: "hidden" }, "Soup"], [{ visibility: "public" }, "Salad"], [{ visibility: "busy-only" }, "Stew"]] as const) {
    assert.equal((await home.post("/admin/calendar", settings, home.admin)).status, 303);
    const saved = await home.plan("2027-06-10", "lunch", entry);
    assert.equal(saved.status, 303, settings.visibility);
    assert.equal(entryShown(await home.page(), "2027-06-10", "lunch"), entry, settings.visibility);
  }
  assert.match(await home.page("/wall/calendar"), /Calendar read-only/);
});

test("a slot saved while writes are paused is refused with status 503, the draft kept, and nothing stored", async (t) => {
  const home = await mealsHousehold(t);
  writeFileSync(join(home.directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });

  const paused = await home.plan("2027-06-10", "dinner", "Tacos");

  assert.equal(paused.status, 503);
  assert.equal(fieldValue(await paused.text(), "entry"), "Tacos");
  rmSync(join(home.directory, updateHoldFile));
  assert.deepEqual(storedSlots(home.directory), []);
});

test("after the store is closed and opened again, the plan is rendered as before", async (t) => {
  const home = await mealsHousehold(t);
  await home.plan("2027-06-06", "breakfast", "Waffles");
  await home.plan("2027-06-10", "dinner", "Pizza");
  await home.plan("2027-06-12", "snack", "Popcorn");
  const before = await home.page();

  home.restart();

  assert.equal(await home.page(), before);
  assert.equal(entryShown(before, "2027-06-12", "snack"), "Popcorn");
});

test("after the household timezone is changed, each entry is on the date it was saved for", async (t) => {
  // Saturday, June 12 at 11 PM in America/Chicago, when it is already Sunday, June 13 in Asia/Tokyo.
  const home = await mealsHousehold(t, { now: Date.UTC(2027, 5, 13, 4) });
  await home.plan("2027-06-12", "dinner", "Pizza");
  await home.plan("2027-06-13", "breakfast", "Waffles");

  withDatabase(home.directory, (database) => database.prepare("UPDATE household SET timezone = 'Asia/Tokyo'").run());
  const page = await home.page();

  assert.deepEqual(planShown(page).filter(({ today }) => today).map(({ date }) => date), ["2027-06-13"]);
  assert.equal(entryShown(page, "2027-06-13", "breakfast"), "Waffles");
  assert.equal(entryShown(await home.page("/wall/meals?week=2027-06-12"), "2027-06-12", "dinner"), "Pizza");
});

test("a database at the schema version before the meal plan is brought forward at start and then shows an empty week", async (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-17"));
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());

  const response = await app.handle(new Request(origin + meals, { headers: { Cookie: recordedWall } }));

  assert.equal(response.status, 200);
  const plan = planShown(await response.text());
  assert.equal(plan.length, 7);
  assert.deepEqual(plan.flatMap(({ slots }) => slots.filter(({ entry }) => entry !== undefined)), []);
});

test("the recorded database at the schema version of the meal plan serves its entries on their dates, with a cleared slot empty", async (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-18"));
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());

  const page = await (await app.handle(new Request(origin + "/wall/meals?week=2027-06-10", { headers: { Cookie: recordedWall } }))).text();

  const filled = planShown(page).flatMap(({ date, slots }) => slots.filter(({ entry }) => entry !== undefined).map(({ name, entry }) => ({ date, name, entry })));
  assert.deepEqual(filled, [
    { date: "2027-06-06", name: "Breakfast", entry: "Pancakes" },
    { date: "2027-06-10", name: "Dinner", entry: "Tacos, rice and salad" },
  ]);
});

test("the month view links to Meals in its navigation bar, and the plan is a main screen on which Meals is the current destination", async (t) => {
  const home = await mealsHousehold(t);
  const bar = (page: string) => page.match(/<nav class="navigation-bar"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? "";

  assert.match(bar(await home.page("/wall/calendar")),
    /^<a href="\/wall\/calendar" aria-current="page">Calendar<\/a><a href="\/wall\/chores">Chores<\/a><a href="\/wall\/lists">Lists<\/a><a href="\/wall\/meals">Meals<\/a><a href="\/about">About<\/a><form [^>]*action="\/wall\/calendar-only"/);
  assert.equal(bar(await home.page()),
    '<a href="/wall/calendar">Calendar</a><a href="/wall/chores">Chores</a><a href="/wall/lists">Lists</a><a href="/wall/meals" aria-current="page">Meals</a>'
      + '<a href="/about">About</a><p class="access">Calendar read-only</p>');
});

test("while a wall PIN is set, the meal plan offers Edit layout in its navigation bar, and never the calendar-only switch", async (t) => {
  const home = await mealsHousehold(t);
  const bar = (page: string) => page.match(/<nav class="navigation-bar"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? "";
  assert.equal((await home.post("/admin/wall-pin", { pin: "2468" }, home.admin)).status, 303);

  assert.equal(bar(await home.page()),
    '<a href="/wall/calendar">Calendar</a><a href="/wall/chores">Chores</a><a href="/wall/lists">Lists</a><a href="/wall/meals" aria-current="page">Meals</a>'
      + '<a href="/wall/layout">Edit layout</a><a href="/about">About</a><p class="access">Calendar read-only</p>');
});

test("no meals page has a style element or a style attribute, and each is served with the policy of the wall display's other pages", async (t) => {
  const home = await mealsHousehold(t);
  await home.plan("2027-06-10", "dinner", "Pizza");
  const mine = await home.openSlot("2027-06-10", "lunch");
  await home.plan("2027-06-10", "lunch", "Soup");
  const policy = (await home.send("/wall/calendar", home.wall)).headers.get("content-security-policy");
  assert.ok(policy);

  for (const response of [
    await home.send(meals, home.wall), await home.send(slotAddress("2027-06-10", "dinner"), home.wall),
    await home.plan("2027-06-10", "dinner", "x".repeat(201)), await home.save(mine, "Salad"),
    await home.send(slotAddress("2027-06-10", "supper"), home.wall),
  ]) {
    const page = await response.text();
    assert.doesNotMatch(page, /<style|\sstyle=/i);
    assert.match(page, /<link rel="stylesheet" href="\/styles.css">/);
    assert.equal(response.headers.get("content-security-policy"), policy);
  }
});

test("a slot's form names its slot and date, holds its entry and revision, and Cancel returns to the slot's week", async (t) => {
  const home = await mealsHousehold(t);
  await home.plan("2027-06-15", "dinner", "Tacos");

  const { page, path, fields } = await home.openSlot("2027-06-15", "dinner");

  assert.match(page, /<h1>Dinner on Tuesday, June 15, 2027<\/h1>/);
  assert.equal(path, slotAddress("2027-06-15", "dinner"));
  assert.deepEqual(fields.map(([name]) => name), ["revision", "entry"]);
  assert.equal(fieldValue(page, "entry"), "Tacos");
  assert.deepEqual(linksOf(page), [{ name: "Cancel", href: "/wall/meals?week=2027-06-13" }]);
});

/** The plan page's Previous week, This week and Next week, in order, each with where it leads. */
function weekStepsOf(page: string) {
  const steps = page.match(/<nav aria-label="Meal plan navigation">([\s\S]*?)<\/nav>/)?.[1];
  assert.ok(steps, "Expected the meal plan navigation");
  return linksOf(steps);
}

/** Follows one of the plan page's week steps and reads the dates of the week it leads to. */
async function step(home: { page(path?: string): Promise<string> }, from: string, name: string) {
  const link = weekStepsOf(await home.page(from)).find((shown) => shown.name === name);
  assert.ok(link, `Expected ${name} on ${from}`);
  return { href: link.href, dates: planShown(await home.page(link.href)).map(({ date }) => date) };
}

function consecutiveDates(first: string) {
  return Array.from({ length: 7 }, (_, offset) => new Date(Date.parse(first) + offset * 86_400_000).toISOString().slice(0, 10));
}

function titleOf(page: string) {
  return page.match(/<title>([^<]*)<\/title>/)?.[1];
}

test("a plan address naming any date of a week is answered with that week, Sunday first", async (t) => {
  const home = await mealsHousehold(t);

  for (const date of june13Week) {
    assert.deepEqual(planShown(await home.page(`/wall/meals?week=${date}`)).map(({ date: shown }) => shown), june13Week, date);
  }
});

test("Previous week and Next week lead to the adjacent weeks across a month boundary, a year boundary and the weeks the household's clocks change, each of seven consecutive dates", async (t) => {
  const home = await mealsHousehold(t);

  assert.deepEqual(weekStepsOf(await home.page("/wall/meals?week=2027-06-10")).map(({ name }) => name), ["Previous week", "This week", "Next week"]);
  for (const [from, name, sunday] of [
    // Across the end of May.
    ["/wall/meals?week=2027-06-09", "Previous week", "2027-05-30"],
    ["/wall/meals?week=2027-05-31", "Next week", "2027-06-06"],
    // Across the end of 2027.
    ["/wall/meals?week=2027-12-24", "Next week", "2027-12-26"],
    ["/wall/meals?week=2028-01-01", "Next week", "2028-01-02"],
    ["/wall/meals?week=2028-01-03", "Previous week", "2027-12-26"],
    // America/Chicago moves its clocks forward on Sunday, March 14 and back on Sunday, November 7, 2027.
    ["/wall/meals?week=2027-03-10", "Next week", "2027-03-14"],
    ["/wall/meals?week=2027-03-20", "Next week", "2027-03-21"],
    ["/wall/meals?week=2027-03-21", "Previous week", "2027-03-14"],
    ["/wall/meals?week=2027-11-13", "Next week", "2027-11-14"],
    ["/wall/meals?week=2027-11-14", "Previous week", "2027-11-07"],
  ]) {
    assert.deepEqual(await step(home, from, name), { href: `/wall/meals?week=${sunday}`, dates: consecutiveDates(sunday) }, `${name} from ${from}`);
  }
});

test("This week leads to the week containing the current household date, which is also the answer to an address with no date or one that is not a calendar date", async (t) => {
  // Sunday, March 14, 2027 at 3:30 AM in America/Chicago, an hour after its clocks moved forward.
  const home = await mealsHousehold(t, { now: Date.UTC(2027, 2, 14, 8, 30) });
  const thisWeek = consecutiveDates("2027-03-14");

  for (const from of ["/wall/meals?week=2027-01-01", "/wall/meals?week=2028-06-10", meals]) {
    assert.deepEqual(await step(home, from, "This week"), { href: meals, dates: thisWeek }, from);
  }
  for (const asked of ["", "2027-02-30", "2027-3-1", "next", "20270301", "2027-03-01T00:00"]) {
    const plan = planShown(await home.page(`/wall/meals?week=${encodeURIComponent(asked)}`));
    assert.deepEqual(plan.map(({ date }) => date), thisWeek, asked);
    assert.deepEqual(plan.filter(({ today }) => today).map(({ date }) => date), ["2027-03-14"], asked);
  }
});

test("today is marked only in the week that contains it", async (t) => {
  const home = await mealsHousehold(t);

  for (const [week, marked] of [["2027-05-30", []], ["2027-06-06", ["2027-06-10"]], ["2027-06-13", []], ["2026-06-10", []], ["2028-06-10", []]] as const) {
    const page = await home.page(`/wall/meals?week=${week}`);
    assert.deepEqual(planShown(page).filter(({ today }) => today).map(({ date }) => date), marked, week);
    assert.equal(page.match(/aria-current="date"/g)?.length ?? 0, marked.length, week);
    assert.equal(page.match(/class="today-label"/g)?.length ?? 0, marked.length, week);
  }
});

test("saving a slot of another week redirects to that week, and Cancel on its form returns to that week with nothing stored", async (t) => {
  const home = await mealsHousehold(t);

  for (const [date, sunday] of [["2027-05-31", "2027-05-30"], ["2027-06-19", "2027-06-13"], ["2028-01-01", "2027-12-26"]]) {
    const form = await home.openSlot(date, "dinner");
    const cancel = linksOf(form.page).find(({ name }) => name === "Cancel");
    assert.equal(cancel?.href, `/wall/meals?week=${sunday}`, date);
    assert.deepEqual(planShown(await home.page(cancel.href)).map(({ date: shown }) => shown), consecutiveDates(sunday), date);
    assert.deepEqual(storedSlots(home.directory), [], date);
  }
  for (const [date, sunday] of [["2027-05-31", "2027-05-30"], ["2027-06-19", "2027-06-13"], ["2028-01-01", "2027-12-26"]]) {
    const saved = await home.plan(date, "dinner", `Dinner of ${date}`);
    assert.equal(saved.status, 303, date);
    assert.equal(saved.headers.get("location"), `/wall/meals?week=${sunday}`, date);
    assert.equal(entryShown(await home.page(`/wall/meals?week=${sunday}`), date, "dinner"), `Dinner of ${date}`, date);
  }
});

test("a slot of a past date can be saved and cleared", async (t) => {
  const home = await mealsHousehold(t);

  const saved = await home.plan("2027-06-01", "lunch", "Leftover curry");
  assert.equal(saved.status, 303);
  assert.equal(entryShown(await home.page(saved.headers.get("location") ?? ""), "2027-06-01", "lunch"), "Leftover curry");

  const cleared = await home.plan("2027-06-01", "lunch", "");
  assert.equal(cleared.status, 303);
  assert.equal(entryShown(await home.page(cleared.headers.get("location") ?? ""), "2027-06-01", "lunch"), undefined);
  assert.deepEqual(storedSlots(home.directory).map(({ date, slot, entry }) => ({ date, slot, entry })), [{ date: "2027-06-01", slot: "lunch", entry: null }]);
});

test("the plan's title and heading state the dates its week covers", async (t) => {
  const home = await mealsHousehold(t);

  for (const [week, dates] of [
    ["2027-06-10", "June 6 to 12, 2027"],
    ["2027-06-01", "May 30 to June 5, 2027"],
    ["2027-12-30", "December 26, 2027 to January 1, 2028"],
  ]) {
    const page = await home.page(`/wall/meals?week=${week}`);
    assert.equal(titleOf(page), `Meals, ${dates} · OpenSkyframe`, week);
    assert.match(page, new RegExp(`<h1>Meals, ${dates}</h1>`), week);
  }
});


test("a slot's form sent by the wall display's script is answered with a change reply: applied with the week to return to, stale with the entry as it is now and its revision, invalid with the draft's refusal, and missing for an address that names no slot (#178)", async (t) => {
  const home = await mealsHousehold(t);
  const mine = await home.openSlot("2027-06-10", "dinner");
  assert.equal((await home.plan("2027-06-10", "dinner", "Pizza")).status, 303);
  const [pizza] = storedSlots(home.directory);

  const stale = await home.script(mine.path, withFields(mine.fields, { entry: "Tacos" }));
  assert.deepEqual(stale, { status: 409, body: {
    outcome: "stale", message: "Another wall display changed this meal slot. Review the current meal entry before saving yours.",
    messageAfterLostAnswer: "This meal slot has changed since you opened this form. Review the current meal entry before saving yours.",
    currentEventHtml: "<h2>Current meal entry</h2>\n      <p>Pizza</p>", revision: pizza.revision,
  } });
  assert.deepEqual(storedSlots(home.directory), [pizza]);

  const reviewed = withFields(mine.fields, { entry: "Tacos\nrice", revision: String(pizza.revision) });
  assert.deepEqual(await home.script(mine.path, reviewed), { status: 400, body: { outcome: "invalid", message: "Enter the meal entry on one line." } });
  assert.deepEqual(storedSlots(home.directory), [pizza]);

  const applied = await home.script(mine.path, withFields(mine.fields, { entry: "Tacos", revision: String(pizza.revision) }));
  assert.deepEqual(applied, { status: 200, body: { outcome: "applied", location: "/wall/meals?week=2027-06-06" } });
  assert.equal(entryShown(await home.page(), "2027-06-10", "dinner"), "Tacos");

  // A form opened from the meal overlay of a calendar view returns there.
  const fromCalendar = "/wall/meals/slot?meal-date=2027-06-10&slot=lunch&from=calendar&month=2027-06";
  assert.deepEqual(await home.script(fromCalendar, { revision: "initial", entry: "Soup" }),
    { status: 200, body: { outcome: "applied", location: "/wall/calendar?month=2027-06" } });
  for (const address of ["/wall/meals/slot?meal-date=2027-02-30&slot=dinner", "/wall/meals/slot?meal-date=2027-06-10&slot=brunch"]) {
    assert.deepEqual(await home.script(address, { revision: "initial", entry: "Tacos" }), { status: 404, body: { outcome: "missing" } }, address);
    assert.deepEqual(await home.script(address), { status: 404, body: { outcome: "missing" } }, address);
  }
});

test("a GET of a slot's form that asks for JSON is answered with the slot as it is now, as a stale save is, and stores nothing (#178)", async (t) => {
  const home = await mealsHousehold(t);
  const form = await home.openSlot("2027-06-10", "dinner");
  assert.equal((await home.plan("2027-06-10", "dinner", "Pizza")).status, 303);
  const [pizza] = storedSlots(home.directory);

  const current = await home.script(form.path);
  assert.deepEqual(current, await home.script(form.path, withFields(form.fields, { entry: "Tacos" })));
  assert.equal(current.body.revision, pizza.revision);
  assert.deepEqual(storedSlots(home.directory), [pizza]);

  // A slot that was cleared says so.
  assert.equal((await home.plan("2027-06-10", "dinner", "")).status, 303);
  const cleared = await home.script(form.path);
  assert.equal(cleared.body.message, "Another wall display cleared this meal slot, which is now empty. Save to plan your meal entry in it.");
  assert.equal(cleared.body.currentEventHtml, "<h2>Current meal entry</h2>\n      <p>This meal slot is now empty.</p>");
});

test("a slot's form sent by the script while writes are paused is answered paused with status 503, and from a display that is not paired or was revoked not permitted with status 403, and nothing is stored (#178)", async (t) => {
  const home = await mealsHousehold(t);
  const form = await home.openSlot("2027-06-10", "dinner");
  writeFileSync(join(home.directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });
  const paused = await home.script(form.path, withFields(form.fields, { entry: "Tacos" }));
  assert.equal(paused.status, 503);
  assert.equal(paused.body.outcome, "paused");
  rmSync(join(home.directory, updateHoldFile));

  for (const cookie of ["", "openskyframe_wall=unknown"]) {
    assert.deepEqual(await home.script(form.path, withFields(form.fields, { entry: "Tacos" }), cookie), { status: 403, body: { outcome: "not-permitted" } });
    assert.deepEqual(await home.script(form.path, undefined, cookie), { status: 403, body: { outcome: "not-permitted" } });
  }
  assert.equal((await home.post("/admin/displays/revoke", { displayId: "1" }, home.admin)).status, 303);
  assert.deepEqual(await home.script(form.path, withFields(form.fields, { entry: "Tacos" })), { status: 403, body: { outcome: "not-permitted" } });
  assert.deepEqual(await home.script(form.path), { status: 403, body: { outcome: "not-permitted" } });
  assert.deepEqual(storedSlots(home.directory), []);
});

/** The revision the plan page carries for the week it shows. */
function planRevision(page: string) {
  return page.match(/<div class="meal-plan" data-meal-plan-revision="([^"]+)">/)?.[1];
}

test("the meal plan reply gives the revision the plan page of the same address carries, which a save in that week changes and a save in another week does not (#178)", async (t) => {
  const home = await mealsHousehold(t);
  const reply = async (query = "") => {
    const sent = await home.send("/wall/meals/reply" + query, home.wall);
    assert.equal(sent.status, 200, query);
    assert.match(sent.headers.get("content-type") ?? "", /^application\/json/);
    return await sent.json() as { revision: string };
  };
  const thisWeek = await reply();
  assert.deepEqual(Object.keys(thisWeek), ["revision"]);
  assert.equal(thisWeek.revision, planRevision(await home.page()));
  assert.deepEqual(await reply("?week=2027-06-12"), thisWeek);
  const nextWeek = await reply("?week=2027-06-13");
  assert.notEqual(nextWeek.revision, thisWeek.revision);
  assert.equal(nextWeek.revision, planRevision(await home.page("/wall/meals?week=2027-06-13")));

  assert.equal((await home.plan("2027-06-14", "dinner", "Curry")).status, 303);
  assert.deepEqual(await reply(), thisWeek);
  assert.notEqual((await reply("?week=2027-06-13")).revision, nextWeek.revision);

  assert.equal((await home.plan("2027-06-10", "dinner", "Tacos")).status, 303);
  const changed = await reply();
  assert.notEqual(changed.revision, thisWeek.revision);
  assert.equal(changed.revision, planRevision(await home.page()));
  // A save that stores nothing keeps the revision.
  assert.equal((await home.plan("2027-06-10", "dinner", "Tacos")).status, 303);
  assert.deepEqual(await reply(), changed);
  // Once the household date is in the next week, the reply with no week is about that week.
  home.clock.now = sundayMidnight;
  assert.equal((await reply()).revision, planRevision(await home.page("/wall/meals?week=2027-06-13")));
});

test("the meal plan reply answers a display that is not paired or was revoked with status 403 and the page that clears the kept snapshot, never with a redirect (#178)", async (t) => {
  const home = await mealsHousehold(t);
  const refused = async (cookie: string) => {
    const sent = await home.send("/wall/meals/reply", cookie);
    return { status: sent.status, clears: (await sent.text()).includes("data-clear-calendar-snapshot") };
  };
  assert.deepEqual(await refused(""), { status: 403, clears: true });
  assert.equal((await home.post("/admin/displays/revoke", { displayId: "1" }, home.admin)).status, 303);
  assert.deepEqual(await refused(home.wall), { status: 403, clears: true });
});

// --- The calendar view the meals pages carry, as the lists pages do (owner's ruling on the spec #86 flow-down) ---

/** A page's addresses as the browser reads them: every link's and every form's. */
function addressesOf(page: string) {
  const unescape = (value: string) => value.replaceAll("&amp;", "&");
  return [
    ...Array.from(page.matchAll(/<a[^>]*\shref="([^"]+)"/g), ([, href]) => unescape(href)),
    ...Array.from(page.matchAll(/<form method="post" action="([^"]+)"/g), ([, action]) => unescape(action)),
  ];
}

/** The navigation bar's links, by what each says. */
function navigationLinks(page: string) {
  const bar = page.match(/<nav class="navigation-bar"[\s\S]*?<\/nav>/)?.[0] ?? "";
  return Object.fromEntries(linksOf(bar).map(({ name, href }) => [name, href]));
}

const weekQuery = "view=week&date=2027-06-23";
const weekAddress = "/wall/calendar?" + weekQuery;

test("a meal slot's date is named by meal-date, so that it is never read as the date of the calendar view the address carries", async (t) => {
  const home = await mealsHousehold(t);
  assert.equal((await home.send("/wall/meals/slot?meal-date=2027-06-10&slot=dinner", home.wall)).status, 200);
  assert.equal((await home.send("/wall/meals/slot?date=2027-06-10&slot=dinner", home.wall)).status, 404);
  const { path } = await home.openSlot("2027-06-10", "dinner");
  assert.equal(path, "/wall/meals/slot?meal-date=2027-06-10&slot=dinner");
});

test("the navigation bar of a week view leads to Meals with that week, and every address of the meal plan carries it, back to the week", async (t) => {
  const home = await mealsHousehold(t);
  assert.equal(navigationLinks(await home.page(weekAddress)).Meals, "/wall/meals?" + weekQuery);

  for (const address of ["/wall/meals?" + weekQuery, "/wall/meals?week=2027-07-01&" + weekQuery]) {
    const plan = await home.page(address);
    assert.deepEqual(navigationLinks(plan), { Calendar: weekAddress, Chores: "/wall/chores?" + weekQuery, Lists: "/wall/lists?" + weekQuery, Meals: "/wall/meals?" + weekQuery,
      About: "/about?" + weekQuery,
    }, address);
    const mealsAddresses = addressesOf(plan).filter((each) => each.startsWith("/wall/meals"));
    // Previous week, This week, Next week, the navigation bar's Meals and the 28 slots.
    assert.equal(mealsAddresses.length, 32, address);
    for (const each of mealsAddresses) assert.ok(each.endsWith(weekQuery), `${address}: ${each}`);
    assert.ok(!mealsAddresses.some((each) => each.includes("from=")), address);
  }
  assert.deepEqual(weekStepsOf(await home.page("/wall/meals?" + weekQuery)).map(({ href }) => href), [
    "/wall/meals?week=2027-05-30&" + weekQuery, "/wall/meals?" + weekQuery, "/wall/meals?week=2027-06-13&" + weekQuery,
  ]);
});

test("a week view carried through a slot's form keeps its date: the form posts it, Cancel and every save lead to the slot's week with it, and that week leads back to the week view", async (t) => {
  const home = await mealsHousehold(t);
  const plan = await home.page("/wall/meals?" + weekQuery);
  const slot = planShown(plan).find(({ date }) => date === "2027-06-10")?.slots.find(({ name }) => name === "Dinner")?.href ?? "";
  assert.equal(slot, "/wall/meals/slot?meal-date=2027-06-10&slot=dinner&" + weekQuery);
  const back = "/wall/meals?week=2027-06-06&" + weekQuery;

  const opened = await home.page(slot);
  assert.equal(postedBy(opened).path, slot);
  assert.deepEqual(linksOf(opened), [{ name: "Cancel", href: back }]);
  const saved = await home.post(slot, withFields(postedBy(opened).fields, { entry: "Tacos" }), home.wall);
  assert.equal(saved.status, 303);
  assert.equal(saved.headers.get("location"), back);
  assert.equal(navigationLinks(await home.page(back)).Calendar, weekAddress);

  // A stale save and a refused one keep it, as does the reply the wall display's script is given.
  const stale = await home.post(slot, withFields(postedBy(opened).fields, { entry: "Soup" }), home.wall);
  assert.equal(stale.status, 409);
  const review = await stale.text();
  assert.equal(postedBy(review).path, slot);
  assert.deepEqual(linksOf(review).at(-1), { name: "Cancel", href: back });
  const refused = await home.post(slot, withFields(postedBy(review).fields, { entry: "x".repeat(201) }), home.wall);
  assert.equal(refused.status, 400);
  const refusedPage = await refused.text();
  assert.equal(postedBy(refusedPage).path, slot);
  assert.deepEqual(linksOf(refusedPage).at(-1), { name: "Cancel", href: back });
  assert.deepEqual(await home.script(slot, withFields(postedBy(review).fields, { entry: "Curry" })),
    { status: 200, body: { outcome: "applied", location: back } });
  // An address that names no slot leads back to Meals with it.
  const missing = await home.send("/wall/meals/slot?meal-date=2027-02-30&slot=dinner&" + weekQuery, home.wall);
  assert.equal(missing.status, 404);
  assert.deepEqual(linksOf(await missing.text()), [{ name: "Return to Meals", href: "/wall/meals?" + weekQuery }]);
});

test("the meals pages carry the week view with no date, back to the week of today, and the month of today carries nothing (owner's ruling: follow today)", async (t) => {
  const home = await mealsHousehold(t);
  assert.equal(navigationLinks(await home.page("/wall/calendar?view=week")).Meals, "/wall/meals?view=week");
  const plan = await home.page("/wall/meals?view=week");
  assert.equal(navigationLinks(plan).Calendar, "/wall/calendar?view=week");
  for (const address of addressesOf(plan).filter((each) => each.startsWith("/wall/meals"))) {
    assert.ok(address.endsWith("view=week") && !/[?&](date|month)=/.test(address), address);
  }
  const saved = await home.post("/wall/meals/slot?meal-date=2027-06-10&slot=dinner&view=week", { revision: "initial", entry: "Tacos" }, home.wall);
  assert.equal(saved.headers.get("location"), "/wall/meals?week=2027-06-06&view=week");

  const ofToday = await home.page("/wall/meals");
  assert.equal(navigationLinks(ofToday).Calendar, "/wall/calendar");
  for (const address of addressesOf(ofToday)) assert.ok(!/[?&](view|date|month|from)=/.test(address), address);
  const savedOfToday = await home.post("/wall/meals/slot?meal-date=2027-06-10&slot=lunch", { revision: "initial", entry: "Soup" }, home.wall);
  assert.equal(savedOfToday.headers.get("location"), "/wall/meals?week=2027-06-06");
});

test("a meals address that names no calendar view a wall display can show carries none, and its pages lead to the wall calendar alone, on this server", async (t) => {
  const home = await mealsHousehold(t);
  for (const query of [
    "view=week&date=//elsewhere.example", "view=week&date=2027-13-40", "view=../admin&date=2027-06-10", "month=//elsewhere.example",
    "date=2027-06-10", "view=week%0D%0ALocation:%20https://elsewhere.example",
  ]) {
    const plan = await home.page("/wall/meals?" + query);
    assert.equal(navigationLinks(plan).Calendar, "/wall/calendar", query);
    for (const address of addressesOf(plan)) assert.ok(!/[?&](view|date|month)=/.test(address), `${query}: ${address}`);
    const saved = await home.post("/wall/meals/slot?meal-date=2027-06-10&slot=dinner&" + query, { revision: (await home.openSlot("2027-06-10", "dinner")).fields.find(([name]) => name === "revision")?.[1] ?? "", entry: query }, home.wall);
    assert.equal(saved.headers.get("location"), "/wall/meals?week=2027-06-06", query);
  }
});

test("the disconnected calendar page reads the meals addresses as the lists addresses: one naming no view of its own is the month of today", () => {
  for (const [path, query, read] of [
    ["/wall/meals", "", { kind: "month" }],
    ["/wall/meals", "?week=2027-06-10", { kind: "month" }],
    ["/wall/meals/slot", "?meal-date=2027-06-10&slot=dinner", { kind: "month" }],
    ["/wall/meals", "?week=2027-06-10&view=week&date=2027-06-23", { kind: "week", date: "2027-06-23" }],
    ["/wall/meals/slot", "?meal-date=2027-06-10&slot=dinner&view=day", { kind: "day" }],
  ] as const) {
    assert.deepEqual(disconnectedPageReturnView(path, query), read, path + query);
  }
});

test("the meal plan reply's revision changes when whether the display may edit changes, and matches the revision of the page that says it, so an open plan page is replaced with its navigation bar saying it (spec #86 flow-down)", async (t) => {
  const home = await mealsHousehold(t);
  await home.plan("2027-06-10", "dinner", "Tacos");
  const state = (page: string) => page.match(/<nav class="navigation-bar"[^>]*>[\s\S]*<p class="access">([^<]*)<\/p><\/nav>/)?.[1];
  const revisions = async () => {
    const page = await home.page();
    const reply = await (await home.send("/wall/meals/reply", home.wall)).json() as { revision: string };
    return { page: planRevision(page), reply: reply.revision, state: state(page) };
  };

  const readOnly = await revisions();
  assert.equal(readOnly.page, readOnly.reply);
  assert.equal(readOnly.state, "Calendar read-only");
  assert.equal((await home.post("/admin/calendar", { visibility: "public", wallEditing: "on" }, home.admin)).status, 303);
  const permitted = await revisions();
  assert.equal(permitted.page, permitted.reply);
  assert.equal(permitted.state, "Calendar editing permitted");
  assert.notEqual(permitted.reply, readOnly.reply, "the reply's revision did not change");
});

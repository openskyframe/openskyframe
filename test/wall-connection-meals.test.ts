// A meal slot's form and the meal plan on the wall display's connection module when the server is lost and answers
// again (#178), told through the in-memory adapters, with each request the module sends answered by the app's own
// handler for a paired wall display.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as settled } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { snapshotStore } from "../src/browser/calendar-snapshot.ts";
import type { CarriedCalendarView } from "../src/browser/wall-addresses.ts";
import { connectWallDisplay } from "../src/browser/wall-connection.ts";
import {
  inMemoryClock, inMemoryNetwork, inMemoryPage, inMemoryStorage, type InMemoryRequest, type RenderedView,
} from "../src/browser/wall-connection-memory.ts";
import { origin, password } from "./series-fixture.ts";

// Thursday, June 10, 2027, at noon in America/Chicago.
const thursdayNoon = Date.UTC(2027, 5, 10, 17);
const dinner = "/wall/meals/slot?meal-date=2027-06-10&slot=dinner";
const paused = "Server connection lost. Saving is paused.";
const disconnected = "go to /wall/calendar?disconnected=1";
/** The words of the household's meal entries and of the draft, none of which may be kept outside the kept calendar content. */
const mealWords = ["Tacos", "Pancakes", "Curry", "Pizza with salad"];

/**
 * A claimed household in America/Chicago with one paired wall display, the meal overlay shown, and Tacos for dinner
 * and Pancakes for breakfast on Thursday, June 10, 2027. `serve` answers a request the module sent as the app does.
 */
async function mealsHousehold(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  const app = openAdministration({ directory, origin, passwordCost: 1024, now: () => thursdayNoon });
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0] ?? "";
  const wall = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0] ?? "";
  const code = (await (await send("/wall", wall)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1];
  assert.equal((await post("/admin/displays", { code: code ?? "" }, admin)).status, 303);
  assert.equal((await post("/wall/meals/overlay", { overlay: "shown", returnTo: "/wall/calendar?month=2027-06" }, wall)).status, 303);

  /** The slot as it is now, as the module asks for it: its revision. */
  async function revisionOf(address: string) {
    const sent = await app.handle(new Request(origin + address, { headers: { Cookie: wall, Accept: "application/json" } }));
    return (await sent.json() as { revision: string }).revision;
  }
  /** Saves an entry into a slot, as another wall display does. */
  async function plan(date: string, slot: string, entry: string) {
    const address = `/wall/meals/slot?meal-date=${date}&slot=${slot}`;
    assert.equal((await post(address, { revision: await revisionOf(address), entry }, wall)).status, 303, entry);
  }
  await plan("2027-06-10", "dinner", "Tacos");
  await plan("2027-06-10", "breakfast", "Pancakes");

  return {
    plan, revisionOf,
    page: async (path: string) => (await send(path, wall)).text(),
    revoke: async () => assert.equal((await post("/admin/displays/revoke", { displayId: "1" }, admin)).status, 303),
    /** Answers a request the module sent as the app answers the paired wall display's browser. */
    async serve(request: InMemoryRequest) {
      const sent = await app.handle(new Request(origin + request.url, {
        method: request.method,
        headers: { Origin: origin, Cookie: wall, ...(request.asksForJson ? { Accept: "application/json" } : {}) },
        ...(request.form === undefined ? {} : { body: new URLSearchParams(request.form) }),
      }));
      request.reply(sent.status, await sent.text());
    },
  };
}

type Household = Awaited<ReturnType<typeof mealsHousehold>>;

/** A wall display with nothing kept, whose clock reads the server's. */
function wallDisplay() {
  const storage = inMemoryStorage();
  const clock = inMemoryClock(thursdayNoon);
  return { storage, clock, snapshots: snapshotStore({ storage, lock: storage.lock, now: clock.now }) };
}

type Display = ReturnType<typeof wallDisplay>;

/**
 * Opens a page on a display. `moments` holds what the household saw of a form at the moment of each instruction.
 * `answer` has the app answer every request sent so far that has no answer yet, and each that follows from those.
 */
function open(home: Household, display: Display, rendered: RenderedView, typed: Record<string, string> = {}) {
  const network = inMemoryNetwork(display.clock);
  const moments: { told: string; seen: ReturnType<typeof page.seen> }[] = [];
  const told: string[] = [];
  const page = inMemoryPage(rendered, (instruction) => {
    told.push(instruction);
    moments.push({ told: instruction, seen: page.seen() });
  });
  Object.assign(page.form.fields, typed);
  connectWallDisplay({ storage: display.storage, clock: display.clock, network, page });
  let answered = 0;
  async function answer() {
    await settled();
    while (answered < network.requests.length) {
      await home.serve(network.requests[answered++]);
      await settled();
      await settled();
    }
  }
  /** The server is lost: the next request, 15 seconds later, fails, as does any after it. */
  async function loseServer() {
    await answer();
    display.clock.advance(15_000);
    await settled();
    while (answered < network.requests.length) {
      network.requests[answered++].fail();
      await settled();
    }
  }
  return { page, form: page.form, network, moments, told, answer, loseServer };
}

/** A slot's form, as the server rendered it for the slot as it is now. */
async function slotForm(home: Household, display: Display, typed: Record<string, string> = {}, address = dinner) {
  const opened = open(home, display, { kind: "form", action: "Saving", subject: { about: "stored", name: "Meal slot", staysOnlyWithDraft: true, draftField: "entry" }, address }, typed);
  opened.form.revision = await home.revisionOf(address);
  return opened;
}

/** The plan of the current week, as the server rendered it, carrying the calendar view given, if any. */
async function planPage(home: Household, display: Display, week: string | null = null, returnView?: CarriedCalendarView) {
  const page = await home.page(week === null ? "/wall/meals" : `/wall/meals?week=${week}`);
  const revision = page.match(/data-meal-plan-revision="([^"]+)"/)?.[1];
  assert.ok(revision);
  return open(home, display, { kind: "meal plan", week, revision, ...(returnView === undefined ? {} : { returnView }) });
}

/** Every string the display keeps, by the key it is kept under in its JSON, or under the storage key itself. */
function keptStrings(display: Display) {
  const found: { key: string; text: string }[] = [];
  const walk = (key: string, value: unknown) => {
    if (typeof value === "string") found.push({ key, text: value });
    else if (Array.isArray(value)) for (const item of value) walk(key, item);
    else if (typeof value === "object" && value !== null) for (const [inner, item] of Object.entries(value)) walk(inner, item);
  };
  for (const [key, value] of display.storage.entries) {
    let parsed: unknown = value;
    try {
      parsed = JSON.parse(value);
    } catch {
      // Kept as plain text.
    }
    walk(key, parsed);
  }
  return found;
}

/** No word of a meal entry or of the draft is kept by the display other than inside the kept calendar content. */
function assertNoMealKeptOutsideCalendar(display: Display) {
  for (const { key, text } of keptStrings(display)) {
    if (key === "calendarHtml") continue;
    for (const word of mealWords) assert.ok(!text.includes(word), `${word} is kept under ${key}: ${text}`);
  }
}

test("a slot's form with typed text keeps the text unchanged, disables its button and says saving is paused at the moment the server is lost, and at the moment the server answers again the button is enabled with the text unchanged", async (t) => {
  const home = await mealsHousehold(t);
  const display = wallDisplay();
  const { form, moments, answer, loseServer, told } = await slotForm(home, display, { entry: "Pizza with salad" });
  await answer();
  assert.equal(form.shown?.canSubmit, true);

  await loseServer();
  const lost = moments.at(-1);
  assert.equal(lost?.told, "show form");
  assert.deepEqual(lost?.seen.fields, { entry: "Pizza with salad" });
  assert.equal(lost?.seen.canSubmit, false);
  assert.equal(lost?.seen.message, paused);
  assert.ok(!told.some((instruction) => instruction.startsWith("go to")), told.join());
  // The calendar content kept from the last refresh holds the meals the calendar showed, and nothing else does.
  assert.match(display.snapshots.lastKept()?.calendarHtml ?? "", /Tacos/);
  assertNoMealKeptOutsideCalendar(display);

  display.clock.advance(3_000);
  await answer();
  const restored = moments.slice(moments.indexOf(lost as (typeof moments)[number]) + 1).find((moment) => moment.told === "show form");
  assert.deepEqual(restored?.seen.fields, { entry: "Pizza with salad" });
  assert.equal(restored?.seen.canSubmit, true);
  assert.equal(restored?.seen.message, "");
  assertNoMealKeptOutsideCalendar(display);
});

test("a slot's form posted through the module and refused with status 409 shows the entry as it is now for review with the draft unchanged, and a second press saves the draft over it", async (t) => {
  const home = await mealsHousehold(t);
  const display = wallDisplay();
  const opened = await slotForm(home, display, { entry: "Pizza with salad" });
  await opened.answer();
  // Someone else changes the slot after the form was opened.
  await home.plan("2027-06-10", "dinner", "Curry");

  opened.page.pressSubmit();
  await opened.answer();

  const posted = opened.network.requests.filter((request) => request.method === "POST");
  assert.equal(posted.length, 1);
  assert.equal(opened.form.shown?.error, "Another wall display changed this meal slot. Review the current meal entry before saving yours.");
  assert.equal(opened.form.shown?.showsCurrentEvent, true);
  assert.match(opened.page.seen().currentEvent ?? "", /<h2>Current meal entry<\/h2>\s*<p>Curry<\/p>/);
  assert.deepEqual(opened.page.seen().fields, { entry: "Pizza with salad" });
  assert.equal(opened.form.revision, await home.revisionOf(dinner));

  opened.page.pressSubmit();
  await opened.answer();
  assert.deepEqual(opened.told.slice(-2), ["hide", "go to /wall/meals?week=2027-06-06"]);
  assert.match(await home.page("/wall/meals"), /Pizza with salad/);
});

test("a slot's form after a stale save shows the draft unchanged and \"Unavailable while disconnected\" in place of the entry as it is now while the server is lost, and the entry as it is now again once it answers", async (t) => {
  const home = await mealsHousehold(t);
  const display = wallDisplay();
  const opened = await slotForm(home, display, { entry: "Pizza with salad" });
  await opened.answer();
  await home.plan("2027-06-10", "dinner", "Curry");
  opened.page.pressSubmit();
  await opened.answer();

  await opened.loseServer();
  assert.equal(opened.page.seen().currentEvent, "Unavailable while disconnected");
  assert.deepEqual(opened.page.seen().fields, { entry: "Pizza with salad" });
  assert.equal(opened.page.seen().message, paused);

  display.clock.advance(3_000);
  await opened.answer();
  assert.match(opened.page.seen().currentEvent ?? "", /<p>Curry<\/p>/);
  assert.deepEqual(opened.page.seen().fields, { entry: "Pizza with salad" });
  assert.equal(opened.page.seen().canSubmit, true);
  assertNoMealKeptOutsideCalendar(display);
});

/** Presses Save meal and has the app answer the snapshot request that goes before the save, which is then the latest request. */
async function pressSave(home: Household, { page, network }: Awaited<ReturnType<typeof slotForm>>) {
  page.pressSubmit();
  await settled();
  await home.serve(network.requests.at(-1) as InMemoryRequest);
  await settled();
  await settled();
  const save = network.requests.at(-1) as InMemoryRequest;
  assert.equal(save.method, "POST");
  return save;
}

for (const [outcome, draft, error] of [
  ["invalid", "x".repeat(201), "Enter a meal entry of up to 200 characters."],
  ["stale", "Pizza with salad", "Another wall display changed this meal slot. Review the current meal entry before saving yours."],
] as const) {
  test(`a slot's form posted through the module and answered "${outcome}" is told to mark entry in error, and to move focus to it once, which no later snapshot reply does again, and the mark goes at the press that sends the draft again (#453)`, async (t) => {
    const home = await mealsHousehold(t);
    const display = wallDisplay();
    const opened = await slotForm(home, display, { entry: draft });
    await opened.answer();
    if (outcome === "stale") await home.plan("2027-06-10", "dinner", "Curry");
    assert.equal(opened.form.shown?.fieldInError, undefined);
    const before = opened.told.length;

    opened.page.pressSubmit();
    await opened.answer();
    assert.deepEqual([opened.form.shown?.error, opened.form.shown?.fieldInError], [error, "entry"]);
    assert.deepEqual(opened.told.slice(before).slice(-2), ["show form", "focus entry"]);

    display.clock.advance(15_000);
    await opened.answer();
    assert.equal(opened.form.shown?.fieldInError, "entry");
    assert.equal(opened.told.filter((told) => told.startsWith("focus")).length, 1);

    await pressSave(home, opened);
    assert.deepEqual([opened.form.shown?.error, opened.form.shown?.fieldInError], ["", undefined]);
  });
}

test("a slot's form is not told to mark entry in error when an update pauses writes, when the connection is lost while saving, or when the slot is missing (#453)", async (t) => {
  const home = await mealsHousehold(t);
  for (const [label, respond] of [
    ["paused", (save: InMemoryRequest) => save.reply(503, { outcome: "paused", message: "The household is being updated." })],
    ["lost", (save: InMemoryRequest) => save.fail()],
    ["missing", (save: InMemoryRequest) => save.reply(404, { outcome: "missing" })],
  ] as const) {
    const opened = await slotForm(home, wallDisplay(), { entry: "Pizza with salad" });
    await opened.answer();
    respond(await pressSave(home, opened));
    await settled();

    assert.notEqual((opened.form.shown?.error ?? "") + (opened.form.shown?.message ?? ""), "", label);
    assert.equal(opened.form.shown?.fieldInError, undefined, label);
    assert.ok(!opened.told.some((told) => told.startsWith("focus")), label);
  }
});

test("a slot's form with no draft open leaves for the disconnected calendar when the server is lost", async (t) => {
  const home = await mealsHousehold(t);
  const display = wallDisplay();
  const { told, answer, loseServer } = await slotForm(home, display);
  await answer();

  await loseServer();

  assert.deepEqual(told.slice(-2), ["hide", disconnected]);
  assertNoMealKeptOutsideCalendar(display);
});

test("a slot's form whose meal entry was cleared has a draft open, to clear the slot, and stays when the server is lost", async (t) => {
  const home = await mealsHousehold(t);
  const opened = await slotForm(home, wallDisplay(), { entry: "" });
  await opened.answer();

  await opened.loseServer();

  assert.equal(opened.page.seen().message, paused);
  assert.deepEqual(opened.page.seen().fields, { entry: "" });
});

test("a slot's form the server rendered with a refused draft stays when the server is lost, though nothing has been typed into it since", async (t) => {
  const home = await mealsHousehold(t);
  const display = wallDisplay();
  const opened = open(home, display, {
    kind: "form", action: "Saving", subject: { about: "stored", name: "Meal slot", staysOnlyWithDraft: true, draftField: "entry" }, address: dinner,
    renderedError: "Enter the meal entry on one line.",
  });
  opened.form.revision = await home.revisionOf(dinner);
  await opened.answer();

  await opened.loseServer();

  assert.equal(opened.page.seen().message, paused);
  assert.ok(!opened.told.some((instruction) => instruction.startsWith("go to")), opened.told.join());
});

test("a slot's form pressed after an outage before the entry is told as it is now saves nothing over an entry that is told meanwhile, shows that entry for review with the draft unchanged, and saves at the next press", async (t) => {
  const home = await mealsHousehold(t);
  const display = wallDisplay();
  const opened = await slotForm(home, display, { entry: "Pizza with salad" });
  await opened.answer();
  await home.plan("2027-06-10", "dinner", "Curry");
  opened.page.pressSubmit();
  await opened.answer();
  await opened.loseServer();
  await home.plan("2027-06-10", "dinner", "Pancakes");
  const changed = await home.revisionOf(dinner);

  display.clock.advance(3_000);
  await settled();
  const { requests } = opened.network;
  await home.serve(requests[requests.length - 1]);
  await settled();
  assert.equal(requests.at(-1)?.asksForJson, true);
  opened.page.pressSubmit();
  // The entry as it is now is answered first, and then whatever the press asked.
  await opened.answer();
  assert.equal(await home.revisionOf(dinner), changed);
  assert.equal(requests.filter((request) => request.method === "POST").length, 1);
  assert.equal(opened.form.shown?.error, "Another wall display changed this meal slot. Review the current meal entry before saving yours.");
  assert.match(opened.page.seen().currentEvent ?? "", /<h2>Current meal entry<\/h2>\s*<p>Pancakes<\/p>/);
  assert.deepEqual(opened.page.seen().fields, { entry: "Pizza with salad" });
  assert.equal(opened.page.seen().canSubmit, true);

  opened.page.pressSubmit();
  await opened.answer();
  assert.equal(opened.told.at(-1), "go to /wall/meals?week=2027-06-06");
  assert.match(await home.page("/wall/meals"), /Pizza with salad/);
});

test("the plan page leaves for the disconnected calendar when the server is lost, and when the server answers again the wall display is on the calendar and not on the plan page", async (t) => {
  const home = await mealsHousehold(t);
  const display = wallDisplay();
  const plan = await planPage(home, display);
  await plan.answer();
  assert.deepEqual(plan.network.requests.map(({ url }) => url), ["/wall/snapshot", "/wall/meals/reply"]);
  assert.deepEqual(plan.told, ["reveal"]);

  await plan.loseServer();
  assert.deepEqual(plan.told.slice(-2), ["hide", disconnected]);
  // Only the calendar is kept: its content with the meals it showed, and nothing else of the plan.
  assert.match(display.snapshots.lastKept()?.calendarHtml ?? "", /Pancakes/);
  assertNoMealKeptOutsideCalendar(display);

  // The disconnected calendar page, opened while the server is still unreachable.
  const calendar = open(home, display, { kind: "disconnected", shows: undefined });
  await settled();
  calendar.network.requests[0].fail();
  await settled();
  assert.equal(calendar.page.screen()?.message, "Disconnected · Calendar read-only");
  assert.match(calendar.page.screen()?.calendar?.html ?? "", /Tacos/);
  assertNoMealKeptOutsideCalendar(display);

  display.clock.advance(3_000);
  await calendar.answer();
  assert.deepEqual(calendar.told.slice(-1), ["go to /wall/calendar?month=2027-06"]);
  assert.ok(!calendar.told.some((instruction) => instruction.includes("/wall/meals")), calendar.told.join());
  assertNoMealKeptOutsideCalendar(display);
});

test("an open plan page is replaced when a slot of its week changes at the server, and a change to a slot of another week replaces nothing", async (t) => {
  const home = await mealsHousehold(t);
  const display = wallDisplay();
  const plan = await planPage(home, display, "2027-06-10");
  await plan.answer();

  await home.plan("2027-06-17", "lunch", "Curry");
  display.clock.advance(15_000);
  await plan.answer();
  assert.deepEqual(plan.network.requests.slice(-1).map(({ url }) => url), ["/wall/meals/reply?week=2027-06-10"]);
  assert.deepEqual(plan.told, ["reveal"]);

  await home.plan("2027-06-12", "snack", "Apples");
  display.clock.advance(15_000);
  await plan.answer();
  assert.deepEqual(plan.told, ["reveal", "hide", "reload"]);
  assert.equal(display.clock.waiting(), 0);
});

test("a plan page whose meal plan reply is not one stays as it is and asks again, and one answered with status 403 goes to pairing", async (t) => {
  const home = await mealsHousehold(t);
  const display = wallDisplay();
  const plan = await planPage(home, display);
  await settled();
  await home.serve(plan.network.requests[0]);
  await settled();
  await settled();
  plan.network.requests[1].reply(500, "Internal error");
  await settled();
  assert.deepEqual(plan.told, ["reveal"]);

  display.clock.advance(15_000);
  await settled();
  await home.serve(plan.network.requests[2]);
  await settled();
  await settled();
  plan.network.requests[3].reply(403, "");
  await settled();
  await settled();
  assert.deepEqual(plan.told, ["reveal", "hide", "go to /wall"]);
  assert.equal(display.snapshots.lastKept(), undefined);
});

test("on reconnect after the plan page left for the disconnected calendar, a display whose pairing was revoked is shown pairing and keeps nothing of the plan", async (t) => {
  const home = await mealsHousehold(t);

  // The plan page left for the disconnected calendar, which finds the pairing revoked when the server answers again.
  const display = wallDisplay();
  const plan = await planPage(home, display);
  await plan.loseServer();
  const calendar = open(home, display, { kind: "disconnected", shows: undefined });
  await settled();
  calendar.network.requests[0].fail();
  await settled();
  await home.revoke();
  display.clock.advance(3_000);
  await calendar.answer();
  assert.deepEqual(calendar.told.slice(-1), ["go to /wall"]);
  assert.equal(display.snapshots.lastKept(), undefined);
  assert.deepEqual(keptStrings(display).filter(({ text }) => mealWords.some((word) => text.includes(word))), []);
});

test("a slot's form with a draft open when the server was lost goes to pairing when the server answers again and the display's pairing was revoked", async (t) => {
  const home = await mealsHousehold(t);
  const display = wallDisplay();
  const form = await slotForm(home, display, { entry: "Pizza with salad" });
  await form.loseServer();
  assert.equal(form.page.seen().message, paused);

  await home.revoke();
  display.clock.advance(3_000);
  await form.answer();

  assert.deepEqual(form.told.slice(-2), ["hide", "go to /wall"]);
  assert.equal(display.snapshots.lastKept(), undefined);
  assert.deepEqual(keptStrings(display).filter(({ text }) => mealWords.some((word) => text.includes(word))), []);
});

// --- The calendar view the meals pages carry (owner's ruling on the spec #86 flow-down) ---

for (const [carried, query] of [
  [{ kind: "week", date: "2027-06-23" }, "view=week&date=2027-06-23"], [{ kind: "week" }, "view=week"], [{ kind: "day", date: "2027-06-10" }, "view=day&date=2027-06-10"],
] as const) {
  test(`the plan page, its address carrying ${query}, asks for that view's snapshot and keeps it, and leaves for that view's disconnected page when the server is lost`, async (t) => {
    const home = await mealsHousehold(t);
    const display = wallDisplay();
    const plan = await planPage(home, display, null, carried);
    await plan.answer();
    assert.deepEqual(plan.network.requests.map(({ url }) => url), [`/wall/snapshot?${query}`, "/wall/meals/reply"]);
    const kept = display.snapshots.lastKept();
    assert.equal(kept?.view, carried.kind);

    await plan.loseServer();
    assert.deepEqual(plan.told.slice(-2), ["hide", `go to /wall/calendar?disconnected=1&${query}`]);
    assertNoMealKeptOutsideCalendar(display);
  });

  test(`a slot's form with no draft, its address carrying ${query}, asks for that view's snapshot and leaves for that view's disconnected page when the server is lost`, async (t) => {
    const home = await mealsHousehold(t);
    const display = wallDisplay();
    const address = `${dinner}&${query}`;
    const opened = open(home, display, { kind: "form", action: "Saving", subject: { about: "stored", name: "Meal slot", staysOnlyWithDraft: true, draftField: "entry", returnView: carried }, address });
    opened.form.revision = await home.revisionOf(address);
    await opened.answer();
    assert.equal(opened.network.requests[0].url, `/wall/snapshot?${query}`);

    await opened.loseServer();
    assert.deepEqual(opened.told.slice(-2), ["hide", `go to /wall/calendar?disconnected=1&${query}`]);
    assertNoMealKeptOutsideCalendar(display);
  });
}

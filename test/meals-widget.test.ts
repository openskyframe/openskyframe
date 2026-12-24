// The meals widget: requests to the application's handler. What is observed is the calendar page the widget is on,
// the snapshot reply that page asks for, and the plan its link leads to.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { pressed } from "./layout-editor-form.ts";
import { recordedPasswordCost } from "./recorded-household.ts";
import { origin, password, postedBy, withFields } from "./series-fixture.ts";

const editor = "/admin/layout";
const june = "/wall/calendar?month=2027-06";
const textOf = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

// Midnight in America/Chicago between Thursday, June 10, 2027 and Friday, June 11.
const midnight = Date.UTC(2027, 5, 11, 5);
const thursdayNoon = Date.UTC(2027, 5, 10, 17);

/** A claimed household in America/Chicago with one paired wall display, whose left region holds the meals widget. */
async function mealsHousehold(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  let clock = thursdayNoon;
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost, now: () => clock });
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string> | [string, string][], cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  const cookieOf = (response: Response) => response.headers.get("set-cookie")?.split(";")[0] ?? "";
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = cookieOf(await post("/sign-in", { password }));
  const wall = cookieOf(await post("/wall/connect", { serverUrl: origin + "/" }));
  const waiting = await (await send("/wall", wall)).text();
  await post("/admin/displays", { code: waiting.match(/<code>([A-F0-9-]+)<\/code>/)?.[1] ?? "" }, admin);
  const page = async (address = june, cookie = wall) => {
    const response = await send(address, cookie);
    assert.equal(response.status, 200, address);
    return response.text();
  };
  const step = async (opened: string, button: string, changes: Record<string, string> = {}) => {
    const response = await post(editor, pressed(opened, button, changes), admin);
    assert.equal(response.status, 200, button);
    return response.text();
  };
  let opened = await step(await page(editor, admin), "Turn on the left region");
  opened = await step(opened, "Add widget to the left region", { "left.add": "meals" });
  assert.equal((await post(editor, pressed(opened, "Save wall layout"), admin)).status, 303);

  return {
    page,
    /** Moves the server's clock. */
    at(instant: number) { clock = instant; },
    /** Opens a slot's form, fills it with an entry and saves it. */
    async plan(date: string, slot: string, entry: string) {
      const { path, fields } = postedBy(await page(`/wall/meals/slot?meal-date=${date}&slot=${slot}`));
      assert.equal((await post(path, withFields(fields, { entry }), wall)).status, 303, `${date} ${slot}`);
    },
    async switchOverlay(overlay: "shown" | "hidden") {
      assert.equal((await post("/wall/meals/overlay", { overlay, returnTo: june }, wall)).status, 303);
    },
    async snapshot() {
      return JSON.parse(await page("/wall/snapshot?month=2027-06")) as { revision: string; calendarHtml: string; perimeterHtml: string };
    },
  };
}

/** The meals widget's section in a calendar page or in a snapshot reply's regions. */
function sectionOf(markup: string) {
  const found = markup.match(/<section class="widget" data-widget="meals"[^>]*>[\s\S]*?<\/section>/)?.[0];
  assert.ok(found, "Expected the meals widget");
  return found;
}

/** The meals widget as a person reads it. */
function mealsWidget(markup: string) {
  const section = sectionOf(markup);
  const title = section.match(/<p class="widget-title"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? "";
  return {
    state: section.match(/data-widget-state="([^"]*)"/)?.[1],
    title: textOf(title),
    titleLink: title.match(/<a href="([^"]*)" aria-label="([^"]*)"/)?.slice(1),
    meals: Array.from(section.matchAll(/<li>([\s\S]*?)<\/li>/g), ([, meal]) => textOf(meal)),
    words: Array.from(section.matchAll(/<p class="widget-(?:empty|unavailable)">([^<]*)<\/p>/g), ([, words]) => words),
    links: Array.from(section.matchAll(/<a\b[^>]*href="([^"]*)"/g), ([, href]) => href),
  };
}

test("the meals widget shows the current household date's filled slots in slot order, each with its slot's name, and no empty slot and no other date's", async (t) => {
  const home = await mealsHousehold(t);
  // Saved out of slot order, so that the order shown is the slots' and not the saves'.
  await home.plan("2027-06-10", "snack", "Apples");
  await home.plan("2027-06-10", "dinner", "Tacos & <rice>");
  await home.plan("2027-06-10", "breakfast", "Pancakes");
  await home.plan("2027-06-09", "lunch", "Yesterday's soup");
  await home.plan("2027-06-11", "lunch", "Tomorrow's salad");

  const some = mealsWidget(await home.page());
  assert.equal(some.state, "ready");
  assert.deepEqual(some.meals, ["Breakfast Pancakes", "Dinner Tacos &amp; &lt;rice&gt;", "Snack Apples"]);
  assert.deepEqual(some.words, []);

  await home.plan("2027-06-10", "lunch", "Soup");
  assert.deepEqual(mealsWidget(await home.page()).meals, ["Breakfast Pancakes", "Lunch Soup", "Dinner Tacos &amp; &lt;rice&gt;", "Snack Apples"]);

  // Another month shown on the calendar does not change which date is today.
  assert.deepEqual(mealsWidget(await home.page("/wall/calendar?month=2028-01")).meals.length, 4);
});

test("the meals widget links to the meal plan for the current week, by a name that tells it from the page's other links", async (t) => {
  const home = await mealsHousehold(t);
  await home.plan("2027-06-10", "dinner", "Tacos");
  await home.switchOverlay("shown");
  const page = await home.page();
  const { title, titleLink } = mealsWidget(page);
  assert.equal(title, "Meals today");
  // The month the calendar shows is carried to the plan, which is of the current week.
  assert.deepEqual(titleLink, ["/wall/meals?month=2027-06", "Meals today, open the meal plan"]);
  const names = Array.from(page.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g), ([, attributes, content]) => attributes.match(/aria-label="([^"]*)"/)?.[1] ?? textOf(content));
  assert.deepEqual(names.filter((name) => name === "Meals today, open the meal plan").length, 1);
  assert.ok(names.includes("Meals"), "the navigation bar's link, which the widget's is told from");
  assert.match(await home.page("/wall/meals"), /<h1>Meals, June 6 to 12, 2027<\/h1>/);
});

test("with nothing planned today the meals widget says so and links to the meal plan", async (t) => {
  const home = await mealsHousehold(t);
  await home.plan("2027-06-11", "dinner", "Tomorrow's tacos");
  const { state, meals, words, links } = mealsWidget(await home.page());
  assert.equal(state, "empty");
  assert.deepEqual(meals, []);
  assert.deepEqual(words, ["Nothing planned today."]);
  assert.deepEqual(links, ["/wall/meals?month=2027-06", "/wall/meals?month=2027-06"]);

  // A slot that was filled and cleared again is empty.
  await home.plan("2027-06-10", "dinner", "Tacos");
  assert.equal(mealsWidget(await home.page()).state, "ready");
  await home.plan("2027-06-10", "dinner", "");
  assert.equal(mealsWidget(await home.page()).state, "empty");
});

test("just after household midnight the meals widget shows the new date's slots, and an open calendar page is out of date", async (t) => {
  const home = await mealsHousehold(t);
  await home.plan("2027-06-10", "dinner", "Thursday tacos");
  await home.plan("2027-06-11", "dinner", "Friday fish");
  home.at(midnight - 1);
  assert.deepEqual(mealsWidget(await home.page()).meals, ["Dinner Thursday tacos"]);
  const before = (await home.snapshot()).revision;
  home.at(midnight);
  assert.deepEqual(mealsWidget(await home.page()).meals, ["Dinner Friday fish"]);
  assert.notEqual((await home.snapshot()).revision, before);
});

test("an open calendar page is out of date once a slot its meals widget shows is saved", async (t) => {
  const home = await mealsHousehold(t);
  const before = (await home.snapshot()).revision;
  await home.plan("2027-06-10", "dinner", "Tacos");
  assert.notEqual((await home.snapshot()).revision, before);
});

test("the meals widget is the same with the meal overlay shown and hidden", async (t) => {
  const home = await mealsHousehold(t);
  for (const planned of [false, true]) {
    if (planned) await home.plan("2027-06-10", "dinner", "Tacos");
    const hidden = sectionOf(await home.page());
    await home.switchOverlay("shown");
    assert.equal(sectionOf(await home.page()), hidden);
    await home.switchOverlay("hidden");
  }
});

test("the snapshot reply holds the meals widget as its title and “Unavailable while disconnected”, with no meal entry and no link", async (t) => {
  const home = await mealsHousehold(t);
  await home.plan("2027-06-10", "dinner", "Tacos");
  const snapshot = await home.snapshot();
  const { state, title, meals, words, links } = mealsWidget(snapshot.perimeterHtml);
  assert.deepEqual({ state, title, meals, words, links }, {
    state: "disconnected", title: "Meals today", meals: [], words: ["Unavailable while disconnected"], links: [],
  });
  assert.doesNotMatch(sectionOf(snapshot.perimeterHtml), /data-widget-kept/);
  // With the overlay hidden, no part of the reply holds the entry.
  assert.doesNotMatch(JSON.stringify(snapshot), /Tacos/);
  // With it shown, the entry is the calendar's alone.
  await home.switchOverlay("shown");
  const withOverlay = await home.snapshot();
  assert.match(withOverlay.calendarHtml, /Tacos/);
  assert.doesNotMatch(withOverlay.perimeterHtml, /Tacos/);
});

test("the meals widget on a week view leads to the meal plan carrying that week, and on the view of today carrying the kind alone, as the navigation bar's Meals does (owner's ruling on the spec #86 flow-down)", async (t) => {
  const home = await mealsHousehold(t);
  for (const [calendar, plan] of [
    ["/wall/calendar?view=week&date=2027-06-23", "/wall/meals?view=week&date=2027-06-23"], ["/wall/calendar?view=week", "/wall/meals?view=week"],
    [june, "/wall/meals?month=2027-06"], ["/wall/calendar", "/wall/meals"],
  ]) {
    const { titleLink, links } = mealsWidget(await home.page(calendar));
    assert.equal(titleLink?.[0].replaceAll("&amp;", "&"), plan, calendar);
    assert.deepEqual(links.map((href) => href.replaceAll("&amp;", "&")), [plan, plan], calendar);
  }
});

// Where a press that could not reach the server leaves the wall display (#470): on the calendar view it was made on, by
// the address that an answered press leads to. The connection module is told through the in-memory adapters, and the
// address a press is posted to is read from the page the server sends, so that a control that stops naming its view
// fails here. What the disconnected calendar says of the press is in wall-connection-one-press.test.ts.
import assert from "node:assert/strict";
import { setImmediate as settled } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import {
  calendarViewMarked, carriedCalendarView, disconnectedPageReturnView, unansweredPressWords,
} from "../src/browser/wall-addresses.ts";
import { connectWallDisplay } from "../src/browser/wall-connection.ts";
import { inMemoryClock, inMemoryNetwork, inMemoryPage, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";
import { wallHooks } from "../src/browser/wall-markup.ts";
import { householdWith } from "./profiles-fixture.ts";
import { origin, withFields, type Fields } from "./series-fixture.ts";

// Tuesday, June 1, 2027, at noon in America/Chicago. The fixture's household starts on January 4 at noon UTC.
const juneFirst = Date.UTC(2027, 5, 1, 17);
const fixtureStart = Date.UTC(2027, 0, 4, 12);

const unescaped = (value: string) => value.replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");
const searchOf = (address: string) => new URL(address, origin).search;

/** What a browser posts, and where, when the button with the accessible name given is pressed. */
function pressOf(page: string, name: string) {
  for (const [, action, content] of page.matchAll(/<form\b[^>]*\bmethod="post"[^>]*\baction="([^"]+)"[^>]*>([\s\S]*?)<\/form>/g)) {
    for (const [, attributes, text] of content.matchAll(/<button type="submit"([^>]*)>([\s\S]*?)<\/button>/g)) {
      const attribute = (named: string) => attributes.match(new RegExp(` ${named}="([^"]*)"`))?.[1];
      if (unescaped(attribute("aria-label") ?? text.replace(/<[^>]+>/g, "").trim()) !== name) continue;
      const fields: Fields = Array.from(content.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g), ([, field, value]) => [field, unescaped(value)]);
      const own = attribute("name");
      if (own !== undefined) fields.push([own, unescaped(attribute("value") ?? "")]);
      return { address: unescaped(action), fields };
    }
  }
  return assert.fail(`Expected a button named ${name}`);
}

/** The household on June 1, 2027, with one profile, a chore of every day, and a list with two unchecked items and a checked one. */
async function household(t: TestContext) {
  const home = await householdWith(t, "Teen");
  assert.equal((await home.post("/admin/chores", { title: "Water the plants", notes: "", schedule: "daily" }, home.admin)).status, 303);
  home.pass(juneFirst - fixtureStart);

  async function served(address: string) {
    const response = await home.send(address, home.wall);
    assert.equal(response.status, 200, address);
    return response.text();
  }
  /** Presses a button of the page at an address while the server answers, and gives where the answer leads. */
  async function pressAnswered(address: string, name: string) {
    const { address: postedTo, fields } = pressOf(await served(address), name);
    const answer = await home.post(postedTo, fields, home.wall);
    assert.equal(answer.status, 303, name);
    return answer.headers.get("location");
  }
  const index = await home.open("/wall/lists");
  const list = (await home.post(index.path, withFields(index.fields, { name: "Groceries" }), home.wall)).headers.get("location") ?? "";
  for (const text of ["Milk", "Bread", "Eggs"]) {
    const listId = new URL(list, origin).searchParams.get("list") ?? "";
    assert.equal((await home.post("/wall/lists/items", { list: listId, requestId: crypto.randomUUID(), text }, home.wall)).status, 303, text);
  }
  await pressAnswered(list, "Check off Eggs");
  return { served, pressAnswered };
}
type Household = Awaited<ReturnType<typeof household>>;

/** A wall display that opened the calendar at an address and had one snapshot reply there, so that it keeps that calendar. */
async function displayOn({ served }: Household, address: string) {
  const storage = inMemoryStorage();
  const clock = inMemoryClock(juneFirst);
  const calendar = await served(address);
  const hook = (name: string) => calendar.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? assert.fail(name);
  const network = inMemoryNetwork(clock);
  // As the browser adapter reads the page: the view from its markup, and whether it follows today from its address.
  connectWallDisplay({ storage, clock, network, page: inMemoryPage({
    kind: "calendar", shows: calendarViewMarked(hook(wallHooks.pairedCalendar)), followsToday: carriedCalendarView(searchOf(address)).date === undefined,
    title: "The calendar", calendarHtml: "<p>The calendar</p>", perimeterHtml: "",
    refreshedAt: juneFirst, requestedAt: juneFirst, revision: hook(wallHooks.calendarRevision),
  }) });
  await settled();
  network.requests[0].reply(200, JSON.parse(await served(network.requests[0].url)));
  await settled();
  return { calendar, storage, clock };
}

/** The disconnected calendar page that the service worker answers a press with, at the address the press was posted to. */
async function pressUnanswered({ storage, clock }: Pick<Awaited<ReturnType<typeof displayOn>>, "storage" | "clock">, postedTo: string) {
  const { pathname, search } = new URL(postedTo, origin);
  const unansweredPress = unansweredPressWords(pathname, search);
  assert.ok(unansweredPress, `Expected ${postedTo} to be a one-press address`);
  const network = inMemoryNetwork(clock);
  const page = inMemoryPage({ kind: "disconnected", shows: disconnectedPageReturnView(pathname, search), unansweredPress });
  connectWallDisplay({ storage, clock, network, page });
  await settled();
  return { network, page };
}

/** Every address the page was told to go to, and a reload as itself. */
const wentTo = (page: ReturnType<typeof inMemoryPage>) => page.instructions.filter((told) => told === "reload" || told.startsWith("go to ")).map((told) => told.replace("go to ", ""));

/** Asserts where a press posted to an address leaves the display, by each way back, and that nothing sends it again. */
async function leadsTo(display: Awaited<ReturnType<typeof displayOn>>, postedTo: string, returns: string, restore: string) {
  const restored = await pressUnanswered(display, postedTo);
  restored.page.putAway();
  restored.page.restore();
  await settled();

  const reconnected = await pressUnanswered(display, postedTo);
  reconnected.network.requests[0].reply(200);
  await settled();
  assert.deepEqual({ returns: wentTo(reconnected.page), restore: wentTo(restored.page) }, { returns: [returns], restore: [restore] }, postedTo);

  for (const { network } of [restored, reconnected]) {
    assert.deepEqual(network.requests.map(({ method, url }) => method + " " + url), ["GET /wall/pairing-status"]);
  }
}

const calendarOnly = { control: "calendar only", button: "Hide widgets" };
const mealOverlay = { control: "the meal overlay", button: "Meals on the calendar" };
const profileFilter = { control: "the profile filter", button: "Hide events for Teen" };

/** The views that calendar only and the meal overlay come back to by the very address they were pressed on. */
const sameAddress = [
  { on: "/wall/calendar", restore: "/wall/calendar?disconnected=1" },
  { on: "/wall/calendar?month=2027-07", restore: "/wall/calendar?disconnected=1&month=2027-07" },
  { on: "/wall/calendar?view=day", restore: "/wall/calendar?disconnected=1&view=day" },
  { on: "/wall/calendar?view=day&date=2027-06-23", restore: "/wall/calendar?disconnected=1&view=day&date=2027-06-23" },
  { on: "/wall/calendar?view=week", restore: "/wall/calendar?disconnected=1&view=week" },
  { on: "/wall/calendar?view=week&date=2027-06-23", restore: "/wall/calendar?disconnected=1&view=week&date=2027-06-23" },
  { on: "/wall/calendar?view=agenda", restore: "/wall/calendar?disconnected=1&view=agenda" },
  { on: "/wall/calendar?view=agenda&date=2027-06-23", restore: "/wall/calendar?disconnected=1&view=agenda&date=2027-06-23" },
];

const switches = [
  ...[calendarOnly, mealOverlay].flatMap((pressed) => sameAddress.map((row) => ({ ...pressed, ...row, returns: row.on }))),
  { ...profileFilter, on: "/wall/calendar?month=2027-07", returns: "/wall/calendar?month=2027-07", restore: "/wall/calendar?disconnected=1&month=2027-07" },
  // An answered press of the filter leads to the view at its date, on a view that follows today too.
  { ...profileFilter, on: "/wall/calendar", returns: "/wall/calendar?month=2027-06", restore: "/wall/calendar?disconnected=1&month=2027-06" },
  { ...profileFilter, on: "/wall/calendar?view=day", returns: "/wall/calendar?view=day&date=2027-06-01", restore: "/wall/calendar?disconnected=1&view=day&date=2027-06-01" },
];

for (const { control, button, on, returns, restore } of switches) {
  test(`${control} pressed on ${on} while the server cannot be reached leads to ${returns} when it answers again, as an answered press does, and to ${restore} when the page is restored, and is not sent again`, async (t) => {
    const home = await household(t);
    const display = await displayOn(home, on);
    await leadsTo(display, pressOf(display.calendar, button).address, returns, restore);
    assert.equal(await home.pressAnswered(on, button), returns);
  });
}

test("calendar only and the meal overlay, pressed on a kind of view whose address names a date that does not exist, lead to that kind's view of today, which the address shows and an answered press returns to", async (t) => {
  const home = await household(t);
  const shownAt = async (address: string) => (await home.served(address)).match(new RegExp(` ${wallHooks.pairedCalendar}="([^"]*)"`))?.[1];
  for (const kind of ["day", "week", "agenda"]) {
    const [on, ofToday] = [`/wall/calendar?view=${kind}&date=2027-02-30`, `/wall/calendar?view=${kind}`];
    assert.equal(await shownAt(on), kind + ":2027-06-01");
    for (const { button } of [calendarOnly, mealOverlay]) {
      const display = await displayOn(home, on);
      await leadsTo(display, pressOf(display.calendar, button).address, ofToday, `/wall/calendar?disconnected=1&view=${kind}`);
    }
    assert.equal(await home.pressAnswered(on, mealOverlay.button), on);
    assert.equal(await shownAt(ofToday), kind + ":2027-06-01");
  }
});

/** The page a display opens from another by a link to an address that starts as given, such as the navigation bar's. */
async function followed(home: Household, page: string, start: string) {
  const href = linksTo(page, start)[0];
  assert.ok(href, `Expected a link to ${start}`);
  return home.served(href);
}

const linksTo = (page: string, start: string) => Array.from(page.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g), ([, href]) => unescaped(href)).filter((href) => href.startsWith(start));

/** The accessible name of the page's first button whose name starts with the word given. */
function buttonNamed(page: string, word: string) {
  const name = page.match(new RegExp(`<button type="submit"[^>]* aria-label="(${word} [^"]+)"`))?.[1];
  return name === undefined ? assert.fail(`Expected a button named ${word}`) : unescaped(name);
}

for (const { on, returns, restore } of [
  { on: "/wall/calendar", returns: "/wall/calendar", restore: "/wall/calendar?disconnected=1" },
  { on: "/wall/calendar?month=2027-07", returns: "/wall/calendar?month=2027-07", restore: "/wall/calendar?disconnected=1&month=2027-07" },
  { on: "/wall/calendar?view=week", returns: "/wall/calendar?view=week", restore: "/wall/calendar?disconnected=1&view=week" },
  { on: "/wall/calendar?view=day&date=2027-06-23", returns: "/wall/calendar?view=day&date=2027-06-23", restore: "/wall/calendar?disconnected=1&view=day&date=2027-06-23" },
]) {
  test(`a list's one-press controls and a chore's Complete and Undo, on pages reached from ${on}, lead to ${returns} when the server answers again and to ${restore} when the page is restored`, async (t) => {
    const home = await household(t);
    const calendar = await home.served(on);
    const pressOn = async (page: string, button: string) => leadsTo(await displayOn(home, on), pressOf(page, button).address, returns, restore);

    const list = await followed(home, await followed(home, calendar, "/wall/lists"), "/wall/lists/view?");
    for (const button of ["Check off Milk", "Move down Milk", "Move up Bread", "Remove Milk", "Uncheck Eggs"]) await pressOn(list, button);
    await pressOn(await followed(home, list, "/wall/lists/remove-checked"), "Remove 1 checked item");

    const chores = await followed(home, calendar, "/wall/chores");
    const complete = buttonNamed(chores, "Complete");
    await pressOn(chores, complete);
    await home.pressAnswered(linksTo(calendar, "/wall/chores")[0], complete);
    const completed = await followed(home, calendar, "/wall/chores");
    await pressOn(completed, buttonNamed(completed, "Undo"));
  });
}

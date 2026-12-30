// A wall display's night hours in Firefox (#367): a night that passes on the display's clock and on the server's, with
// nobody touching the display, and the administrator's controls for it. Both clocks are the test's, and it is always the
// same evening in Chicago, whatever the time is where the test runs.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Page } from "playwright-core";
import { wallHandoverUrl, wallSnapshotPath } from "../../src/browser/wall-addresses.ts";
import { withDatabase } from "../recorded-household.ts";
import { answered, dark, idleWall, jump, lit, minutes, run, turn } from "./idle-wall.ts";
import { standInClient } from "./stand-in-client.ts";
import { idleControls, pairedEditingWall, setWallIdleSettings, type HouseholdOptions } from "./support.ts";

const hours = 60 * minutes;
const chicago = (time: string) => Date.parse(`2027-06-${time}:00-05:00`);
const evening = chicago("10T21:00");
const nightHours = { from: "22:00", to: "06:00" };
const shows = (wall: Page) => wall.evaluate((dark) => ({ picture: document.querySelectorAll("canvas.idle-layer").length, black: document.querySelectorAll(dark).length }), dark);
const [calendar, picture, black] = [{ picture: 0, black: 0 }, { picture: 1, black: 0 }, { picture: 0, black: 1 }];

/**
 * A wall display whose clock is `slow` by so much, with a server whose clock goes with it. `pass` moves both, and `until`
 * moves them to a time of the household.
 */
async function nightWall(t: TestContext, { slow = 0, ...options }: HouseholdOptions = {}) {
  let now = evening;
  const household = await idleWall(t, { ...options, slow, now: () => now });
  const { wall } = household;
  const pass = async (time: number) => {
    await answered(wall);
    now += time;
    await jump(wall, time);
    await answered(wall);
  };
  /** The server's clock goes by the display's from here on, which has moved by itself while a page opened. */
  const together = async () => {
    now = await wall.evaluate(() => Date.now()) + slow;
    await pass(16_000);
  };
  await together();
  /** The same with every frame in between. */
  const runs = async (time: number) => {
    now += time;
    await run(wall, time);
  };
  return { ...household, pass, runs, together, until: (time: number) => pass(time - now) };
}

test("a night at a wall display: Falling pieces runs in the evening, the window is black at the time the night starts, a touch brings the calendar, two minutes later it is black again, and at the end the calendar is there with no touch", { timeout: 150_000 }, async (t) => {
  const { wall, admin, canvas, pass, runs, until } = await nightWall(t, { hasTouch: true });
  await setWallIdleSettings(admin, 1, { nightHours });
  await pass(16_000);
  assert.deepEqual(await shows(wall), calendar);
  await wall.touchscreen.tap(5, 5);
  await pass(10 * minutes);
  await canvas.waitFor();
  await runs(2000);
  assert.deepEqual(await shows(wall), picture);
  await until(chicago("10T22:00") - 1000);
  assert.deepEqual(await shows(wall), picture);
  await until(chicago("10T22:00"));
  await wall.locator(dark).waitFor();
  assert.equal((await lit(wall, admin)).pixels, 0);

  await until(chicago("11T02:00"));
  assert.deepEqual(await shows(wall), black);
  await wall.touchscreen.tap(960, 540);
  // The page that was held through midnight, with an event that has ended, is replaced as the touch is over.
  await runs(1000);
  await wall.locator(dark).waitFor({ state: "detached" });
  await wall.locator("main:not([hidden]) .calendar a[href]").first().waitFor();
  assert.ok((await lit(wall, admin)).pixels > 0);
  const sinceTouch = () => wall.evaluate(() => Date.now() - Number(localStorage.getItem("openskyframe.lastTouch")));
  await pass(2 * minutes - await sinceTouch() - 1000);
  assert.deepEqual(await shows(wall), calendar);
  await pass(1000);
  await wall.locator(dark).waitFor();
  assert.equal((await lit(wall, admin)).pixels, 0);

  await until(chicago("11T06:00") - 1000);
  assert.deepEqual(await shows(wall), black);
  await pass(1000);
  await wall.locator(dark).waitFor({ state: "detached" });
  const link = wall.locator("main:not([hidden]) .calendar a[href]").first();
  await link.waitFor();
  assert.ok((await lit(wall, admin)).pixels > 0);
  assert.deepEqual(await shows(wall), calendar);
  // It is the day's calendar, and the first touch of the morning reaches it.
  assert.equal(await wall.evaluate(() => document.querySelector(".today .day-number, [aria-current='date']")?.textContent?.includes("11")), true);
  const address = wall.url();
  await link.tap();
  await wall.waitForURL((url) => url.href !== address);
});

for (const view of ["week", "day", "agenda"]) {
  test(`the picture that runs on the ${view} view of today is black at the time the night starts, and at the end that view is there with no touch, of the new day`, { timeout: 120_000 }, async (t) => {
    const { wall, admin, canvas, dataDirectory, origin, pass, runs, until, together } = await nightWall(t);
    withDatabase(dataDirectory, (database) => {
      database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES ('new', 'timed', ?, ?, 'Swimming', '', '', 'America/Chicago')")
        .run(new Date(chicago("11T09:00")).toISOString(), new Date(chicago("11T10:00")).toISOString());
    });
    await setWallIdleSettings(admin, 1, { nightHours });
    const address = `${origin}/wall/calendar?view=${view}`;
    await wall.goto(address);
    await wall.getByRole("link", { name: /^Dentist/ }).first().waitFor();
    // The day view of the evening has only what is on that day.
    assert.equal(await wall.getByRole("link", { name: /^Swimming/ }).count() > 0, view !== "day");
    await together();
    await pass(10 * minutes);
    await canvas.waitFor();
    await runs(2000);
    await until(chicago("10T22:00") - 1000);
    assert.deepEqual(await shows(wall), picture);
    await until(chicago("10T22:00"));
    await wall.locator(dark).waitFor();
    assert.deepEqual(await shows(wall), black);
    assert.equal((await lit(wall, admin)).pixels, 0);

    await until(chicago("11T06:00") - 1000);
    assert.deepEqual(await shows(wall), black);
    await pass(1000);
    await wall.locator(dark).waitFor({ state: "detached" });
    await wall.locator("main:not([hidden]) .calendar").getByRole("link", { name: /^Swimming/ }).first().waitFor();
    assert.deepEqual(await shows(wall), calendar);
    assert.equal(wall.url(), address);
    // Yesterday's is gone from the views that begin with today, and still in the week.
    assert.equal(await wall.getByRole("link", { name: /^Dentist/ }).count() > 0, view === "week");
  });
}

test("a wall display whose own clock is an hour slow goes dark and comes back at the household's times, told of its night hours while its calendar is open, and the next night on a page without a calendar", { timeout: 150_000 }, async (t) => {
  const { wall, admin, origin, pass, until, together } = await nightWall(t, { slow: hours });
  await setWallIdleSettings(admin, 1, { nightHours });
  await pass(16_000);
  for (const [day, night, morning] of [["the calendar", "10T22:00", "11T06:00"], ["the lists", "11T22:00", "12T06:00"]]) {
    if (day === "the lists") {
      await wall.goto(origin + "/wall/lists");
      // By what the page states as it is loaded, before the first answer it asks for.
      assert.equal(await wall.evaluate(() => document.querySelector(".calendar")), null);
      await wall.getByLabel("List name").waitFor();
      await together();
      await until(chicago("11T21:55"));
      await wall.keyboard.press("Shift");
    }
    await until(chicago(night) - 1000);
    assert.equal((await shows(wall)).black, 0, day);
    await until(chicago(night));
    await wall.locator(dark).waitFor();
    assert.deepEqual(await shows(wall), black, day);
    await until(chicago(morning) - 1000);
    assert.deepEqual(await shows(wall), black, day);
    await until(chicago(morning));
    await wall.locator(dark).waitFor({ state: "detached" });
    assert.deepEqual(await shows(wall), calendar, day);
  }
});

test("night hours that the administrator empties again while the wall page is open are over for it: it is not black at the time they started", { timeout: 120_000 }, async (t) => {
  const { wall, admin, pass, until } = await nightWall(t);
  const stated = () => wall.evaluate(() => Object.keys(document.documentElement.dataset).filter((name) => name.startsWith("night")).length);
  await setWallIdleSettings(admin, 1, { nightHours });
  await pass(16_000);
  assert.equal(await stated(), 3);
  await setWallIdleSettings(admin, 1, { nightHours: { from: "", to: "" } });
  await pass(16_000);
  assert.equal(await stated(), 0);
  await until(chicago("10T22:00") + 5 * minutes);
  assert.equal((await shows(wall)).black, 0);
});

test("a page without a calendar that takes the place of another in the night, on a wall display an hour slow, is black by the time it was served at, before the server has answered it anything", { timeout: 120_000 }, async (t) => {
  const { wall, admin, origin, pass, until, together } = await nightWall(t, { slow: hours });
  await setWallIdleSettings(admin, 1, { nightHours });
  await pass(16_000);
  await wall.goto(origin + "/wall/lists");
  await wall.getByLabel("List name").waitFor();
  await together();
  await until(chicago("10T22:30"));
  await wall.locator(dark).waitFor();
  let asked = 0;
  await wall.route((url) => url.pathname === wallSnapshotPath, () => { asked++; });
  // As the wall display does before it puts a page in the place of another.
  await wall.evaluate(() => sessionStorage.setItem("openskyframe.wall.replacedAt", String(Date.now())));
  await wall.reload();
  await wall.getByLabel("List name").waitFor({ state: "attached" });
  assert.equal(await wall.evaluate(() => document.querySelector(".calendar")), null);
  assert.deepEqual(await shows(wall), black);
  t.diagnostic(`${asked} requests held back`);
});

for (const [how, fails] of [
  ["throws", () => { Object.defineProperty(navigator, "serviceWorker", { get() { throw new Error("made to throw"); } }); }],
  ["is refused the lock to keep the calendar", () => { navigator.locks.request = () => Promise.reject(new DOMException("made to refuse", "InvalidStateError")); }],
] as const) {
  test(`a page that says that its calendar is not shown, as its script ${how}, is black for the night and back at its end all the same, on a wall display an hour slow`, { timeout: 120_000 }, async (t) => {
    const { wall, admin, pass, until, together } = await nightWall(t, { slow: hours });
    await setWallIdleSettings(admin, 1, { nightHours });
    await pass(16_000);
    await wall.addInitScript(fails);
    await wall.reload();
    const notShown = wall.getByRole("heading", { name: "Calendar not shown", exact: true });
    await notShown.waitFor();
    assert.equal(await wall.evaluate(() => document.querySelector(".calendar")), null);
    await together();
    /** The page opens itself again as this time comes (#497), and the one that comes says the same. */
    const untilOpenedAgain = async (time: number) => {
      await wall.evaluate(() => { Object.assign(globalThis, { before: true }); });
      await until(time);
      await wall.waitForFunction(() => document.readyState === "complete" && !("before" in globalThis));
      await notShown.waitFor();
      // Whatever the page lays over itself as it starts.
      await wall.waitForTimeout(500);
    };
    await untilOpenedAgain(chicago("10T22:00") - 1000);
    assert.deepEqual(await shows(wall), calendar);
    await until(chicago("10T22:00"));
    await wall.locator(dark).waitFor();
    assert.equal((await lit(wall, admin)).pixels, 0);
    await until(chicago("11T06:00") - 1000);
    assert.deepEqual(await shows(wall), black);
    // The black goes, which has the page try at once.
    await untilOpenedAgain(chicago("11T06:00"));
    assert.deepEqual(await shows(wall), calendar);
    assert.equal(await notShown.isVisible(), true);
  });
}

test("a wall display that lost the server in the evening is dark by its night hours all the same, and shows the disconnected calendar as they end, with no touch", { timeout: 120_000 }, async (t) => {
  const { wall, admin, pass, until, stopServer } = await nightWall(t);
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  await setWallIdleSettings(admin, 1, { nightHours });
  await pass(16_000);
  await stopServer();
  await pass(16_000);
  const disconnected = wall.getByText("Disconnected · Calendar read-only", { exact: true });
  await disconnected.waitFor();
  await until(chicago("10T22:00") - 1000);
  assert.equal((await shows(wall)).black, 0);
  await until(chicago("10T22:00"));
  await wall.locator(dark).waitFor();
  assert.equal((await lit(wall, admin)).pixels, 0);
  await until(chicago("11T06:00") - 1000);
  assert.deepEqual(await shows(wall), black);
  await until(chicago("11T06:00"));
  await wall.locator(dark).waitFor({ state: "detached" });
  assert.equal(await disconnected.isVisible(), true);
  assert.equal(await wall.getByText("Dentist").first().isVisible(), true);
});

test("the administrator types a start and an end, is told why a start alone is refused, right above the empty end, and empties both by the keyboard to have none again", { timeout: 60_000 }, async (t) => {
  const { admin } = await pairedEditingWall(t);
  const said = admin.getByRole("status").filter({ hasText: "Idle settings of wall display 1 saved: " });
  const values = async () => {
    const { nightStarts, nightEnds } = idleControls(admin, 1);
    return [await nightStarts.inputValue(), await nightEnds.inputValue()];
  };
  assert.deepEqual(await values(), ["", ""]);
  const { nightStarts, nightEnds, save } = idleControls(admin, 1);
  await nightStarts.focus();
  await admin.keyboard.type("1000PM");
  assert.deepEqual(await values(), ["22:00", ""]);
  await save.click();
  const error = admin.getByRole("alert").filter({ hasText: "Enter the time the night ends, or leave both empty for no night hours." });
  await error.waitFor();
  await admin.waitForFunction(() => document.activeElement?.getAttribute("name") === "nightTo");
  assert.deepEqual(await values(), ["22:00", ""]);
  const [message, label] = [await error.boundingBox(), await nightEnds.locator("xpath=..").boundingBox()];
  assert.ok(message && label && label.y - (message.y + message.height) >= 0 && label.y - (message.y + message.height) <= 24, JSON.stringify({ message, label }));

  await admin.keyboard.type("0600AM");
  await save.click();
  await said.waitFor();
  assert.match(await said.textContent() ?? "", /night hours from 10:00.PM to 6:00.AM\.$/);
  assert.deepEqual(await values(), ["22:00", "06:00"]);
  for (const control of [nightStarts, nightEnds]) {
    await control.focus();
    await admin.keyboard.press("Control+Backspace");
  }
  assert.deepEqual(await values(), ["", ""]);
  await save.click();
  await said.filter({ hasText: "360 minutes." }).waitFor();
  assert.deepEqual(await values(), ["", ""]);
});

test("a wall display of the packaged client tells it its night hours in the household's timezone, dark as they begin, and awake as they end by a page that has been hidden since its screen went off, again until the client takes it", { timeout: 150_000 }, async (t) => {
  type Said = { kind: string; settings?: unknown };
  const words = () => client.sent.map(({ body }) => JSON.parse(body) as Said);
  const word = (kind: string) => words().filter((said) => said.kind === kind).length;
  // The first word of awake is not taken.
  const client = await standInClient(t, (_request, response) => { response.writeHead(word("awake") === 1 ? 500 : 204).end(); });
  const { wall, admin, origin, pass, until, together } = await nightWall(t, { firefoxSettings: client.firefoxSettings });
  await wall.goto(wallHandoverUrl(origin));
  await wall.getByRole("link", { name: "Dentist" }).first().waitFor();
  await together();
  const hears = async (what: string, heard: () => boolean) => {
    for (const deadline = Date.now() + 10_000; !heard(); await new Promise((resolve) => setTimeout(resolve, 50))) assert.ok(Date.now() < deadline, `${what}: ${JSON.stringify(words())}`);
  };
  await setWallIdleSettings(admin, 1, { nightHours });
  await pass(16_000);
  await pass(1 * minutes);
  const settings = { darkAfterMinutes: 360, nightHours: { ...nightHours, timezone: "America/Chicago" } };
  await hears("the night hours", () => words().some((said) => JSON.stringify(said.settings) === JSON.stringify(settings)));
  await until(chicago("10T22:00") - 1000);
  assert.equal(word("dark"), 0);
  await until(chicago("10T22:00"));
  await wall.locator(dark).waitFor();
  await hears("dark", () => word("dark") === 1);

  // Hidden, and so is the page that takes its place overnight, as the date changes and an event ends.
  await turn(wall, true);
  await wall.addInitScript(() => { Object.defineProperty(document, "hidden", { value: true, configurable: true }); });
  const replaced = wall.waitForEvent("domcontentloaded");
  await until(chicago("11T04:00"));
  await replaced;
  await wall.locator("main:not([hidden]) .calendar").first().waitFor({ state: "attached" });
  await together();
  assert.equal(await wall.evaluate(() => document.hidden), true);
  await until(chicago("11T06:00") - 1000);
  assert.deepEqual([word("dark"), word("awake")], [1, 0]);
  await pass(1000);
  await hears("awake", () => word("awake") === 1);
  // The page has its answer before the time moves on.
  await new Promise((resolve) => setTimeout(resolve, 500));
  await pass(2000);
  await hears("awake again", () => word("awake") === 2);
  await new Promise((resolve) => setTimeout(resolve, 500));
  await pass(5 * minutes);
  assert.deepEqual([word("dark"), word("awake")], [1, 2]);
  await turn(wall, false);
  assert.deepEqual(await shows(wall), calendar);
});

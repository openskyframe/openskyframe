// An event's details in their panel over the calendar (#420), in Firefox: opened from each calendar view, on to the panels
// that change the event, closed again, and taken away once they may not be shown. What the panel has in common with those
// of the event forms is in event-panel.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Locator, Page } from "playwright-core";
import { themes, type Theme } from "../../src/design-tokens.ts";
import { withDatabase } from "../recorded-household.ts";
import { effectsShown, movingParts } from "./touch-target-walk.ts";
import { allowWallEditing, claimHousehold, pairedEditingWall, replaceWithNewPage, setWallAppearance, unclaimedHousehold } from "./support.ts";

const june = "/wall/calendar?month=2027-06";
const screen = { width: 1280, height: 720 };
const calendarShown = (wall: Page) => wall.locator("[data-paired-calendar]").waitFor();
const details = (wall: Page, title: string) => wall.getByRole("dialog", { name: title, exact: true });
const behind = (wall: Page) => wall.locator("[data-calendar-behind]");
const fields = (wall: Page) => wall.getByRole("group", { name: "Event details" });
const back = (wall: Page) => wall.getByRole("link", { name: "Return to calendar" });
const entry = (within: Page | Locator, title: string) => within.locator(`.calendar a[aria-label*="${title}"]`).first();

async function addEvent(wall: Page, title: string, day: string, { hour = "10", notes = "", repeats = "", profile = "" } = {}) {
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").fill(title);
  await wall.getByLabel("Start", { exact: true }).fill(`${day}T${hour}:00`);
  await wall.getByLabel("End", { exact: true }).fill(`${day}T${hour}:45`);
  if (notes) await wall.getByLabel("Notes").fill(notes);
  if (profile) await wall.getByRole("checkbox", { name: profile }).check();
  if (repeats) await wall.getByLabel("Repeats").selectOption(repeats);
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
}

async function openDetails(wall: Page, title: string) {
  await entry(wall, title).click();
  await details(wall, title).waitFor();
}

/** A wall display at `address` with these events, each on a day of its own from June 9: a day of the month view may have room for one alone. */
async function wallAt(paired: Page, origin: string, address: string, ...titles: string[]) {
  const wall = await replaceWithNewPage(paired, origin + june);
  for (const [at, title] of titles.entries()) await addEvent(wall, title, `2027-06-${String(9 + at).padStart(2, "0")}`);
  await wall.goto(origin + address);
  await calendarShown(wall);
  return wall;
}

test("a tap on an event in each calendar view opens its details over that view, and Escape, a press outside and Return to calendar each close them on the same view, date and scroll position with focus on the event", { timeout: 150_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t, { viewport: screen });
  let wall = await replaceWithNewPage(paired, origin + june);
  for (const [title, day] of [["Dentist", "2027-06-09"], ["Later", "2027-06-11"], ["Last", "2027-06-14"]]) {
    await addEvent(wall, title, day, { hour: "18", notes: "Line\n".repeat(4) });
  }
  const closings = { Escape: () => wall.keyboard.press("Escape"), outside: () => wall.mouse.click(20, 360), link: () => back(wall).click() };
  for (const [address, closing] of [
    [june, "Escape"], ["/wall/calendar?view=week&date=2027-06-09", "outside"],
    ["/wall/calendar?view=day&date=2027-06-09", "link"], ["/wall/calendar?view=agenda&date=2027-06-04", "Escape"],
  ] as const) {
    // The agenda has days above and below the one that is opened from. They come last: a day of the month view may have
    // room for one event alone.
    if (address.includes("agenda")) await addEvent(wall, "Practice", "2027-06-03", { hour: "06", repeats: "daily" });
    wall = await replaceWithNewPage(wall, origin + address);
    await calendarShown(wall);
    await entry(wall, "Dentist").evaluate((link) => link.scrollIntoView({ block: "center" }));
    const placeOf = async (within: Page | Locator) => {
      const { x, y } = (await entry(within, "Dentist").boundingBox())!;
      return [Math.round(x), Math.round(y)];
    };
    const scrolled = () => wall.evaluate(() => Math.max(scrollY, ...[...document.querySelectorAll("main, main *")].map((element) => element.scrollTop)));
    // The month fits the screen: it has nothing to scroll.
    if (address !== june) assert.ok(await scrolled() > 0, `${address} scrolls`);
    const place = await placeOf(wall);
    await openDetails(wall, "Dentist");
    assert.deepEqual(await placeOf(behind(wall)), place, `${address}, behind the details`);
    assert.deepEqual(await behind(wall).evaluate((frame) => [getComputedStyle(frame).filter, frame.matches("[inert]")]), ["blur(18px)", true], address);
    const box = (await wall.locator("main > section").boundingBox())!;
    assert.ok(Math.abs(2 * box.x + box.width - screen.width) <= 2 && Math.abs(2 * box.y + box.height - screen.height) <= 2, `${address}: centred, ${JSON.stringify(box)}`);
    await fields(wall).getByText("Jun 9, 2027").waitFor();
    await closings[closing]();
    await calendarShown(wall);
    assert.equal(wall.url(), origin + address);
    assert.deepEqual(await placeOf(wall), place, `${address}, once closed`);
    await wall.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.includes("Dentist"));
  }
});

// The meal overlay (#179): the day view's meals scroll together with its hours, in a part of the view that is there with
// meals alone, and the week view's, the month's and the agenda's take room above what is scrolled to.
test("with meals on the calendar, an event's details open over each calendar view with its meals where they were, and closing them comes back to the same view and scroll position", { timeout: 120_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 } });
  const addMeals = (...meals: [date: string, slot: string, entry: string][]) => withDatabase(dataDirectory, (database) => {
    const insert = database.prepare("INSERT INTO meal_slots (date, slot, entry, revision) VALUES (?, ?, ?, ?)");
    for (const meal of meals) insert.run(...meal, crypto.randomUUID());
  });
  withDatabase(dataDirectory, (database) => { database.exec("INSERT INTO meal_overlay (singleton, shown) VALUES (1, 1)"); });
  let wall = await replaceWithNewPage(paired, origin + june);
  await addEvent(wall, "Dentist", "2027-06-09", { hour: "18" });
  // In the month a date's meals leave its events less room, so there the event's own date has none.
  addMeals(["2027-06-10", "dinner", "Soup"]);
  for (const [address, close, meals] of [
    [june, () => wall.keyboard.press("Escape"), 1], ["/wall/calendar?view=week&date=2027-06-09", () => wall.mouse.click(20, 540), 10],
    ["/wall/calendar?view=day&date=2027-06-09", () => back(wall).click(), 4], ["/wall/calendar?view=agenda&date=2027-05-31", () => wall.keyboard.press("Escape"), 30],
  ] as const) {
    if (address.includes("week")) {
      addMeals(["2027-06-09", "breakfast", "Pancakes"], ["2027-06-09", "lunch", "Leftover soup"], ["2027-06-09", "snack", "Apples"], ["2027-06-09", "dinner", "Tacos, rice and salad"],
        ...Array.from({ length: 30 }, (_, index) => index + 1).filter((day) => day !== 9 && day !== 10).map((day): [string, string, string] => [`2027-06-${String(day).padStart(2, "0")}`, "dinner", `Dinner of day ${day}`]));
    }
    wall = await replaceWithNewPage(wall, origin + address);
    await calendarShown(wall);
    await entry(wall, "Dentist").evaluate((link) => link.scrollIntoView({ block: "center" }));
    // The event and every meal: what it says and where it is, in sight or not.
    const drawn = (within: Locator) => within.evaluate((frame) => [...frame.querySelectorAll('.calendar a[aria-label*="Dentist"], .calendar .meals > li')].map((element) => {
      const { left, top } = element.getBoundingClientRect();
      return `${element.textContent!.trim().replace(/\s+/g, " ")} at ${Math.round(left)}, ${Math.round(top)}`;
    }));
    const live = wall.locator("body");
    const before = await drawn(live);
    const scrolled = await wall.evaluate(() => Math.max(scrollY, ...[...document.querySelectorAll("main, main *")].map((element) => element.scrollTop)));
    t.diagnostic(`${address}: ${before.length - 1} meals, scrolled to ${scrolled}`);
    // The month fits the screen: it has nothing to scroll.
    if (address !== june) assert.ok(scrolled > 0, `${address} scrolls`);
    assert.equal(before.length, meals + 1, address);
    await openDetails(wall, "Dentist");
    assert.deepEqual(await drawn(behind(wall)), before, `${address}, behind the details`);
    await close();
    await calendarShown(wall);
    assert.equal(wall.url(), origin + address);
    assert.deepEqual(await drawn(live), before, `${address}, once closed`);
  }
});

test("focus is on the details' heading as they open and goes round in them, and Edit and Delete lead to their own panels over the same calendar, where Cancel changes nothing and leads back to the calendar", { timeout: 90_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t, { viewport: screen });
  const wall = await wallAt(paired, origin, "/wall/calendar?view=week&date=2027-06-09", "Dentist");
  await openDetails(wall, "Dentist");
  assert.ok(await wall.getByRole("heading", { name: "Dentist" }).evaluate((heading) => heading === document.activeElement));
  const seen = new Set<string>();
  for (let step = 0; step < 14; step++) {
    await wall.keyboard.press("Tab");
    seen.add(await wall.evaluate(() => {
      const at = document.activeElement!;
      return at === document.body || at === document.documentElement ? "the window" : at.closest("main[data-event-panel]") ? at.textContent!.trim().slice(0, 18) : `outside: ${at.outerHTML}`;
    }));
  }
  assert.deepEqual([...seen].filter((where) => where.startsWith("outside")), []);
  for (const link of ["Edit", "Make this repeat", "Delete", "Return to calendar"]) assert.ok(seen.has(link), `Tab reaches ${link}: ${[...seen].join(", ")}`);
  await wall.keyboard.press("Escape");
  await calendarShown(wall);
  await wall.waitForFunction(() => document.activeElement?.matches(":focus-visible") && document.activeElement.getAttribute("aria-label")?.includes("Dentist"));

  for (const [action, heading] of [["Edit", "Edit event"], ["Delete", "Delete event"]]) {
    await openDetails(wall, "Dentist");
    const calendar = await behind(wall).locator(".calendar").textContent();
    await wall.getByRole("link", { name: action, exact: true }).click();
    await wall.getByRole("dialog", { name: heading }).waitFor();
    assert.equal(await behind(wall).locator(".calendar").textContent(), calendar, action);
    if (action === "Edit") await wall.getByLabel("Title").fill("Something else");
    await wall.getByRole("link", { name: "Cancel" }).click();
    await calendarShown(wall);
    assert.equal(wall.url(), origin + "/wall/calendar?view=week&date=2027-06-09", action);
    await wall.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.includes("Dentist"));
  }
  // What Cancel discarded is gone. What Escape left is there again, also after the details were opened and closed.
  const openEdit = async () => {
    await openDetails(wall, "Dentist");
    await wall.getByRole("link", { name: "Edit", exact: true }).click();
    await wall.getByRole("dialog", { name: "Edit event" }).waitFor();
  };
  await openEdit();
  assert.equal(await wall.getByLabel("Title").inputValue(), "Dentist");
  await wall.getByLabel("Title").fill("Dentist, moved");
  await wall.keyboard.press("Escape");
  await calendarShown(wall);
  for (const close of [() => wall.keyboard.press("Escape"), () => back(wall).click()]) {
    await openDetails(wall, "Dentist");
    await close();
    await calendarShown(wall);
  }
  await openEdit();
  assert.equal(await wall.getByLabel("Title").inputValue(), "Dentist, moved");
});

test("Back and Forward lead between the calendar and the details over it, and after the event was deleted from its details Back shows nothing of it", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t, { viewport: screen });
  const wall = await wallAt(paired, origin, june, "Dentist");
  const overCalendar = async () => {
    await details(wall, "Dentist").waitFor();
    assert.ok(await behind(wall).isVisible());
  };
  await openDetails(wall, "Dentist");
  await wall.getByRole("link", { name: "Edit", exact: true }).click();
  await wall.getByRole("dialog", { name: "Edit event" }).waitFor();
  await wall.getByRole("link", { name: "Cancel" }).click();
  await calendarShown(wall);
  // The calendar took the place of the form that was closed, so the details are before it.
  await wall.goBack();
  await overCalendar();
  await wall.goBack();
  await calendarShown(wall);
  await wall.goForward();
  await overCalendar();

  await wall.getByRole("link", { name: "Delete", exact: true }).click();
  await wall.getByRole("button", { name: "Delete event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event deleted." }).waitFor();
  await wall.goBack();
  await wall.getByRole("heading", { name: "Event no longer available" }).waitFor();
  assert.doesNotMatch(await wall.content(), /Dentist/);
  await back(wall).click();
  await calendarShown(wall);
});

test("details with long notes and those of a recurring event keep their heading and their ways on and out in place while they scroll, and with text at twice its size everything in them can be scrolled to", { timeout: 120_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t, { viewport: screen });
  let wall = await replaceWithNewPage(paired, origin + june);
  await addEvent(wall, "Lesson", "2027-06-09", { notes: "Bring the blue book.\n".repeat(22), repeats: "weekly" });
  await openDetails(wall, "Lesson");
  await fields(wall).getByText("Every week on Wednesday").waitFor();
  const actions = ["Edit this occurrence", "Edit entire series", "Delete this occurrence", "Delete entire series", "Return to calendar"];
  const measured = () => wall.evaluate(() => {
    const box = (element: Element) => { const { top, bottom } = element.getBoundingClientRect(); return { top, bottom }; };
    return { panel: box(document.querySelector("main > section")!), heading: box(document.querySelector("main h1")!), fields: box(document.querySelector(".panel-fields")!),
      actions: [...document.querySelectorAll("main .event-actions a")].map(box) };
  });
  for (const [width, height] of [[1920, 1080], [1080, 1920], [1280, 720]]) {
    await wall.setViewportSize({ width, height });
    const before = await measured();
    assert.equal(before.actions.length, actions.length);
    assert.ok(before.panel.top >= 0 && before.panel.bottom <= height && before.fields.bottom - before.fields.top >= 120, `${width} x ${height}: ${JSON.stringify(before)}`);
    assert.ok(before.heading.bottom <= before.fields.top && before.actions.every(({ top, bottom }) => top >= before.fields.bottom && bottom <= before.panel.bottom), `${width} x ${height}`);
    // By the keyboard, as somebody without a pointer reads on.
    await fields(wall).focus();
    await wall.keyboard.press("End");
    await wall.waitForFunction(() => { const at = document.querySelector(".panel-fields")!; return at.scrollTop > 0 && at.scrollTop + at.clientHeight >= at.scrollHeight - 1; });
    const { fields: _, ...after } = await measured();
    assert.deepEqual(after, { panel: before.panel, heading: before.heading, actions: before.actions }, `${width} x ${height}`);
    await wall.keyboard.press("Home");
    await wall.waitForFunction(() => document.querySelector(".panel-fields")!.scrollTop === 0);
  }

  const large = await pairedEditingWall(t, { viewport: screen, textSize: 200 });
  wall = await replaceWithNewPage(large.wall, large.origin + june);
  await addEvent(wall, "Lesson", "2027-06-09", { notes: "Bring the blue book.\n".repeat(22), repeats: "weekly" });
  await openDetails(wall, "Lesson");
  for (const name of actions) {
    await wall.getByRole("link", { name, exact: true }).focus();
    assert.ok(await wall.getByRole("link", { name, exact: true }).evaluate((link) => {
      const { left, top, width, height } = link.getBoundingClientRect();
      return [0.1, 0.9].every((share) => document.elementFromPoint(left + width / 2, top + height * share) === link);
    }), `${name} is whole in sight`);
  }
});

test("details that are open leave the screen with the next check when their event is deleted, when its title may no longer be shown, and when the pairing is revoked", { timeout: 150_000 }, async (t) => {
  const { admin, wall: paired, origin, pairAnotherWall } = await pairedEditingWall(t, { viewport: screen });
  const wall = await wallAt(paired, origin, june, "Dentist", "Optician");
  const other = await replaceWithNewPage(await pairAnotherWall(), origin + june);
  const gone = (title: string) => wall.waitForFunction((title) => !document.body.innerText.includes(title), title, { timeout: 25_000 });
  await openDetails(wall, "Dentist");
  await openDetails(other, "Dentist");
  await other.getByRole("link", { name: "Delete", exact: true }).click();
  await other.getByRole("button", { name: "Delete event" }).click();
  await other.getByRole("status").filter({ hasText: "Event deleted." }).waitFor();
  await gone("Dentist");
  await wall.getByRole("heading", { name: "Event no longer available" }).waitFor();
  await back(wall).click();
  await calendarShown(wall);

  // The calendar behind the details of an event that is as it was is drawn again as another one changes.
  await openDetails(wall, "Optician");
  await addEvent(other, "Swim class", "2027-06-16");
  await behind(wall).getByText("Swim class").waitFor({ timeout: 25_000 });
  assert.ok(await details(wall, "Optician").isVisible());

  await admin.getByLabel("Calendar visibility").selectOption("busy-only");
  await admin.getByRole("button", { name: "Save calendar settings" }).click();
  await calendarShown(wall);
  assert.equal(wall.url(), origin + june);
  assert.doesNotMatch(await wall.content(), /Optician|Swim class/);
  await admin.getByLabel("Calendar visibility").selectOption("public");
  await admin.getByRole("button", { name: "Save calendar settings" }).click();
  await entry(wall, "Optician").waitFor({ timeout: 25_000 });

  await openDetails(wall, "Optician");
  await admin.getByRole("button", { name: /^Revoke/ }).first().click();
  await wall.getByRole("heading", { name: "Display access required" }).or(wall.getByRole("heading", { name: "Connect this wall display" })).waitFor({ timeout: 25_000 });
  assert.doesNotMatch(await wall.content(), /Optician|Swim class/);
});

test("as the server is lost with an event's details open, the display goes to the disconnected calendar of the view they were opened from, and to that view once the server is back", { timeout: 90_000 }, async (t) => {
  const { wall: paired, origin, stopServer, restartServer } = await pairedEditingWall(t, { viewport: screen });
  const wall = await wallAt(paired, origin, "/wall/calendar?view=week&date=2027-06-09", "Dentist");
  await openDetails(wall, "Dentist");
  await stopServer();
  await wall.waitForURL(origin + "/wall/calendar?disconnected=1&view=week&date=2027-06-09", { timeout: 25_000 });
  await wall.getByText("Disconnected · Calendar read-only").waitFor();
  assert.equal(await wall.getByRole("dialog").count(), 0);
  await restartServer();
  await calendarShown(wall);
  assert.equal(wall.url(), origin + "/wall/calendar?view=week&date=2027-06-09");
});

test("a wall display that may not edit has the details with the way back alone, and those opened from a widget close on the calendar beside it with focus on the widget's entry", { timeout: 90_000 }, async (t) => {
  const { admin, wall: paired, origin, now } = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 } });
  const wall = await replaceWithNewPage(paired, origin + june);
  // Tomorrow, which Up next shows beside a month that does not, and beside one that has an entry of its own for it.
  const tomorrow = new Date(now() + 24 * 60 * 60 * 1000).toLocaleDateString("sv-SE", { timeZone: "America/Chicago" });
  await addEvent(wall, "Dentist", tomorrow);
  await admin.getByRole("checkbox", { name: "Allow wall editing" }).uncheck();
  await admin.getByRole("button", { name: "Save calendar settings" }).click();
  await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
  for (const [address, inMonth] of [[june, 0], [`/wall/calendar?month=${tomorrow.slice(0, 7)}`, 1]] as const) {
    await wall.goto(origin + address);
    await calendarShown(wall);
    assert.equal(await wall.locator('.calendar a[aria-label*="Dentist"]').count(), inMonth);
    await wall.locator("[data-widget] a", { hasText: "Dentist" }).first().click();
    await details(wall, "Dentist").waitFor();
    assert.deepEqual(await wall.locator("main > section a").allInnerTexts(), ["Return to calendar"]);
    await wall.keyboard.press("Escape");
    await calendarShown(wall);
    assert.equal(wall.url(), origin + address);
    await wall.waitForFunction(() => document.activeElement?.closest("[data-widget]") && document.activeElement.textContent?.includes("Dentist"));
  }
});

test("with reduced effects the details are opaque and still and no calendar text shows through, and in both themes their text is in the primary colour, the one that reads on the panel", { timeout: 90_000 }, async (t) => {
  const { admin, wall: paired, origin } = await pairedEditingWall(t, { viewport: screen });
  await admin.goto(origin + "/admin/profiles");
  await admin.getByLabel("Name", { exact: true }).fill("Avery");
  await admin.getByRole("button", { name: "Add profile" }).click();
  await admin.getByRole("link", { name: "Edit Avery" }).waitFor();
  await admin.goto(origin + "/admin");
  let wall = await replaceWithNewPage(paired, origin + june);
  await addEvent(wall, "Dentist", "2027-06-09", { profile: "Avery" });
  await wall.goto(origin + june);
  await calendarShown(wall);
  const rgb = (hex: string) => `rgb(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;
  for (const [theme, effects] of [["light", "full"], ["dark", "full"], ["dark", "reduced"], ["light", "reduced"]] as [Theme, "full" | "reduced"][]) {
    await setWallAppearance(admin, 1, { theme, effects });
    wall = await replaceWithNewPage(wall, origin + june);
    await openDetails(wall, "Dentist");
    const colours = await wall.locator("main h1, .panel-fields > p").evaluateAll((texts) => [...new Set(texts.map((text) => getComputedStyle(text).color))]);
    assert.deepEqual(colours, [rgb(themes[theme]["color.text.primary"])], `${theme}, ${effects}`);
    // What has a colour of its own lies on a solid fill.
    const filled = await wall.locator("main > section :is(.profile-label, .event-actions a)").evaluateAll((parts) => parts.map((part) => getComputedStyle(part).backgroundColor));
    assert.deepEqual(filled, Array(5).fill(rgb(themes[theme]["color.surface.calendar"])), `${theme}, ${effects}`);
    if (effects === "full") continue;
    assert.deepEqual(await effectsShown(wall), [], theme);
    assert.deepEqual(await movingParts(wall), [], theme);
    // The same picture with the calendar and without it: none of it is seen.
    const covered = await wall.screenshot();
    await behind(wall).evaluate((frame) => { frame.remove(); });
    assert.ok(covered.equals(await wall.screenshot()), theme);
  }
});

test("without JavaScript an event's details open on a page of their own, with no calendar behind them, and lead on and back", { timeout: 90_000 }, async (t) => {
  const { admin, wall, origin, setupCode } = await unclaimedHousehold(t, { viewport: screen, javaScriptEnabled: false });
  await claimHousehold(admin, origin, setupCode);
  await wall.goto(origin + "/wall");
  await wall.getByLabel("Server URL").fill(origin);
  await wall.getByRole("button", { name: "Connect display" }).click();
  await admin.getByLabel("Pairing code").fill((await wall.locator("code").innerText()).trim());
  await admin.getByRole("button", { name: "Approve display" }).click();
  await admin.getByRole("status").filter({ hasText: /Wall display \d+ approved\./ }).waitFor();
  await allowWallEditing(admin);
  await wall.goto(origin + june);
  await addEvent(wall, "Dentist", "2027-06-09");
  const open = async () => {
    await wall.getByRole("link", { name: "Dentist" }).click();
    await wall.getByRole("heading", { name: "Dentist", exact: true }).waitFor();
  };
  await open();
  assert.equal(await behind(wall).isVisible(), false);
  assert.equal(await wall.locator(".brand").isVisible(), true);
  assert.equal(await wall.locator(".sheet").evaluate((sheet) => getComputedStyle(sheet).position), "static");
  await back(wall).click();
  await open();
  await wall.getByRole("link", { name: "Delete", exact: true }).click();
  await wall.getByRole("heading", { name: "Delete event" }).waitFor();
});

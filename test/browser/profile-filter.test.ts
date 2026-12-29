// The profile filter in a browser: its buttons pressed with a pointer and with the keyboard, read by their pressed
// states, and a filtered wall display that loses its server and shows the filtered calendar it kept.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { prepareWallLayout, type RegionLayout } from "../../src/wall-layout.ts";
import { withDatabase } from "../recorded-household.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

const june = "/wall/calendar?month=2027-06";

/** A wall display with Parent and Teen, and June holding a choir practice for Teen, a dentist visit for Parent and a bin day for no one. */
async function filteredWall(t: Parameters<typeof pairedEditingWall>[0]) {
  const setup = await pairedEditingWall(t);
  const { admin, origin } = setup;
  await admin.goto(origin + "/admin/profiles");
  for (const name of ["Parent", "Teen"]) {
    await admin.getByLabel("Name", { exact: true }).fill(name);
    await admin.getByRole("button", { name: "Add profile" }).click();
    await admin.getByRole("link", { name: `Edit ${name}` }).waitFor();
  }
  // The paired page is a live month view, so June opens in a new page (see replaceWithNewPage).
  const wall = await replaceWithNewPage(setup.wall, origin + june);
  for (const [title, profile] of [["Choir practice", "Teen"], ["Dentist", "Parent"], ["Bin day", undefined]] as const) {
    await wall.goto(origin + "/wall/events/new?month=2027-06");
    await wall.getByLabel("Title").fill(title);
    if (profile) await wall.getByRole("group", { name: "For", exact: true }).getByRole("checkbox", { name: profile, exact: true }).check();
    await wall.getByRole("button", { name: "Save event" }).click();
    await wall.getByText("Event saved.", { exact: true }).waitFor();
  }
  return { ...setup, wall };
}

/** Each filter button's accessible name and whether it is pressed, in order. */
async function pressedStates(wall: Page) {
  // The live month view is revealed once its script has kept its calendar: until then no button is exposed.
  const bar = wall.getByRole("form", { name: "Profile filter" });
  await bar.waitFor();
  const buttons = bar.getByRole("button");
  const states: [string, string | null][] = [];
  for (const button of await buttons.all()) {
    states.push([await button.getAttribute("aria-label") ?? (await button.innerText()), await button.getAttribute("aria-pressed")]);
  }
  return states;
}

async function cardTitles(wall: Page) {
  return wall.locator(".calendar .events > li .event-title").allInnerTexts();
}

test("a profile is hidden by a tap on its button and shown again from the keyboard, with the pressed states, the line that says what is hidden and the cards read at each step", { timeout: 120_000 }, async (t) => {
  const { wall } = await filteredWall(t);
  const status = wall.locator(".profile-filter-status");
  assert.deepEqual(await pressedStates(wall), [
    ["Hide events for Parent", "true"], ["Hide events for Teen", "true"], ["Hide events with no profile", "true"],
  ]);
  assert.deepEqual((await cardTitles(wall)).sort(), ["Bin day", "Choir practice", "Dentist"]);
  assert.equal(await status.count(), 0);

  await wall.getByRole("button", { name: "Hide events for Teen" }).click();
  await wall.getByText("Hidden: events for Teen.", { exact: true }).waitFor();

  assert.deepEqual(await pressedStates(wall), [
    ["Hide events for Parent", "true"], ["Teen hidden, show events for Teen", "false"], ["Hide events with no profile", "true"], ["Show everyone", null],
  ]);
  assert.match(await wall.getByRole("button", { name: "Teen hidden, show events for Teen" }).innerText(), /^Teen\s+hidden$/);
  assert.deepEqual((await cardTitles(wall)).sort(), ["Bin day", "Dentist"]);

  // From the keyboard: Tab reaches the button, and Space presses it.
  const showTeen = wall.getByRole("button", { name: "Teen hidden, show events for Teen" });
  await wall.getByRole("button", { name: "Hide events for Parent" }).focus();
  await wall.keyboard.press("Tab");
  assert.equal(await showTeen.evaluate((button) => button === document.activeElement), true);
  await wall.keyboard.press("Space");
  await status.waitFor({ state: "detached" });

  assert.deepEqual(await pressedStates(wall), [
    ["Hide events for Parent", "true"], ["Hide events for Teen", "true"], ["Hide events with no profile", "true"],
  ]);
  assert.deepEqual((await cardTitles(wall)).sort(), ["Bin day", "Choir practice", "Dentist"]);
});

test("a filtered wall display that loses its server shows the filtered calendar it kept: the hidden profile's events absent, the others without their labels, which the month leaves to their details (#134), and the line that says what is hidden", { timeout: 120_000 }, async (t) => {
  const { wall, display } = await filteredWall(t);
  await wall.getByRole("button", { name: "Hide events for Teen" }).click();
  await wall.getByText("Hidden: events for Teen.", { exact: true }).waitFor();
  await wall.getByRole("link", { name: "Dentist" }).waitFor();

  await display.setOffline(true);
  await wall.getByText("Disconnected · Calendar read-only").waitFor({ timeout: 25_000 });
  await wall.getByText("Dentist", { exact: true }).waitFor();

  assert.equal(await wall.getByText("Hidden: events for Teen.", { exact: true }).count(), 1);
  assert.equal(await wall.getByText("Choir practice", { exact: true }).count(), 0);
  assert.deepEqual((await cardTitles(wall)).sort(), ["Bin day", "Dentist"]);
  assert.equal(await wall.getByRole("list", { name: "For", exact: true }).count(), 0);
  // The bar is not part of the calendar the display kept, and the disconnected calendar page has no form.
  assert.equal(await wall.locator("form").count(), 0);
});

const names = [
  "Christopher", "Grandma Elizabeth", "Alexander", "Uncle Benjamin", "Maximilian", "Grandpa Frederick",
  "Anastasia", "Aunt Margaret", "Sebastian", "Great-aunt Dorothy", "Theodore", "Cousin Gabriella",
];

/** What the profile filter and the month under it are on screen, once the script has had time to fit them. */
const filterOnScreen = (wall: Page) => wall.evaluate(async () => {
  for (let frame = 0; frame < 4; frame++) await new Promise(requestAnimationFrame);
  const form = document.querySelector("form.profile-filter")!;
  const row = form.querySelector<HTMLElement>(".profile-filter-choices")!;
  const main = document.querySelector("main")!;
  const status = document.querySelector<HTMLElement>(".profile-filter-status");
  const { left, right } = row.getBoundingClientRect();
  const everyone = [...form.querySelectorAll("button")].find((button) => button.textContent === "Show everyone")?.getBoundingClientRect();
  const middle = everyone && document.elementFromPoint((everyone.left + everyone.right) / 2, (everyone.top + everyone.bottom) / 2);
  return {
    rows: new Set([...form.querySelectorAll("button")].map((button) => Math.round(button.getBoundingClientRect().top))).size,
    height: form.getBoundingClientRect().height, least: Math.min(...[...form.querySelectorAll("button")].map((button) => button.getBoundingClientRect().height)),
    scrolls: Math.max(0, row.scrollWidth - row.clientWidth), at: Math.round(row.scrollLeft), down: row.scrollHeight - row.clientHeight, goesOn: row.getAttribute("data-goes-on"),
    everyoneInSight: middle?.textContent === "Show everyone" && everyone!.right <= form.getBoundingClientRect().right + 0.5 && everyone!.left >= right - 6.5,
    whole: [...row.querySelectorAll("button")].filter((button) => {
      const box = button.getBoundingClientRect();
      return box.left >= left && box.right <= right;
    }).map((button) => button.firstChild!.textContent!.trim() || button.textContent!.trim()),
    status: status && { lines: Math.round((status.clientHeight - 2 * parseFloat(getComputedStyle(status).paddingTop)) / parseFloat(getComputedStyle(status).lineHeight)), cut: status.scrollWidth > status.clientWidth, words: status.textContent },
    month: main.scrollHeight - main.clientHeight,
  };
});

test("a filter of twelve long names leaves a month that would have too little room all of it but one row, which scrolls sideways beside Show everyone, by a wheel and from the keyboard, and stays where it is as a name is pressed; everywhere else it takes the rows it needs", { timeout: 150_000 }, async (t) => {
  const { origin, dataDirectory, wall: paired } = await pairedEditingWall(t);
  const store = (region: RegionLayout) => withDatabase(dataDirectory, (database) => {
    const sizes = { top: "tall", bottom: "tall", left: "wide", right: "wide" } as const;
    const regions = Object.fromEntries(Object.entries(sizes).map(([name, size]) => [name, { ...region, size }]));
    prepareWallLayout(database).storeRegions(regions as Parameters<ReturnType<typeof prepareWallLayout>["storeRegions"]>[0]);
  });
  store({ on: true, size: "wide", placements: [] });
  withDatabase(dataDirectory, (database) => {
    const add = database.prepare("INSERT INTO household_profiles (id, name, colour, position) VALUES (?, ?, 'teal', ?)");
    const hide = database.prepare("INSERT INTO wall_display_hidden_profiles (display_id, profile_id) SELECT id, ? FROM wall_display");
    names.forEach((name, index) => {
      const id = `5c1d2e3f-0000-4000-8000-${String(index).padStart(12, "0")}`;
      add.run(id, name, index + 1);
      if (index > 0) hide.run(id);
    });
    // "+N more" on a date of a month whose weeks are as low as they can be.
    const event = database.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
      VALUES (?, 'timed', '2027-05-12T14:00:00.000Z', '2027-05-12T15:00:00.000Z', 'Football practice', '', '', 'America/Chicago')`);
    for (let index = 0; index < 4; index++) event.run(`7a8b9c0d-${String(index).padStart(4, "0")}-4f60-8a9b-1c2d3e4f5a6b`);
  });
  const open = async (address: string) => {
    const wall = await replaceWithNewPage(paired, origin + address);
    await wall.setViewportSize({ width: 1920, height: 1080 });
    await wall.getByRole("form", { name: "Profile filter" }).waitFor();
    return wall;
  };
  const wall = await open("/wall/calendar?month=2027-05");
  const hidden = `Hidden: ${names.slice(1).map((name) => `events for ${name}`).join("; ")}.`;

  const start = await filterOnScreen(wall);
  t.diagnostic(JSON.stringify(start));
  assert.deepEqual(
    [start.rows, start.at, start.down, start.goesOn, start.everyoneInSight, start.month, start.status],
    [1, 0, 0, "after", true, 0, { lines: 1, cut: true, words: hidden }],
  );
  assert.ok(start.scrolls > 500 && start.least >= 48 && start.height >= start.least, JSON.stringify(start));
  // A screen reader has the words whole.
  assert.match(await wall.locator(".calendar").ariaSnapshot(), new RegExp(hidden.slice(8, -1)));

  // A font that makes the filter a little taller does not bring the scrolling back.
  const taller = (by: number) => wall.locator("form.profile-filter").evaluate((form, height) => { (form as HTMLElement).style.minHeight = height; }, by ? `${start.height + by}px` : "");
  await taller(6);
  assert.deepEqual([(await filterOnScreen(wall)).month, (await filterOnScreen(wall)).height], [0, start.height + 6]);
  await taller(0);

  // The wheel, turned sideways, stands in for a swipe.
  const box = (await wall.locator(".profile-filter-choices").boundingBox())!;
  await wall.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await wall.mouse.wheel(300, 0);
  await wall.waitForFunction(() => document.querySelector(".profile-filter-choices")!.getAttribute("data-goes-on") === "before after");
  assert.equal((await filterOnScreen(wall)).everyoneInSight, true);

  // From the keyboard each toggle comes whole into sight, clear of the fade, with its outline, and after the last Show everyone.
  // Tab goes from the toolbar to the first name: the box that scrolls is no stop of its own, which would have no name.
  await wall.getByRole("link", { name: "Add event", exact: true }).focus();
  await wall.keyboard.press("Tab");
  for (const name of [...names, "No profile", "Show everyone"]) {
    const focus = await wall.evaluate(async () => {
      for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
      const focused = document.activeElement!;
      const row = document.querySelector(".profile-filter-choices")!;
      const [button, box] = [focused.getBoundingClientRect(), row.getBoundingClientRect()];
      const ends = (row.getAttribute("data-goes-on") ?? "").split(" ");
      const fade = parseFloat(getComputedStyle(row).scrollPaddingLeft);
      const room = { left: ends.includes("before") ? fade : 6, right: ends.includes("after") ? fade : 6, y: 6 };
      return {
        button: focused.matches("button"), words: focused.textContent, clear: !row.contains(focused) || button.left - box.left >= room.left - 1 && box.right - button.right >= room.right - 1
          && button.top - box.top >= room.y - 0.5 && box.bottom - button.bottom >= room.y - 0.5,
      };
    });
    assert.ok(focus.button && focus.words?.includes(name) && focus.clear, `${name}: ${JSON.stringify(focus)}`);
    await wall.keyboard.press("Tab");
  }
  // And from there to the month: the words that are cut to one line are no stop either.
  assert.equal(await wall.evaluate(() => document.activeElement!.matches(".calendar td a")), true);

  // The last name, pressed where the row was scrolled to, is there again on the page that answers.
  await wall.getByRole("button", { name: "Cousin Gabriella hidden, show events for Cousin Gabriella" }).click();
  await wall.getByRole("button", { name: "Hide events for Cousin Gabriella" }).waitFor();
  const pressed = await filterOnScreen(wall);
  assert.ok(pressed.at > 500 && pressed.month === 0 && pressed.everyoneInSight, JSON.stringify(pressed));

  // Fitted again, as for a window that gets lower and higher, the row stays there, and so does focus.
  await wall.getByRole("button", { name: "Hide events for Cousin Gabriella" }).focus();
  const before = (await filterOnScreen(wall)).at;
  for (const height of [1090, 1080]) {
    await wall.setViewportSize({ width: 1920, height });
    const fitted = await filterOnScreen(wall);
    assert.deepEqual([fitted.at, fitted.rows, fitted.month], [before, 1, 0]);
    assert.equal(await wall.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Hide events for Cousin Gabriella");
  }

  // In forced colours what has a border there is no taller, and the row ends in a line in place of the fade.
  await wall.emulateMedia({ forcedColors: "active" });
  await wall.reload();
  await wall.getByRole("form", { name: "Profile filter" }).waitFor();
  const forced = await filterOnScreen(wall);
  assert.deepEqual([forced.rows, forced.month, forced.everyoneInSight], [1, 0, true], JSON.stringify(forced));
  await wall.emulateMedia({ forcedColors: "none" });

  // An event is saved that the filter hides: the note that says so stands whole beside Show everyone.
  await wall.goto(origin + "/wall/events/new?month=2027-05");
  await wall.getByLabel("Title").fill("Swimming");
  await wall.getByRole("group", { name: "For", exact: true }).getByRole("checkbox", { name: names[1], exact: true }).check();
  await wall.getByRole("button", { name: "Save event" }).click();
  const note = wall.getByText("It is hidden by this wall display's profile filter.", { exact: true });
  await note.waitFor();
  const saved = await filterOnScreen(wall);
  assert.deepEqual([saved.rows, saved.month, saved.everyoneInSight, saved.goesOn, saved.height], [1, 0, true, "after", start.height], JSON.stringify(saved));
  assert.ok((await note.boundingBox())!.x + (await note.boundingBox())!.width <= (await wall.locator("form.profile-filter").boundingBox())!.x + (await wall.locator("form.profile-filter").boundingBox())!.width + 0.5);

  // Everyone is shown: no words, and the row still goes on.
  await wall.getByRole("button", { name: "Show everyone", exact: true }).click();
  await wall.getByRole("button", { name: "Hide events for Alexander" }).waitFor();
  const all = await filterOnScreen(wall);
  assert.deepEqual([all.rows, all.status, all.month], [1, null, 0]);
  await wall.getByRole("button", { name: "Hide events for Alexander" }).click();
  await wall.getByText("Hidden: events for Alexander.", { exact: true }).waitFor();

  // The week in the same layout, a lower window, which may scroll, and a layout with room for the rows.
  assert.ok((await filterOnScreen(await open("/wall/calendar?month=2027-05&view=week&date=2027-05-05"))).rows > 1);
  const low = await open("/wall/calendar?month=2027-05");
  await low.setViewportSize({ width: 1920, height: 1000 });
  assert.ok((await filterOnScreen(low)).rows > 1);
  store({ on: false, size: "wide", placements: [] });
  const roomy = await filterOnScreen(await open("/wall/calendar?month=2027-05"));
  assert.ok(roomy.rows > 1 && roomy.goesOn === null && roomy.month === 0, JSON.stringify(roomy));
});

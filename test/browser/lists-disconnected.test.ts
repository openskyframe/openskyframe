import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BrowserContext } from "playwright-core";
import { startAdministrationServer } from "../../src/server.ts";
import { giveTime, ordinaryClock } from "./household-clock.ts";
import {
  claimAndPairWall, launchTrustedFirefox, pairedEditingWall, replaceWithNewPage, serverSilentAfterPress, testAdministratorPassword, testCertificates, unclaimedHousehold,
} from "./support.ts";

test("when the server stops with text typed into a list's item field, the text stays in the visible field and the words \"Unavailable while disconnected\" replace the list (#173)", { timeout: 90_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-lists-browser-"));
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  const contexts: BrowserContext[] = [];
  t.after(async () => {
    for (const context of contexts.reverse()) await context.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const host = process.env.OPENSKYFRAME_TEST_LAN_HOST ?? "127.0.0.1";
  const certificates = testCertificates(directory, host);
  const { now } = ordinaryClock();
  server = await startAdministrationServer({ directory: join(directory, "data"), host, port: 0, ...certificates, now });
  const { origin, setupCode } = server;
  assert.ok(setupCode);
  for (const role of ["admin", "wall"]) contexts.push(await launchTrustedFirefox(join(directory, role), certificates.caPath));
  await giveTime(contexts[1], now);
  const admin = await contexts[0].newPage();
  const wall = await contexts[1].newPage();
  await claimAndPairWall(admin, wall, origin, setupCode);

  await wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Lists" }).click();
  await wall.getByLabel("List name").fill("Groceries");
  await wall.getByRole("button", { name: "Create list" }).click();
  await wall.getByRole("heading", { name: "Groceries" }).waitFor();
  const item = wall.getByLabel("Item", { exact: true });
  await item.fill("Milk");
  await wall.getByRole("button", { name: "Add item" }).click();
  await wall.getByRole("listitem").filter({ hasText: "Milk" }).waitFor();
  await item.fill("Oat milk, 2 litres");

  await server.close();
  server = undefined;
  // The list's page asks the server again within 15 seconds, and finds it gone.
  const unavailable = wall.getByText("Unavailable while disconnected", { exact: true }).first();
  await unavailable.waitFor({ timeout: 25_000 });

  assert.equal(await item.isVisible(), true);
  assert.equal(await item.inputValue(), "Oat milk, 2 litres");
  assert.equal(await wall.getByRole("button", { name: "Add item" }).isDisabled(), true);
  assert.equal(await wall.getByRole("status").filter({ hasText: "Server connection lost. Saving is paused." }).isVisible(), true);
  assert.equal(await wall.getByRole("heading", { name: "Groceries" }).count(), 0);
  assert.equal(await wall.getByText("Milk", { exact: true }).count(), 0);
  assert.doesNotMatch(await wall.title(), /Groceries/);
  assert.equal(new URL(wall.url()).pathname, "/wall/lists/view");
});

test("when the server stops, the confirmation that removes the checked items and the one that deletes the list, with a password typed into it, each leave for the disconnected calendar, with nothing of the list on the page (#172)", { timeout: 90_000 }, async (t) => {
  const { admin, wall, origin, setupCode, stopServer } = await unclaimedHousehold(t);
  await claimAndPairWall(admin, wall, origin, setupCode);
  await wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Lists" }).click();
  await wall.getByLabel("List name").fill("Groceries");
  await wall.getByRole("button", { name: "Create list" }).click();
  await wall.getByRole("heading", { name: "Groceries" }).waitFor();
  await wall.getByLabel("Item", { exact: true }).fill("Milk");
  await wall.getByRole("button", { name: "Add item" }).click();
  await wall.getByRole("button", { name: "Check off Milk" }).click();
  await wall.getByRole("heading", { name: "Checked items", exact: true }).waitFor();
  const listAddress = wall.url();

  // A second page of the same wall display holds the deletion confirmation, the password typed.
  const deletion = await wall.context().newPage();
  await deletion.goto(listAddress);
  await deletion.getByRole("link", { name: "Delete list" }).click();
  await deletion.getByRole("heading", { name: "Delete list" }).waitFor();
  await deletion.getByLabel("Administrator password").fill(testAdministratorPassword);
  await wall.getByRole("link", { name: "Remove checked items" }).click();
  await wall.getByRole("heading", { name: "Remove checked items" }).waitFor();

  await stopServer();
  // Each confirmation asks the server again within 15 seconds, and finds it gone.
  for (const page of [wall, deletion]) {
    await page.waitForURL((url) => url.pathname === "/wall/calendar" && url.searchParams.has("disconnected"), { timeout: 25_000 });
    await page.locator("[data-snapshot-calendar]").waitFor({ state: "attached" });
    const text = await page.locator("body").innerText();
    for (const word of ["Groceries", "Milk", "Remove checked items", "Delete list"]) assert.doesNotMatch(text, new RegExp(word));
    assert.equal(await page.getByLabel("Administrator password").count(), 0);
    assert.doesNotMatch(await page.title(), /Groceries/);
  }
});

test("when the server stops, the rename and item forms with nothing typed into them leave for the disconnected calendar, while a rename form with a name typed into it stays with the name in the visible field and Save name disabled", { timeout: 90_000 }, async (t) => {
  const { admin, wall, origin, setupCode, stopServer } = await unclaimedHousehold(t);
  await claimAndPairWall(admin, wall, origin, setupCode);
  await wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Lists" }).click();
  await wall.getByLabel("List name").fill("Groceries");
  await wall.getByRole("button", { name: "Create list" }).click();
  await wall.getByRole("heading", { name: "Groceries" }).waitFor();
  await wall.getByLabel("Item", { exact: true }).fill("Milk");
  await wall.getByRole("button", { name: "Add item" }).click();
  await wall.getByRole("link", { name: "Edit Milk" }).waitFor();
  const listAddress = wall.url();

  // Three pages of the same wall display: a rename form with a name typed, and a rename form and an item form as the
  // server rendered them, holding the list's name and the item's text, with nothing typed.
  await wall.getByRole("link", { name: "Rename list" }).click();
  const name = wall.getByLabel("List name");
  await name.fill("Weekly groceries");
  const untouched = [];
  for (const link of ["Rename list", "Edit Milk"]) {
    const page = await wall.context().newPage();
    await page.goto(listAddress);
    await page.getByRole("link", { name: link }).click();
    await page.getByRole("button", { name: link === "Rename list" ? "Save name" : "Save item" }).waitFor();
    untouched.push(page);
  }
  assert.equal(await untouched[0].getByLabel("List name").inputValue(), "Groceries");
  assert.equal(await untouched[1].getByLabel("Item", { exact: true }).inputValue(), "Milk");

  await stopServer();
  // Each form asks the server again within 15 seconds, and finds it gone.
  await wall.getByRole("status").filter({ hasText: "Server connection lost. Saving is paused." }).waitFor({ timeout: 25_000 });
  assert.equal(await name.isVisible(), true);
  assert.equal(await name.inputValue(), "Weekly groceries");
  assert.equal(await wall.getByRole("button", { name: "Save name" }).isDisabled(), true);
  assert.equal(new URL(wall.url()).pathname, "/wall/lists/rename");
  for (const page of untouched) {
    await page.waitForURL((url) => url.pathname === "/wall/calendar" && url.searchParams.has("disconnected"), { timeout: 25_000 });
    await page.locator("[data-snapshot-calendar]").waitFor({ state: "attached" });
    const text = await page.locator("body").innerText();
    for (const word of ["Groceries", "Milk"]) assert.doesNotMatch(text, new RegExp(word));
    assert.doesNotMatch(await page.title(), /Groceries/);
  }
});

test("from a week view, the lists pages keep that week in their address: Calendar leads back to it, the snapshot they keep is the week's, and when the server stops a list's page leaves for the disconnected week (owner's ruling on the spec #81 flow-down)", { timeout: 90_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  // The paired page is a live calendar view, so the week opens in a new page (see replaceWithNewPage).
  const wall = await replaceWithNewPage(household.wall, household.origin + "/wall/calendar?view=week&date=2027-06-23");
  await wall.getByRole("heading", { name: "June 20 – 26, 2027" }).waitFor();
  const navigationBar = wall.getByRole("navigation", { name: "Navigation bar" });
  const carriesTheWeek = (url: URL) => url.searchParams.get("view") === "week" && url.searchParams.get("date") === "2027-06-23";

  await navigationBar.getByRole("link", { name: "Lists" }).click();
  await wall.waitForURL((url) => url.pathname === "/wall/lists" && carriesTheWeek(url));
  assert.equal(await navigationBar.getByRole("link", { name: "Calendar" }).getAttribute("href"), "/wall/calendar?view=week&date=2027-06-23");
  await wall.getByLabel("List name").fill("Groceries");
  // The list's page asks for the snapshot of the week, which it keeps.
  const snapshotAsked = wall.waitForRequest((request) => new URL(request.url()).pathname === "/wall/snapshot");
  await wall.getByRole("button", { name: "Create list" }).click();
  await wall.getByRole("heading", { name: "Groceries" }).waitFor();
  assert.ok(carriesTheWeek(new URL(wall.url())), wall.url());
  assert.ok(carriesTheWeek(new URL((await snapshotAsked).url())));
  await wall.waitForFunction(() => {
    const kept = JSON.parse(localStorage.getItem("openskyframe.disconnectedCalendar") ?? "{}");
    return kept.view === "week" && kept.date === "2027-06-23";
  });

  // Calendar leads back to the week.
  await navigationBar.getByRole("link", { name: "Calendar" }).click();
  await wall.getByRole("heading", { name: "June 20 – 26, 2027" }).waitFor();
  await navigationBar.getByRole("link", { name: "Lists" }).click();
  await wall.getByRole("link", { name: /^Groceries/ }).click();
  await wall.getByRole("heading", { name: "Groceries" }).waitFor();
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });

  await household.stopServer();
  // The list's page asks the server again within 15 seconds, finds it gone, and leaves for the week it came from.
  await wall.waitForURL((url) => url.pathname === "/wall/calendar" && url.searchParams.has("disconnected") && carriesTheWeek(url), { timeout: 25_000 });
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor();
  await wall.getByRole("heading", { name: "June 20 – 26, 2027" }).waitFor();
  assert.equal(await wall.getByText("Groceries").count(), 0);
});

test("from the week view of today, the lists pages carry only the kind of view, with no date: Lists and Calendar lead back to the week of today, the snapshot they ask for names no date, and when the server stops a list's page leaves for the disconnected week with no date (owner's ruling: follow today)", { timeout: 90_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(household.wall, household.origin + "/wall/calendar?view=week");
  const weekHeading = wall.getByRole("heading", { level: 1 });
  // The live week's heading holds each of its forms and is named by its full one; the disconnected page's holds that alone.
  const weekShown = async () => await weekHeading.getAttribute("aria-label") ?? await weekHeading.textContent();
  await wall.locator(".week-view").first().waitFor();
  const shownWeek = await weekShown();
  const navigationBar = wall.getByRole("navigation", { name: "Navigation bar" });
  const carriesTheWeekWithNoDate = (url: URL) => url.searchParams.get("view") === "week" && !url.searchParams.has("date") && !url.searchParams.has("month");

  assert.equal(await navigationBar.getByRole("link", { name: "Lists" }).getAttribute("href"), "/wall/lists?view=week");
  await navigationBar.getByRole("link", { name: "Lists" }).click();
  await wall.waitForURL((url) => url.pathname === "/wall/lists" && carriesTheWeekWithNoDate(url));
  assert.equal(await navigationBar.getByRole("link", { name: "Calendar" }).getAttribute("href"), "/wall/calendar?view=week");
  await wall.getByLabel("List name").fill("Groceries");
  const snapshotAsked = wall.waitForRequest((request) => new URL(request.url()).pathname === "/wall/snapshot");
  await wall.getByRole("button", { name: "Create list" }).click();
  await wall.getByRole("heading", { name: "Groceries" }).waitFor();
  assert.ok(carriesTheWeekWithNoDate(new URL(wall.url())), wall.url());
  assert.ok(carriesTheWeekWithNoDate(new URL((await snapshotAsked).url())), (await snapshotAsked).url());

  // Calendar leads back to the week of today, by an address with no date.
  await navigationBar.getByRole("link", { name: "Calendar" }).click();
  await wall.waitForURL((url) => url.pathname === "/wall/calendar" && carriesTheWeekWithNoDate(url));
  await wall.locator(".week-view").first().waitFor();
  assert.equal(await weekShown(), shownWeek);
  assert.equal(new URL(wall.url()).search, "?view=week");

  await navigationBar.getByRole("link", { name: "Lists" }).click();
  await wall.getByRole("link", { name: /^Groceries/ }).click();
  await wall.getByRole("heading", { name: "Groceries" }).waitFor();
  assert.ok(carriesTheWeekWithNoDate(new URL(wall.url())), wall.url());
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });

  await household.stopServer();
  await wall.waitForURL((url) => url.pathname === "/wall/calendar" && url.searchParams.has("disconnected") && carriesTheWeekWithNoDate(url), { timeout: 25_000 });
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor();
  assert.equal(await weekShown(), shownWeek);
});

test("with the server stopped, a list's check-off, the meal overlay switch, the calendar-only switch and the profile filter each land on the disconnected calendar, which says that the change may not have been saved, and when the server returns the display is on the calendar, the item, the switches and the filter are as they were, and no press was sent (#413)", { timeout: 120_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  const { admin, origin } = household;
  await admin.goto(origin + "/admin/profiles");
  await admin.getByLabel("Name", { exact: true }).fill("Teen");
  await admin.getByRole("button", { name: "Add profile" }).click();
  await admin.getByRole("link", { name: "Edit Teen" }).waitFor();
  let wall = await replaceWithNewPage(household.wall, origin + "/wall/lists");
  await wall.getByLabel("List name").fill("Groceries");
  await wall.getByRole("button", { name: "Create list" }).click();
  await wall.getByRole("heading", { name: "Groceries" }).waitFor();
  await wall.getByLabel("Item", { exact: true }).fill("Milk");
  await wall.getByRole("button", { name: "Add item" }).click();
  await wall.getByRole("button", { name: "Check off Milk" }).waitFor();
  const listAddress = wall.url();
  await wall.waitForFunction(() => localStorage.getItem("openskyframe.disconnectedCalendar") !== null);
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });

  await wall.goto(origin + "/wall/calendar");
  const meals = () => wall.getByRole("button", { name: "Meals on the calendar", exact: true });
  const mealsShown = await meals().getAttribute("aria-pressed");

  const posts: string[] = [];
  wall.context().on("request", (request) => { if (request.method() === "POST") posts.push(request.url()); });
  // A page asks the server as it opens, and leaves at once if the server stops during that check. Once it is answered, the
  // page has 15 seconds before it asks again: the press comes first. So the server stops anew for each press. The last
  // answer of a list's check is the lists reply, which it asks for after the snapshot.
  for (const { address, lastAnswer, name, postedTo } of [
    { address: listAddress, lastAnswer: "/wall/lists/reply", name: "Check off Milk", postedTo: "/wall/lists/items/check" },
    { address: origin + "/wall/calendar", lastAnswer: "/wall/snapshot", name: "Meals on the calendar", postedTo: "/wall/meals/overlay" },
    { address: origin + "/wall/calendar", lastAnswer: "/wall/snapshot", name: "Hide widgets", postedTo: "/wall/calendar-only" },
    { address: origin + "/wall/calendar", lastAnswer: "/wall/snapshot", name: "Hide events for Teen", postedTo: "/wall/profile-filter" },
  ]) {
    wall = await replaceWithNewPage(wall);
    const firstCheck = wall.waitForResponse((response) => new URL(response.url()).pathname === lastAnswer);
    await wall.goto(address);
    const button = wall.getByRole("button", { name, exact: true });
    await button.waitFor();
    await (await firstCheck).finished();
    assert.deepEqual(posts, [], `before ${name} is pressed`);

    await household.stopServer();
    await button.click();
    await wall.waitForURL((url) => url.pathname === postedTo);
    await wall.getByText("Disconnected \u00b7 Calendar read-only. The change may not have been saved.", { exact: true }).waitFor();
    assert.equal(await wall.getByText("Milk").count(), 0);

    // The server returns: the page goes to the calendar, and nothing pressed is sent.
    posts.length = 0;
    await household.restartServer();
    await wall.waitForURL((url) => url.pathname === "/wall/calendar" && !url.searchParams.has("disconnected"), { timeout: 25_000 });
  }
  await wall.getByRole("button", { name: "Hide widgets", exact: true }).waitFor();
  const hideTeen = wall.getByRole("button", { name: "Hide events for Teen", exact: true });
  await hideTeen.waitFor();
  assert.equal(await hideTeen.getAttribute("aria-pressed"), "true");
  await meals().waitFor();
  assert.equal(await meals().getAttribute("aria-pressed"), mealsShown);
  await wall.goto(listAddress);
  await wall.getByRole("button", { name: "Check off Milk" }).waitFor();
  assert.equal(await wall.getByRole("button", { name: "Uncheck Milk" }).count(), 0);
  assert.deepEqual(posts, []);
});

test("with the server stopped, the meal overlay switch pressed on a month other than today's and the calendar-only switch pressed on the day view of today land on the disconnected calendar, and when the server returns the display is at the very address each was pressed on, and no press was sent (#470)", { timeout: 90_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  const { origin } = household;
  let wall = await replaceWithNewPage(household.wall, origin + "/wall/calendar");
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  // The month after next: never the household's month of today.
  const today = new Date(household.now());
  const otherMonth = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 2, 1)).toISOString().slice(0, 7);

  const posts: string[] = [];
  wall.context().on("request", (request) => { if (request.method() === "POST") posts.push(request.url()); });
  for (const { pressedOn, name, postedTo } of [
    { pressedOn: `/wall/calendar?month=${otherMonth}`, name: "Meals on the calendar", postedTo: "/wall/meals/overlay" },
    { pressedOn: "/wall/calendar?view=day", name: "Hide widgets", postedTo: "/wall/calendar-only" },
  ]) {
    wall = await replaceWithNewPage(wall);
    // As above: the page's first question is answered before the server stops, so that the press comes before the next.
    const firstCheck = wall.waitForResponse((response) => new URL(response.url()).pathname === "/wall/snapshot");
    await wall.goto(origin + pressedOn);
    const button = wall.getByRole("button", { name, exact: true });
    await button.waitFor();
    await (await firstCheck).finished();

    await household.stopServer();
    await button.click();
    await wall.waitForURL((url) => url.pathname === postedTo);
    await wall.getByText("Disconnected \u00b7 Calendar read-only. The change may not have been saved.", { exact: true }).waitFor();

    posts.length = 0;
    await household.restartServer();
    await wall.waitForURL((url) => url.pathname === "/wall/calendar", { timeout: 25_000 });
    assert.equal(wall.url(), origin + pressedOn);
    // The switch is as it was: the press was not sent.
    await button.waitFor();
    assert.deepEqual(posts, [], name);
  }
});

test("a list's check-off that the server stores and then answers nothing lands on the disconnected calendar, which does not say that nothing was saved, and when the server answers again the item is checked and no press was sent a second time (#469)", { timeout: 90_000 }, async (t) => {
  const server = serverSilentAfterPress(t, "/wall/lists/items/check");
  const household = await pairedEditingWall(t);
  let wall = await replaceWithNewPage(household.wall, household.origin + "/wall/lists");
  await wall.getByLabel("List name").fill("Groceries");
  await wall.getByRole("button", { name: "Create list" }).click();
  await wall.getByRole("heading", { name: "Groceries" }).waitFor();
  await wall.getByLabel("Item", { exact: true }).fill("Milk");
  await wall.getByRole("button", { name: "Add item" }).click();
  await wall.getByRole("button", { name: "Check off Milk" }).waitFor();
  const listAddress = wall.url();
  await wall.waitForFunction(() => localStorage.getItem("openskyframe.disconnectedCalendar") !== null);
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });

  // As above: the page's first questions are answered before the press, so that it comes before the next.
  wall = await replaceWithNewPage(wall);
  const firstCheck = wall.waitForResponse((response) => new URL(response.url()).pathname === "/wall/lists/reply");
  await wall.goto(listAddress);
  await wall.getByRole("button", { name: "Check off Milk" }).waitFor();
  await (await firstCheck).finished();

  const withheld = server.fallSilentAtPress();
  await wall.getByRole("button", { name: "Check off Milk" }).click();
  assert.equal(await withheld, 303);
  await wall.waitForURL((url) => url.pathname === "/wall/lists/items/check");
  const message = wall.getByText("Disconnected \u00b7 Calendar read-only");
  await message.waitFor();
  assert.doesNotMatch(await message.innerText(), /Nothing was saved/);
  assert.equal(await message.innerText(), "Disconnected \u00b7 Calendar read-only. The change may not have been saved.");

  server.answerAgain();
  await wall.waitForURL((url) => url.pathname === "/wall/calendar" && !url.searchParams.has("disconnected"), { timeout: 25_000 });
  wall = await replaceWithNewPage(wall, listAddress);
  await wall.getByRole("button", { name: "Uncheck Milk" }).waitFor();
  assert.equal(await wall.getByRole("button", { name: "Check off Milk" }).count(), 0);
  assert.deepEqual(server.posts, ["/wall/lists/items/check"]);
});

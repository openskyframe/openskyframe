import assert from "node:assert/strict";
import { test } from "node:test";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

// The chores page carries the calendar view the wall last showed, as the lists and meals pages do, and gets their
// behaviour on a lost connection: it keeps that view's snapshot and leaves for its disconnected page (owner's rulings
// on spec #81's flow-down into spec #85): from a week view, with its date or following today.
for (const [calendar, carried] of [
  ["/wall/calendar?view=week&date=2027-06-23", "view=week&date=2027-06-23"], ["/wall/calendar?view=week", "view=week"],
] as const) {
  test(`from ${calendar}, the chores page keeps the view in its address through Complete and Undo: Calendar leads back to it, the snapshot it keeps is the week's, and when the server stops it leaves for that week's disconnected page`, { timeout: 90_000 }, async (t) => {
    const household = await pairedEditingWall(t);
    const { admin, origin } = household;
    await admin.goto(origin + "/admin/chores");
    await admin.getByLabel("Title").fill("Feed the cat");
    await admin.getByRole("combobox", { name: "Schedule" }).selectOption("daily");
    await admin.getByRole("button", { name: "Add chore" }).click();
    await admin.locator(".chore-schedule").filter({ hasText: /^Every day$/ }).waitFor();

    const wall = await replaceWithNewPage(household.wall, origin + calendar);
    await wall.locator(".week-view").first().waitFor();
    const weekHeading = wall.getByRole("heading", { level: 1 });
    const weekShown = async () => await weekHeading.getAttribute("aria-label") ?? await weekHeading.textContent();
    const shownWeek = await weekShown();
    const navigationBar = wall.getByRole("navigation", { name: "Navigation bar" });
    const carriesTheView = (url: URL) => url.search.endsWith(carried) && (carried.includes("date=") || !url.searchParams.has("date")) && !url.searchParams.has("month");

    await navigationBar.getByRole("link", { name: "Chores" }).click();
    await wall.waitForURL((url) => url.pathname === "/wall/chores" && carriesTheView(url));
    assert.equal(await navigationBar.getByRole("link", { name: "Calendar" }).getAttribute("href"), calendar);

    // Complete and Undo return to the chores page with it.
    await wall.getByRole("button", { name: "Complete Feed the cat, Household" }).click();
    await wall.getByRole("button", { name: "Undo Feed the cat, Household" }).waitFor();
    assert.ok(carriesTheView(new URL(wall.url())), wall.url());
    const snapshotAsked = wall.waitForRequest((request) => new URL(request.url()).pathname === "/wall/snapshot");
    await wall.getByRole("button", { name: "Undo Feed the cat, Household" }).click();
    await wall.getByRole("button", { name: "Complete Feed the cat, Household" }).waitFor();
    assert.ok(carriesTheView(new URL(wall.url())), wall.url());
    assert.ok(carriesTheView(new URL((await snapshotAsked).url())), (await snapshotAsked).url());
    await wall.waitForFunction(() => JSON.parse(localStorage.getItem("openskyframe.disconnectedCalendar") ?? "{}").view === "week");

    // Calendar leads back to the week, and Chores from there carries it again.
    await navigationBar.getByRole("link", { name: "Calendar" }).click();
    await wall.waitForURL((url) => url.pathname === "/wall/calendar" && carriesTheView(url));
    assert.equal(await weekShown(), shownWeek);
    await navigationBar.getByRole("link", { name: "Chores" }).click();
    await wall.waitForURL((url) => url.pathname === "/wall/chores" && carriesTheView(url));
    await wall.evaluate(async () => { await navigator.serviceWorker.ready; });

    await household.stopServer();
    // The page asks the server again within 15 seconds, finds it gone, and leaves for the week it came from.
    await wall.waitForURL((url) => url.pathname === "/wall/calendar" && url.searchParams.has("disconnected") && carriesTheView(url), { timeout: 25_000 });
    await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor();
    assert.equal(await weekShown(), shownWeek);
    assert.equal(await wall.getByText("Feed the cat").count(), 0);
  });
}

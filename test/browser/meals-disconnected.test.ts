import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BrowserContext, Page } from "playwright-core";
import { largestEntryLength } from "../../src/meal-plan.ts";
import { startAdministrationServer } from "../../src/server.ts";
import { giveTime, ordinaryClock } from "./household-clock.ts";
import { claimAndPairWall, launchTrustedFirefox, pairedEditingWall, replaceWithNewPage, testCertificates, unclaimedHousehold } from "./support.ts";

test("when the server stops with text typed into a meal slot's form, the text stays in the visible field, Save meal is disabled and the form says saving is paused, while a plan page and a slot's form with nothing typed leave for the disconnected calendar (#178)", { timeout: 90_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-meals-browser-"));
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

  await wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Meals" }).click();
  await wall.getByRole("heading", { name: /^Meals, /, level: 1 }).waitFor();
  await wall.locator(".meal-slots a").nth(2).click();
  const entry = wall.getByLabel("Meal entry");
  await entry.fill("Tacos, rice and salad");

  // Two more pages of the same wall display, with no draft open: the plan, and the form of another slot.
  const plan = await contexts[1].newPage();
  await plan.goto(origin + "/wall/meals");
  await plan.getByRole("heading", { name: /^Meals, /, level: 1 }).waitFor();
  const untouched = await contexts[1].newPage();
  await untouched.goto(origin + "/wall/meals");
  await untouched.locator(".meal-slots a").nth(1).click();
  await untouched.getByLabel("Meal entry").waitFor();

  await server.close();
  server = undefined;
  // The form asks the server again within 15 seconds, and finds it gone.
  const status = wall.getByRole("status").filter({ hasText: "Server connection lost. Saving is paused." });
  await status.waitFor({ timeout: 25_000 });

  assert.equal(await entry.isVisible(), true);
  assert.equal(await entry.inputValue(), "Tacos, rice and salad");
  assert.equal(await wall.getByRole("button", { name: "Save meal" }).isDisabled(), true);
  assert.equal(new URL(wall.url()).pathname, "/wall/meals/slot");
  for (const left of [plan, untouched]) {
    await left.getByText("Disconnected · Calendar read-only").waitFor({ timeout: 25_000 });
    assert.equal(new URL(left.url()).pathname, "/wall/calendar");
  }
});

// The rename and item forms of a shared list and a meal slot's form all stay on a lost connection only with a draft
// open, each told apart by its own field: a meal slot's form rendered holding a saved meal entry has a draft once its
// entry differs from that one, and none while it holds it untouched.
test("when the server stops, a meal slot's form rendered with its saved meal entry leaves for the disconnected calendar while the entry is untouched, and stays with a changed entry typed into it", { timeout: 90_000 }, async (t) => {
  const { admin, wall, origin, setupCode, display, stopServer } = await unclaimedHousehold(t);
  await claimAndPairWall(admin, wall, origin, setupCode);
  await wall.goto(origin + "/wall/meals");
  await wall.locator(".meal-slots a").nth(2).click();
  await wall.getByLabel("Meal entry").fill("Pancakes");
  await wall.getByRole("button", { name: "Save meal" }).click();
  await wall.getByRole("link", { name: /Pancakes$/ }).waitFor();
  const slotForm = async () => {
    const page = await display.newPage();
    await page.goto(origin + "/wall/meals");
    await page.locator(".meal-slots a").nth(2).click();
    const entry = page.getByLabel("Meal entry");
    assert.equal(await entry.inputValue(), "Pancakes");
    return { page, entry };
  };
  const untouched = await slotForm();
  const typed = await slotForm();
  await typed.entry.fill("Pancakes and syrup");

  await stopServer();
  // Each form asks the server again within 15 seconds, and finds it gone.
  await typed.page.getByRole("status").filter({ hasText: "Server connection lost. Saving is paused." }).waitFor({ timeout: 25_000 });
  await untouched.page.getByText("Disconnected · Calendar read-only").waitFor({ timeout: 25_000 });

  assert.equal(new URL(untouched.page.url()).pathname, "/wall/calendar");
  assert.equal(new URL(typed.page.url()).pathname, "/wall/meals/slot");
  assert.equal(await typed.entry.inputValue(), "Pancakes and syrup");
  assert.equal(await typed.page.getByRole("button", { name: "Save meal" }).isDisabled(), true);
});

// The meals pages carry the calendar view the wall last showed, as the lists pages do (owner's ruling on the spec #86
// flow-down): from a week view, with its date or following today.
for (const [calendar, carried] of [
  ["/wall/calendar?view=week&date=2027-06-23", "view=week&date=2027-06-23"], ["/wall/calendar?view=week", "view=week"],
] as const) {
  test(`from ${calendar}, the meals pages keep the view in their address through a slot's form: Calendar leads back to it, the snapshot they keep is the week's, and when the server stops the plan leaves for that week's disconnected page`, { timeout: 90_000 }, async (t) => {
    const household = await pairedEditingWall(t);
    const wall = await replaceWithNewPage(household.wall, household.origin + calendar);
    await wall.locator(".week-view").first().waitFor();
    // The live week's heading holds each of its forms and is named by its full one; the disconnected page's holds that
    // alone (spec #86's comparison of the lists pages).
    const weekHeading = wall.getByRole("heading", { level: 1 });
    const weekShown = async () => await weekHeading.getAttribute("aria-label") ?? await weekHeading.textContent();
    const shownWeek = await weekShown();
    const navigationBar = wall.getByRole("navigation", { name: "Navigation bar" });
    const carriesTheView = (url: URL) => url.search.endsWith(carried) && (carried.includes("date=") || !url.searchParams.has("date")) && !url.searchParams.has("month");

    await navigationBar.getByRole("link", { name: "Meals" }).click();
    await wall.waitForURL((url) => url.pathname === "/wall/meals" && carriesTheView(url));
    assert.equal(await navigationBar.getByRole("link", { name: "Calendar" }).getAttribute("href"), calendar);

    // A slot's form carries it, and its save returns to the plan with it.
    await wall.locator(".meal-slots a").first().click();
    await wall.waitForURL((url) => url.pathname === "/wall/meals/slot" && carriesTheView(url) && url.searchParams.has("meal-date"));
    await wall.getByLabel("Meal entry").fill("Tacos");
    const snapshotAsked = wall.waitForRequest((request) => new URL(request.url()).pathname === "/wall/snapshot");
    await wall.getByRole("button", { name: "Save meal" }).click();
    await wall.waitForURL((url) => url.pathname === "/wall/meals" && url.searchParams.has("week") && carriesTheView(url));
    await wall.getByText("Tacos", { exact: true }).waitFor();
    assert.ok(carriesTheView(new URL((await snapshotAsked).url())), (await snapshotAsked).url());
    await wall.waitForFunction(() => JSON.parse(localStorage.getItem("openskyframe.disconnectedCalendar") ?? "{}").view === "week");

    // Calendar leads back to the week, and Meals from there carries it again.
    await navigationBar.getByRole("link", { name: "Calendar" }).click();
    await wall.waitForURL((url) => url.pathname === "/wall/calendar" && carriesTheView(url));
    assert.equal(await weekShown(), shownWeek);
    await navigationBar.getByRole("link", { name: "Meals" }).click();
    await wall.waitForURL((url) => url.pathname === "/wall/meals" && carriesTheView(url));
    await wall.evaluate(async () => { await navigator.serviceWorker.ready; });

    await household.stopServer();
    // The plan asks the server again within 15 seconds, finds it gone, and leaves for the week it came from.
    await wall.waitForURL((url) => url.pathname === "/wall/calendar" && url.searchParams.has("disconnected") && carriesTheView(url), { timeout: 25_000 });
    await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor();
    assert.equal(await weekShown(), shownWeek);
    assert.equal(await wall.getByText("Tacos").count(), 0);
  });
}

/** Presses the button of a form that the script sends as JSON, and waits until the server has answered with `status`. */
async function sentByTheScript(wall: Page, button: string, status: number) {
  const answered = wall.waitForResponse((response) => response.request().method() === "POST");
  await wall.getByRole("button", { name: button }).click();
  const response = await answered;
  assert.equal(response.request().headers().accept, "application/json");
  assert.equal(response.status(), status);
}

/** Opens the form of the plan's slot at `at`, from the plan. */
async function openSlot(page: Page, origin: string, at: number) {
  await page.goto(origin + "/wall/meals");
  await page.locator(".meal-slots a").nth(at).click();
  await page.getByLabel("Meal entry").waitFor();
}

test("on a wall display, a meal entry that is refused as the script sends it, because it is too long or because the slot changed, leaves its field described by the error before its help, invalid and with focus (#453)", { timeout: 90_000 }, async (t) => {
  const { admin, wall, origin, setupCode, display } = await unclaimedHousehold(t);
  await claimAndPairWall(admin, wall, origin, setupCode);
  await openSlot(wall, origin, 2);
  const entry = wall.getByLabel("Meal entry");
  const entryState = () => entry.evaluate((field) => ({
    describedBy: field.getAttribute("aria-describedby"), invalid: field.getAttribute("aria-invalid"), focused: document.activeElement === field,
  }));
  assert.deepEqual(await entryState(), { describedBy: "meal-entry-help", invalid: null, focused: false });
  const inError = { describedBy: "page-error meal-entry-help", invalid: "true", focused: true };

  await entry.fill("n".repeat(largestEntryLength + 1));
  await sentByTheScript(wall, "Save meal", 400);
  await wall.getByRole("alert").filter({ hasText: `Enter a meal entry of up to ${largestEntryLength} characters.` }).waitFor();
  assert.deepEqual(await entryState(), inError);

  // Another page of the household fills the slot meanwhile.
  const other = await display.newPage();
  await openSlot(other, origin, 2);
  await other.getByLabel("Meal entry").fill("Curry");
  await other.getByRole("button", { name: "Save meal" }).click();
  await other.getByRole("link", { name: /Curry$/ }).waitFor();
  await other.close();

  await entry.fill("Pizza with salad");
  await sentByTheScript(wall, "Save meal", 409);
  await wall.getByRole("alert").filter({ hasText: "Another wall display changed this meal slot. Review the current meal entry before saving yours." }).waitFor();
  assert.deepEqual(await entryState(), inError);
  assert.equal(await entry.inputValue(), "Pizza with salad");
});

test("on a wall display, the rename form and a meal slot's form, each with a save that was stored and its answer lost, do not say that another wall display changed anything once the server answers again and the button is pressed (#453)", { timeout: 120_000 }, async (t) => {
  const { admin, wall, origin, setupCode, display } = await unclaimedHousehold(t);
  await claimAndPairWall(admin, wall, origin, setupCode);
  for (const { path, draft, label, button, words, open } of [
    {
      path: "/wall/lists/rename", draft: "Weekly groceries", label: "List name", button: "Save name",
      words: "This list has changed since you opened this form. Review the current name before saving your changes.",
      async open() {
        await wall.goto(origin + "/wall/lists");
        await wall.getByLabel("List name").fill("Groceries");
        await wall.getByRole("button", { name: "Create list" }).click();
        await wall.getByRole("heading", { name: "Groceries" }).waitFor();
        await wall.getByRole("link", { name: "Rename list" }).click();
        await wall.getByRole("button", { name: "Save name" }).waitFor();
      },
    },
    {
      path: "/wall/meals/slot", draft: "Pizza with salad", label: "Meal entry", button: "Save meal",
      words: "This meal slot has changed since you opened this form. Review the current meal entry before saving yours.",
      open: () => openSlot(wall, origin, 2),
    },
  ]) {
    await open();
    // The server is given the first save and stores it, and the wall display's connection drops before it hears so.
    let lost: { status: number; outcome: string } | undefined;
    await display.route((url) => url.pathname === path, async (route) => {
      const request = route.request();
      if (request.method() !== "POST" || lost) return route.continue();
      const answer = await display.request.post(request.url(), { headers: await request.allHeaders(), data: request.postData() ?? "", ignoreHTTPSErrors: true });
      lost = { status: answer.status(), outcome: (await answer.json()).outcome };
      await route.abort();
    });
    await wall.getByLabel(label).fill(draft);
    await wall.getByRole("button", { name: button }).click();
    await wall.getByRole("status").filter({ hasText: "Server connection lost. Saving is paused." }).waitFor();
    assert.deepEqual(lost, { status: 200, outcome: "applied" });

    // The form asks the server again within 15 seconds, and its button can then be pressed.
    await wall.locator("button[type=submit]:enabled").waitFor({ timeout: 25_000 });
    await sentByTheScript(wall, button, 409);
    await wall.getByRole("alert").filter({ hasText: /Review the current/ }).waitFor();
    assert.doesNotMatch(await wall.locator("body").innerText(), /Another wall display/);
    assert.equal(await wall.getByRole("alert").innerText(), words);
    assert.equal(await wall.getByLabel(label).inputValue(), draft);
  }
});

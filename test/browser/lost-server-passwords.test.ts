// The series review and the confirmation that deletes a list, whose forms the browser sends with the administrator
// password, pressed while the server is lost (#472). No press ends on the browser's own error page, and the password
// stays off everything the browser keeps. The layout editor's are in lost-server-drafts.test.ts.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  assertNoErrorPage, firstCheck, focusedName, keptBy, pairedEditingWall, postsOf, pressInPage, whileWaiting, replaceWithNewPage, serverSilentAfterPress, serverSlowToAnswer, tabTo, testAdministratorPassword,
} from "./support.ts";

/** The series form at a wall display, open for a daily series of four whose third occurrence is cancelled. */
async function seriesForm(t: TestContext, view: "month" | "week" = "month") {
  const household = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(household.wall, household.origin + "/wall/calendar?month=2027-06");
  const lessonOf = (date: string) => wall.getByRole("cell").filter({ has: wall.locator(`time.day-number[datetime="${date}"]`) })
    .getByRole("link", { name: "Swim lesson" });
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").fill("Swim lesson");
  await wall.getByLabel("Start", { exact: true }).fill("2027-06-08T16:00");
  await wall.getByLabel("End", { exact: true }).fill("2027-06-08T17:00");
  await wall.getByRole("combobox", { name: "Repeats", exact: true }).selectOption({ label: "Daily" });
  await wall.getByRole("combobox", { name: "Ends", exact: true }).selectOption({ label: "After a number of occurrences" });
  await wall.getByLabel("Number of occurrences", { exact: true }).fill("4");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  await lessonOf("2027-06-10").click();
  await wall.getByRole("link", { name: "Delete this occurrence", exact: true }).click();
  await wall.getByRole("button", { name: "Delete occurrence" }).click();
  await wall.getByRole("status").filter({ hasText: "Occurrence cancelled." }).waitFor();
  if (view === "week") {
    await wall.goto(household.origin + "/wall/calendar?view=week&date=2027-06-08");
    await wall.getByRole("link", { name: /Swim lesson/ }).first().click();
  } else await lessonOf("2027-06-08").click();
  await wall.getByRole("link", { name: "Edit entire series", exact: true }).click();
  await wall.getByRole("heading", { name: "Edit entire series" }).waitFor();
  return { ...household, wall };
}

/** The series review at a wall display: that series, renamed and edited to end after two. */
async function seriesReview(t: TestContext, view: "month" | "week" = "month") {
  const { wall, ...household } = await seriesForm(t, view);
  await wall.getByLabel("Title").fill("Swim practice");
  await wall.getByLabel("Number of occurrences", { exact: true }).fill("2");
  await wall.getByLabel("Administrator password").fill(testAdministratorPassword);
  const checked = wall.waitForResponse((response) => response.request().method() === "POST" && response.status() === 428).then(() => firstCheck(wall));
  await wall.getByRole("button", { name: "Save series" }).click();
  await wall.getByRole("button", { name: "Save series and remove this change" }).waitFor();
  await (await checked).finished();
  return { ...household, wall };
}

for (const view of ["month", "week"] as const) test(`on the series review reached from the ${view} view, Cancel pressed after the server stopped leaves the review on screen, and once the server is back leads to the series form with the draft`, { timeout: 90_000 }, async (t) => {
  const { wall, stopServer, restartServer } = await seriesReview(t, view);
  const cancel = wall.getByRole("button", { name: "Cancel", exact: true });
  const status = wall.getByRole("status").filter({ hasText: "Calendar connection lost. Saving is unavailable." });
  const passwordField = wall.getByLabel("Administrator password");
  await passwordField.fill(testAdministratorPassword);
  await tabTo(wall, cancel);
  const posts = postsOf(wall);

  await stopServer();
  await wall.keyboard.press("Enter");

  await status.waitFor({ timeout: 5_000 });
  await assertNoErrorPage(wall, "Cancel on the series review");
  await wall.getByRole("listitem").filter({ hasText: "this date is no longer part of the series" }).waitFor();
  assert.deepEqual(posts, ["/wall/events/edit"]);
  assert.match(await status.innerText(), /^The server did not answer, so nothing was cancelled\. Press Cancel again\./);
  assert.equal(await passwordField.inputValue(), "", "the password stays typed");
  // It cannot be pressed now, says so, and keeps the focus.
  assert.equal(await cancel.getAttribute("aria-disabled"), "true");
  assert.equal(await focusedName(wall), "Cancel");
  await wall.keyboard.press("Enter");
  await wall.waitForTimeout(500);
  assert.deepEqual(posts, ["/wall/events/edit"]);
  assert.equal(await status.isVisible(), true);

  await restartServer();
  await status.waitFor({ state: "hidden", timeout: 15_000 });
  assert.equal(await cancel.getAttribute("aria-disabled"), null);
  assert.equal(await focusedName(wall), "Cancel");
  await wall.waitForTimeout(1_000);
  assert.deepEqual(posts, ["/wall/events/edit"]);
  await wall.keyboard.press("Enter");
  await wall.getByRole("heading", { name: "Edit entire series" }).waitFor();
  assert.equal(await wall.getByLabel("Title").inputValue(), "Swim practice");
  assert.equal(await wall.getByLabel("Number of occurrences", { exact: true }).inputValue(), "2");
  assert.equal(await passwordField.inputValue(), "");
  assert.equal((await keptBy(wall)).includes(testAdministratorPassword), false);
});

test("a series form's Save pressed again, and its Cancel and Escape, send and close nothing while the server takes 4 seconds to answer, and the calendar then says that it is saved; with the server stopped its button keeps the focus", { timeout: 120_000 }, async (t) => {
  const slow = serverSlowToAnswer(t, "/wall/events/edit", 4_000);
  const { wall, stopServer } = await seriesForm(t);
  const openForm = wall.url();
  slow.start();
  await wall.getByLabel("Title").fill("Swim practice");
  await wall.getByLabel("Administrator password").fill(testAdministratorPassword);
  await wall.getByRole("button", { name: "Save series" }).focus();
  await pressInPage(wall, "Save series");

  const held = await whileWaiting(wall, "Waiting for the server to answer.");
  assert.deepEqual(held.buttons, [{ name: "Save series", told: "true", border: "dashed" }]);
  assert.equal(held.focused, "Save series");
  await pressInPage(wall, "Save series");
  await wall.evaluate(() => [...document.querySelectorAll("a")].find((link) => link.textContent?.trim() === "Cancel")!.click());
  await wall.keyboard.press("Escape");
  await wall.getByRole("status").filter({ hasText: "Series saved." }).waitFor({ timeout: 12_000 });
  assert.deepEqual(slow.posts, ["/wall/events/edit"]);

  await wall.goto(openForm);
  await wall.getByLabel("Administrator password").fill(testAdministratorPassword);
  const save = wall.getByRole("button", { name: "Save series" });
  await save.focus();
  await stopServer();
  await wall.waitForFunction(() => document.activeElement?.getAttribute("aria-disabled") === "true", undefined, { timeout: 25_000 });
  assert.equal(await focusedName(wall), "Save series");
});

test("a series review's Save that a working server takes 5 seconds to answer leads to the calendar that says so", { timeout: 90_000 }, async (t) => {
  const slow = serverSlowToAnswer(t, "/wall/events/edit", 5_000);
  const { wall } = await seriesReview(t);
  slow.start();
  await wall.getByLabel("Administrator password").fill(testAdministratorPassword);
  await wall.getByRole("button", { name: "Save series and remove this change" }).click();
  await wall.getByRole("status").filter({ hasText: "Series saved." }).waitFor({ timeout: 12_000 });
});

test("a series review's Save that the server stores and then answers nothing says that the change may not have been saved, empties the password, and does not blame another wall display", { timeout: 90_000 }, async (t) => {
  const server = serverSilentAfterPress(t, "/wall/events/edit");
  const { wall } = await seriesReview(t);
  // A press that the browser refuses, with the password field empty, holds nothing.
  await wall.getByRole("button", { name: "Save series and remove this change" }).click();
  await wall.waitForTimeout(1_500);
  assert.equal(await wall.getByText("Waiting for the server").isVisible(), false);
  assert.equal(await wall.getByRole("button", { name: "Cancel", exact: true }).getAttribute("aria-disabled"), null);
  await wall.getByLabel("Administrator password").fill(testAdministratorPassword);
  const withheld = server.fallSilentAtPress();
  await wall.getByRole("button", { name: "Save series and remove this change" }).click();
  assert.equal(await withheld, 303);
  // While the page waits it says so, keeps the focus, and takes neither button for another post.
  const held = await whileWaiting(wall, "Waiting for the server to answer.");
  const heldButton = { told: "true", border: "dashed" };
  assert.deepEqual(held.buttons, [{ name: "Save series and remove this change", ...heldButton }, { name: "Cancel", ...heldButton }]);
  assert.equal(held.focused, "Save series and remove this change");
  await pressInPage(wall, "Cancel");
  await wall.getByRole("status").filter({ hasText: "The change may not have been saved. Type the administrator password again to save." }).waitFor({ timeout: 20_000 });
  assert.equal(await wall.getByLabel("Administrator password").inputValue(), "");

  server.answerAgain();
  await wall.getByRole("status").filter({ hasText: "This series has changed since you opened this form." }).waitFor({ timeout: 20_000 });
  assert.equal(await wall.getByText("Another wall display").count(), 0);
  assert.deepEqual(server.posts, ["/wall/events/edit"]);
  assert.equal((await keptBy(wall)).includes(testAdministratorPassword), false);

  // Nor does the series form that Cancel leads to, which finds the series changed by that save.
  await wall.getByRole("button", { name: "Cancel", exact: true }).click();
  await wall.getByRole("heading", { name: "Edit entire series" }).waitFor();
  await wall.getByText("This series has changed since you opened this form. Review the current series before saving your changes.", { exact: true }).waitFor();
  assert.equal(await wall.getByText("Another wall display").count(), 0);
  assert.equal(await wall.getByLabel("Title").inputValue(), "Swim practice");
});

/** The confirmation that deletes the list Groceries, with the administrator password typed, once its first check is answered. */
async function listDeletion(t: TestContext) {
  const household = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(household.wall, household.origin + "/wall/lists");
  await wall.getByLabel("List name").fill("Groceries");
  await wall.getByRole("button", { name: "Create list" }).click();
  await wall.getByRole("heading", { name: "Groceries" }).waitFor();
  const listAddress = wall.url();
  await wall.waitForFunction(() => localStorage.getItem("openskyframe.disconnectedCalendar") !== null);
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  const checked = wall.waitForResponse((response) => new URL(response.url()).pathname === "/wall/lists/delete").then(() => firstCheck(wall));
  await wall.getByRole("link", { name: "Delete list" }).click();
  await wall.getByRole("button", { name: "Delete list" }).waitFor();
  await wall.getByLabel("Administrator password").fill(testAdministratorPassword);
  await (await checked).finished();
  return { ...household, wall, listAddress };
}

const mayNotBeSaved = "Disconnected \u00b7 Calendar read-only. The change may not have been saved.";

test("with the server stopped, Delete list with the password typed leads to the disconnected calendar, and once the server is back the list is still there and no deletion was sent", { timeout: 90_000 }, async (t) => {
  const { wall, stopServer, restartServer, listAddress } = await listDeletion(t);
  const posts = postsOf(wall);

  await stopServer();
  await wall.getByRole("button", { name: "Delete list" }).click();

  await wall.getByText(mayNotBeSaved, { exact: true }).waitFor({ timeout: 5_000 });
  assert.equal(await wall.getByText("Groceries").count(), 0);
  assert.equal(await wall.getByLabel("Administrator password").count(), 0);
  assert.deepEqual(posts, ["/wall/lists/delete"]);
  assert.equal((await keptBy(wall)).includes(testAdministratorPassword), false);

  // The one post is the press that found no server.
  posts.length = 0;
  await restartServer();
  await wall.waitForURL((url) => url.pathname === "/wall/calendar" && !url.searchParams.has("disconnected"), { timeout: 25_000 });
  const list = await replaceWithNewPage(wall, listAddress);
  await list.getByRole("heading", { name: "Groceries" }).waitFor();
  assert.deepEqual(posts, []);
  assert.equal((await keptBy(list)).includes(testAdministratorPassword), false);
});

test("a deletion that the server makes and then answers nothing leads to the disconnected calendar, which does not say that nothing was changed, and is not sent a second time", { timeout: 90_000 }, async (t) => {
  const server = serverSilentAfterPress(t, "/wall/lists/delete");
  const { wall, origin } = await listDeletion(t);

  const withheld = server.fallSilentAtPress();
  await wall.getByRole("button", { name: "Delete list" }).click();
  assert.equal(await withheld, 303);
  await wall.getByText(mayNotBeSaved, { exact: true }).waitFor({ timeout: 20_000 });

  server.answerAgain();
  await wall.waitForURL((url) => url.pathname === "/wall/calendar" && !url.searchParams.has("disconnected"), { timeout: 25_000 });
  const lists = await replaceWithNewPage(wall, origin + "/wall/lists");
  await lists.getByRole("button", { name: "Create list" }).waitFor();
  assert.equal(await lists.getByText("Groceries").count(), 0);
  assert.deepEqual(server.posts, ["/wall/lists/delete"]);
  assert.equal((await keptBy(lists)).includes(testAdministratorPassword), false);
});

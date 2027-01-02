// A save whose answer was lost (#456), in a real browser: what only Firefox proves is that the forms say so after a
// connection that dropped, a page that was left and a post that the browser sent itself. In a file apart from
// review-changed-event.test.ts, so that the group of the disconnected calendar stays well under its limit.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { BrowserContext, Page } from "playwright-core";
import { pairedEditingWall, replaceWithNewPage, serverSilentAfterPress, testAdministratorPassword } from "./support.ts";

const june = "/wall/calendar?month=2027-06";

/** Adds an event on June 9, 2027, from an open calendar, and opens the form that `edit` names about it. */
async function openFormAbout(wall: Page, title: string, edit: "Edit" | "Edit entire series" | "Make this repeat") {
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").fill(title);
  await wall.getByLabel("Start", { exact: true }).fill("2027-06-09T09:00");
  await wall.getByLabel("End", { exact: true }).fill("2027-06-09T10:00");
  if (edit === "Edit entire series") await wall.getByRole("combobox", { name: "Repeats", exact: true }).selectOption({ label: "Weekly" });
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  await openForm(wall, title, edit);
}

async function openForm(wall: Page, title: string, edit: "Edit" | "Edit entire series" | "Make this repeat") {
  await wall.getByRole("link", { name: title }).first().click();
  await wall.getByRole("link", { name: edit, exact: true }).click();
  await wall.getByLabel("Title").waitFor();
}

/**
 * The server is given the next save this wall display's browser sends and stores it, and the connection drops before the
 * browser hears so, or something in front of the server answers `answeredInstead`. Returns the status it was stored with,
 * once it was.
 */
async function loseNextAnswer(display: BrowserContext, answeredInstead?: number) {
  let stored: number | undefined;
  await display.route((url) => url.pathname === "/wall/events/edit", async (route) => {
    const request = route.request();
    if (request.method() !== "POST" || stored !== undefined) return route.continue();
    const answer = await display.request.post(request.url(), {
      headers: await request.allHeaders(), data: request.postData() ?? "", ignoreHTTPSErrors: true, maxRedirects: 0,
    });
    stored = answer.status();
    if (answeredInstead === undefined) await route.abort();
    else await route.fulfill({ status: answeredInstead, contentType: "text/html", body: "<h1>Bad gateway</h1>" });
  });
  return () => stored;
}

/**
 * Saves the series form, which the server stores and then answers nothing until the form says so. The service worker
 * sends this post (#472), where a route of the browser's context does not see it, so its answer is lost at the server.
 */
async function saveSeriesAndLoseAnswer(t: TestContext, wall: Page) {
  const server = serverSilentAfterPress(t, "/wall/events/edit");
  const withheld = server.fallSilentAtPress();
  await wall.getByRole("button", { name: "Save series" }).click();
  assert.equal(await withheld, 303);
  await wall.getByRole("status").filter({ hasText: "The change may not have been saved." }).waitFor({ timeout: 20_000 });
  server.answerAgain();
}

const saysAnotherDisplay = async (wall: Page) => (await wall.locator("body").innerText()).includes("Another wall display");

test("an event saved from the month view whose answer was lost does not say that another wall display changed it once the server answers again, nor after \"Review current event\", and a further press saves the draft (#456)", { timeout: 90_000 }, async (t) => {
  const { wall: paired, origin, display } = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(paired, origin + june);
  await openFormAbout(wall, "Dentist", "Edit");
  await wall.getByLabel("Title").fill("Dentist, moved");
  const storedWith = await loseNextAnswer(display);
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByText("Calendar connection lost. Saving is unavailable.").waitFor();
  assert.equal(storedWith(), 200);

  await wall.getByRole("button", { name: "Review current event" }).waitFor({ timeout: 25_000 });
  assert.equal(await saysAnotherDisplay(wall), false);
  await wall.getByText("This event has changed since you opened this form.", { exact: true }).waitFor();
  await wall.getByRole("button", { name: "Review current event" }).click();
  await wall.getByRole("alert").filter({ hasText: "This event has changed since you opened this form. Review the current event before saving your changes." }).waitFor();
  assert.equal(await saysAnotherDisplay(wall), false);
  await wall.locator("[data-reviewed-event]").getByText("Dentist, moved", { exact: true }).waitFor();
  assert.equal(await wall.getByLabel("Title").inputValue(), "Dentist, moved");

  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
});

test("a form that is opened again with the draft of a save whose answer was lost does not say that another wall display changed anything: an event's, which left the week view for the disconnected calendar, and an entire series', which the browser sends, nor does the page that answers its next save (#456)", { timeout: 120_000 }, async (t) => {
  const { wall: paired, origin, display } = await pairedEditingWall(t);
  const week = "/wall/calendar?view=week&date=2027-06-09";
  let wall = await replaceWithNewPage(paired, origin + week);
  await openFormAbout(wall, "Dentist", "Edit");
  await wall.getByLabel("Title").fill("Dentist, moved");
  const eventStoredWith = await loseNextAnswer(display);
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.waitForURL(/disconnected=1/);
  assert.equal(eventStoredWith(), 200);
  await wall.locator("[data-paired-calendar]").waitFor({ timeout: 25_000 });
  await openForm(wall, "Dentist, moved", "Edit");
  await wall.getByText("This event has changed since you opened this form.", { exact: true }).waitFor();
  assert.equal(await saysAnotherDisplay(wall), false);

  wall = await replaceWithNewPage(wall, origin + june);
  await openFormAbout(wall, "Piano lesson", "Edit entire series");
  await wall.getByLabel("Title").fill("Cello lesson");
  await wall.getByLabel("Administrator password").fill(testAdministratorPassword);
  await saveSeriesAndLoseAnswer(t, wall);
  await wall.goto(origin + june);
  await openForm(wall, "Cello lesson", "Edit entire series");
  await wall.getByText("This series has changed since you opened this form.", { exact: true }).waitFor();
  assert.equal(await saysAnotherDisplay(wall), false);

  await wall.getByRole("button", { name: "Review current series" }).click();
  await wall.getByRole("alert").filter({ hasText: "This series has changed since you opened this form. Review the current series before saving your changes." }).waitFor();
  assert.equal(await saysAnotherDisplay(wall), false);
  assert.equal(await wall.getByLabel("Title").inputValue(), "Cello lesson");
});

test("a save answered 502 after it was stored does not read as refused, and neither the edit form nor the form that makes the event repeat then says that another wall display changed it (#456)", { timeout: 120_000 }, async (t) => {
  const { wall: paired, origin, display } = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(paired, origin + june);
  await openFormAbout(wall, "Dentist", "Edit");
  await wall.getByLabel("Title").fill("Dentist, moved");
  const eventStoredWith = await loseNextAnswer(display, 502);
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByText("The calendar server is unavailable. Saving is paused.", { exact: true }).waitFor();
  assert.equal(eventStoredWith(), 200);
  assert.equal(await wall.getByText("did not accept").count(), 0);
  await wall.getByRole("button", { name: "Review current event" }).waitFor({ timeout: 25_000 });
  await wall.getByText("This event has changed since you opened this form.", { exact: true }).waitFor();
  assert.equal(await saysAnotherDisplay(wall), false);
  await wall.getByRole("link", { name: "Cancel" }).click();
  await wall.locator("[data-paired-calendar]").waitFor();

  await openForm(wall, "Dentist, moved", "Make this repeat");
  await wall.getByRole("combobox", { name: "Repeats", exact: true }).selectOption({ label: "Weekly" });
  await wall.getByLabel("Administrator password").fill(testAdministratorPassword);
  await saveSeriesAndLoseAnswer(t, wall);
  await wall.goto(origin + june);
  await openForm(wall, "Dentist, moved", "Edit entire series");
  await wall.getByText("This series has changed since you opened this form.", { exact: true }).waitFor();
  await wall.getByRole("button", { name: "Review current series" }).click();
  await wall.getByRole("alert").filter({ hasText: "This series has changed since you opened this form. Review the current series before saving your changes." }).waitFor();
  assert.equal(await saysAnotherDisplay(wall), false);
});

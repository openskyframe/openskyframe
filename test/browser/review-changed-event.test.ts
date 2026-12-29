// Asking for the current event without sending the change (#105), in a real browser: what only Firefox proves is that
// the press sends a GET that asks for JSON and no post, and that the current-event panel is filled from its reply.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BrowserContext, Page, Request } from "playwright-core";
import { assertAuditedInEveryAppearance } from "./accessibility-audit.ts";
import { pairedEditingWall, replaceWithNewPage, testAdministratorPassword } from "./support.ts";

const june = "/wall/calendar?month=2027-06";

function dayCell(page: Page, date: string) {
  return page.getByRole("cell").filter({ has: page.locator(`time.day-number[datetime="${date}"]`) });
}

test("pressing \"Review current event\" after a second wall display changed the event shows the current event from one GET that asks for JSON, posts nothing, and leaves the event stored as the second wall display saved it", { timeout: 120_000 }, async (t) => {
  const { wall: paired, origin, pairAnotherWall } = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(paired, origin + june);
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").fill("Dentist");
  await wall.getByLabel("Start", { exact: true }).fill("2027-06-05T09:00");
  await wall.getByLabel("End", { exact: true }).fill("2027-06-05T10:00");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  await dayCell(wall, "2027-06-05").getByRole("link", { name: "Dentist" }).click();
  await wall.getByRole("link", { name: "Edit", exact: true }).click();
  await wall.getByRole("heading", { name: "Edit event" }).waitFor();
  const button = wall.locator("form[data-event-mutation] button[type=submit]");
  const title = wall.getByLabel("Title");
  const panel = wall.locator("[data-reviewed-event]");
  await title.fill("Dentist, moved");
  await wall.getByLabel("Notes").fill("Bring the referral");
  const heldRevision = await wall.locator("input[name=revision]").inputValue();

  // A second wall display gives the event a location.
  const other = await replaceWithNewPage(await pairAnotherWall(), origin + june);
  await dayCell(other, "2027-06-05").getByRole("link", { name: "Dentist" }).click();
  await other.getByRole("link", { name: "Edit", exact: true }).click();
  await other.getByLabel("Location").fill("Main Street");
  await other.getByRole("button", { name: "Save event" }).click();
  await other.getByRole("status").filter({ hasText: "Event saved." }).waitFor();

  // The first display's next snapshot reply says so, and its button offers "Review current event".
  await wall.getByText("Another wall display changed this event.", { exact: true }).waitFor({ timeout: 25_000 });
  await wall.getByRole("button", { name: "Review current event" }).waitFor();
  assert.equal(await panel.isVisible(), false);

  // Everything the first display sends from the press on.
  const sent: Request[] = [];
  wall.on("request", (request) => sent.push(request));
  const answered = wall.waitForResponse((response) => new URL(response.url()).pathname === "/wall/events/edit");
  await button.click();
  const reply = await answered;
  assert.equal(reply.request().method(), "GET");
  assert.equal(reply.request().headers().accept, "application/json");
  assert.equal(reply.status(), 409);
  assert.match(reply.headers()["content-type"], /^application\/json\b/);
  const currentEvent = await reply.json();
  const message = "Another wall display changed this event. Review the current event before saving your changes.";
  assert.deepEqual(Object.keys(currentEvent), ["outcome", "message", "messageAfterLostAnswer", "currentEventHtml", "revision"]);
  assert.equal(currentEvent.outcome, "stale");
  assert.equal(currentEvent.message, message);
  assert.notEqual(currentEvent.revision, heldRevision);

  // The current event is shown beside the draft, filled from the current-event reply, with the message, and the button
  // reads "Save event" again.
  await wall.getByRole("alert").filter({ hasText: message }).waitFor();
  await panel.getByRole("heading", { name: "Current event" }).waitFor();
  await panel.getByText("Dentist", { exact: true }).waitFor();
  await panel.getByText("Location: Main Street", { exact: true }).waitFor();
  assert.equal(await panel.evaluate((element, html) => {
    const reviewed = document.createElement("div");
    reviewed.innerHTML = html;
    return element.innerHTML === reviewed.innerHTML;
  }, currentEvent.currentEventHtml), true, "The panel does not hold the reply's current event");
  await wall.getByRole("button", { name: "Save event" }).waitFor();
  // A state the walk of every page does not reach: the edit form with the current event beside the draft.
  await assertAuditedInEveryAppearance(wall, "edit form with the current event");
  assert.equal(await title.isVisible(), true);
  assert.equal(await title.inputValue(), "Dentist, moved");
  assert.equal(await wall.getByLabel("Notes").inputValue(), "Bring the referral");
  assert.equal(await wall.getByLabel("Location").inputValue(), "");
  assert.equal(await wall.locator("input[name=revision]").inputValue(), currentEvent.revision);

  // The press sent that one request to the form's address, and the first display posted nothing.
  assert.deepEqual(sent.filter((request) => request.method() !== "GET").map((request) => request.method() + " " + request.url()), []);
  assert.equal(sent.filter((request) => new URL(request.url()).pathname === "/wall/events/edit").length, 1);

  // The event is still stored as the second wall display saved it: its title, its location, no notes, and the
  // revision that save gave it.
  const stored = await replaceWithNewPage(other, origin + june);
  assert.equal(await stored.getByRole("link", { name: "Dentist, moved" }).count(), 0);
  await dayCell(stored, "2027-06-05").getByRole("link", { name: /^Dentist, / }).click();
  await stored.getByRole("heading", { name: "Dentist", exact: true }).waitFor();
  await stored.getByText("Location: Main Street", { exact: true }).waitFor();
  assert.equal(await stored.getByText("Bring the referral").count(), 0);
  assert.equal(await stored.locator("[data-revision]").getAttribute("data-revision"), currentEvent.revision);
});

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
  const seriesStoredWith = await loseNextAnswer(display);
  await wall.getByRole("button", { name: "Save series" }).click();
  // The browser has no page to show, or the disconnected calendar in its place.
  for (let waited = 0; seriesStoredWith() === undefined && waited < 50; waited++) await wall.waitForTimeout(100);
  assert.equal(seriesStoredWith(), 303);
  await wall.waitForTimeout(500);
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
  const seriesStoredWith = await loseNextAnswer(display);
  await wall.getByRole("button", { name: "Save series" }).click();
  for (let waited = 0; seriesStoredWith() === undefined && waited < 50; waited++) await wall.waitForTimeout(100);
  assert.equal(seriesStoredWith(), 303);
  await wall.waitForTimeout(500);
  await wall.goto(origin + june);
  await openForm(wall, "Dentist, moved", "Edit entire series");
  await wall.getByText("This series has changed since you opened this form.", { exact: true }).waitFor();
  await wall.getByRole("button", { name: "Review current series" }).click();
  await wall.getByRole("alert").filter({ hasText: "This series has changed since you opened this form. Review the current series before saving your changes." }).waitFor();
  assert.equal(await saysAnotherDisplay(wall), false);
});

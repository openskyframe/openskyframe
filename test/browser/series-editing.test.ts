import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { Server } from "node:https";
import { test } from "node:test";
import type { Locator, Page } from "playwright-core";
import { pairedEditingWall, replaceWithNewPage, testAdministratorPassword } from "./support.ts";

const june = "/wall/calendar?month=2027-06";
const wrongPassword = "harbour kettle violin moss";

function dayCell(wall: Page, date: string) {
  return wall.getByRole("cell").filter({ has: wall.locator(`time.day-number[datetime="${date}"]`) });
}

test("a wall display edits an entire series and then deletes it using only the keyboard, with the administrator password: a wrong password keeps the draft and empties the password field, the review of a cancelled occurrence asks for the password again, its Cancel returns to the series form with the draft kept, and the display is not signed in", { timeout: 150_000 }, async (t) => {
  const { wall: paired, origin, display } = await pairedEditingWall(t);
  // The series, added from a new page that replaces the live month view (see replaceWithNewPage): a swim lesson
  // from 4:00 PM to 5:00 PM on each of June 8, 9, 10 and 11, 2027. The lesson of June 10 is then cancelled.
  const adding = await replaceWithNewPage(paired, origin + june);
  await adding.getByRole("link", { name: "Add event" }).click();
  await adding.getByLabel("Title").fill("Swim lesson");
  await adding.getByLabel("Start", { exact: true }).fill("2027-06-08T16:00");
  await adding.getByLabel("End", { exact: true }).fill("2027-06-08T17:00");
  await adding.getByRole("combobox", { name: "Repeats", exact: true }).selectOption({ label: "Daily" });
  await adding.getByRole("combobox", { name: "Ends", exact: true }).selectOption({ label: "After a number of occurrences" });
  await adding.getByLabel("Number of occurrences", { exact: true }).fill("4");
  await adding.getByRole("button", { name: "Save event" }).click();
  await adding.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  await dayCell(adding, "2027-06-10").getByRole("link", { name: "Swim lesson" }).click();
  await adding.getByRole("link", { name: "Delete this occurrence", exact: true }).click();
  await adding.getByRole("button", { name: "Delete occurrence" }).click();
  await adding.getByRole("status").filter({ hasText: "Occurrence cancelled." }).waitFor();
  const wall = await replaceWithNewPage(adding, origin + june);
  const cookiesBefore = (await display.cookies()).map(({ name }) => name).sort();
  const posts: { navigation: boolean; accept: string; body: URLSearchParams }[] = [];
  wall.on("request", (request) => {
    if (request.method() !== "POST") return;
    posts.push({ navigation: request.isNavigationRequest(), accept: request.headers().accept ?? "", body: new URLSearchParams(request.postData() ?? "") });
  });
  // What the server receives. Playwright does not report a post that the service worker passes on and the server answers
  // with a redirect, as it does the save of the series (#472).
  const received: (string | undefined)[] = [];
  const { emit } = Server.prototype;
  t.mock.method(Server.prototype, "emit", function (this: Server, event: string, ...given: unknown[]) {
    const { method, headers } = event === "request" ? given[0] as IncomingMessage : { headers: {} as IncomingMessage["headers"] };
    if (method === "POST") received.push(headers.accept);
    return Reflect.apply(emit, this, [event, ...given]);
  });
  // On every page this wall display opens from here on, the test is told each time a script reads a whole form,
  // which is how the wall script reads the fields of a change it sends itself, and would read a password among them.
  const wholeFormReads: string[] = [];
  wall.on("console", (message) => {
    if (message.text().startsWith("whole form read")) wholeFormReads.push(message.text());
  });
  await wall.addInitScript(() => {
    const BrowserFormData = window.FormData;
    window.FormData = class extends BrowserFormData {
      constructor(...read: ConstructorParameters<typeof FormData>) {
        super(...read);
        console.info("whole form read at " + location.pathname + location.search);
      }
    };
  });

  // Every step below moves focus with Tab and acts with key presses. No pointer or scripted focus is used.
  // Tab, or Shift+Tab to a control before the one with focus, such as a field above the password field that a page
  // answered with a wrong password puts focus in.
  async function tabTo(target: Locator) {
    await target.waitFor();
    const before = await target.evaluate((element) => !!document.activeElement && document.activeElement !== document.body
      && !!(element.compareDocumentPosition(document.activeElement) & Node.DOCUMENT_POSITION_FOLLOWING));
    if (await target.evaluate((element) => element === document.activeElement)) return;
    for (let presses = 0; presses < 80; presses++) {
      await wall.keyboard.press(before ? "Shift+Tab" : "Tab");
      if (await target.evaluate((element) => element === document.activeElement)) return;
    }
    assert.fail(`Tab did not reach ${target}`);
  }
  async function activate(target: Locator) {
    await tabTo(target);
    await wall.keyboard.press("Enter");
  }
  async function retype(target: Locator, text: string) {
    await tabTo(target);
    await wall.keyboard.press("Control+A");
    await wall.keyboard.type(text);
  }
  const lessons = wall.getByRole("link", { name: "Swim lesson" });
  const practices = wall.getByRole("link", { name: "Swim practice" });
  const title = wall.getByLabel("Title");
  const passwordField = wall.getByLabel("Administrator password");
  const alert = wall.getByRole("alert");
  const wrongPasswordMessage = alert.filter({ hasText: "The administrator password is incorrect. Nothing was changed." });
  /**
   * Presses the button with a wrong password typed: the page the server answers with carries the wrong-password
   * message, and still shows it once the wall script has acted on that page's first snapshot reply (#92).
   */
  async function wrongPasswordMessageStays(button: Locator) {
    let refused = false;
    const firstSnapshotReply = wall.waitForResponse((response) => {
      if (response.request().method() === "POST") refused = true;
      return refused && new URL(response.url()).pathname === "/wall/snapshot";
    });
    await activate(button);
    await wrongPasswordMessage.waitFor();
    await (await firstSnapshotReply).finished();
    // The script shows the form's state a few turns after the reply arrives, and nothing on the page marks that
    // moment when the form may still be sent: the message is looked for again once those turns have passed.
    await wall.waitForTimeout(1_000);
    assert.equal(await wrongPasswordMessage.count(), 1, "the wrong-password message after the first snapshot reply");
  }
  /**
   * Waits for the series review as the wall script shows it. The page is served with its form hidden, which holds the
   * list, and its heading outside that form: the script reveals the form only once it has started on the page, so the
   * heading alone can be found while the list is still hidden, as on a slow runner.
   */
  async function reviewShown() {
    await wall.getByRole("heading", { name: "Review occurrences this edit removes" }).waitFor();
    await wall.getByRole("button", { name: "Save series and remove this change" }).waitFor();
  }
  await lessons.first().waitFor();
  assert.equal(await lessons.count(), 3);

  // The series form, reached from the occurrence of June 8.
  await activate(dayCell(wall, "2027-06-08").getByRole("link", { name: "Swim lesson" }));
  await activate(wall.getByRole("link", { name: "Edit entire series", exact: true }));
  await wall.getByRole("heading", { name: "Edit entire series" }).waitFor();
  assert.equal(new URL(wall.url()).searchParams.get("scope"), "series");
  await wall.getByText("This changes every occurrence of the series, including past ones.", { exact: false }).waitFor();
  assert.equal(await passwordField.getAttribute("type"), "password");
  assert.equal(await passwordField.getAttribute("autocomplete"), "new-password");
  assert.equal(await passwordField.inputValue(), "");
  assert.equal(await wall.getByRole("combobox", { name: "Repeats", exact: true }).inputValue(), "daily");

  // A wrong password: nothing is saved, the draft is kept as typed, and the password field is empty again.
  await retype(title, "Swim practice");
  await retype(wall.getByLabel("Location"), "City pool");
  await tabTo(passwordField);
  await wall.keyboard.type(wrongPassword);
  await wrongPasswordMessageStays(wall.getByRole("button", { name: "Save series" }));
  await wall.getByRole("heading", { name: "Edit entire series" }).waitFor();
  // The page puts focus in the password field it refused, which its error describes.
  await wall.waitForFunction(() => document.activeElement?.getAttribute("name") === "password");
  assert.equal(await passwordField.getAttribute("aria-invalid"), "true");
  assert.equal(await title.inputValue(), "Swim practice");
  assert.equal(await wall.getByLabel("Location").inputValue(), "City pool");
  assert.equal(await passwordField.inputValue(), "");
  // The browser sent the form itself, as a page navigation.
  assert.equal(posts.length, 1);
  assert.equal(posts[0].navigation, true);
  assert.notEqual(posts[0].accept, "application/json");
  assert.equal(posts[0].body.get("scope"), "series");
  assert.equal(posts[0].body.get("password"), wrongPassword);

  // The correct password, and a series of two occurrences: the cancelled lesson of June 10 is no longer part of it.
  await retype(wall.getByLabel("Number of occurrences", { exact: true }), "2");
  await tabTo(passwordField);
  await wall.keyboard.type(testAdministratorPassword);
  await activate(wall.getByRole("button", { name: "Save series" }));
  await reviewShown();
  await wall.getByRole("listitem").filter({ hasText: "Thursday, June 10, 2027: this date is no longer part of the series. It was cancelled." }).waitFor();
  assert.equal(await wall.getByRole("listitem").count(), 1);
  assert.equal(await passwordField.inputValue(), "");
  assert.equal((await wall.content()).includes(testAdministratorPassword), false);
  // Cancel on the review, with a password already typed there: the series form again, holding the draft, and the
  // password went nowhere. Saving from it leads to the review again.
  await tabTo(passwordField);
  await wall.keyboard.type(wrongPassword);
  await activate(wall.getByRole("button", { name: "Cancel", exact: true }));
  await wall.getByRole("heading", { name: "Edit entire series" }).waitFor();
  assert.equal(await title.inputValue(), "Swim practice");
  assert.equal(await wall.getByLabel("Location").inputValue(), "City pool");
  assert.equal(await wall.getByLabel("Number of occurrences", { exact: true }).inputValue(), "2");
  assert.equal(await passwordField.inputValue(), "");
  assert.equal(await alert.count(), 0);
  assert.equal(posts.length, 3);
  assert.equal(posts[2].navigation, true);
  assert.equal(posts[2].body.get("back"), "form");
  assert.equal(posts[2].body.has("password"), false);
  assert.equal(posts[2].body.get("title"), "Swim practice");
  await tabTo(passwordField);
  await wall.keyboard.type(testAdministratorPassword);
  await activate(wall.getByRole("button", { name: "Save series" }));
  await reviewShown();
  assert.equal(await wall.getByRole("listitem").count(), 1);
  assert.equal(await passwordField.inputValue(), "");
  // A wrong password on the review page: the review is shown again, with its list.
  await tabTo(passwordField);
  await wall.keyboard.type(wrongPassword);
  await wrongPasswordMessageStays(wall.getByRole("button", { name: "Save series and remove this change" }));
  await reviewShown();
  assert.equal(await wall.getByRole("listitem").count(), 1);
  assert.equal(await passwordField.inputValue(), "");
  await tabTo(passwordField);
  await wall.keyboard.type(testAdministratorPassword);
  await activate(wall.getByRole("button", { name: "Save series and remove this change" }));
  await wall.getByRole("status").filter({ hasText: "Series saved." }).waitFor();
  await practices.first().waitFor();
  assert.equal(await practices.count(), 2);
  assert.equal(await lessons.count(), 0);
  for (const date of ["2027-06-08", "2027-06-09"]) assert.equal(await dayCell(wall, date).getByRole("link", { name: "Swim practice" }).count(), 1, date);

  // The series deletion confirmation, reached from the occurrence of June 9.
  await activate(dayCell(wall, "2027-06-09").getByRole("link", { name: "Swim practice" }));
  await activate(wall.getByRole("link", { name: "Delete entire series", exact: true }));
  await wall.getByRole("heading", { name: "Delete entire series" }).waitFor();
  await wall.getByRole("heading", { name: "Swim practice" }).waitFor();
  await wall.getByText("This removes every occurrence of the series, including past occurrences and occurrences that were changed.", { exact: true }).waitFor();
  assert.equal(await passwordField.inputValue(), "");
  await tabTo(passwordField);
  await wall.keyboard.type(wrongPassword);
  await wrongPasswordMessageStays(wall.getByRole("button", { name: "Delete series" }));
  await wall.getByRole("heading", { name: "Delete entire series" }).waitFor();
  assert.equal(await passwordField.inputValue(), "");
  await tabTo(passwordField);
  await wall.keyboard.type(testAdministratorPassword);
  await activate(wall.getByRole("button", { name: "Delete series" }));
  await wall.getByRole("status").filter({ hasText: "Series deleted." }).waitFor();
  assert.equal(await practices.count(), 0);
  assert.equal(await lessons.count(), 0);

  // Every post was the browser's own, and what the display keeps holds no password and no administrator session.
  assert.equal(received.length, 8);
  // The worker passes a post on with what the browser accepts in answer, which is a page; a script asks for anything or for JSON.
  for (const accept of received) assert.match(accept ?? "", /^text\/html/);
  for (const post of posts) assert.equal(post.navigation, true);
  // No script read a whole form on the series form, the review or the series deletion confirmation, through their
  // snapshot requests and their eight posts: the password fields were never read.
  assert.deepEqual(wholeFormReads, []);
  const kept = await wall.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  for (const typed of [testAdministratorPassword, wrongPassword]) assert.equal(kept.includes(typed), false);
  assert.deepEqual((await display.cookies()).map(({ name }) => name).sort(), cookiesBefore);
});

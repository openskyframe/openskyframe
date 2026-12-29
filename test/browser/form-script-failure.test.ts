// An event form whose wall script does not get as far as showing it (#417), in Firefox: the form is there all the same,
// and what it sends is the browser's own post.
import assert from "node:assert/strict";
import { ServerResponse } from "node:http";
import { test, type TestContext } from "node:test";
import type { Page } from "playwright-core";
import { assertAuditedInEveryAppearance } from "./accessibility-audit.ts";
import { pairedEditingWall, replaceWithNewPage, testAdministratorPassword } from "./support.ts";

const june = "/wall/calendar?month=2027-06";
const wrongPassword = "harbour kettle violin moss";
const snapshotKey = "openskyframe.disconnectedCalendar";

const dayCell = (wall: Page, date: string) =>
  wall.getByRole("cell").filter({ has: wall.locator(`time.day-number[datetime="${date}"]`) });
const passwordField = (wall: Page) => wall.getByLabel("Administrator password");
const saveReviewed = (wall: Page) => wall.getByRole("button", { name: "Save series and remove this change" });

/** A wall display with a swim lesson on each of June 8 to 11, 2027, the one of June 10 cancelled, and its month view. */
async function wallWithCancelledLesson(t: TestContext) {
  const { wall: paired, origin, display } = await pairedEditingWall(t);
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
  return { origin, display, wall: await replaceWithNewPage(adding, origin + june) };
}

/** From the month view: edits the series down to two occurrences and saves it, which the series review answers. */
async function sendEditToReview(wall: Page) {
  await dayCell(wall, "2027-06-08").getByRole("link", { name: "Swim lesson" }).click();
  await wall.getByRole("link", { name: "Edit entire series", exact: true }).click();
  await wall.getByLabel("Location").fill("City pool");
  await wall.getByLabel("Number of occurrences", { exact: true }).fill("2");
  await passwordField(wall).fill(testAdministratorPassword);
  // Not waited for: a test may hold the page that answers.
  await wall.getByRole("button", { name: "Save series" }).click({ noWaitAfter: true });
  await wall.getByRole("heading", { name: "Review occurrences this edit removes" }).waitFor();
}

async function assertReviewShown(wall: Page, what: string) {
  // Well under the time a display would be looked at and taken for broken.
  const soon = { timeout: 5_000 };
  await saveReviewed(wall).waitFor(soon);
  assert.equal(await wall.getByRole("listitem").filter({ hasText: "Thursday, June 10, 2027" }).isVisible(), true, `${what}: the list`);
  assert.equal(await passwordField(wall).isVisible(), true, `${what}: the password field`);
  assert.equal(await wall.getByRole("button", { name: "Cancel", exact: true }).isVisible(), true, `${what}: Cancel`);
}

async function cancelReturnsToDraft(wall: Page, what: string) {
  await wall.getByRole("button", { name: "Cancel", exact: true }).click();
  await wall.getByRole("heading", { name: "Edit entire series" }).waitFor();
  await wall.getByRole("button", { name: "Save series", exact: true }).waitFor();
  assert.equal(await wall.getByLabel("Location").inputValue(), "City pool", what);
  assert.equal(await wall.getByLabel("Number of occurrences", { exact: true }).inputValue(), "2", what);
  assert.equal(await passwordField(wall).inputValue(), "", what);
}

async function openSeriesDeletion(wall: Page, date: string) {
  await dayCell(wall, date).getByRole("link", { name: "Swim lesson" }).click();
  await wall.getByRole("link", { name: "Delete entire series", exact: true }).click();
  await wall.getByRole("heading", { name: "Delete entire series" }).waitFor();
}

/** Every snapshot request and every post the page sends from now on. */
function requestsOf(wall: Page) {
  const sent: string[] = [];
  wall.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" || path === "/wall/snapshot") sent.push(request.method() + " " + path);
  });
  return sent;
}

/**
 * Has every answer to a posted event form, or to a request for one, stop where `stopAt` is found in it: for good, with
 * the connection closed, or until the function returned is called.
 */
function stopAnswers(t: TestContext, stopAt: string, then: "close" | "hold", method: "POST" | "GET" = "POST") {
  type Write = (chunk: Uint8Array | string, ...rest: unknown[]) => boolean;
  const own = ServerResponse.prototype.write as Write;
  let released = (): void => undefined;
  const release = new Promise<void>((resolve) => { released = resolve; });
  let stopped = 0;
  t.after(() => { ServerResponse.prototype.write = own as typeof ServerResponse.prototype.write; });
  ServerResponse.prototype.write = function (this: ServerResponse, chunk: Uint8Array | string, ...rest: unknown[]) {
    const text = Buffer.from(chunk as Uint8Array).toString("utf8");
    const at = this.req.method === method && this.req.url?.startsWith("/wall/events") ? text.indexOf(stopAt) : -1;
    if (at === -1) return own.call(this, chunk, ...rest);
    stopped += 1;
    const before = text.slice(0, at + stopAt.length);
    if (then === "close") {
      own.call(this, before, () => { this.socket?.end(); });
      return false;
    }
    own.call(this, before);
    // The server ends the reply once it has handed over all of it, which it has now.
    const { end } = this;
    this.end = (() => {
      void release.then(() => Reflect.apply(end, this, []));
      return this;
    }) as typeof this.end;
    void release.then(() => own.call(this, text.slice(before.length), ...rest));
    return false;
  } as typeof ServerResponse.prototype.write;
  return {
    stopped: () => stopped,
    release: () => released(),
    restore() { ServerResponse.prototype.write = own as typeof ServerResponse.prototype.write; },
  };
}

test("the series review and the series deletion confirmation show their form and lead back when the wall script's address answers with an error, and when the script throws before it shows the form, and what they send is answered", { timeout: 150_000 }, async (t) => {
  const { wall, display, origin } = await wallWithCancelledLesson(t);
  await display.route("**/wall/client.js", (route) => route.fulfill({ status: 500, body: "" }));
  await sendEditToReview(wall);
  await assertReviewShown(wall, "script refused");
  await cancelReturnsToDraft(wall, "script refused");
  await wall.getByRole("link", { name: "Cancel", exact: true }).click();
  await wall.goto("about:blank");
  const deleting = await replaceWithNewPage(wall, origin + june);
  await openSeriesDeletion(deleting, "2027-06-08");
  await deleting.getByRole("button", { name: "Delete series" }).waitFor({ timeout: 5_000 });
  assert.equal(await deleting.getByRole("link", { name: "Cancel", exact: true }).isVisible(), true);
  // The page of an event form carries the script itself and does not ask for this address.
  assert.equal(await deleting.evaluate(async () => (await fetch("/wall/client.js")).status), 500);
  await display.unroute("**/wall/client.js");

  // From here on the script throws on every page of an event form, before it has begun to clear the snapshot.
  const throwing = await replaceWithNewPage(deleting);
  const errors: string[] = [];
  throwing.on("pageerror", (error) => errors.push(error.message));
  await throwing.addInitScript(() => {
    if (!/^\/wall\/events\/(?:edit|delete)$/.test(location.pathname)) return;
    Object.defineProperty(navigator, "serviceWorker", { get() { throw new Error("made to throw"); } });
  });
  await throwing.goto(origin + june);
  await sendEditToReview(throwing);
  await assertReviewShown(throwing, "script throws");
  assert.ok(errors.length > 0 && errors.every((message) => message.includes("made to throw")), errors.join("; "));
  const sent = requestsOf(throwing);
  await throwing.waitForTimeout(1_500);
  assert.deepEqual(sent, [], "the fallback sends nothing");
  await cancelReturnsToDraft(throwing, "script throws");
  assert.deepEqual(sent, ["POST /wall/events/edit"]);

  // Save, first with a wrong password.
  await passwordField(throwing).fill(testAdministratorPassword);
  await throwing.getByRole("button", { name: "Save series", exact: true }).click();
  await assertReviewShown(throwing, "script throws, sent again");
  await passwordField(throwing).fill(wrongPassword);
  await saveReviewed(throwing).click();
  await throwing.getByRole("alert").filter({ hasText: /password/i }).waitFor();
  await assertReviewShown(throwing, "script throws, wrong password");
  await passwordField(throwing).fill(testAdministratorPassword);
  await saveReviewed(throwing).click();
  await throwing.getByRole("status").filter({ hasText: "Series saved." }).waitFor();

  // The deletion: left with Cancel and come back to with the browser's own Back, and then confirmed.
  await openSeriesDeletion(throwing, "2027-06-09");
  const confirm = throwing.getByRole("button", { name: "Delete series" });
  await confirm.waitFor({ timeout: 5_000 });
  await throwing.getByRole("link", { name: "Cancel", exact: true }).click();
  await throwing.getByRole("link", { name: "Delete entire series", exact: true }).waitFor();
  await throwing.goBack();
  await confirm.waitFor({ timeout: 5_000 });
  await passwordField(throwing).fill(testAdministratorPassword);
  await confirm.click();
  await throwing.getByRole("status").filter({ hasText: "Series deleted." }).waitFor();
  assert.equal(await throwing.getByRole("link", { name: "Swim lesson" }).count(), 0);
});

test("a series review that arrives only in part shows its form when all of the form is there, and otherwise the way back to the calendar", { timeout: 120_000 }, async (t) => {
  const { wall } = await wallWithCancelledLesson(t);
  const inScript = stopAnswers(t, "function startWallPage(", "close");
  await sendEditToReview(wall);
  await assertReviewShown(wall, "cut in the script");
  assert.equal(inScript.stopped(), 1);
  inScript.restore();
  await cancelReturnsToDraft(wall, "cut in the script");

  const inForm = stopAnswers(t, 'name="password"', "close");
  await passwordField(wall).fill(testAdministratorPassword);
  await wall.getByRole("button", { name: "Save series", exact: true }).click({ noWaitAfter: true });
  await wall.getByRole("status").filter({ hasText: "This page did not load completely." }).waitFor({ timeout: 5_000 });
  assert.equal(inForm.stopped(), 1);
  assert.equal(await wall.locator("form[data-event-mutation]").isVisible(), false);
  inForm.restore();
  await assertAuditedInEveryAppearance(wall, "an event form that arrived only in part");
  await wall.getByRole("link", { name: "Return to the calendar", exact: true }).click();
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();
});

test("a form whose script arrives late, or waits for its turn to clear the snapshot, is shown only once the snapshot is cleared", { timeout: 120_000 }, async (t) => {
  const { wall, display, origin } = await wallWithCancelledLesson(t);
  const other = await display.newPage();
  await other.goto(origin + "/styles.css");
  /** Marks the display disconnected, and holds the lock under which a page clears what that left. */
  const holdSnapshot = () => other.evaluate((key) => new Promise<void>((held) => {
    void navigator.locks.request(key, () => {
      localStorage.setItem(key + ".disconnected", String(Date.now()));
      held();
      return new Promise<void>((release) => { Object.assign(globalThis, { release }); });
    });
  }), snapshotKey);
  const isMarked = () => other.evaluate((key) => localStorage.getItem(key + ".disconnected") !== null, snapshotKey);
  const form = wall.locator("form[data-event-mutation]");

  const late = stopAnswers(t, "function startWallPage(", "hold");
  await sendEditToReview(wall);
  await holdSnapshot();
  await wall.waitForTimeout(3_000);
  assert.equal(await form.isVisible(), false, "while the script is still arriving");
  late.release();
  await wall.waitForFunction(() => document.readyState === "complete");
  await wall.waitForTimeout(500);
  assert.equal(await form.isVisible(), false, "while the script waits to clear the snapshot");
  assert.equal(await isMarked(), true);
  const sent = requestsOf(wall);
  await other.evaluate(() => (globalThis as unknown as { release(): void }).release());
  await saveReviewed(wall).waitFor();
  assert.equal(await isMarked(), false);
  assert.ok(sent.every((request) => request === "GET /wall/snapshot"), sent.join("; "));
});

test("a draft that was given back to a form whose script then threw is gone once the browser has saved it, from the add form and from the edit form, and once Cancel is pressed", { timeout: 120_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(paired);
  await wall.addInitScript(() => {
    if (!location.pathname.startsWith("/wall/events") || localStorage.getItem("test.throws") === null) return;
    Object.defineProperty(navigator, "serviceWorker", { get() { throw new Error("made to throw"); } });
  });
  const scriptThrows = (throws: boolean) => wall.evaluate((on) => {
    if (on) localStorage.setItem("test.throws", "");
    else localStorage.removeItem("test.throws");
  }, throws);
  const restored = wall.getByRole("status").filter({ hasText: "What you typed before is back" });
  const saved = wall.getByRole("status").filter({ hasText: "Event saved." });
  const [title, place, save] = [wall.getByLabel("Title"), wall.getByLabel("Location"), wall.getByRole("button", { name: "Save event" })];
  const openAdd = async () => { await wall.getByRole("link", { name: "Add event" }).click(); await title.waitFor(); };
  const openEdit = async () => {
    await wall.getByRole("link", { name: "Dentist" }).click();
    await wall.getByRole("link", { name: "Edit", exact: true }).click();
    await title.waitFor();
  };
  await wall.goto(origin + june);
  for (const [name, open, field, typed, empty] of [["add form", openAdd, title, "Dentist", ""], ["edit form", openEdit, place, "Clinic", "Clinic"]] as const) {
    await open();
    await field.fill(typed);
    if (name === "add form") await wall.getByLabel("Start", { exact: true }).fill("2027-06-09T09:00");
    if (name === "add form") await wall.getByLabel("End", { exact: true }).fill("2027-06-09T10:00");
    await wall.keyboard.press("Escape");
    await wall.locator("[data-paired-calendar]").waitFor();
    await scriptThrows(true);
    await open();
    await restored.waitFor();
    assert.equal(await field.inputValue(), typed, name);
    if (name === "edit form") {
      // The page says that Cancel discards the draft, which it does without the script too.
      await wall.getByRole("link", { name: "Cancel", exact: true }).click();
      await wall.getByRole("link", { name: "Edit", exact: true }).click();
      await title.waitFor();
      assert.equal(await restored.count(), 0, "discarded by Cancel");
      assert.equal(await field.inputValue(), "");
      await field.fill(typed);
    }
    await save.click();
    await saved.waitFor();
    await scriptThrows(false);
    await open();
    assert.equal(await restored.count(), 0, `${name}: nothing is given back`);
    assert.equal(await field.inputValue(), empty, name);
    await title.fill(name === "add form" ? "Swim lesson" : "Dentist, checked");
    await save.click();
    await saved.waitFor();
  }
  await wall.getByRole("link", { name: "Dentist, checked" }).waitFor();
});

// Firefox ends a page that is still arriving as it begins to leave it, and says then that it has read it to its end (#498).
test("an event form's page that is left while it is still arriving, by a link, by a form that is sent or by loading it again, shows neither the form nor that it did not load completely", { timeout: 150_000 }, async (t) => {
  const { wall: paired, origin, display } = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(paired);
  // Each page of an event form notes what it shows of itself, and when it is gone.
  await wall.addInitScript(() => {
    if (!location.pathname.startsWith("/wall/events")) return;
    const note = (what: string) => {
      const notes = JSON.parse(localStorage.getItem("test.notes") ?? "[]") as object[];
      localStorage.setItem("test.notes", JSON.stringify([...notes, { page: performance.timeOrigin, what }]));
    };
    const shown = new Set<string>();
    new MutationObserver(() => {
      const visible = {
        form: document.querySelector<HTMLElement>("form[data-event-mutation]")?.hidden === false,
        message: document.querySelector("[data-mutation-status]:not([hidden])")?.textContent?.includes("did not load completely"),
      };
      for (const [what, isVisible] of Object.entries(visible)) if (isVisible && !shown.has(what)) { shown.add(what); note(what); }
    }).observe(document, { childList: true, subtree: true, attributes: true });
    addEventListener("beforeunload", () => note("leaving"));
    addEventListener("pagehide", () => note("gone"));
  });
  // A page of the display on which no wall script runs.
  const other = await display.newPage();
  await other.goto(origin + "/styles.css");
  /** The service worker hands over only whole pages, but is not asked about the answer to a posted event form. */
  const removeServiceWorker = () => other.evaluate(async () => {
    for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
  });
  const addForm = "/wall/events/new?month=2027-06";
  // Nothing of the page can be pressed while it arrives, so these are pressed by script.
  const ways = {
    "a link": () => document.querySelector<HTMLElement>("[data-return-to-calendar]")?.click(),
    "a form that is sent": () => document.querySelector<HTMLFormElement>("form[data-event-mutation]")?.submit(),
    "loaded again": () => location.reload(),
  };
  // The form shows on a page that has all of it, and the message on one that has not.
  const cases = [
    { stopAt: "function startWallPage(", method: "POST", way: "a link" },
    { stopAt: "function startWallPage(", method: "POST", way: "a form that is sent" },
    // Firefox asks first whether it may send a form again, so this page was not the answer to one.
    { stopAt: "function startWallPage(", method: "GET", way: "loaded again" },
    { stopAt: 'name="title"', method: "POST", way: "a link" },
  ] as const;
  for (const { stopAt, method, way } of cases) {
    const name = `${way}, cut at ${stopAt}`;
    await wall.goto("about:blank");
    await removeServiceWorker();
    if (method === "POST") {
      await wall.goto(origin + addForm);
      await wall.getByLabel("Title").waitFor();
    }
    const held = stopAnswers(t, stopAt, "hold", method);
    if (method === "POST") await wall.evaluate(() => { setTimeout(() => document.querySelector<HTMLFormElement>("form[data-event-mutation]")?.submit()); });
    else await wall.goto(origin + addForm, { waitUntil: "commit" });
    await wall.waitForFunction((method) => document.readyState === "loading" && document.querySelector("form[data-event-mutation]") !== null
      && (method === "GET" || document.querySelector("[role=alert]:not([hidden])") !== null), method);
    assert.equal(held.stopped(), 1, name);
    const left = await wall.evaluate(() => performance.timeOrigin);
    held.restore();
    await wall.evaluate(`setTimeout(${ways[way].toString()})`);
    await wall.waitForFunction((left) => performance.timeOrigin !== left && document.readyState === "complete", left);
    held.release();
    const notes = await other.evaluate(() => JSON.parse(localStorage.getItem("test.notes") ?? "[]") as { page: number; what: string }[]);
    assert.deepEqual(notes.filter(({ page }) => page === left).map(({ what }) => what), ["leaving", "gone"], name);
  }
});

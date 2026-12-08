// The limit on wrong administrator passwords at a wall display (#64): requests to the app's handler, with the clock
// the limit runs on driven by the test. No test here waits.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  fieldValues, lesson, minute, password, passwordFieldOf, postedBy, seriesHousehold, sortedFields, storedEvents, storedExceptions, withFields,
  wrongPassword, type Fields,
} from "./series-fixture.ts";

const tooManyWrongPasswords = /<p class="error" role="alert" data-mutation-error>Too many wrong passwords were entered at this wall display\. Nothing was changed\. Try again in (\d+) minutes?\.<\/p>/;

/** A household whose wall display has the lesson's series form open, with a valid edit drafted in it. */
async function limitedDisplay(t: TestContext) {
  const household = await seriesHousehold(t);
  const { post, wall, directory } = household;
  const { path, fields } = await household.openSeriesForm();
  const draft = withFields(fields, { title: "Cello lesson" });
  const title = () => storedEvents(directory).find(({ id }) => id === lesson)?.title;
  /** Posts the drafted edit with a password, from a wall display. Nothing but a stored edit changes the series' revision. */
  const attempt = (typed: string, display = wall, edit: Fields = draft) => post(path, withFields(edit, { password: typed }), display);
  /** Posts the drafted edit with a wrong password, which is refused as one: a failure that is counted. */
  async function fail(times: number, typed = wrongPassword) {
    for (let count = 1; count <= times; count++) {
      const refused = await attempt(typed);
      assert.equal(refused.status, 401, `wrong password ${count} of ${times}`);
      // A wrong password is told no wait, the one that starts a refusal period included: the next post is told it.
      assert.equal(refused.headers.get("retry-after"), null, `wrong password ${count} of ${times}`);
      assert.match(await refused.text(), /The administrator password is incorrect\. Nothing was changed\./);
    }
    assert.equal(title(), "Piano lesson");
  }
  /** Posts the drafted edit with the correct password and says whether it was stored. Stored, it puts the title back. */
  async function correctPasswordIsAccepted(label: string) {
    const answered = await attempt(password);
    if (answered.status === 429) {
      assert.match(await answered.text(), tooManyWrongPasswords, label);
      assert.equal(title(), "Piano lesson", label);
      return false;
    }
    assert.equal(answered.status, 303, label);
    assert.equal(title(), "Cello lesson", label);
    return true;
  }
  return { ...household, path, fields, draft, attempt, fail, title, correctPasswordIsAccepted };
}

test("four consecutive wrong passwords from one wall display start no refusal period: its next series edit with the correct password is stored", async (t) => {
  const display = await limitedDisplay(t);

  await display.fail(4);

  assert.equal(await display.correctPasswordIsAccepted("after four wrong passwords"), true);
});

test("the fifth consecutive wrong password starts a refusal period of one minute, and each further wrong password, posted after the period before it has ended, starts the next: two, four, eight, then fifteen minutes, and fifteen again", async (t) => {
  const { fail, attempt, pass, title } = await limitedDisplay(t);
  await fail(4);
  const periods: number[] = [];

  // Each wrong password here is posted outside a refusal period, so it is checked, refused as wrong and counted.
  for (const minutes of [1, 2, 4, 8, 15, 15, 15]) {
    await fail(1);
    // The period it started lasts exactly so long: a millisecond before its end a post is refused unchecked,
    // whatever password it carries, and at its end the next wrong password is checked again.
    pass(minutes * minute - 1);
    for (const typed of [password, wrongPassword]) {
      const refused = await attempt(typed);
      assert.equal(refused.status, 429, `${minutes} minutes`);
      // A millisecond is left of the period: the wait is told in whole seconds, and never as none.
      assert.equal(refused.headers.get("retry-after"), "1", `${minutes} minutes`);
      assert.equal((await refused.text()).match(tooManyWrongPasswords)?.[1], "1", `${minutes} minutes`);
    }
    pass(1);
    periods.push(minutes);
  }

  assert.deepEqual(periods, [1, 2, 4, 8, 15, 15, 15]);
  assert.equal(title(), "Piano lesson");
});

test("during a refusal period a series edit and a series deletion posted with the correct password are each refused, with the draft kept and nothing stored, and the same post after the period ends is stored", async (t) => {
  const { fail, attempt, draft, post, wall, addresses, open, pass, path, directory } = await limitedDisplay(t);
  const deletion = await open(addresses(lesson, "2027-06-14").seriesDeletion);
  const before = storedEvents(directory);
  await fail(5);

  // The seconds that are left of the minute at each: all of it, half of it, and its last millisecond.
  for (const [elapsed, secondsLeft] of [[0, "60"], [30_000, "30"], [29_999, "1"]] as const) {
    pass(elapsed);
    const refusedEdit = await attempt(password);
    assert.equal(refusedEdit.status, 429);
    assert.equal(refusedEdit.headers.get("retry-after"), secondsLeft);
    const form = await refusedEdit.text();
    assert.match(form, /<h1>Edit entire series<\/h1>/);
    assert.match(form, tooManyWrongPasswords);
    // The draft is kept, and the password is not.
    assert.equal(postedBy(form).path, path);
    assert.deepEqual(sortedFields(postedBy(form).fields), sortedFields(withFields(draft, { password: "" })));
    assert.doesNotMatch(passwordFieldOf(form), /\svalue=/);
    assert.ok(!form.includes(password));

    const refusedDeletion = await post(deletion.path, withFields(deletion.fields, { password }), wall);
    assert.equal(refusedDeletion.status, 429);
    assert.equal(refusedDeletion.headers.get("retry-after"), secondsLeft);
    const confirmation = await refusedDeletion.text();
    assert.match(confirmation, /<h1>Delete entire series<\/h1>/);
    assert.match(confirmation, tooManyWrongPasswords);
    assert.match(confirmation, /<h2>Piano lesson<\/h2>/);
    assert.deepEqual(postedBy(confirmation), { path: deletion.path, fields: deletion.fields });
    assert.ok(!confirmation.includes(password));
    assert.deepEqual(storedEvents(directory), before);
  }
  // One minute after the fifth wrong password.
  pass(1);

  const edited = await attempt(password);
  assert.equal(edited.status, 303);
  assert.equal(storedEvents(directory).find(({ id }) => id === lesson)?.title, "Cello lesson");
  const current = await open(addresses(lesson, "2027-06-14").seriesDeletion);
  assert.equal((await post(current.path, withFields(current.fields, { password }), wall)).status, 303);
  assert.equal(storedEvents(directory).some(({ id }) => id === lesson), false);
});

test("a series deletion posted with the correct password is stored once the refusal period that refused it has ended", async (t) => {
  const { fail, post, wall, addresses, open, pass, directory } = await limitedDisplay(t);
  const deletion = await open(addresses(lesson, "2027-06-14").seriesDeletion);
  await fail(5);
  assert.equal((await post(deletion.path, withFields(deletion.fields, { password }), wall)).status, 429);
  assert.equal(storedEvents(directory).some(({ id }) => id === lesson), true);
  pass(minute);

  assert.equal((await post(deletion.path, withFields(deletion.fields, { password }), wall)).status, 303);

  assert.equal(storedEvents(directory).some(({ id }) => id === lesson), false);
});

test("further wrong passwords posted during a one-minute refusal period do not extend it: a series edit with the correct password is stored once that minute has ended", async (t) => {
  const { fail, attempt, pass, correctPasswordIsAccepted } = await limitedDisplay(t);
  await fail(5);

  // Wrong passwords throughout the minute, the last of them a millisecond before its end. Each is refused unchecked.
  for (const elapsed of [0, 10_000, 20_000, 20_000, 9_999]) {
    pass(elapsed);
    for (const typed of [wrongPassword, "", "short"]) assert.equal((await attempt(typed)).status, 429);
  }
  assert.equal(await correctPasswordIsAccepted("a millisecond before the minute ends"), false);
  pass(1);

  assert.equal(await correctPasswordIsAccepted("once the minute has ended"), true);
});

test("an invalid series edit posted with a wrong password is answered with the validation error, and five such posts followed by a valid edit with the correct password are accepted: they were not counted as wrong passwords", async (t) => {
  const { attempt, draft, correctPasswordIsAccepted, title } = await limitedDisplay(t);
  const invalid = withFields(draft, { title: "  ", endsAt: "2027-06-10T15:00" });

  for (const typed of [wrongPassword, wrongPassword, "", "short", wrongPassword]) {
    const refused = await attempt(typed, undefined, invalid);
    assert.equal(refused.status, 400);
    const page = await refused.text();
    assert.match(page, /<p class="error" role="alert" data-mutation-error>Enter a title and keep the event details within the field limits\.<\/p>/);
    assert.doesNotMatch(page, /password is incorrect|Too many wrong passwords/);
    assert.doesNotMatch(passwordFieldOf(page), /\svalue=/);
  }
  assert.equal(title(), "Piano lesson");

  assert.equal(await correctPasswordIsAccepted("after five invalid edits with wrong passwords"), true);
});

test("during a refusal period an invalid series edit is answered with its validation error and a series edit that needs a review with the review page, and the review page posted during the period with the correct password is refused and nothing is stored: the reply is the review page with its list intact, an empty password field and the message that there have been too many wrong passwords", async (t) => {
  const display = await limitedDisplay(t);
  const { post, wall, pass, directory } = display;
  // The lesson of Monday June 14 is cancelled, so an edit that removes Monday needs a review. The form is opened again
  // at the series' new revision.
  await display.cancelOccurrence("2027-06-14");
  const { path, fields } = await display.openSeriesForm("2027-06-24");
  const before = { events: storedEvents(directory), exceptions: storedExceptions(directory) };
  for (let count = 1; count <= 5; count++) assert.equal((await post(path, withFields(fields, { title: "Cello lesson", password: wrongPassword }), wall)).status, 401);
  assert.equal((await post(path, withFields(fields, { title: "Cello lesson", password }), wall)).status, 429);

  // Answered as normal: the validation error, and the review page.
  const invalid = await post(path, withFields(fields, { title: "", password }), wall);
  assert.equal(invalid.status, 400);
  assert.match(await invalid.text(), /Enter a title and keep the event details within the field limits\./);
  const needsReview = await post(path, withFields(fields, { weekdays: ["thursday"], password }), wall);
  assert.equal(needsReview.status, 428);
  for (const answeredAsNormal of [invalid, needsReview]) assert.equal(answeredAsNormal.headers.get("retry-after"), null);
  const reviewPage = await needsReview.text();
  assert.match(reviewPage, /<li><strong>Monday, June 14, 2027<\/strong>: this date is no longer part of the series\. It was cancelled\.<\/li>/);
  assert.doesNotMatch(reviewPage, /Too many wrong passwords/);
  const review = postedBy(reviewPage);

  // Only the post that would save is refused.
  const refused = await post(review.path, withFields(review.fields, { password }), wall);

  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get("retry-after"), "60");
  const page = await refused.text();
  assert.match(page, /<h1>Review occurrences this edit removes<\/h1>/);
  assert.match(page, tooManyWrongPasswords);
  assert.match(page, /<li><strong>Monday, June 14, 2027<\/strong>: this date is no longer part of the series\. It was cancelled\.<\/li>/);
  assert.equal(page.split("this date is no longer part of the series").length - 1, 1);
  assert.deepEqual(postedBy(page), review);
  assert.deepEqual(fieldValues(postedBy(page).fields, "password"), [""]);
  assert.doesNotMatch(passwordFieldOf(page), /\svalue=/);
  assert.ok(!page.includes(password));
  assert.deepEqual({ events: storedEvents(directory), exceptions: storedExceptions(directory) }, before);

  // None of that extended the period: the review page is saved once the minute has ended.
  pass(minute);
  assert.equal((await post(review.path, withFields(review.fields, { password }), wall)).status, 303);
  assert.deepEqual(storedExceptions(directory), []);
  assert.equal(storedEvents(directory).find(({ id }) => id === lesson)?.recurrence_weekdays, "thursday");
});

test("a correct password resets the failure count and the doubling: after it, five further wrong passwords are needed before the next refusal period, and that period is one minute", async (t) => {
  const display = await limitedDisplay(t);
  const { pass, post, wall } = display;
  // Seven wrong passwords, each after the period before it: refusal periods of one, two and four minutes.
  await display.fail(5);
  pass(minute);
  await display.fail(1);
  pass(2 * minute);
  await display.fail(1);
  pass(4 * minute);
  assert.equal(await display.correctPasswordIsAccepted("after the four-minute period"), true);

  // The form at the series' new revision, with the title drafted back.
  const { path, fields } = await display.openSeriesForm();
  const attempt = (typed: string) => post(path, withFields(fields, { title: "Piano lesson", password: typed }), wall);
  // Four further wrong passwords start no period.
  for (let count = 1; count <= 4; count++) assert.equal((await attempt(wrongPassword)).status, 401, `further wrong password ${count}`);
  assert.equal((await attempt(wrongPassword)).status, 401, "the fifth further wrong password is checked");
  // The fifth started one, of one minute and not of eight.
  assert.equal((await attempt(password)).status, 429);
  pass(minute - 1);
  assert.equal((await attempt(password)).status, 429);
  pass(1);
  assert.equal((await attempt(password)).status, 303);
  assert.equal(display.title(), "Piano lesson");
});

test("a correct password after four wrong ones clears the count: four more wrong passwords start no refusal period", async (t) => {
  const display = await limitedDisplay(t);
  await display.fail(4);
  assert.equal(await display.correctPasswordIsAccepted("after four wrong passwords"), true);
  const { path, fields } = await display.openSeriesForm();
  const attempt = (typed: string) => display.post(path, withFields(fields, { title: "Piano lesson", password: typed }), display.wall);

  for (let count = 1; count <= 4; count++) assert.equal((await attempt(wrongPassword)).status, 401);

  assert.equal((await attempt(password)).status, 303);
});

for (const [what, typed] of [
  ["an empty password", ""], ["no password field at all", undefined], ["a password shorter than any administrator password", "window garden"],
  ["a password longer than any administrator password", "w".repeat(257)],
] as const) {
  test(`a valid series edit posted with ${what} counts as a failure: five of them start a refusal period`, async (t) => {
    const { post, wall, path, draft, pass, correctPasswordIsAccepted } = await limitedDisplay(t);

    for (let count = 1; count <= 5; count++) {
      const refused = await post(path, withFields(draft, { password: typed }), wall);
      assert.equal(refused.status, 401, `failure ${count}`);
      assert.match(await refused.text(), /The administrator password is incorrect\. Nothing was changed\./);
    }

    assert.equal(await correctPasswordIsAccepted("after five of them"), false);
    pass(minute);
    assert.equal(await correctPasswordIsAccepted("a minute later"), true);
  });
}

test("after the server restarts during a refusal period, the same wall display's next series edit with the correct password is stored", async (t) => {
  const display = await limitedDisplay(t);
  await display.fail(5);
  assert.equal(await display.correctPasswordIsAccepted("before the restart"), false);

  display.restart();

  assert.equal(await display.correctPasswordIsAccepted("after the restart"), true);
});

test("while one wall display is in a refusal period, a second wall display's series edit with the correct password is accepted, and /sign-in accepts the correct password", async (t) => {
  const display = await limitedDisplay(t);
  const { post, attempt, pairWall, send } = display;
  const otherWall = await pairWall();
  await display.fail(5);
  assert.equal(await display.correctPasswordIsAccepted("at the display that failed"), false);

  const signedIn = await post("/sign-in", { password });
  const fromOtherWall = await attempt(password, otherWall);

  assert.equal(signedIn.status, 303);
  assert.equal(signedIn.headers.get("location"), "/admin");
  const session = signedIn.headers.get("set-cookie")?.split(";")[0] ?? "";
  assert.equal((await send("/admin", session)).status, 200);
  assert.equal(fromOtherWall.status, 303);
  assert.equal(display.title(), "Cello lesson");
  // The first display is still refused, and wrong passwords at /sign-in are not counted against any wall display.
  const again = await display.openSeriesForm();
  const retry = (wall: string) => post(again.path, withFields(again.fields, { title: "Piano lesson", password }), wall);
  assert.equal((await retry(display.wall)).status, 429);
  for (let count = 1; count <= 6; count++) assert.equal((await post("/sign-in", { password: wrongPassword })).status, 401);
  assert.equal((await post("/sign-in", { password })).status, 303);
  assert.equal((await retry(otherWall)).status, 303);
});

test("wrong passwords at one wall display are not counted against another: the second display's own count starts at nothing", async (t) => {
  const display = await limitedDisplay(t);
  const otherWall = await display.pairWall();
  await display.fail(4);

  // Four from the second display would make eight in all, and start no period at either.
  for (let count = 1; count <= 4; count++) assert.equal((await display.attempt(wrongPassword, otherWall)).status, 401);

  assert.equal((await display.attempt(wrongPassword, otherWall)).status, 401);
  assert.equal((await display.attempt(password, otherWall)).status, 429);
  assert.equal(await display.correctPasswordIsAccepted("at the first display, with four failures of its own"), true);
});

test("a password posted while another is being checked is not checked and not counted, at a wall display and at /sign-in: each is told to try again, and the next attempt is answered as usual", async (t) => {
  const display = await limitedDisplay(t);
  const { post, attempt } = display;
  await display.fail(4);

  // Two posts from the wall display at once: one is checked and refused as wrong, which is its fifth failure.
  const [checked, unchecked] = await Promise.all([attempt(wrongPassword), attempt(wrongPassword)]);
  assert.equal(checked.status, 401);
  assert.equal(unchecked.status, 503);
  const page = await unchecked.text();
  assert.match(page, /<p class="error" role="alert" data-mutation-error>Another password is being checked\. Nothing was changed\. Try again\.<\/p>/);
  assert.match(page, /<h1>Edit entire series<\/h1>/);
  assert.doesNotMatch(passwordFieldOf(page), /\svalue=/);
  assert.equal((await attempt(password)).status, 429);
  display.pass(minute);

  // A check made for the wall display makes /sign-in answer "try again" once. It is a delay, not a lockout.
  const [atWall, atSignIn] = await Promise.all([attempt(password), post("/sign-in", { password })]);
  assert.equal(atWall.status, 303);
  assert.equal(atSignIn.status, 429);
  assert.match(await atSignIn.text(), /Another request is in progress\. Try again\./);
  assert.equal((await post("/sign-in", { password })).status, 303);
});

test("a wrong password that is being checked and an empty one posted meanwhile at the same wall display count as two failures: after three before them they are the fourth and the fifth, which starts the one-minute refusal period", async (t) => {
  const display = await limitedDisplay(t);
  const { attempt } = display;
  await display.fail(3);

  // The first is hashed, which takes a while. The second has no length an administrator password can have, so it
  // is refused as wrong without a hash, while the first is still being checked.
  const [checked, empty] = await Promise.all([attempt(wrongPassword), attempt("")]);

  for (const refused of [checked, empty]) {
    assert.equal(refused.status, 401);
    assert.match(await refused.text(), /The administrator password is incorrect\. Nothing was changed\./);
  }
  assert.equal(await display.correctPasswordIsAccepted("after the fifth failure"), false);
  display.pass(minute - 1);
  assert.equal(await display.correctPasswordIsAccepted("a millisecond before the minute ends"), false);
  display.pass(1);
  assert.equal(await display.correctPasswordIsAccepted("once the minute has ended"), true);
});

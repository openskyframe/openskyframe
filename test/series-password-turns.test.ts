// How a wall display's administrator password waits its turn to be checked (#64): requests to the app's handler.
// One password is checked at a time. No test here waits for the wait limit: the timer that runs it is the test's.
//
// Requests that a test posts in one statement reach their password check in the order they were posted, and all of
// them before the first check ends: a check ends on a later turn of the event loop than the one that posted them.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  lesson, minute, password, passwordFieldOf, postedBy, seriesHousehold, sortedFields, storedEvents, withFields, wrongPassword,
} from "./series-fixture.ts";

const busy = /<p class="error" role="alert" id="page-error" data-mutation-error>Another password is being checked\. Nothing was changed\. Try again\.<\/p>/;
const wrong = /<p class="error" role="alert" id="page-error" data-mutation-error>The administrator password is incorrect\. Nothing was changed\.<\/p>/;
const signInBusy = /Another request is in progress\. Try again\./;

/** A wait limit that never passes, and what was asked of it: each wait's limit, and whether the wait ended in time. */
function waitLimitThatNeverPasses() {
  const waits: { milliseconds: number; endedInTime: boolean }[] = [];
  return {
    waits,
    timer(_elapsed: () => void, milliseconds: number) {
      const wait = { milliseconds, endedInTime: false };
      waits.push(wait);
      return () => { wait.endedInTime = true; };
    },
  };
}

/** A household whose wall display has the lesson's series form open, with a valid edit drafted in it. */
async function waitingDisplay(t: TestContext, passwordWaitTimer = waitLimitThatNeverPasses().timer) {
  const household = await seriesHousehold(t, { passwordWaitTimer });
  const { post, wall, directory } = household;
  const { path, fields } = await household.openSeriesForm();
  const draft = withFields(fields, { title: "Cello lesson" });
  const title = () => storedEvents(directory).find(({ id }) => id === lesson)?.title;
  /** Posts the drafted edit with a password, from a wall display. */
  const attempt = (typed: string, display = wall) => post(path, withFields(draft, { password: typed }), display);
  const signIn = (typed = password) => post("/sign-in", { password: typed });
  /** Asserts the reply that tells a wall display to try again: nothing changed, and the person's work shown again. */
  async function assertToldToTryAgain(reply: Response, label: string) {
    assert.equal(reply.status, 503, label);
    assert.equal(reply.headers.get("retry-after"), "5", label);
    const page = await reply.text();
    assert.match(page, /<h1>Edit entire series<\/h1>/, label);
    assert.match(page, busy, label);
    assert.equal(postedBy(page).path, path, label);
    assert.deepEqual(sortedFields(postedBy(page).fields), sortedFields(withFields(draft, { password: "" })), label);
    assert.doesNotMatch(passwordFieldOf(page), /\svalue=/, label);
  }
  return { ...household, path, draft, attempt, signIn, title, assertToldToTryAgain };
}

test("a series edit posted with the correct password while a sign-in's password is being checked waits its turn and is stored, instead of being told to try again, and one posted with a wrong password waits and is refused as a wrong password", async (t) => {
  const limit = waitLimitThatNeverPasses();
  const { attempt, signIn, title } = await waitingDisplay(t, limit.timer);

  const [signedIn, refused] = await Promise.all([signIn(), attempt(wrongPassword)]);

  assert.equal(signedIn.status, 303);
  assert.equal(signedIn.headers.get("location"), "/admin");
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get("retry-after"), null);
  assert.match(await refused.text(), wrong);
  assert.equal(title(), "Piano lesson");

  const [signedInAgain, edited] = await Promise.all([signIn(), attempt(password)]);

  assert.equal(signedInAgain.status, 303);
  assert.equal(edited.status, 303);
  assert.equal(edited.headers.get("retry-after"), null);
  assert.match(edited.headers.get("location") ?? "", /^\/wall\/calendar\?month=2027-06&saved=/);
  assert.equal(title(), "Cello lesson");
  // Each waited once, for at most ten seconds, and its turn came in time.
  assert.deepEqual(limit.waits, [{ milliseconds: 10_000, endedInTime: true }, { milliseconds: 10_000, endedInTime: true }]);
});

test("a sign-in posted while a wall display's check waits or runs is told to try again at once, as it is while any password is being checked, so that sign-ins posted one after another cannot keep the wall display waiting: its check takes the next turn and its edit is stored", async (t) => {
  const { attempt, signIn, title } = await waitingDisplay(t);
  const turnedAway: Promise<Response>[] = [];

  // The first sign-in is checked. The wall display's edit waits. Every sign-in after it is posted while it waits or
  // is being checked: two at once, one as each of those is answered, and one the moment the first check ends,
  // which is when the turn passes to the wall display.
  const first = signIn();
  const edit = attempt(password);
  for (const posted of [signIn(), signIn(wrongPassword)]) turnedAway.push(posted, posted.then(() => signIn()));
  turnedAway.push(first.then(() => signIn()));

  assert.equal((await first).status, 303);
  const edited = await edit;
  assert.equal(edited.status, 303);
  assert.equal(title(), "Cello lesson");
  assert.equal(turnedAway.length, 5);
  for (const [index, posted] of turnedAway.entries()) {
    const reply = await posted;
    assert.equal(reply.status, 429, `sign-in ${index + 1}`);
    // Sign-in is answered as it was: no wait is told.
    assert.equal(reply.headers.get("retry-after"), null, `sign-in ${index + 1}`);
    assert.match(await reply.text(), signInBusy, `sign-in ${index + 1}`);
  }
  // Once no check runs and none waits, sign-in is answered as usual.
  assert.equal((await signIn(wrongPassword)).status, 401);
  assert.equal((await signIn()).status, 303);
});

test("wall displays that wait are checked in the order they came: of two that post the same series form while a sign-in is checked, the first to wait stores its edit, and the second is checked after it and finds the series changed", async (t) => {
  const { attempt, signIn, pairWall, wall, title, post, path, draft } = await waitingDisplay(t);
  const second = await pairWall();

  const [signedIn, fromFirst, fromSecond] = await Promise.all([
    signIn(), attempt(password, wall), post(path, withFields(draft, { title: "Violin lesson", password }), second),
  ]);

  assert.equal(signedIn.status, 303);
  assert.equal(fromFirst.status, 303);
  assert.equal(fromSecond.status, 409);
  assert.match(await fromSecond.text(), /Another wall display changed this series\. Review the current series before saving your changes\./);
  assert.equal(title(), "Cello lesson");
});

test("a wall display that already has a check waiting is told to try again when it posts another: 503 with Retry-After, the draft shown again, and no wrong password counted", async (t) => {
  const limit = waitLimitThatNeverPasses();
  const display = await waitingDisplay(t, limit.timer);
  const { attempt, signIn, assertToldToTryAgain } = display;
  // Three wrong passwords are behind this wall display.
  for (let count = 1; count <= 3; count++) assert.equal((await attempt(wrongPassword)).status, 401);

  const [signedIn, waited, notWaiting] = await Promise.all([signIn(), attempt(wrongPassword), attempt(wrongPassword)]);

  assert.equal(signedIn.status, 303);
  // The one that waited is the fourth wrong password.
  assert.equal(waited.status, 401);
  await assertToldToTryAgain(notWaiting, "the second post");
  assert.deepEqual(limit.waits, [{ milliseconds: 10_000, endedInTime: true }]);
  // The one told to try again was not counted: it would have been the fifth, which starts a refusal period.
  assert.equal((await attempt(password)).status, 303);
  assert.equal(display.title(), "Cello lesson");
});

test("when four wall displays' checks wait, a fifth wall display is told to try again: 503 with Retry-After, the draft shown again, and no wrong password counted, and the four that wait are each checked", async (t) => {
  const limit = waitLimitThatNeverPasses();
  const display = await waitingDisplay(t, limit.timer);
  const { attempt, signIn, pairWall, wall, assertToldToTryAgain } = display;
  const others = [await pairWall(), await pairWall(), await pairWall()];
  const fifth = await pairWall();
  // Four wrong passwords are behind the fifth wall display.
  for (let count = 1; count <= 4; count++) assert.equal((await attempt(wrongPassword, fifth)).status, 401);

  // The sign-in is checked, four wall displays wait in the order they posted, and then the fifth posts.
  const [signedIn, ...fromWalls] = await Promise.all([
    signIn(), ...[wall, ...others].map((waiting) => attempt(wrongPassword, waiting)), attempt(wrongPassword, fifth),
  ]);
  const waited = fromWalls.slice(0, 4);
  const tooMany = fromWalls[4];

  assert.equal(signedIn.status, 303);
  assert.equal(waited.length, 4);
  for (const [index, reply] of waited.entries()) {
    assert.equal(reply.status, 401, `waiting wall display ${index + 1}`);
    assert.match(await reply.text(), wrong, `waiting wall display ${index + 1}`);
  }
  await assertToldToTryAgain(tooMany, "the fifth wall display");
  assert.deepEqual(limit.waits, Array.from({ length: 4 }, () => ({ milliseconds: 10_000, endedInTime: true })));
  // It was not counted at the fifth wall display, where it would have started a refusal period.
  assert.equal((await attempt(password, fifth)).status, 303);
  assert.equal(display.title(), "Cello lesson");
});

test("a wall display's check that waits out the ten seconds is told to try again: 503 with Retry-After, the draft shown again, no wrong password counted, and nothing is left waiting", async (t) => {
  // The wait limit passes as soon as a wait begins, long before the check that is running ends.
  const limits: number[] = [];
  const display = await waitingDisplay(t, (elapsed, milliseconds) => {
    limits.push(milliseconds);
    queueMicrotask(elapsed);
    return () => undefined;
  });
  const { attempt, signIn, assertToldToTryAgain } = display;
  for (let count = 1; count <= 4; count++) assert.equal((await attempt(wrongPassword)).status, 401);
  assert.deepEqual(limits, []);

  const [signedIn, waitedOut] = await Promise.all([signIn(), attempt(wrongPassword)]);

  assert.equal(signedIn.status, 303);
  await assertToldToTryAgain(waitedOut, "the check that waited out its limit");
  assert.deepEqual(limits, [10_000]);
  assert.equal(display.title(), "Piano lesson");
  // Nothing waits any more: a sign-in is checked at once, and so is the wall display's next post. That post is
  // accepted, so the one that waited was not counted as the fifth wrong password.
  assert.equal((await signIn()).status, 303);
  assert.equal((await attempt(password)).status, 303);
  assert.equal(display.title(), "Cello lesson");
  assert.deepEqual(limits, [10_000]);
});

test("a wall display in its refusal period does not wait for a check: its post is refused at once with the seconds that are left, while another password is being checked", async (t) => {
  const limit = waitLimitThatNeverPasses();
  const { attempt, signIn, title } = await waitingDisplay(t, limit.timer);
  for (let count = 1; count <= 5; count++) assert.equal((await attempt(wrongPassword)).status, 401);

  const [signedIn, refused] = await Promise.all([signIn(), attempt(password)]);

  assert.equal(signedIn.status, 303);
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get("retry-after"), "60");
  assert.match(await refused.text(), /Too many wrong passwords were entered at this wall display\./);
  assert.deepEqual(limit.waits, []);
  assert.equal(title(), "Piano lesson");
});

test("a password that waited while the same wall display's fifth wrong password was checked is not checked: the refusal period that began meanwhile refuses it, and it neither counts nor extends the period", async (t) => {
  const display = await waitingDisplay(t);
  const { attempt, pass, title } = display;
  for (let count = 1; count <= 4; count++) assert.equal((await attempt(wrongPassword)).status, 401);

  // The first is checked and is the fifth wrong password. The second waited for that check, with the correct password.
  const [fifth, waited] = await Promise.all([attempt(wrongPassword), attempt(password)]);

  assert.equal(fifth.status, 401);
  assert.equal(waited.status, 429);
  assert.equal(waited.headers.get("retry-after"), "60");
  assert.match(await waited.text(), /Too many wrong passwords were entered at this wall display\. Nothing was changed\. Try again in 1 minute\./);
  assert.equal(title(), "Piano lesson");
  // The period is the one minute the fifth wrong password started.
  pass(minute - 1);
  assert.equal((await attempt(password)).status, 429);
  pass(1);
  assert.equal((await attempt(password)).status, 303);
  assert.equal(title(), "Cello lesson");
});

test("the failures of a wall display are counted as they stand when a check that waited ends: after three, a wrong password that waits and an empty one posted while it waits are the fourth and the fifth, which starts the one-minute refusal period", async (t) => {
  const display = await waitingDisplay(t);
  const { attempt, signIn, pass, title } = display;
  for (let count = 1; count <= 3; count++) assert.equal((await attempt(wrongPassword)).status, 401);

  // The wrong password waits for the sign-in's check. The empty one has no length an administrator password can
  // have, so it is refused as wrong without a check, and without waiting, while the other still waits.
  const [signedIn, waited, empty] = await Promise.all([signIn(), attempt(wrongPassword), attempt("")]);

  assert.equal(signedIn.status, 303);
  for (const refused of [waited, empty]) {
    assert.equal(refused.status, 401);
    assert.match(await refused.text(), wrong);
  }
  assert.equal((await attempt(password)).status, 429);
  pass(minute - 1);
  assert.equal((await attempt(password)).status, 429);
  pass(1);
  assert.equal((await attempt(password)).status, 303);
  assert.equal(title(), "Cello lesson");
});

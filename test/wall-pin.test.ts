// The wall PIN and the layout editor at the wall display (#146): requests to the application's handler, with the
// clock the limit on wrong PINs runs on driven by the test. What is observed is the pages, the stored layout and the
// stored wall PIN, read through a connection of their own.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { prepareWallLayout } from "../src/wall-layout.ts";
import { prepareWallPin } from "../src/wall-pin.ts";
import { recordedDatabase } from "./database-recording.ts";
import { editorButtons, editorFields, pressed } from "./layout-editor-form.ts";
import { privateDataDirectory, recordedPasswordCost, recordedWall, withDatabase, writeDatabase } from "./recorded-household.ts";
import { minute, origin, password, seriesHousehold, wrongPassword } from "./series-fixture.ts";

/** The wall PIN the tests set: eight digits, which no revision or other value on a page spells by chance. */
const pin = "86420975";
const wrongPin = "13572468";
const wallEditor = "/wall/layout";
const editLayout = /<a href="\/wall\/layout">Edit layout<\/a>/;
const wrongPinMessage = /<p class="error" role="alert" id="page-error">The wall PIN is incorrect\. Nothing was saved\.<\/p>/;
const refusalPeriodMessage = /<p class="error" role="alert" id="page-error">Too many wrong wall PINs were entered at this wall display\. Nothing was saved\. Try again in (\d+) minutes?\.<\/p>/;

/**
 * A household with a paired wall display, its administrator signed in, and the wall PIN given set, if one is: the
 * series household, whose wall display can also be refused a series password.
 */
async function pinHousehold(t: TestContext, set: string | null = pin) {
  const household = await seriesHousehold(t);
  const { send, post, admin, wall, directory } = household;
  const setPin = (value: string, cookie = admin) => post("/admin/wall-pin", { pin: value }, cookie);
  if (set !== null) assert.equal((await setPin(set)).status, 303);
  /** The wall editor as the wall display given opens it. */
  async function editor(display = wall) {
    const response = await send(wallEditor, display);
    assert.equal(response.status, 200);
    return response.text();
  }
  /** Presses a button of the wall editor's page given, with the changes given made first, at the wall display given. */
  const press = (page: string, button: string, changes: Record<string, string> = {}, display = wall) =>
    post(wallEditor, pressed(page, button, changes), display);
  /** The wall editor holding a draft in which the clock is removed from the right region, which fits. */
  async function draft(display = wall) {
    const response = await press(await editor(display), "Remove Clock from the right region", {}, display);
    assert.equal(response.status, 200);
    return response.text();
  }
  /** Presses Save on the page given with the PIN typed, or with no PIN field posted when none is given. */
  const save = (page: string, typed?: string, display = wall) => press(page, "Save wall layout", typed === undefined ? {} : { pin: typed }, display);
  const storedLayout = () => withDatabase(directory, (database) => prepareWallLayout(database).read());
  const storedPin = () => withDatabase(directory, (database) => prepareWallPin(database).read());
  /** The types of the widgets the stored layout places in the right region, in order. */
  const rightRegion = () => storedLayout().regions.right.placements.map(({ type }) => type);
  /** Saves the draft with wrong PINs, each refused as wrong and counted. */
  async function failPins(times: number, page: string, display = wall) {
    for (let count = 1; count <= times; count++) {
      const refused = await save(page, wrongPin, display);
      assert.equal(refused.status, 401, `wrong PIN ${count} of ${times}`);
      assert.match(await refused.text(), wrongPinMessage, `wrong PIN ${count} of ${times}`);
    }
  }
  return { ...household, setPin, editor, press, draft, save, storedLayout, storedPin, rightRegion, failPins };
}

const defaultRight = ["clock", "upcoming", "agenda"];

test("with no wall PIN, the calendar page offers no Edit layout, the wall editor's address says the layout is changed in household administration, and a Save posted there stores nothing", async (t) => {
  const home = await pinHousehold(t, null);
  const page = await home.monthView();
  assert.doesNotMatch(page, editLayout);
  assert.match(page, /Hide widgets/);

  const opened = await home.send(wallEditor, home.wall);
  assert.equal(opened.status, 200);
  const shown = await opened.text();
  assert.match(shown, /<h1>Wall layout<\/h1>/);
  assert.match(shown, /The wall layout is changed in household administration\./);
  assert.doesNotMatch(shown, /<form/);

  // The draft the administrator's editor would post, sent to the wall's address with a PIN.
  const adminEditor = await (await home.send("/admin/layout", home.admin)).text();
  const posted = await home.post(wallEditor, pressed(adminEditor, "Save wall layout", { "right.1.size": "medium", pin }), home.wall);
  assert.equal(posted.status, 403);
  assert.match(await posted.text(), /The wall layout is changed in household administration\./);
  assert.equal(home.storedLayout().revision, "default");
});

test("setting the wall PIN needs the administrator session, a PIN that is not 4 to 8 digits is refused, and the PIN appears in no later response", async (t) => {
  const home = await pinHousehold(t, null);

  for (const cookie of ["", home.wall]) assert.equal((await home.setPin(pin, cookie)).status, 403);
  for (const refused of ["123", "123456789", "12a4", "", " 1234", "１２３４", password]) {
    const answered = await home.setPin(refused);
    assert.equal(answered.status, 400, JSON.stringify(refused));
    const page = await answered.text();
    assert.match(page, /Use a wall PIN of 4 to 8 digits\. The wall PIN was not changed\./);
    assert.match(page, /<input type="password" name="pin"[^>]*aria-invalid="true"/);
  }
  assert.equal(home.storedPin(), undefined);

  const set = await home.setPin(pin);
  assert.equal(set.status, 303);
  assert.equal(set.headers.get("location"), "/admin?wallPin=set");
  const stored = home.storedPin();
  assert.ok(stored);
  // A slow hash with its own salt, as the administrator password's: never the PIN itself.
  assert.match(stored.hash, /^[0-9a-f]{128}$/);
  assert.match(stored.salt, /^[0-9a-f]{32}$/);

  const later = [
    await home.send("/admin?wallPin=set", home.admin), await home.send(wallEditor, home.wall), await home.send("/wall/calendar?month=2027-06", home.wall),
    await home.save(await home.draft(), wrongPin), await home.save(await home.draft(), pin),
  ];
  assert.match(await later[0].clone().text(), /Wall PIN saved\./);
  for (const response of later) {
    assert.doesNotMatch(await response.text(), new RegExp(pin), response.url);
    assert.doesNotMatch(response.headers.get("location") ?? "", new RegExp(pin));
  }
});

test("with a wall PIN set, a paired wall display's calendar page offers Edit layout, and the wall editor shows the stored layout with a masked PIN field that has an accessible name", async (t) => {
  const home = await pinHousehold(t);

  assert.match(await home.monthView(), editLayout);
  const page = await home.editor();
  const admin = await (await home.send("/admin/layout", home.admin)).text();
  assert.deepEqual(editorFields(page), editorFields(admin));
  assert.match(page, /<form method="post" action="\/wall\/layout"/);
  const field = page.match(/<label>([^<]+)<input type="password" name="pin"([^>]*)>/);
  assert.ok(field, "Expected a masked PIN field inside its label");
  assert.equal(field[1], "Wall PIN");
  assert.doesNotMatch(field[2], /value=/);
  assert.match(page, /<a class="cancel" href="\/wall\/calendar">Cancel<\/a>/);
});

test("Save with the correct wall PIN stores the draft, is answered with the calendar, and sets no cookie", async (t) => {
  const home = await pinHousehold(t);

  const saved = await home.save(await home.draft(), pin);

  assert.equal(saved.status, 303);
  assert.equal(saved.headers.get("location"), "/wall/calendar");
  assert.equal(saved.headers.get("set-cookie"), null);
  assert.deepEqual(home.rightRegion(), ["upcoming", "agenda"]);
  assert.notEqual(home.storedLayout().revision, "default");
  // The next Save needs the PIN again.
  const again = await home.press(await home.editor(), "Remove Up next from the right region");
  assert.equal((await home.save(await again.text())).status, 401);
  assert.deepEqual(home.rightRegion(), ["upcoming", "agenda"]);
});

test("Save with a wrong, empty or wrong-length wall PIN, or none, stores nothing and shows the editor with the draft intact, the PIN field empty and a message that the PIN was wrong", async (t) => {
  const home = await pinHousehold(t);
  const draft = await home.draft();

  for (const typed of [wrongPin, "", "123", "123456789", "12ab", undefined]) {
    const refused = await home.save(draft, typed);
    assert.equal(refused.status, 401, String(typed));
    const page = await refused.text();
    assert.match(page, wrongPinMessage, String(typed));
    assert.deepEqual(editorFields(page), editorFields(draft), String(typed));
    assert.match(page, /<input type="password" name="pin" inputmode="numeric" maxlength="8" autocomplete="new-password" aria-describedby="page-error wall-pin-help" aria-invalid="true" autofocus>/);
    // The fifth starts a refusal period, which ends before the sixth, so that the sixth is checked too.
    if (typed === "12ab") home.pass(minute);
  }
  assert.deepEqual(home.rightRegion(), defaultRight);
  assert.equal(home.storedLayout().revision, "default");
});

test("draft steps at the wall display need no wall PIN and store nothing, and an invalid draft is answered with its problems without its PIN being checked or counted", async (t) => {
  const home = await pinHousehold(t);
  const page = await home.editor();

  for (const button of ["Turn on the top region", "Remove Clock from the right region", "Apply the Top strip preset", "Restore default layout"]) {
    const response = await home.press(page, button);
    assert.equal(response.status, 200, button);
  }
  assert.equal(home.storedLayout().revision, "default");

  // A draft whose right region needs more units than the top and bottom regions leave it, saved five times with a
  // wrong PIN: each is refused for its problems, and none is counted.
  for (let count = 1; count <= 5; count++) {
    const refused = await home.press(page, "Save wall layout", { "top.on": "on", "bottom.on": "on", pin: wrongPin });
    assert.equal(refused.status, 400);
    const shown = await refused.text();
    assert.match(shown, /This layout does not fit the wall display/);
    assert.doesNotMatch(shown, wrongPinMessage);
  }
  assert.equal(home.storedLayout().revision, "default");
  // Had a wrong PIN been counted, the fifth would have started a refusal period.
  assert.equal((await home.save(await home.draft(), pin)).status, 303);
});

test("a Save of a draft equal to the stored layout, or of one held at a revision no longer stored, stores nothing, checks no wall PIN and counts no failure", async (t) => {
  const home = await pinHousehold(t);
  const opened = await home.editor();

  for (let count = 1; count <= 5; count++) {
    const unchanged = await home.save(opened, wrongPin);
    assert.equal(unchanged.status, 303);
    assert.equal(unchanged.headers.get("location"), "/wall/layout?layout=unchanged");
  }
  assert.match(await (await home.send("/wall/layout?layout=unchanged", home.wall)).text(), /Nothing to save: the draft is the stored wall layout\./);
  const held = await home.draft();
  // The administrator changes the layout meanwhile.
  const admin = await (await home.send("/admin/layout", home.admin)).text();
  assert.equal((await home.post("/admin/layout", pressed(admin, "Save wall layout", { "right.1.size": "medium" }), home.admin)).status, 303);
  for (let count = 1; count <= 5; count++) {
    const stale = await home.save(held, wrongPin);
    assert.equal(stale.status, 409);
    assert.match(await stale.text(), /The wall layout was changed elsewhere after this editor was opened\./);
  }
  assert.deepEqual(home.rightRegion(), defaultRight);

  assert.equal((await home.save(await home.draft(), pin)).status, 303);
  assert.deepEqual(home.rightRegion(), ["upcoming", "agenda"]);
});

test("a draft whose Save got no answer says so through every step, and when the stored layout has changed since, the editor does not say that it was changed elsewhere (#472)", async (t) => {
  const home = await pinHousehold(t);
  const held = await home.draft();
  const admin = await (await home.send("/admin/layout", home.admin)).text();
  assert.equal((await home.post("/admin/layout", pressed(admin, "Save wall layout", { "right.1.size": "medium" }), home.admin)).status, 303);

  const refused = await home.press(held, "Save wall layout", { pin: wrongPin, saveUnanswered: "yes" });
  assert.equal(refused.status, 409);
  const shown = await refused.text();
  assert.match(shown, /The wall layout has changed since this editor was opened\. The change may be the save that got no answer\./);
  assert.doesNotMatch(shown, /elsewhere/);
  // The editor now holds the stored revision: a later change is another's.
  assert.match(shown, /name="saveUnanswered" value=""/);

  assert.match(await (await home.press(held, "Move the navigation bar", { saveUnanswered: "yes" })).text(), /name="saveUnanswered" value="yes"/);
});

test("the fifth consecutive wrong wall PIN from one wall display starts a one-minute refusal period, in which its Save is refused unchecked, while a second paired wall display can still save, and wrong series passwords from the same display did not count towards it", async (t) => {
  const home = await pinHousehold(t);
  // Four wrong series passwords from the wall display, then five wrong PINs, each of which is checked: had the
  // series passwords counted towards the PINs, the first wrong PIN would have started a refusal period.
  for (let count = 1; count <= 4; count++) assert.equal((await home.editSeries({ title: "Cello lesson" }, wrongPassword)).status, 401);
  const draft = await home.draft();
  await home.failPins(5, draft);

  for (const typed of [pin, wrongPin]) {
    const refused = await home.save(draft, typed);
    assert.equal(refused.status, 429, typed);
    assert.equal(refused.headers.get("retry-after"), "60", typed);
    const page = await refused.text();
    assert.equal(page.match(refusalPeriodMessage)?.[1], "1");
    assert.deepEqual(editorFields(page), editorFields(draft));
  }
  assert.deepEqual(home.rightRegion(), defaultRight);

  const second = await home.pairWall();
  assert.equal((await home.save(await home.draft(second), pin, second)).status, 303);
  assert.deepEqual(home.rightRegion(), ["upcoming", "agenda"]);

  // The series password's count is the display's own: the series' correct password is still accepted.
  assert.equal((await home.editSeries({ title: "Cello lesson" }, password)).status, 303);

  const reopened = await (await home.press(await home.editor(), "Remove Up next from the right region")).text();
  home.pass(minute - 1);
  assert.equal((await home.save(reopened, pin)).status, 429);
  home.pass(1);
  assert.equal((await home.save(reopened, pin)).status, 303);
  assert.deepEqual(home.rightRegion(), ["agenda"]);
});

test("a correct wall PIN clears the count of wrong ones", async (t) => {
  const home = await pinHousehold(t);

  await home.failPins(4, await home.draft());
  assert.equal((await home.save(await home.draft(), pin)).status, 303);
  const next = await (await home.press(await home.editor(), "Remove Up next from the right region")).text();
  await home.failPins(4, next);

  assert.equal((await home.save(next, pin)).status, 303);
  assert.deepEqual(home.rightRegion(), ["agenda"]);
});

test("the wall PIN is refused as the password of a series edit and at sign-in, and the administrator password is refused as the wall PIN", async (t) => {
  const home = await pinHousehold(t);

  assert.equal((await home.editSeries({ title: "Cello lesson" }, pin)).status, 401);
  assert.equal((await home.post("/sign-in", { password: pin })).status, 401);
  const refused = await home.save(await home.draft(), password);
  assert.equal(refused.status, 401);
  assert.match(await refused.text(), wrongPinMessage);
  assert.equal((await home.setPin(password)).status, 400);
  assert.deepEqual(home.rightRegion(), defaultRight);
});

test("removing the wall PIN in administration takes Edit layout off the wall display, and the next wall Save stores nothing", async (t) => {
  const home = await pinHousehold(t);
  const draft = await home.draft();
  assert.match(await home.monthView(), editLayout);
  const admin = await (await home.send("/admin", home.admin)).text();
  assert.match(admin, /<button type="submit">Remove wall PIN<\/button>/);

  assert.equal((await home.post("/admin/wall-pin/remove", {}, "")).status, 403);
  assert.ok(home.storedPin());
  const removed = await home.post("/admin/wall-pin/remove", {}, home.admin);
  assert.equal(removed.status, 303);
  assert.equal(removed.headers.get("location"), "/admin?wallPin=removed");

  assert.equal(home.storedPin(), undefined);
  assert.doesNotMatch(await home.monthView(), editLayout);
  const saved = await home.save(draft, pin);
  assert.equal(saved.status, 403);
  assert.match(await saved.text(), /The wall layout is changed in household administration\./);
  assert.deepEqual(home.rightRegion(), defaultRight);
});

test("the calendar page's revision changes when a wall PIN is set or removed, so that a wall display shows Edit layout as it comes and goes", async (t) => {
  const home = await pinHousehold(t, null);
  const revision = async () => (await home.monthView()).match(/data-calendar-revision="([0-9a-f]+)"/)?.[1];
  const snapshot = async () => (await (await home.send("/wall/snapshot?month=2027-06", home.wall)).json()).revision;
  const without = await revision();
  assert.equal(await snapshot(), without);

  await home.setPin(pin);
  const withPin = await revision();
  assert.notEqual(withPin, without);
  assert.equal(await snapshot(), withPin);

  await home.post("/admin/wall-pin/remove", {}, home.admin);
  assert.equal(await revision(), without);
});

test("the wall editor and its posts are refused for an unpaired wall display and a revoked one", async (t) => {
  const home = await pinHousehold(t);
  const draft = await home.draft();
  const buttons = editorButtons(draft).map(({ name }) => name);

  assert.equal((await home.send(wallEditor)).status, 403);
  for (const button of buttons) assert.equal((await home.press(draft, button, { pin }, "")).status, 403, button);

  const management = await (await home.send("/admin", home.admin)).text();
  const displayId = management.match(/name="displayId" value="(\d+)"/)?.[1];
  assert.ok(displayId);
  assert.equal((await home.post("/admin/displays/revoke", { displayId }, home.admin)).status, 303);
  const revoked = await home.send(wallEditor, home.wall);
  assert.equal(revoked.status, 303);
  assert.equal(revoked.headers.get("location"), "/wall");
  for (const button of ["Save wall layout", "Remove Up next from the right region"]) {
    assert.equal((await home.press(draft, button, { pin })).status, 403, button);
  }
  assert.deepEqual(home.rightRegion(), defaultRight);
});

test("a household database from before the wall PIN is brought forward at start with no wall PIN set, and one at its schema version keeps the PIN it holds", async (t) => {
  for (const [version, offered] of [[15, false], [16, true]] as const) {
    const directory = privateDataDirectory(t);
    writeDatabase(directory, recordedDatabase(`schema-version-${version}`));
    const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
    t.after(() => app.close());

    const calendar = await (await app.handle(new Request(origin + "/wall/calendar?month=2027-06", { headers: { Cookie: recordedWall } }))).text();

    assert.equal(editLayout.test(calendar), offered, `schema version ${version}`);
    assert.equal(withDatabase(directory, (database) => prepareWallPin(database).read()) !== undefined, offered, `schema version ${version}`);
    if (!offered) continue;
    // The recorded PIN is 2468, hashed at the recorded cost.
    const editor = await (await app.handle(new Request(origin + wallEditor, { headers: { Cookie: recordedWall } }))).text();
    const turnedOn = await (await app.handle(new Request(origin + wallEditor, {
      method: "POST", headers: { Origin: origin, Cookie: recordedWall }, body: new URLSearchParams(pressed(editor, "Turn off the left region")),
    }))).text();
    const saved = await app.handle(new Request(origin + wallEditor, {
      method: "POST", headers: { Origin: origin, Cookie: recordedWall }, body: new URLSearchParams(pressed(turnedOn, "Save wall layout", { pin: "2468" })),
    }));
    assert.equal(saved.status, 303);
    assert.equal(withDatabase(directory, (database) => prepareWallLayout(database).read()).regions.left.on, false);
  }
});

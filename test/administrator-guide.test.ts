// The administrator guide (#260), docs/guides/administrator-guide.md: each section is followed on a made-up household,
// with requests to the application's handler, and every word the guide shows in bold as a word on the screen is on a
// page that section leads to. Its terms are the glossary's, its links lead somewhere, and what it says of the release
// and the runtime is what the source says. Its commands are held to test/recovery-documentation.test.ts's rule.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { request } from "node:https";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { passwordChangeFields, passwordChangePath } from "../src/admin-view.ts";
import { backupPaths } from "../src/backup-view.ts";
import { idleMinutes, defaultIdleSettings, type IdleSettings } from "../src/browser/idle-settings.ts";
import { idleShows } from "../src/browser/idle-timing.ts";
import { applicationVersion } from "../src/application-version.ts";
import { snapshotLifetime } from "../src/browser/calendar-snapshot.ts";
import { backstopDecides } from "../src/client/display-backstop.ts";
import { runCommand } from "../src/command.ts";
import { listedWaitingDisplays, pairingDurationMinutes, waitingDisplaysPerAddress } from "../src/display-pairing.ts";
import { householdMigrations, migrateHouseholdDatabase } from "../src/household-migrations.ts";
import { largestProfileCount, profileNameLength } from "../src/household-profiles.ts";
import { administratorPasswordLength } from "../src/household.ts";
import type { LogEntry } from "../src/operational-log.ts";
import { startHttpsListener } from "../src/server.ts";
import { wallPinLength } from "../src/wall-pin.ts";
import { administratorGuide } from "./documented-commands.ts";
import { avoidedTermPattern, avoidedTerms } from "./glossary-terms.ts";
import { pressed } from "./layout-editor-form.ts";
import { privateDataDirectory, recordedPasswordCost } from "./recorded-household.ts";
import { minute, origin, password, seriesHousehold, wrongPassword } from "./series-fixture.ts";
import { destination, opened, serverCertificates, setUpBackups } from "./update-household.ts";
import { wrongPasswordLimit } from "../src/wrong-password-limit.ts";

const guide = readFileSync(administratorGuide, "utf8");
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

/** The guide's sections by heading: the text under each second-level heading, its code blocks left out. */
const sections = new Map(guide.replace(/^```[\s\S]*?^```$/gm, "").split(/^## /m).slice(1)
  .map((part) => [part.slice(0, part.indexOf("\n")), part.slice(part.indexOf("\n"))] as const));

/** The words a section shows in bold, which are words on the screen. */
const wordsOnScreen = (text: string) => Array.from(text.matchAll(/\*\*([^*]+)\*\*/g), ([, words]) => words.replace(/\s+/g, " "));

const entities: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"' };
/** What a page shows as text, on one line. */
function textOf(page: string) {
  return page.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, "").replace(/<span class="visually-hidden">[^<]*<\/span>/g, "")
    .replace(/<[^>]+>/g, " ").replace(/&(?:amp|lt|gt|quot);/g, (entity) => entities[entity]).replace(/\s+/g, " ");
}

/** An installation nobody has claimed, and the requests a browser sends to it. */
function installation(t: TestContext) {
  const app = openAdministration({ directory: privateDataDirectory(t), origin, now: () => Date.UTC(2027, 0, 4, 12), passwordCost: 1024 });
  t.after(() => app.close());
  const answered = (path: string, init: RequestInit) => app.handle(new Request(origin + path, init));
  const open = async (path: string, cookie = "") => (await answered(path, { headers: { Cookie: cookie } })).text();
  const post = (path: string, fields: Record<string, string> | [string, string][], cookie = "") =>
    answered(path, { method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields) });
  return { app, open, post };
}

const cookieOf = (response: Response) => response.headers.get("set-cookie")?.split(";")[0] ?? "";

/** Follows the guide, and gives the text of the pages each section leads to, by the section's heading. */
async function followGuide(t: TestContext) {
  const { app, open, post } = installation(t);
  const pages: Record<string, string[]> = {};
  const seen = (heading: string, ...shown: string[]) => (pages[heading] ??= []).push(...shown.map(textOf));

  seen("Claim the household", await open("/setup"));
  assert.equal((await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" })).headers.get("location"), "/sign-in");

  seen("Sign in", await open("/sign-in"));
  const refused = [];
  for (let count = 0; count < 6; count++) refused.push(await (await post("/sign-in", { password: wrongPassword })).text());
  seen("Sign in", refused[0], refused[5]);
  // The made-up administrator signs in at another installation, claimed in the same way, whose count is not used up.
  const home = await seriesHousehold(t);
  const page = async (path: string, cookie = home.admin) => (await home.send(path, cookie)).text();
  const shown = async (path: string, fields: Record<string, string> | [string, string][], cookie = home.admin) => {
    const answer = await home.post(path, fields, cookie);
    const location = answer.headers.get("location");
    return location ? page(location, cookie) : answer.text();
  };
  seen("Sign in", await page("/admin"));

  const profiles = "Add household profiles";
  seen(profiles, await page("/admin"), await shown("/admin/profiles", { name: "Robin", colour: "sky" }));
  const added = await shown("/admin/profiles", { name: "Alex", colour: "moss" });
  seen(profiles, added);
  const profile = added.match(/\/admin\/profiles\/delete\?profile=([^"]+)"/)?.[1] ?? "";
  assert.ok(profile, "Expected the profiles added");
  seen(profiles, await page(`/admin/profiles/edit?profile=${profile}`), await page(`/admin/profiles/delete?profile=${profile}`));

  const calendar = "Decide what wall displays show and may edit";
  seen(calendar, await page("/admin"), await page("/wall/calendar", home.wall),
    await shown("/admin/calendar", { visibility: "public" }), await page("/wall/calendar", home.wall));
  await home.setAccess("public", true);

  const pairing = "Pair a wall display";
  seen(pairing, await page("/wall", ""));
  const display = cookieOf(await home.post("/wall/connect", { serverUrl: origin }));
  const waiting = await page("/wall", display);
  const chosenCode = waiting.match(/<code>([A-F0-9-]+)<\/code>/)?.[1] ?? "";
  seen(pairing, waiting, await page("/admin"), await shown("/admin/displays", { code: "0000-0000-0000" }), await shown("/admin/displays", { chosenCode }),
    await shown("/admin/displays", { chosenCode }));
  const late = cookieOf(await home.post("/wall/connect", { serverUrl: origin }));
  home.pass(pairingDurationMinutes * minute);
  seen(pairing, await page("/wall", late));
  for (let count = 0; count <= waitingDisplaysPerAddress; count++) seen(pairing, await (await home.post("/wall/connect", { serverUrl: origin })).text());

  const series = "The administrator password at a wall display";
  seen(series, (await home.openSeriesForm()).page);
  for (let count = 0; count < 5; count++) assert.equal((await home.editSeries({ title: "Lesson" }, wrongPassword)).status, 401);
  const refusal = await home.editSeries({ title: "Lesson" });
  assert.equal(refusal.status, 429);
  seen(series, await refusal.text());
  home.pass(minute);

  const appearance = "Set each display's theme, effects and idle settings";
  seen(appearance, await page("/admin"));

  const layout = "Arrange the wall layout";
  const editor = await page("/admin/layout");
  const smaller = await shown("/admin/layout", pressed(editor, "Remove Clock from the right region"));
  seen(layout, await page("/admin"), editor, await shown("/admin/layout", pressed(smaller, "Save wall layout")),
    await page("/wall/calendar", home.wall), await shown("/admin/layout/calendar-only", { calendarOnly: "on" }));

  const pin = "Let the wall layout be changed at a wall display";
  seen(pin, await page("/admin"), await shown("/admin/wall-pin", { pin: "86420975" }), await page("/wall/calendar", home.wall));
  const wallEditor = await page("/wall/layout", home.wall);
  const draft = await shown("/wall/layout", pressed(wallEditor, "Turn off the right region"), home.wall);
  seen(pin, wallEditor);
  for (let count = 0; count < 6; count++) seen(pin, await shown("/wall/layout", pressed(draft, "Save wall layout", { pin: "11111" }), home.wall));

  const chores = "Set up chores";
  seen(chores, await page("/admin"), await shown("/admin/chores", { title: "Water the plants", notes: "", assignee: "household", schedule: "daily", date: "" }),
    await page("/admin/chores/overdue"), await page("/admin/chores/history"));

  seen("Backups, restore and updates", await page("/admin"), await shown("/admin/backups/recovery-key", {}));
  seen("Diagnostics, logs and the version", await page("/admin"), await page("/admin/diagnostics"), await page("/about"));
  return pages;
}

test("every word the guide shows as a word on the screen is on a page its section leads to, as a made-up household follows it", async (t) => {
  const followed = await followGuide(t);
  const headings = [...sections].filter(([, text]) => wordsOnScreen(text).length > 0).map(([heading]) => heading);
  assert.deepEqual(Object.keys(followed).filter((heading) => !headings.includes(heading)), [], "Expected the guide to have each section followed");
  const missing = headings.flatMap((heading) => wordsOnScreen(sections.get(heading) ?? "")
    .filter((words) => !(followed[heading] ?? []).some((text) => text.includes(words))).map((words) => `${heading}: ${words}`));
  assert.deepEqual(missing, []);
});

test("the guide names the release it describes and the one runtime, in the words of the release evidence record", () => {
  assert.ok(guide.includes(`This guide describes OpenSkyframe ${applicationVersion.replace(/-dev$/, "")}`), "Expected the release");
  const sentence = read("docs/release/v0.1-evidence-record.md").match(/\*\*Administrator guide's requirements sentence\*\* \(#260\): "([^"]+)"/)?.[1];
  assert.ok(sentence?.includes(`Node.js ${read(".node-version").trim()}`), "Expected the record's sentence to name the pinned version");
  assert.ok(sentence !== undefined && guide.includes(sentence), "Expected the record's sentence on the runtime");
});

/** A section of the guide on one line, without the marks around words on the screen. */
function section(heading: string) {
  const text = sections.get(heading);
  assert.ok(text !== undefined, `Expected a section “${heading}”`);
  return text.replaceAll("**", "").replace(/\s+/g, " ");
}

/** Asserts that a section says something, in these words: a number in them is a whole number there. */
function says(heading: string, words: string) {
  const at = section(heading).indexOf(words);
  assert.ok(at >= 0 && !/\d/.test(section(heading)[at - 1] ?? ""), `Expected “${heading}” to say “${words}”`);
}

test("the limits the guide states are the ones the source holds", () => {
  const { screensaverAfterMinutes, darkAfterMinutes } = defaultIdleSettings;
  says("Claim the household", `Administrator password of ${administratorPasswordLength.min} to ${administratorPasswordLength.max} characters`);
  says("Add household profiles", `Name of up to ${profileNameLength.max} characters`);
  says("Add household profiles", `A household has at most ${largestProfileCount} profiles`);
  says("Pair a wall display", `Then, in your own browser, within ${pairingDurationMinutes} minutes:`);
  says("Pair a wall display", `It shows at most ${listedWaitingDisplays} displays`);
  says("Pair a wall display", `At most ${waitingDisplaysPerAddress} displays wait at once from one address.`);
  says("Pair a wall display", `for up to ${snapshotLifetime / (60 * minute)} hours after its last contact`);
  says("Let the wall layout be changed at a wall display", `enter ${wallPinLength.min} to ${wallPinLength.max} digits`);
  const idle = "Set each display's theme, effects and idle settings";
  says(idle, `minutes since the last touch, from ${idleMinutes.min} to ${idleMinutes.max}.`);
  says(idle, `starts its screensaver after ${screensaverAfterMinutes} minutes and goes dark after ${darkAfterMinutes} minutes`);
});

test("a sign-in ends when the guide says it does: so many hours after the last request, and so many days after it however much it is used", async (t) => {
  const stated = /A sign-in ends (\d+) hours after your last request, and (\d+) days after you signed in/.exec(section("Sign in"));
  assert.ok(stated, "Expected the guide to say when a sign-in ends");
  const [idle, cap] = [Number(stated[1]) * 60 * minute, Number(stated[2]) * 24 * 60 * minute];
  let time = Date.UTC(2027, 0, 4, 12);
  const household = opened(t, privateDataDirectory(t), { now: () => time });
  await household.post("/setup", { setupCode: household.app.setupCode ?? "", password, timezone: "America/Chicago" });
  const signedIn = async (cookie: string) => (await household.send("/admin", cookie)).status === 200;

  const unused = await household.signIn();
  time += idle - 1000;
  assert.ok(await signedIn(unused), "Expected the sign-in to last as long as the guide says");
  time += idle + 1000;
  assert.ok(!await signedIn(unused), "Expected the sign-in to end when the guide says");

  const used = await household.signIn();
  const began = time;
  while (time + idle / 2 < began + cap) {
    time += idle / 2;
    assert.ok(await signedIn(used), "Expected use to keep the sign-in until the guide's last day");
  }
  time = began + cap + 1000;
  assert.ok(!await signedIn(used), "Expected the sign-in to end after the guide's last day");
});

test("a restart of the server signs every browser out, as the guide says", async (t) => {
  const directory = privateDataDirectory(t);
  const before = opened(t, directory);
  await before.post("/setup", { setupCode: before.app.setupCode ?? "", password, timezone: "America/Chicago" });
  const signedIn = await before.signIn();
  assert.equal((await before.send("/admin", signedIn)).status, 200);
  before.close();
  assert.notEqual((await opened(t, directory).send("/admin", signedIn)).status, 200, "Expected the sign-in to end with the restart");
  says("Sign in", "Restarting the server signs every browser out.");
});

test("a refusal period begins and lengthens as the guide says", () => {
  let time = 0;
  const limit = wrongPasswordLimit(() => time);
  const periods: number[] = [];
  let first = 0;
  for (let wrong = 1; periods.length < 6; wrong++) {
    limit.countWrongPassword("sign-in");
    const left = limit.refusalPeriodLeft("sign-in") / minute;
    if (left > 0) periods.push(left);
    if (left > 0 && first === 0) first = wrong;
    time += left * minute;
  }
  const [one, ...longer] = [...new Set(periods)];
  const inWords = ["no", "one", "two", "three", "four", "five", "six"];
  says("Sign in", `After ${inWords[first]} wrong passwords in a row, a refusal period begins: sign-in is refused for ${inWords[one]} minute, even with the correct password.`);
  says("Sign in", `starts a longer one, of ${longer.slice(0, -1).join(", ")} and then ${longer.at(-1)} minutes`);
  says("The administrator password at a wall display", `After ${inWords[first]} wrong passwords in a row at one wall display, a refusal period begins there`);
  says("Let the wall layout be changed at a wall display", `After ${inWords[first]} wrong PINs in a row at one wall display`);
});

test("each calendar visibility shows on the wall what the guide says of it, and a new household has the one the guide says", async (t) => {
  const home = await seriesHousehold(t);
  const administration = await (await home.send("/admin", home.admin)).text();
  const labels = Array.from(administration.matchAll(/<option value="(public|busy-only|hidden)"[^>]*>([^<]+)<\/option>/g), ([, value, label]) => ({ value, label }));
  assert.equal(labels.length, 3);
  for (const { value, label } of labels) {
    await home.setAccess(value, false);
    const shown = await home.monthView("2027-05");
    const what = shown.includes("Family picnic") ? "shows each event with everything entered for it"
      : /<ul class="events">\s*<li/.test(shown) ? "shows when something is on, and nothing about what it is" : "leaves the calendar's events out";
    says("Decide what wall displays show and may edit", `- ${label} ${what}.`);
  }

  const { open, post, app } = installation(t);
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const fresh = await open("/admin", cookieOf(await post("/sign-in", { password })));
  const chosen = fresh.match(/<select name="visibility"[\s\S]*?<option value="[^"]*" selected>([^<]+)</)?.[1];
  assert.equal(section("Decide what wall displays show and may edit").match(/- ([^-]+?) shows [^-]*A new household starts with this\./)?.[1], chosen);
  assert.doesNotMatch(fresh, /name="wallEditing" checked/);
  says("Decide what wall displays show and may edit", "It is off in a new household");
});

/** The numbered steps of a section, in order, each on one line. */
function stepsOf(heading: string) {
  const steps = Array.from((sections.get(heading) ?? "").matchAll(/^(\d+)\. (.+)$/gm), ([, number, step]) => ({ number: Number(number), step }));
  // A section can have more than one list: each begins at 1.
  assert.deepEqual(steps.map(({ number }) => number), steps.map(({ number }, index) => number === 1 ? 1 : steps[index - 1]?.number + 1), `Expected the steps of “${heading}” numbered in order`);
  return steps.map(({ step }) => step);
}

test("the steps that claim a household, pair a wall display and set up backups are all there, in the order the pages ask for them", async (t) => {
  // What each step must name, in order. The pages' own order is followed below.
  const asked = {
    "Claim the household": ["Claim this installation", "Setup code", "Administrator password", "Household timezone", "Create administrator"],
    "Pair a wall display": ["trust the server's certificate", "cookies and site data", "`/wall`", "Connect display", "choose **Approve** beside the one that the wall display shows"],
    "Backups, restore and updates": ["Set up backups", "Save the recovery key", "Confirm recovery key", "Copy the `pre-update` archive off the server", "Keep the old server", "Restore the archive onto a fresh server"],
  };
  for (const [heading, names] of Object.entries(asked)) {
    const steps = stepsOf(heading);
    assert.equal(steps.length, names.length, `Expected ${names.length} steps in “${heading}”`);
    names.forEach((name, index) => assert.ok(steps[index].includes(name), `Expected step ${index + 1} of “${heading}” to name “${name}”`));
  }

  const home = await seriesHousehold(t);
  // A waiting display is approved under the headings the step names.
  await home.post("/wall/connect", { serverUrl: origin });
  const beforeChoice = (await (await home.send("/admin", home.admin)).text()).split('name="chosenCode"')[0];
  const [under, within] = ["h3", "h2"].map((level) => Array.from(beforeChoice.matchAll(new RegExp(`<${level}[^>]*>([^<]+)</${level}>`, "g")), ([, words]) => words).at(-1));
  assert.ok(stepsOf("Pair a wall display")[4].startsWith(`Under **${under}**, in Household administration's **${within}**, compare the codes`), `Expected the display approved under “${under}”, in “${within}”`);

  // Nothing is stored before the recovery key is typed back, as the guide warns.
  const administration = async () => textOf(await (await home.send("/admin", home.admin)).text());
  const recoveryKey = (await (await home.post("/admin/backups/recovery-key", {}, home.admin)).text()).match(/<code class="recovery-key">([^<]+)</)?.[1] ?? "";
  assert.match(await administration(), /Backups are not set up\./);
  says("Backups, restore and updates", `Backups are on only after step ${stepsOf("Backups, restore and updates").findIndex((step) => step.includes("Confirm recovery key")) + 1}. If you stop earlier, nothing is stored`);
  await home.post("/admin/backups/recovery-key/confirm", { recoveryKey }, home.admin);
  assert.match(await administration(), /Backups are set up\./);
});

/** Changes the administrator password as the guide's steps do, and gives the cookie the browser goes on with. */
async function changePassword(household: ReturnType<typeof opened>, cookie: string, next: string, current = password) {
  const changed = await household.post(passwordChangePath, { [passwordChangeFields.current]: current, [passwordChangeFields.next]: next, [passwordChangeFields.again]: next }, cookie);
  assert.equal(changed.status, 303, await changed.text());
  return cookieOf(changed);
}

test("a changed administrator password counts at once, signs every other browser out and leaves the rest as the guide says, and a reset on the server stores another", async (t) => {
  const directory = privateDataDirectory(t);
  const household = opened(t, directory);
  await household.post("/setup", { setupCode: household.app.setupCode ?? "", password, timezone: "America/Chicago" });
  const [mine, other] = [await household.signIn(), await household.signIn()];
  const display = cookieOf(await household.post("/wall/connect", { serverUrl: origin }));
  const code = (await (await household.send("/wall", display)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1] ?? "";
  assert.equal((await household.post("/admin/displays", { code }, mine)).status, 303);
  const changedTo = "another garden night lamp";
  const goesOn = await changePassword(household, mine, changedTo);
  const status = async (cookie: string) => (await household.send("/admin", cookie)).status;
  assert.equal(await status(goesOn), 200);
  assert.notEqual(await status(other), 200);
  says("Sign in", "Every other browser is signed out, and yours stays signed in.");
  assert.equal((await household.send("/wall/calendar", display)).status, 200);
  says("Sign in", "the wall displays stay paired");
  assert.equal((await household.post("/sign-in", { password })).status, 401);
  assert.equal((await household.post("/sign-in", { password: changedTo })).status, 303);
  says("Sign in", "The new password counts at once, at sign-in and at every wall display.");
  says("Sign in", `Type the New password, of ${administratorPasswordLength.min} to ${administratorPasswordLength.max} characters,`);
  assert.deepEqual(stepsOf("Sign in").map(wordsOnScreen), [["Administrator password"], ["Current password"], ["New password", "New password again"], ["Change password"]]);

  const reset = (log: LogEntry[]) => runCommand(["reset-administrator-password"], {
    input: Readable.from(["a third garden night lamp\n"]), environment: { OPENSKYFRAME_DATA_DIR: directory }, passwordCost: recordedPasswordCost, log: (entry) => log.push(entry),
  });
  assert.equal((await reset([])).status, 1, "Expected no reset while the server runs");
  household.close();
  const printed: LogEntry[] = [];
  const done = await reset(printed);
  assert.equal(done.status, 0, done.output);
  // The command's line is its own, for the terminal, as the guide says of the log.
  assert.deepEqual(printed.map(({ step }) => step), ["reset-administrator-password"]);
  const after = opened(t, directory);
  assert.equal((await after.post("/sign-in", { password: changedTo })).status, 401);
  assert.equal((await after.post("/sign-in", { password: "a third garden night lamp" })).status, 303);
  assert.equal((await after.send("/wall/calendar", display)).status, 200);
  says("Sign in", "sets a new one there, with the server stopped");
  says("Sign in", "Everything else in the household stays as it was.");
});

test("a restore undoes what the guide says it undoes, and brings back the administrator password of the archive", async (t) => {
  const from = privateDataDirectory(t);
  const asked: LogEntry[] = [];
  const before = opened(t, from, { log: (entry) => asked.push(entry) });
  await before.post("/setup", { setupCode: before.app.setupCode ?? "", password, timezone: "America/Chicago" });
  const recoveryKey = await setUpBackups(before);
  const admin = await before.signIn();
  type Household = typeof before;
  /** Pairs a wall display and gives its cookie. */
  const pair = async (household: Household, cookie: string) => {
    const display = cookieOf(await household.post("/wall/connect", { serverUrl: origin }));
    const code = (await (await household.send("/wall", display)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1] ?? "";
    assert.equal((await household.post("/admin/displays", { code }, cookie)).status, 303);
    return display;
  };
  /** The administration page's settings of its one wall display, as they are chosen now. */
  const settings = async (household: Household, cookie: string) =>
    Array.from((await (await household.send("/admin", cookie)).text()).matchAll(/<option value="([^"]+)" selected>|name="(?:screensaverAfter|darkAfter|nightFrom|nightTo)"[^>]* value="([^"]*)"/g), ([, choice, minutes]) => choice ?? minutes);
  const display = await pair(before, admin);
  const asPaired = await settings(before, admin);
  await before.post("/admin/profiles", { name: "Robin", colour: "sky" }, admin);
  await before.post("/admin/displays/appearance", { displayId: "1", theme: "dark", effects: "reduced" }, admin);
  await before.post("/admin/displays/idle", { displayId: "1", whenIdle: "dark", screensaverAfter: "20", darkAfter: "30", nightFrom: "22:00", nightTo: "06:00" }, admin);
  assert.notDeepEqual(await settings(before, admin), asPaired);
  const filter = async (household: Household, cookie: string) => (await (await household.send("/wall/calendar?month=2027-06", cookie)).text()).match(/<form[^>]*action="\/wall\/profile-filter[?"][\s\S]*?<\/form>/)?.[0];
  const showingAll = await filter(before, display);
  assert.ok(showingAll, "Expected a profile filter");
  const hide = showingAll.match(/<button[^>]*name="(hide)" value="([^"]+)"/);
  assert.ok(hide, "Expected a profile to hide");
  await before.post("/wall/profile-filter", { month: "2027-06", [hide[1]]: hide[2] }, display);
  assert.notEqual(await filter(before, display), showingAll);
  assert.equal((await before.post("/admin/backups", {}, admin)).status, 303);
  await before.post(backupPaths.checkRecoveryKey, { recoveryKey }, admin);
  await before.post(backupPaths.useDestination, {}, admin);
  assert.deepEqual(["backup", "recovery-key-check", "destination-confirmation"].filter((step) => !asked.some((entry) => entry.step === step)), []);
  // A change made after the archive: the restore brings the password from before it back, with which the test signs in below.
  await changePassword(before, admin, "another garden night lamp");
  says("Diagnostics, logs and the version", "It holds the outcome of each recovery key check and of each time you confirm the backup destination too");
  before.close();

  const to = privateDataDirectory(t);
  const archive = join(destination(from), readdirSync(destination(from)).find((name) => name.endsWith(".age")) ?? "");
  const [printed, logged]: [LogEntry[], LogEntry[]] = [[], []];
  const restored = await runCommand(["restore", archive], {
    input: Readable.from([recoveryKey + "\n"]), environment: { OPENSKYFRAME_DATA_DIR: to }, log: (entry) => printed.push(entry),
  });
  assert.equal(restored.status, 0, restored.output);
  const after = opened(t, to, { log: (entry) => logged.push(entry) });
  // The command's own lines hold the restore, and the log of the server started after it does not.
  assert.ok(printed.some(({ step }) => step === "restore"));
  assert.deepEqual([...new Set(logged.map(({ step }) => step))], ["start"]);
  says("Diagnostics, logs and the version", "Two things are not in it: - The restore, password reset and update commands, with the backup taken before an update, write their lines to the terminal you run them in.");
  const heading = "Backups, restore and updates";

  assert.notEqual((await after.send("/admin", admin)).status, 200, "Expected the old sign-in to open nothing");
  const again = await after.signIn();
  says(heading, "- Every browser signs in again, with the administrator password the household had when the archive was made. If that is an old one, change it again.");
  says("Sign in", "A backup archive keeps the password the household had when the archive was made, and restoring it brings that password back.");
  assert.notEqual((await after.send("/wall/calendar", display)).status, 200, "Expected the old display pairing to open nothing");
  const newlyPaired = await pair(after, again);
  assert.deepEqual(await settings(after, again), asPaired);
  assert.equal(await filter(after, newlyPaired), showingAll);
  says(heading, "- Each wall display is paired again. Its theme, effects and idle settings are set again, and its profile filter, which is chosen at the display, hides nobody until it is chosen again.");
  says(heading, "- Each integration needs fresh authorization. A backup archive carries no live credentials, and not the key of the integration secret store.");
  says(heading, "- The fresh server has a certificate authority of its own.");
});

test("a refused code leaves the wall showing what the guide says to look for, and the guide has nobody approve a display whose code the wall does not show", async (t) => {
  let time = Date.UTC(2027, 0, 4, 12);
  const household = opened(t, privateDataDirectory(t), { now: () => time });
  await household.post("/setup", { setupCode: household.app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = await household.signIn();
  const display = cookieOf(await household.post("/wall/connect", { serverUrl: origin }));
  const wall = async (cookie = display) => textOf(await (await household.send("/wall", cookie)).text());
  const heading = "Pair a wall display";

  const waiting = await wall();
  assert.equal((await household.post("/admin/displays", { code: "0000-0000-0000" }, admin)).status, 400);
  assert.equal(await wall(), waiting, "Expected a wrong code to leave the wall's own code as it was");
  says(heading, "If it shows a code, compare it and approve that one.");
  time += pairingDurationMinutes * minute;
  assert.match(await wall(), /Pairing code expired.*Show a new code/s);
  says(heading, "If it shows Pairing code expired, choose Show a new code there and approve that one.");
  assert.equal((await household.post("/wall/pairing-code", {}, display)).status, 303);
  assert.match(await wall(), /Pair this wall display/);
  assert.notEqual(await wall(), waiting, "Expected another code");
  assert.match(await wall(""), /Connect this wall display/);
  says(heading, "If it shows Connect this wall display, enter the Server URL again and choose Connect display there for a new code.");

  says(heading, "Approve no display whose code the wall does not show");
  says(heading, "Approve those of your own displays that wait");
  assert.doesNotMatch(section(heading), /\bapprove (?:all|any|every|each|the ones)\b/i);
});

test("a wall display's night hours do what the guide says, and a kiosk whose page is silent switches its screen off as much later as it says", () => {
  const heading = "Set each display's theme, effects and idle settings";
  const at = (time: string) => Date.parse(`2027-06-${time}:00-05:00`);
  const settings: IdleSettings = { ...defaultIdleSettings, nightHours: { from: "22:00", to: "06:00", timezone: "America/Chicago" } };
  const shows = (now: number, lastTouch: number) => idleShows({ now, lastTouch, hidden: false, settings }).shows;
  assert.equal(defaultIdleSettings.nightHours, undefined);
  says(heading, "A new display has no night hours");
  assert.equal(shows(at("10T22:00") - 1, at("10T21:45")), "screensaver");
  assert.equal(shows(at("10T22:00"), at("10T21:45")), "dark");
  says(heading, "no screensaver starts, and one that is running goes dark as they begin");
  const untouched = [1, 2, 3, 4, 5].find((minutes) => shows(at("10T23:00") + minutes * minute, at("10T23:00")) === "dark");
  says(heading, `the display is dark after ${untouched} minutes without a touch`);
  assert.equal(shows(at("11T06:00"), at("10T21:45")), "calendar");
  says(heading, "When they end, the calendar comes back without a touch");
  assert.equal(shows(at("10T23:30"), at("10T23:30")), "calendar");
  says(heading, "a touch still brings the calendar back");
  says(heading, "A touch brings the calendar back and does nothing else.");
  // The times above are 22:00 and 6:00 in Chicago, which are other times in UTC.
  says(heading, "They are times in the household timezone, by the server's clock");

  const decided = (idleFor: number) => backstopDecides({
    sinceInput: idleFor * minute, sinceHeard: undefined, now: at("10T12:00"), settings: { darkAfterMinutes: 30, nightHours: null }, savedIdleMinutes: 0, screen: "on", nightSince: false,
  });
  const later = [0, 1, 2, 3, 4, 5].find((minutes) => decided(30 + minutes) === "power off");
  says(heading, `as with the server lost, the screen goes off about ${later} minutes later`);
});

test("an earlier version does not open a household database that a later one changed, as the guide warns of going back after an update", () => {
  const database = new DatabaseSync(":memory:");
  migrateHouseholdDatabase(database);
  const nightHours = householdMigrations.findIndex(({ name }) => name === "night hours");
  assert.throws(() => migrateHouseholdDatabase(database, householdMigrations.slice(0, nightHours)), /Start the version of OpenSkyframe that last opened it/);
  database.close();
  const heading = "Backups, restore and updates";
  says(heading, "An update that has completed cannot be undone in place.");
  says(heading, "an earlier version does not open a database that a later one has changed");
  says(heading, "What the household entered since the update is not in it.");
  assert.doesNotMatch(section(heading), /\bcan be undone\b|\bnothing is lost\b/i);
});

test("the server's log holds as many failed requests in a minute as the guide says, each with its path and the kind of error", async (t) => {
  const { certPath, keyPath, caPath } = serverCertificates();
  const logged: LogEntry[] = [];
  const listener = await startHttpsListener({ host: "127.0.0.1", port: 0, certPath, keyPath, now: () => 0, log: (entry) => logged.push(entry) }, () => ({
    handle: () => Promise.reject(new TypeError("Family picnic")), close: () => {},
  }));
  t.after(() => listener.close());
  for (let count = 0; count < 25; count++) {
    await new Promise<void>((resolve, reject) => {
      request(`${listener.origin}${count === 1 ? "/Robin" : "/wall/calendar?month=2027-06"}`, { ca: readFileSync(caPath) }, (answer) => answer.resume().on("end", resolve)).on("error", reject).end();
    });
  }
  const failed = logged.filter((entry) => entry.step === "request" && entry.outcome === "failed");
  assert.deepEqual(failed[0], { step: "request", outcome: "failed", path: "/wall/calendar", status: 500, error: "TypeError" });
  assert.deepEqual(failed[1], { ...failed[0], path: "not-served" });
  assert.equal(failed.length, 20);
  says("Diagnostics, logs and the version", "It holds each request that failed (at most twenty in each counted minute), with its path, or `not-served` for an address the server does not have, and usually the kind of error.");
});

test("the guide uses no term the glossary says to avoid", () => {
  const prose = guide.replace(/^```[\s\S]*?^```$/gm, "").replace(/`[^`]*`/g, "").replace(/\]\([^)]*\)/g, "]");
  assert.deepEqual(Array.from(prose.matchAll(avoidedTermPattern(avoidedTerms())), ([term]) => term), []);
});

/** The anchor GitHub gives a heading. */
const anchorOf = (heading: string) => heading.toLowerCase().replace(/[^\w\s-]/g, "").trim().replace(/\s/g, "-");

test("every link of the guide leads to a file of the repository, and to a heading it has, and the README links to the guide", () => {
  const links = Array.from(guide.matchAll(/\]\(([^)]+)\)/g), ([, target]) => target);
  assert.ok(links.length > 0);
  for (const target of links) {
    if (/^https:/.test(target)) continue;
    const [path, anchor] = target.split("#");
    const file = path ? new URL(path, administratorGuide) : administratorGuide;
    assert.ok(existsSync(file), target);
    if (anchor === undefined) continue;
    const headings = Array.from(readFileSync(file, "utf8").matchAll(/^#+ (.+)$/gm), ([, heading]) => anchorOf(heading));
    assert.ok(headings.includes(anchor), `${target}: no such heading`);
  }
  assert.ok(read("README.md").includes("(docs/guides/administrator-guide.md)"), "Expected the README to link to the guide");
});

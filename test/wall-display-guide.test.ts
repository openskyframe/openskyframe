// The wall display guide (docs/guides/wall-display.md, #261), which the About page names: that the words it quotes from
// the screens are words a screen shows, that its links lead somewhere, that it names the release it describes and that
// it uses no term the glossary avoids. The steps that change something are followed as the guide gives them, on a made-up
// household, and its numbers and the statements that would mislead somebody are held to what the application does.
// Whether the rest is right and clear is for a person at a wall display to say.
//
// Rewording a passage that a test here covers breaks that test on purpose, also when the new words are right: somebody
// then compares them with what the application does. If the guide still tells the truth, change the words the test looks
// for. If the application has changed, change the guide with it. Never take a check away to have the test pass.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { wallDisplayGuide } from "../src/about-view.ts";
import { allDayScrollsAway } from "../src/browser/all-day-room.ts";
import { snapshotLifetime } from "../src/browser/calendar-snapshot.ts";
import { draftLifetime, eventDrafts } from "../src/browser/event-drafts.ts";
import { openEventPanel, type PanelWindow } from "../src/browser/event-panel-browser.ts";
import { defaultIdleSettings } from "../src/browser/idle-settings.ts";
import { startIdleDisplay } from "../src/browser/idle-display.ts";
import { inMemoryInputs, inMemoryLayer, inMemoryPage, inMemoryScreen, inMemoryScreensaver } from "../src/browser/idle-display-memory.ts";
import { idleShows } from "../src/browser/idle-timing.ts";
import { inMemoryClock, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";
import { calendarRetryInterval } from "../src/browser/wall-connection-timing.ts";
import { monthNeverScrollsIn, moreOnDateName, wallHooks } from "../src/browser/wall-markup.ts";
import { writePauseMessage } from "../src/updates.ts";
import { pairingDurationMinutes } from "../src/display-pairing.ts";
import { wrongPasswordLimit } from "../src/wrong-password-limit.ts";
import { avoidedTermPattern, avoidedTerms } from "./glossary-terms.ts";
import { householdWith } from "./profiles-fixture.ts";
import { datesShowing, lesson, linksOf, minute, origin, password, postedBy, withFields } from "./series-fixture.ts";

const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const guide = read(wallDisplayGuide);

/** The words the guide says are on a screen: what is in bold, but for the words that open a paragraph or an item as its heading. */
function quotedWords() {
  const withoutHeadings = guide.replace(/^(?:- )?\*\*[^*]+[.:,]\*\*/gm, "").replace("Words in **bold** are", "");
  return [...new Set(Array.from(withoutHeadings.matchAll(/\*\*([^*]+)\*\*/g), ([, words]) => words))];
}

/** What a page shows and names its controls: its text and its accessible names, with their characters as they are read. */
function shownText(html: string) {
  const names = Array.from(html.matchAll(/aria-label="([^"]*)"/g), ([, name]) => name);
  return [html.replace(/<(script|style)[\s\S]*?<\/\1>/g, "").replace(/<[^>]+>/g, "\n"), ...names].join("\n")
    .replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");
}

test("every word the wall display guide quotes from a screen is on a page as it is served, or in what a wall page's script says", async (t) => {
  // The recorded wall pages are what the application renders now: test/wall-contract.test.ts compares them.
  const recorded = readdirSync(new URL("test/recorded/wall-pages/", root)).map((name) => shownText(read(`test/recorded/wall-pages/${name}`)));
  const said = readdirSync(new URL("src/browser/", root)).filter((name) => name.endsWith(".ts"))
    .flatMap((name) => Array.from(read(`src/browser/${name}`).matchAll(/"((?:[^"\\\n]|\\.)*)"/g), ([, words]) => words.replaceAll("\\u00b7", "\u00b7")));
  const home = await householdWith(t, "Robin", "Sam");
  const administration = await Promise.all(["/admin", "/admin/chores", "/admin/profiles"].map(async (path) => {
    const page = await home.send(path, home.admin);
    assert.equal(page.status, 200, path);
    return shownText(await page.text());
  }));
  const saved = await home.add({ title: "Dentist" });
  const receipt = shownText(await (await home.send(saved.headers.get("location") ?? "", home.wall)).text());
  const screens = [...recorded, ...said, ...administration, receipt, writePauseMessage].join("\n");

  const quoted = quotedWords();
  assert.ok(quoted.length > 80, `Expected the guide to quote the screens, and found ${quoted.length} quotations`);
  assert.deepEqual(quoted.filter((words) => !screens.includes(words)), []);
});

test("the wall display guide's links lead to its own headings or to files of the repository", () => {
  const headingsOf = (markdown: string) => Array.from(markdown.matchAll(/^#+ (.+)$/gm), ([, heading]) => heading.toLowerCase().replace(/[^\w\s-]/g, "").replace(/\s/g, "-"));
  const links = Array.from(guide.matchAll(/\]\(([^)]+)\)/g), ([, address]) => address);
  assert.ok(links.length > 0);
  assert.deepEqual(links.filter((address) => {
    const [path, heading] = address.split("#");
    const file = new URL(path, new URL(wallDisplayGuide, root));
    return !existsSync(file) || heading !== undefined && !headingsOf(readFileSync(file, "utf8")).includes(heading);
  }), []);
  assert.ok(links.includes("administrator-guide.md"));
  assert.match(read("docs/guides/administrator-guide.md"), /\]\(wall-display\.md\)/);
});

test("the wall display guide names the release it describes, the one the package manifest is at", () => {
  const { version } = JSON.parse(read("package.json")) as { version: string };
  assert.ok(guide.includes(`It describes OpenSkyframe v${version.split(".").slice(0, 2).join(".")}.`), version);
});

test("the wall display guide uses no term the glossary says to avoid", () => {
  assert.deepEqual(Array.from(guide.matchAll(avoidedTermPattern(avoidedTerms())), ([term]) => term), []);
});

test("the wall display guide says that only the calendar is kept while disconnected, and what the widgets for chores, shared lists and meals say until the server is reached again", () => {
  const section = guide.split(/^## /m).find((part) => part.startsWith("When the connection is lost\n")) ?? "";
  assert.match(section, /the calendar is the only thing the wall display keeps\./);
  assert.match(section, /The widgets for chores, shared lists and meals say \*\*Unavailable while disconnected\*\*.* until the server is reached again\./);
});

/** What the guide says under a heading, or in the paragraph, item or sentence that starts with the words given. */
function passage(start: string) {
  const line = guide.split("\n").find((each) => each.replace(/^(?:- |\d\. )/, "").startsWith(start));
  assert.ok(line, `Expected a passage that starts with: ${start}`);
  return line;
}

/** A passage's sentence that has the words given. */
function sentence(start: string, words: string) {
  const found = passage(start).split(/(?<=\.) /).find((each) => each.includes(words));
  assert.ok(found, `Expected “${words}” in: ${passage(start)}`);
  return found;
}

const inBold = (text: string) => Array.from(text.matchAll(/\*\*([^*]+)\*\*/g), ([, words]) => words);
const inWords = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
type Household = Awaited<ReturnType<typeof householdWith>>;
const month = "/wall/calendar?month=2027-06";
const opened = async (home: Household, path: string, display = home.wall) => (await home.send(path, display)).text();

/** Presses the button that shows the words given, of the thing named if one is, with the changes typed into its form first. */
async function press(home: Household, page: string, words: string, { of = "", typed = {}, display = home.wall }: { of?: string; typed?: Record<string, string>; display?: string } = {}) {
  for (const [, attributes, content] of page.matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/g)) {
    for (const [, button, markup] of content.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)) {
      if (shownText(markup).trim() !== words || !button.includes(of)) continue;
      const { path, fields } = postedBy(`<form method="post" action="${attributes.match(/ action="([^"]+)"/)?.[1]}">${content}</form>`);
      const own = button.match(/ name="([^"]+)" value="([^"]*)"/);
      const answer = await home.post(path, [...withFields(fields, typed), ...(own ? [[own[1], own[2]] as [string, string]] : [])], display);
      return { status: answer.status, page: answer.status === 303 ? await opened(home, answer.headers.get("location") ?? "", display) : await answer.text() };
    }
  }
  return assert.fail(`Expected a button “${words}”`);
}

/** Does what a sentence of the guide says from a page on: follows each link and presses each button it names, in its order, and types the administrator password where it says so. */
async function follow(home: Household, from: string, said: string, change: Record<string, string> = {}) {
  let page = await opened(home, from);
  const typed = { ...change };
  for (const words of inBold(said)) {
    const link = linksOf(page).find(({ name }) => name === words);
    if (link) page = await opened(home, link.href);
    else if (words === "Administrator password") {
      assert.ok(page.includes(words), `Expected a field “${words}”`);
      typed.password = password;
    } else ({ page } = await press(home, page, words, { typed }));
  }
}

test("the wall display guide's steps change and delete a single event, one occurrence and the entire series, and make an event repeat", async (t) => {
  const home = await householdWith(t);
  const shown = async (title: string) => datesShowing(await opened(home, month), title);
  await home.add({ title: "Dentist" });
  const { details } = await home.addressesOf("Dentist");

  await follow(home, details, passage("To change it, tap **Edit**"), { title: "Checkup" });
  assert.equal((await shown("Checkup")).length, 1);
  await follow(home, details, sentence("**Turn a single event into a series.**", "**Make this repeat**").replace("**Turn a single event into a series.**", ""), { repeats: "daily" });
  assert.ok((await shown("Checkup")).length > 1, "Expected a series");

  await home.add({ title: "Errand" });
  await follow(home, (await home.addressesOf("Errand")).details, passage("To delete it, tap **Delete**"));
  assert.deepEqual(await shown("Errand"), []);

  const occurrence = "**Change or delete one occurrence.**";
  await follow(home, home.addresses(lesson, "2027-06-14").details, sentence(occurrence, "**Edit this occurrence**"), { title: "Recital" });
  assert.deepEqual(await shown("Recital"), ["2027-06-14"]);
  await follow(home, home.addresses(lesson, "2027-06-17").details, sentence(occurrence, "**Delete this occurrence**"));
  assert.ok(!(await shown("Piano lesson")).includes("2027-06-17"));
  assert.match(passage(occurrence), /Only that occurrence changes, and no password is needed\./);

  const series = "**Change or delete the entire series.**";
  await follow(home, home.addresses(lesson, "2027-06-21").details, sentence(series, "**Edit entire series**"), { title: "Violin lesson" });
  assert.ok((await shown("Violin lesson")).length > 1);
  await follow(home, home.addresses(lesson, "2027-06-21").details, sentence(series, "**Delete entire series**"));
  assert.deepEqual(await shown("Violin lesson"), []);
});

test("the wall display guide's words for a shared list's buttons do what it says of each, and a list is deleted only with the password", async (t) => {
  const home = await householdWith(t);
  let { page } = await press(home, await opened(home, "/wall/lists"), inBold(passage("**Make a list:**")).at(-1) ?? "", { typed: { name: "Shopping" } });
  for (const text of ["Milk", "Bread"]) ({ page } = await press(home, page, inBold(passage("**Add an item:**")).at(-1) ?? "", { typed: { text } }));
  const checked = () => page.split("<h2>Checked items</h2>")[1]?.includes(">Milk<") ?? false;

  const [, checks, , unchecks] = inBold(passage("**Check an item off:**"));
  ({ page } = await press(home, page, checks, { of: "Milk" }));
  assert.ok(checked(), `Expected “${checks}” to check the item off`);
  ({ page } = await press(home, page, unchecks, { of: "Milk" }));
  assert.ok(!checked() && page.includes(">Milk<"), `Expected “${unchecks}” to put the item back`);
  ({ page } = await press(home, page, inBold(sentence("**Change or remove an item:**", "at once"))[0], { of: "Milk" }));
  assert.ok(!page.includes(">Milk<"), "Expected the item removed at once");

  const deletion = passage("**Delete the list:**");
  const confirmation = linksOf(page).find(({ name }) => name === inBold(deletion)[1]);
  assert.ok(confirmation);
  assert.match(await opened(home, confirmation.href), / name="password"/);
  assert.match(deletion, /This needs the administrator password/);
});

test("the wall display guide's numbers are the application's", async (t) => {
  const hour = 60 * minute;
  assert.match(guide, new RegExp(`^After ${snapshotLifetime / hour} hours without the server, the snapshot is cleared`, "m"));
  assert.match(passage("**Cancel** closes the form"), new RegExp(`keeps what you typed for up to ${draftLifetime / hour} hours:`));
  assert.equal(defaultIdleSettings.whenIdle, "both");
  assert.match(passage(`**After ${defaultIdleSettings.screensaverAfterMinutes} minutes,**`), /a moving picture of your calendar/);
  assert.match(passage(`**After ${defaultIdleSettings.darkAfterMinutes / 60} hours,**`), /the screen goes black/);

  let now = 0;
  const limit = wrongPasswordLimit(() => now);
  const periods: number[] = [];
  let wrong = 0;
  while (periods.length < 10) {
    limit.countWrongPassword("wall");
    const period = limit.refusalPeriodLeft("wall");
    if (periods.length === 0) wrong++;
    if (period) periods.push(period / minute);
    now += period;
  }
  assert.equal(periods[0], 1);
  assert.match(guide, new RegExp(`^After ${inWords[wrong]} wrong passwords in a row, the wall display refuses the password for a minute, .* up to ${Math.max(...periods)} minutes\\.`, "m"));

  const home = await householdWith(t);
  const [next] = (await opened(home, "/wall/calendar?view=agenda&date=2027-06-01")).match(/2027-06-\d\d(?="[^>]*>(?:<[^>]*>)*Next)/) ?? [];
  const weeks = inWords[(Date.parse(next ?? "") - Date.UTC(2027, 5, 1)) / (7 * 24 * hour)];
  assert.match(passage("| **Agenda**"), new RegExp(`\\| ${weeks} weeks,`, "i"));
  assert.match(passage("The arrows go back or on"), new RegExp(`by one month, week, day or ${weeks} weeks\\.`));

  // As many rows of all-day events as the guide says are all drawn, and one more event has the rest counted.
  const week = "/wall/calendar?view=week&date=2027-06-08";
  const counted = async () => (await opened(home, week)).match(/<a href="([^"]+)"[^>]*><span>\d+ more<\/span>/)?.[1];
  let drawn = 0;
  while (!await counted()) {
    assert.ok(drawn++ < 10);
    await home.add({ title: `Trip ${drawn}`, kind: "all-day", date: "2027-06-08", endDate: "2027-06-08", lastDate: "2027-06-08" });
  }
  const full = passage("In the week view, up to");
  assert.match(full, new RegExp(`up to ${inWords[drawn - 1]} rows of all-day events fit`));
  assert.match(await counted() ?? "", /view=day/);
  assert.match(full, /or among the hours, opens the day\./);
});

test("the wall display guide says truly what a full day counts, when the month has to be scrolled, and when all-day events scroll away with the hours", () => {
  // What is drawn on a date, and that meals give way before events, is told in test/text-size-fit.test.ts.
  assert.equal(moreOnDateName(1, 1), "+2 more: 1 event and 1 meal");
  const month = passage('In the month view, "+2 more"');
  assert.match(month, /two things did not fit: events, or meals if the calendar shows them\. Meals make room first,/);
  // Full HD at the browser's own text size of 16 px.
  assert.equal(monthNeverScrollsIn, `(width >= ${1920 / 16}rem) and (height >= ${1080 / 16}rem)`);
  assert.match(month, /When OpenSkyframe fills a full HD screen, the whole month is always in sight, so there is nothing to scroll\. On a smaller screen, in a browser window that shows its toolbars, or with larger text, you may have to scroll it\.$/);

  assert.deepEqual([50, 51].map((allDay) => allDayScrollsAway({ allDay, shared: 100 })), [false, true]);
  assert.match(passage("In the week view, up to"), /the all-day events stay in place while you scroll the hours\. Only when they would take more than half of the room do they scroll away together with the hours: scroll up to see them all\.$/);
});

test("the wall display guide says truly whom a change reaches: every wall display, or only the one it is made at", async (t) => {
  const home = await householdWith(t, "Robin");
  const other = await home.pairWall();
  await press(home, await opened(home, month), "Hide widgets");
  assert.ok(shownText(await opened(home, month, other)).includes("Show widgets"));
  assert.match(passage("**Hide widgets** in the navigation bar"), /This changes every wall display in the household, not only the one you are at\./);

  await press(home, await opened(home, month), "Meals", { of: "Meals on the calendar" });
  assert.match(await opened(home, month, other), /aria-pressed="true" aria-label="Meals on the calendar"/);
  assert.match(passage("To see meals on the calendar"), /This changes every wall display in the household\./);

  await press(home, await opened(home, month), "Robin", { of: "Hide events for" });
  assert.match(shownText(await opened(home, month)), /Hidden: /);
  assert.doesNotMatch(shownText(await opened(home, month, other)), /Hidden: /);
  assert.match(passage("While anything is hidden"), /This changes only the wall display you are at\./);
});

test("the wall display guide says truly which events stay when a person's are hidden", async (t) => {
  const home = await householdWith(t, "Robin", "Sam");
  await home.add({ title: "Dentist", profiles: [home.id("Robin"), home.id("Sam")] });
  const hide = async (name: string) => (await press(home, await opened(home, month), name, { of: "Hide events for" })).page;
  const said = passage("If the household has profiles, their names are above the calendar");

  assert.equal(datesShowing(await hide("Robin"), "Dentist").length, 1);
  const bothHidden = await hide("Sam");
  assert.deepEqual(datesShowing(bothHidden, "Dentist"), []);
  assert.match(said, /An event for two people stays until both are hidden\./);

  await home.setAccess("busy-only", false);
  assert.ok(datesShowing(await opened(home, month), "Busy").length > 0, "Expected the busy event of hidden people to stay");
  assert.match(said, /Events that say only \*\*Busy\*\* always stay/);
});

test("the wall display guide says truly what becomes of a change to an event that another wall display changed or deleted", async (t) => {
  const home = await householdWith(t);
  await home.add({ title: "Dentist" });
  const { details, editForm } = await home.addressesOf("Dentist");
  const [first, second] = [await opened(home, editForm), await opened(home, editForm)];
  await press(home, first, "Save event", { typed: { title: "Theirs" } });
  const refused = await press(home, second, "Save event", { typed: { title: "Yours" } });
  const calendar = await opened(home, month);
  assert.equal(datesShowing(calendar, "Theirs").length, 1);
  assert.deepEqual(datesShowing(calendar, "Yours"), []);
  assert.ok(refused.page.includes("Theirs") && refused.page.includes("Yours"));
  const said = passage("If someone changed the same event");
  assert.match(said, /yours is not saved over theirs\. The form shows the event as it is now together with what you typed\./);

  const third = await opened(home, editForm);
  await press(home, await opened(home, details.replace("/view?", "/delete?")), "Delete event");
  const gone = await press(home, third, "Save event", { typed: { title: "Yours" } });
  assert.match(shownText(gone.page), /Event no longer available/);
  assert.deepEqual(datesShowing(await opened(home, month), "Yours"), []);
  assert.match(said, /If they deleted it, the screen says that it is \*\*no longer available\*\*, and what you typed is gone too\./);
});

test("the wall display guide says truly what can be changed with a read-only calendar, and that nothing can while disconnected", async (t) => {
  const home = await householdWith(t);
  await home.setAccess("public", false);
  const calendar = await opened(home, month);
  assert.ok(calendar.includes("Calendar read-only") && !linksOf(calendar).some(({ name }) => name === "Add event"));
  assert.match((await press(home, await opened(home, "/wall/lists"), "Create list", { typed: { name: "Shopping" } })).page, /<h1[^>]*>Shopping<\/h1>/);
  assert.match(passage("The navigation bar also says"), /Chores, lists and meals can be changed either way\./);
  assert.match(passage("You can add events while"), /\*\*Calendar editing permitted\*\*/);

  // What the wall display keeps for a disconnection has nothing to press.
  const reply = await (await home.send("/wall/snapshot?month=2027-06", home.wall)).json() as { calendarHtml: string };
  assert.ok(reply.calendarHtml.includes("Piano lesson"));
  assert.doesNotMatch(reply.calendarHtml, /<(?:a|form|button|input)\b/);
  assert.match(passage("**Why you cannot change anything:**"), /only a copy to look at/);
});

test("the wall display guide says truly that the pages without a calendar get no picture before the screen goes black", async (t) => {
  const home = await householdWith(t);
  // The idle display draws its picture from the calendar on the page (idle-display-browser.ts), and goes dark without one.
  const hasCalendar = async (path: string) => (await opened(home, path)).replace(/<script[\s\S]*?<\/script>/g, "").includes(wallHooks.pairedCalendar);
  assert.ok(await hasCalendar(month));
  for (const path of ["/wall/chores", "/wall/lists", "/wall/meals"]) assert.ok(!await hasCalendar(path), path);
  assert.match(passage("**After 10 minutes,**"), /Pages without a calendar, such as \*\*Chores\*\*, \*\*Lists\*\* and \*\*Meals\*\*, get no picture/);
});

test("the wall display guide's steps add an event, and Cancel and a tap outside the form do with what was typed what it says", async (t) => {
  const home = await householdWith(t, "Robin");
  const steps = guide.split("\n## Add an event\n")[1].split("\n## ")[0].split("\n").filter((line) => /^\d\. /.test(line));
  const [add, ...rest] = steps;
  const [save, receipt] = inBold(rest.pop() ?? "");
  const form = await opened(home, linksOf(await opened(home, month)).find(({ name }) => name === inBold(add)[0])?.href ?? "");
  for (const field of rest.flatMap(inBold)) assert.ok(shownText(form).includes(field), `Expected “${field}” on the form`);
  const saved = await press(home, form, save, { typed: { title: "Dentist" } });
  assert.equal(datesShowing(saved.page, "Dentist").length, 1);
  assert.ok(shownText(saved.page).includes(receipt));

  // The panel's own listeners, on a page that has only its parts.
  type Listener = (event: object) => void;
  const part = (more: object = {}) => {
    const listeners: Record<string, Listener> = {};
    return {
      hidden: true, textContent: "", setAttribute() {}, hasAttribute: () => false, querySelector: () => null, ...more,
      addEventListener(type: string, listener: Listener) { listeners[type] = listener; },
      tell(type: string, event: object = {}) { listeners[type]?.({ preventDefault() {}, ...event }); },
    };
  };
  const [outside, cancel] = [part(), part()];
  const box = { left: 100, top: 100, right: 200, bottom: 200 };
  const parts: Record<string, object> = {
    section: part({ getBoundingClientRect: () => box }), h1: part(), "a.cancel": cancel,
    "form[data-event-mutation]": part({ elements: [] }), "[data-draft-restored]": part(),
  };
  const page = part({ closest: () => outside, querySelector: (selector: string) => parts[selector] ?? null, getBoundingClientRect: () => box });
  const panel = openEventPanel({ document: { querySelector: () => page }, addEventListener() {} } as unknown as PanelWindow,
    eventDrafts({ session: inMemoryStorage(), clock: { now: () => 0 } }));
  const closed: string[] = [];
  panel?.start().onDismiss((how) => { closed.push(how); });
  cancel.tell("click");
  outside.tell("pointerdown", { target: outside });
  outside.tell("click", { target: outside, clientX: 10, clientY: 10 });
  assert.deepEqual(closed, ["discards the draft", "keeps the draft"]);
  assert.match(passage("**Cancel** closes the form"), /^\*\*Cancel\*\* closes the form and discards what you typed\. A tap outside the form also closes it, but keeps what you typed /);
});

test("the wall display guide says truly what a wall display with night hours does", () => {
  const night = { from: "22:00", to: "06:00", timezone: "America/Chicago" };
  const settings = { ...defaultIdleSettings, nightHours: night };
  const lastTouch = Date.parse("2027-06-16T23:00-05:00");
  const touched = idleShows({ now: lastTouch, lastTouch, hidden: false, settings });
  const wait = touched.lookAgainIn ?? 0;
  assert.equal(touched.shows, "calendar");
  assert.equal(idleShows({ now: lastTouch + wait, lastTouch, hidden: false, settings }).shows, "dark");
  assert.equal(idleShows({ now: Date.parse("2027-06-17T06:00-05:00"), lastTouch, hidden: false, settings }).shows, "calendar");
  const said = passage("**At night,**");
  assert.match(said, new RegExp(`goes dark within ${wait / minute} minutes after the last touch, without the moving picture first\\.`));
  assert.match(said, /A touch still wakes it, and when the night hours end the screen comes back by itself\./);
  assert.equal(defaultIdleSettings.nightHours, undefined);
  assert.match(passage("The administrator sets [these times]"), /A new one has no night hours\./);
});

test("the wall display guide's steps connect a wall display again that has no access, and one whose pairing code has expired shows a new one as it says", async (t) => {
  const home = await householdWith(t);
  const steps = guide.split("\n### Connect the wall display again\n")[1].split("\n").filter((line) => /^\d\. /.test(line)).map(inBold);
  const [[refused, link], [connect, url], [button, pairing]] = steps;
  const without = await opened(home, month, "");
  assert.ok(shownText(without).includes(refused));
  const connectPage = await opened(home, linksOf(without).find(({ name }) => name === link)?.href ?? "", "");
  assert.ok(shownText(connectPage).includes(connect));

  const ask = async (page: string, cookie: string) => {
    // The server fills in no address. The page's script does on a browser that has shown this calendar before.
    assert.match(page, new RegExp(`${url}<input(?![^>]* value="[^"])[^>]* required`));
    assert.ok(page.includes(`>${button}</button>`));
    const { path, fields } = postedBy(page);
    return (await home.post(path, withFields(fields, { serverUrl: origin }), cookie)).headers.get("set-cookie")?.split(";")[0] ?? "";
  };
  const waiting = await ask(connectPage, "");
  assert.ok(shownText(await opened(home, "/wall", waiting)).includes(pairing));
  home.pass(pairingDurationMinutes * minute);
  const expired = await opened(home, "/wall", waiting);
  const [expiredHeading, newCode] = inBold(guide.split("\n").find((line) => line.startsWith("| **Pairing code expired**")) ?? "");
  assert.ok(shownText(expired).includes(expiredHeading));
  assert.ok(expired.includes(`>${newCode}</button>`));
  const { path, fields } = postedBy(expired);
  assert.equal((await home.post(path, fields, waiting)).status, 303);
  assert.ok(shownText(await opened(home, "/wall", waiting)).includes(pairing));
  assert.match(guide, /^This wall display is not connected to your household, or no longer is\.$/m);
});

test("the wall display guide says truly that Connection lost over a picture means only that the server cannot be reached now", () => {
  const [clock, page, layer] = [inMemoryClock(Date.UTC(2027, 5, 10, 17)), inMemoryPage(), inMemoryLayer()];
  page.follow(clock);
  const idleness = startIdleDisplay({
    clock, storage: inMemoryStorage(), session: inMemoryStorage(), inputs: inMemoryInputs(), page, layer, screensaver: inMemoryScreensaver(), screen: inMemoryScreen(),
  });
  clock.advance(defaultIdleSettings.screensaverAfterMinutes * minute);
  assert.deepEqual([layer.over(), layer.says()], ["picture", undefined]);
  // At once, and not after the hours a snapshot is kept for.
  idleness.loseServer();
  assert.deepEqual([layer.over(), layer.says()?.words], ["picture", inBold(passage("**Connection lost** over the moving or still picture"))[0]]);
  assert.match(passage("**Connection lost** over the moving or still picture"), /means only that the server cannot be reached now\. The calendar may well still be there: touch the screen to see it\.$/);
  assert.match(passage("| **Connection lost** over a moving or still picture"), /\| The server cannot be reached now\. Touch the screen to see the calendar\. \|$/);
});

test("the wall display guide names the button of a calendar that is not shown", async (t) => {
  const home = await householdWith(t);
  const message = (await opened(home, month)).match(/<template data-calendar-not-shown>([\s\S]*?)<\/template>/)?.[1] ?? "";
  const [heading, button] = inBold(passage("| **Calendar not shown**"));
  assert.ok(message.includes(`<h1>${heading}</h1>`));
  assert.deepEqual(linksOf(message).map(({ name }) => name), [button]);
  assert.equal(calendarRetryInterval, minute);
  assert.match(passage("| **Calendar not shown**"), /opens it again by itself about once a minute\./);
});

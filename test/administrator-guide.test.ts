// The administrator guide (#260), docs/guides/administrator-guide.md: each section is followed on a made-up household,
// with requests to the application's handler, and every word the guide shows in bold as a word on the screen is on a
// page that section leads to. Its terms are the glossary's, its links lead somewhere, and what it says of the release
// and the runtime is what the source says. Its commands are held to test/recovery-documentation.test.ts's rule.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { idleMinutes, defaultIdleSettings } from "../src/browser/idle-settings.ts";
import { applicationVersion } from "../src/application-version.ts";
import { pairingDurationMinutes } from "../src/display-pairing.ts";
import { largestProfileCount, profileNameLength } from "../src/household-profiles.ts";
import { administratorPasswordLength } from "../src/household.ts";
import { wallPinLength } from "../src/wall-pin.ts";
import { administratorGuide } from "./documented-commands.ts";
import { avoidedTermPattern, avoidedTerms } from "./glossary-terms.ts";
import { pressed } from "./layout-editor-form.ts";
import { privateDataDirectory } from "./recorded-household.ts";
import { minute, origin, password, seriesHousehold, wrongPassword } from "./series-fixture.ts";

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
  const code = waiting.match(/<code>([A-F0-9-]+)<\/code>/)?.[1] ?? "";
  seen(pairing, waiting, await shown("/admin/displays", { code: "0000-0000-0000" }), await shown("/admin/displays", { code }));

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

  seen("Backups, restore and updates", await page("/admin"));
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

test("the limits the guide states are the ones the source holds", () => {
  const { screensaverAfterMinutes, darkAfterMinutes } = defaultIdleSettings;
  for (const stated of [
    `${administratorPasswordLength.min} to ${administratorPasswordLength.max} characters`, `at most ${largestProfileCount} profiles`,
    `up to ${profileNameLength.max} characters`, `${pairingDurationMinutes} minutes`, `${wallPinLength.min} to ${wallPinLength.max} digits`,
    `from ${idleMinutes.min} to ${idleMinutes.max}`, `${screensaverAfterMinutes} minutes`, `${darkAfterMinutes} minutes`,
  ]) assert.ok(guide.includes(stated), `Expected “${stated}”`);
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

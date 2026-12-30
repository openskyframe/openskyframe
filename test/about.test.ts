// The About page: the running version, the licence, the notices and the source of exactly that version, served to a
// paired wall display and to a signed-in administrator and refused to every other request (the owner's ruling of
// 2026-12-25). Requests to the application's handler.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test, type TestContext } from "node:test";
import { assembleReleaseTree } from "../packaging/release-tree.ts";
import { openAdministration } from "../src/administration.ts";
import { aboutPath, sourceRepository, wallDisplayGuide } from "../src/about-view.ts";
import { applicationVersion } from "../src/application-version.ts";
import { wallHooks } from "../src/browser/wall-markup.ts";
import { wallScriptPath } from "../src/browser/wall-addresses.ts";
import { householdWith } from "./profiles-fixture.ts";
import { origin, password } from "./series-fixture.ts";

type Options = Partial<Parameters<typeof openAdministration>[0]>;

/**
 * A claimed household opened with the options given, its signed-in administrator, and a way to connect a wall
 * display and pair it. `open` is the application's own `openAdministration` unless another tree's is given.
 */
async function household(t: TestContext, options: Options = {}, open: typeof openAdministration = openAdministration) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  const app = open({ directory, origin, passwordCost: 1024, ...options });
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const send = (path: string, cookie = "", headers: Record<string, string> = {}) =>
    app.handle(new Request(origin + path, { headers: { ...headers, Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  assert.equal((await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" })).status, 303);
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin, "Expected the administrator to sign in");
  /** A wall display that asked to be paired, and the pairing code it shows, not yet approved. */
  async function connectWall() {
    const display = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0];
    assert.ok(display, "Expected the wall display to be given its credential");
    const code = (await (await send("/wall", display)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1];
    assert.ok(code, "Expected a pairing code");
    return { display, code };
  }
  async function pairWall() {
    const { display, code } = await connectWall();
    assert.equal((await post("/admin/displays", { code }, admin)).status, 303);
    return display;
  }
  return { app, send, post, admin, connectWall, pairWall };
}

/** The About page's fields, in order, as "name: text". */
function fields(page: string) {
  const list = page.match(/<dl class="about"[^>]*>([\s\S]*?)<\/dl>/)?.[1] ?? "";
  return Array.from(list.matchAll(/<dt>([^<]*)<\/dt>\s*<dd>([\s\S]*?)<\/dd>/g), ([, name, value]) =>
    `${name}: ${value.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()}`);
}

/** The address the About page's source link leads to. */
function sourceLink(page: string) {
  return page.match(/<a href="([^"]+)">Get the source of this version<\/a>/)?.[1];
}

test("the About page is served to a paired wall display and to a signed-in administrator, showing the version in the version record", async (t) => {
  const home = await household(t);
  const wall = await home.pairWall();

  for (const [who, cookie] of [["the paired wall display", wall], ["the administrator", home.admin]] as const) {
    const response = await home.send(aboutPath, cookie);
    const page = await response.text();
    assert.equal(response.status, 200, who);
    assert.match(page, /<h1>About OpenSkyframe<\/h1>/, who);
    assert.ok(fields(page).includes(`Version: ${applicationVersion}`), `${who}: ${fields(page).join(" | ")}`);
    assert.ok(fields(page).includes("Licence: GNU Affero General Public License, version 3 only (AGPL-3.0-only)"), who);
  }
});

/**
 * The ways a request reaches the server: from the private LAN, and as the hosted preview's tunnel delivers it, to the
 * same origin with the headers Cloudflare and its connector add.
 */
const deliveries = [
  ["on the private LAN", {}],
  ["through the hosted preview's tunnel", {
    "CF-Connecting-IP": "203.0.113.7", "CF-IPCountry": "US", "CF-Ray": "0123456789abcdef-ORD", "CF-Visitor": '{"scheme":"https"}',
    "Cdn-Loop": "cloudflare; loops=1", "X-Forwarded-For": "203.0.113.7", "X-Forwarded-Proto": "https",
  }],
] as const;

/** Asserts that a refusal of a server running version 1.4.2 holds nothing of the About page, in its headers or its body. */
async function assertHoldsNothingOfThePage(refused: Response, who: string) {
  const reply = [...refused.headers].map(([name, value]) => `${name}: ${value}`).join("\n") + "\n\n" + await refused.text();
  assert.doesNotMatch(reply, /1\.4\.2/, who);
  assert.doesNotMatch(reply, /AGPL/, who);
  assert.doesNotMatch(reply, /About OpenSkyframe/, who);
}

for (const [delivered, headers] of deliveries) {
  test(`the About page is refused to a request with no credentials ${delivered}, and shows nothing of it`, async (t) => {
    const home = await household(t, { version: "1.4.2" });

    const refused = await home.send(aboutPath, "", headers);

    assert.equal(refused.status, 303);
    assert.equal(refused.headers.get("location"), "/sign-in");
    await assertHoldsNothingOfThePage(refused, "no credentials");
  });

  test(`the About page is refused to a wall display that is not paired ${delivered}, whether its pairing awaits approval or was revoked, and shows nothing of it`, async (t) => {
    const home = await household(t, { version: "1.4.2" });
    const { display: waiting } = await home.connectWall();
    const revoked = await home.pairWall();
    assert.match(await (await home.send(aboutPath, revoked, headers)).text(), /1\.4\.2/, "Expected the page while the wall display is paired");
    const management = await (await home.send("/admin", home.admin)).text();
    const displayId = management.match(/name="displayId" value="(\d+)"/)?.[1];
    assert.ok(displayId);
    assert.equal((await home.post("/admin/displays/revoke", { displayId }, home.admin)).status, 303);

    const refusedWhileWaiting = await home.send(aboutPath, waiting, headers);
    const refusedOnceRevoked = await home.send(aboutPath, revoked, headers);

    assert.equal(refusedWhileWaiting.status, 403);
    assert.match(await refusedWhileWaiting.clone().text(), /Display access required/);
    await assertHoldsNothingOfThePage(refusedWhileWaiting, "a pairing that awaits approval");
    assert.equal(refusedOnceRevoked.status, 303);
    assert.equal(refusedOnceRevoked.headers.get("location"), "/wall");
    await assertHoldsNothingOfThePage(refusedOnceRevoked, "a revoked pairing");
  });
}

test("the About page of a release links the source at the running version's tag, and a development build's links its commit", async (t) => {
  const commit = "0123456789abcdef0123456789abcdef01234567";
  const release = await household(t, { version: "1.4.2", buildIdentity: commit });
  const development = await household(t, { version: "1.5.0-dev", buildIdentity: commit });

  const releasePage = await (await release.send(aboutPath, release.admin)).text();
  const developmentPage = await (await development.send(aboutPath, development.admin)).text();

  assert.equal(sourceLink(releasePage), `${sourceRepository}/tree/v1.4.2`);
  assert.ok(fields(releasePage).includes(`Source: ${sourceRepository}/tree/v1.4.2`), fields(releasePage).join(" | "));
  assert.equal(sourceLink(developmentPage), `${sourceRepository}/tree/${commit}`);
  assert.ok(fields(developmentPage).includes(`Source: ${sourceRepository}/tree/${commit}`), fields(developmentPage).join(" | "));
});

test("the About page at a paired wall display names the source as plain text, a release's tag or a development build's commit, and links no other site, while administration links it", async (t) => {
  const commit = "0123456789abcdef0123456789abcdef01234567";
  for (const [version, named] of [["1.4.2", "v1.4.2"], ["1.5.0-dev", commit]]) {
    const home = await household(t, { version, buildIdentity: commit });
    const atWall = await (await home.send(aboutPath, await home.pairWall())).text();
    const inAdministration = await (await home.send(aboutPath, home.admin)).text();
    const source = `https://github.com/openskyframe/openskyframe/tree/${named}`;

    assert.ok(fields(atWall).includes(`Source: ${source}`), `${version}: ${fields(atWall).join(" | ")}`);
    // Every address the page's elements hold, resolved as the browser does.
    const addresses = Array.from(atWall.matchAll(/\s(?:href|src|action|formaction)="([^"]*)"/g), ([, address]) => new URL(address, origin + aboutPath));
    assert.ok(addresses.some(({ pathname }) => pathname === "/wall/calendar"), `${version}: expected the link back to the calendar`);
    assert.deepEqual(addresses.filter((address) => address.origin !== origin).map(String), [], `${version}: links to another site`);
    assert.equal(sourceLink(inAdministration), source, version);
  }
});

/** The About page's link to the wall display guide: its words and the address it leads to. */
function guideLink(page: string) {
  const [, href, words] = page.match(/<a href="([^"]+)">(Read the [^<]*wall display guide[^<]*)<\/a>/) ?? [];
  return { href, words };
}

test("the About page leads to the wall display guide of the running version: a link in administration, and its address as plain text at a paired wall display", async (t) => {
  const commit = "0123456789abcdef0123456789abcdef01234567";
  for (const [version, buildIdentity, tree] of [["1.4.2", commit, "v1.4.2"], ["1.5.0-dev", commit, commit], ["1.5.0-dev", undefined, "HEAD"]] as const) {
    const home = await household(t, { version, buildIdentity });
    const guide = `${sourceRepository}/blob/${tree}/${wallDisplayGuide}`;

    const atWall = await (await home.send(aboutPath, await home.pairWall())).text();
    const inAdministration = await (await home.send(aboutPath, home.admin)).text();

    assert.deepEqual(guideLink(inAdministration), {
      href: guide, words: tree === "HEAD" ? "Read the newest wall display guide" : "Read the wall display guide of this version",
    });
    for (const page of [atWall, inAdministration]) assert.ok(fields(page).includes(`Wall display guide: ${guide}`), fields(page).join(" | "));
    assert.ok(!atWall.includes(`href="${guide}"`), "Expected no link to another site at the wall display");
  }
  assert.ok(existsSync(new URL(`../${wallDisplayGuide}`, import.meta.url)), "Expected the guide at the path the About page names");
});

test("the About page of a development build that was given no build identity says so, and links the repository", async (t) => {
  const home = await household(t, { version: "1.5.0-dev" });

  const page = await (await home.send(aboutPath, home.admin)).text();

  assert.equal(sourceLink(page), sourceRepository);
  assert.match(page, /This development build was given no build identity/);
});

/** A release tree assembled as version 1.4.2, and the way to open the application it holds. */
async function releaseTree(t: TestContext) {
  const parent = mkdtempSync(join(tmpdir(), "openskyframe-tree-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const tree = join(parent, "release");
  assembleReleaseTree({
    source: fileURLToPath(new URL("..", import.meta.url)), destination: tree, versionTag: "v1.4.2", commit: "0123456789abcdef0123456789abcdef01234567",
  });
  const application: { openAdministration: typeof openAdministration } = await import(pathToFileURL(join(tree, "src", "administration.ts")).href);
  return { noticesFile: join(tree, "NOTICES"), open: application.openAdministration };
}

test("the About page of a server started from a release tree shows the tree's notices file, its version and the source at its version's tag", async (t) => {
  const { noticesFile, open } = await releaseTree(t);
  const notices = readFileSync(noticesFile, "utf8");
  const home = await household(t, {}, open);

  const page = await (await home.send(aboutPath, home.admin)).text();

  assert.ok(fields(page).includes("Version: 1.4.2"), fields(page).join(" | "));
  assert.equal(sourceLink(page), `${sourceRepository}/tree/v1.4.2`);
  assert.match(page, /<h2>Notices<\/h2>/);
  const shown = page.match(/<div class="notices">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(notices.length > 0);
  assert.equal(shown, notices.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"));
});

test("the About page of a release whose notices file cannot be read says so, and not that the build holds none", async (t) => {
  const { noticesFile, open } = await releaseTree(t);
  // A directory in the file's place cannot be read as a file by any user, root included.
  rmSync(noticesFile);
  mkdirSync(noticesFile);
  const home = await household(t, {}, open);

  const page = await (await home.send(aboutPath, home.admin)).text();

  assert.ok(fields(page).includes("Version: 1.4.2"), fields(page).join(" | "));
  assert.match(page, /<h2>Notices<\/h2>/);
  assert.match(page, /This build's notices file could not be read/);
  assert.doesNotMatch(page, /holds no notices file/);
});

test("the About page of a source directory, which holds no notices file, says the notices are in the release", async (t) => {
  const home = await household(t);

  const page = await (await home.send(aboutPath, home.admin)).text();

  assert.match(page, /<h2>Notices<\/h2>/);
  assert.match(page, /This build holds no notices file/);
});

test("the About page shows nothing about the household: no household timezone, no counts and no names", async (t) => {
  const home = await householdWith(t, "Ada Lovelace", "Grace Hopper");
  // The series household holds a picnic and a weekly lesson, its timezone is America/Chicago, and one wall display is paired.
  const householdWords = ["America/Chicago", "Chicago", "Ada Lovelace", "Grace Hopper", "Family picnic", "Piano lesson", "Bring a blanket"];

  for (const [who, cookie] of [["the paired wall display", home.wall], ["the administrator", home.admin]] as const) {
    const page = await (await home.send(aboutPath, cookie)).text();
    assert.match(page, /<h1>About OpenSkyframe<\/h1>/, who);
    for (const word of householdWords) assert.ok(!page.includes(word), `${who}: the About page shows ${word}`);
    const text = page.replace(/<[^>]+>/g, " ");
    // The only figures on the page are those of the version, the source address and the notices.
    assert.doesNotMatch(text.replaceAll(applicationVersion, ""), /\b\d+ (?:events?|series|profiles?|wall displays?|lists?)\b/i, who);
  }
});

test("the About page at a paired wall display is a wall page that leaves for the disconnected calendar, and in administration a page with no wall script", async (t) => {
  const home = await household(t);
  const wall = await home.pairWall();

  const atWall = await home.send(aboutPath + "?view=week&date=2027-06-10", wall);
  const inAdministration = await home.send(aboutPath, home.admin);
  const wallPage = await atWall.text();
  const administrationPage = await inAdministration.text();

  assert.ok(wallPage.includes(`<script src="${wallScriptPath}" defer></script>`));
  assert.ok(wallPage.includes(wallHooks.aboutPage));
  assert.match(wallPage, /<html lang="en" data-theme="[a-z]+" data-effects="[a-z]+" data-when-idle="[a-z]+" data-screensaver-after="\d+" data-dark-after="\d+">/);
  assert.match(wallPage, /<a href="\/wall\/calendar\?view=week&amp;date=2027-06-10">Return to calendar<\/a>/);
  assert.ok(!administrationPage.includes("<script"));
  assert.ok(!administrationPage.includes(wallHooks.aboutPage));
  assert.match(administrationPage, /<a href="\/admin">Return to administration<\/a>/);
});

test("the About page carries no style element and no style attribute, and its policy is no looser than the other pages'", async (t) => {
  const home = await household(t);
  const wall = await home.pairWall();

  const atWall = await home.send(aboutPath, wall);
  const inAdministration = await home.send(aboutPath, home.admin);
  const calendar = await home.send("/wall/calendar", wall);
  const administration = await home.send("/admin", home.admin);

  for (const page of [await atWall.text(), await inAdministration.text()]) {
    assert.doesNotMatch(page, /<style/i);
    assert.doesNotMatch(page, /\sstyle=/i);
  }
  assert.equal(atWall.headers.get("content-security-policy"), calendar.headers.get("content-security-policy"));
  assert.equal(inAdministration.headers.get("content-security-policy"), administration.headers.get("content-security-policy"));
});

test("administration and the wall display's month view link the About page, the month view's link carrying the view it shows", async (t) => {
  const home = await household(t);
  const wall = await home.pairWall();

  const administration = await (await home.send("/admin", home.admin)).text();
  const month = await (await home.send("/wall/calendar", wall)).text();
  const week = await (await home.send("/wall/calendar?view=week&date=2027-06-10", wall)).text();

  assert.match(administration, /<a href="\/about">About OpenSkyframe<\/a>/);
  assert.match(month, /<nav class="navigation-bar"[^>]*>.*<a href="\/about">About<\/a>.*<\/nav>/s);
  assert.match(week, /<a href="\/about\?view=week&amp;date=2027-06-10">About<\/a>/);
});

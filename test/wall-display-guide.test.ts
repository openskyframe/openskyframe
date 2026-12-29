// The wall display guide (docs/guides/wall-display.md, #261), which the About page names: that the words it quotes from
// the screens are words a screen shows, that its links lead somewhere, that it names the release it describes and that
// it uses no term the glossary avoids. Whether its steps are right is for a person at a wall display to say.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { wallDisplayGuide } from "../src/about-view.ts";
import { writePauseMessage } from "../src/updates.ts";
import { avoidedTermPattern, avoidedTerms } from "./glossary-terms.ts";
import { householdWith } from "./profiles-fixture.ts";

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
  const headings = Array.from(guide.matchAll(/^#+ (.+)$/gm), ([, heading]) => `#${heading.toLowerCase().replace(/[^\w\s-]/g, "").replace(/\s/g, "-")}`);
  const links = Array.from(guide.matchAll(/\]\(([^)]+)\)/g), ([, address]) => address);
  assert.ok(links.length > 0);
  assert.deepEqual(links.filter((address) => address.startsWith("#") ? !headings.includes(address)
    : !existsSync(new URL(address.split("#")[0], new URL(wallDisplayGuide, root)))), []);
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

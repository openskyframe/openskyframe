// Rules about how the source is written that a reviewer would otherwise have to catch by eye: how an error is
// recognised, where the system clock is read, where the data directory's file names are spelled, where a weekly
// series' first weekday is joined to its weekdays, where a range of dates or times is written, and which words the
// glossary says to avoid. Each test reads src/ and names the file and line of each breach.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const source = new URL("../src/", import.meta.url);

function sourceFiles() {
  return (readdirSync(source, { recursive: true }) as string[])
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".ts"))
    .sort();
}

function read(file: string) {
  return readFileSync(new URL(file, source), "utf8");
}

/** A comment, or the text of a string or of a template literal outside its `${}` expressions. */
interface Segment { kind: "comment" | "string"; start: number; text: string }

// Words after which a slash starts a regular expression rather than a division.
const beforeExpression = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);

/**
 * The comments and string texts of TypeScript source. Enough of a lexer for this source: it knows comments,
 * quoted strings, template literals with nested expressions, and regular expression literals.
 */
function segments(text: string): Segment[] {
  const found: Segment[] = [];
  // For each open brace, whether it opened a template literal's expression.
  const braces: boolean[] = [];
  let previous = ""; // the last token of code: a punctuation character or a word
  let i = 0;

  function templateText(from: number) {
    let j = from;
    while (j < text.length && text[j] !== "`" && !(text[j] === "$" && text[j + 1] === "{")) j += text[j] === "\\" ? 2 : 1;
    found.push({ kind: "string", start: from, text: text.slice(from, j) });
    if (text[j] === "`") {
      previous = "`";
      return j + 1;
    }
    braces.push(true);
    previous = "{";
    return j + 2;
  }

  while (i < text.length) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i) === -1 ? text.length : text.indexOf("\n", i);
      found.push({ kind: "comment", start: i, text: text.slice(i, end) });
      i = end;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2) + 2;
      found.push({ kind: "comment", start: i, text: text.slice(i, end) });
      i = end;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (text[j] !== c) j += text[j] === "\\" ? 2 : 1;
      found.push({ kind: "string", start: i + 1, text: text.slice(i + 1, j) });
      previous = c;
      i = j + 1;
    } else if (c === "`") {
      i = templateText(i + 1);
    } else if (c === "}" && braces.at(-1)) {
      braces.pop();
      i = templateText(i + 1);
    } else if (c === "/" && (/^[^\w$)\]}`'"]?$/.test(previous) || beforeExpression.has(previous))) {
      let j = i + 1;
      let inClass = false;
      while (inClass || text[j] !== "/") {
        if (text[j] === "\\") j++;
        else if (text[j] === "[") inClass = true;
        else if (text[j] === "]") inClass = false;
        j++;
      }
      i = j + 1;
      while (/[a-z]/.test(text[i] ?? "")) i++;
      previous = "/";
    } else if (/[\w$]/.test(c)) {
      const word = /^[\w$]+/.exec(text.slice(i))![0];
      previous = word;
      i += word.length;
    } else {
      if (c === "{") braces.push(false);
      if (c === "}") braces.pop();
      if (!/\s/.test(c)) previous = c;
      i++;
    }
  }
  return found;
}

/** The source with the segments of the kinds given blanked out, so that offsets and lines stay where they were. */
function without(text: string, kinds: readonly Segment["kind"][]) {
  let blanked = text;
  for (const segment of segments(text).filter(({ kind }) => kinds.includes(kind))) {
    blanked = blanked.slice(0, segment.start) + segment.text.replace(/[^\n]/g, " ") + blanked.slice(segment.start + segment.text.length);
  }
  return blanked;
}

function lineAt(text: string, offset: number) {
  return text.slice(0, offset).split("\n").length;
}

/**
 * Each match of a pattern in a file with the segments of the kinds given blanked out, as "file:line: match", the
 * match quoted from the file as written.
 */
function matches(file: string, blanking: readonly Segment["kind"][], pattern: RegExp) {
  const text = read(file);
  return [...without(text, blanking).matchAll(pattern)]
    .map((match) => `${file}:${lineAt(text, match.index)}: ${text.slice(match.index, match.index + match[0].length).trim()}`);
}

test("the source lexer finds comments, strings and template text, and steps over regular expressions", () => {
  const sample = [
    "const a = /[\"/]+\\//g.test(x) ? 'one' : \"two\"; // a comment",
    "const b = `three ${c ? `four ${d}` : { e: \"five\" }.e} six`;",
    "/* seven */ const f = g / h / i;",
  ].join("\n");

  assert.deepEqual(segments(sample).map(({ kind, text }) => `${kind}: ${text}`), [
    "string: one", "string: two", "comment: // a comment",
    "string: three ", "string: four ", "string: ", "string: five", "string:  six",
    "comment: /* seven */",
  ]);
  assert.equal(without(sample, ["comment", "string"]).split("\n").length, 3);
});

// Recognising an error by its message text breaks when the wording changes: an error is recognised by its class
// or its code. Any test of a message's text counts, not only equality: includes, startsWith, endsWith, a match
// against a pattern, and a pattern's test of it.
const messageText = new RegExp([
  String.raw`\.message\s*[!=]==?\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s;,)&|]*)`,
  String.raw`[!=]==?\s*[\w$.?]+\.message\b`,
  String.raw`\.message\??\.(?:includes|startsWith|endsWith|match|matchAll|search|indexOf|localeCompare)\(`,
  String.raw`\.test\([\w$.?]+\.message\)`,
].join("|"), "g");
// A comparison of a message that is not an error's, with why it is not.
const notAnErrorsMessage: Record<string, string[]> = {
  // The wall display's status line: hidden when there is no text to show.
  "browser/wall-connection-browser.ts": ['.message === ""'],
};

test("no error is recognised by its message text", () => {
  const files = sourceFiles();
  assert.ok(files.includes("command.ts"), "The source was not found");

  const found = files.flatMap((file) => matches(file, ["comment", "string"], messageText)
    .filter((breach) => !notAnErrorsMessage[file]?.some((allowed) => breach.endsWith(`: ${allowed}`))));

  assert.deepEqual(found, []);
});

// Reading the system clock: Date.now() or a Date made with no arguments.
const systemClock = /\bDate\.now\(\s*\)|\bnew\s+Date\b(?:\(\s*\)|(?!\s*\())/g;
// The only source that reads the system clock itself, each with why. Everything else is given `now`, which a test
// can set; where `now` defaults to the system clock it is written `now = systemClock` or `now = Date.now`, which
// do not call it.
const readsSystemClock: Record<string, string> = {
  "system-clock.ts": "the system clock itself, the server's `now` when nothing brings its own",
  "part-written-file.ts": "compares the system clock with a file's modification time, which the system clock gave it",
  "command.ts": "the health command's deadline, kept by the real timer it waits on",
  "browser/wall-connection-browser.ts": "the wall display's browser adapter: the clock it hands the connection module",
  "browser/wall-page-behaviours.ts": "where the page behaviours meet the browser: the wall display's clock the clock widget corrects",
};

test("the system clock is read only where a clock is brought in or the wall clock itself is meant", () => {
  const uses = (file: string) => matches(file, ["comment", "string"], systemClock);
  for (const file of Object.keys(readsSystemClock)) assert.notDeepEqual(uses(file), [], `${file} was expected to read the system clock`);

  const found = sourceFiles().filter((file) => !(file in readsSystemClock)).flatMap(uses);

  assert.deepEqual(found, []);
});

// The data directory's file names, each spelled once, in the module that declares it.
const declaredFileNames: Record<string, string> = {
  "household.sqlite3": "household-database.ts", "server.lock": "directory-lock.ts", "setup-code.txt": "setup-code.ts",
  "integration-secrets.key": "integration-secret-store.ts",
};

test("the household database's, the server lock's, the setup code's and the integration secret store's key file names are spelled only where they are declared", () => {
  const files = sourceFiles();
  const found = Object.entries(declaredFileNames).flatMap(([name, declaration]) => {
    const pattern = new RegExp(name.replaceAll(".", String.raw`\.`), "g");
    const spelled = (file: string) => matches(file, ["comment"], pattern);
    assert.equal(spelled(declaration).length, 1, `${declaration} was expected to declare ${name}`);
    return files.filter((file) => file !== declaration).flatMap(spelled);
  });

  assert.deepEqual(found, []);
});

test("a file written whole is given its part-written name only by the shared writer, which every other module uses", () => {
  // A name of its own beside the one asked for, such as `${path}.part` or `${path}.tmp`, spelled in a string.
  const ownPartName = /\.(?:part|partial|tmp)\b/g;
  const inStrings = (file: string) => segments(read(file)).filter(({ kind }) => kind === "string").flatMap(({ start, text }) =>
    [...text.matchAll(ownPartName)].map((match) => `${file}:${lineAt(read(file), start + match.index)}: ${match[0]}`));
  const found = sourceFiles().filter((file) => file !== "part-written-file.ts").flatMap(inStrings);

  assert.deepEqual(found, []);
});

// A weekly series always occurs on its first occurrence's weekday, listed or not. The event timing module reads that
// weekday in one function, which the series expansion, the rule in words and the rule stored from a form all call.
// The date placement a chore schedule uses takes the weekdays alone, so the rule is not written there.
test("the event timing module joins a weekly series' first occurrence's weekday to its weekdays in one place", () => {
  const found = matches("event-timing.ts", ["comment", "string"], /\bweekdayOf\(/g);

  assert.equal(found.length, 1, `The first occurrence's weekday is read in more than one place:\n${found.join("\n")}`);
});

// The runtime's range formatter changes its whitespace between Node versions, and a range reaches the recorded wall
// pages byte for byte, so every range of dates or times is written through the one module that evens it out.
const rangeFormatter = /\bformatRange(?:ToParts)?\b/g;
const writesRanges = "date-range.ts";

test("a range of dates or times is written only through rangeText, which writes it the same on every Node version", () => {
  const uses = (file: string) => matches(file, ["comment", "string"], rangeFormatter);
  assert.notDeepEqual(uses(writesRanges), [], `${writesRanges} was expected to call the range formatter`);

  const found = sourceFiles().filter((file) => file !== writesRanges).flatMap(uses);

  assert.deepEqual(found, []);
});

// A page answered with an error names the field the error is about in the one PageError it is given (admin-view.ts),
// so that a call says which field it means. Before, the field reached each page in a spelling of its own: a flag,
// a separate parameter or a separate option, which callers passed as a bare `true`. The wall PIN's fields, the list
// deletion and the chores pages, with the administration that answers them, followed later (#402). Their spellings
// are looked for in those files alone, since `inError` is still the flag fieldErrorAttributes itself is given.
const ownFieldSpellings = /\b(?:passwordRefused|keyInError|addressRefused)\b/g;
const pagesTakingPageError = ["admin-view.ts", "wall-view.ts", "backup-view.ts", "event-editor.ts"];
const laterFieldSpellings = /\b(?:wallPinRefused|pinRefused|passwordRefused|inError)\b/g;
// The wall PIN's fields took a bare `refused`, which administration also names refusals of other kinds with.
const wallPinFieldSpelling = /\brefused\b/g;
const laterPagesTakingPageError = ["wall-pin.ts", "lists-view.ts", "chores-view.ts", "layout-editor.ts", "administration.ts"];
const bareFieldFlag = /\b(?:setupPage|signInPage|connectDisplayPage|recoveryKeyNotConfirmedPage|checkForm|review)\([^;]*?,\s*(?:true|false)\s*\)|\bwallPinEditorField\(\s*(?:true|false)\s*\)/g;

test("a page's error and the field it is about reach the page as one PageError, and no call names the field with a bare true or false", () => {
  assert.notDeepEqual(matches("admin-view.ts", ["comment", "string"], /\bPageError\b/g), [], "admin-view.ts was expected to declare PageError");

  const found = [
    ...pagesTakingPageError.flatMap((file) => matches(file, ["comment", "string"], ownFieldSpellings)),
    ...laterPagesTakingPageError.flatMap((file) => matches(file, ["comment", "string"], laterFieldSpellings)),
    ...matches("wall-pin.ts", ["comment", "string"], wallPinFieldSpelling),
    ...sourceFiles().flatMap((file) => matches(file, ["comment", "string"], bareFieldFlag)),
  ];

  assert.deepEqual(found, []);
});

/**
 * The terms GLOSSARY.md lists after _Avoid_. A term that any entry qualifies, with a parenthesis, a following
 * "which" or "on its own", is avoided only in one sense and right in another (a snapshot, a backup, a schedule),
 * so it is left to review; a following "because" gives a reason and names no term.
 */
function avoidedTerms() {
  const glossary = readFileSync(new URL("../GLOSSARY.md", import.meta.url), "utf8");
  const terms = new Set<string>();
  const qualified = new Set<string>();
  for (const [, list] of glossary.matchAll(/^_Avoid_:\s*(.+)$/gm)) {
    const pieces = list.replace(/\([^)]*\)/g, "(…)").split(/[,;]/).map((piece) => piece.trim());
    pieces.forEach((piece, index) => {
      if (/^(?:which|because)\b/.test(piece)) return;
      const term = piece.replace(/\(…\)| on its own$/g, "").trim().toLowerCase();
      const inOneSense = piece.includes("(…)") || piece.endsWith(" on its own") || /^which\b/.test(pieces[index + 1] ?? "");
      (inOneSense ? qualified : terms).add(term);
    });
  }
  return [...terms].filter((term) => !qualified.has(term));
}

// A word that the glossary avoids, used in another sense, with that sense. The phrase is matched case-insensitively
// within the comment or string that holds the word.
const otherSenses: { phrase: string; sense: string }[] = [
  { phrase: "only its owner", sense: "a file's owner, in its permissions" },
  { phrase: 'target="_blank"', sense: "an HTML attribute" },
  { phrase: "a passphrase's scrypt stanza", sense: "the age format's own term for what OpenSkyframe never uses" },
  { phrase: "Node tests import it", sense: "a JavaScript import" },
  { phrase: "Node code does not import it", sense: "a JavaScript import" },
  { phrase: "write it as import type", sense: "a JavaScript import, in the browser script linker's refusals" },
  { phrase: "an import cannot be renamed", sense: "a JavaScript import, in the browser script linker's refusals" },
  { phrase: "does not export a value", sense: "a JavaScript export, in the browser script linker's refusals" },
  { phrase: "Write import { a, b }", sense: "a JavaScript import, in the browser script linker's refusals" },
  { phrase: "or export before", sense: "a JavaScript export, in the browser script linker's refusals" },
];

test("no comment or user-visible string in the source uses a term the glossary says to avoid", () => {
  const terms = avoidedTerms();
  assert.ok(terms.includes("admin") && terms.includes("maintenance mode") && terms.includes("lockout"), "The glossary's avoided terms were not found");
  assert.ok(!terms.includes("snapshot") && !terms.includes("backup") && !terms.includes("schedule"), "A term avoided only in one sense was taken");

  // Whole words, case-insensitively. A word joined to a path, a file name, an identifier, a hyphenated name or a
  // backquoted code name is part of a name, not prose: "/admin", "__Host-openskyframe-admin", "owner-only", `import`.
  const notProse = String.raw`[\w$\-/.\x60]`;
  const avoided = new RegExp(String.raw`(?<!${notProse})(?:${terms.map((term) => term.replace(/[-.]/g, "\\$&").replace(/ /g, String.raw`(?:\s|\*|//)+`)).join("|")})(?!${notProse})`, "gi");
  const usedSenses = new Set<string>();

  const found = sourceFiles().flatMap((file) => {
    const text = read(file);
    return segments(text).flatMap((segment) => [...segment.text.matchAll(avoided)].flatMap((match) => {
      const at = match.index;
      const sense = otherSenses.find(({ phrase }) => [...segment.text.matchAll(new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"))]
        .some((use) => use.index <= at && at < use.index + use[0].length));
      if (sense) {
        usedSenses.add(sense.phrase);
        return [];
      }
      return [`${file}:${lineAt(text, segment.start + at)}: ${match[0]}`];
    }));
  });

  assert.deepEqual(found, []);
  assert.deepEqual(otherSenses.map(({ phrase }) => phrase).filter((phrase) => !usedSenses.has(phrase)), [], "An allowed sense no longer occurs");
});

test("the benchmark household generator writes nothing except through the household store's interfaces that the request handlers use", () => {
  const generator = read("benchmark-household.ts");
  const handlers = read("administration.ts");
  const imports = Array.from(generator.matchAll(/^import [^;]*? from "([^"]+)";$/gms), ([, module]) => module).sort();
  // The household store is the one way in to stored data; the rest is what the events and the password are made with.
  assert.deepEqual(imports, [
    "./administration.ts", "./design-tokens.ts", "./directory-lock.ts", "./event-timing.ts", "./household-store.ts", "./household.ts",
    "./native-calendar.ts", "node:crypto",
  ]);
  const storeCalls = new Set(Array.from(generator.matchAll(/\bstore\.((?:\w+\.)*\w+)\(/g), ([, call]) => call));
  assert.ok(storeCalls.size > 0);
  const handled = [...storeCalls].filter((call) => !handlers.includes(`store.${call}(`));
  assert.deepEqual(handled, [], "household store calls of the generator that no request handler makes");
  assert.doesNotMatch(generator, /\bprepare\w*\(|\.exec\(|DatabaseSync/);
});

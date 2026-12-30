// Rules about how the source is written that a reviewer would otherwise have to catch by eye: how an error is
// recognised, where the system clock is read, where the data directory's file names are spelled, where a weekly
// series' first weekday is joined to its weekdays, where a range of dates or times is written, and which words the
// glossary says to avoid. Each test reads src/ and names the file and line of each breach.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { servedPaths } from "../src/served-paths.ts";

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

// What a line of output carries (#254). A log is kept by the service manager and is sent to others when something fails,
// so no line of it holds anything of the household, a password, a credential or a key. Text the source writes out in full
// is harmless: what matters is each value put into it. So every place that writes to standard output or error, or that
// hands a line on to one that does, is listed here by the values it carries, each file with why they are harmless. A new
// value fails the test until somebody has looked at it and listed it. It is a look at the text of the source, for the ways
// to write named here: it does not follow a value from one variable to another, nor a log function given another name.
const writesOutput = new RegExp([
  String.raw`\bconsole\b(?:\.\w+)?`, String.raw`\bprocess\.(?:stdout|stderr|report|emitWarning|_rawDebug)\b(?:\.\w+)?`,
  // The process taken apart, given away or asked by a computed name, by which its streams could be reached.
  String.raw`\bprocess\b(?!\s*\??\.\s*\w|\w)(?!\s*:)`,
  String.raw`\b(?:debuglog|emitWarning|dump)\b`,
  // Standard output and error by their numbers.
  String.raw`\b\w*(?:[wW]rite|[aA]ppend)\w*(?=\(\s*[12]\s*,)`, String.raw`\bfd:\s*[12]\b`,
  String.raw`\breport(?:\?\.)?(?=\()`, String.raw`\b(?:standardOutputLog|log)(?:\?\.)?(?=\()`, String.raw`\b(?:new )?Error(?=\()`,
].join("|"), "g");

/** The text of a call from its opening parenthesis to the one that closes it, of a source with its strings blanked. */
function callAt(blanked: string, open: number) {
  let depth = 0;
  for (let i = open; i < blanked.length; i++) {
    if (blanked[i] === "(") depth++;
    if (blanked[i] === ")" && --depth === 0) return blanked.slice(open, i + 1);
  }
  return blanked.slice(open);
}

/** Each place of a file that writes output, and with it the values it is given: its call with the text of its strings left out. */
function outputs(text: string) {
  const blanked = without(text, ["comment", "string"]);
  return [...blanked.matchAll(writesOutput)].map((match) => {
    const end = match.index + match[0].length;
    const given = blanked[end] === "(" ? callAt(blanked, end) : "";
    return { line: lineAt(text, match.index), wrote: `${match[0]} ${given.replace(/["'`]/g, " ").replace(/\s+/g, " ").replace(/\( | \)/g, (at) => at.trim())}`.trim() };
  }).map(({ line, wrote }) => ({
    // A field of the log whose value is written out in full, such as its step, carries nothing.
    line, wrote: /^(?:standardOutputLog|log)\b/.test(wrote) ? wrote.replace(/\w+: ?(?=[,}])/g, "").replace(/(?:[{,] ?)+(?=[,}])/g, (at) => at[0] as string).replace(/\{ ?,? ?/, "{ ") : wrote,
  })).filter(({ wrote }) => !/^(?:report(?:\?\.)?|(?:new )?Error) \((?: ?[+] ?)*\)$/.test(wrote) && !/^console\.\w+ \(\)$/.test(wrote) && !/^(?:standardOutputLog|log)(?:\?\.)? \(\{ \}\)$/.test(wrote));
}

test("the look for what a line of output carries finds each way to write one, and leaves out text without a value", () => {
  const sample = [
    "console.log(`Started ${version}.`); // console.log(comment)", 'console.error("console.log(text)");', "const { log } = console;",
    "report = console.warn", "process.stdout.write(line + `\\n`)", "report(`Kept (${kind(error)}).`)", 'report("Fixed " + "text")', "throw new Error(`No ${title}`)",
    "const { stdout } = process;", "stdout.write(title);", "writeSync(1, title); writeSync(marker, title);", "process[`stdout`]", 'log({ step: "widget", outcome: "failed", type: title });',
    'log({ step: "stop", outcome: "stopped" });', "options.log?.({ title });", "process.exitCode = 1;", "Error(title)", "adapters.report?.(title);", 'report?.("Fixed");',
  ].join("\n");

  assert.deepEqual(outputs(sample).map(({ line, wrote }) => `${line}: ${wrote}`), [
    "1: console.log (${version})", "3: console", "4: console.warn", "5: process.stdout.write (line +)", "6: report (${kind(error)})", "8: new Error (${title})",
    "9: process", "11: writeSync (1, title)", "12: process", "13: log ({ type: title })", "15: log?. ({ title })", "17: Error (title)", "18: report?. (title)",
  ]);
});

const ownFixedTexts = "an error's own text, made of names, numbers and versions of the source's own";

const loggedWords = "words from the fixed lists of operational-log.ts, numbers and versions";

const carriedValues: Record<string, { why: string; values: string[] }> = {
  "administration.ts": {
    why: loggedWords,
    values: [
      "log ({ reason: inUse ? : })", "log ({ version, schemaVersion: store.checkedSchemaVersion() })", "log ({ outcome: check.outcome })",
      "log ({ reason: ({, : } as const)[confirmed],})",
    ],
  },
  "backup-schedule.ts": { why: loggedWords, values: ["log ({ reason: running ? : })"] },
  "backups.ts": { why: loggedWords, values: ["log ({ kind })", "log ({ kind, reason })"] },
  "benchmark-household.ts": { why: "the generator's own name for a group of events, in a tool no household runs", values: ["new Error (${group})"] },
  "browser-script.ts": { why: "a file of the source and what is wrong with it, told to whoever changes the source", values: ["new Error (${file})", "new Error (${file} ${problem})"] },
  "client/client-configuration.ts": { why: "the configuration file's path, with nothing the file holds", values: ["report (${file})", "console.error (line)"] },
  "client/idle-link.ts": {
    why: "off, on or show; the kind of an error; how many tries a power-up took, a count of the client's own; and why idle settings were refused, in the client's own words without the settings",
    values: ["report (${command} ${errorName(error)})", "report (${tries})", "report (${errorName(error)})", "report (${message.refused})"],
  },
  "client/idle-session.ts": {
    why: "the lines of display-power, whose script is checked below, and those of idle-link.ts, listed above",
    values: ["process.stdout.write (text)", "process.stderr.write (text)", "console.log (${line})"],
  },
  "client/kiosk-idle.ts": {
    why: "the kind of an error, how many seconds ago there was input and the page was heard (`heard`), without the night hours themselves, and the lines of display-power, which swayidle runs",
    values: [
      "report (line: string)", "report (${errorName(error)})", "report (${errorName(error)})", "report (${Math.round((now - lastInput) / 1_000)} ${heard})", "report (${heard})",
      "console.log (line)", "console.error (${why})", "console.log (saved === 0 ? : ${saved})", "console.error (${errorName(error)})", "console.log (${line})",
      "console.error (${errorName(error)})", "console.error (${ownWords(error) ?? errorName(error)})",
    ],
  },
  "client/launcher.ts": {
    why: "the versions of Node and the client, its usage and port, and the server's address on the household's network, by which a display that opens the wrong server is found",
    values: [
      "console.error", "report (refused)", "report (clientUsage)", "report (${port})", "report (${applicationVersion} ${pages.origin})",
      "report (${applicationVersion} ${saved.serverAddress})",
    ],
  },
  "command.ts": {
    why: "the prompt for the recovery key, which never shows what is typed, and the answer to whoever ran the command, such as the setup code they asked for: it goes to their terminal. Only the health command's goes to a log, the journal of the server package's unit (ExecStartPost) and the health log of the image: a working server's versions, or what is wrong in the source's own words, numbers and versions. In the operational log, words from fixed lists, numbers and versions",
    values: [
      "log ({ archiveSchemaVersion: restored.archiveSchemaVersion, schemaVersion: restored.schemaVersion })", "log ({ reason: restored.reason })",
      "log ({ version: prepared.hold.version, schemaVersion: prepared.hold.schemaVersion })", "log ({ reason: prepared.reason, backupReason: prepared.backupFailureReason })",
      "log ({ reason: prepared.reason })", "log ({ ...completed.to })", "log ({ reason: completed.reason })", "log ({ reason, ...rolledBack.to })",
      "log ({ reason: rolledBack.reason })", "log ({ outcome: asked.told.result, part: asked.told.part })", "log ({ outcome: answer.status === 0 ? : })",
      "process.stderr", "process.stdout", "process.stderr",
    ],
  },
  "design-tokens.ts": { why: "a colour of the source's own", values: ["new Error (${hex})"] },
  "error-name.ts": { why: "the kind of an error and places in the source", values: ["console.error (${program} ${errorName(error)})", "console.error (line)"] },
  "household-migrations.ts": {
    why: ownFixedTexts,
    values: [
      "new Error (${table})", "new Error (${table})", "new Error (${table})", "new Error (${householdDatabaseFile})", "new Error (${schemaVersion})",
      "new Error (${schemaVersion} + ${supported})", "log ({ number, name })", "log ({ number, name })", "new Error (${number} ${name} ${schemaVersion} , { cause })",
    ],
  },
  "household-store.ts": { why: ownFixedTexts, values: ["new Error (${process.versions.node} + ${supportedNodeRange})"] },
  "integration-secret-store.ts": {
    why: "the key file's name and permissions, never the key", values: ["new Error (${integrationSecretKeyFile} + ${permissions}${file.isFile() ? : })", "new Error (${integrationSecretKeyFile})"],
  },
  "operational-log.ts": { why: "a line of the operational log, whose fields are checked below", values: ["process.stdout.write (line +)"] },
  "part-written-file.ts": { why: "a file's path, in an error with a code, which a log names by the code alone", values: ["new Error (${path})"] },
  "server.ts": {
    why: "the setting that names a file, a path the server serves, a status and the kind of an error, the version, the server's address, and the command that shows the setup code, never the code",
    values: [
      "new Error (${setting} , { cause: error })", "log ({ outcome, path: loggedPath(requested), status, error })", "new Error (refusal)", "console.log (${applicationVersion})",
      "console.log (${applicationVersion} ${running.origin})", "console.log (${commandLine})", "console.error (error instanceof DataDirectoryInUse ? dataDirectoryInUseText : ownWords(error) ?? ${errorName(error)})",
    ],
  },
  "wall-layout.ts": { why: "the widget's registered type, which the source names", values: ["log ({ type: type.type })"] },
};

test("every value that a line of output or an error's own text carries is listed with why it is harmless", () => {
  const found = Object.fromEntries(sourceFiles().map((file) => [file, outputs(read(file)).map(({ wrote }) => wrote)] as const).filter(([, values]) => values.length));

  assert.deepEqual(found, Object.fromEntries(Object.entries(carriedValues).map(([file, { values }]) => [file, values])));
  for (const [file, { why }] of Object.entries(carriedValues)) assert.ok(why.trim(), `${file} has no reason`);
});

test("a program that writes on this program's own output is started only where it is listed: Firefox and swayidle, in the kiosk's journal", () => {
  const found = sourceFiles().flatMap((file) => segments(read(file)).filter(({ kind, text }) => kind === "string" && text === "inherit").map(() => file));

  assert.deepEqual(found, ["client/kiosk-idle.ts", "client/launcher.ts"]);
});

test("no module reaches standard output or error by the modules of Node or the files of the system that also give them", () => {
  const found = sourceFiles().flatMap((file) => segments(read(file))
    .filter(({ kind, text }) => kind === "string" && /^(?:node:)?(?:process|console)$|^\/dev\/(?:std|fd|tty|pts|kmsg|log)|^\/proc\/self\/fd/.test(text)).map(({ text }) => `${file}: ${text}`));

  assert.deepEqual(found, []);
});

test("a field of the operational log that takes any text, not a word from a fixed list, is listed with where its text comes from", () => {
  const entry = /export type LogEntry =([\s\S]*?);\n\n/.exec(without(read("operational-log.ts"), ["comment"]))?.[1] ?? "";
  // Each field's type but for words and numbers written out: a new name for a type, such as one that is any text, is not listed yet.
  const types = new Map<string, Set<string>>();
  for (const [, field, type] of entry.matchAll(/(\w+)\??: ([^;}]+)/g)) {
    for (const part of (type as string).split("|").map((one) => one.trim()).filter((one) => !/^"[a-z-]+"$|^number$/.test(one))) {
      types.set(part, (types.get(part) ?? new Set()).add(field as string));
    }
  }
  const { string: anyText, ...lists } = Object.fromEntries([...types].map(([type, fields]) => [type, [...fields].sort().join(" ")]));

  // version: the application's own. name: a migration's, in the source. path: loggedPath. error: errorName. type: a widget's registered type.
  assert.equal(anyText, "error name path type version");
  assert.deepEqual(Object.keys(lists).sort(), [
    "BackupFailureReason", "BackupKind", "DestinationNotConfirmedReason", "InstallStepPartName", "RecoveryKeyCheckOutcome", "RestoreFailureReason",
    "ScheduledBackupCheckFailureReason", "StartFailureReason", "UpdateNotStartedReason", "UpdateRefusalReason", "UpdateRolledBackReason",
  ]);
});

test("every program of the source reports its own crash, which Node would otherwise write with the error's text", () => {
  const programs = sourceFiles().filter((file) => read(file).includes("import.meta.url === pathToFileURL(process.argv[1]).href"));

  assert.deepEqual(programs, ["client/kiosk-idle.ts", "client/launcher.ts", "command.ts", "server.ts"]);
  assert.deepEqual(programs.filter((file) => !/=== pathToFileURL\(process\.argv\[1\]\)\.href\) \{\n {2}reportCrashes\("/.test(read(file))), []);
});

// A path the log may show is one the server serves (src/served-paths.ts), and a path it does not know is logged as a
// fixed word: a path missing from the list hides where a request failed.
test("every path the source spells is among those the log knows by name", () => {
  // The client's own page server, whose requests no log names, and the ends of the paths that wall-addresses.ts puts together.
  const files = sourceFiles().filter((file) => !file.startsWith("client/") && !file.startsWith("browser/"));
  const spelled = files.flatMap((file) => segments(read(file)).filter(({ kind, text }) => kind === "string" && /^\/(?:[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)*(?:\.js|\.css)?)?$/.test(text)).map(({ text }) => text));
  assert.ok(spelled.includes("/admin/displays/revoke"));

  // "/tree/v" is a part of the address of the source code, on the About page.
  assert.deepEqual([...new Set(spelled)].filter((path) => !servedPaths.has(path)), ["/tree/v"]);
  assert.ok(servedPaths.has("/wall/events/edit") && servedPaths.has("/wall/screensaver/frame"));
  // A path is a fixed text, so it carries no event, name, pairing code or token.
  for (const path of servedPaths) assert.match(path, /^\/(?:[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)*(?:\.js|\.css)?)?$/);
  // Each is compared whole: a route for every path that begins or looks a certain way would be served and not known here. This one only leads to the wall's own.
  assert.deepEqual(matches("administration.ts", ["comment"], /\b(?:path|pathname)\.(?:startsWith|endsWith|includes|match|split|slice|replace)\(.*?\)|\.(?:test|exec)\((?:url\.)?path(?:name)?\)/g).map((match) => match.replace(/^.*?: /, "")),
    ['pathname.startsWith(wallRootPath + "/")']);
});

// What a command answers is for whoever ran it, and some of it is secret, such as the setup code. A service manager and a
// container runtime keep what they run in a log.
test("the only command that a unit or the image runs by itself is health, whose answer holds versions and the source's own words", () => {
  const packaging = new URL("../packaging/", import.meta.url);
  const units = (readdirSync(packaging, { recursive: true, encoding: "utf8" })).filter((file) => /\.(?:service|timer|socket|path)$/.test(file)).sort();
  assert.deepEqual(units, ["client/openskyframe-client-kiosk.service", "server/openskyframe.service"]);
  const run = [...units.map((file) => new URL(file, packaging)), new URL("../Dockerfile", import.meta.url)]
    .flatMap((file) => readFileSync(file, "utf8").split("\n").filter((line) => !line.startsWith("#") && line.includes("command.ts")));

  assert.deepEqual(run.map((line) => /command\.ts\W+(\S+?)[",]*(?: |$)/.exec(line)?.[1]), ["health", "health"], run.join("\n"));
});

/** What the scripts of the two packages and the Compose path write: for each, the variables its output commands carry. */
const scriptVariables: Record<string, string> = {
  // Counts and seconds, and what wlopm says of the outputs, which is looked at and not shown.
  "client/display-power": "outputs shown",
  "client/kiosk-client": "given missing waited",
  // An option refused as none of Firefox's, from the machine's own settings.
  "client/kiosk-session": "HOME option",
  // The display manager's name, the state file's path, and the kiosk account's entry, which is looked at and not shown.
  "client/openskyframe-client-kiosk-autostart": "manager state",
  "client/openskyframe-client-kiosk-setup": "entry",
  "client/postrm": "state",
  // Versions, exit statuses, the names of images and packages, and commands to run by hand.
  "compose/renew-certificate.sh": "report schema service status version",
  "compose/update.sh": "0 image previous to",
  // The server's address, and the backup destination's path, on the terminal of the administrator who sets both.
  "server/openskyframe-setup": "address_settings destination drop_in origin settings",
  "server/openskyframe-update": "1 2 cache installed loop package previous_package to usage",
  // What the update command answers: its lines are command.ts's own texts.
  "update-loop.sh": "1 answer last last_done package_version_separator result status told update_again update_by_hand version_grammar version_separator",
};

test("every variable that a packaged script writes out is listed, and no script traces its commands", () => {
  const packaging = new URL("../packaging/", import.meta.url);
  const scripts = (readdirSync(packaging, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile()).map((entry) => `${entry.parentPath}/${entry.name}`.slice(fileURLToPath(packaging).length).replace(/^\//, "")).sort()
    .filter((file) => /^#!.*\bsh\b/.test(readFileSync(new URL(file, packaging), "utf8")) || file.endsWith(".sh"));
  assert.ok(scripts.includes("client/kiosk-idle") && scripts.includes("server/openskyframe-setup") && scripts.includes("update-loop.sh"), scripts.join(" "));
  const found: Record<string, string> = {};
  for (const file of scripts) {
    const code = readFileSync(new URL(file, packaging), "utf8").split("\n").filter((line) => !/^\s*#/.test(line)).join("\n").replaceAll("\\\n", " ");
    assert.doesNotMatch(code, /\bset -\w*[xv]|\bsh -\w*[xv]/, file);
    const written = [...code.matchAll(/\b(?:echo|printf|logger|systemd-cat|cat)\b.*/g)].flatMap(([command]) => [...command.matchAll(/\$\{?(\w+|[@*?])/g)].map(([, name]) => name as string));
    if (written.length) found[file] = [...new Set(written)].sort().join(" ");
  }

  assert.deepEqual(found, scriptVariables);
});

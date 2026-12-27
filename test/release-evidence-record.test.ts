// The release evidence record for v0.1 (docs/release/v0.1-evidence-record.md), read against the PRD it accounts for:
// every release acceptance checklist item, non-functional target and architecture gate of the PRD has its row.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const prd = readFileSync(new URL("../docs/product/PRD.md", import.meta.url), "utf8");
const record = readFileSync(new URL("../docs/release/v0.1-evidence-record.md", import.meta.url), "utf8");

/** The lines of a document's section, from its heading to the next heading of the same or a higher level. */
function section(document: string, heading: string): string {
  const lines = document.split("\n");
  const start = lines.findIndex((line) => line.replace(/^#+ /, "") === heading && line.startsWith("#"));
  assert.notEqual(start, -1, `no section headed "${heading}"`);
  const level = lines[start]!.indexOf(" ");
  const end = lines.findIndex((line, index) => index > start && /^#+ /.test(line) && line.indexOf(" ") <= level);
  return lines.slice(start + 1, end === -1 ? undefined : end).join("\n");
}

/** A markdown table's body rows, each as its cells keyed by the header's column names. */
function tableRows(text: string): Record<string, string>[] {
  const lines = text.split("\n").filter((line) => line.startsWith("|"));
  const cells = (line: string) => line.slice(1, -1).split(" | ").map((cell) => cell.trim());
  const [header, , ...body] = lines;
  assert.ok(header, "no table");
  const columns = cells(header);
  return body.map((line) => {
    const row = cells(line);
    assert.equal(row.length, columns.length, `a row with ${row.length} cells under ${columns.length} columns: ${line}`);
    return Object.fromEntries(columns.map((column, index) => [column, row[index]!]));
  });
}

const checklistRows = tableRows(section(record, "Acceptance checklist"));
const targetRows = tableRows(section(record, "Non-functional targets"));
const gateRows = tableRows(section(record, "Architecture gates"));

/** The PRD's checklist items, in the PRD's words, that no row of the record's checklist table carries. */
function checklistItemsWithoutARow(prdText: string, rows: Record<string, string>[]): string[] {
  const items = [...section(prdText, "8. Release acceptance checklist").matchAll(/^- \[[ x]\] (.+)$/gm)].map(([, item]) => item!);
  assert.ok(items.length > 0, "the PRD's checklist has no items");
  return items.filter((item) => !rows.some((row) => row["Item"] === item));
}

test("every item of the PRD's release acceptance checklist has a row in the record, in the PRD's words", () => {
  assert.deepEqual(checklistItemsWithoutARow(prd, checklistRows), []);
});

test("a checklist item added to the PRD without a row in the record is named as missing", () => {
  const added = "Verify a checklist item nobody has given a row.";
  const longerPrd = prd.replace("## 9. Architecture gates", `- [ ] ${added}\n\n## 9. Architecture gates`);
  assert.deepEqual(checklistItemsWithoutARow(longerPrd, checklistRows), [added]);
});

test("every row of the PRD's non-functional table has a row in the record, with its area and target in the PRD's words", () => {
  const targets = tableRows(section(prd, "7. Nonfunctional requirements (initial targets, unvalidated)"));
  assert.equal(targets.length, 8);
  assert.deepEqual(
    targetRows.map((row) => [row["ID"], row["Area"], row["Target"]]),
    targets.map((row) => [row["ID"], row["Area"], row["Proposed target / verification"]]),
  );
});

test("every open gate of the PRD's gate table has a row in the record, with its name in the PRD's words", () => {
  // No gate in the PRD's table is closed yet: each still asks for evidence.
  const gates = tableRows(section(prd, "9. Architecture gates and remaining blockers"));
  assert.equal(gates.length, 14);
  assert.deepEqual(
    gateRows.map((row) => [row["ID"], row["Gate"]]),
    gates.map((row) => [row["ID"], row["Gate / unresolved detail"]]),
  );
});

/** The owning components a row names, by their slugs. */
const owners = (row: Record<string, string>) => [...row["Owning component"]!.matchAll(/`([a-z-]+)`/g)].map(([, slug]) => slug);

test("every checklist row names its owning components as the spec's ownership table assigns them", () => {
  // Spec #91, "Ownership of the checklist items", by each item's opening words.
  const assigned: [string, string[]][] = [
    ["Approve MVP scope", ["release-validation"]],
    ["Close technical architecture gates", ["release-validation"]],
    ["Verify native Linux touchscreen input", ["packaging"]],
    ["Verify calendar view", ["native-calendar-completion", "calendar-views", "household-profiles"]],
    ["Verify Google create/edit/delete", ["google-oauth-trial", "google-calendar-sync"]],
    ["Verify no-provider startup", ["packaging", "home-assistant"]],
    ["Verify first administrator setup", ["sign-in-attempt-limit", "packaging"]],
    ["Verify four-region constrained layout", ["layout-widgets", "design-system-themes"]],
    ["Verify chores/recurrence, lists and meals", ["chores", "shared-lists", "meals"]],
    ["Verify HA connected", ["home-assistant", "cameras-doorbell"]],
    ["Verify privacy rules", ["google-calendar-sync", "layout-widgets", "household-profiles"]],
    ["Install and verify Compose/browser", ["packaging"]],
    ["Verify unauthorized requests", ["sign-in-attempt-limit"]],
    ["Verify automatic scheduled backup", ["backups-updates"]],
    ["Verify local-server loss", ["calendar-views", "layout-widgets", "meals", "release-validation"]],
    ["Document setup, license notices", ["release-validation"]],
  ];
  for (const [opening, slugs] of assigned) {
    const rows = checklistRows.filter((row) => row["Item"]!.startsWith(opening));
    assert.equal(rows.length, 1, opening);
    assert.deepEqual(owners(rows[0]!), slugs, opening);
  }
});

test("every row of the three tables names at least one owning component by a known slug", () => {
  const slugs = new Set([
    "backups-updates", "native-calendar-completion", "sign-in-attempt-limit", "household-profiles", "design-system-themes",
    "calendar-views", "layout-widgets", "google-oauth-trial", "google-calendar-sync", "chores", "shared-lists", "meals",
    "home-assistant", "cameras-doorbell", "packaging", "release-validation",
  ]);
  for (const row of [...checklistRows, ...targetRows, ...gateRows]) {
    assert.ok(owners(row).length > 0, `${row["ID"]} names no owning component`);
    for (const slug of owners(row)) assert.ok(slugs.has(slug), `${row["ID"]} names ${slug}, which is no component's slug`);
  }
});

test("every row says what kind of evidence closes it, and has a result, an evidence, a configuration and an issue cell", () => {
  const kinds = new Set(["named test", "CI run", "measurement record", "hardware session record", "document"]);
  const results = new Set(["pass", "fail", "accepted limitation", "not yet"]);
  for (const row of [...checklistRows, ...targetRows, ...gateRows]) {
    const named = row["Evidence kind"]!.split(", ");
    assert.ok(named.length > 0 && named.every((kind) => kinds.has(kind)), `${row["ID"]}: evidence kind "${row["Evidence kind"]}"`);
    assert.ok(results.has(row["Result"]!), `${row["ID"]}: result "${row["Result"]}"`);
    for (const column of ["Evidence", "Configuration", "Issue"]) assert.ok(row[column], `${row["ID"]} has no ${column} cell`);
  }
});

test("the record has a place for the release candidate's tag, the pinned Node version and the owner's sign-off", () => {
  const candidate = section(record, "Release candidate");
  for (const place of ["Release candidate tag", "Pinned Node version", "Owner's sign-off"]) {
    assert.match(candidate, new RegExp(`^- \\*\\*${place}\\*\\*: .+`, "m"), place);
  }
  // Once recorded, the pinned version is the one .node-version holds.
  const pinned = readFileSync(new URL("../.node-version", import.meta.url), "utf8").trim();
  const recorded = /^- \*\*Pinned Node version\*\*: (\S+)/m.exec(candidate)![1];
  assert.ok(recorded === "not" || recorded === pinned, `the record's pinned Node version is ${recorded}, .node-version holds ${pinned}`);
});

test("the record states that a change after the release candidate lists the rows it reopens", () => {
  assert.match(record, /A change merged after the release candidate's tag lists the rows it reopens\./);
});

/** The checklist row with the given ID. */
function checklistRow(id: string): Record<string, string> {
  const row = checklistRows.find((candidate) => candidate["ID"] === id);
  assert.ok(row, `no checklist row ${id}`);
  return row;
}

test("the local-server loss row passes only when the calendar is kept and everything else says it is unavailable", () => {
  const row = checklistRow("C-15");
  assert.match(row["Item"]!, /^Verify local-server loss/);
  const pass = row["Pass when"]!;
  for (const kept of ["Only the calendar is kept", "disconnected calendar snapshot", "calendar-derived widgets", "the meal overlay"]) {
    assert.ok(pass.includes(kept), kept);
  }
  assert.ok(pass.includes(`chores, shared lists, the meals widget and Home Assistant content, cameras included, say "Unavailable while disconnected"`));
  assert.ok(pass.includes("The row passes on that behaviour and on nothing more."));
});

test("the clean restore row passes when no live credential nor the secret store's key is archived and each integration asks again", () => {
  const row = checklistRow("C-14.1");
  assert.deepEqual(owners(row), ["backups-updates"]);
  assert.match(row["Pass when"]!, /A backup archive carries no live integration credentials and not the integration secret store's key/);
  assert.match(row["Pass when"]!, /after a restore into a clean environment each integration asks for fresh authorization/);
});

test("the migration recovery row names backups-updates as the owner of its evidence: numbered migrations run at start", () => {
  const row = checklistRow("C-14.2");
  assert.deepEqual(owners(row), ["backups-updates"]);
  assert.match(row["Pass when"]!, /Every stored-data change arrives as a numbered migration run at start, and `backups-updates`' evidence/);
});

test("every checklist row has a procedure outline naming the installation paths and the architectures it is shown on", () => {
  for (const { ID: id } of checklistRows) {
    const outline = section(record, id!);
    for (const part of ["Installation paths", "Architectures", "Steps"]) {
      assert.match(outline, new RegExp(`^- \\*\\*${part}\\*\\*: .+`, "m"), `${id}: ${part}`);
    }
  }
});

test("the accessibility row names the automated audit, run on every page of the walk, and the check that they open every page served, as the evidence for what automation covers", () => {
  const evidence = targetRows.find((row) => row["ID"] === "N-05")?.["Evidence"];
  assert.ok(evidence, "no N-05 row");
  const named = [...evidence.matchAll(/`([^`]+\.(?:ts|md))`/g)].map(([, file]) => file!);
  for (const file of ["test/browser/accessibility-audit.ts", "test/browser/touch-target-walk.ts", "test/browser/page-coverage.test.ts", "docs/accessibility/wcag-2.2-record.md"]) {
    assert.ok(named.includes(file), `Expected the N-05 evidence to name ${file}: ${evidence}`);
  }
  for (const file of named) assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), `Expected ${file}, which the N-05 evidence names, to exist`);
  assert.match(evidence, /what automation covers/i);
});

// The runtime section (#250): the one Node every supported installation runs, and what Node's documentation says, on
// that version, of each Node feature the server relies on that Node has not always called stable.
const pinnedNode = readFileSync(new URL("../.node-version", import.meta.url), "utf8").trim();
const runtime = () => section(record, "Runtime");

test("the record's runtime section names the one exact Node 24 version .node-version pins, and Node 22 as CI's development configuration only", () => {
  assert.match(pinnedNode, /^24\.\d+\.\d+$/);
  const named = /^- \*\*Pinned Node version\*\*: (\S+), /m.exec(runtime())?.[1];
  assert.equal(named, pinnedNode, `the runtime section names ${named} as the pin, .node-version holds ${pinnedNode}`);
  assert.match(runtime(), /^- \*\*Node 22\*\*: runs in CI only, as a development configuration, and is not a supported installation\./m);
});

test("the runtime section says how each artefact's Node is checked: the image's comes from the Node image the Dockerfile pins by digest, and only the two packages' against nodejs.org's checksum", () => {
  const dockerfile = readFileSync(new URL("../Dockerfile", import.meta.url), "utf8");
  const image = /^FROM (node:\S+)@sha256:[0-9a-f]{64} AS node$/m.exec(dockerfile)?.[1];
  assert.ok(image, "the Dockerfile's Node stage is not a node image pinned by digest");
  const pin = /^- \*\*Pinned Node version\*\*: .+$/m.exec(runtime())?.[0] ?? "";
  assert.ok(pin.includes(`The runtime image copies its Node from Docker Hub's \`${image}\` image, which the \`Dockerfile\` pins by digest`), pin);
  assert.ok(pin.includes("The native server package and the packaged client take theirs from nodejs.org's archive, used only when its SHA-256 checksum is the one nodejs.org publishes for it"), pin);
});

test("the runtime section records, as a limitation accepted for v0.1 with its date, which copy of the pinned Node the fast suite and the Firefox suite run on", () => {
  const limitation = /^- \*\*Accepted limitation for v0\.1\*\*: .+$/m.exec(runtime())?.[0] ?? "";
  for (const stated of [
    "The fast suite runs on the server package's copy of Node only, not on the image's or the packaged client's",
    `the Firefox suite runs on the same version, ${pinnedNode}, as \`actions/setup-node\` installs it, not on a packaged copy`,
    "Every copy is the same version",
  ]) assert.ok(limitation.includes(stated), `Expected "${stated}": ${limitation}`);
  assert.match(limitation, /The owner accepted this on \d{4}-\d\d-\d\d\.$/);
  assert.doesNotMatch(runtime(), /for the owner to confirm|not yet accepted/);
});

/** The rows of the runtime section's table of the Node features the server relies on. */
const features = () => tableRows(section(record, "Node features the server relies on"));

test("the runtime section gives, for each of the three Node features the server relies on, the stability level Node's documentation of the pinned version gives it and the date it was read", () => {
  const levels = new Set([
    "0 - Deprecated", "1 - Experimental", "1.0 - Early development", "1.1 - Active development", "1.2 - Release candidate",
    "2 - Stable", "3 - Legacy",
  ]);
  const rows = features();
  assert.deepEqual(rows.map((row) => row["Feature"]), [
    "The built-in SQLite module, `node:sqlite`",
    "`module.stripTypeScriptTypes`, which strips the browser source at start",
    "Running the server's own TypeScript sources directly (type stripping)",
  ]);
  for (const row of rows) {
    const feature = row["Feature"]!;
    assert.ok(levels.has(row[`Stability on Node ${pinnedNode}`] ?? ""), `${feature}: stability "${row[`Stability on Node ${pinnedNode}`]}"`);
    const read = row["Read on"] ?? "";
    assert.match(read, /^\d{4}-\d\d-\d\d$/, `${feature}: read on "${read}"`);
    assert.equal(new Date(`${read}T00:00:00Z`).toISOString().slice(0, 10), read, `${feature}: ${read} is no date`);
    assert.ok(row["Node's documentation"]?.includes(`https://nodejs.org/docs/v${pinnedNode}/api/`), `${feature}: not read from the documentation of Node ${pinnedNode}`);
  }
});

test("the runtime section records the mitigation and the fallbacks, and that raising the pin after the release is an update through backup and rollback", () => {
  const text = runtime();
  for (const part of ["Mitigation", "Fallbacks", "Raising the pin after the release"]) {
    assert.match(text, new RegExp(`^- \\*\\*${part}\\*\\*: .+`, "m"), part);
  }
  assert.match(text, /Raising the pin after the release\*\*: an update like any other, which goes through `backups-updates`' backup and rollback/);
});

test("the runtime section records the administrator guide's sentence on the supported runtime, naming the pinned version and the refusal", () => {
  const sentence = /^- \*\*Administrator guide's requirements sentence\*\* \(#260\): "(.+)"$/m.exec(runtime())?.[1];
  assert.ok(sentence, "no sentence recorded for the administrator guide");
  assert.ok(sentence.includes(`Node.js ${pinnedNode}`), sentence);
  assert.match(sentence, /refuses to start/);
});

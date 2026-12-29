// Diagnostics: the Diagnostics page of administration, the Diagnostics report it downloads, and the diagnostics
// command that prints the same report from the data directory when the server will not start. Requests to the
// application's handler and runs of the command-line entry point over a data directory that holds the recorded
// household, or a household seeded with marker strings in every place that holds household content or a secret.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { applicationVersion } from "../src/application-version.ts";
import { runCommand } from "../src/command.ts";
import type { TableDeclaration } from "../src/credential-registry.ts";
import type { DiagnosticsSectionSource } from "../src/diagnostics.ts";
import { householdMigrations, type Migration } from "../src/household-migrations.ts";
import { operationalLog } from "../src/operational-log.ts";
import { recordedDatabase } from "./database-recording.ts";
import { privateDataDirectory, recordedPasswordCost, withDatabase, writeDatabase } from "./recorded-household.ts";
import { origin, password } from "./series-fixture.ts";

type Options = Partial<Parameters<typeof openAdministration>[0]>;

function recordedDirectory(t: TestContext) {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-1"));
  return directory;
}

/** Requests to an application opened on a data directory, by a signed-in administrator unless no cookie is given. */
function opened(t: TestContext, directory: string, options: Options = {}) {
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost, ...options });
  let closed = false;
  const close = () => {
    if (!closed) app.close();
    closed = true;
  };
  t.after(close);
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  const signIn = async (with_ = password) => {
    const cookie = (await post("/sign-in", { password: with_ })).headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie, "Expected the administrator to sign in");
    return cookie;
  };
  return { app, send, post, signIn, close };
}

type Opened = ReturnType<typeof opened>;

async function setUpBackups(household: Opened, admin: string) {
  const shown = await (await household.post("/admin/backups/recovery-key", {}, admin)).text();
  const recoveryKey = shown.match(/<code class="recovery-key">([^<]+)<\/code>/)?.[1];
  assert.ok(recoveryKey, "Expected a recovery key to be shown");
  assert.equal((await household.post("/admin/backups/recovery-key/confirm", { recoveryKey }, admin)).status, 303);
  return recoveryKey;
}

const htmlEntities: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"' };
const unescaped = (text: string) => text.replace(/&(?:amp|lt|gt|quot);/g, (entity) => htmlEntities[entity]);

/** Each section of the Diagnostics page: its heading, and its named fields in order as "name: value". */
function pageSections(page: string) {
  const main = page.match(/<h1>Diagnostics<\/h1>([\s\S]*)<\/section>/)?.[1] ?? "";
  return main.split(/<h2>/).slice(1).map((part) => ({
    title: unescaped(part.slice(0, part.indexOf("</h2>"))),
    fields: Array.from(part.matchAll(/<dt>([^<]*)<\/dt>\s*<dd>([^<]*)<\/dd>/g), ([, name, value]) => `${unescaped(name)}: ${unescaped(value)}`),
  }));
}

/** Each section of the Diagnostics report: its heading, and its named fields in order as "name: value". */
function reportSections(report: string) {
  return report.split(/^== /m).slice(1).map((part) => ({
    title: part.slice(0, part.indexOf(" ==")),
    fields: part.split("\n").slice(1).map((line) => line.replace(/^(?:- | {2})/, "")).filter((line) => /^[^:]+: /.test(line)),
  }));
}

function field(sections: ReturnType<typeof pageSections>, title: string, name: string) {
  const section = sections.find((one) => one.title === title);
  assert.ok(section, `Expected a section ${title}`);
  return section.fields.filter((line) => line.startsWith(name + ": ")).map((line) => line.slice(name.length + 2));
}

test("the Diagnostics page shows a signed-in administrator the version, the schema version, the runtime version, the operating system, the architecture and the household timezone, and is refused without a session", async (t) => {
  const household = opened(t, recordedDirectory(t), { buildIdentity: "0123abcd" });

  const refused = await household.send("/admin/diagnostics");
  const page = await (await household.send("/admin/diagnostics", await household.signIn())).text();

  assert.equal(refused.status, 303);
  assert.equal(refused.headers.get("location"), "/sign-in");
  assert.doesNotMatch(await refused.text(), /0\.1\.0/);
  const sections = pageSections(page);
  assert.deepEqual(field(sections, "Installation", "Application version"), [applicationVersion]);
  assert.deepEqual(field(sections, "Installation", "Build identity"), ["0123abcd"]);
  assert.deepEqual(field(sections, "Installation", "Schema version"), [String(householdMigrations.length)]);
  assert.deepEqual(field(sections, "Installation", "Runtime version"), [`Node.js ${process.version}`]);
  assert.deepEqual(field(sections, "Installation", "Architecture"), [process.arch]);
  assert.equal(field(sections, "Installation", "Operating system")[0]?.split(" ")[0], process.platform);
  assert.deepEqual(field(sections, "Household", "Household timezone"), ["America/Chicago"]);
  assert.deepEqual(field(sections, "Household", "Events"), ["2"]);
  assert.deepEqual(field(sections, "Household", "Series"), ["1"]);
  assert.deepEqual(field(sections, "Household", "Paired wall displays"), ["1"]);
});

test("the administration page links the Diagnostics page", async (t) => {
  const household = opened(t, recordedDirectory(t));

  const page = await (await household.send("/admin", await household.signIn())).text();

  assert.match(page, /<a href="\/admin\/diagnostics">Diagnostics<\/a>/);
});

test("the Diagnostics page lists the recent backup runs with their outcome and reason, the last update with its outcome, and the migrations applied with their numbers and names", async (t) => {
  const directory = recordedDirectory(t);
  let household = opened(t, directory);
  let admin = await household.signIn();
  assert.equal((await household.post("/admin/backups", {}, admin)).status, 409);
  await setUpBackups(household, admin);
  assert.equal((await household.post("/admin/backups", {}, admin)).status, 303);
  household.close();
  const notStarted = await runCommand(["prepare-update"], { environment: { OPENSKYFRAME_DATA_DIR: directory }, freeSpace: () => 0 });
  assert.equal(notStarted.status, 1);
  household = opened(t, directory);
  admin = await household.signIn();

  const sections = pageSections(await (await household.send("/admin/diagnostics", admin)).text());

  assert.deepEqual(field(sections, "Backups", "Backups"), ["working"]);
  assert.deepEqual(field(sections, "Recent backup runs", "Outcome"), ["succeeded", "failed"]);
  assert.deepEqual(field(sections, "Recent backup runs", "Kind"), ["on-demand", "on-demand"]);
  assert.deepEqual(field(sections, "Recent backup runs", "Reason"), ["not-set-up"]);
  assert.deepEqual(field(sections, "Last update", "Outcome"), ["not-started"]);
  assert.deepEqual(field(sections, "Last update", "Reason"), ["not-enough-free-space"]);
  assert.deepEqual(field(sections, "Migrations applied", "Migration"),
    householdMigrations.map(({ number, name }) => `${number} ${name}`));
});

test("the Diagnostics report carries the same sections and fields as the page and is served as a plain text attachment that is never cached, and is refused without a session", async (t) => {
  const household = opened(t, recordedDirectory(t), { now: () => Date.parse("2027-06-01T12:00:00Z") });
  const admin = await household.signIn();
  await setUpBackups(household, admin);
  assert.equal((await household.post("/admin/backups", {}, admin)).status, 303);

  const page = await (await household.send("/admin/diagnostics", admin)).text();
  const response = await household.send("/admin/diagnostics/report", admin);
  const refused = await household.send("/admin/diagnostics/report");

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.match(response.headers.get("content-disposition") ?? "", /^attachment; filename="openskyframe-diagnostics\.txt"$/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const report = await response.text();
  assert.match(report, /^OpenSkyframe diagnostics report\n/);
  assert.deepEqual(reportSections(report), pageSections(page));
  assert.ok(pageSections(page).flatMap(({ fields }) => fields).length > 15);
  assert.equal(refused.status, 303);
  assert.doesNotMatch(await refused.text(), /diagnostics report/i);
});

/** A component's diagnostics section, standing in for an integration's: one field read from the household database. */
const testSection: DiagnosticsSectionSource = {
  title: "Test integration",
  read: (database) => [
    { name: "Test integration status", value: "connected" },
    { name: "Wall displays seen by the test integration", value: Number(database.prepare("SELECT COUNT(*) AS count FROM wall_display").get()?.count) },
  ],
};

test("a section a test registers appears in the page, the report and the diagnostics command's output", async (t) => {
  const directory = recordedDirectory(t);
  const household = opened(t, directory, { diagnosticsSections: [testSection] });
  const admin = await household.signIn();

  const page = await (await household.send("/admin/diagnostics", admin)).text();
  const report = await (await household.send("/admin/diagnostics/report", admin)).text();
  household.close();
  const command = await runCommand(["diagnostics"], { environment: { OPENSKYFRAME_DATA_DIR: directory }, diagnosticsSections: [testSection] });

  assert.equal(command.status, 0);
  for (const sections of [pageSections(page), reportSections(report), reportSections(command.output)]) {
    assert.deepEqual(sections.find(({ title }) => title === "Test integration")?.fields,
      ["Test integration status: connected", "Wall displays seen by the test integration: 1"]);
  }
});

test("the diagnostics command prints the report for a data directory with no running server, with the same sections as the page but for the time since start", async (t) => {
  const directory = recordedDirectory(t);
  const household = opened(t, directory);
  const page = await (await household.send("/admin/diagnostics", await household.signIn())).text();
  household.close();

  const { status, output } = await runCommand(["diagnostics"], { environment: { OPENSKYFRAME_DATA_DIR: directory } });

  assert.equal(status, 0);
  assert.match(output, /^OpenSkyframe diagnostics report\n/);
  const withoutUptime = (sections: ReturnType<typeof pageSections>) =>
    sections.map(({ title, fields }) => ({ title, fields: fields.filter((line) => !line.startsWith("Time since start: ")) }));
  assert.deepEqual(withoutUptime(reportSections(output)), withoutUptime(pageSections(page)));
  assert.deepEqual(field(reportSections(output), "Installation", "Time since start"), ["not running"]);
});

test("the diagnostics command prints the report for a database at a schema version newer than this version supports, says so, and exits non-zero", async (t) => {
  const directory = recordedDirectory(t);
  const later: Migration = { number: householdMigrations.length + 1, name: "a later version's change", change: () => {} };
  opened(t, directory, { migrations: [...householdMigrations, later] }).close();

  const { status, output } = await runCommand(["diagnostics"], { environment: { OPENSKYFRAME_DATA_DIR: directory } });

  assert.equal(status, 1);
  assert.match(output, /^OpenSkyframe diagnostics report\n/);
  const sections = reportSections(output);
  assert.deepEqual(field(sections, "Installation", "Schema version"), [String(later.number)]);
  assert.deepEqual(field(sections, "Installation", "Schema version supported"), [String(householdMigrations.length)]);
  assert.match(output, new RegExp(`The household database is at schema version ${later.number}, newer than this version of OpenSkyframe supports \\(${householdMigrations.length}\\)\\.`));
  assert.deepEqual(field(sections, "Migrations applied", "Migration").at(-1), `${later.number} unknown to this version`);
  assert.deepEqual(field(sections, "Household", "Household timezone"), ["America/Chicago"]);
});

test("while the update command has an update under way, diagnostics say so with its stage and the version it installs, and nothing else of where it stands", async (t) => {
  const directory = recordedDirectory(t);
  opened(t, directory).close();
  const before = await runCommand(["diagnostics"], { environment: { OPENSKYFRAME_DATA_DIR: directory } });
  writeFileSync(join(directory, "update-progress.json"),
    JSON.stringify({ to: "0.2.0", stage: "installing", left: "MARKER-LEFT-VERSION-77c1", notStarted: "MARKER-NOT-STARTED-1b2f" }), { mode: 0o600 });

  const during = await runCommand(["diagnostics"], { environment: { OPENSKYFRAME_DATA_DIR: directory } });

  assert.deepEqual(field(reportSections(before.output), "Last update", "Update in progress"), ["no"]);
  const sections = reportSections(during.output);
  assert.deepEqual(field(sections, "Last update", "Update in progress"), ["yes"]);
  assert.deepEqual(field(sections, "Last update", "Update in progress stage"), ["installing"]);
  assert.deepEqual(field(sections, "Last update", "Update in progress to version"), ["0.2.0"]);
  assert.doesNotMatch(during.output, /MARKER/);
});

test("the diagnostics command refuses a data directory with no household database, with a one-line reason", async (t) => {
  const { status, output } = await runCommand(["diagnostics"], { environment: { OPENSKYFRAME_DATA_DIR: privateDataDirectory(t) } });

  assert.equal(status, 1);
  assert.equal(output, "There is no household database in the data directory.");
});

/** A component that stores a credential, standing in for an integration: a later build's migration adds its table. */
const integration: Migration = {
  number: householdMigrations.length + 1,
  name: "an integration that stores a token",
  change: (database) => database.exec(`
    CREATE TABLE test_integration (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), access_token TEXT) STRICT;
  `),
};
const integrationCredentials: TableDeclaration[] = [{
  table: "test_integration", holds: "secrets", onRestore: "kept", columns: {
    singleton: { kind: "not-a-secret" },
    access_token: { kind: "live-credential", removal: "value" },
  },
}];

test("for a household seeded with marker strings in every place that holds household content or a secret, the page, the report, the diagnostics command's output and every log line written across its use of each feature of backups and updates hold none of the markers and none of the stored hashes", async (t) => {
  const directory = privateDataDirectory(t);
  const lines: string[] = [];
  const log = operationalLog((line) => lines.push(line));
  const migrations = [...householdMigrations, integration];
  const options: Options = { migrations, credentials: integrationCredentials, log, diagnosticsSections: [testSection] };
  const markers = {
    password: "MARKER-ADMINISTRATOR-PASSWORD-a41c",
    title: "MARKER-EVENT-TITLE-0c2e",
    notes: "MARKER-EVENT-NOTES-9b17",
    location: "MARKER-EVENT-LOCATION-5d03",
    seriesTitle: "MARKER-SERIES-TITLE-71fa",
    exceptionTitle: "MARKER-EXCEPTION-TITLE-2e88",
    exceptionNotes: "MARKER-EXCEPTION-NOTES-c6d5",
    exceptionLocation: "MARKER-EXCEPTION-LOCATION-83b0",
    accessToken: "MARKER-ACCESS-TOKEN-f912",
    keyFile: "MARKER-INTEGRATION-SECRET-STORE-KEY-6a3d",
    profile: "MARKER-PROFILE-b80d",
  };
  const secrets: string[] = Object.values(markers);

  let household = opened(t, directory, options);
  const claimed = await household.post("/setup", { setupCode: household.app.setupCode ?? "", password: markers.password, timezone: "America/Chicago" });
  assert.equal(claimed.status, 303);
  let admin = await household.signIn(markers.password);
  assert.equal((await household.post("/admin/calendar", { visibility: "public", wallEditing: "on" }, admin)).status, 303);
  assert.equal((await household.post("/admin/profiles", { name: markers.profile, colour: "teal" }, admin)).status, 303);
  // A paired wall display, whose credential is the cookie it was given, and one still waiting with its pairing code.
  const displayCookie = async () => {
    const connected = await household.post("/wall/connect", { serverUrl: origin + "/" });
    const cookie = connected.headers.get("set-cookie")?.split(";")[0] ?? "";
    const code = (await (await household.send("/wall", cookie)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1] ?? "";
    assert.ok(cookie && code);
    return { cookie, code };
  };
  const paired = await displayCookie();
  assert.equal((await household.post("/admin/displays", { code: paired.code }, admin)).status, 303);
  const pending = await displayCookie();
  secrets.push(paired.cookie.split("=")[1], pending.cookie.split("=")[1], pending.code);
  const series = randomUUID();
  withDatabase(directory, (database) => {
    database.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone, revision)
      VALUES (?, 'timed', '2027-06-11T14:30:00.000Z', '2027-06-11T15:15:00.000Z', ?, ?, ?, 'America/Chicago', ?)`)
      .run(randomUUID(), markers.title, markers.notes, markers.location, randomUUID());
    database.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone, revision, recurrence_frequency, recurrence_weekdays)
      VALUES (?, 'timed', '2027-06-10T21:00:00.000Z', '2027-06-10T22:00:00.000Z', ?, '', '', 'America/Chicago', ?, 'weekly', 'thursday')`)
      .run(series, markers.seriesTitle, randomUUID());
    database.prepare(`INSERT INTO native_calendar_recurrence_exceptions (series_id, original_date, cancelled, starts_at, ends_at, title, notes, location)
      VALUES (?, '2027-06-17', 0, '2027-06-18T21:00:00.000Z', '2027-06-18T22:00:00.000Z', ?, ?, ?)`)
      .run(series, markers.exceptionTitle, markers.exceptionNotes, markers.exceptionLocation);
    database.prepare("INSERT INTO test_integration VALUES (1, ?)").run(markers.accessToken);
  });
  writeFileSync(join(directory, "integration-secrets.key"), markers.keyFile, { mode: 0o600 });
  const recoveryKey = await setUpBackups(household, admin);
  secrets.push(recoveryKey);
  assert.equal((await household.post("/admin/backups", {}, admin)).status, 303);
  assert.equal((await household.post("/admin/backups/recovery-key/check", { recoveryKey }, admin)).status, 200);
  assert.equal((await household.post("/admin/backups/recovery-key/check", { recoveryKey: markers.accessToken }, admin)).status, 400);
  const hashes = withDatabase(directory, (database) => [
    String(database.prepare("SELECT administrator_hash FROM household").get()?.administrator_hash),
    ...database.prepare("SELECT credential_hash FROM wall_display").all().map(({ credential_hash: hash }) => String(hash)),
  ]);
  assert.equal(hashes.length, 3);

  const page = await (await household.send("/admin/diagnostics", admin)).text();
  const report = await (await household.send("/admin/diagnostics/report", admin)).text();
  household.close();
  const command = await runCommand(["diagnostics"], {
    environment: { OPENSKYFRAME_DATA_DIR: directory }, migrations, diagnosticsSections: [testSection],
  });
  assert.equal(command.status, 0);
  // Each update command, as the wrapper runs them: prepared and completed with the server stopped and started again,
  // then prepared and rolled back.
  const environment = { OPENSKYFRAME_DATA_DIR: directory };
  assert.equal((await runCommand(["prepare-update"], { environment, log, migrations })).status, 0);
  household = opened(t, directory, options);
  assert.equal((await runCommand(["complete-update"], { environment, log, migrations })).status, 0);
  household.close();
  assert.equal((await runCommand(["prepare-update"], { environment, log, migrations })).status, 0);
  assert.equal((await runCommand(["roll-back-update", "--reason", "health-check-failed"], { environment, log })).status, 0);
  household = opened(t, directory, options);
  admin = await household.signIn(markers.password);
  assert.equal((await household.post("/admin/backups", {}, admin)).status, 303);
  household.close();

  assert.match(page, /<h1>Diagnostics<\/h1>/);
  assert.match(report, /== Test integration ==/);
  for (const step of ["start", "stop", "migration", "backup", "recovery-key-check", "prepare-update", "complete-update", "roll-back-update"]) {
    assert.ok(lines.some((line) => line.includes(` step=${step} `)), `Expected a line for ${step}`);
  }
  for (const [name, text] of [["page", page], ["report", report], ["command", command.output], ...lines.map((line) => ["log", line])]) {
    for (const secret of [...secrets, ...hashes]) assert.ok(!text.includes(secret), `${name} holds ${secret}`);
    assert.doesNotMatch(text, /MARKER|AGE-SECRET-KEY/i, name);
  }
});

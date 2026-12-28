// The household of the recorded databases in test/recorded/databases/, and what the application serves from it: a
// household, one paired wall display, two single events, a series with a changed and a cancelled occurrence, and
// one deleted event. A test of the schema version writes a recorded database into a data directory, opens the
// application on it and compares what is served.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import type { openAdministration } from "../src/administration.ts";
import { recordedDatabase } from "./database-recording.ts";
import { withoutCalendarBehind } from "./panel-markup.ts";
import { cardsByDate, lesson, origin, password } from "./series-fixture.ts";

/** The cost the recorded household's administrator password was hashed at. */
export const recordedPasswordCost = 1024;
/** The cookie of the recorded household's paired wall display. */
export const recordedWall = "__Host-openskyframe-wall=recorded-wall-display-credential-0123456789";
export const dentist = "5c0e7a52-3d1b-4f86-9a47-6e2f1b0c8d93";
/** The event the recorded household deleted. */
export const carService = "0b6d2f4e-8a19-4c73-b5e0-9d4a7c1f3e28";

export function privateDataDirectory(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

export function databaseFile(directory: string) {
  return join(directory, "household.sqlite3");
}

/** Reads or changes a data directory's database file directly, while no application has it open. */
export function withDatabase<Result>(directory: string, use: (database: DatabaseSync) => Result) {
  const database = new DatabaseSync(databaseFile(directory));
  try {
    return use(database);
  } finally {
    database.close();
  }
}

/** Writes a database file that only its owner may read, as the household store requires, from statements. */
export function writeDatabase(directory: string, statements: string) {
  writeFileSync(databaseFile(directory), "", { mode: 0o600 });
  withDatabase(directory, (database) => database.exec(statements));
}

const firstEventColumns = "id, kind, starts_at, ends_at, title, notes, location";
const firstEventsTable = `
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('timed', 'all-day')),
      starts_at TEXT NOT NULL,
      ends_at TEXT NOT NULL CHECK (ends_at > starts_at),
      title TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT ''`;

/**
 * The shapes the household database had before the one it has in the recorded database from before schema
 * versions, oldest first: the events table as the server created it then, and the later tables it did not have yet.
 */
export const earlierShapes = [
  {
    name: "without the event timezone column",
    eventColumns: firstEventColumns,
    eventsTable: firstEventsTable,
    absent: ["native_calendar_deleted_events", "native_calendar_recurrence_exceptions"],
  },
  {
    name: "without the revision column",
    eventColumns: `${firstEventColumns}, timezone`,
    eventsTable: `${firstEventsTable},
      timezone TEXT`,
    absent: ["native_calendar_deleted_events", "native_calendar_recurrence_exceptions"],
  },
  {
    name: "without the recurrence columns",
    eventColumns: `${firstEventColumns}, timezone, revision`,
    eventsTable: `${firstEventsTable},
      timezone TEXT,
      revision TEXT NOT NULL DEFAULT 'initial'`,
    absent: ["native_calendar_recurrence_exceptions"],
  },
] as const;

export type EarlierShape = typeof earlierShapes[number];

/**
 * Writes the recorded database from before schema versions in an earlier shape: with the single events only, as
 * no earlier shape held a series, in the events table of that shape, and without the tables that shape did not have.
 */
export function writeEarlierShape(directory: string, { eventColumns, eventsTable, absent }: EarlierShape) {
  writeDatabase(directory, recordedDatabase("before-schema-versions"));
  withDatabase(directory, (database) => database.exec(`
    ${absent.map((table) => `DROP TABLE ${table};`).join("\n")}
    ALTER TABLE native_calendar_events RENAME TO later_events;
    CREATE TABLE native_calendar_events (${eventsTable}
    ) STRICT;
    INSERT INTO native_calendar_events (${eventColumns})
      SELECT ${eventColumns} FROM later_events WHERE recurrence_frequency IS NULL;
    DROP TABLE later_events;
  `));
}

type Application = ReturnType<typeof openAdministration>;

function requests(app: Application) {
  return {
    send: (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } })),
    post: (path: string, fields: Record<string, string>, cookie = "") => app.handle(new Request(origin + path, {
      method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
    })),
  };
}

const recordedWords = [
  "Dentist", "Main Street", "Bring the forms", "Family picnic", "Bring a blanket", "Piano lesson", "Bring the blue book",
  "Recital", "Town hall", "Bring the black folder", "Car service",
];

/**
 * What the application serves from the recorded household, by reading only: whether the administrator's password
 * signs in, the paired wall displays administration lists, the cards of May and June 2027 on the paired wall
 * display, and for the dentist's visit and three occurrences of the lesson the status of the details page and
 * which of the household's words are on it.
 */
export async function servedFrom(app: Application) {
  const { send, post } = requests(app);
  const signIn = await post("/sign-in", { password });
  const admin = signIn.headers.get("set-cookie")?.split(";")[0] ?? "";
  const administration = await (await send("/admin", admin)).text();
  const month = async (name: string) => {
    const page = await send(`/wall/calendar?month=${name}`, recordedWall);
    return { status: page.status, cards: cardsByDate(await page.text()) };
  };
  const about = async (path: string) => {
    const page = await send(path, recordedWall);
    const served = await page.text();
    // A form's page has the calendar behind its panel, whose words are the month's.
    const text = served.includes("data-calendar-behind=") ? withoutCalendarBehind(served) : served;
    return { status: page.status, words: recordedWords.filter((word) => text.includes(word)) };
  };
  return {
    signIn: signIn.status,
    wallDisplays: Array.from(administration.matchAll(/<span class="display-name">Wall display (\d+)</g), ([, id]) => Number(id)),
    may: await month("2027-05"),
    june: await month("2027-06"),
    dentist: await about(`/wall/events/view?event=${dentist}&month=2027-06`),
    dentistEditForm: await about(`/wall/events/edit?event=${dentist}&month=2027-06`),
    lesson: await about(`/wall/events/view?event=${lesson}&month=2027-06&occurrence=2027-06-10`),
    changedOccurrence: await about(`/wall/events/view?event=${lesson}&month=2027-06&occurrence=2027-06-14`),
    cancelledOccurrence: await about(`/wall/events/view?event=${lesson}&month=2027-06&occurrence=2027-06-21`),
  };
}

/**
 * Posts the create request of the deleted event again, as a delayed retry would: the status of the reply, and
 * whether the event is on the calendar afterwards.
 */
export async function retryDeletedEvent(app: Application) {
  const { send, post } = requests(app);
  const retried = await post("/wall/events", {
    requestId: carService, title: "Car service", kind: "all-day", date: "2027-06-23", month: "2027-06",
  }, recordedWall);
  const june = await (await send("/wall/calendar?month=2027-06", recordedWall)).text();
  return { status: retried.status, onTheCalendar: june.includes("Car service") };
}

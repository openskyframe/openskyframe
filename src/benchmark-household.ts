// The benchmark household (spec #91): a repeatable synthetic household of six household profiles and 2,100 events
// that performance is measured against. It is generated from a seed into a fresh data directory, through the
// household store's interfaces that the request handlers use, so that it holds nothing the product could not have
// stored, and a server is then started on that data directory.
//
// Which events there are, and when each occurs, is fixed: the native calendar's correctness benchmark asserts the
// occurrences of June 2027, the month of the benchmark household's "today". The seed draws everything else: each
// event's identity, title, location, notes and profiles, and each profile's colour.
import { randomBytes } from "node:crypto";
import { newAdministratorPassword } from "./administrator-password.ts";
import { paletteKeys } from "./design-tokens.ts";
import { lockDataDirectoryUnlessInUse } from "./directory-lock.ts";
import { type EventTiming, type RecurrenceRule, type Weekday } from "./event-timing.ts";
import { validAdministratorPasswordLength } from "./household.ts";
import { openHouseholdStore } from "./household-store.ts";
import type { NativeEvent, NativeRecurrenceException } from "./native-calendar.ts";

/** The seed the benchmark household is generated from unless another is given. */
export const benchmarkSeed = 91;
/** The benchmark household's timezone. Most timed events are in another event timezone. */
export const benchmarkTimezone = "America/Chicago";
/** The fixed "today" the benchmark household's events are spread around, as a household date. */
export const benchmarkToday = "2027-06-15";

const profileNames = ["Parent A", "Parent B", "Grandparent", "Teen", "Child", "Toddler"];

/** A seeded source of numbers in [0, 1): mulberry32, so that a seed always draws the same household. */
function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const titles = [
  "Dentist", "Swim practice", "Piano lesson", "Book club", "Parent evening", "Football", "Vet appointment", "Bin day",
  "Grocery run", "Library visit", "Haircut", "Choir", "Dinner with friends", "School play", "Gym", "Car service",
];
const locations = ["", "", "Main Street", "Town hall", "Community pool", "School", "Clinic", "Park"];
const notes = ["", "", "", "Bring the forms", "Bring a snack", "Pay at the desk", "Pick up on the way back"];

function rule(frequency: RecurrenceRule["frequency"], end: { endDate: string } | { count: number } | undefined = undefined, weekdays: Weekday[] = []): RecurrenceRule {
  return { frequency, weekdays, endDate: null, count: null, ...end };
}

const dayAfter = (date: string, days: number) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);

type Timing = EventTiming & { timezone: string | null };

const timed = (startsAt: string, endsAt: string, timezone: string, recurrence?: RecurrenceRule): Timing =>
  ({ kind: "timed", startsAt, endsAt, timezone, ...(recurrence ? { recurrence } : {}) });
const allDay = (startsAt: string, endsAt: string, recurrence?: RecurrenceRule): Timing =>
  ({ kind: "all-day", startsAt, endsAt, timezone: null, ...(recurrence ? { recurrence } : {}) });

/**
 * The benchmark household's events by group, each group's events with the same timing, with what each occurs on in
 * June 2027 in the household timezone. 1,200 single timed, 300 single all-day and 20 all-day over several days,
 * and 580 series of every frequency, with and without an end, ten of them with a cancelled and a changed occurrence.
 */
function eventGroups(): Record<string, Timing[]> {
  const repeat = (count: number, timing: Timing) => Array.from({ length: count }, () => timing);
  return {
    // One at noon UTC on each day from January 1, 2025: 30 of them are in June 2027.
    noon: Array.from({ length: 1200 }, (_, index) => {
      const date = dayAfter("2025-01-01", index);
      return timed(`${date}T12:00:00.000Z`, `${date}T12:30:00.000Z`, "UTC");
    }),
    // One on each day from January 1, 2026: all of them are before June 2027.
    holiday: Array.from({ length: 300 }, (_, index) => allDay(dayAfter("2026-01-01", index), dayAfter("2026-01-01", index + 1))),
    // Friday to Sunday every four weeks from January 2, 2026: June 18 to 20, 2027 is the last.
    trip: Array.from({ length: 20 }, (_, index) => allDay(dayAfter("2026-01-02", 28 * index), dayAfter("2026-01-02", 28 * index + 3))),
    // Mondays at 8:00 AM UTC from January 4, 2027: June 7, 14, 21 and 28.
    weekly: repeat(50, timed("2027-01-04T08:00:00.000Z", "2027-01-04T09:00:00.000Z", "UTC", rule("weekly"))),
    // Mondays and Thursdays, all day, until June 17: June 3, 7, 10, 14 and 17.
    "twice-weekly": repeat(50, allDay("2027-05-03", "2027-05-04", rule("weekly", { endDate: "2027-06-17" }, ["thursday"]))),
    // Daily in 2026, ended on its last day: nothing in June 2027.
    ended: repeat(50, timed("2026-01-01T08:00:00.000Z", "2026-01-01T09:00:00.000Z", "UTC", rule("daily", { endDate: "2026-12-31" }))),
    // Daily for 5 occurrences from June 1: June 1 to 5.
    five: repeat(50, timed("2027-06-01T10:00:00.000Z", "2027-06-01T11:00:00.000Z", "UTC", rule("daily", { count: 5 }))),
    // Daily with no end from June 21: June 21 to 30.
    daily: repeat(50, allDay("2027-06-21", "2027-06-22", rule("daily"))),
    // Monthly on the 31st: June has none.
    "monthly-31st": repeat(50, timed("2027-01-31T08:00:00.000Z", "2027-01-31T09:00:00.000Z", "UTC", rule("monthly"))),
    // Monthly on the 15th from 2020.
    "monthly-15th": repeat(50, timed("2020-01-15T08:00:00.000Z", "2020-01-15T09:00:00.000Z", "UTC", rule("monthly"))),
    // Monthly on the 1st, all day, in 2027: June 1.
    "monthly-first": repeat(10, allDay("2027-01-01", "2027-01-02", rule("monthly", { endDate: "2027-12-31" }))),
    // Yearly on June 10 from 2000.
    yearly: repeat(50, allDay("2000-06-10", "2000-06-11", rule("yearly"))),
    // Yearly at noon in Berlin on June 20 for ten years from 2020: June 20, 2027.
    "yearly-ended": repeat(10, timed("2020-06-20T10:00:00.000Z", "2020-06-20T11:00:00.000Z", "Europe/Berlin", rule("yearly", { count: 10 }))),
    // Yearly on February 29: never in June.
    "leap-day": repeat(50, allDay("2028-02-29", "2028-03-01", rule("yearly"))),
    // Weekly from July 2027: not yet started.
    later: repeat(50, timed("2027-07-05T08:00:00.000Z", "2027-07-05T09:00:00.000Z", "UTC", rule("weekly"))),
    // Wednesdays at 6:00 PM in the household timezone from January 6, 2027: June 2, 9, 16, 23 and 30, of which the
    // occurrence of June 9 is cancelled and that of June 16 moved to Thursday June 17.
    changed: repeat(10, timed("2027-01-07T00:00:00.000Z", "2027-01-07T01:00:00.000Z", benchmarkTimezone, rule("weekly"))),
  };
}

/** The recurrence exceptions of each series of the group "changed". */
const changedOccurrences = (details: () => Omit<NonNullable<NativeRecurrenceException["replacement"]>, "startsAt" | "endsAt">): NativeRecurrenceException[] => [
  { occurrenceDate: "2027-06-09" },
  { occurrenceDate: "2027-06-16", replacement: { startsAt: "2027-06-17T23:00:00.000Z", endsAt: "2027-06-18T00:00:00.000Z", ...details() } },
];

export type BenchmarkLoad =
  | { status: "loaded"; groups: Record<string, string[]> }
  | { status: "refused"; reason: "password-length" | "not-fresh" | "server-running" };

/**
 * Generates the benchmark household from a seed into a data directory that holds no household yet: claims it with
 * the administrator password given and the benchmark timezone, adds the six household profiles, and stores every
 * event as a paired wall display would, through a wall display paired for the purpose and revoked at the end. The
 * calendar is left showing full details with wall editing allowed. It says which events are in each group.
 */
export async function loadBenchmarkHousehold(
  { directory, seed = benchmarkSeed, administratorPassword }: { directory: string; seed?: number; administratorPassword: string },
): Promise<BenchmarkLoad> {
  if (!validAdministratorPasswordLength(administratorPassword)) return { status: "refused", reason: "password-length" };
  const administrator = await newAdministratorPassword(administratorPassword);
  const unlock = lockDataDirectoryUnlessInUse(directory);
  if (!unlock) return { status: "refused", reason: "server-running" };
  let store;
  try {
    store = openHouseholdStore(directory);
  } catch (error) {
    unlock();
    throw error;
  }
  try {
    // Nothing reaches the native calendar of a household not yet claimed, as no wall display can be paired with it.
    if (store.household() || store.profiles.list().length) {
      return { status: "refused", reason: "not-fresh" };
    }
    const random = seededRandom(seed);
    const pick = <Item>(items: readonly Item[]) => items[Math.floor(random() * items.length)];
    const identity = () => {
      const hex = Array.from({ length: 32 }, () => Math.floor(random() * 16).toString(16)).join("");
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${"89ab"[Math.floor(random() * 4)]}${hex.slice(17, 20)}-${hex.slice(20)}`;
    };

    store.claim({ administrator, timezone: benchmarkTimezone });
    // The palette shuffled by the seed, each profile taking the next colour.
    const palette = [...paletteKeys];
    for (let index = palette.length - 1; index > 0; index--) {
      const other = Math.floor(random() * (index + 1));
      [palette[index], palette[other]] = [palette[other], palette[index]];
    }
    for (const [index, name] of profileNames.entries()) {
      if (store.profiles.add(name, palette[index]).status !== "saved") throw new Error("A benchmark household profile was not stored.");
    }
    const profiles = store.profiles.list().map(({ id }) => id);
    const someProfiles = () => profiles.filter(() => random() < 0.2);
    const details = () => ({ title: pick(titles), location: pick(locations), notes: pick(notes), profiles: someProfiles() });

    store.nativeCalendar.saveSettings({ visibility: "public", wallEditing: true });
    // A credential no browser holds, for a wall display that is revoked once every event is stored.
    const display = randomBytes(32).toString("hex");
    store.displays.request(display, "no connection");
    const code = store.displays.pendingCode(display);
    if (!code || !store.displays.approve(code)) throw new Error("The benchmark household's wall display could not be paired.");

    const groups: Record<string, string[]> = {};
    for (const [group, timings] of Object.entries(eventGroups())) {
      groups[group] = timings.map((timing) => {
        const event: NativeEvent = { id: identity(), ...timing, ...details() };
        if (store.createWallEvent(display, event) !== "saved") throw new Error(`An event of the group ${group} was not stored.`);
        return event.id;
      });
    }
    for (const series of groups.changed) {
      for (const exception of changedOccurrences(details)) {
        const read = store.readWallEvent(display, series, null);
        if (read.status !== "visible" || store.changeWallOccurrence(display, series, read.event.revision, exception).status !== "applied") {
          throw new Error("A recurrence exception of the benchmark household was not stored.");
        }
      }
    }
    // The household was fresh, so the one paired wall display is the generator's.
    for (const { id } of store.displays.list()) store.displays.revoke(id);
    return { status: "loaded", groups };
  } finally {
    store.close();
    unlock();
  }
}

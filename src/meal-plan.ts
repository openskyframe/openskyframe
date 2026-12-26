// The meal plan: the household's meal slots across every date, seen one week at a time. A meal slot is a calendar
// date and one of four slot names, and holds at most one meal entry, a single line of text. This module owns what a
// week is, how a slot is addressed and what an entry may be, and knows nothing about pages or wall displays.
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { dateOf, dayOf, isCalendarDate } from "./browser/calendar-date.ts";
import type { TableDeclaration } from "./credential-registry.ts";

/** The four slot names of every date, in the order a date shows them. */
export const mealSlotNames = ["breakfast", "lunch", "dinner", "snack"] as const;
export type MealSlotName = (typeof mealSlotNames)[number];

/** The most characters a meal entry has, once trimmed. */
export const largestEntryLength = 200;

/**
 * The revision of a slot that has never been saved. Every stored change replaces it, clearing included, so a slot
 * that was filled and cleared again does not return to it.
 */
export const initialSlotRevision = "initial";

/** The meal plan and the meal overlay hold no secret. A restored household keeps both, the plan with every revision. */
export const mealPlanTables: readonly TableDeclaration[] = [
  { table: "meal_slots", holds: "no-secret", onRestore: "kept" },
  { table: "meal_overlay", holds: "no-secret", onRestore: "kept" },
];

/** Whether a calendar view shows meal entries on their dates: the two states the meal overlay's control posts. */
export const mealOverlayStates = ["shown", "hidden"] as const;
export type MealOverlayState = (typeof mealOverlayStates)[number];

export function isMealOverlayState(value: string): value is MealOverlayState {
  return (mealOverlayStates as readonly string[]).includes(value);
}

/** A filled meal slot as a calendar view shows it: its date, its slot name and its meal entry. */
export interface ShownMeal {
  date: string;
  name: MealSlotName;
  entry: string;
}

export function isMealSlotName(value: string): value is MealSlotName {
  return (mealSlotNames as readonly string[]).includes(value);
}

/** A slot address names a calendar date and one of the four slot names. */
export function isMealSlot(date: string, slot: string) {
  return isCalendarDate(date) && isMealSlotName(slot);
}

/**
 * The seven dates, Sunday to Saturday, of the week that contains a date: the week the month view lays out in a row.
 * Days are counted from January 1, 1970, which was a Thursday.
 */
export function weekOf(date: string) {
  const day = dayOf(date);
  const sunday = day - (((day + 4) % 7) + 7) % 7;
  return Array.from({ length: 7 }, (_, offset) => dateOf(sunday + offset));
}

/**
 * The Sundays of the weeks before and after the week that contains a date. Weeks are stepped in whole days, so a
 * month's end, a year's end or a change of the household's clocks does not move them.
 */
export function adjacentWeeks(date: string) {
  const sunday = dayOf(weekOf(date)[0]);
  return { previous: dateOf(sunday - 7), next: dateOf(sunday + 7) };
}

/** A slot as it is stored now: its entry, absent when the slot is empty, and its revision. */
export interface MealSlotState {
  entry?: string;
  revision: string;
}

/** Why a typed entry is refused. */
export type EntryRefusal = "line-break" | "length";

/** A typed entry as it is stored: trimmed, and nothing when that leaves no text, which clears the slot. */
export function readEntry(typed: string): { entry?: string } | { refusal: EntryRefusal } {
  const entry = typed.trim();
  if (/[\n\r\u2028\u2029]/.test(entry)) return { refusal: "line-break" };
  if ([...entry].length > largestEntryLength) return { refusal: "length" };
  return entry ? { entry } : {};
}

/**
 * The meal plan of the household database. The caller holds each change in its own transaction, with the pairing
 * check, as the household store does; a change here refuses to run outside one.
 */
export function prepareMealPlan(database: DatabaseSync) {
  const readSlots = database.prepare("SELECT date, slot, entry, revision FROM meal_slots WHERE date >= ? AND date <= ?");
  const readSlot = database.prepare("SELECT entry, revision FROM meal_slots WHERE date = ? AND slot = ?");
  const readOverlay = database.prepare("SELECT shown FROM meal_overlay WHERE singleton = 1");
  const storeOverlay = database.prepare(`
    INSERT INTO meal_overlay (singleton, shown) VALUES (1, ?) ON CONFLICT (singleton) DO UPDATE SET shown = excluded.shown
  `);
  const storeSlot = database.prepare(`
    INSERT INTO meal_slots (date, slot, entry, revision) VALUES (?, ?, ?, ?)
    ON CONFLICT (date, slot) DO UPDATE SET entry = excluded.entry, revision = excluded.revision
  `);

  function stateOf(entry: unknown, revision: unknown): MealSlotState {
    if ((entry !== null && typeof entry !== "string") || typeof revision !== "string") throw new Error("A meal slot is invalid.");
    return entry === null ? { revision } : { entry, revision };
  }

  function slot(date: string, name: MealSlotName): MealSlotState {
    const row = readSlot.get(date, name);
    return row ? stateOf(row.entry, row.revision) : { revision: initialSlotRevision };
  }

  /** Whether the meal overlay is shown: a household that has stored no choice has it hidden. */
  function overlayShown() {
    return readOverlay.get()?.shown === 1;
  }

  return {
    slot,
    overlayShown,
    /**
     * Shows or hides the meal overlay. Asking for the state the household has already stores nothing, and says so.
     */
    showOverlay(state: MealOverlayState) {
      if (!database.isTransaction) throw new Error("The meal overlay is changed inside a transaction.");
      const shown = state === "shown";
      if (shown === overlayShown()) return { status: "unchanged" } as const;
      storeOverlay.run(shown ? 1 : 0);
      return { status: "switched" } as const;
    },
    /** The filled slots from one date to another, both included, by date and then in slot order. Empty slots are left out. */
    filledSlots(first: string, last: string): ShownMeal[] {
      return readSlots.all(first, last).flatMap(({ date, slot: name, entry, revision }) => {
        if (typeof date !== "string" || typeof name !== "string" || !isMealSlotName(name)) throw new Error("A meal slot is invalid.");
        const state = stateOf(entry, revision);
        return state.entry === undefined ? [] : [{ date, name, entry: state.entry }];
      }).sort((one, other) => one.date === other.date
        ? mealSlotNames.indexOf(one.name) - mealSlotNames.indexOf(other.name)
        : one.date < other.date ? -1 : 1);
    },
    /** The week that contains a date: each of its seven dates with its four slots in order. */
    week(date: string) {
      const dates = weekOf(date);
      const stored = new Map(readSlots.all(dates[0], dates[6]).map(({ date: slotDate, slot: name, entry, revision }) =>
        [`${String(slotDate)} ${String(name)}`, stateOf(entry, revision)]));
      return dates.map((day) => ({
        date: day,
        slots: mealSlotNames.map((name) => ({ name, ...stored.get(`${day} ${name}`) ?? { revision: initialSlotRevision } })),
      }));
    },
    /**
     * Saves what was typed into a slot whose form held a revision. A revision that is not the slot's stores nothing
     * and gives the slot as it is now. An entry that cannot be stored is refused. An entry equal to the stored one,
     * an empty one on an empty slot included, stores nothing and keeps the revision.
     */
    save(date: string, name: MealSlotName, heldRevision: string, typed: string) {
      if (!database.isTransaction) throw new Error("A meal slot is changed inside a transaction.");
      const current = slot(date, name);
      if (heldRevision !== current.revision) return { status: "stale", current } as const;
      const read = readEntry(typed);
      if ("refusal" in read) return { status: "refused", refusal: read.refusal } as const;
      if (read.entry === current.entry) return { status: "unchanged" } as const;
      storeSlot.run(date, name, read.entry ?? null, randomUUID());
      return { status: "saved" } as const;
    },
  };
}

export type MealWeek = ReturnType<ReturnType<typeof prepareMealPlan>["week"]>;

/**
 * The revision of a week of the plan, which the plan page carries and the meal plan reply repeats: drawn from its seven
 * dates and the revision of each of their slots, so a page that shows the week is out of date once any of its slots
 * has been saved, and a page of another week has another revision.
 */
export function weekRevision(week: MealWeek) {
  const shown = week.map(({ date, slots }) => [date, slots.map(({ revision }) => revision)]);
  return createHash("sha256").update(JSON.stringify(shown)).digest("base64url");
}

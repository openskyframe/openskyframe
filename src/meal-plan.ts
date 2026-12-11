// The meal plan: the household's meal slots across every date, seen one week at a time. A meal slot is a calendar
// date and one of four slot names, and holds at most one meal entry, a single line of text. This module owns what a
// week is, how a slot is addressed and what an entry may be, and knows nothing about pages or wall displays.
import { randomUUID } from "node:crypto";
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

/** The meal plan holds no secret. A restored household keeps it, with every revision. */
export const mealPlanTables: readonly TableDeclaration[] = [
  { table: "meal_slots", holds: "no-secret", onRestore: "kept" },
];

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

  return {
    slot,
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

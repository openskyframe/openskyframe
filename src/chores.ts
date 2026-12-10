// Chores: the household's chore definitions and their chore occurrences. A definition holds a title, notes and a
// schedule; each household date its schedule falls on has one stored occurrence, created by catching up to the
// household's current date whenever chores are read or changed, and never beyond it, so there is no timer (ADR-0007).
// Every definition so far is a shared chore scheduled every day. This module owns the rules and the two tables and
// knows nothing about pages, wall displays or the clock: the caller gives it the household date and the instant. It
// makes no outbound request.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { dateOf, dayOf, placedDays, type DatePattern } from "./calendar-date.ts";
import type { TableDeclaration } from "./credential-registry.ts";
import { notesLimit, titleLimit } from "./text-limits.ts";

/** Where administration keeps the chore definitions: the page with the list and the form that adds one. */
export const choresPaths = { page: "/admin/chores" } as const;

/** The most characters a chore title and chore notes have, once trimmed: as many as an event's. */
export const choreTitleLimit = titleLimit;
export const choreNotesLimit = notesLimit;

/** The chores hold titles, notes and completion times, and no secret. A restored household keeps them. */
export const choreTables: readonly TableDeclaration[] = [
  { table: "chore_definitions", holds: "no-secret", onRestore: "kept" },
  { table: "chore_occurrences", holds: "no-secret", onRestore: "kept" },
];

/** The schedule of every chore definition so far: every day from its first date. */
const everyDay: DatePattern = { frequency: "daily", weekdays: [] };

/** Why a chore definition as typed is refused. */
export type ChoreRefusal = "title" | "notes";

/** What the administrator typed into the form that adds a chore definition. */
export interface ChoreDraft {
  title: string;
  notes: string;
}

/** A definition as typed, as it is stored: its title and notes trimmed. */
export function readChoreDraft({ title, notes }: ChoreDraft): ChoreDraft | { refusal: ChoreRefusal } {
  const trimmed = { title: title.trim(), notes: notes.trim() };
  if (!trimmed.title || trimmed.title.length > choreTitleLimit || trimmed.title.includes("\0")) return { refusal: "title" };
  if (trimmed.notes.length > choreNotesLimit || trimmed.notes.includes("\0")) return { refusal: "notes" };
  return trimmed;
}

export interface ChoreDefinition {
  id: string;
  title: string;
  notes: string;
}

/** A chore occurrence as the wall display shows it: its definition's title and notes, its due date and its completion. */
export interface ChoreOccurrence {
  definition: string;
  title: string;
  notes: string;
  date: string;
  /** The instant it was completed, absent while it is open. */
  completedAt?: number;
}

/** The state a completion post asks an occurrence to have. */
export type CompletionState = "completed" | "open";

export function isCompletionState(value: string | null): value is CompletionState {
  return value === "completed" || value === "open";
}

function text(value: unknown) {
  if (typeof value !== "string") throw new Error("A chore is invalid.");
  return value;
}

/**
 * The chores of the household database. Every read and change catches up first, and the caller holds each in its
 * own transaction, with the pairing check, as the household store does; a read or change refuses to run outside one.
 */
export function prepareChores(database: DatabaseSync) {
  const definitions = database.prepare("SELECT id, title, notes FROM chore_definitions ORDER BY title, id");
  const caughtUpTo = database.prepare("SELECT id, first_date, caught_up_to FROM chore_definitions");
  const createOccurrence = database.prepare(`
    INSERT INTO chore_occurrences (definition_id, due_date) VALUES (?, ?) ON CONFLICT (definition_id, due_date) DO NOTHING
  `);
  const markCaughtUp = database.prepare("UPDATE chore_definitions SET caught_up_to = ? WHERE id = ?");
  const insertDefinition = database.prepare(`
    INSERT INTO chore_definitions (id, title, notes, first_date, caught_up_to, revision) VALUES (?, ?, ?, ?, NULL, ?)
  `);
  const occurrencesOn = database.prepare(`
    SELECT occurrence.definition_id, occurrence.due_date, occurrence.completed_at, definition.title, definition.notes
    FROM chore_occurrences AS occurrence JOIN chore_definitions AS definition ON definition.id = occurrence.definition_id
    WHERE occurrence.due_date = ? ORDER BY definition.title, definition.id
  `);
  const occurrence = database.prepare("SELECT completed_at FROM chore_occurrences WHERE definition_id = ? AND due_date = ?");
  const setCompletedAt = database.prepare("UPDATE chore_occurrences SET completed_at = ? WHERE definition_id = ? AND due_date = ?");

  function inTransaction() {
    if (!database.isTransaction) throw new Error("Chores are read and changed inside a transaction.");
  }

  /**
   * Creates every occurrence that falls after the date each definition was caught up to, through the household's
   * current date, and records that date. A date already caught up to is not visited again, so a household date that
   * moved backwards creates and removes nothing, and a date that has its occurrence keeps it.
   */
  function catchUp(today: string) {
    inTransaction();
    const to = dayOf(today);
    for (const row of caughtUpTo.all()) {
      const id = text(row.id);
      const firstDay = dayOf(text(row.first_date));
      const from = row.caught_up_to === null ? firstDay : dayOf(text(row.caught_up_to)) + 1;
      if (from > to) continue;
      for (const day of placedDays(everyDay, firstDay, { from, to })) createOccurrence.run(id, dateOf(day));
      markCaughtUp.run(today, id);
    }
  }

  function shownOn(today: string): ChoreOccurrence[] {
    return occurrencesOn.all(today).map((row) => ({
      definition: text(row.definition_id), title: text(row.title), notes: text(row.notes), date: text(row.due_date),
      ...(row.completed_at === null ? {} : { completedAt: Number(row.completed_at) }),
    }));
  }

  return {
    /**
     * Every chore definition, by title, after catching up to the household's current date unless writes are paused,
     * when nothing is created.
     */
    definitions(today: string, writesPaused = false): ChoreDefinition[] {
      if (writesPaused) inTransaction();
      else catchUp(today);
      return definitions.all().map((row) => ({ id: text(row.id), title: text(row.title), notes: text(row.notes) }));
    },
    /**
     * Stores a new shared chore scheduled every day from the household's current date, and catches it up, so it has
     * today's occurrence at once. A draft that cannot be stored is refused.
     */
    create(draft: ChoreDraft, today: string) {
      inTransaction();
      const read = readChoreDraft(draft);
      if ("refusal" in read) return { status: "refused", refusal: read.refusal } as const;
      const id = randomUUID();
      insertDefinition.run(id, read.title, read.notes, today, randomUUID());
      catchUp(today);
      return { status: "created", id } as const;
    },
    /**
     * The occurrences the wall display shows on the household's current date: today's, by their chore's title. They
     * are caught up first unless writes are paused, when only what is stored is shown.
     */
    shown(today: string, writesPaused = false) {
      if (writesPaused) inTransaction();
      else catchUp(today);
      return shownOn(today);
    },
    /**
     * Gives an occurrence the wall display shows the state asked for. Asking for the state it has already changes
     * nothing, so its completion time stays. An occurrence that does not exist, or that the wall display does not
     * show, is left as it is.
     */
    setCompletion(definition: string, date: string, state: CompletionState, today: string, instant: number) {
      catchUp(today);
      const row = date === today ? occurrence.get(definition, date) : undefined;
      if (!row) return { status: "not-shown" } as const;
      const completed = row.completed_at !== null;
      if (completed === (state === "completed")) return { status: "unchanged" } as const;
      setCompletedAt.run(state === "completed" ? instant : null, definition, date);
      return { status: "changed" } as const;
    },
  };
}

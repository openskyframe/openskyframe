// Chores: the household's chore definitions and their chore occurrences. A definition holds a title, notes and a
// schedule; each household date its schedule falls on has one stored occurrence, created by catching up to the
// household's current date whenever chores are read or changed, and never beyond it, so there is no timer (ADR-0007).
// An occurrence nobody completed stays open, and is overdue once its date is before the household's current date.
// An archived chore produces no occurrence after the date it was archived on and keeps the ones it has, which stay
// completable. A change to a definition's title or notes shows on every occurrence at once, as each reads them from its
// definition, while a change to its schedule applies from the next household date, because today's occurrence was
// created before the change and tomorrow's is not created yet. The administrator may skip an overdue occurrence that is
// still open, which marks it as no longer needed, and undo that skip. A definition is assigned to one household
// profile or is a shared chore, and each occurrence keeps the assignee it had on its date: a change of assignment, as
// of schedule, applies from the next household date. While a profile exists its name is read from the profiles, so a
// rename shows everywhere; once it is deleted, what was left of its chores holds its name as text. This module owns
// the rules and the two tables and knows nothing about pages, wall displays or the clock: the caller gives it the
// household date, the instant, how to read the household date of an instant and the profiles there are. It makes no
// outbound request.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { dateOf, dayOf, isCalendarDate, placedDays, weekdayNames, type Weekday } from "./calendar-date.ts";
import type { TableDeclaration } from "./credential-registry.ts";
import { notesLimit, titleLimit } from "./text-limits.ts";

/**
 * Where administration keeps the chore definitions: the page with the lists and the form that adds one, the form that
 * edits one, the confirmation that archives one, the overdue occurrences, the posts that skip one, skip all of one
 * chore's and undo a skip, and chore history.
 */
export const choresPaths = {
  page: "/admin/chores", edit: "/admin/chores/edit", archive: "/admin/chores/archive", overdue: "/admin/chores/overdue",
  skip: "/admin/chores/skip", skipAll: "/admin/chores/skip-all", unskip: "/admin/chores/unskip", history: "/admin/chores/history",
} as const;

/** The most characters a chore title and chore notes have, once trimmed: as many as an event's. */
export const choreTitleLimit = titleLimit;
export const choreNotesLimit = notesLimit;

/** The chores hold titles, notes and completion times, and no secret. A restored household keeps them. */
export const choreTables: readonly TableDeclaration[] = [
  { table: "chore_definitions", holds: "no-secret", onRestore: "kept" },
  { table: "chore_occurrences", holds: "no-secret", onRestore: "kept" },
];

/** The kinds of schedule a chore has: once on a date, every day, or every week on the weekdays selected. */
export const scheduleKinds = ["once", "daily", "weekly"] as const;
export type ScheduleKind = (typeof scheduleKinds)[number];

/**
 * A chore's schedule. A daily or weekly schedule runs from its first date, the household date its definition was
 * created on; a one-time schedule falls on its date alone. None has an end: archiving ends it.
 */
export type ChoreSchedule =
  | { kind: "once"; date: string }
  | { kind: "daily"; from: string }
  | { kind: "weekly"; from: string; weekdays: readonly Weekday[] };

/** Why a chore definition as typed is refused. */
export type ChoreRefusal = "title" | "notes" | "schedule" | "date" | "weekdays" | "assignee";

/** The value of the chore form's assignment that makes a chore a shared chore, assigned to the household. */
export const householdAssigneeValue = "household";

/**
 * Whose a chore definition or a chore occurrence is: the household's, as a shared chore; a household profile's, by its
 * identity and its name as it is now; or a household profile's that was deleted since, by the name it had then.
 */
export type ChoreAssignee =
  | { kind: "household" }
  | { kind: "profile"; id: string; name: string }
  | { kind: "deleted-profile"; name: string };

/**
 * What the administrator typed into the form that adds a chore definition: its title, its notes, the kind of
 * schedule chosen, the date of a one-time chore and the weekdays of a weekly one, and its assignment, which is a
 * household profile's identity or the household's value. Only the fields the chosen kind asks for are read.
 */
export interface ChoreDraft {
  title: string;
  notes: string;
  schedule: string;
  date: string;
  weekdays: readonly string[];
  assignee: string;
}

export const emptyChoreDraft: ChoreDraft = { title: "", notes: "", schedule: "daily", date: "", weekdays: [], assignee: householdAssigneeValue };

function isWeekday(value: string): value is Weekday {
  return (weekdayNames as readonly string[]).includes(value);
}

/**
 * A definition as typed, as it is stored on the household's current date: its title and notes trimmed, its schedule,
 * and the profile it is assigned to, or nothing for a shared chore. A one-time chore on a date not allowed, which
 * unless said otherwise is one before today, a weekly chore with no weekday selected, and an assignment to a profile
 * that is not one of the profiles given, are refused.
 */
export function readChoreDraft(
  { title, notes, schedule, date, weekdays, assignee }: ChoreDraft, today: string, profiles: readonly string[],
  allowsDate = (date: string) => date >= today,
): { title: string; notes: string; schedule: ChoreSchedule; profile: string | null } | { refusal: ChoreRefusal } {
  const trimmed = { title: title.trim(), notes: notes.trim() };
  if (!trimmed.title || trimmed.title.length > choreTitleLimit || trimmed.title.includes("\0")) return { refusal: "title" };
  if (trimmed.notes.length > choreNotesLimit || trimmed.notes.includes("\0")) return { refusal: "notes" };
  const read = readSchedule(schedule, date, weekdays, today, allowsDate);
  if ("refusal" in read) return read;
  if (assignee !== householdAssigneeValue && !profiles.includes(assignee)) return { refusal: "assignee" };
  return { ...trimmed, schedule: read.schedule, profile: assignee === householdAssigneeValue ? null : assignee };
}

function readSchedule(
  schedule: string, date: string, weekdays: readonly string[], today: string, allowsDate: (date: string) => boolean,
): { schedule: ChoreSchedule } | { refusal: ChoreRefusal } {
  switch (schedule) {
    case "once":
      if (!isCalendarDate(date) || !allowsDate(date)) return { refusal: "date" };
      return { schedule: { kind: "once", date } };
    case "daily":
      return { schedule: { kind: "daily", from: today } };
    case "weekly": {
      if (!weekdays.length || !weekdays.every(isWeekday)) return { refusal: "weekdays" };
      return { schedule: { kind: "weekly", from: today, weekdays: weekdayNames.filter((weekday) => weekdays.includes(weekday)) } };
    }
    default: return { refusal: "schedule" };
  }
}

/** The day counts a schedule falls on within a range whose first and last day counts are both part of it. */
export function* scheduledDays(schedule: ChoreSchedule, range: { from: number; to: number }) {
  switch (schedule.kind) {
    case "once": {
      const day = dayOf(schedule.date);
      if (day >= range.from && day <= range.to) yield day;
      return;
    }
    case "daily":
      yield* placedDays({ frequency: "daily", weekdays: [] }, dayOf(schedule.from), range);
      return;
    case "weekly":
      // The weekdays selected alone: unlike a weekly series, the first date's own weekday is not added to them.
      yield* placedDays({ frequency: "weekly", weekdays: schedule.weekdays }, dayOf(schedule.from), range);
  }
}

export interface ChoreDefinition {
  id: string;
  title: string;
  notes: string;
  schedule: ChoreSchedule;
  /** Whose it is now: an occurrence created from now on is that assignee's. */
  assignee: ChoreAssignee;
  /** Drawn anew on every change, so a form filled from an earlier one is known to be out of date. */
  revision: string;
  /** The household date it was archived on, absent while it is current. */
  archivedOn?: string;
}

/** The draft a form that edits a definition is filled with: the definition as it is stored. */
export function draftOf({ title, notes, schedule, assignee }: ChoreDefinition): ChoreDraft {
  return {
    title, notes, schedule: schedule.kind, date: schedule.kind === "once" ? schedule.date : "",
    weekdays: schedule.kind === "weekly" ? schedule.weekdays : [], assignee: assignee.kind === "profile" ? assignee.id : householdAssigneeValue,
  };
}

/**
 * The reason, in words an administrator is shown, why a household profile cannot be deleted while the chores given,
 * which are not archived, are assigned to it: each named by its title.
 */
export function assignedChoresReason(profile: string, titles: readonly string[]) {
  const named = titles.length < 2 ? titles.join("") : `${titles.slice(0, -1).join(", ")} and ${titles[titles.length - 1]}`;
  return titles.length === 1
    ? `${profile} has a chore that is not archived: ${named}. Reassign or archive it first.`
    : `${profile} has chores that are not archived: ${named}. Reassign or archive them first.`;
}

/** A one-time chore whose date has passed: it stays current, marked finished, until the administrator archives it. */
export function isFinished({ schedule, archivedOn }: ChoreDefinition, today: string) {
  return archivedOn === undefined && schedule.kind === "once" && schedule.date < today;
}

/**
 * A chore occurrence as the wall display and history show it: its definition's title and notes, its due date, the
 * assignee it had on that date, and its completion or its skipping, of which it has one at most.
 */
export interface ChoreOccurrence {
  definition: string;
  title: string;
  notes: string;
  date: string;
  assignee: ChoreAssignee;
  /** The instant it was completed, absent while it is open or skipped. */
  completedAt?: number;
  /** The instant the administrator skipped it, absent unless it is skipped. */
  skippedAt?: number;
}

/** The state a completion post asks an occurrence to have. */
export type CompletionState = "completed" | "open";

export function isCompletionState(value: string | null): value is CompletionState {
  return value === "completed" || value === "open";
}

/** The household's current date, and how to read the household date of an instant, both in the household timezone. */
export interface HouseholdToday {
  today: string;
  dateAt(instant: number): string;
}

function text(value: unknown) {
  if (typeof value !== "string") throw new Error("A chore is invalid.");
  return value;
}

/**
 * The stored assignee of a definition or an occurrence: the profile it refers to, with the profile's name now, the name
 * kept as text of a profile deleted since, or neither for a shared chore.
 */
function storedAssignee(row: Record<string, unknown>): ChoreAssignee {
  if (row.profile_id !== null) return { kind: "profile", id: text(row.profile_id), name: text(row.profile_name) };
  if (row.deleted_profile_name !== null) return { kind: "deleted-profile", name: text(row.deleted_profile_name) };
  return { kind: "household" };
}

/** A definition's stored schedule columns, read as its schedule. */
function storedSchedule(row: Record<string, unknown>): ChoreSchedule {
  const from = text(row.first_date);
  switch (row.schedule) {
    case "once": return { kind: "once", date: from };
    case "daily": return { kind: "daily", from };
    case "weekly": return { kind: "weekly", from, weekdays: text(row.weekdays).split(",").filter(isWeekday) };
    default: throw new Error("A chore is invalid.");
  }
}

/** The stored columns of a schedule: its kind, its first date, and its weekdays separated by commas. */
function scheduleColumns(schedule: ChoreSchedule) {
  switch (schedule.kind) {
    case "once": return [schedule.kind, schedule.date, ""] as const;
    case "daily": return [schedule.kind, schedule.from, ""] as const;
    case "weekly": return [schedule.kind, schedule.from, schedule.weekdays.join(",")] as const;
  }
}

/** The earliest instant that can fall on a calendar date in any timezone, which is 14 hours before it starts in UTC. */
function earliestInstantOn(date: string) {
  return Date.parse(`${date}T00:00:00Z`) - 14 * 60 * 60 * 1000;
}

/**
 * The chores of the household database. Every read and change catches up first, and the caller holds each in its
 * own transaction, with the pairing check, as the household store does; a read or change refuses to run outside one.
 */
export function prepareChores(database: DatabaseSync) {
  // A definition with its assignee, whose name is the profile's now while the profile exists.
  const definitionColumns = `
    definition.id, definition.title, definition.notes, definition.schedule, definition.first_date, definition.weekdays, definition.revision,
    definition.archived_on, definition.profile_id, definition.deleted_profile_name, profile.name AS profile_name
    FROM chore_definitions AS definition LEFT JOIN household_profiles AS profile ON profile.id = definition.profile_id`;
  const definitions = database.prepare(`SELECT ${definitionColumns} ORDER BY definition.title, definition.id`);
  const definition = database.prepare(`SELECT ${definitionColumns} WHERE definition.id = ?`);
  const definitionsAssigned = database.prepare(`
    SELECT ${definitionColumns} WHERE definition.profile_id = ? AND definition.archived_on IS NULL ORDER BY definition.title, definition.id
  `);
  const updateDefinition = database.prepare(`
    UPDATE chore_definitions SET title = ?, notes = ?, schedule = ?, first_date = ?, weekdays = ?, profile_id = ?, revision = ? WHERE id = ?
  `);
  // An archived definition is not caught up again: it was caught up to the date it was archived on.
  const caughtUpTo = database.prepare("SELECT id, schedule, first_date, weekdays, caught_up_to, profile_id FROM chore_definitions WHERE archived_on IS NULL");
  // An occurrence is assigned as its definition is when it is created, and keeps that assignee.
  const createOccurrence = database.prepare(`
    INSERT INTO chore_occurrences (definition_id, due_date, profile_id) VALUES (?, ?, ?) ON CONFLICT (definition_id, due_date) DO NOTHING
  `);
  const markCaughtUp = database.prepare("UPDATE chore_definitions SET caught_up_to = ? WHERE id = ?");
  const insertDefinition = database.prepare(`
    INSERT INTO chore_definitions (id, title, notes, schedule, first_date, weekdays, caught_up_to, profile_id, revision) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)
  `);
  // What refers to a profile being deleted holds its name as text from then on, and refers to no profile.
  const keepNameOfDefinitions = database.prepare("UPDATE chore_definitions SET deleted_profile_name = ?, profile_id = NULL WHERE profile_id = ?");
  const keepNameOfOccurrences = database.prepare("UPDATE chore_occurrences SET deleted_profile_name = ?, profile_id = NULL WHERE profile_id = ?");
  // An occurrence with its chore's title and notes, and its assignee, whose name is the profile's now while it exists.
  const occurrenceColumns = `
    occurrence.definition_id, occurrence.due_date, occurrence.completed_at, occurrence.skipped_at, definition.title, definition.notes,
    occurrence.profile_id, occurrence.deleted_profile_name, profile.name AS profile_name
    FROM chore_occurrences AS occurrence JOIN chore_definitions AS definition ON definition.id = occurrence.definition_id
    LEFT JOIN household_profiles AS profile ON profile.id = occurrence.profile_id`;
  // Today's occurrences whatever their state, by their chore's title, then every earlier one that is open or was
  // completed or skipped late enough to be so today, oldest first: which of those was completed or skipped today is read after.
  const occurrencesShown = database.prepare(`
    SELECT ${occurrenceColumns}
    WHERE occurrence.due_date = :today
      OR (occurrence.due_date < :today AND coalesce(occurrence.completed_at, occurrence.skipped_at, :earliest) >= :earliest)
    ORDER BY occurrence.due_date = :today DESC, occurrence.due_date, definition.title, definition.id
  `);
  // The open overdue occurrences, by their chore's title, then oldest first.
  const occurrencesOverdue = database.prepare(`
    SELECT ${occurrenceColumns}
    WHERE occurrence.due_date < ? AND occurrence.completed_at IS NULL AND occurrence.skipped_at IS NULL
    ORDER BY definition.title, definition.id, occurrence.due_date
  `);
  const skipOverdue = database.prepare(`
    UPDATE chore_occurrences SET skipped_at = ?
    WHERE definition_id = ? AND due_date < ? AND completed_at IS NULL AND skipped_at IS NULL
  `);
  const setSkippedAt = database.prepare("UPDATE chore_occurrences SET skipped_at = ? WHERE definition_id = ? AND due_date = ?");
  // The occurrences due in a month, newest first, of one definition when one is given.
  const occurrencesInMonth = database.prepare(`
    SELECT ${occurrenceColumns}
    WHERE occurrence.due_date >= :first AND occurrence.due_date <= :last AND (:definition IS NULL OR occurrence.definition_id = :definition)
    ORDER BY occurrence.due_date DESC, definition.title, definition.id
  `);
  const archival = database.prepare("SELECT title, archived_on FROM chore_definitions WHERE id = ?");
  const markArchived = database.prepare("UPDATE chore_definitions SET archived_on = ?, revision = ? WHERE id = ?");
  const occurrence = database.prepare("SELECT completed_at, skipped_at FROM chore_occurrences WHERE definition_id = ? AND due_date = ?");
  const storedDefinition = (row: Record<string, unknown>): ChoreDefinition => ({
    id: text(row.id), title: text(row.title), notes: text(row.notes), schedule: storedSchedule(row), assignee: storedAssignee(row),
    revision: text(row.revision), ...(row.archived_on === null ? {} : { archivedOn: text(row.archived_on) }),
  });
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
      const schedule = storedSchedule(row);
      const from = row.caught_up_to === null ? -Infinity : dayOf(text(row.caught_up_to)) + 1;
      if (from > to) continue;
      const profile = row.profile_id === null ? null : text(row.profile_id);
      for (const day of scheduledDays(schedule, { from, to })) createOccurrence.run(id, dateOf(day), profile);
      markCaughtUp.run(today, id);
    }
  }

  /**
   * Whether the wall display shows an occurrence on the household's current date: one due today, and an earlier one
   * that is open or was completed or skipped today.
   */
  function isShown({ date, completedAt, skippedAt }: Pick<ChoreOccurrence, "date" | "completedAt" | "skippedAt">, { today, dateAt }: HouseholdToday) {
    if (date === today) return true;
    const settledAt = completedAt ?? skippedAt;
    return date < today && (settledAt === undefined || dateAt(settledAt) === today);
  }

  const instantOf = (value: unknown) => value === null || value === undefined ? undefined : Number(value);

  function storedOccurrence(row: Record<string, unknown>): ChoreOccurrence {
    const completedAt = instantOf(row.completed_at);
    const skippedAt = instantOf(row.skipped_at);
    return {
      definition: text(row.definition_id), title: text(row.title), notes: text(row.notes), date: text(row.due_date),
      assignee: storedAssignee(row), ...(completedAt === undefined ? {} : { completedAt }), ...(skippedAt === undefined ? {} : { skippedAt }),
    };
  }

  function shownOn(household: HouseholdToday): ChoreOccurrence[] {
    return occurrencesShown.all({ today: household.today, earliest: earliestInstantOn(household.today) }).map(storedOccurrence)
      .filter((shown) => isShown(shown, household));
  }

  /** The stored state of one occurrence, or nothing when it does not exist. */
  function stateOf(definition: string, date: string) {
    const row = occurrence.get(definition, date);
    return row && { date, completedAt: instantOf(row.completed_at), skippedAt: instantOf(row.skipped_at) };
  }

  return {
    /**
     * Every chore definition, current and archived, by title, after catching up to the household's current date unless
     * writes are paused, when nothing is created.
     */
    definitions(today: string, writesPaused = false): ChoreDefinition[] {
      if (writesPaused) inTransaction();
      else catchUp(today);
      return definitions.all().map(storedDefinition);
    },
    /**
     * Stores a new chore with the schedule and the assignment drafted, to one of the household profiles given or to
     * the household, and catches it up, so it has today's occurrence at once when its schedule falls on today. A draft
     * that cannot be stored is refused.
     */
    create(draft: ChoreDraft, today: string, profiles: readonly string[]) {
      inTransaction();
      const read = readChoreDraft(draft, today, profiles);
      if ("refusal" in read) return { status: "refused", refusal: read.refusal } as const;
      const id = randomUUID();
      insertDefinition.run(id, read.title, read.notes, ...scheduleColumns(read.schedule), read.profile, randomUUID());
      catchUp(today);
      return { status: "created", id } as const;
    },
    /**
     * Changes a definition's title, notes, schedule and assignment, as edited from a form filled at the revision
     * given, to one of the household profiles given or to the household, after catching it up to the household's
     * current date, so today's and earlier occurrences keep the schedule and the assignee they were created with and
     * the new ones apply from the next date. A daily or weekly chore that stays daily or weekly keeps
     * its first date. A one-time chore may keep a date that has its occurrence; a new date must be after today, as no
     * occurrence is created for today any more. A definition that does not exist, one archived, one changed since the
     * form was filled, and a draft that cannot be stored, are left as they are; a draft that changes nothing keeps its
     * revision.
     */
    edit(id: string, revision: string, draft: ChoreDraft, today: string, profiles: readonly string[]) {
      catchUp(today);
      const row = definition.get(id);
      if (!row) return { status: "missing" } as const;
      const current = storedDefinition(row);
      if (current.archivedOn !== undefined) return { status: "archived", title: current.title } as const;
      if (current.revision !== revision) return { status: "stale", current } as const;
      const read = readChoreDraft(draft, today, profiles, (date) => date > today || occurrence.get(id, date) !== undefined);
      if ("refusal" in read) return { status: "refused", refusal: read.refusal } as const;
      const { schedule } = read;
      const kept = schedule.kind !== "once" && current.schedule.kind !== "once" ? { ...schedule, from: current.schedule.from } : schedule;
      const columns = [read.title, read.notes, ...scheduleColumns(kept), read.profile];
      const stored = [current.title, current.notes, ...scheduleColumns(current.schedule), current.assignee.kind === "profile" ? current.assignee.id : null];
      if (columns.every((column, index) => column === stored[index])) return { status: "unchanged" } as const;
      updateDefinition.run(...columns, randomUUID(), id);
      return { status: "saved" } as const;
    },
    /**
     * Archives a definition on the household's current date, after catching it up to that date, so today's occurrence
     * stays when its schedule falls on today and no later one is created. Its occurrences are kept. A definition that
     * does not exist, or that is already archived, is left as it is.
     */
    archive(id: string, today: string) {
      catchUp(today);
      const row = archival.get(id);
      if (!row) return { status: "missing" } as const;
      if (row.archived_on !== null) return { status: "already-archived", title: text(row.title) } as const;
      markArchived.run(today, randomUUID(), id);
      return { status: "archived" } as const;
    },
    /**
     * The definitions not archived that are assigned to a household profile, by title, as they are stored: an
     * archived one is not asked about, and nothing is caught up.
     */
    assignedTo(profile: string): ChoreDefinition[] {
      inTransaction();
      return definitionsAssigned.all(profile).map(storedDefinition);
    },
    /**
     * Keeps the name a household profile has now, as text, on every definition and occurrence assigned to it, and
     * drops their reference to it, as the profile is about to be deleted in the same transaction. Only archived
     * definitions are assigned to it by then, as a current one refuses the deletion.
     */
    keepNameOf({ id, name }: { id: string; name: string }) {
      inTransaction();
      keepNameOfDefinitions.run(name, id);
      keepNameOfOccurrences.run(name, id);
    },
    /**
     * The occurrences the wall display shows on the household's current date: every one due today, by its chore's
     * title, then every overdue one that is open or was completed or skipped today, oldest first. They are caught up first
     * unless writes are paused, when only what is stored is shown.
     */
    shown(household: HouseholdToday, writesPaused = false) {
      if (writesPaused) inTransaction();
      else catchUp(household.today);
      return shownOn(household);
    },
    /**
     * Gives an occurrence the wall display shows the state asked for. Asking for the state it has already changes
     * nothing, so its completion time stays. An occurrence that does not exist, that the wall display does not show,
     * such as one completed on an earlier date, or that is skipped, is left as it is.
     */
    setCompletion(definition: string, date: string, state: CompletionState, household: HouseholdToday, instant: number) {
      catchUp(household.today);
      const stored = stateOf(definition, date);
      if (!stored || !isShown(stored, household)) return { status: "not-shown" } as const;
      if (stored.skippedAt !== undefined) return { status: "skipped" } as const;
      if ((stored.completedAt !== undefined) === (state === "completed")) return { status: "unchanged" } as const;
      setCompletedAt.run(state === "completed" ? instant : null, definition, date);
      return { status: "changed" } as const;
    },
    /**
     * Every open overdue occurrence on the household's current date, by its chore's title, then oldest first, after
     * catching up unless writes are paused.
     */
    overdue(today: string, writesPaused = false): ChoreOccurrence[] {
      if (writesPaused) inTransaction();
      else catchUp(today);
      return occurrencesOverdue.all(today).map(storedOccurrence);
    },
    /**
     * Skips an open overdue occurrence at the instant given. One already skipped is left as it is; one that does not
     * exist, is due today or later, or is completed, is refused.
     */
    skip(definition: string, date: string, today: string, instant: number) {
      catchUp(today);
      const stored = stateOf(definition, date);
      if (stored?.skippedAt !== undefined) return { status: "unchanged" } as const;
      if (!stored || date >= today || stored.completedAt !== undefined) return { status: "not-overdue" } as const;
      setSkippedAt.run(instant, definition, date);
      return { status: "skipped" } as const;
    },
    /**
     * Skips every open overdue occurrence of one definition at the instant given, and gives how many it skipped. Today's
     * occurrence and completed ones are left as they are. A definition that does not exist is refused.
     */
    skipAll(definition: string, today: string, instant: number) {
      catchUp(today);
      if (!archival.get(definition)) return { status: "missing" } as const;
      return { status: "skipped", count: Number(skipOverdue.run(instant, definition, today).changes) } as const;
    },
    /** Returns a skipped occurrence to open. One that is open is left as it is; one that does not exist or is completed is refused. */
    unskip(definition: string, date: string, today: string) {
      catchUp(today);
      const stored = stateOf(definition, date);
      if (!stored || stored.completedAt !== undefined) return { status: "not-skipped" } as const;
      if (stored.skippedAt === undefined) return { status: "unchanged" } as const;
      setSkippedAt.run(null, definition, date);
      return { status: "unskipped" } as const;
    },
    /**
     * Chore history for a calendar month, such as 2027-06: every occurrence due in it, of current and archived chores
     * alike, newest first, then by its chore's title, of one definition when one is given, after catching up to the
     * household's current date unless writes are paused. It holds each one's state and no word of who changed it.
     */
    history(month: string, { definition }: { definition?: string }, today: string, writesPaused = false): ChoreOccurrence[] {
      if (writesPaused) inTransaction();
      else catchUp(today);
      return occurrencesInMonth.all({ first: `${month}-01`, last: `${month}-31`, definition: definition ?? null }).map(storedOccurrence);
    },
  };
}

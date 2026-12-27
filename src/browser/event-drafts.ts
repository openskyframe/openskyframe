// What was changed in an event panel that was closed without Cancel, kept for the next time the same form is opened. It
// is kept in what the browser keeps for this one window, by what the form is about, until it is saved, cancelled or a day
// old. A password is never kept, and nothing is kept of an event that is gone or on a display whose pairing was revoked.
// Browser source (ADR-0013).
import { dateOf, dayOf, isCalendarDate } from "./calendar-date.ts";
import type { WallClock, WallStorage } from "./wall-connection.ts";
import { changeScopes } from "./wall-addresses.ts";
import { seriesFormFields, wallFormFields } from "./wall-markup.ts";

const draftsKey = "openskyframe.wall.eventDrafts";

/** As long as the calendar is kept without the server. */
export const draftLifetime = 24 * 60 * 60 * 1000;

/** A form control: an input of any type, a choice or a text area, with what the server rendered in it. */
export type DraftField = {
  name: string; type: string; value: string;
  /** Of a checkbox alone. */
  checked?: boolean; defaultChecked?: boolean;
  disabled?: boolean;
  /** Of an input or a text area. */
  defaultValue?: string;
  /** Of a choice. */
  options?: ArrayLike<{ value: string; defaultSelected: boolean }>;
};

/** Each field's name and value as it was left, and a checkbox's as often as one of that name was ticked. */
export type DraftEntries = [name: string, value: string][];

/**
 * What was changed in a form. A unit is one field, or the fields that say one thing together: they are kept and put back
 * together, so that no end is ever put back without its start.
 */
export type Draft = {
  units: string[];
  entries: DraftEntries;
  /** The date an add form was opened for, as the server rendered it. Left out where it is not known. */
  openedFor?: string;
};

/** What a form is about: every form about the same event, occurrence or series has the same draft. The add form names none. */
export type DraftSubject = { event?: string; occurrence?: string; scope?: string };

export type DraftKeeping = { clock: Pick<WallClock, "now">; session: Pick<WallStorage, "getItem" | "setItem" | "removeItem"> };

type KeptDraft = Draft & { keptAt: number; sent: boolean };

const unitOfField = new Map<string, string>([
  ...[wallFormFields.kind, wallFormFields.startsAt, "endsAt", wallFormFields.date, wallFormFields.lastDate, "timezone"]
    .map((name) => [name, "timing"] as const),
  ...[wallFormFields.repeats, wallFormFields.weekdays, wallFormFields.ends, wallFormFields.endDate, wallFormFields.count]
    .map((name) => [name, "recurrence"] as const),
]);
const unitOf = ({ name }: DraftField) => unitOfField.get(name) ?? name;

/** What a form says of where it leads back to and what it is about, which the form that is given the draft says for itself. */
const statedByForm: ReadonlySet<string> = new Set([
  wallFormFields.month, wallFormFields.view, wallFormFields.viewDate, wallFormFields.event, wallFormFields.occurrence, wallFormFields.scope,
  seriesFormFields.password,
]);
/** The two hidden fields that belong to a draft: the state of the event it was made on, and the identity its one save has. */
const hiddenInDraft: ReadonlySet<string> = new Set([wallFormFields.revision, "requestId"]);

const holdsDraft = ({ name, type }: DraftField) => name !== "" && !statedByForm.has(name) && !["password", "submit", "button"].includes(type);

/** The value the server rendered, which a browser that fills a reloaded page in again leaves as it is. */
function renderedValue({ value, defaultValue, options }: DraftField) {
  if (!options) return defaultValue ?? value;
  const offered = Array.from(options);
  return (offered.find(({ defaultSelected }) => defaultSelected) ?? offered[0])?.value ?? "";
}

/** Whether a field holds something else than the server rendered. A weekday the page itself ticks is disabled, and is nobody's choice. */
export function isChanged(field: DraftField) {
  if (!holdsDraft(field) || field.type === "hidden") return false;
  return field.type === "checkbox" ? field.disabled !== true && field.checked !== field.defaultChecked : field.value !== renderedValue(field);
}

const dayPart = (value: string) => value.slice(0, 10);

/** The date an add form was opened for: the server rendered it into both kinds of its start. */
export function dateOpenedFor(fields: Iterable<DraftField>) {
  const start = Array.from(fields).find(({ name }) => name === wallFormFields.startsAt);
  return start && dayPart(renderedValue(start));
}

/**
 * The draft in a form: what differs from what the server rendered. A form that the server answered with holds what was
 * posted as rendered: `earlier` is then the draft that was sent, or "unknown", which takes the form as a whole.
 */
export function draftIn(all: Iterable<DraftField>, earlier?: Draft | "unknown"): Draft | undefined {
  const fields = Array.from(all).filter(holdsDraft);
  const units = new Set(fields.filter((field) => isChanged(field) || (earlier === "unknown" && !hiddenInDraft.has(field.name))).map(unitOf));
  if (typeof earlier === "object") for (const unit of earlier.units) units.add(unit);
  if (units.size === 0) return undefined;
  const entries = fields.filter((field) => (hiddenInDraft.has(field.name) || units.has(unitOf(field)))
    && (field.type !== "checkbox" || (field.checked === true && (field.disabled !== true || field.defaultChecked === true))))
    .map(({ name, value }): DraftEntries[number] => [name, value]);
  return { units: [...units], entries, openedFor: earlier === undefined ? dateOpenedFor(fields) : earlier === "unknown" ? undefined : earlier.openedFor };
}

/** How a draft was put back: as it was typed, with its times on another date, or without some of what was typed. */
export type Restored = "as typed" | "moved" | "in part";

/** What the panel says of a draft it put back. */
export const restoredMessages: Record<Restored, string> = {
  "as typed": "What you typed before is back. Cancel discards it.",
  moved: "What you typed before is back, moved to the date this was opened for. Cancel discards it.",
  "in part": "Part of what you typed before is back. Check the date and time. Cancel discards it.",
};

/**
 * The entries of an add form's draft for the date the form is opened for now. A start whose day was typed stays with its
 * end as both were typed. Any other starts on the date the form is opened for, and its end moves by as many days, so that
 * an event over several days keeps its length. A start or an end that is not whole, or an end before its start, is not
 * moved: the form keeps its own. Nor is a last day of the series that is before the start then.
 */
function movedTo(opened: string, { entries, openedFor }: Draft, rendered: Map<string, string>): { entries: DraftEntries; restored: Restored } {
  const { kind, startsAt, date, lastDate, repeats, ends, endDate } = wallFormFields;
  const valueOf = (name: string) => entries.find(([each]) => each === name)?.[1] ?? "";
  const moved = new Map<string, string | undefined>();
  for (const [start, end] of [[startsAt, "endsAt"], [date, lastDate]]) {
    const [from, to] = [valueOf(start), valueOf(end)];
    const startDay = dayPart(from);
    if (openedFor === undefined || (isCalendarDate(startDay) && startDay !== openedFor)) continue;
    const move = (value: string) => {
      const day = dateOf(dayOf(dayPart(value)) + dayOf(opened) - dayOf(startDay));
      return isCalendarDate(day) ? day + value.slice(10) : undefined;
    };
    const whole = [startDay, dayPart(to)].every(isCalendarDate) && from <= to;
    const [newStart, newEnd] = whole ? [move(from), move(to)] : [];
    moved.set(start, newEnd && newStart).set(end, newStart && newEnd);
  }
  // The one of the two starts that the event has.
  const [start, end] = valueOf(kind) === "all-day" ? [date, lastDate] : [startsAt, "endsAt"];
  const lastDay = valueOf(endDate);
  if (lastDay !== "" && (moved.has(start) || valueOf(start) === "") && lastDay < opened) moved.set(endDate, undefined);
  const left = entries.flatMap(([name, value]): DraftEntries => {
    if (!moved.has(name)) return [[name, value]];
    const now = moved.get(name);
    return now === undefined ? [] : [[name, now]];
  });
  const seriesEnds = !["", "none"].includes(valueOf(repeats)) && valueOf(ends) === "on-date";
  const timingLeftOut = valueOf(kind) !== "" && moved.has(start) && moved.get(start) === undefined;
  if (timingLeftOut || (seriesEnds && moved.has(endDate))) return { entries: left, restored: "in part" };
  const differs = [start, end].some((name) => moved.has(name) && moved.get(name) !== rendered.get(name));
  return { entries: left, restored: valueOf(kind) !== "" && differs ? "moved" : "as typed" };
}

/**
 * Puts a draft into a form as the server rendered it now. A field the draft does not name, as one nobody changed or one
 * that is new since, stays as it was rendered. Undefined when the form holds nothing else than before.
 */
export function putDraft(all: Iterable<DraftField>, draft: Draft): Restored | undefined {
  const fields = Array.from(all);
  const opened = fields.some(({ name }) => name === "requestId") ? dateOpenedFor(fields) : undefined;
  const isForAnotherDate = opened !== undefined && isCalendarDate(opened) && opened !== draft.openedFor;
  const { entries, restored }: { entries: DraftEntries; restored: Restored } = isForAnotherDate
    ? movedTo(opened, draft, new Map(fields.map((field) => [field.name, renderedValue(field)])))
    : { entries: draft.entries, restored: "as typed" };
  const left = [...entries];
  for (const field of fields) {
    if (!holdsDraft(field) || (field.type === "hidden" && !hiddenInDraft.has(field.name))) continue;
    if (field.type === "checkbox") {
      if (draft.units.includes(unitOf(field))) field.checked = draft.entries.some(([name, value]) => name === field.name && value === field.value);
      continue;
    }
    const at = left.findIndex(([name]) => name === field.name);
    if (at !== -1) field.value = left.splice(at, 1)[0][1];
  }
  return fields.some(isChanged) ? restored : undefined;
}

function isDraft(value: unknown): value is KeptDraft {
  const draft = value as Partial<KeptDraft> | null;
  const isText = (part: unknown) => typeof part === "string";
  return typeof draft === "object" && draft !== null && typeof draft.keptAt === "number" && Array.isArray(draft.units) && draft.units.every(isText)
    && Array.isArray(draft.entries) && draft.entries.every((entry) => Array.isArray(entry) && entry.length === 2 && entry.every(isText));
}

export function eventDrafts({ clock, session }: DraftKeeping) {
  /** The occurrence a series form was reached from does not tell its draft from another of that series. */
  const keyOf = ({ event = "", occurrence = "", scope = "" }: DraftSubject) =>
    JSON.stringify([event, scope === "series" ? "" : occurrence, scope]);

  function read() {
    const drafts = new Map<string, KeptDraft>();
    try {
      for (const [key, draft] of Object.entries(JSON.parse(session.getItem(draftsKey) ?? "{}"))) {
        if (!isDraft(draft)) continue;
        const age = clock.now() - draft.keptAt;
        if (age >= 0 && age < draftLifetime) drafts.set(key, draft);
      }
    } catch { /* What cannot be read is no draft. */ }
    return drafts;
  }

  function write(drafts: Map<string, KeptDraft>) {
    try {
      if (drafts.size === 0) session.removeItem(draftsKey);
      else session.setItem(draftsKey, JSON.stringify(Object.fromEntries(drafts)));
    } catch { /* Without its session storage the browser keeps no draft. */ }
  }

  /** Whether a draft was made on something that is gone with the subject: with an event or a series, every occurrence of it. */
  function goesWith({ event, occurrence, scope }: DraftSubject, key: string) {
    if (scope === changeScopes.occurrence) return key === keyOf({ event, occurrence, scope });
    return key.startsWith(JSON.stringify([event ?? ""]).slice(0, -1) + ",");
  }

  return {
    kept(subject: DraftSubject): Draft | undefined {
      return read().get(keyOf(subject));
    },
    /** `sent`: the browser is sending the form, and the page that answers says whether it was saved. */
    keep(subject: DraftSubject, draft: Draft, sent = false) {
      write(read().set(keyOf(subject), { ...draft, keptAt: clock.now(), sent }));
    },
    forget(subject: DraftSubject) {
      const drafts = read();
      drafts.delete(keyOf(subject));
      write(drafts);
    },
    /** Forgets every draft of what is gone. */
    forgetGone(subject: DraftSubject) {
      write(new Map([...read()].filter(([key]) => !goesWith(subject, key))));
    },
    /** The browser is sending a deletion: a calendar view that says something was changed says that this is gone. */
    markGoneAsSent(subject: DraftSubject) {
      write(new Map([...read()].map(([key, draft]) => [key, goesWith(subject, key) ? { ...draft, sent: true } : draft])));
    },
    /** A form is on screen, so what was sent before it was not saved, or nobody heard that it was. */
    holdSent() {
      write(new Map([...read()].map(([key, draft]) => [key, { ...draft, sent: false }])));
    },
    /** A calendar view says that what was sent is saved. */
    forgetSent() {
      write(new Map([...read()].filter(([, { sent }]) => !sent)));
    },
    forgetAll() { write(new Map()); },
  };
}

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
  /**
   * The starts of an add form whose day somebody typed, by field name. Once typed a day stays so until the draft is discarded or saved,
   * also through a form that is opened for that very day, where it is no change.
   */
  typedStarts: string[];
  /** The date an add form was opened for, as the server rendered it. Left out where it is not known. */
  openedFor?: string;
};

/** What a form is about: every form about the same event, occurrence or series has the same draft. The add form names none. */
export type DraftSubject = { event?: string; occurrence?: string; scope?: string };

export type DraftKeeping = { clock: Pick<WallClock, "now">; session: Pick<WallStorage, "getItem" | "setItem" | "removeItem"> };

/** `answerLost`: a save of it was sent, and nobody has heard what became of that. One that an earlier build kept does not say. */
type KeptDraft = Draft & { keptAt: number; sent: boolean; answerLost?: boolean };

const timingUnit = "timing";
const unitOfField = new Map<string, string>([
  ...[wallFormFields.kind, wallFormFields.startsAt, wallFormFields.endsAt, wallFormFields.date, wallFormFields.lastDate, "timezone"]
    .map((name) => [name, timingUnit] as const),
  ...[wallFormFields.repeats, wallFormFields.weekdays, wallFormFields.ends, wallFormFields.endDate, wallFormFields.count]
    .map((name) => [name, "recurrence"] as const),
]);
const unitOf = ({ name }: DraftField) => unitOfField.get(name) ?? name;

/** What a form says of where it leads back to and what it is about, which the form that is given the draft says for itself. */
const statedByForm: ReadonlySet<string> = new Set([
  wallFormFields.month, wallFormFields.view, wallFormFields.viewDate, wallFormFields.event, wallFormFields.occurrence, wallFormFields.scope,
  seriesFormFields.password, seriesFormFields.answerLost,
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

/** An event's two pairs of times, of which its kind says which one it has. */
const timings = [[wallFormFields.startsAt, wallFormFields.endsAt], [wallFormFields.date, wallFormFields.lastDate]] as const;

/** Whether a form adds an event. It alone is opened for a date: any other has the dates of its event. */
const addsEvent = (fields: DraftField[]) => fields.some(({ name }) => name === "requestId");

/** The date an add form was opened for: the server rendered it into both kinds of its start. */
function dateOpenedFor(fields: DraftField[]) {
  const start = fields.find(({ name }) => name === wallFormFields.startsAt);
  return start && dayPart(renderedValue(start));
}

/** What a field holds: a value, and of a checkbox whether it is ticked. */
type Held = Pick<DraftField, "value" | "checked">;
const asRendered = (field: DraftField): Held => ({ value: renderedValue(field), checked: field.defaultChecked });

/**
 * The draft in a form, for the next time it is opened. `kept` is the draft it was opened with, if there was one: what
 * nobody touched since is as much a change as it was then, whatever the form was opened for meanwhile. Undefined when
 * there is nothing to keep. A form that the server `answered` with holds as rendered what was sent, which is what was
 * kept as it was sent; without that, all of it is taken for typed.
 */
export function draftIn(all: Iterable<DraftField>, kept?: Draft, answered = false): Draft | undefined {
  const fields = Array.from(all).filter(holdsDraft);
  const opened = kept && !answered ? heldWith(kept, fields).held : fields.map(asRendered);
  const isTouched = (field: DraftField, index: number) => field.type === "checkbox"
    ? field.disabled !== true && field.checked !== opened[index].checked
    : field.type !== "hidden" && field.value !== opened[index].value;
  const takesAll = answered && !kept;
  const typedStarts = !addsEvent(fields) ? [] : timings.map(([start]) => start).filter((start) => {
    const at = fields.findIndex(({ name }) => name === start);
    if (at === -1 || !isCalendarDate(dayPart(fields[at].value))) return false;
    return takesAll || kept?.typedStarts.includes(start) || dayPart(fields[at].value) !== dayPart(opened[at].value);
  });
  const touched = new Set(fields.filter(isTouched).map(unitOf));
  const units = new Set(fields.filter((field) => {
    if (hiddenInDraft.has(field.name)) return false;
    const unit = unitOf(field);
    // What was put back to what the server rendered is no change any more, but a day that was typed is.
    return takesAll || (touched.has(unit) ? isChanged(field) : kept?.units.includes(unit)) || (unit === timingUnit && typedStarts.length > 0);
  }).map(unitOf));
  if (units.size === 0) return undefined;
  const entries = fields.flatMap((field, index): DraftEntries => {
    if (!hiddenInDraft.has(field.name) && !units.has(unitOf(field))) return [];
    // The page itself ticks and disables the start's weekday: what counts is whether it was ticked before.
    const isTicked = field.disabled === true ? opened[index].checked : field.checked;
    return field.type !== "checkbox" || isTicked === true ? [[field.name, field.value]] : [];
  });
  return { units: [...units], entries, typedStarts, openedFor: answered ? kept?.openedFor : dateOpenedFor(fields) };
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
function movedTo(opened: string, { entries, typedStarts }: Draft, rendered: Map<string, string>): { entries: DraftEntries; restored: Restored } {
  const { kind, repeats, ends, endDate } = wallFormFields;
  const valueOf = (name: string) => entries.find(([each]) => each === name)?.[1] ?? "";
  const moved = new Map<string, string | undefined>();
  for (const [start, end] of timings) {
    if (typedStarts.includes(start)) continue;
    const [from, to] = [valueOf(start), valueOf(end)];
    const move = (value: string) => {
      const day = dateOf(dayOf(dayPart(value)) + dayOf(opened) - dayOf(dayPart(from)));
      return isCalendarDate(day) ? day + value.slice(10) : undefined;
    };
    const whole = [from, to].every((value) => isCalendarDate(dayPart(value))) && from <= to;
    const [newStart, newEnd] = whole ? [move(from), move(to)] : [];
    moved.set(start, newEnd && newStart).set(end, newStart && newEnd);
  }
  // The one of the two starts that the event has.
  const [start, end] = timings[valueOf(kind) === "all-day" ? 1 : 0];
  const lastDay = valueOf(endDate);
  if (lastDay !== "" && !typedStarts.includes(start) && lastDay < opened) moved.set(endDate, undefined);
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

/** What each field of a form, as the server rendered it, holds with a draft put into it. */
function heldWith(draft: Draft, fields: DraftField[]): { held: Held[]; restored: Restored } {
  const opened = addsEvent(fields) ? dateOpenedFor(fields) : undefined;
  const isForAnotherDate = opened !== undefined && isCalendarDate(opened) && opened !== draft.openedFor;
  const { entries, restored }: { entries: DraftEntries; restored: Restored } = isForAnotherDate
    ? movedTo(opened, draft, new Map(fields.map((field) => [field.name, renderedValue(field)])))
    : { entries: draft.entries, restored: "as typed" };
  const left = [...entries];
  const held = fields.map((field) => {
    const rendered = asRendered(field);
    if (!holdsDraft(field) || (field.type === "hidden" && !hiddenInDraft.has(field.name))) return rendered;
    if (field.type === "checkbox") {
      if (!draft.units.includes(unitOf(field))) return rendered;
      return { ...rendered, checked: draft.entries.some(([name, value]) => name === field.name && value === field.value) };
    }
    const at = left.findIndex(([name]) => name === field.name);
    return at === -1 ? rendered : { ...rendered, value: left.splice(at, 1)[0][1] };
  });
  return { held, restored };
}

/**
 * Puts a draft into a form as the server rendered it now. A field the draft does not name, as one nobody changed or one
 * that is new since, stays as it was rendered. Undefined when the form holds nothing else than before.
 */
export function putDraft(all: Iterable<DraftField>, draft: Draft): Restored | undefined {
  const fields = Array.from(all);
  const { held, restored } = heldWith(draft, fields);
  for (const [index, field] of fields.entries()) {
    if (!holdsDraft(field)) continue;
    if (field.type === "checkbox") field.checked = held[index].checked;
    else if (field.value !== held[index].value) field.value = held[index].value;
  }
  return fields.some(isChanged) ? restored : undefined;
}

function isDraft(value: unknown): value is KeptDraft {
  const draft = value as Partial<KeptDraft> | null;
  const isText = (part: unknown) => typeof part === "string";
  // One without all of it, as an earlier build kept, is none.
  return typeof draft === "object" && draft !== null && typeof draft.keptAt === "number"
    && [draft.units, draft.typedStarts].every((names) => Array.isArray(names) && names.every(isText))
    && Array.isArray(draft.entries) && draft.entries.every((entry) => Array.isArray(entry) && entry.length === 2 && entry.every(isText));
}

export function eventDrafts({ clock, session }: DraftKeeping) {
  let keepsNone = false;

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
    kept(subject: DraftSubject): Draft & { answerLost?: boolean } | undefined {
      return read().get(keyOf(subject));
    },
    /**
     * `sent`: the browser is sending the form, and the page that answers says whether it was saved. `answerLost`: a save
     * of the draft was sent, that one or an earlier one, whose answer has not come.
     */
    keep(subject: DraftSubject, draft: Draft, sent = false, answerLost = false) {
      if (keepsNone) return;
      write(read().set(keyOf(subject), { ...draft, keptAt: clock.now(), sent, answerLost }));
    },
    /**
     * The server answered the form about this with a page, which holds what was sent at this revision. When the draft is
     * on another revision, that page alone shows what changed, and whoever leaves it otherwise than by closing the panel
     * finds the draft as it was: nobody knows yet who made that change.
     */
    answered(subject: DraftSubject, revision: string | undefined) {
      const drafts = read();
      const draft = drafts.get(keyOf(subject));
      if (!draft || !draft.entries.some(([name, value]) => name === wallFormFields.revision && value === revision)) return;
      write(drafts.set(keyOf(subject), { ...draft, answerLost: false }));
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
    /** Forgets every draft about the event, whichever occurrence of it the subject names. */
    forgetEvent({ event }: DraftSubject) {
      write(new Map([...read()].filter(([key]) => !goesWith({ event }, key))));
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
    /** The display has no access any more: every draft is forgotten, and this page keeps none from now on, whatever its form is told yet. */
    forgetAll() {
      keepsNone = true;
      write(new Map());
    },
  };
}

// What was typed into an event panel that was closed without Cancel, kept until the same form is opened again. It is
// kept in what the browser keeps for this one window, by what the form changes, and is taken from there as the form
// opens. A password is never kept, and nothing is kept on a display whose pairing was revoked.
// Browser source (ADR-0013).
import type { WallClock, WallStorage } from "./wall-connection.ts";
import { seriesFormFields, wallFormFields } from "./wall-markup.ts";

const draftsKey = "openskyframe.wall.eventDrafts";

/** As long as the calendar is kept without the server. */
export const draftLifetime = 24 * 60 * 60 * 1000;

/** A form control: an input of any type, a choice or a text area. A checkbox alone uses `checked`. */
export type DraftField = { name: string; type: string; value: string; checked?: boolean };

/** Each field's name and value as it was left, and a checkbox's as often as one of that name was ticked. */
export type DraftEntries = [name: string, value: string][];

/** What a form is about: every form about the same event, occurrence or series has the same draft. The add form names none. */
export type DraftSubject = { event?: string; occurrence?: string; scope?: string };

export type DraftKeeping = { clock: Pick<WallClock, "now">; session: Pick<WallStorage, "getItem" | "setItem" | "removeItem"> };

type KeptDraft = { entries: DraftEntries; keptAt: number; sent: boolean };

/** What a form says of where it leads back to and what it is about, which the form that takes the draft says for itself. */
const statedByForm: ReadonlySet<string> = new Set([
  wallFormFields.month, wallFormFields.view, wallFormFields.viewDate, wallFormFields.event, wallFormFields.occurrence, wallFormFields.scope,
  seriesFormFields.password,
]);
/** The two hidden fields that belong to a draft: the state of the event it was made on, and the identity its one save has. */
const hiddenInDraft: ReadonlySet<string> = new Set([wallFormFields.revision, "requestId"]);

const holdsDraft = ({ name, type }: DraftField) => name !== "" && !statedByForm.has(name) && !["password", "submit", "button"].includes(type);

export function draftEntries(fields: Iterable<DraftField>): DraftEntries {
  return Array.from(fields).filter((field) => holdsDraft(field) && (field.type !== "checkbox" || field.checked === true))
    .map(({ name, value }) => [name, value]);
}

/** Puts a draft into a form. A field the draft does not name, as one that is new since, stays as the server rendered it. */
export function putDraft(fields: Iterable<DraftField>, entries: DraftEntries) {
  const left = [...entries];
  for (const field of fields) {
    if (!holdsDraft(field) || (field.type === "hidden" && !hiddenInDraft.has(field.name))) continue;
    if (field.type === "checkbox") {
      field.checked = entries.some(([name, value]) => name === field.name && value === field.value);
      continue;
    }
    const at = left.findIndex(([name]) => name === field.name);
    if (at !== -1) field.value = left.splice(at, 1)[0][1];
  }
}

function isDraft(value: unknown): value is KeptDraft {
  const draft = value as Partial<KeptDraft> | null;
  return typeof draft === "object" && draft !== null && typeof draft.keptAt === "number" && Array.isArray(draft.entries)
    && draft.entries.every((entry) => Array.isArray(entry) && entry.length === 2 && entry.every((part) => typeof part === "string"));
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

  return {
    /** The draft kept for the form, which is kept no more: the form holds it now. */
    take(subject: DraftSubject): DraftEntries | undefined {
      const drafts = read();
      const draft = drafts.get(keyOf(subject));
      drafts.delete(keyOf(subject));
      write(drafts);
      return draft?.entries;
    },
    /** `sent`: the browser is sending the form, and the page that answers says whether it was saved. */
    keep(subject: DraftSubject, entries: DraftEntries, sent = false) {
      write(read().set(keyOf(subject), { entries, keptAt: clock.now(), sent }));
    },
    /** A calendar view says that what was sent is saved. */
    forgetSent() {
      write(new Map([...read()].filter(([, { sent }]) => !sent)));
    },
    forgetAll() { write(new Map()); },
  };
}

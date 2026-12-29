// The reply to a change the wall display's script sends: a single event's edit and deletion, the occurrence form
// and the occurrence cancellation, each posted asking for JSON. It says what became of the change, whatever that is.
// A form the browser posts by itself is answered with a page, and so is every page about an entire series.
// Browser source (ADR-0013); the server builds the reply to this type, and the connection module reads it.

/**
 * What became of a change, by the key `outcome`.
 * `applied`: it was stored, or changed nothing. `location` is the calendar address that shows the receipt.
 * `invalid`: the form failed validation. `message` says why.
 * `stale`: the event, or the series the occurrence belongs to, is at another revision. `message` is what the
 * stale page says, `currentEventHtml` the content of that page's current-event panel, and `revision` the revision
 * the form must carry next. `message` says that another wall display made the change. `messageAfterLostAnswer`, when
 * present, says the same without that, for a form that sent a save and never heard what became of it: the change may be
 * its own (#453). Every form that saves carries it, and no deletion does.
 * `missing`: there is no such event or occurrence, list or item. `message`, when present, says what is no longer
 * available where the form alone cannot tell: an item form whose list was deleted says the list is.
 * `not-permitted`: the calendar is read-only, event details are restricted, or the wall display is not paired.
 * `paused`: the household is being updated, and changes are paused. `message` says so; the draft is kept to be
 * saved again shortly.
 * Nothing is stored unless the outcome is `applied`.
 */
export type ChangeReply =
  | { outcome: "applied"; location: string }
  | { outcome: "invalid"; message: string }
  | { outcome: "stale"; message: string; messageAfterLostAnswer?: string; currentEventHtml: string; revision: string }
  | { outcome: "missing"; message?: string }
  | { outcome: "not-permitted" }
  | { outcome: "paused"; message: string };

export type ChangeOutcome = ChangeReply["outcome"];

/** The status each outcome is sent with: the one a page for the same case has. */
export const changeReplyStatus = { applied: 200, invalid: 400, stale: 409, missing: 404, "not-permitted": 403, paused: 503 } as const;

/**
 * The keys each outcome carries beside `outcome`, every one of them a string: `true` for a key it always carries,
 * `"optional"` for one it may leave out. They are checked against the type: a key that one names and the other does
 * not fails to compile.
 */
const changeReplyKeys = {
  applied: { location: true },
  invalid: { message: true },
  stale: { message: true, messageAfterLostAnswer: "optional", currentEventHtml: true, revision: true },
  missing: { message: "optional" },
  "not-permitted": {},
  paused: { message: true },
} satisfies { [Outcome in ChangeOutcome]: Record<Exclude<keyof Extract<ChangeReply, { outcome: Outcome }>, "outcome">, true | "optional"> };

/** Reads the body of a reply to a change. Undefined when it is not the declared shape. */
export function readChangeReply(body: string): ChangeReply | undefined {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof reply !== "object" || reply === null) return undefined;
  const read = reply as Record<string, unknown>;
  const outcome = read.outcome;
  if (typeof outcome !== "string" || !Object.hasOwn(changeReplyKeys, outcome)) return undefined;
  const keys: Record<string, true | "optional"> = changeReplyKeys[outcome as ChangeOutcome];
  return Object.entries(keys).every(([key, carried]) => typeof read[key] === "string" || (carried === "optional" && read[key] === undefined))
    ? reply as ChangeReply : undefined;
}

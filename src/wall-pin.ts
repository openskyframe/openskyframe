// The wall PIN: the optional number of 4 to 8 digits an administrator sets in household administration, which lets a
// person at a paired wall display save a change to the layout there, and nothing else (ADR-0005). It is stored as a
// slow hash with its salt, as the administrator password is, in one record beside the household record; it is never
// written into a page, a log or an address. This module holds its record, its shape, and what administration and the
// wall display say about it. Checking a PIN, and the limit on wrong ones, are administration's.
import type { DatabaseSync } from "node:sqlite";
import { adminPage, fieldErrorAttributes, type FieldInError, type PageError } from "./admin-view.ts";
import { wallCalendarPath, wallScriptPath } from "./browser/wall-addresses.ts";
import type { TableDeclaration } from "./credential-registry.ts";

/** The addresses in administration that set or change the wall PIN, and that remove it. */
export const wallPinPaths = { set: "/admin/wall-pin", remove: "/admin/wall-pin/remove" } as const;

/** The form field the wall PIN is typed into, in administration and on the wall layout editor. Only the server reads it. */
export const wallPinField = "pin";

/** How many digits a wall PIN has. */
export const wallPinLength = { min: 4, max: 8 } as const;

/** Whether a value has the shape of a wall PIN: 4 to 8 digits, 0 to 9, and nothing else. */
export function isWallPinShape(value: string) {
  return new RegExp(`^[0-9]{${wallPinLength.min},${wallPinLength.max}}$`).test(value);
}

/**
 * The wall PIN's record is a setting to keep, as the administrator password's is: a restored household keeps the PIN
 * it had. Its hash is never a live credential: it opens nothing by itself, only one save of the layout at a paired
 * wall display.
 */
export const wallPinTables: readonly TableDeclaration[] = [
  {
    table: "wall_pin", holds: "secrets", onRestore: "kept", columns: {
      singleton: { kind: "not-a-secret" },
      pin_hash: { kind: "setting-to-keep" },
      pin_salt: { kind: "not-a-secret" },
    },
  },
];

/** The stored wall PIN: the hash and the salt it was made with, both hex. */
export interface StoredWallPin {
  hash: string;
  salt: string;
}

export function prepareWallPin(database: DatabaseSync) {
  const read = database.prepare("SELECT pin_hash, pin_salt FROM wall_pin WHERE singleton = 1");
  const write = database.prepare(`
    INSERT INTO wall_pin (singleton, pin_hash, pin_salt) VALUES (1, ?, ?)
    ON CONFLICT (singleton) DO UPDATE SET pin_hash = excluded.pin_hash, pin_salt = excluded.pin_salt
  `);
  const remove = database.prepare("DELETE FROM wall_pin");
  return {
    /** The wall PIN as stored, or nothing while none is set. */
    read(): StoredWallPin | undefined {
      const row = read.get();
      if (!row) return undefined;
      const { pin_hash: hash, pin_salt: salt } = row;
      if (typeof hash !== "string" || typeof salt !== "string") throw new Error("The stored wall PIN is invalid.");
      return { hash, salt };
    },
    /** Sets the wall PIN, or changes it, to the one whose hash and salt are given. */
    set({ hash, salt }: StoredWallPin) {
      write.run(hash, salt);
    },
    /** Removes the wall PIN. Removing none is not an error. */
    remove() {
      remove.run();
    },
  };
}

/** What administration tells after a change to the wall PIN. */
export type WallPinNotice = "set" | "removed";

const wallPinNotices: Record<WallPinNotice, string> = {
  set: "Wall PIN saved. Every paired wall display offers Edit layout at its next check.",
  removed: "Wall PIN removed. The layout can be changed only here now.",
};

/**
 * The account a password manager keeps the wall PIN under, in the administrator's browser. The field is not shown,
 * and it has no name, so the server is never sent it.
 */
const wallPinAccount = '<input type="text" autocomplete="username" value="Wall PIN" hidden>';

/**
 * The wall PIN's section of the household administration page: whether one is set, the form that sets or changes it,
 * and the button that removes it. The PIN field is always empty as the server sends it, and is marked when the
 * page's error is about it.
 */
export function wallPinSection(isSet: boolean, { notice, error }: { notice?: WallPinNotice; error?: PageError<FieldInError> } = {}) {
  const { min, max } = wallPinLength;
  return `
    <h2>Wall PIN</h2>
    ${notice ? `<p role="status">${wallPinNotices[notice]}</p>` : ""}
    <p>${isSet
      ? "A wall PIN is set: a paired wall display offers Edit layout, and saves a change to the layout when the PIN is typed with it."
      : "No wall PIN is set: the layout can be changed only here, and no wall display offers Edit layout."}</p>
    <form method="post" action="${wallPinPaths.set}">
      ${wallPinAccount}
      <label>${isSet ? "New wall PIN" : "Wall PIN"}<input type="password" name="${wallPinField}" required inputmode="numeric" pattern="[0-9]{${min},${max}}" minlength="${min}" maxlength="${max}" autocomplete="new-password"${fieldErrorAttributes(error?.field === wallPinField, "wall-pin-help")}></label>
      <div id="wall-pin-help" class="help">Use ${min} to ${max} digits. The PIN lets anyone at a paired wall display save a change to the layout, and nothing else.</div>
      <button type="submit">${isSet ? "Change wall PIN" : "Set wall PIN"}</button>
    </form>
    ${isSet ? `<form method="post" action="${wallPinPaths.remove}"><button type="submit">Remove wall PIN</button></form>` : ""}`;
}

/** What administration says of a wall PIN it refuses to set. */
export const wallPinRefusal = `Use a wall PIN of ${wallPinLength.min} to ${wallPinLength.max} digits. The wall PIN was not changed.`;

/**
 * The wall layout editor's address while no wall PIN is set: the layout cannot be changed at a wall display, and the
 * page says where it is changed. A post there is answered with it too, and stores nothing.
 */
export function wallLayoutWithoutPinPage() {
  return adminPage("Wall layout", `
    <p>The wall layout is changed in household administration. Until the administrator sets a wall PIN there, the layout cannot be changed at a wall display.</p>
    <p class="actions"><a href="${wallCalendarPath}">Return to calendar</a></p>`, wallScriptPath);
}

/**
 * The wall PIN field of the layout editor at the wall display, with what it is for. It is not required: the draft's
 * other buttons post the same form, and only Save reads it. It is always empty as the server sends it, and is marked
 * when the editor's error is about it.
 */
export function wallPinEditorField(error?: PageError<typeof wallPinField>) {
  return `<label>Wall PIN<input type="password" name="${wallPinField}" inputmode="numeric" maxlength="${wallPinLength.max}" autocomplete="new-password"${fieldErrorAttributes(error?.field === wallPinField, "wall-pin-help")}></label>
      <div id="wall-pin-help" class="help">Type the wall PIN to save. It authorizes this one save only, and does not sign this wall display in.</div>`;
}

/** What the wall layout editor says when a Save's wall PIN is refused, with the status it is answered with. */
export const wallPinRefusals = {
  wrong: { message: "The wall PIN is incorrect. Nothing was saved.", status: 401 },
  busy: { message: "Another PIN or password is being checked. Nothing was saved. Try again.", status: 503 },
  changed: { message: "The wall PIN was changed while this one was checked. Nothing was saved. Type the new wall PIN to save.", status: 409 },
} as const;

/** What the wall layout editor says during a refusal period, told the minutes left of it. */
export function wallPinRefusalPeriodMessage(minutes: number) {
  return `Too many wrong wall PINs were entered at this wall display. Nothing was saved. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
}

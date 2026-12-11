// Household profiles: the named people of the household that events and chores can be for. A profile is an identity
// the server draws, a name, a palette key and a position in the household's order, and nothing else: it grants nothing
// and nobody signs in as one. This module owns the list and knows nothing about events or chores.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { TableDeclaration } from "./credential-registry.ts";
import { paletteKeys, type PaletteKey } from "./design-tokens.ts";

/** Where administration keeps the profiles: the page with the list and the add form, and the edit form. */
export const profilesPaths = { page: "/admin/profiles", edit: "/admin/profiles/edit" } as const;

/** The most profiles a household has. */
export const largestProfileCount = 12;
/** The length of a name, in characters, once it is trimmed and each run of white space is one space. */
export const profileNameLength = { min: 1, max: 24 } as const;

export interface HouseholdProfile {
  id: string;
  name: string;
  colour: PaletteKey;
}

/** The profiles hold names and colours, and no secret. A restored household keeps them. */
export const householdProfileTables: readonly TableDeclaration[] = [
  { table: "household_profiles", holds: "no-secret", onRestore: "kept" },
];

/** The profiles whose identities are given, in the household's order. An identity the household does not have is left out. */
export function profilesNamed(profiles: readonly HouseholdProfile[], ids: readonly string[] = []) {
  return profiles.filter(({ id }) => ids.includes(id));
}

export function isPaletteKey(value: unknown): value is PaletteKey {
  return typeof value === "string" && (paletteKeys as string[]).includes(value);
}

/** A name as it is stored: trimmed, with each run of white space made one space. */
export function normalisedProfileName(typed: string) {
  return typed.trim().replace(/\s+/g, " ");
}

/** Two names are the same name when they differ only by case. */
function sameName(one: string, other: string) {
  return one.toLocaleLowerCase("en-US") === other.toLocaleLowerCase("en-US");
}

/** The palette key a new profile is offered: the first no profile uses, or the first when every key is used. */
export function firstUnusedPaletteKey(profiles: readonly HouseholdProfile[]) {
  return paletteKeys.find((key) => !profiles.some(({ colour }) => colour === key)) ?? paletteKeys[0];
}

/** Why a profile as typed is refused, or nothing when it may be stored. */
export type ProfileRefusal =
  | { reason: "name-length" }
  | { reason: "name-taken"; taken: string }
  | { reason: "colour" }
  | { reason: "largest-count" };

export function prepareHouseholdProfiles(database: DatabaseSync) {
  const list = database.prepare("SELECT id, name, colour FROM household_profiles ORDER BY position");
  const insert = database.prepare(`
    INSERT INTO household_profiles (id, name, colour, position)
    VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM household_profiles))
  `);
  const change = database.prepare("UPDATE household_profiles SET name = ?, colour = ? WHERE id = ?");

  function profiles(): HouseholdProfile[] {
    return list.all().map(({ id, name, colour }) => {
      if (typeof id !== "string" || typeof name !== "string" || !isPaletteKey(colour)) throw new Error("A household profile is invalid.");
      return { id, name, colour };
    });
  }

  function transaction<Result>(operation: () => Result): Result {
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      database.exec("COMMIT");
      return result;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  /** Why the name and colour cannot be stored for the profile given, or for a new one, among the profiles there are. */
  function refusal(stored: readonly HouseholdProfile[], name: string, colour: unknown, id?: string): ProfileRefusal | undefined {
    const length = [...name].length;
    if (length < profileNameLength.min || length > profileNameLength.max) return { reason: "name-length" };
    const taken = stored.find((profile) => profile.id !== id && sameName(profile.name, name));
    if (taken) return { reason: "name-taken", taken: taken.name };
    if (!isPaletteKey(colour)) return { reason: "colour" };
    return undefined;
  }

  return {
    /** Every profile, in the household's order. */
    list: profiles,
    find(id: string) {
      return profiles().find((profile) => profile.id === id);
    },
    /** Adds a profile last, with an identity drawn here, unless the name or colour is refused or the household has the most profiles. */
    add(typedName: string, colour: unknown) {
      const name = normalisedProfileName(typedName);
      return transaction(() => {
        const stored = profiles();
        if (stored.length >= largestProfileCount) return { status: "refused", refusal: { reason: "largest-count" } } as const;
        const refused = refusal(stored, name, colour);
        if (refused) return { status: "refused", refusal: refused } as const;
        insert.run(randomUUID(), name, colour as PaletteKey);
        return { status: "saved" } as const;
      });
    },
    /** Changes a profile's name and colour, keeping its identity and position. The last save wins. */
    change(id: string, typedName: string, colour: unknown) {
      const name = normalisedProfileName(typedName);
      return transaction(() => {
        const stored = profiles();
        if (!stored.some((profile) => profile.id === id)) return { status: "missing" } as const;
        const refused = refusal(stored, name, colour, id);
        if (refused) return { status: "refused", refusal: refused } as const;
        change.run(name, colour as PaletteKey, id);
        return { status: "saved" } as const;
      });
    },
  };
}

// Household profiles: the named people of the household that events and chores can be for. A profile is an identity
// the server draws, a name, a palette key and a position in the household's order, and nothing else: it grants nothing
// and nobody signs in as one. This module owns the list and knows nothing about events or chores.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { TableDeclaration } from "./credential-registry.ts";
import { paletteKeys, type PaletteKey } from "./design-tokens.ts";
import { transaction } from "./household-database.ts";

/** Where administration keeps the profiles: the page with the list and the add form, and the edit form. */
export const profilesPaths = {
  page: "/admin/profiles", edit: "/admin/profiles/edit", move: "/admin/profiles/move", delete: "/admin/profiles/delete",
} as const;

/** The ways a profile moves in the household's order: one place earlier or one place later. */
export const profileMoves = ["earlier", "later"] as const;
export type ProfileMove = (typeof profileMoves)[number];

export function isProfileMove(value: unknown): value is ProfileMove {
  return typeof value === "string" && (profileMoves as readonly string[]).includes(value);
}

/**
 * A check another component hands the profiles module, asked about a profile before it is deleted: the reason, in
 * words an administrator is shown, why it may not be deleted now, or nothing when it may. It is asked when the
 * deletion is confirmed, and again in the transaction that deletes, so it reads what is stored then.
 */
export type ProfileDeletionCheck = (profile: HouseholdProfile) => string | undefined;

/**
 * What another component does when a profile it was asked about is deleted after all: it is told in the transaction
 * that deletes, once every check has let the deletion go ahead and before the profile is gone, so that it can still
 * read the profile and keep what it needs of it.
 */
export type ProfileDeletionStep = (profile: HouseholdProfile) => void;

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

export function prepareHouseholdProfiles(
  database: DatabaseSync, deletionChecks: readonly ProfileDeletionCheck[] = [], deletionSteps: readonly ProfileDeletionStep[] = [],
) {
  const list = database.prepare("SELECT id, name, colour FROM household_profiles ORDER BY position");
  const insert = database.prepare(`
    INSERT INTO household_profiles (id, name, colour, position)
    VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM household_profiles))
  `);
  const change = database.prepare("UPDATE household_profiles SET name = ?, colour = ? WHERE id = ?");
  const position = database.prepare("SELECT position FROM household_profiles WHERE id = ?");
  // The neighbour a profile swaps places with: the nearest position before or after its own.
  const neighbours = {
    earlier: database.prepare("SELECT id, position FROM household_profiles WHERE position < ? ORDER BY position DESC LIMIT 1"),
    later: database.prepare("SELECT id, position FROM household_profiles WHERE position > ? ORDER BY position LIMIT 1"),
  };
  const place = database.prepare("UPDATE household_profiles SET position = ? WHERE id = ?");
  // The rows that say what the profile is assigned to, and which wall displays hide it, go with it by their foreign keys.
  const remove = database.prepare("DELETE FROM household_profiles WHERE id = ?");

  function profiles(): HouseholdProfile[] {
    return list.all().map(({ id, name, colour }) => {
      if (typeof id !== "string" || typeof name !== "string" || !isPaletteKey(colour)) throw new Error("A household profile is invalid.");
      return { id, name, colour };
    });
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

  /** The reasons the checks handed to this module give for not deleting the profile now, in the order they were handed. */
  function deletionRefusals(profile: HouseholdProfile) {
    return deletionChecks.map((check) => check(profile)).filter((reason): reason is string => typeof reason === "string");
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
      return transaction(database, "IMMEDIATE", () => {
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
      return transaction(database, "IMMEDIATE", () => {
        const stored = profiles();
        if (!stored.some((profile) => profile.id === id)) return { status: "missing" } as const;
        const refused = refusal(stored, name, colour, id);
        if (refused) return { status: "refused", refusal: refused } as const;
        change.run(name, colour as PaletteKey, id);
        return { status: "saved" } as const;
      });
    },
    /**
     * Swaps a profile with its neighbour earlier or later in the household's order. The first profile moved earlier
     * and the last moved later stay where they are.
     */
    move(id: string, direction: ProfileMove) {
      return transaction(database, "IMMEDIATE", () => {
        const own = position.get(id)?.position;
        if (typeof own !== "number") return { status: "missing" } as const;
        const neighbour = neighbours[direction].get(own);
        if (typeof neighbour?.id !== "string" || typeof neighbour.position !== "number") return { status: "moved" } as const;
        // No two profiles share a position, even for a moment: the profile waits at one no profile has.
        place.run(-1, id);
        place.run(own, neighbour.id);
        place.run(neighbour.position, id);
        return { status: "moved" } as const;
      });
    },
    deletionRefusals,
    /**
     * Deletes a profile unless a check handed to this module refuses. The caller holds the transaction, so that every
     * check is asked in the one that deletes, beside whatever else the deletion changes. Every step handed to this
     * module is taken in it before the profile is gone. What the profile was assigned to, and every wall display's
     * filter, lose it by their foreign keys and keep the rest.
     */
    delete(id: string) {
      if (!database.isTransaction) throw new Error("A profile is deleted inside a transaction.");
      const profile = profiles().find((stored) => stored.id === id);
      if (!profile) return { status: "missing" } as const;
      const refusals = deletionRefusals(profile);
      if (refusals.length) return { status: "refused", profile, refusals } as const;
      for (const step of deletionSteps) step(profile);
      remove.run(id);
      return { status: "deleted", profile } as const;
    },
  };
}

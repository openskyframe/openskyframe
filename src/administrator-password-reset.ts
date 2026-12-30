// Resetting a forgotten administrator password with no server holding the data directory (ADR-0030): a new one is
// stored in place of the old, and nothing else of the household changes. Sessions, refusal periods and the counts of
// wrong passwords are held in a server's memory, so the start that follows has none of those from before.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { newAdministratorPassword } from "./administrator-password.ts";
import type { TableDeclaration } from "./credential-registry.ts";
import { holdsTable } from "./diagnostics-fields.ts";
import { lockDataDirectoryUnlessInUse } from "./directory-lock.ts";
import { householdDatabaseFile, schemaVersionOf } from "./household-database.ts";
import { supportedSchemaVersion, type Migration } from "./household-migrations.ts";
import { credentialRegistry, openHouseholdStore } from "./household-store.ts";
import type { OperationalLog } from "./operational-log.ts";
import { updateHeld } from "./updates.ts";
import { updateInProgress } from "./update-sequence.ts";

/** Why no new password was given: none at all, none in time, one that is not allowed, or two entries that differ. */
export type PasswordNotGivenReason = "no-password" | "prompt-timed-out" | "password-length" | "password-not-characters" | "passwords-differ";

/** Why a reset was refused before the password was asked for, or what kept the new one from being stored. */
export type PasswordResetRefusalReason =
  | "no-household" | "household-not-claimed" | "server-running" | "update-unfinished" | "update-in-progress" | "not-stored"
  | PasswordNotGivenReason;

export type AdministratorPasswordReset =
  | { outcome: "reset" }
  | { outcome: "refused"; reason: Exclude<PasswordResetRefusalReason, "update-in-progress"> }
  /** An update command run is under way, to the version given. */
  | { outcome: "refused"; reason: "update-in-progress"; to?: string };

export interface AdministratorPasswordResetOptions {
  directory: string;
  /**
   * Asks for the new password, once the reset knows it can go ahead: one of an allowed length, or why there is none.
   * The password is held only until it is hashed, and is never written anywhere.
   */
  askPassword: () => Promise<{ password: string } | { notGiven: PasswordNotGivenReason }>;
  /** The migrations of the installed version. A test brings its own to stand in for another build. */
  migrations?: readonly Migration[];
  /** Credentials declared beside the household store's own, as the application takes them. */
  credentials?: readonly TableDeclaration[];
  /** Where a migration of a household database that an earlier version wrote has its line. */
  log?: OperationalLog;
  /** The cost the new password is hashed at, the server's own unless given. A test brings a small one. */
  passwordCost?: number;
}

/** Whether there is a household database. Throws when this account may not look, so that it is not taken for none. */
function holdsHouseholdDatabase(path: string) {
  try {
    return lstatSync(path).isFile();
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return false;
    throw error;
  }
}

/** Whether the household is claimed, read without migrating its database, which a reset that is given up leaves alone. */
function householdClaimed(path: string, migrations?: readonly Migration[]) {
  const database = new DatabaseSync(path);
  try {
    if (schemaVersionOf(database) > supportedSchemaVersion(migrations)) throw new Error("A newer version wrote the household database.");
    return holdsTable(database, "household") && database.prepare("SELECT 1 FROM household WHERE singleton = 1").get() !== undefined;
  } finally {
    database.close();
  }
}

/**
 * Stores a new administrator password in place of a forgotten one, in a data directory that no server holds. It
 * refuses, changing nothing, when there is no claimed household, while a server holds the directory, and while an update
 * is unfinished or under way, which is said first, since ending an update can need the server running.
 *
 * All of that is looked at before the password is asked for, so that nobody types one for nothing, and again once it
 * was given, with the directory's lock then held until the password is stored. The lock is not held while the password
 * is typed: a prompt left behind by a closed terminal would keep the server from starting. It throws, before it asks,
 * when the household database cannot be opened.
 */
export async function resetAdministratorPassword(
  { directory, askPassword, migrations, credentials = [], log, passwordCost }: AdministratorPasswordResetOptions,
): Promise<AdministratorPasswordReset> {
  const path = join(directory, householdDatabaseFile);

  /** Does the work with the directory's lock held, unless the reset has to be refused. */
  function withDirectory(work?: () => AdministratorPasswordReset): AdministratorPasswordReset | undefined {
    if (!holdsHouseholdDatabase(path)) return { outcome: "refused", reason: "no-household" };
    const release = lockDataDirectoryUnlessInUse(directory);
    try {
      // Looked at with the lock held, which preparing an update needs, so that none is prepared before this has ended.
      if (updateHeld(directory)) return { outcome: "refused", reason: "update-unfinished" };
      const progress = updateInProgress(directory);
      if (progress !== undefined) return { outcome: "refused", reason: "update-in-progress", ...(progress === "unreadable" ? {} : { to: progress.to }) };
      if (!release) return { outcome: "refused", reason: "server-running" };
      if (!householdClaimed(path, migrations)) return { outcome: "refused", reason: "household-not-claimed" };
      return work?.();
    } finally {
      release?.();
    }
  }

  const refused = withDirectory();
  if (refused) return refused;
  const given = await askPassword();
  if ("notGiven" in given) return { outcome: "refused", reason: given.notGiven };
  const notStored: AdministratorPasswordReset = { outcome: "refused", reason: "not-stored" };
  try {
    const stored = await newAdministratorPassword(given.password, passwordCost);
    return withDirectory(() => {
      const store = openHouseholdStore(directory, { migrations, log, credentials: [...credentialRegistry, ...credentials] });
      try {
        return store.changeAdministratorPassword(stored) ? { outcome: "reset" } : notStored;
      } finally {
        store.close();
      }
    }) ?? notStored;
  } catch {
    return notStored;
  }
}

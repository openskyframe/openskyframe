// An on-demand backup from the command line, with no server holding the data directory: the same run as "Back up now"
// in administration, with the same checks, the same record and the same log line, to the configured backup
// destination.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { backupDestinationOf } from "./backup-destination.ts";
import { backUp, type BackupFailureReason } from "./backups.ts";
import type { TableDeclaration } from "./credential-registry.ts";
import { dataDirectoryInUse, lockDataDirectory } from "./directory-lock.ts";
import { credentialRegistry, openHouseholdStore } from "./household-store.ts";
import type { Migration } from "./household-migrations.ts";
import type { OperationalLog } from "./operational-log.ts";
import { updateHeld } from "./updates.ts";

export interface OnDemandBackupOptions {
  directory: string;
  /** The backup destination the deployment configured, if any, as the server reads it from its settings. */
  backupDestination?: string;
  /** The migrations of the installed version. A test brings its own to stand in for another build. */
  migrations?: readonly Migration[];
  /** Credentials declared beside the household store's own, as the application takes them. */
  credentials?: readonly TableDeclaration[];
  /** The operational log, where the run writes its line, as it does from administration. */
  log?: OperationalLog;
}

export type OnDemandBackup =
  /** Refused before the household database was opened: nothing was written or recorded. */
  | { outcome: "refused"; why: "no-household" | "server-running" | "update-unfinished" }
  | { outcome: "failed"; reason: BackupFailureReason }
  | { outcome: "succeeded"; name: string };

/**
 * Writes an on-demand backup archive of the household in a data directory that no server holds, holding the
 * directory's lock while it runs. It refuses when there is no household database, when a server holds the directory,
 * where "Back up now" in administration is the way, and while an update is unfinished, as administration does while
 * changes to the household are paused.
 */
export async function backUpOnDemand({ directory, backupDestination, migrations, credentials = [], log }: OnDemandBackupOptions): Promise<OnDemandBackup> {
  if (!existsSync(join(directory, "household.sqlite3"))) return { outcome: "refused", why: "no-household" };
  let release;
  try {
    release = lockDataDirectory(directory);
  } catch (error) {
    if (error instanceof Error && error.message === dataDirectoryInUse) return { outcome: "refused", why: "server-running" };
    throw error;
  }
  try {
    // Checked before the household database is opened, which could migrate it.
    if (updateHeld(directory)) return { outcome: "refused", why: "update-unfinished" };
    const declared = [...credentialRegistry, ...credentials];
    const store = openHouseholdStore(directory, { migrations, log, credentials: declared });
    try {
      return await backUp({
        source: store, directory, destination: backupDestinationOf(directory, backupDestination), kind: "on-demand", credentials: declared, log,
      });
    } finally {
      store.close();
    }
  } finally {
    release();
  }
}

// The backup destination: by default a directory inside the data directory, or a directory on a mounted drive or share
// that the deployment configures. A configured destination is confirmed once by the administrator while it is mounted,
// which writes a marker there. From then on it is available only while its marker is present: an unmounted mount point
// is an empty directory, and nothing is written to the disk beneath it.
import { closeSync, constants, fsyncSync, lstatSync, openSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { TableDeclaration } from "./credential-registry.ts";

/** The record of each configured destination confirmed holds its path and time, and no secret. */
export const backupDestinationTables: readonly TableDeclaration[] = [
  { table: "backup_destination_confirmations", holds: "no-secret", onRestore: "cleared" },
];

/** The marker "Use this destination" writes in a configured destination. */
export const destinationMarkerFile = ".openskyframe-backup-destination";

export interface BackupDestination {
  path: string;
  /** Whether the deployment configured it, rather than it being the default inside the data directory. */
  configured: boolean;
}

/** The backup destination: the one the deployment configured, or the default, a directory inside the data directory. */
export function backupDestinationOf(directory: string, configured?: string): BackupDestination {
  return configured ? { path: resolve(configured), configured: true } : { path: join(directory, "backups"), configured: false };
}

/**
 * Whether backups can be written to the destination now. The default is always available. A configured one is not
 * confirmed until the administrator uses it, and once confirmed it is unavailable while its marker is absent.
 */
export type DestinationAvailability = "available" | "not-confirmed" | "unavailable";

export function prepareBackupDestinations(database: DatabaseSync) {
  const confirmed = database.prepare("SELECT 1 FROM backup_destination_confirmations WHERE path = ?");
  const confirm = database.prepare(`
    INSERT INTO backup_destination_confirmations (path, confirmed_at) VALUES (?, ?)
    ON CONFLICT (path) DO UPDATE SET confirmed_at = excluded.confirmed_at
  `);
  return {
    /** Whether the administrator has confirmed the configured destination at this path. */
    confirmed(path: string) {
      return confirmed.get(path) !== undefined;
    },
    /** Records that the administrator confirmed the configured destination at this path. */
    confirm(path: string, at: number) {
      confirm.run(path, at);
    },
  };
}

function isFile(path: string) {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path: string) {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function destinationAvailability(destinations: ReturnType<typeof prepareBackupDestinations>, destination: BackupDestination): DestinationAvailability {
  if (!destination.configured) return "available";
  if (!destinations.confirmed(destination.path)) return "not-confirmed";
  return isFile(join(destination.path, destinationMarkerFile)) ? "available" : "unavailable";
}

/**
 * Confirms a configured destination, as "Use this destination" does: writes its marker, owner-only, and records the
 * confirmation. A destination that does not exist is not made: it is a mount point that is not mounted, or a mistake.
 */
export function confirmDestination(destinations: ReturnType<typeof prepareBackupDestinations>, destination: BackupDestination, at: number) {
  if (!destination.configured) return "default" as const;
  if (!isDirectory(destination.path)) return "missing" as const;
  try {
    const marker = openSync(join(destination.path, destinationMarkerFile), constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
    try {
      writeSync(marker, "This directory is an OpenSkyframe backup destination. Backups are written here only while this file is present.\n");
      fsyncSync(marker);
    } finally {
      closeSync(marker);
    }
  } catch {
    return "not-writable" as const;
  }
  destinations.confirm(destination.path, at);
  return "confirmed" as const;
}

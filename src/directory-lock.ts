import { closeSync, constants, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** The lock's own file in the data directory, beside the household database. */
export const serverLockFile = "server.lock";

export const dataDirectoryInUseText = "A server is already using this data directory.";

/** A second server, or a command that needs the data directory to itself, is refused while a server holds it. */
export class DataDirectoryInUse extends Error {
  constructor() {
    super(dataDirectoryInUseText);
    this.name = "DataDirectoryInUse";
  }
}

/**
 * Takes the lock on a data directory and returns the function that releases it. The server holds it from start to
 * stop, so that a second server, and a command that changes the household database, can tell that one is running.
 *
 * The lock is SQLite's exclusive lock on an empty database file of its own beside the household database: the
 * operating system holds it for the process and drops it when the process ends however it ends, so a server that
 * lost power leaves no lock behind, and it is seen from another container that shares the directory. The file
 * stays when the lock is released: removing it would let two servers each lock a file of that name.
 */
export function lockDataDirectory(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, serverLockFile);
  closeSync(openSync(path, constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600));
  const lock = new DatabaseSync(path);
  try {
    // The lock is asked for once and refused at once. Nothing is written, and no journal file is made.
    lock.exec("PRAGMA busy_timeout = 0; PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE");
  } catch (error) {
    lock.close();
    const busy = 5;
    if (error instanceof Error && "errcode" in error && error.errcode === busy) throw new DataDirectoryInUse();
    throw error;
  }
  return () => lock.close();
}

/** Takes the lock on a data directory, as `lockDataDirectory` does, or gives nothing when a server holds it. */
export function lockDataDirectoryUnlessInUse(directory: string) {
  try {
    return lockDataDirectory(directory);
  } catch (error) {
    if (error instanceof DataDirectoryInUse) return undefined;
    throw error;
  }
}

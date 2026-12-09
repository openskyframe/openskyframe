import { closeSync, constants, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";

/** The setup code's own owner-only file in the data directory, while the household is not claimed. */
export const setupCodeFile = "setup-code.txt";

/**
 * Keeps the setup code in its file in the data directory, readable only by the account the server runs as, so that
 * whoever can read the server's own files can show it and nothing the server prints holds it. The file is written
 * whole beside its final name and then put in place, so a reader never sees half a code.
 */
export function keepSetupCode(directory: string, code: string) {
  const path = join(directory, setupCodeFile);
  const written = `${path}.part`;
  rmSync(written, { force: true });
  const file = openSync(written, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try {
    writeSync(file, `${code}\n`);
  } finally {
    closeSync(file);
  }
  renameSync(written, path);
}

/** The setup code kept in the data directory, or nothing when there is none. */
export function keptSetupCode(directory: string) {
  try {
    return readFileSync(join(directory, setupCodeFile), "utf8").trim() || undefined;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

/** Deletes the setup code's file, once the code is used or the household is claimed. */
export function deleteSetupCode(directory: string) {
  rmSync(join(directory, setupCodeFile), { force: true });
}

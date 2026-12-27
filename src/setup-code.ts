import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeWholeSync } from "./part-written-file.ts";

/** The setup code's own owner-only file in the data directory, while the household is not claimed. */
export const setupCodeFile = "setup-code.txt";

/**
 * Keeps the setup code in its file in the data directory, readable only by the account the server runs as, so that
 * whoever can read the server's own files can show it and nothing the server prints holds it. The file is written
 * whole, so a reader never sees half a code.
 */
export function keepSetupCode(directory: string, code: string) {
  writeWholeSync(join(directory, setupCodeFile), `${code}\n`, { mode: 0o600 });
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

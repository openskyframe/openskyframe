// Writing a file whole: under a part-written name beside the one asked for, then given that name only once all of it is
// written and on disk, so that the name never holds half a file. Every part-written file is named the one way here,
// and recognised here, wherever its leftovers are looked for.
//
// Two kinds of name are written. A name that must never be written over, such as a backup archive or the database an
// archive is opened into, is given by a link, which refuses a name taken by then (`replacing: false`): backup archives,
// and the archives the open-archive command, a restore and a recovery key check open. A name whose file is replaced
// each time, such as the update hold, is given by a rename (`replacing: true`): the rollback copy, the update hold and
// the record of the update under way.
import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { link, lstat, open, readdir, rename, rm, type FileHandle } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { besideDatabase } from "./household-database.ts";

/** The part-written name of a file: its own name, a suffix made new for each writing, and `.partial`. */
const partWrittenSuffix = /\.[0-9a-f]{16}\.partial$/;

/** A part-written name, new for this writing, for the file at a path. */
export function partWrittenName(path: string) {
  return `${path}.${randomBytes(8).toString("hex")}.partial`;
}

/**
 * The name a part-written file was being written under, when a file name is a part-written file's, and nothing
 * otherwise. A part-written file is never what it would have become.
 */
export function partWrittenFor(name: string) {
  return partWrittenSuffix.test(name) ? name.replace(partWrittenSuffix, "") : undefined;
}

/** How long ago a part-written file was last written before it is taken for one an interrupted writing left: an hour. */
const partWrittenAbandonedAfter = 60 * 60 * 1000;

/**
 * Whether a part-written file was last written more than an hour ago, so that nothing is writing it now. Another
 * installation may share a backup destination, and its file in progress is written to all the time. Compared with
 * the system clock, which gave the file its time.
 */
export function abandonedPartWrittenFile(path: string) {
  try {
    return Date.now() - statSync(path).mtimeMs > partWrittenAbandonedAfter;
  } catch {
    return false;
  }
}

function isMissingFile(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** Refuses a name that is taken, by a file, a directory or a link, as creating a file there would. */
async function refuseTaken(path: string) {
  try {
    await lstat(path);
  } catch (error) {
    if (isMissingFile(error)) return;
    throw error;
  }
  throw Object.assign(new Error(`${path} is already there.`), { code: "EEXIST" });
}

/** Removes the part-written files an interrupted writing of a replaced file left, with the files SQLite may keep beside one. */
async function removeLeftoversOf(path: string) {
  const name = basename(path);
  for (const leftover of await readdir(dirname(path))) {
    const written = partWrittenFor(besideDatabase.reduce((name, beside) => name.endsWith(beside) ? name.slice(0, -beside.length) : name, leftover));
    if (written === name) await rm(join(dirname(path), leftover), { force: true });
  }
}

/**
 * Writes a file that only its owner reads and writes, whole. `write` is given the part-written file, new for this
 * writing and owner-only from its creation, as an open handle and by its name; once it returns, the file is put on
 * disk and given the name asked for. A name that is not replaced refuses one already taken, before anything is
 * written and again when the name is given, so nothing is written over. The part-written file, and any journal
 * beside it, is removed whether the writing succeeds or fails.
 */
export async function writeWhole(
  path: string, { replacing }: { replacing: boolean }, write: (file: FileHandle, partWritten: string) => Promise<void> | void,
) {
  if (replacing) await removeLeftoversOf(path);
  else await refuseTaken(path);
  const partWritten = partWrittenName(path);
  const file = await open(partWritten, "wx", 0o600);
  try {
    try {
      await write(file, partWritten);
    } finally {
      // A stream made from the handle closes it itself when it ends, and closing it again does nothing.
      await file.close();
    }
    const written = await open(partWritten, "r+");
    try {
      await written.sync();
    } finally {
      await written.close();
    }
    if (replacing) await rename(partWritten, path);
    else await link(partWritten, path);
  } finally {
    await rm(partWritten, { force: true });
    for (const beside of besideDatabase) await rm(partWritten + beside, { force: true });
  }
}

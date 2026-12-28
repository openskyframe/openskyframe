// The lists of test files, test/groups/<group>.txt (#427), as scripts/test-group.sh reads them: one file to a line.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/** The files of a group's list, which holds one to a line and nothing else, in sorted order. */
export function listedFiles(group: string): string[] {
  const text = readFileSync(new URL(`groups/${group}.txt`, import.meta.url), "utf8");
  const files = text.split("\n").filter(Boolean);
  assert.equal(text, [...files].sort().map((file) => `${file}\n`).join(""), `Expected test/groups/${group}.txt sorted, one file to a line: LC_ALL=C sort -o test/groups/${group}.txt test/groups/${group}.txt`);
  return files;
}

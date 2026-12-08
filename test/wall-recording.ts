import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

/** Where the wall pages, the snapshot replies and the change replies are recorded, byte for byte. */
export const recorded = new URL("./recorded/", import.meta.url);

/** The command that records the wall pages and both kinds of reply again from the renderings. The comparison never writes. */
export const recordCommand = "npm run record";

const extensions = { "wall-pages/": ".html", "snapshot-replies/": ".json", "change-replies/": ".json" } as const;
type Kind = keyof typeof extensions;

export function recordedFiles(directory: URL, kind: Kind) {
  return Object.fromEntries(readdirSync(new URL(kind, directory)).sort().map((file) =>
    [file.replace(/\.\w+$/, ""), readFileSync(new URL(kind + file, directory), "utf8")]));
}

function sorted(texts: Record<string, string>) {
  return Object.fromEntries(Object.entries(texts).sort(([a], [b]) => a < b ? -1 : 1));
}

/** Fails, and writes nothing, unless the renderings of one kind are exactly what is recorded. */
export function assertRecorded(directory: URL, kind: Kind, renderings: Record<string, string>) {
  assert.deepEqual(sorted(renderings), recordedFiles(directory, kind),
    `A rendering differs from what is recorded in ${kind}. If the change is intended, record again with: ${recordCommand}`);
}

/** Writes every rendering to its recorded file, and removes a recorded file that no rendering produces any more. */
export function writeRecording(
  directory: URL, renderings: { pages: Record<string, string>; replies: Record<string, string>; changeReplies: Record<string, string> },
) {
  const kinds = [["wall-pages/", renderings.pages], ["snapshot-replies/", renderings.replies], ["change-replies/", renderings.changeReplies]] as const;
  for (const [kind, texts] of kinds) {
    const folder = new URL(kind, directory);
    mkdirSync(folder, { recursive: true });
    const wanted = new Set(Object.keys(texts).map((name) => name + extensions[kind]));
    for (const file of readdirSync(folder)) {
      if (!wanted.has(file)) rmSync(new URL(file, folder));
    }
    for (const [name, text] of Object.entries(texts)) {
      const file = new URL(name + extensions[kind], folder);
      let current: string | undefined;
      try { current = readFileSync(file, "utf8"); } catch { current = undefined; }
      if (current !== text) writeFileSync(file, text);
    }
  }
}

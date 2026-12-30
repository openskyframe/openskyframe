// The terms GLOSSARY.md says to avoid, for the checks that read the source (test/source-contract.test.ts) and the
// two guides (test/administrator-guide.test.ts and test/wall-display-guide.test.ts).
import { readFileSync } from "node:fs";

/**
 * The terms GLOSSARY.md lists after _Avoid_. A term that any entry qualifies, with a parenthesis, a following
 * "which" or "on its own", is avoided only in one sense and right in another (a snapshot, a backup, a schedule),
 * so it is left to review; a following "because" gives a reason and names no term.
 */
export function avoidedTerms() {
  const glossary = readFileSync(new URL("../GLOSSARY.md", import.meta.url), "utf8");
  const terms = new Set<string>();
  const qualified = new Set<string>();
  for (const [, list] of glossary.matchAll(/^_Avoid_:\s*(.+)$/gm)) {
    const pieces = list.replace(/\([^)]*\)/g, "(…)").split(/[,;]/).map((piece) => piece.trim());
    pieces.forEach((piece, index) => {
      if (/^(?:which|because)\b/.test(piece)) return;
      const term = piece.replace(/\(…\)| on its own$/g, "").trim().toLowerCase();
      const inOneSense = piece.includes("(…)") || piece.endsWith(" on its own") || /^which\b/.test(pieces[index + 1] ?? "");
      (inOneSense ? qualified : terms).add(term);
    });
  }
  return [...terms].filter((term) => !qualified.has(term));
}

/**
 * Finds the terms given as whole words, case-insensitively. A word joined to a path, a file name, an identifier, a
 * hyphenated name or a backquoted code name is part of a name, not prose: "/admin", "__Host-openskyframe-admin",
 * "owner-only", `import`.
 */
export function avoidedTermPattern(terms: readonly string[]) {
  const notProse = String.raw`[\w$\-/.\x60]`;
  return new RegExp(String.raw`(?<!${notProse})(?:${terms.map((term) => term.replace(/[-.]/g, "\\$&").replace(/ /g, String.raw`(?:\s|\*|//)+`)).join("|")})(?!${notProse})`, "gi");
}

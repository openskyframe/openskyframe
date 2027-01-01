import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { Script } from "node:vm";

// Browser source lives in src/browser/. ADR-0013 says how it must be written for this to link it.
const browserSource = new URL("./browser/", import.meta.url);

const siblingImport = /^import\s*\{([^}]*)\}\s*from\s*"\.\/([\w.-]+\.ts)";[ \t]*$/gm;
const exportedDeclaration = /^export ((?:async function|function\*?|const|let|class)\s+([A-Za-z_$][\w$]*))/gm;
const moduleSyntax = /^[ \t]*(?:import|export)\b.*$/m;
const topLevelDeclaration = /^(?:async function\b|function\b\*?|(?:const|let|var|class)\b)\s*([A-Za-z_$][\w$]*)?.*$/gm;
const identifier = /^[A-Za-z_$][\w$]*$/;

/**
 * A script that keeps every name it declares to itself. A page has one scope for all its classic scripts, so each one
 * beside the wall script is served like this: the browser refuses a script whole that declares a `const` the page has.
 */
export function inScopeOfItsOwn(script: string) {
  return `(() => {\n${script}\n})();\n`;
}

type LinkedModule = { exports: Set<string> };

function readBrowserSource(file: string) {
  return readFileSync(new URL(file, browserSource), "utf8");
}

/**
 * Strips the types from a browser module and from every module it imports, and joins them into one
 * classic script with no `import` or `export`, each module after the ones it imports.
 * Given several entries, a module they share is placed once.
 * Throws on anything it does not understand, so that a mistake stops the server from starting.
 */
export function linkBrowserScript(entry: string | string[], read: (file: string) => string = readBrowserSource) {
  const linked = new Map<string, LinkedModule | "linking">();
  const declaredIn = new Map<string, string>();
  const texts: string[] = [];

  function link(file: string): LinkedModule {
    const known = linked.get(file);
    if (known === "linking") throw new Error(`${file}: a browser module imports itself through its imports`);
    if (known) return known;
    linked.set(file, "linking");

    const refuse = (problem: string) => new Error(`${file}: cannot link browser source: ${problem}`);
    let text: string;
    try {
      text = stripTypeScriptTypes(read(file));
    } catch (error) {
      throw refuse(error instanceof Error ? error.message : String(error));
    }

    text = text.replace(siblingImport, (statement: string, list: string, imported: string) => {
      const names = list.split(",").map((name) => name.trim()).filter((name) => name !== "");
      if (names.length === 0) throw refuse(`"${statement}" imports only types; write it as import type { … }`);
      const { exports } = link(imported);
      for (const name of names) {
        if (!identifier.test(name)) throw refuse(`"${name}": an import cannot be renamed`);
        if (!exports.has(name)) throw refuse(`${imported} does not export a value named ${name}`);
      }
      return "";
    });

    const exports = new Set<string>();
    text = text.replace(exportedDeclaration, (_statement: string, declaration: string, name: string) => {
      exports.add(name);
      return declaration;
    });
    const unlinked = moduleSyntax.exec(text);
    if (unlinked) {
      throw refuse(`"${unlinked[0].trim()}". Write import { a, b } from "./sibling.ts" or export before a named declaration`);
    }
    for (const [line, name] of text.matchAll(topLevelDeclaration)) {
      if (!name) throw refuse(`"${line.trim()}": a top-level declaration needs one plain name`);
      const other = declaredIn.get(name);
      if (other) throw refuse(`${name} is also declared at the top level of ${other}`);
      declaredIn.set(name, file);
    }
    try {
      new Script(text, { filename: file });
    } catch (error) {
      throw refuse(error instanceof Error ? error.message : String(error));
    }

    texts.push(text);
    const module = { exports };
    linked.set(file, module);
    return module;
  }

  for (const file of [entry].flat()) link(file);
  return texts.join("\n");
}

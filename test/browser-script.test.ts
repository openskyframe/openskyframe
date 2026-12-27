import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { linkBrowserScript } from "../src/browser-script.ts";

function sources(files: Record<string, string>) {
  return (file: string) => {
    const text = files[file];
    if (text === undefined) throw new Error(`No such file: ${file}`);
    return text;
  };
}

function refuses(files: Record<string, string>, reason: RegExp) {
  assert.throws(() => linkBrowserScript("entry.ts", sources(files)), reason);
}

test("browser modules are linked into one classic script that runs without a module loader", () => {
  const script = linkBrowserScript("entry.ts", sources({
    "entry.ts": `import { type Unit, double } from "./double.ts";
import type { Unused } from "./double.ts";
export function quadruple(value: number): number {
  return double(double(value));
}
export const answer: Unit = quadruple(3);
`,
    "double.ts": `export type Unit = number;
export type Unused = string;
const factor: Unit = 2;
export function double(value: number) {
  return value * factor;
}
`,
  }));

  assert.doesNotMatch(script, /^\s*(import|export)\b/m);
  assert.equal(runInNewContext(script + "\nanswer;"), 12);
});

test("a module shared by several entries is linked once", () => {
  const script = linkBrowserScript(["first.ts", "second.ts"], sources({
    "first.ts": 'import { unit } from "./shared.ts";\nexport const one = unit;\n',
    "second.ts": 'import { unit } from "./shared.ts";\nexport const two = unit + unit;\n',
    "shared.ts": "export const unit = 1;\n",
  }));

  assert.equal(script.match(/const unit = 1;/g)?.length, 1);
  assert.equal(runInNewContext(script + "\none + two;"), 3);
});

test("a module imported by two others is linked once, before both", () => {
  const script = linkBrowserScript("entry.ts", sources({
    "entry.ts": `import { left } from "./left.ts";\nimport { right } from "./right.ts";\nconst total = left + right;\n`,
    "left.ts": `import { base } from "./base.ts";\nexport const left = base + 1;\n`,
    "right.ts": `import { base } from "./base.ts";\nexport const right = base + 2;\n`,
    "base.ts": `export const base = 10;\n`,
  }));

  assert.equal(runInNewContext(script + "\ntotal;"), 23);
});

test("a function that gives its results one after another is exported and declared as any other", () => {
  const files = {
    "entry.ts": 'import { upTo } from "./count.ts";\nconst total = [...upTo(3)].join();\n',
    "count.ts": "export function* upTo(last: number): Generator<number> {\n  for (let at = 1; at <= last; at++) yield at;\n}\n",
  };
  assert.equal(runInNewContext(linkBrowserScript("entry.ts", sources(files)) + "\ntotal;"), "1,2,3");
  refuses({ ...files, "entry.ts": `${files["entry.ts"]}function* upTo() {}\n` }, /upTo is also declared/);
});

test("linking refuses module syntax it does not understand, naming the file", () => {
  const helper = { "helper.ts": "export const helper = 1;\n" };
  refuses({ "entry.ts": "export default function entry() {}\n" }, /entry\.ts.*export default/s);
  refuses({ "entry.ts": `import { helper as other } from "./helper.ts";\n`, ...helper }, /entry\.ts.*helper as other/s);
  refuses({ "entry.ts": `import * as all from "./helper.ts";\n`, ...helper }, /entry\.ts.*import \* as all/s);
  refuses({ "entry.ts": `import helper from "./helper.ts";\n`, ...helper }, /entry\.ts.*import helper/s);
  refuses({ "entry.ts": `import "./helper.ts";\n`, ...helper }, /entry\.ts.*import "\.\/helper\.ts"/s);
  refuses({ "entry.ts": `import { createHash } from "node:crypto";\n` }, /entry\.ts.*node:crypto/s);
  refuses({ "entry.ts": `import { helper } from "../helper.ts";\n`, ...helper }, /entry\.ts.*\.\.\/helper\.ts/s);
  refuses({ "entry.ts": "const entry = 1;\nexport { entry };\n" }, /entry\.ts.*export \{ entry \}/s);
  refuses({ "entry.ts": `export * from "./helper.ts";\n`, ...helper }, /entry\.ts.*export \*/s);
  refuses({ "entry.ts": "export const { a, b } = { a: 1, b: 2 };\n" }, /entry\.ts.*const \{ a, b \}/s);
});

test("linking refuses an import that would not resolve to a value", () => {
  refuses({
    "entry.ts": `import { missing } from "./helper.ts";\n`,
    "helper.ts": "const missing = 1;\nexport const helper = missing;\n",
  }, /entry\.ts.*helper\.ts.*missing/s);
  refuses({
    "entry.ts": `import { type Shape } from "./helper.ts";\n`,
    "helper.ts": "export type Shape = string;\n",
  }, /entry\.ts.*import type/s);
  refuses({ "entry.ts": `import { helper } from "./absent.ts";\n` }, /absent\.ts/);
  refuses({
    "entry.ts": `import { helper } from "./helper.ts";\nexport const entry = helper;\n`,
    "helper.ts": `import { entry } from "./entry.ts";\nexport const helper = entry;\n`,
  }, /entry\.ts.*imports itself/s);
});

test("linking refuses two modules that declare the same top-level name", () => {
  refuses({
    "entry.ts": `import { helper } from "./helper.ts";\nfunction format() { return helper; }\n`,
    "helper.ts": "function format() { return 1; }\nexport const helper = format();\n",
  }, /entry\.ts.*format.*helper\.ts/s);
});

test("linking refuses source the type stripper cannot erase or that is not JavaScript afterwards", () => {
  refuses({ "entry.ts": "enum Colour { Red }\n" }, /entry\.ts/);
  refuses({ "entry.ts": "@sealed class Entry {}\n" }, /entry\.ts/);
});

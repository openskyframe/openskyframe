// The commands the backup, restore and update documentation (#104) and the administrator guide (#260) show, each block
// of them marked with what runs it as written: the Compose path's CI check (test/compose-path.sh), the server package's
// CI check (test/server-package/check-in-systemd.sh), or the application tests, which follow the stock-tool procedure.
// A block is a fenced code block on the line after a marker of the form
//
//   <!-- run by: <runner> <name> -->
//
// and its commands read the variables the documentation names, such as $archive, which whatever runs the block sets.
// The CI checks print a block's commands with this file and run them as the documentation shows them:
//
//   node test/documented-commands.ts <runner> <name>
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** The documentation whose commands are run as written. */
export const recoveryDocumentation = new URL("../docs/installation/backup-restore-and-update.md", import.meta.url);

/** The administrator guide, whose commands are run as written too. */
export const administratorGuide = new URL("../docs/guides/administrator-guide.md", import.meta.url);

/** What runs a block of commands as the documentation shows it. */
export const runners = ["compose", "native", "stock-tool"] as const;
export type Runner = typeof runners[number];

export interface DocumentedBlock {
  runner: Runner;
  name: string;
  /** The block's lines, as the documentation shows them. */
  commands: string;
  /** The line of the documentation the block's fence opens on, counted from 1. */
  line: number;
}

const marker = /^<!-- run by: ([a-z-]+) ([a-z0-9-]+) -->$/;

/**
 * The marked blocks of a Markdown text, and the lines of every fenced block no marker names, which the
 * documentation must not have: a command shown is a command run.
 */
export function documentedBlocks(markdown: string) {
  const lines = markdown.split("\n");
  const blocks: DocumentedBlock[] = [];
  const unmarked: number[] = [];
  const malformed: number[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index]!.startsWith("```")) continue;
    const opened = index;
    let closed = index + 1;
    while (closed < lines.length && !lines[closed]!.startsWith("```")) closed += 1;
    const named = marker.exec(lines[opened - 1] ?? "");
    if (!named) {
      unmarked.push(opened + 1);
    } else if (!(runners as readonly string[]).includes(named[1]!)) {
      malformed.push(opened);
    } else {
      blocks.push({ runner: named[1] as Runner, name: named[2]!, commands: lines.slice(opened + 1, closed).join("\n"), line: opened + 1 });
    }
    index = closed;
  }
  lines.forEach((line, index) => {
    if (line.startsWith("<!-- run by:") && !lines[index + 1]?.startsWith("```")) malformed.push(index + 1);
  });
  return { blocks, unmarked, malformed: [...new Set(malformed)].sort((a, b) => a - b) };
}

/** The blocks of every document whose commands are run as written. A runner's names are its own across all of them. */
export function allDocumentedBlocks() {
  return [recoveryDocumentation, administratorGuide].flatMap((document) => documentedBlocks(readFileSync(document, "utf8")).blocks);
}

/** The commands of one block of the documentation, which a CI check runs. */
export function documentedCommands(runner: Runner, name: string) {
  const block = allDocumentedBlocks().find((found) => found.runner === runner && found.name === name);
  if (!block) throw new Error(`The documentation has no block of commands run by ${runner} named ${name}`);
  return block.commands;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [runner, name, ...rest] = process.argv.slice(2);
  if (!runner || !name || rest.length > 0 || !(runners as readonly string[]).includes(runner)) {
    console.error(`Usage: node test/documented-commands.ts <${runners.join(" | ")}> <name>`);
    process.exitCode = 2;
  } else {
    try {
      process.stdout.write(documentedCommands(runner as Runner, name) + "\n");
    } catch (error) {
      console.error((error as Error).message);
      process.exitCode = 1;
    }
  }
}

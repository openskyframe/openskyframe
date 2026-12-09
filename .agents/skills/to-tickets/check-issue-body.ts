// Refuses an issue body that still carries the draft's own numbering instead of tracker references.
//
//   node .agents/skills/to-tickets/check-issue-body.ts <body file>...
//
// A body fails when a line holds "ticket 3" / "tickets 3", or a "{{T:" or "{{S:" placeholder. Each offending line is
// printed as <file>:<line>: <text>, and the exit status is 1. A clean body prints nothing and exits 0.
import { readFileSync } from "node:fs";

const mirrorNumbering = /\btickets? \d+\b|\{\{[TS]:/i;

const files = process.argv.slice(2);
if (files.length === 0) {
  process.stderr.write("Usage: node check-issue-body.ts <body file>...\n");
  process.exit(2);
}
let offending = 0;
for (const file of files) {
  readFileSync(file, "utf8").split("\n").forEach((line, index) => {
    if (!mirrorNumbering.test(line)) return;
    offending += 1;
    process.stdout.write(`${file}:${index + 1}: ${line}\n`);
  });
}
if (offending > 0) {
  process.stderr.write(`Refused: replace each local ticket number or placeholder above with its issue reference (#<n>).\n`);
  process.exit(1);
}

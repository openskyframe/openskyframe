// Prints the frontier of a spec: its open sub-issues that are ready to start.
//
//   node .agents/skills/implement-spec/ready-tickets.ts <spec issue number> [<integration branch>]
//
// Run it from a checkout of the repository, after `git fetch` when the integration branch is a remote one.
// A blocker is done when its issue is closed, or when it is a ticket of the spec merged into the integration branch.
// A ticket is merged into the integration branch when either holds:
// - a merge commit on the branch's first-parent history names `#<n>` before the word "into" in its subject, as in
//   "Merge #102 (complete or roll back an update) into spec-76-backups-updates";
// - a commit on the branch has `Closes #<n>`, `Fixes #<n>` or `Resolves #<n>` in its message.
// A ticket is ready when it is open, not merged, and every blocker is done. A blocker outside the spec gets a note.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

export type Blocker = { number: number; state: "OPEN" | "CLOSED"; parent: number | null };
export type Ticket = { number: number; title: string; state: "OPEN" | "CLOSED"; blockedBy: Blocker[] };
export type Frontier = {
  ready: { ticket: Ticket; outside: Blocker[] }[];
  waiting: { ticket: Ticket; on: Blocker[] }[];
  mergedStillOpen: Ticket[];
};

/** The issue numbers a branch's history says were merged into it, from its first-parent merge subjects and every message. */
export function mergedNumbers(firstParentMergeSubjects: string[], messages: string[]): Set<number> {
  const merged = new Set<number>();
  for (const subject of firstParentMergeSubjects) {
    const into = subject.lastIndexOf(" into ");
    const mergedSide = into === -1 ? subject : subject.slice(0, into);
    for (const match of mergedSide.matchAll(/#(\d+)\b/g)) merged.add(Number(match[1]));
  }
  for (const message of messages) {
    for (const match of message.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?) #(\d+)\b/gi)) merged.add(Number(match[1]));
  }
  return merged;
}

export function frontier(spec: number, tickets: Ticket[], merged: Set<number>): Frontier {
  const inSpec = new Set(tickets.map((ticket) => ticket.number));
  const done = (blocker: Blocker) => blocker.state === "CLOSED" || (inSpec.has(blocker.number) && merged.has(blocker.number));
  const result: Frontier = { ready: [], waiting: [], mergedStillOpen: [] };
  for (const ticket of tickets) {
    if (ticket.state === "CLOSED") continue;
    if (merged.has(ticket.number)) {
      result.mergedStillOpen.push(ticket);
      continue;
    }
    const on = ticket.blockedBy.filter((blocker) => !done(blocker));
    if (on.length > 0) result.waiting.push({ ticket, on });
    else result.ready.push({ ticket, outside: ticket.blockedBy.filter((blocker) => blocker.parent !== spec) });
  }
  return result;
}

function describe(spec: number, blocker: Blocker) {
  const where = blocker.parent === spec ? "" : blocker.parent === null ? ", outside the spec" : `, in #${blocker.parent}`;
  return `#${blocker.number} (${blocker.state.toLowerCase()}${where})`;
}

export function report(spec: number, result: Frontier, branch: string | undefined): string {
  const lines = [`Ready in spec #${spec}${branch ? `, counting tickets merged into ${branch}` : ""}:`];
  if (result.ready.length === 0) lines.push("  none");
  for (const { ticket, outside } of result.ready) {
    lines.push(`  #${ticket.number} ${ticket.title}`);
    if (outside.length > 0) lines.push(`    blockers outside the spec: ${outside.map((blocker) => describe(spec, blocker)).join(", ")}`);
  }
  if (result.waiting.length > 0) lines.push("Waiting:");
  for (const { ticket, on } of result.waiting) {
    lines.push(`  #${ticket.number} ${ticket.title}`, `    on ${on.map((blocker) => describe(spec, blocker)).join(", ")}`);
  }
  if (result.mergedStillOpen.length > 0) lines.push("Merged, still open:");
  for (const ticket of result.mergedStillOpen) lines.push(`  #${ticket.number} ${ticket.title}`);
  return lines.join("\n");
}

const query = `query($owner: String!, $name: String!, $spec: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $spec) {
      subIssues(first: 100) {
        nodes { number title state blockedBy(first: 50) { nodes { number state parent { number } } } }
      }
    }
  }
}`;

type Reply = {
  data: { repository: { issue: { subIssues: { nodes: {
    number: number; title: string; state: "OPEN" | "CLOSED";
    blockedBy: { nodes: { number: number; state: "OPEN" | "CLOSED"; parent: { number: number } | null }[] };
  }[] } } | null } };
};

function run(command: string, args: string[]) {
  return execFileSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function main(args: string[]) {
  const [specArgument, branch] = args;
  const spec = Number(specArgument);
  if (!Number.isInteger(spec) || spec <= 0 || args.length > 2) {
    process.stderr.write("Usage: node ready-tickets.ts <spec issue number> [<integration branch>]\n");
    process.exit(2);
  }
  const [owner, name] = run("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]).trim().split("/");
  const reply = JSON.parse(run("gh", ["api", "graphql", "-f", `query=${query}`, "-F", `owner=${owner}`, "-F", `name=${name}`, "-F", `spec=${spec}`])) as Reply;
  const issue = reply.data.repository.issue;
  if (issue === null) throw new Error(`#${spec} is not an issue`);
  const tickets: Ticket[] = issue.subIssues.nodes.map((node) => ({
    number: node.number, title: node.title, state: node.state,
    blockedBy: node.blockedBy.nodes.map((blocker) => ({ number: blocker.number, state: blocker.state, parent: blocker.parent?.number ?? null })),
  }));
  const merged = branch === undefined ? new Set<number>() : mergedNumbers(
    run("git", ["log", "--first-parent", "--merges", "--format=%s", branch, "--"]).split("\n"),
    run("git", ["log", "--format=%B%x00", branch, "--"]).split("\0"),
  );
  process.stdout.write(`${report(spec, frontier(spec, tickets, merged), branch)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main(process.argv.slice(2));

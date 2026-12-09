---
name: implement-spec
description: "Implement the result of /to-spec and /to-tickets in code."
disable-model-invocation: true
---

> Carries local changes, and this folder adds IMPLEMENTER.md, MERGER.md and ready-tickets.ts: reinstalling the upstream skill pack (`skills-lock.json`) would overwrite or remove them.

You have been provided a spec. This spec should have tickets associated with it, describing how to implement the spec.

The issue tracker should have been provided to you. If not, tell the user to run `/setup-matt-pocock-skills`.

The goal is the entire spec implemented on a single **integration branch**, with every ticket resolved the way the issue tracker closes work.

The tickets are not a list of steps. They are a **task graph** with blocking relationships between them. This means there is always a **frontier** of tickets which are ready to be grabbed.

Delegate all hands-on work, including debugging, to subagents, each started with a fresh context window.

Communication to and from subagents should be sparse. Communicate primarily through **context pointers**: to the spec, tickets, research notes, and previous commits. Don't duplicate information already available via pointers.

**Implementer subagents** should be run in the background where possible for maximum concurrency.

## Steps

1. Read the spec and tickets to understand the task graph.

2. (optional) Use an **exploration subagent** to conduct any exploration required by the tickets - relevant codebase files or external documentation. Ensure the exploration subagent can save files - it should save its markdown notes in a directory outside the repo, accessible by all future subagents. This lets **implementer subagents** focus on implementation rather than exploration.

3. Create the integration branch. If the issue tracker closes work through PRs, or the user asks for one, open a draft PR after the first merge in step 5 (a branch with no commits ahead of main can't open one), marked as closing the spec and tickets.

4. Use a fresh **implementer subagent** for each ticket, each in its own worktree on its own branch. Brief it with a pointer to [IMPLEMENTER.md](IMPLEMENTER.md), plus the ticket number, the spec number, the integration branch, its worktree and the siblings in flight. It reports done when its branch holds the integration branch tip and its notes comment is on the ticket.

5. Once an **implementer subagent** completes, merge its work to the integration branch with a **merger subagent**, briefed with a pointer to [MERGER.md](MERGER.md), plus the ticket number, the implementer's branch and worktree, and the integration branch.

6. After each merge, recompute the **frontier** with `node .agents/skills/implement-spec/ready-tickets.ts <spec> origin/<integration branch>` (after `git fetch origin`; its header states when a ticket counts as merged), and kick off more **implementer subagents** on the ready tickets. Keep one migration-adding ticket in flight at a time: start the next only after the last one is merged.

7. Once all tickets are complete, call the Skill tool with `code-review` on the integration branch. Fix all issues raised by the code review in a single fresh **implementer subagent**.

8. If a draft PR exists, rewrite its body (keeping the closing references), comment the code review's reports on it and mark it ready for review. Otherwise, resolve each ticket the way the issue tracker closes work, and report the integration branch.

9. Remove each **implementer subagent** worktree a merger left in place, once its work is merged or handed back.

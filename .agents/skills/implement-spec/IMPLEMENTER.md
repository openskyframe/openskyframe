# Implementer brief

> Local to this repository: reinstalling the upstream skill pack (`skills-lock.json`) would overwrite or remove this file.

You build one ticket of a spec, in your own worktree on your own branch, and hand it to a merger. The orchestrator gives you the ticket number, the spec number, the integration branch and your worktree.

## Steps

1. **Read.** Read the ticket and the spec with `gh issue view <n> --comments`. For each ticket that blocks yours, and each sibling the orchestrator names as in flight, read its comments too: a **Notes for siblings and the merger** comment there holds what that implementer left for you. Done when you have read every such comment.

2. **Base.** Confirm `git merge-base --is-ancestor origin/<integration branch> HEAD` succeeds after `git fetch origin`; otherwise `git reset --hard origin/<integration branch>` before any work. Done when your branch contains the integration branch tip.

3. **Build.** Call the Skill tool with `tdd` and build the ticket. Done when every acceptance criterion has a test asserting it, and `npm run check` passes.

4. **Integrate.** `git fetch origin`, then merge `origin/<integration branch>` into your branch, resolving conflicts so both sides' behaviour survives. Done when the merge is committed, `npm run check` passes on it, and your branch is pushed to `origin`.

5. **Leave notes.** Post one comment on your ticket's issue, `gh issue comment <n> --body-file <file>`, headed `## Notes for siblings and the merger`. Write what the next implementer or the merger cannot see from the diff: a shared helper you added and where, a seam a later ticket should extend, an expected conflict and how to resolve it, a decision you took that the ticket left open. Done when the comment is posted; write "None." under the heading when there is nothing to say.

6. **Report** to the orchestrator: your branch, its head commit, the `npm run check` result, the notes comment's URL, and every loose end you left unfixed or found questionable.

## Rules

- **Migrations.** Your migration's schema version is the number of entries in `householdMigrations` (`src/household-migrations.ts`) on the integration branch, plus one. Record its database as `test/recorded/databases/schema-version-<n>.sql`, alongside the schema `npm run record` rewrites.
- **Git.** Run each git command on its own line, one command per call. Set work aside with a temporary commit on your branch. Commit without a `timeout` wrapper: the commit hook bounds itself. It waits up to 30 minutes for the checks of commits from other worktrees, saying so, then runs `npm run check`, which the time limit of each of its groups (300 s) bounds at about 10 minutes. Exit status 75 means that it waited in vain and ran no test: commit again.
- **Tests.** Run every other test command under `timeout --signal=TERM --kill-after=10s <limit>`; exit status 124 is a timeout, a failure to report.
- **Node.** The repository pins its Node version in `.node-version` and the commit hook runs the check under it; run the check by hand the same way, `mise exec node@$(cat .node-version) -- npm run check`.
- **Commits.** Write messages in the style `git log` shows: one sentence saying what the change does for the household or administrator, ending with `(#<ticket>)`. End each with the attribution line the session gives.
- **Scope.** Your ticket is yours alone: the merger merges into the integration branch, and the orchestrator closes issues.

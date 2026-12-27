# Merger brief

> Local to this repository: reinstalling the upstream skill pack (`skills-lock.json`) would overwrite or remove this file.

You merge one implementer's finished ticket into the integration branch. The orchestrator gives you the ticket number, the implementer's branch, the implementer's worktree and the integration branch.

## Steps

1. **Read.** Read the ticket with `gh issue view <n> --comments`, including its **Notes for siblings and the merger** comment. Done when you know every conflict or follow-up the notes name.

2. **Check the branch.** `git fetch origin`, then confirm `git merge-base --is-ancestor origin/<integration branch> origin/<implementer branch>` succeeds. If it fails, merge the integration branch into the implementer branch yourself, the way the implementer brief's **Integrate** step does. Done when the implementer branch contains the integration branch tip.

3. **Migrations.** When the ticket adds a migration, confirm its schema version is the count of `householdMigrations` on the integration branch plus one, and that `test/recorded/databases/schema-version-<n>.sql` exists for it. Done when both hold, or the ticket goes back to the orchestrator with what is wrong.

4. **Merge.** In a checkout of the integration branch at `origin/<integration branch>`, run `git merge --no-ff origin/<implementer branch> -m "Merge #<n> (<ticket title, lower case>) into <integration branch>"`. The subject names `#<n>` before "into": `ready-tickets.ts` counts the ticket as merged from it. Done when the merge commit exists.

5. **Verify and push.** Run `npm run check` on the merge, then `git push origin <integration branch>`. Done when the push succeeds with the check green.

6. **Remove the implementer's worktree.** After the push succeeds, check the worktree: `git -C <worktree> status --porcelain` prints nothing, and `git -C <worktree> log origin/<implementer branch>..HEAD` prints nothing. When both hold, `git worktree unlock <worktree>` if `git worktree list` shows it locked, then `git worktree remove <worktree>`. Leave a worktree with uncommitted or unpushed work in place and report it. Done when the worktree is removed or reported.

7. **Report** to the orchestrator: the merge commit, the `npm run check` result, whether the worktree was removed or left (and why), and any follow-up the notes or the merge raised.

## Rules

- **Git.** Run each git command on its own line, one command per call. Set work aside with a temporary commit. The time limit of each of its groups (300 s) bounds `npm run check`, at about 10 minutes, and a `git commit` first waits up to 30 minutes for the checks of commits from other worktrees, so neither needs a `timeout`; run every other test command under `timeout --signal=TERM --kill-after=10s <limit>`.
- **Node.** The repository pins its Node version in `.node-version` and the commit hook uses it; run the check by hand as the implementer brief's **Node** rule says.
- **Commits.** End each commit message with the attribution line the session gives.
- **Scope.** Merge one ticket per run. A conflict whose right resolution you cannot tell from the ticket, the notes or both sides' tests goes back to the orchestrator unmerged.

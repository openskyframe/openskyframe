# Spec-branch flow-downs and landings

The owner's standing rules for bringing `main` down into a spec branch (a **flow-down**) and for landing a spec branch's PR on `main`. The owner merges; an agent asks before any merge.

## Landing order and migration numbers

Spec PRs land on `main` in a fixed order, and migration numbers follow that order densely: each PR's migrations take the numbers after the last one on `main` when it lands. A branch's own migrations always come after `main`'s last. A merged migration never changes ([CODING_STANDARDS.md](../../CODING_STANDARDS.md), Test seams).

- **Landed:** #299 → 7–10, #300 → 11, #301 → 12, #298 → 13–16, #302 → none (spec 81 adds no migration), #294 → 17, #304 → 18–19, #291 → 20–23, #296 → 24, #161 → 25.
- **Still to land, in this order:** none.

- **One migration-adding flow** is in flight at a time.
- **Flow downward only.** A later spec is never merged into an earlier one. A fix found on a later branch is made again on the lowest branch that has the code, and reaches the later ones by flow-down.

## The flow-down recipe

Keep a progress note, `FLOW-NOTES.md` in your scratch folder (outside the repository), updated at the end of every step with the step, the commit and the results, so that a killed run resumes from it.

1. Create a worktree with `git worktree add --no-track`, then merge `origin/main` as a normal merge commit. Done when the merge commit exists with every conflict resolved.
2. Renumber the branch's own migrations to follow `main`'s last. Done when every place below carries the new numbers:
   - `src/household-migrations.ts`;
   - the `test/recorded/databases/schema-version-N.sql` files, each renamed **and** recorded again: `main`'s recording at the number before it, brought forward by the branch's migration, with the branch's own rows;
   - `test/recorded/databases/schema.sql`;
   - version literals in tests: grep for them, since some tests read specific versions (the chores tests do);
   - docs and ADRs that cite migration numbers.
3. Run `timeout --signal=TERM --kill-after=10s 60s node --test test/schema-recordings.test.ts`. It proves each recording is what its migration makes of the one before, and names the version and schema rows of any recording that came through the merge with the right name and the wrong content.
4. Run `npm run record` and review the diff of `test/recorded/`.
5. Run `npm run check`: each group in turn, under a limit of its own (below).
6. Run every Firefox group (`npm run test:browser:<group>`, the groups in `package.json`), then `pages` once more under DejaVu fonts (below).
7. Push, fast-forward only (below).
8. Wait for CI with `npm run ci:wait` until every job is green (below).
9. Update the PR body (below).
10. Ask the owner to merge.
11. Update the landing list above: move the PR to the landed list with its numbers, in the same PR or on `main` right after the landing. Done when the list matches `main`.

### Pages under DejaVu fonts

The CI runners draw `system-ui` text in DejaVu Sans, which is wider and taller than most desktop fonts. To draw it locally, write a `fonts.conf` in your scratch folder:

```xml
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
  <match target="pattern"><edit name="family" mode="prepend_first" binding="strong"><string>DejaVu Sans</string></edit></match>
</fontconfig>
```

and run `FONTCONFIG_FILE=<that file> npm run test:browser:pages`.

## Tests

Every test command runs under `timeout --signal=TERM --kill-after=10s <limit>`; the `package.json` scripts already carry theirs. Exit status 124 is a timeout, reported as one.

**Firefox groups:** split a group when it passes about 330 s locally or about 450 s in a CI step (`ci:wait` prints each step's time). The 600 s limit stays. Every file of `test/browser/` is in exactly one group, which `test/browser-groups.test.ts` enforces.

**Application test groups:** split a group of the `checks` job (`npm run check:<group>`) when it passes about 200 s in CI. The 300 s limit stays. `npm run check`, which every commit runs, runs the groups one after the other, each under its own 300 s limit, so a whole check or commit takes up to about 10 minutes: a `timeout` around either must be at least 660 s. Every application test file is in exactly one group, which `test/check-groups.test.ts` enforces.

## CI

Wait with `npm run ci:wait -- <branch|pr-number|run-id> [timeout-seconds]`. It polls every 30 s (3000 s by default), then prints each job's conclusion, each Firefox job's Browser tests step time and the failing tests of each failed job, and exits 0 only when every job succeeded. A number of up to 7 digits is a PR, a longer one a run.

- Just after a push, `ci:wait` can briefly follow the previous commit's run until GitHub updates the PR. Check that the commit it prints is the one you pushed; when it is not, wait a few seconds and run it again.
- A PR that conflicts with its base gets no CI from GitHub; `ci:wait` says `no CI: the PR conflicts with <base>` and stops.
- A Firefox download or OS package install that timed out may be rerun once.
- A 403 from packages.microsoft.com at the OS package install step may be rerun once, like an install timeout; a second 403, or a 403 from any other step or server, is reported to the owner as it is.
- Every other failure is diagnosed and fixed, not rerun.

## Pushes

Push fast-forward only. After a connection error, fetch: when the remote branch is where it was, retry the push once.

## PR bodies

Summary / Evidence / Merge Danger, as the `pr` skill (`.agents/skills/pr/SKILL.md`) lays out. Merge Danger carries a table of the branch's migrations, old number → new. Check the body with `node .agents/skills/to-tickets/check-issue-body.ts <file>` before posting it.

## Git

- One git command per tool call, reads included.
- Commits go through the pre-commit hook, every change is pushed fast-forward, and stashes are named (`git stash push -m <tag>`, applied by SHA). `--no-verify`, a bare `git stash`, overriding `core.hooksPath` and a force push are all off limits.
- Each commit message ends with the Co-Authored-By line the session gives.

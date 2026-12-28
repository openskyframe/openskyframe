# Spec-branch flow-downs and landings

The owner's standing rules for bringing `main` down into a spec branch (a **flow-down**) and for landing a spec branch's PR on `main`. The rules that every branch follows for tests, CI, pushes, PR bodies and git are in [ticket flow](ticket-flow.md); read it too.

## Landing order and migration numbers

Spec PRs land on `main` in the order the owner sets, and migration numbers follow that order densely: each PR's migrations take the numbers after the last one on `main` when it lands. A branch's own migrations always come after `main`'s last. A merged migration never changes ([CODING_STANDARDS.md](../../CODING_STANDARDS.md), Test seams).

- **What has landed:** the last entry of `householdMigrations` on `main` (`src/household-migrations.ts`) has the last number taken.
- **What is still to land:** the open PRs from `spec-*` branches into `main`, `gh pr list --base main --json number,title,headRefName --jq '.[] | select(.headRefName | startswith("spec-"))'`. Ask the owner when their order is not clear.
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
5. Run `npm run check`: the groups side by side, each under [a limit of its own](ticket-flow.md#tests).
6. Run every Firefox group (`npm run test:browser:<group>`, the groups in `test/groups/browser/`), then `pages` once more under DejaVu fonts (below).
7. [Push](ticket-flow.md#pushes).
8. Wait for CI with `npm run ci:wait` until every job is green ([CI](ticket-flow.md#ci)).
9. Update the [PR body](ticket-flow.md#pr-bodies). Its Merge Danger carries a table of the branch's migrations, old number → new.
10. Ask the owner to merge.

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

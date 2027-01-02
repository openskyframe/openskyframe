# Ticket flow

How a ticket is built and its branch shipped. From **Tests** on, the rules hold for spec branches too, whose own rules are in [spec-branch flow](spec-branch-flow.md).

An implementer briefed by the `implement-spec` skill takes its base, its integration, its pushes, its migrations and its report from [its own brief](../../.agents/skills/implement-spec/IMPLEMENTER.md), and everything else from here.

## Start

1. Read the ticket, its comments and its parent spec.
2. Choose the base branch, the one the PR will target:
   - the branch your task names, when it names one;
   - the parent spec's integration branch, while that branch or its PR is open;
   - `main` otherwise, which includes a spec that has landed.
3. Create a worktree of your own on a new branch, `git worktree add --no-track -b ticket-<n>-<slug> <path> origin/<base>`, and do all the ticket's work there. Every other worktree belongs to someone else.

## Build

- **Test-first.** Call the Skill tool with `tdd`. See each new test red before the code that turns it green, and keep both results for the report. Done when every acceptance criterion has a test that asserts it.
- **Node and commit messages** follow the **Node** and **Commits** rules of the [implementer brief](../../.agents/skills/implement-spec/IMPLEMENTER.md).
- **Firefox groups.** Run the groups your change affects and leave the rest to CI. Take any timing you report from CI, since local times are noisy.
- **CI-only checks.** `test/server-package/check-in-systemd.sh`, `test/client-package/check-kiosk-in-systemd.sh`, and anything else that starts a privileged, systemd or init container, a display manager or a Wayland session run on CI's runners only: on a workstation they can take down the desktop session. Prove such a change with the CI jobs that run them.
- **Migrations.** Stop and report before adding or changing a migration: their numbers follow the [landing order](spec-branch-flow.md#landing-order-and-migration-numbers).
- **Personal details.** Names, email addresses, hostnames and IP addresses of people and their machines stay out of the repository, PRs and issues. Use invented ones in examples.

## Ship

1. Merge `origin/<base>` into your branch as a normal merge commit, without a rebase. When the merge touches `test/recorded/`, run `npm run record` and review the diff.
2. When your branch is next to merge ([Pushes](#pushes)), push it and open the PR against the base, with `Closes #<n>` in the body.
3. Wait for [CI](#ci) until every job is green.
4. Report. The owner merges: merge only with the owner's approval of that merge.

## Report

- The PR, or "ready, held locally", with the commit's SHA.
- The base branch, and why that one.
- Each new test's red and green results.
- CI's result, with the time of each group you changed.
- Decisions the owner has to make, and what you left unfixed.

## Tests

Every test command runs under `timeout --signal=TERM --kill-after=10s <limit>`; the `package.json` scripts already carry theirs. Exit status 124 is a timeout, reported as one.

**Firefox groups:** split a group when it passes about 330 s locally or about 450 s in a CI step (`ci:wait` prints each step's time). The 600 s limit stays. Every file of `test/browser/` is in the list of exactly one group, `test/groups/browser/<group>.txt`, which `test/browser-groups.test.ts` enforces.

**Application test groups:** split a group of the `checks` job (`npm run check:<group>`) when it passes about 200 s in CI, by its slowest job, since the runners differ by about two times. Where two groups share a CI step, as packaging and kiosk do, the step's time is only that of the slower one: take each group's own `duration_ms` from the job's log. The 300 s limit stays. A group is one process, so only another group makes it shorter: give it a list by subject, its two scripts, a place in `check` and `test`, and in both jobs of `.github/workflows/ci.yml` that run the groups, an entry in the matrix or, for a group that mostly waits, a place beside another group (as the kiosk group beside the packaging group), which adds no job, a place in the list of the `lowest-node` job, and say in the README what belongs in it. `npm run check`, which every commit runs, runs the groups side by side (`scripts/check.sh`), each under its own 300 s limit, so a whole check takes up to about 5 minutes: a `timeout` around it must be at least 330 s. A commit first waits, up to 30 minutes, while the check of a commit from another worktree runs, and says so (`.githooks/pre-commit`). A `timeout` around `git commit` counts that wait, so commit without one, or give it at least 2130 s. Exit status 75 is a commit refused after that wait, with no test run: commit again. Every application test file is in the list of exactly one group, `test/groups/<group>.txt`, which `test/check-groups.test.ts` enforces.

## CI

Wait with `npm run ci:wait -- <branch|pr-number|run-id> [timeout-seconds]`. It polls every 30 s (3000 s by default), then prints each job's conclusion, each Firefox job's Browser tests step time and the failing tests of each failed job, and exits 0 only when every job succeeded. A number of up to 7 digits is a PR, a longer one a run.

- Just after a push, `ci:wait` can briefly follow the previous commit's run until GitHub updates the PR. Check that the commit it prints is the one you pushed; when it is not, wait a few seconds and run it again.
- A PR that conflicts with its base gets no CI from GitHub; `ci:wait` says `no CI: the PR conflicts with <base>` and stops.
- A Firefox download or OS package install that timed out may be rerun once. Each has already tried again by itself. The package install then says `the download of the operating system packages ran out of time`; when it says that the download `failed`, apt reported an error, and only the next rule can cover it.
- An OS package install that could not connect to the package server may be rerun once too. It then says `the download of the operating system packages failed`, and apt's error above that is `Could not connect to <server>`. No other error from apt is covered.
- Every other failure is diagnosed and fixed, not rerun.

## Pushes

- Push only the branch that is next to merge, so that CI runs for it alone. While another branch is next, hold yours as local commits and report "ready, held locally". When it is not clear which branch is next, ask whoever coordinates the landings.
- When your PR's CI run was cancelled to make room for another branch, report it and wait to be told to push or rerun.
- Push fast-forward only. After a connection error, fetch: when the remote branch is where it was, retry the push once, on a `ticket-*` or `spec-*` branch only.

## PR bodies

Summary / Evidence / Merge Danger, as the `pr` skill (`.agents/skills/pr/SKILL.md`) lays out. Check the body with `node .agents/skills/to-tickets/check-issue-body.ts <file>` before posting it.

## Git

- One git command per tool call, reads included.
- Commits go through the pre-commit hook, and stashes are named (`git stash push -m <tag>`, applied by SHA). `--no-verify`, a bare `git stash`, overriding `core.hooksPath` and a force push are all off limits.
- Each commit message ends with the attribution line the session gives.

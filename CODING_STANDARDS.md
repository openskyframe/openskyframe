# Coding standards

For code review. Each standard is a judgement call that tooling leaves to the reviewer; report a breach with the file, the line, and the standard's name.

## Domain language

User-visible copy, identifiers and test names use the [GLOSSARY.md](GLOSSARY.md) terms, as [docs/agents/domain.md](docs/agents/domain.md) requires. Example breach: "Another wall changed this event", where the term is **Wall display**.

## Touch targets

Frequent controls are 48 x 48 CSS px or larger ([DESIGN.md](docs/product/DESIGN.md) §6 "Proposed design tokens", Touch row; §9 "Touch, accessibility and ambient behavior"). The walk of `test/browser/touch-target-walk.ts`, run in a light colour scheme by `test/browser/touch-targets.test.ts` and in a dark one by `test/browser/touch-targets-dark.test.ts`, enforces this on every page and state in its `entries` list, where it also measures text size, sideways scrolling and the contrast of text and control boundaries as Firefox drew them, and runs the keyboard and screen reader checks of `test/browser/page-semantics.ts`: Tab reaching every control in reading order with a whole focus outline of 3 px or more, a name for every control, and the page's title, heading, landmarks, labels, legends, messages and password fields. It also runs the automated accessibility audit of `test/browser/accessibility-audit.ts` (axe-core, WCAG 2.2 A and AA) and checks reflow at 320 CSS px, and runs the touch, contrast, name, focus and audit checks again in reduced-effects mode. A page or state the change adds, wall or administration, joins that list as one entry, which puts it in the audit's list too, and a new `smallerForAReason` entry gives a reason worth accepting, and a new `wallOnlyReflowExemptions` entry is a screen only the wall display shows (the record, 1.4.10). An entry answered with an error about a field names that field in `fieldInError`. A finding the audit leaves for review joins `reviewedElsewhere` only with the named check that decides it, and a criterion the change affects that no tool can judge gets its line in [the accessibility record](docs/accessibility/wcag-2.2-record.md).

## Accessible names

Each control has an accessible name that tells it apart from its siblings (DESIGN.md §9): two controls share a name only when they do the same thing to the same target. Example breach: several disclosures on one screen all named "Details", or an event's entries on two days of the month both named by its title alone.

## Runtime dependencies

The server runs on Node's built-ins without installing npm packages ([README.md](README.md), introduction). `package.json` keeps development tools in `devDependencies` and has no `dependencies` field.

## Stable wire names

A refactor keeps every name the browser or stored data sees: query parameters, JSON keys, cookie names, storage keys, database columns. Such a name changes only when the ticket asks for it.

## Tests assert the criterion

Every acceptance criterion in the ticket has a test asserting the observable the criterion names, at the moment it names. A criterion covered only by an indirect or later assertion is partial. Example: the criterion says the draft stays in the open editor when LAN access is lost; a test that only reads the field value after reconnect passes with the draft hidden, so it covers the criterion partially.

## Random test input

A test that builds random input also pins its boundary cases deterministically, such as every character class the input can contain, or names the generated input in its failure message. Example breach: a random password that only sometimes contains a space, with a failure that does not show the password.

## Adapter fidelity

When a change handles something the browser can do to the wall display's connection module (a failure, an event, an ordering), an in-memory adapter (`src/browser/wall-connection-memory.ts`) can produce it and a fast test uses it. A branch in `src/browser/wall-connection*.ts` that no in-memory adapter can reach is a finding. Example breach: handling for a storage event with a null key, shown only by a Firefox test.

## Test seams

A behaviour is tested at its seam:

- The wall display's connection module: `connectWallDisplay` (`src/browser/wall-connection.ts`) with the in-memory adapters, in `test/wall-connection*.test.ts`.
- What is kept of an unfinished event form: `eventDrafts` (`src/browser/event-drafts.ts`), in `test/event-drafts.test.ts`. The panel as the browser has it, its focus, how it closes and what is behind it: the Firefox suite, in `test/browser/event-panel.test.ts`, with what it keeps of an unfinished event in `test/browser/event-panel-drafts.test.ts`, and for an event's details in `test/browser/event-details-panel.test.ts`. Which control has focus again as it closes is told in `test/focus-return.test.ts`.
- An event's times as its form sets them, the steps, the lengths and the end that goes along with the start: `src/browser/event-time.ts`, in `test/event-time.test.ts`, and a step button that is held, on a clock of the test's own, in `test/hold-to-repeat.test.ts`. The control itself, by touch, by keyboard and as it looks, in `test/browser/event-time.test.ts`.
- What an idle wall display shows, and what the touch that wakes it does: `startIdleDisplay` (`src/browser/idle-display.ts`) with the in-memory adapters (`src/browser/idle-display-memory.ts`), in `test/idle-display.test.ts`. What an idle page shows of a changed calendar until it is replaced is told by the connection module, in `test/wall-connection-idle.test.ts`, and that it stands where the page does by pixels, in `test/browser/idle-changed-calendar.test.ts`. So is what becomes of a lost server while a page is covered, a live page or the disconnected calendar page, there and in `test/browser/idle-server-lost.test.ts`. When it shows it is a table of times, `idleShows`, in `test/idle-timing.test.ts`, with the night hours in `test/night-timing.test.ts`, on fixed dates and never on today's. What a night does to a page is in `test/idle-night.test.ts`, and in Firefox in `test/browser/idle-night.test.ts`, where the server has the test's clock too. How a display's idle settings are stored, saved and stated is told at request handling, in `test/wall-display-idle-settings.test.ts` and `test/wall-display-night-hours.test.ts`. A screensaver is tested through its contract (`src/browser/screensaver.ts`) on a stand-in canvas (`test/stand-in-canvas.ts`), as in `test/falling-pieces.test.ts` for the month and `test/falling-views.test.ts` for the other views, and the still calendar that takes its place with reduced effects on the same canvas, in `test/still-calendar.test.ts`.
- The packaged client's part in a dark display: what the wall page says and when, `kioskLink` (`src/browser/kiosk-link.ts`) with the in-memory adapters, in `test/kiosk-link.test.ts`; what the client's page server takes and refuses, `startSetupScreen` with the `idle` adapters, in `test/idle-link.test.ts`; when the kiosk session acts by itself, a table of times, `backstopDecides`, in `test/display-backstop.test.ts`, and what it does with input over time, `kioskBackstop`, in `test/kiosk-idle.test.ts`. What the page says through a night, hidden or not, is with the rest of the night in `test/idle-night.test.ts`.
- A screensaver plugin: when it is asked for what, and what takes its place as it fails or hangs, by `startIdleDisplay` with the in-memory plugin (`inMemoryPlugin`), in `test/idle-plugin.test.ts`; the frame's address, its policy and the plugin's address at request handling, in `test/screensaver-plugin.test.ts`; and what a plugin can reach in its sandbox by plugins that draw what they found, in Firefox, in `test/browser/screensaver-plugin-reach.test.ts`. A trial that finds nothing is also run where there is something to find.
- Request handling: requests to the app's handler, as in `test/administration.test.ts`.
- Script text as served: `test/served-scripts.test.ts`.
- Whether an occurrence is shown under a wall display's profile filter: `shownUnderFilter` (`src/profile-filter.ts`), with a table of cases, in `test/profile-filter.test.ts`. It is the one rule every calendar view applies after recurrence expansion.
- Wall pages and snapshot replies, byte for byte: `test/recorded/`, compared by `test/wall-contract.test.ts`.
- The household database's schema after all migrations, byte for byte, and a database at each past schema version: `test/recorded/databases/`, compared and migrated by `test/schema-version.test.ts`; `test/schema-recordings.test.ts` checks that each recording is what its migration makes of the one before. A table, a column or a stored setting arrives as a migration in `src/household-migrations.ts`, and a merged migration does not change.
- The backup archive format: `src/backup-archive.ts` against the age format's published test vectors (`test/recorded/age-vectors/`), one recorded archive (`test/recorded/archives/fixed-test-key.age`) and by writing and reading back, in `test/backup-archive.test.ts`. It is tested below the handler because a stock tool opening an archive is a property of the bytes. The same folder also holds `seeded-household.sql`, the decrypted contents of a seeded household's archive recorded once before credentials were declared table by table; `test/backups.test.ts` compares a new backup's tables and columns with it, and it is never re-recorded. It also holds `schema-version-2.sqlite3.gz.age`, an archive of the recorded household as a server at schema version 2 wrote it, which `test/restore.test.ts` restores; it is never re-recorded either.
- The command-line entry point: `runCommand` (`src/command.ts`) with arguments, the settings read from the environment and an input stream, in `test/command.test.ts` or in the test file of the feature the command belongs to, such as `test/restore.test.ts` for `restore`. A test-only hook a command needs, such as the interruption of ending an update, is a `CommandOptions` field, so that the test still drives the command through `runCommand`.
- Pure date and time calculations: small table tests below the handler, one row for each case, of a function that takes dates and clock times and reads no clock and no store, where the same case stated through a whole page would be unreadable. Prior art: the event timing module (`src/event-timing.ts`, in `test/event-timing.test.ts`), with its occurrences, clock parts and hour labels in several household timezones and across clock changes, and the arrangement of a date's blocks in the timed region (`src/timed-region.ts`, in `test/timed-region.test.ts`). What a person sees of the same rule is still asserted at request handling.
- What a browser alone proves: Firefox, in `test/browser/`.
- How the source is written (errors recognised by their message text, the system clock read outside its allowlist, the data directory's file names spelled outside their declarations, terms the glossary avoids): `test/source-contract.test.ts`, which reads `src/`. A new allowlist entry there gives a reason worth accepting.

# Deleting a household profile removes its assignments, and another component may refuse the deletion

Deleting a **Household profile** removes it from every **Event**, **Series**, changed **Occurrence** and **Profile filter** it was on, and keeps those events, series and occurrences at the revisions they had. No trace of the profile stays in the calendar. Before it deletes, the profiles module asks every check another component handed it, and any check may refuse with a reason in words. The **Administrator** is shown each reason on the deletion confirmation, which then offers nothing to confirm with. The checks are asked again in the transaction that deletes, so a reason that arose after the confirmation was shown still refuses.

`chores` is the first component expected to hand a check: it refuses the deletion while an unarchived **Chore definition** is assigned to the profile, and keeps the profile's name as text in chore history ([ADR-0007](0007-recurring-chores-have-dated-occurrences.md)). A check is handed in where the household store is opened, beside the profiles. It only reads, and opens no transaction of its own, because it runs inside the deletion's.

## Considered Options

- **A profiles module that knows about chores.** Rejected because the profiles module would then depend on every feature that assigns profiles.
- **Archiving profiles instead of deleting them.** Rejected because someone who has left the household should no longer appear, and an archived profile would have to be left out of every list, form and filter.

## Consequences

A deletion can be refused for a reason the profiles page does not own and cannot resolve itself; the reason has to say what the **Administrator** should do.

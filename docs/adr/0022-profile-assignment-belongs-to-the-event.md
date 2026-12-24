# Profile assignment belongs to the event and to a changed occurrence's replacement

Which **Household profiles** an **Event** is for is stored beside the event, read and written with it, and covered by its revision. It is not a separate record with its own action. A **Series**' profiles are therefore changed only by a series edit, which needs the administrator password as every series edit does ([ADR-0005](0005-wall-display-pairing-and-protected-actions.md)), and a form that changes nothing but the profiles is still a change. A changed **Occurrence** carries its own profiles as part of its complete replacement ([ADR-0014](0014-native-series-calendar-model.md)), and later changes to the series' profiles do not reach it.

This extends [ADR-0012](0012-calendar-dates-recurrence-and-household-profiles.md), whose last paragraph speaks of events: here "event" covers a series and, through its replacement, a changed occurrence. The assignment never leaves OpenSkyframe, and `google-calendar-sync` is expected to store a Google event's assignment the same way, keyed by OpenSkyframe's own identity for the event and never written to Google.

## Considered Options

- **An occurrence that follows its series' profiles unless overridden.** Rejected for the reason ADR-0014 rejected storing only changed fields: a changed occurrence is one complete replacement, so that it stays as the person left it.
- **A separate assign action, with its own address and permission.** Rejected because it would add a second permission rule for something every event form already carries, and an assignment could then change without the event's revision noticing.

## Consequences

Assigning profiles to a series does not reach its changed occurrences, the same known cost as renaming a series. Under a **Profile filter** such an occurrence can be hidden while the rest of its series is shown; its details already say that it differs from the series.

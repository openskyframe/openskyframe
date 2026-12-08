# Native series are events with a recurrence rule, expanded on request

Recurrence expansion for the native calendar is hand-written and uses no calendar library. The server takes no runtime dependencies, and the v0.1 rule set is four simple rules. The event timing module hides the choice, so a library can replace the hand-written expansion when Google sync needs one. Adopting a library now was rejected because it would add the server's first runtime dependency for rules this small.

The recurrence rule is stored as structured fields limited to the v0.1 set: the frequency, the selected weekdays, and an end date or count. There is no interval such as "every 2 weeks". The semantics are a subset of [RFC 5545](https://www.rfc-editor.org/rfc/rfc5545.html#section-3.3.10) except for the spring-forward gap rule (see [ADR-0012](0012-calendar-dates-recurrence-and-household-profiles.md)), so mapping to an RRULE later is mechanical. Storing an RRULE string was rejected because it can express rules that v0.1 does not offer.

Occurrences are computed for the requested period each time and never stored. Storing each occurrence was rejected because it is impossible for a series with no end.

A changed occurrence is shown in the period it now falls in, even when that period lies before the series' first occurrence or after its end. Moving an occurrence is therefore not limited to the series' span. The ordinary case is pushing the last occurrence past the end date. Refusing such a move was rejected because it would block that case.

A series is an event with a recurrence rule, and the event's timing describes the first occurrence. A separate series record that events belong to was rejected: keeping one kind of record means an event keeps its identity when it becomes a series and existing events need no change.

An occurrence is identified by its series and its original start date in the event timezone, or the plain date for an all-day series. Occurrences are not stored, so the identity has to be one that can be computed. This rules out any rule that produces more than one occurrence on a date.

A recurrence exception is a complete replacement of the occurrence: its start, end, title, notes and location. Later series edits do not flow into it, so a changed occurrence stays as the person left it and may move to any date or time. The event type and event timezone remain those of the series. Storing only the changed fields was rejected. The known cost is that renaming a series leaves its changed occurrences with the old title.

A cancelled occurrence is also a recurrence exception, and the series is otherwise untouched. A series whose every occurrence is cancelled is an empty series and is allowed. Deleting a series removes it with all its exceptions and leaves the same permanent record a deleted event leaves.

A series has one revision, which changes with any change to the series or to any of its occurrences. An editor open on one occurrence is therefore out of date once another occurrence of the same series changes. It is handled like any other out-of-date editor: the draft is kept and the current state is shown.

The behavior a household sees is in [calendar dates and recurrence](0012-calendar-dates-recurrence-and-household-profiles.md).

# Calendar dates, recurrence, and household profiles

Display all-day events on their scheduled dates regardless of timezone. An all-day event is a date or date range. Display timed events in the household timezone.

The native editor takes an all-day event as a first day and a last day. The last day is inclusive: it is the last date the event occupies, as a person says it, and it starts out equal to the first day. Only the event timing module turns it into the stored exclusive end and back. An all-day event's length has no limit. In v0.1 an all-day series, and a changed occurrence of one, stay on a single date: an all-day event that repeats with a last day after its first is refused, and the occurrence form has one date. A household that needs one occurrence over several days cancels it and adds a single event.

The native event editor defaults to the household timezone for a new timed event, and the person creating it can choose another timezone. In v0.1, the destination calendar is chosen at creation and stays fixed when editing the event. Moving an existing event between calendars is deferred because it can change ownership and sharing.

A native timed series keeps its clock time in its event timezone. If an occurrence falls in a spring-forward gap, it does not occur. If the clock time happens twice during fall-back, the occurrence is at the first of the two instants. The fall-back rule follows the [iCalendar recurrence and date-time rules](https://www.rfc-editor.org/rfc/rfc5545.html#section-3.3.10). The gap rule is a deliberate difference from them: RFC 5545 reads a clock time that does not exist with the offset before the gap, so the occurrence would happen an hour later, whereas here it does not occur and is not counted. A later mapping to or from provider recurrence must account for that difference.

The remaining edge rules follow RFC 5545. A monthly series on the 29th, 30th or 31st does not occur in a month without that date, and a yearly series on 29 February does not occur in a year that is not a leap year. The date is never moved to a nearby one. A count leaves out occurrences that do not occur at a clock change and includes occurrences that were later cancelled. The end date is inclusive and is evaluated in the event timezone. For an all-day series the end date is a plain date.

A household timezone change leaves a series' clock time alone and moves only where its occurrences are displayed. An all-day series is unaffected. This differs from chores, where a household timezone change applies to future occurrences (see [chore behavior](0007-recurring-chores-have-dated-occurrences.md)).

The v0.1 native editor offers daily, weekly on selected weekdays, monthly on a calendar date, and yearly recurrence. A series can optionally end on a date or after a number of occurrences. Monthly rules based on an ordinal weekday are deferred. In v0.1 an all-day series occupies a single date. An occurrence of a timed series may cross midnight, as a single timed event may.

A series is refused when one occurrence would last as long as, or longer than, the shortest gap its rule can produce: 24 hours for a daily series, the gap between the closest selected weekdays for a weekly one, 28 days for a monthly one and 365 days for a yearly one. The limit is measured against the rule's shortest gap in clock time, so on the date clocks go forward a series that lasts just under that gap can overlap its next occurrence by up to the size of the change. This is accepted. The limit applies to timed series. An all-day series occupies a single date, so its occurrences cannot overlap and a daily all-day series is allowed.

When an administrator edits a series, preserve exceptions that can still be matched to their original occurrences. If any exception would lose that match, show the affected exceptions and require review before saving.

An exception matches when the edited series still has an occurrence on the exception's original date. Changing only the clock time, title, notes, location or end condition keeps every exception whose date survives. Changing the event type leaves changed exceptions unmatched, because their saved times no longer fit. Cancelled exceptions still match by date. The review lists each unmatched exception with its date and what was changed, and removes them all when the administrator confirms. There is no option to keep one as an event of its own.

Removing a series' recurrence rule turns it back into a single event that keeps the first occurrence's timing. Every exception is then unmatched, including one on the first date, and goes through the same review.

A series edit changes every occurrence that has not been changed or cancelled, including past ones. To change only the occurrences from some date on, end the series and create a new one.

Saving an occurrence without changing it stores nothing, and the occurrence keeps following the series. v0.1 has no action that restores a changed or cancelled occurrence to the series. A cancelled date stays empty unless someone adds a single event there.

If a Google Calendar edit would lose recurrence or provider-specific details, leave the event viewable and keep other safe edits available. Block the unsafe operation and direct the person to Google Calendar for that change.

An event may be assigned to zero or more household profiles. OpenSkyframe owns these assignments for both native and Google events. Assigning a profile leaves the Google guest list unchanged.

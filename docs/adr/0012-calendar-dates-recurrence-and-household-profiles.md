# Calendar dates, recurrence, and household profiles

Display all-day events on their scheduled dates regardless of timezone. An all-day event is a date or date range. Display timed events in the household timezone.

The native event editor defaults to the household timezone for a new timed event, and the person creating it can choose another timezone. In v0.1, the destination calendar is chosen at creation and stays fixed when editing the event. Moving an existing event between calendars is deferred because it can change ownership and sharing.

A native timed series keeps its clock time in the timezone of the series. If an occurrence falls in a spring-forward gap, skip it. If the clock time occurs twice during fall-back, use the first occurrence. This follows the [iCalendar recurrence and date-time rules](https://www.rfc-editor.org/rfc/rfc5545.html#section-3.3.10).

The v0.1 native editor offers daily, weekly on selected weekdays, monthly on a calendar date, and yearly recurrence. A series can optionally end on a date or after a number of occurrences. Monthly rules based on an ordinal weekday are deferred.

When an administrator edits a series, preserve exceptions that can still be matched to their original occurrences. If any exception would lose that match, show the affected exceptions and require review before saving.

If a Google Calendar edit would lose recurrence or provider-specific details, leave the event viewable and keep other safe edits available. Block the unsafe operation and direct the person to Google Calendar for that change.

An event may be assigned to zero or more household profiles. OpenSkyframe owns these assignments for both native and Google events. Assigning a profile leaves the Google guest list unchanged.

# OpenSkyframe glossary

OpenSkyframe helps a household coordinate schedules and daily activities on a shared wall display.

## Language

**Household**
The family or group served by one OpenSkyframe installation.

**Household profile**
A named person in the **Household** who can be associated with events or chores. A profile carries no access permissions by itself.

**Wall display**
The shared household interface for viewing the calendar and carrying out permitted everyday actions.

**Display pairing**
An administrator's grant of revocable access to a specific **Wall display**.

**Native calendar**
A calendar owned and maintained by OpenSkyframe.

**All-day event**
An event that occupies one or more whole calendar dates. It has the same dates in every timezone.

**Recurrence exception**
An individual occurrence of a recurring event that has been changed or cancelled while the rest of the series follows its schedule.

**Connected Google account**
The single Google account a **Household** authorizes for calendar access in v0.1.

**Google calendar**
A provider-owned calendar that the **Connected Google account** can access, either through ownership or sharing.

**Calendar visibility**
The level of detail a calendar exposes to an authorized **Wall display**. Public shows full details, busy-only shows time and availability, and hidden omits the calendar's events.

**Wall editing permission**
An administrator's explicit opt-in to editing a calendar from the **Wall display**. Editing also requires public **Calendar visibility** and a writable calendar.

**Disconnected calendar snapshot**
The last authorized view of the calendar available on a **Wall display** that has lost contact with the local server.

**Pending calendar edit**
A change to a **Google calendar** accepted by OpenSkyframe and awaiting synchronization with Google.

**Sync conflict**
A change to a **Google calendar** that overlaps a **Pending calendar edit** to the same event or series and requires an administrator to choose how to proceed.

**Chore definition**
A chore's description, assignment, and schedule.

**Chore occurrence**
An instance of a **Chore definition** due on a specific date in the **Household**'s timezone.

**Shared chore**
A **Chore definition** assigned to the **Household** as a whole, with a single completion for each **Chore occurrence**.

**Skipped occurrence**
An overdue **Chore occurrence** the administrator has marked as no longer needing completion. It remains in chore history.

**Archived chore**
A **Chore definition** that the administrator has retired while retaining its **Chore occurrences** through the date of archival.

**Meal slot**
A place in the **Household** meal plan for breakfast, lunch, dinner, or a snack on a particular date.

**Doorbell overlay**
A temporary camera view on the **Wall display** tied to a doorbell press source that the administrator has mapped to an approved camera.

# OpenSkyframe glossary

OpenSkyframe helps a household coordinate schedules and daily activities on a shared wall display.

## Language

**Household**
The family or group served by one OpenSkyframe installation.

**Household profile**
A named person in the **Household** who can be associated with events or chores. A profile carries no access permissions by itself. When an **Event**, a **Series**, a changed **Occurrence** or a chore is assigned to a profile, OpenSkyframe records that it is for that profile; the record never leaves OpenSkyframe and grants nothing.

**Profile label**
The way a **Household profile** is shown: always its name in text, together with its colour.
_Avoid_: Badge, chip, tag, avatar

**Profile filter**
One **Wall display**'s choice of which **Household profiles**' events its calendar hides.
_Avoid_: Member filter, family filter, view (on its own, for the filter; a month view is a calendar view)

**Wall display**
The shared household interface for viewing the calendar and carrying out permitted everyday actions.

**Administrator**
Whoever holds the **Household**'s one administrator password and may therefore carry out protected actions, such as changing settings or an entire **Series**. A household member using the **Wall display** acts as the administrator only by entering that password.
_Avoid_: Admin, owner

**Setup code**
The one-time code that lets the first **Administrator** claim the **Household**. It is shown on demand to whoever can read the server's own files, and it disappears once used.

**Display pairing**
An **Administrator**'s grant of revocable access to a specific **Wall display**.

**Theme**
The light or the dark rendering of OpenSkyframe's pages: Light or Dark.
_Avoid_: Skin, mode (for a theme), colour scheme (for a theme; it is the browser's own preference)

**Effects: Full/Reduced**
Whether a page's surfaces may be translucent, blurred and moving (Full), or every surface is opaque and nothing is blurred or animated (Reduced, the reduced-effects mode).
_Avoid_: Low-power mode, performance mode, accessibility mode

**Appearance**
A **Wall display**'s **Theme** together with its **Effects: Full/Reduced**, set by the **Administrator** for that display alone.
_Avoid_: Display settings, look (for an appearance), style (for an appearance)

**Screensaver**
The picture a **Wall display** draws over its page once nobody has touched it for a while. It shows the calendar as it is now, and a touch ends it and does nothing else.
_Avoid_: Ambient mode, idle animation

**Falling pieces**
The **Screensaver** that comes with OpenSkyframe: the dates and events of the calendar view on screen come loose, fall into a heap that leaves a large clock in sight, and are dealt back in date order, each to where it was. The calendar keeps the size and the place that it has on the page, and only what is in sight there falls.

**Screensaver plugin**
A **Screensaver** someone else made, one file that a **Wall display** runs in place of **Falling pieces**. It is given the calendar's data and a canvas, and can reach neither the page nor the network nor storage. One that fails is ended, and the **Still calendar** takes its place until the display opens another page.
_Avoid_: Add-on, extension (for a screensaver)

**Still calendar**
The unmoving picture of the calendar view on screen, with the time, that an idle **Wall display** shows in place of a **Screensaver** with **Reduced** effects or in a browser that asks for less motion, and in place of a **Screensaver plugin** that failed. It shifts by a few pixels each minute, and a touch ends it and does nothing else.
_Avoid_: Static screensaver, clock screen

**Dark**
The state in which a **Wall display** nobody has touched for the time its **Idle settings** say, six hours unless the **Administrator** changed it, shows nothing but a plain black page. It ends the **Screensaver** or the **Still calendar**, and a touch brings the calendar back and does nothing else. In its **Night hours** a display goes dark much sooner, and their end brings the calendar back too. Opening a page of the display counts as a touch.
_Avoid_: Sleep (for a dark display), standby (for a dark display)

**Idle settings**
What a **Wall display** does when nobody touches it, a **Screensaver**, **Dark** or both, how many minutes after the last touch each comes, and its **Night hours**. The **Administrator** sets them for that display alone.
_Avoid_: Power settings, sleep settings

**Night hours**
The daily hours, from one clock time to another in the **Household timezone** by the server's clock, in which a **Wall display** nobody touches skips its **Screensaver** and is **Dark** after two minutes, whatever its other **Idle settings** are. A **Screensaver** that runs as they begin goes dark at once, and as they end the calendar is back without a touch. A display has none unless the **Administrator** sets them.
_Avoid_: Quiet hours, sleep schedule, bedtime

**Native calendar**
A calendar owned and maintained by OpenSkyframe.

**Event**
Something scheduled on a calendar, with a start and an end. An event is either a **Timed event** or an **All-day event**, and it is a **Series** when it has a **Recurrence rule**.

**Timed event**
An **Event** that starts and ends at clock times in its **Event timezone**.

**All-day event**
An **Event** that occupies one or more whole calendar dates. It has the same dates in every timezone.

**Occurrence**
One scheduled happening of an **Event**, with one start and one end. For an **Event** that is not part of a **Series**, the occurrence is the **Event** itself. An occurrence that spans several days is still one occurrence, shown on each day it occupies.

**Series**
An **Event** with a **Recurrence rule**, together with its **Recurrence exceptions**. An **Occurrence** that would fall at a clock time that does not exist on its date does not occur.
_Avoid_: Recurring event

**Recurrence rule**
The pattern by which a **Series** repeats (daily, weekly on selected weekdays, monthly on a calendar date, or yearly) and when, if ever, it ends.
_Avoid_: Schedule, which belongs to chores (see **Chore definition**)

**Recurrence exception**
An individual **Occurrence** of a **Series** that has been changed or cancelled while the rest of the **Series** follows its **Recurrence rule**.

**Series review**
The step in which the **Administrator** sees the **Recurrence exceptions** that a change to a **Series** would remove, and confirms the change or goes back.
_Avoid_: Review on its own; confirmation, which belongs to deleting a **Series**

**Refusal period**
The wait after repeated wrong secrets, during which what the secret was asked for is refused without the secret being checked. It covers the **Administrator** password for an edit or deletion of an entire **Series** at a **Wall display**, the administrator password at the sign-in page, the current administrator password for changing it in **Household** administration, the administrator password for deleting an entire shared list at a wall display, and the wall PIN.
_Avoid_: Lockout, because nothing is locked and only that action is refused; rate limit

**Recognized browser**
A browser the **Administrator** has signed in from within the last year, whose wrong passwords at the sign-in page, and for a change of the administrator password, are counted on their own. Being recognized grants no access.
_Avoid_: Trusted device, remembered sign-in, known device

**Event timezone**
The timezone in which a **Timed event**'s clock time was chosen. A **Series** keeps its clock time in this timezone.

**Household timezone**
The timezone of the **Household**, in which **Timed events** are displayed and in which calendar dates such as "today" are decided.

**Connected Google account**
The single Google account a **Household** authorizes for calendar access in v0.1.

**Google calendar**
A provider-owned calendar that the **Connected Google account** can access, either through ownership or sharing.

**Calendar visibility**
The level of detail a calendar exposes to an authorized **Wall display**. Public shows full details, busy-only shows time and availability, and hidden omits the calendar's events.

**Wall editing permission**
An **Administrator**'s explicit opt-in to editing a calendar from the **Wall display**. Editing also requires public **Calendar visibility** and a writable calendar.

**Calendar view**
One of the four ways a **Wall display** shows the calendar: the month view, the week view, the day view or the agenda view.
_Avoid_: Mode (for a calendar view), tab (for a calendar view), screen (for a calendar view)

**View period**
The run of whole dates in the **Household timezone** that a **Calendar view** shows at once.
_Avoid_: Range (for a view period), window (for a view period), page (for a view period)

**Agenda view**
The **Calendar view** that lists **Occurrences** in order under date headings, each date's meals after them when the calendar shows the **Meal overlay**.
_Avoid_: List view (for the agenda view); schedule, which belongs to chores; day agenda, which is the day view

**All-day region**
The part of the week view and the day view, above the **Timed region**, that holds each **All-day event**'s **Occurrences** and each **Timed event** occurrence of 24 hours or longer, and after them, when the calendar shows the **Meal overlay**, each date's meals, which scroll away with the **Timed region**. Its events stay in place above the timed region while they leave it half of the height the two share, and otherwise scroll away with it too. It is part of a **Calendar view**, not a **Region** of the **Layout**.
_Avoid_: Region on its own, which belongs to the **Layout**; all-day row, all-day strip

**Timed region**
The part of the week view and the day view in which each **Timed event** occurrence shorter than 24 hours is a block placed against the hours of the day in the **Household timezone**. It is part of a **Calendar view**, not a **Region** of the **Layout**.
_Avoid_: Region on its own, which belongs to the **Layout**; hour grid, time grid

**Return view**
The **Calendar view** and date a person opened an event page from, to which that page leads back.
_Avoid_: Back link (for a return view), referrer (for a return view), origin (for a return view)

**Disconnected calendar snapshot**
The last authorized view of the calendar available on a **Wall display** that has lost contact with the local server. It includes the **Meal overlay** when the calendar showed it.

**Layout**
The **Household**'s arrangement of the **Wall display**: its regions, their widgets, the **Navigation bar**'s position and calendar-only mode. Every paired **Wall display** shows the one layout, and a **Household** that has stored none is shown the default.
_Avoid_: Dashboard, theme (the design system's), view, which is what the calendar shows

**Calendar-only mode**
The state of the **Layout** in which every **Region** is hidden on every **Wall display** and the arrangement is kept, so that turning it off shows the regions again as they were. Anyone at a paired **Wall display** turns it on or off from the **Navigation bar**, which stays; an **Administrator** can too, from household administration.
_Avoid_: Full screen, focus mode, presentation mode

**Navigation bar**
The one bar, at the top or the bottom of a main screen of the **Wall display**, that leads to the calendar and the other turned-on parts of OpenSkyframe. It ends by saying whether the display may edit the calendar: "Calendar editing permitted" while the **Wall editing permission** is granted on a public, writable calendar, and "Calendar read-only" otherwise. It holds no way into administration.
_Avoid_: Dock, menu, tabs, toolbar (the calendar's own controls)

**Region**
One of the four areas of the **Layout** around the calendar (top, right, bottom, left) that can hold widgets. A region is on or off, has one of three sizes, and is one track of equal units that its widgets are packed into in order. The **All-day region** and the **Timed region** of a **Calendar view** are not regions.
_Avoid_: Rail (but for the name of the "Right rail" layout preset), strip (but for the name of the "Top strip" layout preset), sidebar, panel (which is what a widget or the review of a change is drawn on), zone

**Widget**
A built-in panel in a **Region** that shows one kind of **Household** information, drawn by a widget type registered against the widget contract.
_Avoid_: Tile, card (an event's entry in the calendar), gadget, add-on, plugin (for a widget)

**Widget placement**
One widget in one **Region** of the **Layout**, with its type, its size and its type's options. A placement whose type is not registered is kept and shown as nothing.
_Avoid_: Instance, slot (which belongs to meals)

**Layout preset**
One of three ready-made arrangements of regions and widgets ("Right rail", "Top strip", "Left agenda") that the layout editor can apply to the draft as a starting point. It leaves the **Navigation bar** where it is, and the **Layout** does not remember which preset it came from.
_Avoid_: Template (the stylesheet's grid templates), theme (the design system's), profile (a household member's)

**Shared list**
A named list of items that the **Household** keeps together at the **Wall display**.
_Avoid_: Grocery list or to-do list as kinds; checklist, which FEATURES uses for routines, and those are ordinary chores in v0.1

**List item**
One entry of a **Shared list**, with a text, a place in the list's **Manual order**, and a checked or unchecked state.
_Avoid_: Task, which belongs to chores; entry, which belongs to meals

**Manual order**
The order the **Household** has given the items of a **Shared list**, which checking an item leaves untouched.
_Avoid_: Sort order, priority

**Wall PIN**
The optional number of 4 to 8 digits an **Administrator** sets in household administration that lets a person at a paired **Wall display** save a change to the **Layout** there. It authorizes that one save and opens nothing else; while none is set, the **Layout** is changed only in household administration.
_Avoid_: Passcode, password (which is the **Administrator**'s), lock (nothing is locked: one save is authorized)

**Pending calendar edit**
A change to a **Google calendar** accepted by OpenSkyframe and awaiting synchronization with Google.

**Sync conflict**
A change to a **Google calendar** that overlaps a **Pending calendar edit** to the same **Event** or **Series** and requires an **Administrator** to choose how to proceed.

**Chore definition**
A chore's description, assignment, and schedule.

**Chore occurrence**
An instance of a **Chore definition** due on a specific date in the **Household timezone**.

**Shared chore**
A **Chore definition** assigned to the **Household** as a whole, with a single completion for each **Chore occurrence**.

**Completed occurrence**
A **Chore occurrence** marked as done. It counts toward the date the chore was due, not the day someone did it.

**Overdue occurrence**
A **Chore occurrence** of a past date that is neither a **Completed occurrence** nor a **Skipped occurrence**. It stays overdue until it becomes one of them.

**Skipped occurrence**
A **Chore occurrence** that was overdue when the **Administrator** marked it as no longer needing completion. It remains in chore history.

**Archived chore**
A **Chore definition** that the **Administrator** has retired while retaining its **Chore occurrences** through the date of archival.

**Meal plan**
The **Household**'s **Meal slots** across all dates, viewed and edited one week at a time.
_Avoid_: Menu, meal calendar, schedule (which belongs to chores)

**Meal slot**
A place in the **Household**'s **Meal plan** for breakfast, lunch, dinner, or a snack on a particular date.

**Meal entry**
The one line of text a **Meal slot** holds; a slot without one is empty.
_Avoid_: Meal on its own for the stored text, recipe, dish

**Meal overlay**
The display of **Meal entries** on their dates in a calendar view, turned on or off for the **Household** from the **Wall display**. In the month view, meals that do not fit on their date are counted in its "+N more", before any **Event** is.
_Avoid_: Meal events (meals are not **Events**), meal calendar

**Doorbell overlay**
A temporary camera view on the **Wall display** tied to a doorbell press source that the **Administrator** has mapped to an approved camera.

**Schema version**
The number stored in the household database that says which **Migrations** it has received.
_Avoid_: Database version, data version

**Migration**
One numbered, permanent change that takes the household database from one **Schema version** to the next.
_Avoid_: Upgrade script

**Backup archive**
One encrypted file holding a copy of the **Household**'s data as of one moment.
_Avoid_: Dump, snapshot (which belongs to the **Disconnected calendar snapshot**), export

**Recovery key**
The secret the **Administrator** saves off the server and that alone opens a **Backup archive**.
_Avoid_: Backup password, passphrase, encryption key

**Backup destination**
The directory, on the server or on a mounted drive or share, where **Backup archives** are written.
_Avoid_: Backup location, target

**Scheduled backup**
The **Backup archive** the server writes by itself once for each date in the **Household timezone**.
_Avoid_: Nightly job, automatic backup

**Catch-up backup**
The single **Scheduled backup** the server runs at start when it was off at the scheduled time.
_Avoid_: Missed backup

**Pre-update backup**
The **Backup archive** that must be written successfully before an update changes anything.
_Avoid_: Safety backup

**Rollback copy**
The temporary, access-restricted, unencrypted copy of the household database kept on the server during an update so that the previous version can be put back.
_Avoid_: Backup (it is not a **Backup archive**), snapshot

**Restore**
Replacing an installation's household data with the contents of a **Backup archive**, using the **Recovery key**. The restored **Household** keeps its data, settings and administrator password, and needs each **Wall display** paired and each integration authorized again.
_Avoid_: Import, recover (as a verb for this action)

**Diagnostics report**
The redacted plain text account of an installation (its versions, its backup, update and migration history, and each component's status) that the **Administrator** downloads from administration or prints from the server's shell, and that never holds household content or secrets.
_Avoid_: Debug dump, support bundle, log export

**Write pause**
The period during an update in which the server refuses every change to stored data.
_Avoid_: Maintenance mode, read-only mode, lockout

**Update hold**
What marks an update as unfinished, from when it is prepared until it is completed or rolled back. While it is in place the server is in a **Write pause**, and administration says that an update is unfinished and how to end it.
_Avoid_: Update lock, maintenance flag

**Operational log**
The lines the server and its commands write as they work, one for each start, stop, **Migration**, **Backup run**, **Restore**, reset of the administrator password and update step, for whatever runs the server to collect and keep. Like the **Diagnostics report**, it never holds household content or secrets.
_Avoid_: Debug log, audit log

**Backup run**
One attempt to write a **Backup archive** (a **Scheduled backup**, one the **Administrator** asks for, or a **Pre-update backup**) and its outcome: it succeeded, or it failed for a reason administration shows.
_Avoid_: Backup job, backup task

**Set-aside household database**
The household data that was in place when a **Restore** replaced it, kept on the server under a name dated with the time of that **Restore** until a later **Restore** sets other data aside.
_Avoid_: Old database, previous backup (it is not a **Backup archive**)

**Data directory**
The **Household**'s own folder of stored data: its household database, its update records and its default **Backup destination**.
_Avoid_: Data volume (the container's mount that holds it)

**Data volume**
What a container installation mounts to keep its data across container replacements. The **Data directory** lives inside it.
_Avoid_: Data directory (the folder inside it)

**Installation path**
One of the supported ways to install the **Household**'s server and **Wall display**: a container installation, a **Packaged client** against a separate server, or a container-free installation.
_Avoid_: Deployment mode, flavour

**Packaged client**
The installable Linux program that makes a machine a **Wall display** by opening the pages of a separate server full-screen.
_Avoid_: Native app, wrapper (for the program itself), desktop app

**Kiosk autostart**
The **Packaged client**'s setup option, off until turned on, under which the client starts full-screen by itself when the machine boots. It belongs to the **Packaged client** alone: on a container installation the **Wall display** is any browser, full-screen.
_Avoid_: Auto-launch, kiosk mode

**Release tree**
The one assembled copy of a release's application from which every **Installation path** is built, so that no two paths carry a different application.

**Build identity**
The commit a build was made from, reported beside the version so that two builds of one version can be told apart.

**Notices**
The licences and attributions of everything distributed in an artefact, carried in the notices file at the root of the **Release tree** and shown on the About page.
_Avoid_: Credits

**Update command**
The one command that holds the order of an update's steps and decides, at each step, what happens next, including a **Rollback**.

**Install step**
The four parts an **Installation path** supplies to an update: stopping the server, installing a given version, starting it, and checking its health. The **Update command** asks for them one at a time.

**Update script**
The small script an **Installation path** ships and the **Administrator** runs, which asks the **Update command** for each next part of the **Install step** and performs it with that path's own tools.
_Avoid_: Relay, thin script

**Rollback**
An update undone after a step failed, which leaves the previous version serving the **Household**'s data as it was. "Rolled back" is the state of such an update.

**Install check**
The one check of the core flows that is run from outside against any running installation, and whose passing is what makes every **Installation path** equivalent.
_Avoid_: Smoke test, end-to-end test

**Reference hardware**
The specific machines and touchscreen on which the project verifies its support claims.
_Avoid_: Test rig, target device

**Support matrix**
The published list of the Linux release, runtime, package format and browser that the project has verified, and on which **Reference hardware**.
_Avoid_: Compatibility list

**Release candidate**
A tagged build on which release evidence is gathered and the final walk through the release acceptance checklist is done.
_Avoid_: Beta, pre-release

**Release evidence record**
The per-release document listing every acceptance checklist item, non-functional target and architecture gate with its owning component, its evidence and its result, which the owner signs for one **Release candidate**.
_Avoid_: Sign-off sheet, QA report

**Measurement record**
What one run of the measurement harness wrote: how long taps, switches between calendar views and the client's launch took on one configuration, how far the samples spread, and how they were taken. It judges none of them; the targets are judged on the **Reference hardware**.
_Avoid_: Benchmark result, performance test

**Soak test**
The 72-hour run of repeated blank and wake, restarts and network interruption on the reference wall display, whose log records each interruption and whether the **Wall display** recovered from it without a touch. Its **Soak rehearsal** is the same run compressed to minutes, which CI runs.
_Avoid_: Stress test, burn-in

**Soak rehearsal**
The compressed run of the **Soak test** that CI runs against the Compose path: each kind of interruption CI can cause, once, in a few minutes.
_Avoid_: Mini soak, smoke soak

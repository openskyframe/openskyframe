# OpenSkyframe | Design system and UX direction

**Status:** Working product draft  
**Date:** 2026-12-05  
**Reference:** ERCGWOP 27-inch touchscreen, 1920 x 1080 landscape, Intel NUC.

## 1. Design intent

OpenSkyframe should feel like a premium household appliance: calm, glanceable, touch-friendly, adaptable and visually cohesive. Its central experience is a monthly calendar; the secondary Home Assistant application uses the same component vocabulary. Apple Liquid Glass inspires the functional surfaces, while Skylight inspires family scheduling outcomes. Develop an original visual identity, not a clone of either product.

Confirmed: monthly default; widget regions configurable on all four sides; landscape first, portrait later; no mobile experience initially; calendar, family organization and optional Home in MVP; constrained widget grid with configurable sizes; configurable top or bottom navigation; seven initial widget types; camera and doorbell overlays; read-only disconnected calendar. Other details below are proposed for prototype evaluation.

## 2. Information architecture

| Surface | MVP / later | Purpose |
| --- | --- | --- |
| Calendar | MVP | Default landing; month, week, day, agenda; event creation and details. |
| Layout editor | MVP | Add, remove, arrange and configure widgets without accidental changes. |
| Settings | MVP | Profiles, Google connection, display, theme, access and diagnostics. |
| Tasks, Lists, Meals | MVP | Family management; optional widget representations. |
| Home | MVP | Optional standalone Home Assistant dashboard. |
| Photos, Rewards, AI | Later | Optional features, not permanent navigation clutter. |

Only show enabled modules in normal navigation. Keep administrative settings accessible but protected. Navigation location is configurable (O-19 confirmed). Confirmed locations are top or bottom. At the bottom, the default, it is a floating capsule (section 5); the presentation at the top remains a prototype decision. Display one primary navigation surface at a time.

## 3. Reference screen layout

```text
+--------------------------------------------------------------------------+
| Clock/date    Navigation / status / primary actions                      |
| +----------------------------------------------------------------------+ |
| | Optional TOP widget region                                            | |
| +----------------------------------------------------------------------+ |
| +----------+ +-------------------------------------------+ +-----------+ |
| | LEFT     | | Month/year                                | | RIGHT     | |
| | widgets  | | View   < Today >   + Event                | | widgets   | |
| | optional | | Family member filters                     | | optional  | |
| |          | |       PRIMARY CALENDAR                    | |           | |
| |          | |       MONTH GRID                          | |           | |
| |          | |                                           | |           | |
| +----------+ +-------------------------------------------+ +-----------+ |
| +----------------------------------------------------------------------+ |
| | Optional BOTTOM widget region                                         | |
| +----------------------------------------------------------------------+ |
|          Navigation capsule (floats over the calendar's foot)            |
+--------------------------------------------------------------------------+
```

The diagram is conceptual, not to scale. Regions can be independently enabled. The top and bottom region span the available frame width in this candidate layout; left and right span the center height. The floating navigation may cover part of the calendar, and every event can be scrolled clear of it. On a wall display of 1920 x 1080 or larger at normal text size the month view never scrolls, in any layout an administrator can save, with or without the profile filter and however many events and meals a date has: its weeks share the room between the toolbar, or the profile filter bar, and the floating navigation, with the frame gap above the navigation, whether the month has five weeks or six, so the navigation covers none of it. Where a filter bar of several rows and the words that say what is hidden would leave the weeks less than they need, the bar is one row and the words are one line, cut short with an ellipsis. The profiles' buttons then scroll sideways, by touch, a sideways wheel or keyboard, and fade out at an end that they go on past, or end in a dotted line there in forced colours. "Show everyone" stands beside them, always in sight. Nothing is told by the cut words alone: each hidden profile's button says so, and a screen reader has the words whole. Everywhere else, in the other views and in windows where the month may scroll too, the bar takes the rows it needs. In a smaller window, or with enlarged text, the month may scroll. It must not overlap widget controls. What takes keyboard focus is scrolled clear of it and of the toolbar, or of the header of the lists, the meal plan and the chores; what is taller than the room between them, as an event with a long title can be at 200% text, is shown from its start, and scrolls on to its foot. In a window as wide as the calendar's least width but low for its text size, under 528 px at the default size and 1,056 px at 200%, no region shows, the whole page scrolls, and the navigation bar keeps its place in the page rather than floating. The hours of the week and day views have a least height in every window the frame fills: two of them, between the dates and the navigation bar. Where what is left under the toolbar and the profile filter is less, the view scrolls whole, with the toolbar and the filter: it opens at the toolbar, and its dates stay at the top of the window. That goes by the room itself and not by the window's size, so it counts whatever takes room: rows of profiles, a wrapped toolbar, larger text, a wider font. Without profiles 1024 by 768 at 200% and 600 by 1000 at 200% scroll whole, 1024 by 768 at up to 150% and 768 by 1024 at 200% do not.

### Layout rules (confirmed constrained grid; dimensions proposed)

- Offer all three layout presets from the first prototype: a right widget rail, a top widget strip, and a left day agenda. Each preset uses the same calendar and editing behavior, and in each the panel that shows, adds, edits or deletes an event opens centered on the screen (section 5). Switching presets keeps the current date and data, and rails remain configurable. The final labels and default preset are open for review.
- Open the prototype with a modest right rail of built-in widgets, with the other regions disabled. The prototype allows all four regions to be configured independently.
- Initial 1920 x 1080 design targets: 24 px outer margin, 16 px inter-region gaps, 240-320 px side rails, 100-144 px top/bottom rails. Reserve a minimum central calendar width of 1,120 px and height of 620 px as initial test values. Resolve combined rail sizes against those constraints, rather than forcing every widget to fit simultaneously.
- If a proposed arrangement exceeds capacity, prevent the change or offer removal/collapse/resizing with a clear explanation. Never shrink calendar labels below the tested legibility threshold. Smaller viewport behavior is a separate design task.
- Calendar-only mode hides regions but keeps saved arrangements. Navigation remains available. A future clean presentation mode may additionally hide navigation.
- Each widget declares discrete supported size variants and snaps to the region grid; no free-form pixel positioning. Reflow on navigation relocation; enforce calendar minimums and reject incompatible placements.
- Layout editor provides visible drag handles, explicit add/remove/configure actions, keyboard equivalents, save/cancel and recovery to defaults. No mandatory gesture-only editing.
- Widget choices should prioritize household usefulness; do not duplicate clock or navigation controls unnecessarily.

## 4. Calendar UX

Monthly layout displays seven weekday columns and the correct number of visible weeks (four to six as appropriate; a fixed six-week layout is a prototype option). Clearly distinguish current date, selected date, out-of-month dates and weekends without color alone. Week start, locale, time format and timezone need configuration. Preserve correct all-day/multi-day rendering and visually differentiate time-specific events.

Authorized full-detail event cards show title, time where applicable, member association and a recognizable status when sync is pending or failed. Busy-only cards show availability and time. Hidden events are omitted from the display and its data. A private or confidential Google event is at most busy-only on the wall, including on a full-detail calendar. For overcrowded days, show a readable subset and a labelled overflow control (e.g. +3 more). In the month, each event is one line, at least 48 px tall and all of it the link to its details: the time it starts, or "All day", then its title, cut short with an ellipsis where the date's cell is narrower. Its location, notes, member association and Details disclosure are left to its event view, and the agenda view shows them too. Each date shows as many of its events and then its meals as its week's share of the room holds, whole, and one "+N more" for the rest, which counts events and meals together and is always shown when anything is hidden. On a date with meals that is too full, the text of its events and its meals first shrinks together from 19.125 px to 16.875 px and no further, so that a date never mixes sizes; then each meal's entry is kept to one line, cut short with an ellipsis; then meals are hidden, the last first, and only when none is left events. A date with events alone keeps its text at 19.125 px, since an event's line is 48 px tall at either size. Where the date's cell is wide enough, "+N more" stands beside its number, and otherwise it heads the lines under the number, unless a row of its own would leave no room for one line: then it stands beside the number there too. A week may be lower than a date's usual least height. The spacing round a date's number and lines, 8 px and 4 px, gives way first, down to none, and a focus outline then lies inside its link. Where not even one line fits under a number, a date with anything on it shows its number with "+N more" beside it on one row and no line. Each of these stays a touch area at least 48 px tall, with one exception: in a six-week month with all four regions at their largest, the profile filter on and a profile hidden, the row of the number and "+N more" may be as low as 46 px. "+N more" is named by its words, what it counts and its date: "+3 more: 1 event and 2 meals, Wednesday, June 16". "No events this month" lies inside the grid, at the foot of its last week, or, where that has no room under its numbers or a date shows meals, in the dates outside the month. Tapping the overflow opens that date's day view, which shows everything it counted. Week/day views provide clear all-day and timed regions. Agenda presents a chronological list. The meal overlay is shown or hidden in every view at once, by the same Meals switch in each view's toolbar. A date's meals follow its events: in the month and the agenda under them, and in the week and the day under the all-day events, above the hours. Each meal is its slot's name and its entry, on the calendar's own surface, with neither the fill nor the bar of an event. Meals have no limit. In the month those that do not fit are counted in "+N more", before any event is; in the other views no overflow control counts them. In the week and the day they scroll away with the hours, so that they never take room from the hours for good: meals take none of it once scrolled past, at 200% text too. In those two views the dates always stay in place above the hours. The all-day events stay in place under the dates while they take at most half of the height that they and the hours share, down to the navigation bar; when they would take more, as many of them do in a day, or a few at 200% text, they scroll away with the hours, and the line that parts them from what scrolls stands under the dates. The hours do not move when a change of the window, the text size or the calendar has the all-day events do one instead of the other. A view whose all-day events stay in place opens at its first hour. One whose all-day events scroll away opens with the hours in half of the height and the last of the all-day events above them, and when it shows today further on if that is what brings the current hour into sight. A view that somebody has scrolled keeps its place as the calendar changes; one that nobody has scrolled opens anew. The week draws at most three rows of all-day events and "N more", however little height there is. Keep Today, next/previous and view selector in predictable locations. A calendar view's toolbar is two glass capsules side by side in one row: the view's heading in the first, kept to one line, and the controls in the second (the view selector, Previous, Today and Next, and Add event). Previous and Next are arrows alone, each at least 48 px and named in full ("Previous month"). Where the centre cannot hold the longest month's heading beside the month view's controls, its Meals switch among them, as at a larger text size or between two side regions, the toolbar is two rows, the heading above the controls. Where the controls do not fit one line either, as at 200% text, they take two, broken before Previous. The centre's width and the text size alone decide this, so for a given display setup the toolbar has one height in every view and month, whether the display may edit or not, and the calendar below it never moves. At 1920 x 1080 and the default text size, with the default right rail, it is one row 72 px tall, which shows in full every month's heading of 2027 and, drawn in Liberation Sans with editing permitted, 21 of its 52 weeks' and 3 of its 365 days', or in DejaVu Sans, the widest of the common fonts, 11 and none (`test/browser/navigation-bar.test.ts`). A heading too long for its capsule shows instead a shorter form naming the same dates, never cut off: the months and weekdays short ("Sep 2027", "Sep 26 – Oct 2, 2027", "Wed, Sep 29, 2027"), then, where even that does not fit, the dates in figures ("9/26 – 10/2/27", "9/29/27"). A receipt takes its room beside the shortest form, and while it stands there the figures of a week or an agenda leave out the year ("9/26 – 10/2"), so that both are whole in a font as wide as DejaVu Sans too; without a receipt, and in every other form, the year is there. The page holds every form and the stylesheet shows the longest that fits, by a container query on the heading in its own type size (`src/toolbar-heading.ts`); the heading is named, and the page titled, by its full form whichever is shown. Whether the display may edit ("Calendar editing permitted" or "Calendar read-only") holds for the whole display, so the navigation bar says it, as its last item, rather than the toolbar.

The week always shows its seven dates side by side and never scrolls sideways (#534). As its room grows narrow for the size of its text, it gives way in this order: the short date, "Thu 10"; the weekday over the number, with the hours on two lines, "10" over "AM", and no margin at the grid's sides; a weekday of two letters, "Th"; and then smaller letters in the dates and the hours, of which larger text settings stay larger. An event's name is whole or ends in an ellipsis after at least its first letter; an entry too narrow for that shows an ellipsis alone, and its link still has the whole name. The view selector stands on two rows of two where one row does not hold it.

Proposed editing flow: tap a day or **Add event**, open an editor, choose time/date, members, details, and recurrence, then show local save confirmation and separate sync status. The native calendar is the default destination. The person creating an event can choose another permitted calendar. The destination stays fixed after creation. Show read-only state before editing. Confirm deletion with the calendar and scope. Offer **This occurrence** and **Entire series** with administrator authorization for a series edit or deletion. Preserve work in progress and show when an edit needs review. Protected administration shows conflicting versions and resolution controls. In disconnected mode, show the authorized snapshot, last refresh time and read-only indicator until expiry. Drag-to-reschedule remains deferred pending touch and keyboard testing. See [wall editing](../adr/0002-wall-calendar-editing-permissions.md), [edit review](../adr/0004-administrator-review-for-google-calendar-edits.md), and [snapshot expiry](../adr/0003-disconnected-calendar-snapshot-expiration.md).

## 5. Visual material system

Use glass primarily for floating functional layers, consistent with Apple's guidance about separating navigation and content. Use rounded translucent surfaces, a soft wash of color behind them, and a lens edge to make those layers visibly distinct. The calendar grid uses a stable opaque surface. Widgets use a more strongly blurred frosted material with contrast-preserving fallbacks. With reduced effects, or when reduced transparency or motion is asked for, every surface is opaque, still and unblurred, over the plain background color.

The first calendar prototype review approved this visual direction across all three layout presets. The review of #328 chose its "Floating glass" variant, and this section is the liquid glass standard. The application follows it (#352), with the navigation rule of section 3 and the toolbar of section 4; and in the panels that add, edit and delete an event (#353) and show its details (#420, [ADR-0028](../adr/0028-the-event-panel-is-a-page-served-with-its-calendar-behind-it.md)). Contrast, effects performance, and touch targets still require validation on the reference hardware (O-24, #236). On 2026-12-24 the owner viewed the prototype on the reference NUC in Firefox ESR, in a window smaller than the screen, and judged the look good; no frame rate was measured, and the event panel's blur is still to be confirmed there.

| Material | Usage | Behavior |
| --- | --- | --- |
| Glass | Navigation, toolbar capsules, transient controls, event panels opened over the calendar | Blur and lens edge; adjusts to light/dark; fallback opaque. |
| Frosted | Widget surfaces, popovers, secondary panels | Stronger blur and the same lens edge; text contrast independent of the wash. |
| Solid | Calendar grid, form fields and buttons, dense information, sign-in, pairing and administration | Stable reading surface; crisp typography, quiet dividers. |

**Wash.** Cool blues, sea-green and mist lie behind the wall display's main screens as still CSS gradients, with no lavender or orange and no image: a diagonal base, and a soft field of color at the lower left, at the right behind the widgets, and at the lower right.

| Wash | Light | Dark |
| --- | --- | --- |
| Base, upper left to lower right | #94BBEB, #DCE8F4, #BCE2E2 | #1E4682, #16294C, #1F4250 |
| Lower left | #9FD3C2 | #13544D |
| Right | #86CDD2 | #1A626B |
| Lower right | #98BAD2 | #27507A |

**Translucent surfaces.** Each but the event panel's backdrop is color.surface.calendar at an opacity.

| Surface | Light | Dark | Behind it |
| --- | --- | --- | --- |
| Glass | 66% | 68% | 14 px blur, 180% saturation |
| Frosted | 66% | 68% | 24 px blur, 160% saturation |
| Event panel | 68% | 68% | None of its own: the calendar behind it is blurred already |
| Event panel's backdrop, over the whole screen | rgb(14 44 56) at 20% | rgb(6 10 19) at 46% | 18 px blur |

**Lens edge.** Glass, frosted and the event panel share one edge: a 2 px gradient rim, a highlight inside its top and left, shading inside its foot and right, a 1 px hairline around it and a low shadow.

| Part | Light | Dark |
| --- | --- | --- |
| Rim, upper left to lower right | White; white at 35%; color.accent at 55%; white | White at 75%; white at 12%; color.accent at 30%; white at 60% |
| Inner highlight | White at 95% | White at 34% |
| Inner shading | color.accent at 30% | color.accent at 22% |
| Hairline | color.text.primary at 22% | Black at 55% |

| Component | Material |
| --- | --- |
| Navigation bar; the toolbar's heading and controls | Glass, each a capsule |
| Buttons and links in the toolbar and the navigation bar | Solid fills on the glass |
| Profile filter bar | No surface of its own: solid buttons on the wash, which fade out where one row of them scrolls sideways (section 3) |
| Status pills (receipts, connection messages) | Solid, in their status fill |
| Widgets; popovers | Frosted |
| Adding, editing and deleting an event | Glass panel centered on the screen, with solid fields and buttons, over the blurred, dimmed calendar; its heading and actions stay in view while its fields scroll |
| An event's details | The same panel, opened by a tap on the event; what it says about the event scrolls, and Edit, Delete and Return to calendar stay in view. Edit and Delete lead to their own panels |
| Calendar; lists; the meal plan's days; chores | Solid, under a glass header like the toolbar |
| Sign-in, pairing and administration; the brand pill | Solid, on the plain background color |

Text straight on glass is in color.text.primary, and on frosted also in color.text.secondary. Any other colored text, such as a profile's name or a link, has a solid fill under it. Text straight on an event panel, its heading and its labels, is in color.text.primary. Text reaches 4.5:1 over whatever can pass beneath it, with the blur absent as well, since a browser without graphics acceleration may draw none. While an event panel is open, the calendar behind it is blurred once, as one picture that is drawn again only when the calendar changes; neither the panel nor the surfaces behind its backdrop blur anything a second time, which would be worked out again for each letter typed. With reduced effects its backdrop is the plain background color, and the rim and highlights give way to a solid outline.

Reference: [Apple HIG: Materials](https://developer.apple.com/design/human-interface-guidelines/materials). This is inspiration for original web UI, not a requirement to use Apple platform APIs or assets.

## 6. Proposed design tokens

Values below are starting points for the prototype, not finalized branding. Use semantic roles and test actual rendered combinations rather than relying on nominal hex values for contrast.

| Token | Light | Dark |
| --- | --- | --- |
| color.background | #E7EEF5 | #111827 |
| color.surface.calendar | #FAFCFF | #1C2636 |
| color.text.primary | #172337 | #F0F4FA |
| color.text.secondary | #46576B | #B7C4D5 |
| color.border | #CBD6E2 | #435268 |
| color.accent | #285E9F | #90BDF4 |
| color.success | #23664B | #88D4AA |
| color.warning | #815400 | #F4CB78 |
| color.error | #AA303A | #FFAAA9 |

Every colour is one of these roles or made from them, with three deliberate exceptions. A display that is dark (section 9) is plain black, since it is to give no light. A shadow or a hairline in the dark theme is black at some opacity, since a shadow is darkness, not a colour role, and the primary text colour that shades the light theme is the lightest colour of the dark one. The liquid glass of section 5 has the colours it states: the wash, the event panel's backdrop, and the white of a lens edge, which is light rather than a colour role.

| Token group | Initial values |
| --- | --- |
| Spacing | 4, 8, 12, 16, 24, 32 px |
| Radius | 8 px compact, 12 px today's date in the week view, 16 px card, 24 px panel, 28 px calendar and widgets, 36 px event panel, pill for segmented controls, the toolbar's capsules and the navigation bar |
| Type | Candidate Inter or system sans; sizes as drawn against the 18 px root (below): 18-20.25 px body/event text, 16.875-18 px secondary labels, 27-36 px headings, 49.5 px clock |
| Touch | 48 x 48 CSS px preferred for frequent controls, 46 px high in the one month layout that section 4 names; actual physical size and browser zoom must be checked on reference screen |
| Motion | 120-220 ms feedback/transitions, no continuous decorative motion, the screensaver of an idle wall display excepted (section 9); reduced motion alternative |
| Glass | 14-24 px backdrop blur on limited surfaces, lens edge, low elevation, as section 5 gives them; blur speed on the reference hardware is not yet measured (section 5; O-24, #236) |
| Layering | Wash < content < floating controls < popovers < event panel's backdrop < event panel < critical alert |

Type sizes are given in rem and stated here as drawn. The stylesheet sets the root element's font to the body token, 1.125 rem of the browser's 16 px default, so the root is 18 px, and on every other element 1 rem is 18 px: each token is drawn at its rem value times 18 px. Text that sets no size of its own, such as a paragraph, takes the root's 18 px. At 200% text size the root is 36 px and every size doubles. A fast test checks this table against `src/design-tokens.ts` and pins the root at 18 px.

| Type token | rem | Drawn | Used for |
| --- | --- | --- | --- |
| type.secondary | 0.9375 rem | 16.875 px | An event's time, the events and meals of a month's date with meals that is too full (section 4), its Details disclosure, help text, the weekdays of a series |
| type.label | 1 rem | 18 px | Field labels, legends, weekday headings, the brand mark, the navigation bar's links, its calendar-only switch and its calendar editing state, the "Connection lost" header's connection lines, receipts, an event's calendar and details text |
| type.event | 1.0625 rem | 19.125 px | An event's and a meal's entry in the month |
| type.body | 1.125 rem | 20.25 px | Fields, checkboxes, buttons and links drawn as controls (the navigation bar's are type.label), a recovery key |
| type.heading | 1.5 rem | 27 px | A section heading on a sheet, an event's time on its details page |
| type.numeral | 1.75 rem | 31.5 px | A day's number |
| type.title | 2 rem | 36 px | A sheet's heading |
| type.display | 2.75 rem | 49.5 px | The month's name and the pairing code: the clock size |

Support family colors using a distinct accessible palette with text, avatar/initials or labels as redundant identifiers. Do not use semantic warning colors to imply a family member is in error. Color palette, typeface, icon set and logo remain unapproved. The wash of section 5 is the approved background; wallpaper customization remains a candidate.

## 7. Widget contract (UX level)

Every widget should declare a stable type, display title, supported region/orientation, minimum dimensions, supported size variants, configurable options, data freshness, and required capabilities. A compact widget can open a larger detail surface where relevant. The technical API is deferred to architecture.

| Confirmed initial widget | Compact information | Interaction |
| --- | --- | --- |
| Up next | Event title, time, member | Open event detail. |
| Today agenda | Next few household events | Open day view. |
| Clock/date | Time and date | Return to Today if enabled. |
| Home state (MVP) | Allowlisted entity status | Open Home; stale/disconnected status explicit. |
| Chores (MVP) | Assigned tasks and completion progress | Open task list or complete authorized task. |
| Lists (MVP) | Selected list and unchecked count | Open list; quick check-off if authorized. |
| Meals (MVP) | Next meal or today plan | Open weekly meal plan. |

Sync health is application chrome/settings, not an eighth MVP widget. Weather, timers and announcements are deferred. Widgets have loading, empty, ready, stale, disconnected, permission-denied and error states. Missing data must not cause blank panels or obstruct the calendar. Built-in widgets first; community extension UX later.

## 8. Family organization and Home Assistant (MVP)

### Family organization

Use the same materials and navigation as the calendar. All native flows remain usable when the WAN is disconnected and the local server is reachable. Tasks show member filters and distinguish due, overdue, skipped, and completed occurrences without relying on color alone. The wall can complete or undo a chore. An administrator manages definitions and can mark an overdue occurrence skipped. Shared lists keep checked items in a separate section and restore manual order on uncheck. Deleting an entire list requires administrator sign-in. The weekly meal plan uses editable text slots and has a wall toggle for its local calendar overlay. Password and PIN prompts have accessible, masked entry and clear failure feedback. See [chore behavior](../adr/0007-recurring-chores-have-dated-occurrences.md) and [family wall access](../adr/0008-wall-access-to-household-organization.md).

### Home Assistant

Dedicated Home navigation uses the same material, typography, color and controls. Organize by overview/favorites and room; support only configured entities. Cards communicate state before action; climate and lighting controls need accessible labels, consistent units and visible feedback. A device with uncertain or stale state must not look safely off or secure.

Provide an allowlisted camera gallery and an opt-in overlay from an administrator-mapped doorbell press. Use a tappable notice during editing and on protected screens. A sleeping or disconnected display does not open a feed, and missed rings do not replay on reconnect. Two feeds can appear side by side with independent dismiss controls and timeouts. The default is 30 seconds per feed. The remaining feed expands when one closes. A third ring offers a notice to replace a feed. Camera feeds are silent in v0.1: they show pictures only and offer no mute control. Show a brief camera-unavailable notice if the stream fails. Validate the mapping, playback and two-feed layout in the prototype and integration tests. Sensitive home actions remain server-authorized. See [doorbell overlays](../adr/0010-doorbell-overlays-preserve-work-in-progress.md).

## 9. Touch, accessibility and ambient behavior

Support touch, mouse and keyboard; never rely solely on hover or swipe. Provide focus visibility, accessible names, logical focus order, escape/dismiss behavior, labeled controls, contrast and reduced motion/transparency. Aim for WCAG 2.2 AA where applicable; preferred touch targets exceed the minimum. Check actual physical reach and glanceability at the installed height. Provide an on-screen text-entry path, whether via OS keyboard or in-app solution (O-21).

An event's day and time are set in the form by a control of its own, by taps alone, as the browser's fields for them cannot be set by touch on the kiosk (#570). The day stands between the previous and the next one and opens a month; the hour and the minutes each stand between minus and plus, which go on while they are held. The end is one of seven lengths, or a day and a time of its own. The day, the time and the signs beside them have the title's size, and every choice, such as AM, a length or a day of the month, a button's.

Light/dark theme and a reduced-effects mode are proposed MVP. Wallpaper customization and auto theme switching are candidates. Idle return to calendar, dimming, sleep/wake schedules and photo ambient mode require separate configuration; avoid waking users by bright nighttime transitions. Preserve unsaved work when idle. Physical display wake behavior is unverified.

The screensaver of an idle wall display ([ADR-0025](../adr/0025-the-screensaver-runs-on-the-wall-page.md)) is the one exception to section 6's "no continuous decorative motion". It starts only when nobody has touched the display for 10 minutes, or the time that the administrator set for that display, and a touch ends it at once and does nothing else. In a display's night hours it does not run: the display is dark after two minutes, and the calendar is back without a touch as they end. If the calendar changed meanwhile, the touch shows it as it is now, never as it was and never a blank screen: for the moment until its page has loaded it can only be read, and the calendar and its heading do not move as the page takes its place, unless an administrator has changed the bars around them. In Falling pieces the calendar keeps the page's own size and place, from the first frame to the last: only what is in sight on the page comes loose, in a week or a day the hours as they are scrolled, and each piece is dealt back to where it was (#516). No part of the screen flashes more than twice in any second.

With reduced effects, or in a browser that asks for less motion, no screensaver ever starts. A still calendar takes its place at the same time and ends in the same way. It also takes the place of a screensaver plugin that fails or hangs, until the display opens another page ([ADR-0029](../adr/0029-screensaver-plugins-run-behind-a-trusted-prelude-in-a-worker-in-a-sandboxed-frame.md)). It shows the calendar view over the whole screen in the display's theme, with the time large above it and the date. A week and a day have all their hours, and an agenda the dates that are in sight on its page, each made smaller where the screen is too low. In a month, its events are the lines that the month view draws, at the page's text size, with "+N more" for the rest; only on a screen too low to give every date a line is the text smaller. It stands on the wash of section 5, with its heading on a capsule of glass, both opaque and still. Nothing in it moves, fades or flashes. As each household minute begins it is drawn again with the new time, up to 6 px from where it was and never more than 8 px across or down from its middle place, so that no line stays in one place on the panel. When the effects are changed meanwhile, the one picture takes the place of the other in one step, and the page does not show between them.

When the server is lost, the picture goes on with the calendar it has, and "Connection lost" stands over it at the bottom right, 24 px from the edges: text in the primary colour on an opaque calendar surface with an outline, at least 4.5:1 in both themes, and no glass. It is a few px from where it was in each new minute, never more than 8 px from its middle place. It goes when the server answers. A touch then shows the disconnected calendar, which has the same idle rules. When the saved calendar's 24 hours end, so does the picture, and the connection-loss screen shows.

Six hours after the last touch, or after the time that the administrator set for that display, with or without a screensaver or a still calendar, the wall display goes dark: the whole window is plain black, with no scroll bar, focus outline or pointer. A touch brings the page back as it was left and does nothing else. A display that starts, or a page that somebody opens, always shows the calendar first, at night too: that counts as a touch. In an ordinary browser the screen itself stays powered, which household administration says beside the setting. The administrator can also choose the screensaver alone or dark alone. A changed setting takes effect at the display's next check, without a touch.

## 10. Prototype review and acceptance

Create an original interactive mock-data prototype before choosing production UI libraries. Start with month-view density, widget rail sizing, and event editing at 1920 × 1080. Use the actual touchscreen later to verify reach, text entry, and wake. Measure clipping, contrast and response time in the prototype.

Expand the review to view switching, family filters, privacy, read-only and sync states, all four rails, all seven widget types, calendar-only mode, top/bottom navigation, keyboard navigation and light/dark/reduced effects. Include family workflows, Home dashboard states, camera playback and overlays, recurrence scope, protected conflict review, disconnection and protected-action feedback. Browser and native Linux clients share the same interaction model. Test server-filtered visibility consistently in calendar views and widgets.

| ID | Remaining decision | Suggested starting direction |
| --- | --- | --- |
| O-08b | Widget sizing, per-region behavior and defaults | Right rail by default; discrete configurable sizes; constrained layout editor; seven types confirmed |
| O-19b | Presentation of top navigation | Top/bottom confirmed; floating bottom capsule is the default; prototype the top alternative |
| O-20 | Event detail and editor presentation | The panels that show, add, edit and delete an event open centered over the calendar (section 5). Refine the shared fields, labels, and keyboard behavior. The native default destination and recurrence scope are confirmed. |
| O-21 | Text entry and idle behavior | Prototype OS keyboard vs in-app input; configurable idle return/sleep |
| O-22 | Branding and visual identity | Original logo, restrained blue-neutral palette; font/icon licenses to review |
| O-23 | Calendar density, locale and first-day convention | Locale-aware, configurable week start and time format; test 5/6-week layouts |
| O-24 | Accessibility and effects performance | Approve contrast, touch target, blur speed (#236) and reduced-effects targets after hardware test |

See [PRD.md](PRD.md) for functional and nonfunctional requirements, [FEATURES.md](FEATURES.md) for feature IDs and prioritization, [VISION.md](VISION.md) for product direction.

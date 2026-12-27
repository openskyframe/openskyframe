# Accessibility record: WCAG 2.2 A and AA

The evidence the release gate reads for N-05 (WCAG 2.2 AA): each success criterion at levels A and AA, whether it applies and why, how it is checked, and the result. Spec #80 asked for it (ticket #126). `release-validation` (#91) reads it for the v1.0 accessibility gate.

A change that adds a page or state adds it to the walk's list (CODING_STANDARDS.md, "Touch targets"), which also puts it in the audit's list. A change that affects a criterion that no tool can judge updates that criterion's line here.

`test/browser/page-coverage.test.ts` checks that the lists are complete (#255). It finds the pages the application serves from the application itself. It follows every link and form of every page, as an unclaimed installation, a browser that is neither signed in nor paired, the administrator and a paired wall display meet them. Then it fails, naming the page and where it was found, on any page that the walk does not open and that has no reason in `unwalkedPages` (`test/browser/touch-target-walk.ts`). It makes the same check for the audit's list, which is the walk's pages and those in `auditedBeyondTheWalk` (`test/browser/accessibility-audit.ts`). A page is named by the path of its address, which each walk entry states and the walk asserts on arrival. A page that only the answer to a form leads to, such as the recovery key's confirmation, is found only when it is also linked or posted to from a page the crawl reads.

## What is checked, and how

**Pages.** Every page and state in the `entries` list of `test/browser/touch-target-walk.ts`. These are the administration pages (claim, sign-in, Household administration in each of its states, backups set-up and the recovery-key pages, diagnostics, the About page as administration shows it), the wall display's pages (the month view, the add, edit, occurrence and series forms, the details, deletion and review pages, a missing event, the About page as a paired wall display shows it), the disconnected calendar page in each of its states, and the pages of an unpaired browser (display access required, connect, pairing code). The walk also opens the refusals in the page shell that a form has of its own: "Invalid wall display", "Calendar-only mode not changed", "Invalid move", "Profile not found", "Profile filter unchanged" while an update pauses writes, "List no longer available" and "Item no longer available", and a list's page with a refused item and with the alert that another wall display changed the list (#379). A refusal page, "Page unavailable", is checked in `test/browser/accessibility-audit.test.ts` for the refusals the walk does not open: those that every form has. The edit form showing the current event beside the draft is checked in `test/browser/review-changed-event.test.ts`.

**Appearances.** Each entry is checked in the light theme (`touch-targets.test.ts`, `touch-targets-continued.test.ts` and `touch-targets-last.test.ts`, groups `light-walk`, `light-walk-continued` and `light-walk-last`, a third of the walk each) and in the dark theme (`touch-targets-dark.test.ts`, `touch-targets-dark-continued.test.ts` and `touch-targets-dark-last.test.ts`, groups `dark-walk`, `dark-walk-continued` and `dark-walk-last`), each with full effects and again in reduced-effects mode.

**The automated audit.** The audit uses [axe-core](https://github.com/dequelabs/axe-core) 4.14.1 (MPL-2.0), a development tool only, recorded with its licence in the README. `test/browser/accessibility-audit.ts` evaluates the engine in each page from `node_modules`, so the server never serves it. The audit runs every rule tagged `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22a` and `wcag22aa`, and fails on any violation. Sometimes the engine cannot decide and leaves a result for review. Each such rule must be named in `reviewedElsewhere` with the check that decides it, or the audit fails. Today the only one is `color-contrast`, over the glass and frosted surfaces and the wash of the wall display's main screens, select fields drawn with an arrow image, and the "Repeats" mark. `measureContrast` (`test/browser/rendered-contrast.ts`) decides it on every entry, in every appearance. It measures each text and boundary as Firefox drew it, over the lightest and the darkest backdrop each translucent material declares, and over each colour of the wash.

**The hand-written checks** run on every entry beside the audit:

- touch size of 48 px;
- text sizes as drawn: at least 24 px for headings, 16 px for body text and what a control says, and 14 px for any text, floors under the sizes DESIGN.md §6 states against the 18 px root (secondary text 16.875 px, body text 18 px, a control 20.25 px, headings 27-36 px);
- no sideways scrolling at 1920 x 1080, and reflow at 320 CSS px;
- rendered contrast of text and boundaries;
- boundaries and focus outlines with forced colours;
- motion only on controls, and none in reduced-effects mode;
- the error leading to its field;
- title, heading, landmarks, labels, legends, messages and password fields (`assertPageStructure`);
- a distinct name for each control (`assertControlsAreNamed`);
- Tab reaching every control in reading order with a whole 3 px focus outline that nothing covers (`assertKeyboardReachesEveryControl`).

Other tests check doubled text size (`doubled-text.test.ts`), a keyboard-only journey (`keyboard-only.test.ts`) and cues besides colour in the dark theme (`dark-theme.test.ts`). The fast test of the design tokens computes the contrast of every declared pairing in both themes.

**Results in this record.** *Passes (automated)* means a test asserts the criterion on every page in the list, in every appearance. *Passes (reasoned)* means the criterion was judged from the code and pages, and a person may confirm it. *Open: person* means a person must check it; the steps are under "Manual checks". *Open: owner* means a finding waits for a decision, listed under "Findings". *Filed* means the owner decided a finding is to be fixed, and names the issue that fixes it. No line here says a person checked something until a person has done so and written the date and result here.

## Criteria

| Criterion | Level | Applies | How it is checked | Result |
| --- | --- | --- | --- | --- |
| 1.1.1 Non-text content | A | Yes: the "Repeats" mark is the only non-text content. | Audit (`image-alt`, `role-img-alt`, `svg-img-alt`); the mark is `role="img"` with a name. | Passes (automated) |
| 1.2.1 Audio-only and video-only (prerecorded) | A | No: no audio or video. | None | Not applicable |
| 1.2.2 Captions (prerecorded) | A | No: no media. | None | Not applicable |
| 1.2.3 Audio description or media alternative | A | No: no media. | None | Not applicable |
| 1.2.4 Captions (live) | AA | No: no media. | None | Not applicable |
| 1.2.5 Audio description (prerecorded) | AA | No: no media. | None | Not applicable |
| 1.3.1 Info and relationships | A | Yes | Audit (lists, tables, headers, labels, ARIA); `assertPageStructure` (labels, legends, landmarks, message roles); screen reader pass (manual check M1) | Passes (automated); Open: person (M1) |
| 1.3.2 Meaningful sequence | A | Yes | `assertKeyboardReachesEveryControl` (focus order matches reading order); screen reader pass (M1) | Passes (automated); Open: person (M1) |
| 1.3.3 Sensory characteristics | A | Yes: instructions. | The copy in `src/` names no shape, colour or position alone. "Type it back below" has a labelled field beside it. | Passes (reasoned) |
| 1.3.4 Orientation | AA | Yes | No page locks orientation (no `screen.orientation.lock`, no orientation media query). The wall display is installed in landscape, which is a choice of the installation, not of the content. | Passes (reasoned) |
| 1.3.5 Identify input purpose | AA | Yes: password and server address. | `assertPageStructure` asserts `autocomplete="current-password"` or `new-password`; the server address has `autocomplete="url"`. No page asks for the user's personal data. | Passes (automated) |
| 1.4.1 Use of colour | A | Yes | `dark-theme.test.ts` (today, outside dates, weekends, messages told apart by more than colour); M2 | Passes (automated) for the cues tested; Open: person (M2) |
| 1.4.2 Audio control | A | No: no audio. | None | Not applicable |
| 1.4.3 Contrast (minimum) | AA | Yes | Audit `color-contrast`; `measureContrast` over translucent materials; the token pairing test | Passes (automated) |
| 1.4.4 Resize text | AA | Yes | `doubled-text.test.ts` (month view and event form at 200% text, nothing clipped) | Passes (automated) on those pages; Open: person (M7) for the others |
| 1.4.5 Images of text | AA | No: no images of text. | Audit; no image elements | Not applicable |
| 1.4.10 Reflow | AA | Yes for administration pages, which must reflow. No for pages shown only on the wall display, which is designed for one fixed 1920 x 1080 screen: the owner's decision on F4. | Walk at 320 x 256 CSS px: nothing but a data table may scroll sideways, except on the wall-only screens in `wallOnlyReflowExemptions`. | Passes (automated) on administration, form and pairing pages; Not applicable to the month view toolbar, the "Connection lost" header and the other calendar views, live and disconnected (F4, decided) |
| 1.4.11 Non-text contrast | AA | Yes: field and control boundaries, focus outlines, today. | `measureContrast` (boundaries); forced-colours boundaries and outlines; token pairing test (focus colour) | Passes (automated) |
| 1.4.12 Text spacing | AA | Yes | Manual (M7) | Open: person |
| 1.4.13 Content on hover or focus | AA | No: no tooltip, popover or `title` appears on hover or focus. Disclosures open on a press. | Source search | Not applicable |
| 2.1.1 Keyboard | A | Yes | `assertKeyboardReachesEveryControl`; `keyboard-only.test.ts` (claim, sign in, pair, add, edit, delete a series without a pointer) | Passes (automated) |
| 2.1.2 No keyboard trap | A | Yes | `assertKeyboardReachesEveryControl` reaches every control in turn; native controls only | Passes (automated) |
| 2.1.4 Character key shortcuts | A | No: no key shortcuts. There is no key handler in `src/`. | Source search | Not applicable |
| 2.2.1 Timing adjustable | A | Yes: the pairing code (5 minutes), the refusal period after wrong passwords and the 8-hour administrator session. | Manual (M5) | Filed: #310 (F5), #311 (F6) |
| 2.2.2 Pause, stop, hide | A | Yes: the month view updates itself from the server. | Nothing moves or blinks; motion only answers a press, for 120 to 220 ms. A change is shown only when the calendar changes, and it is the page's main content, not content beside it. | Passes (reasoned); Open: person (M5) to confirm |
| 2.3.1 Three flashes or below | A | Yes | Nothing flashes; only transitions under 220 ms on a press (walk, motion check) | Passes (automated) |
| 2.4.1 Bypass blocks | A | Yes | Each page has one main landmark (`assertPageStructure`, ARIA11); the repeated content before it is the brand or the month toolbar. | Passes (automated) |
| 2.4.2 Page titled | A | Yes | `assertPageStructure` (a title naming the page); audit `document-title` | Passes (automated) |
| 2.4.3 Focus order | A | Yes | `assertKeyboardReachesEveryControl` (Tab order matches reading order); M3 | Passes (automated); Open: person (M3) |
| 2.4.4 Link purpose (in context) | A | Yes | Audit `link-name`; `assertControlsAreNamed` (each link named apart) | Passes (automated) |
| 2.4.5 Multiple ways | AA | Yes, for the few pages that are not steps of a process. | Household administration links every administration page; the month view links each event and month. | Passes (reasoned) |
| 2.4.6 Headings and labels | AA | Yes | `assertPageStructure` (one main heading, labels); M6 for whether they describe | Passes (automated); Open: person (M6) |
| 2.4.7 Focus visible | AA | Yes | `assertKeyboardReachesEveryControl` (a whole outline of 3 px or more), in each appearance and with forced colours | Passes (automated) |
| 2.4.11 Focus not obscured (minimum) | AA | Yes: the glass toolbar or header and the navigation bar, which float over what a main screen scrolls, and the wall display's on-screen keyboard, which shrinks the page to the space above it. | `assertKeyboardReachesEveryControl` fails a focused control that anything covers; `floating-bars.test.ts` fails a control or an event of any calendar view, or a control of the lists, a list, the meal plan or the chores, that Tab, Shift+Tab or scrolling leaves under either bar, at 100% and 200% text, but for the foot of one taller than the room between them, whose start must show; `test/browser/on-screen-keyboard.test.ts` fails a focused field of a wall form that the shrunken page leaves out of view | Passes (automated) |
| 2.5.1 Pointer gestures | A | No: no path-based or multipoint gesture. | Source search | Not applicable |
| 2.5.2 Pointer cancellation | A | Yes | Native links, buttons and disclosures act on release; no `pointerdown` or `mousedown` handler. | Passes (reasoned) |
| 2.5.3 Label in name | A | Yes | `assertControlsAreNamed` and the audit's `label-content-name-mismatch`. An event's name starts with its visible title; a disclosure's name ends with its visible "Details"; a layout editor button's name starts with its text (F9); a week view's date link is named by the full date it shows, with its year, where its column has room for it; in a narrow column (least size, large text) it shows the short form (F12, partial); a calendar view's heading is named by its full date, which it shows where its capsule has room, as every month's does at 1920 x 1080 at the default text size, and otherwise it shows a shorter form of the same dates (F14, partial); Previous and Next are arrows without visible text, each named in full. | Passes (reasoned) at the reference size; partial in narrow week columns (F12) and in a calendar heading's shorter forms (F14), the owner's choice, checked again with the liquid glass look (#352); M1 confirms what is heard |
| 2.5.4 Motion actuation | A | No: nothing responds to device motion. | Source search | Not applicable |
| 2.5.7 Dragging movements | AA | No: nothing is dragged. | Source search | Not applicable |
| 2.5.8 Target size (minimum) | AA | Yes | Walk: every control 48 x 48 px or more; audit `target-size` | Passes (automated) |
| 3.1.1 Language of page | A | Yes | Audit `html-has-lang`, `html-lang-valid` | Passes (automated) |
| 3.1.2 Language of parts | AA | No: all copy is in English; household text is the household's own. | None | Not applicable |
| 3.2.1 On focus | A | Yes | No focus handler changes context; Tab through every control on every entry stays on the page. | Passes (automated) |
| 3.2.2 On input | A | Yes | Event type, Repeats and Ends show or hide fields on the same form and change no context; nothing submits on change. | Passes (reasoned) |
| 3.2.3 Consistent navigation | AA | Yes | One page shell for every page; M6 | Passes (reasoned); Open: person (M6) |
| 3.2.4 Consistent identification | AA | Yes | M6 (consistent names) | Open: person (M6) |
| 3.2.6 Consistent help | A | No: no page offers a help mechanism. | None | Not applicable |
| 3.3.1 Error identification | A | Yes | `assertErrorLeadsToItsField` (the error is an alert and describes the field in error, which has focus) on every entry with an error | Passes (automated) |
| 3.3.2 Labels or instructions | A | Yes | `assertPageStructure`; audit `label` | Passes (automated) |
| 3.3.3 Error suggestion | AA | Yes | Each error says what to do (for example "Type it again from where you saved it"); M6 reads them | Passes (reasoned); Open: person (M6) |
| 3.3.4 Error prevention (legal, financial, data) | AA | Yes, for deleting household data. | Deleting an event, an occurrence or a series asks on a confirmation page; a series edit that removes occurrences is reviewed first. | Passes (automated: the walk opens each confirmation) |
| 3.3.7 Redundant entry | A | Yes: the series form and its review. | Cancel on the review keeps the draft (walk entry "series form after the review's Cancel"); the password is asked again, which the criterion allows for security. | Passes (automated) |
| 3.3.8 Accessible authentication (minimum) | AA | Yes: the administrator password, the setup code and the pairing code. | `assertPageStructure` (password fields open to a password manager and to paste); M4 | Passes (automated) for the password; Filed: #312 (F7) for the pairing code |
| 4.1.2 Name, role, value | A | Yes | Audit (ARIA rules, `button-name`, `link-name`, `label`); `assertControlsAreNamed` | Passes (automated) |
| 4.1.3 Status messages | AA | Yes | `assertPageStructure` (each message has the alert or status role); M1 hears them | Passes (automated); Open: person (M1) |

4.1.1 Parsing is obsolete in WCAG 2.2 and is not listed.

## Manual checks

No manual check has been done yet. A person writes the date, the browser, the assistive technology and the result under each check when it is done.

**M1. Reading order and announcements with a screen reader.** Use Orca with Firefox on Linux, or NVDA with Firefox. Check the month view of a month with a timed event, an all-day event and a series, at 1920 x 1080. Then check the add form, and the edit form of an event with an error (end before start).

- On the month view, read from the top. The order should be: title, month heading, the calendar's navigation, the days in order, then the regions and the navigation bar, which ends with "Calendar editing permitted" or "Calendar read-only" (the bar comes before the month heading when it is at the top). Each event should be heard by its title, its day and its start, and a series should say it repeats. Each "Details" disclosure should say which event it is for and whether it is expanded.
- After Save event, the status "Event saved." should be announced without moving focus.
- On the form, each field should be heard with its label and its help. The error should be announced when the page opens, and focus should be on the field in error.
- Unplug the server and wait for "Disconnected · Calendar read-only". The status should be announced.

Result: open.

**M2. Use of colour.** View the month view and Household administration in light, in dark and in reduced-effects mode, in greyscale (for example with GNOME's colour filters, or a screenshot desaturated). Check that today, a date outside the month, a weekend, a timed and an all-day event, the receipt, warning and error messages, and a disabled or read-only field can each be told apart. Result: open.

**M3. Focus order.** With the keyboard alone, Tab through Household administration, the add form with Repeats set to Weekly and Ends set to "On a date", and the series form. Check that the order follows the meaning, not only the layout, and that focus never jumps to a hidden field. Result: open.

**M4. Authentication without a memory test.** Check each of these:

- Sign in with a password manager (Firefox's own) filling the password, then again by pasting it.
- Claim an installation by pasting the setup code from the server's output.
- Pair a wall display: note whether the code on the wall can be entered without transcribing it by hand. See finding F7.

Result: open.

**M5. Timing.** On a wall display, open the pairing code page and wait past 5 minutes without approving. Note:

- what the page says before and after the code expires;
- whether a new code can be had with one action;
- how much time is left to act.

Then on a wall display, enter a wrong administrator password five times on the series form. Check that the refusal says how many minutes to wait, and that the draft is kept. Then sign in to Household administration, and note what happens to an open form when the 8-hour session ends. See findings F5 and F6. Also confirm that the month view changing on its own when another display saves is not distracting at the wall (2.2.2). Result: open.

**M6. Consistent names, headings and errors.** Read every page in the walk's list once. Check that each action keeps one name through a flow (Add event, Save event, Edit entire series, Delete this occurrence, and the rest), that headings and labels describe their purpose, that the same control has the same name on every page, and that each error says what happened and what to do. Result: open.

**M7. Text spacing and larger text.** In Firefox, apply the WCAG text-spacing styles with a bookmarklet or a user stylesheet:

- line height 1.5;
- spacing after a paragraph 2 em;
- letter spacing 0.12 em;
- word spacing 0.16 em.

On every page in the walk's list, check that no text is cut off or overlaps. Then set the text size to 200% (Settings, Zoom text only) on the administration pages, which `doubled-text.test.ts` does not cover. Result: open.

**M8. Reference hardware (O-24).** On the wall display's touchscreen at its installed height, check:

- the reach of each control;
- the contrast of each theme in daylight and at night;
- glanceability from across the room;
- the effects' performance with full effects.

The kiosk browser cannot set accessibility preferences, so check that reduced-effects mode chosen in Household administration takes effect. This belongs to `packaging` (#90) and the owner's sign-off. Result: open.

## Findings

| Finding | Criterion | State |
| --- | --- | --- |
| F1. The recovery-key confirmation and check pages showed an error about the key typed without marking the field: it was not invalid, not described by the error and had no focus. | 3.3.1, 4.1.2 | Fixed in #126: the field is marked as other forms do (`fieldErrorAttributes`). |
| F2. The date and time fields of the event forms kept their own width and ran off a 320 px window. | 1.4.10 | Fixed in #126: fields may shrink (`min-width: 0`). |
| F3. Recovery-key fingerprints on the backup pages had no place to wrap, and with wider fonts (DejaVu) the sheet kept the width of its widest action link, so both ran off a 320 px window. | 1.4.10 | Fixed in #126: a code wraps anywhere on a sheet, and the sheet may be narrower than its widest action (`min-width: 0`). |
| F4. At 320 CSS px the month view's toolbar (month heading, Previous month, Today, Next month, Add event) keeps one row, and the "Connection lost" heading does not fit, so those pages scroll sideways. The calendar table itself is exempt as a data table. | 1.4.10 | Decided by the owner: pages shown only on the wall display are exempt from reflow at 320 px, because they are designed for one fixed 1920 x 1080 screen. Administration pages must still reflow. The walk lists the wall-only screens it exempts in `wallOnlyReflowExemptions`, and fails when one of them no longer needs it. Spec #81's calendar views joined it under the same decision, each shown only on the wall display: the agenda, day and week views, the month, day, week and agenda views with a crowded date, and the disconnected agenda (with an event's details closed and open), day and week views. At 320 px a live view's toolbar keeps the view selector and the steps on one row, and a disconnected view's entries, blocks and columns keep their width. Spec #82 adds the month view in calendar-only mode, whose toolbar is the same and which only a paired wall display is shown, to the exemptions. Spec #86 adds the month view with lists widgets, as placed and with a widget whose list was deleted, whose toolbar is the same. Spec #86's headings of the wall pages wrap anywhere, for a long list name, so the "Connection lost" heading now fits and the disconnected calendar page with its snapshot cleared left the exemptions. At 320 CSS px that broke ordinary words mid-word, such as "Connecti|on lost", "Grocerie|s" and "Septemb|er 2027", so the owner decided that the display type of a wall page's heading steps down at narrow widths instead: in a window at most 30 em wide (480 CSS px at the default text size) it is the title size, 36 px (2 rem at the 18 px root), declared as the design token `--type-display-narrow` (`sizes.narrow` in `src/design-tokens.ts`). "Connection lost", a long month such as "September 2027" and the list names "Groceries" and "Christmas" then wrap only between words, in Firefox's own fonts and in DejaVu (`test/browser/wall-headings.test.ts`). Breaking anywhere stays only as the last resort for a word longer than the line, such as a very long list name. The 1920 x 1080 wall and a window 600 px wide are drawn as before. The disconnected calendar page with its snapshot cleared still needs no exemption. Spec #87's month views with meals, "month view with a meals widget and nothing planned", "month view with meals shown" and "month view with a meals widget", joined the exemptions in the spec #86 flow-down into spec #87: they are shown only on the wall display, and their toolbar is the month view's, which is already exempt. The meal plan page and a meal slot's form are not exempt, and reflow. The lists pages themselves reflow and are not exempt. The layout editor at the wall display (`/wall/layout`) is shown only to a paired wall display too, but it is not exempt: it is the editor administration shows at `/admin/layout`, which must reflow, and it reflows. |
| F5. A pairing code lasts 5 minutes. The page says so, but does not warn before it ends and offers no way to extend it. | 2.2.1 | Filed: #310. The owner decided that the page warns before the code expires and offers "Show a new code". |
| F6. An administrator session ends 8 hours after sign-in, whatever the activity, without a warning. | 2.2.1 | Filed: #311. The session is extended on activity, or the page warns before it ends; the issue recommends extending on activity within a hard cap. A form cut off by the end of a session is lost. |
| F7. Pairing asks the administrator to type a 12-character code read from the wall display, which cannot be pasted between devices. | 3.3.8 | Filed: #312. An administrator approves a waiting display without retyping its code, for example by choosing it from a list of displays waiting to pair, without weakening pairing security. |
| F8. The walk does not open every refusal page. "Page unavailable", "Event no longer available" and, since #379, "Invalid wall display" are checked. "Administrator access required", "Installation already claimed", "Calendar is read-only", "Administrator setup required", "Request denied", "Form unavailable", "Event details are unavailable", the write-pause refusal and the disconnected calendar page's "Reconnecting" state are not. | All | Filed: #313. The walk opens the refusal pages a browser can reach and the "Reconnecting" state. |
| F9. The layout editor's "Move earlier", "Move later", "Move to <region>" and "Restore default" buttons had accessible names that did not contain their visible text (found by the audit when spec #80 flowed down to spec #82). | 2.5.3 | Fixed in the spec #82 flow-down: each name starts with its button's text and still names its widget and region, such as "Move earlier: Up next in the right region". |
| F10. With wider fonts (DejaVu) the administration layout editor kept its two columns of regions at 320 CSS px, and a region's widget controls ran 12 px off the window. | 1.4.10 | Fixed in the spec #82 flow-down: below 40 rem the editor shows one region a row. |
| F11. The day view's timed region scrolls on its own, and on a date without a timed event it held nothing the keyboard could reach, so it could not be scrolled from the keyboard (the audit's scrollable-region-focusable). | 2.1.1 | Fixed in the flow-down of spec #80 into spec #81: the timed region is a named group and a keyboard stop. By the owner's later decision, the list of timed events inside it carries no name of its own, so the region is announced once. |
| F12. The week view's date headings showed "Sun 8" and linked to the day view under the name "Sunday, August 8, 2027", as #133 asks, so the visible text was not part of the name (the audit's label-content-name-mismatch). | 2.5.3 | Fixed in part in the flow-down of spec #80 into spec #81, by the owner's choice: a heading shows the full weekday and date, "Sunday, August 8", which the name holds, where its column has room for it, as at 1920 x 1080 with the default regions (two lines; the heading is at least 88 px tall, from 80, and today's date is slim at its sides; where a font needs a third line, as DejaVu does for "September 30", the row of headings grows to hold it and its focus outline, 117 px with DejaVu, and the grid under it follows; with the default fonts every date of 2026 as today takes at most two lines and lies, with its link's focus outline, in the 88 px row, which test/browser/calendar-view-sizes.test.ts asserts). The row grows only by the wall page's script: without it, a third line runs past the 88 px row. The owner accepts that case, as a wall page always runs its script and its `main` stays hidden until the script has run. In a narrower column, at the calendar's least size (1,120 x 620) and at large text such as 200%, it shows the short form, "Sun 8", and the visible text is again not part of the name: a known partial, by the owner's choice. |
| F13. With spec #82's regions drawn beside it on the disconnected calendar page, the week view's grid is narrower and scrolls, and without its links it held nothing the keyboard could reach (the audit's scrollable-region-focusable). | 2.1.1 | Fixed in the flow-down of spec #82 into spec #81, as F11 was: the week's grid is a group named once, by the week it shows ("Week, June 27 – July 3, 2027"), and a keyboard stop, with its focus outline drawn inside it. |
| F14. A calendar view's toolbar is two rows of one fixed height (spec #81, by the owner's decision), and its heading keeps to one line: a heading too long for its row ends in an ellipsis. At 1920 x 1080 and the default text size every heading of 2027 is shown whole, with the default fonts and DejaVu Sans (`navigation-bar.test.ts`). At 200% text the longest headings, those of a week or an agenda that name two months, and a day's with DejaVu Sans, are wider than the row and are cut short on screen, though the heading and the page's title still hold the whole text. | 1.4.4, 2.5.3 | Fixed in spec #81, by the owner's choice: a heading too long for its row shows a shorter form of the same dates instead, never an ellipsis: "Sep 2027", "Sep 26 – Oct 2, 2027" or "Wed, Sep 29, 2027", then, where that does not fit either, the dates in figures, "9/26 – 10/2/27" or "9/29/27". The page holds every form and the stylesheet shows the longest that fits, by a container query on the heading in its own type size against the width each form needs with the widest of four common fonts (`src/browser/calendar-heading.ts`); the forms not shown are not drawn, so one is read. At 1920 x 1080 every heading of 2027, in every view, editing permitted and read-only, shows its full form at the default text size, and one form, whole on one line, at 200%, with the default fonts and with DejaVu Sans (`navigation-bar.test.ts`), the toolbar staying 145 px at the default size. The heading is named by its full form, as the page is titled, so where a shorter form shows the visible text is not the whole name: a known partial of 2.5.3, as F12 is, by the owner's choice. The liquid glass standard (#328, DESIGN.md sections 4 and 5) replaces the two-row toolbar with one row and arrow-only Previous and Next. Checked again when the application followed (#352): at 1920 x 1080 with the default right region the toolbar is one row of 72 px in every view of every month of 2027, editing permitted and read-only, with a receipt and without, and at 200% it has one height too (`navigation-bar.test.ts`). At the default text size every month's heading shows its full form, with the default fonts and with DejaVu Sans; with the default fonts and editing permitted 43 of the 52 weeks' and 136 of the 365 days' do (35 and 63 with DejaVu Sans), and the rest show a shorter form, so the known partial of 2.5.3 now arises at the default text size as well. No heading is cut off. |
| F15. With spec #87's "Meals" destination, the navigation bar's links no longer fitted one row at 320 CSS px, and every page with the bar, the lists pages among them, scrolled sideways (found by the walk when spec #86 flowed down to spec #87). | 1.4.10 | Fixed in the spec #86 flow-down to spec #87: the navigation bar wraps its links to another row when one row does not hold them. On the 1920 x 1080 wall display they keep one row. |
| F16. At 320 CSS px the meal plan's week steps, Previous week, This week and Next week, kept one joined row wider than the window, and the meal plan page scrolled sideways (found by the walk when spec #86 flowed down to spec #87). | 1.4.10 | Fixed in the spec #86 flow-down to spec #87: in a narrow window the week steps are three pills apart that wrap, as the navigation bar's links do. The month steps keep their row, as the month view is exempt (F4). That first fix took the step of `sizes.narrow`, 30 em, which left the joined row wider than windows of 481 to 519 CSS px with a narrower font, and of 481 to 575 CSS px with DejaVu Sans, at every text size, as the step grows with the text; the review of spec #87 gave the week steps a step of their own, `sizes.weekSteps`, 37.5 em, taken from the joined row's width with DejaVu Sans, 502 px, and the toolbar's padding and the frame's margins. A pill wraps between its words, and a day's heading or a pill within a word wider than the line, so that at doubled text a window of 320 CSS px holds the meal plan too. `test/browser/meal-plan-width.test.ts` checks that the meal plan scrolls sideways at no window width from 320 to 1920 CSS px, 1 px at a time from 440 to 620, at the default text size and at twice it. |

Each finding is listed here until it is fixed or decided. F4 is decided; F5 to F8 are filed as #310 to #313; F9, F10, F11, F13, F14, F15 and F16 are fixed, F14 with a known partial of 2.5.3; F12 is fixed in part, by the owner's choice.

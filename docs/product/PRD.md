# OpenSkyframe | Product requirements document

**Status:** Working product draft  
**Date:** 2026-12-05  
**Scope:** Combined calendar, family organization and optional Home Assistant MVP (v0.1); third-round scope confirmed; implementation criteria proposed.

## 1. Purpose and scope

Build a self-hosted, single-household, touch-first family calendar with original software, modular perimeter widgets and a polished glass-inspired design. Google Calendar is the first provider and must support two-way synchronization. Home Assistant is optional and is a secondary application, not a prerequisite. First-party software remains free under AGPL-3.0-only.

The [vision](VISION.md) records the approved product scope. This PRD incorporates the subsequent [decision records](../adr/). Quantitative targets and implementation choices remain proposals where identified. [FEATURES.md](FEATURES.md) tracks the release sequence.

### MVP in scope

Native calendar and member profiles; month/week/day/agenda views; event editing; recurring and all-day events; Google connection and bidirectional sync; full native functionality during internet outages with local server reachable; provider cache and pending changes; configurable widget regions on all four sides using a constrained grid and configurable sizes; configurable navigation location; calendar-only mode; trusted restricted display and protected administration; public/busy-only/hidden calendar visibility; separate server and display operation; both Docker Compose/browser kiosk and native Linux application paths; recovery and deployment documentation.

Confirmed family scope: chores and routines with completion history, shared grocery/to-do/custom lists, and basic meal planning with optional calendar visibility. Home scope includes baseline lights, switches, climate, scenes, sensors, rooms/favorites, live state, cameras and doorbell overlays. Home is optional and allowlisted. The initial widget catalog is clock, upcoming events, agenda, chores, meals, lists and Home Assistant. Top or bottom navigation is configurable. Both AMD64 and ARM64 are required. Installation supports Compose/browser kiosk, a packaged Linux client connecting to a separate server, and container-free native server/display installation. Automatic scheduled backups and administrator-controlled updates are required.

### MVP out of scope

Mobile, portrait, multiple independent households, managed hosting, AI, external executable add-ons, additional calendar providers, rewards, parental approval workflows, recipe management, locks/garages/alarms control, attendee invitations and this-and-following recurrence edits, and photos. Weather, timers and announcements are not in the initial widget catalog. Desktop browser administration remains a proposed operational surface, not a mobile or general desktop product commitment.

## 2. Core user journeys

| Journey | Expected outcome |
| --- | --- |
| First installation | Administrator configures a household, timezone, member profiles and display; native calendar works before connecting any provider. |
| Daily use | Family sees current month, today, assigned members and upcoming events; can change views and inspect a day. |
| Event creation | User selects a date and destination calendar, enters details, saves and receives visible confirmation or a useful error. |
| Provider setup | Administrator authorizes Google, selects calendars, sees access level and initial sync status; can disconnect. |
| Internet outage | Native events remain accessible on the local server; external events are cached and eligible edits can be queued. |
| Display customization | Authorized editor enables rails, adds built-in widgets and restores calendar-only mode without losing preferences. |
| Family organization | Members assign and complete recurring chores, maintain shared lists and plan meals without an internet connection. |
| Connected home | Administrator connects HA and allows selected entities; wall users see current states and invoke permitted controls. |
| Deployment | Administrator installs using either initial deployment path; both connect to the same server contract. |
| Recovery | Administrator restarts or restores an installation without losing durable local data or unintentionally duplicating provider events. |

The [first internal checkpoint](FEATURES.md#9-proposed-release-sequence-and-gates) uses a paired browser wall display on a separate LAN server. Create a native event, restart the server and verify that the event persists, then disconnect the display from the server and verify the authorized read-only calendar snapshot.

## 3. Functional requirements and acceptance criteria

Feature IDs trace to [FEATURES.md](FEATURES.md). Acceptance criteria describe the behavior to verify before release.

| Requirement | Features | Acceptance criteria |
| --- | --- | --- |
| R-01 Calendar landing | CAL-01, CAL-02, CAL-06 | On startup and return to Calendar, monthly view shows current date by default; previous/next and Today work across month/year boundaries. Week, day and agenda are selectable. |
| R-02 Event lifecycle | CAL-03, CAL-05 | Create, inspect, update and delete native events. Validate title, timed start/end or all-day dates. Changes persist after restart. New events default to the native calendar. Choose a permitted destination at creation and keep it fixed thereafter. Confirm a single-event or occurrence deletion with its scope and calendar. Cancel leaves data unchanged. |
| R-03 Recurrence and time | CAL-04 | Keep all-day dates across timezones and display timed events in the household timezone. Native recurrence supports daily, weekly on selected weekdays, monthly by date, and yearly rules with optional end date or count. A wall user can edit a single occurrence on a wall-editable calendar. Editing or deleting a series requires administrator authorization. Anyone at a wall-editable calendar can create a series, while turning an event into a series or changing or removing its recurrence rule is a series edit. Preserve matching exceptions and require review of unmatched exceptions before saving. See [calendar date and DST rules](../adr/0012-calendar-dates-recurrence-and-household-profiles.md). |
| R-04 Member profiles | ID-01, ID-02, CAL-07 | Create and edit profiles with names and colors. Assign zero or more profiles to an event and filter by profile. Assignments stay local to OpenSkyframe, including on Google events. Identity remains readable without color. |
| R-05 Calendar selection | CAL-08, SYN-01, SYN-03 | Connect one Google account with user-provided credentials without a public endpoint or household-owned domain. Choose from owned and shared calendars and show each access level. Newly selected calendars start busy-only. Hiding a calendar preserves its events. Honor Google write permissions. |
| R-06 Bidirectional sync | SYN-02, SYN-04 | A created, edited or deleted writable event propagates in each direction when connected. Repeated sync/retry never produces duplicate events. Revoked authorization surfaces a reconnect action. |
| R-07 Sync resilience | SYN-04, SYS-03, SYS-05 | Store durable sync state and pending writes; display last successful sync and failure state. Invalid sync state can be rebuilt without dropping native events or queued operations. |
| R-08 Conflict resolution | SYN-04 | Detect concurrent changes and deletions, retain pending edits, and show review status on the wall. In protected administration, show both versions or the deletion and let the administrator choose. Recheck revisions before applying. Hold queued edits when write permissions change. See [administrator review](../adr/0004-administrator-review-for-google-calendar-edits.md). |
| R-09 Widget perimeter | UI-03, UI-05, UI-06, HA-05, TASK-01, LIST-01, MEAL-01 | Switch among the three [layout presets](DESIGN.md#3-reference-screen-layout) without losing calendar data or the selected date. Independently configure four regions. Add, remove, reorder, and resize clock, upcoming events, agenda, chores, meals, lists, and Home Assistant widgets. Persist layout and reject overlap. |
| R-10 Calendar-only mode | UI-04 | Hide all widget rails and restore previous arrangement without losing settings; calendar reflows cleanly. |
| R-11 Display and themes | UI-01, UI-02, UI-10 | Operate at 1920 x 1080 landscape by touch and keyboard; light/dark and reduced-effect modes retain readability. |
| R-12 Access control | ID-03, SYS-04 | A one-time code from the server or installer protects first administrator setup. The wall shows a short-lived, single-use code that a signed-in administrator uses to pair it. Device access is restricted and revocable. The optional PIN unlocks local layout changes. A series edit or deletion at the wall display requires the administrator password for that action and creates no administrator session. Other protected calendar operations require an administrator password session. |
| R-13 Installation | SYS-01, SYS-02, SYS-07 | On AMD64 and ARM64, validate Compose server/browser kiosk, packaged Linux client against a separate server, and complete container-free native Linux server/display install. Test one mixed-architecture LAN pair. Document equivalent core flows, setup, restart and recovery. The native calendar requires no external account. |
| R-14 Data protection | SYS-03, SYS-06 | Run nightly encrypted backups to the server directory or a configured mount, keeping seven successful scheduled copies. Report backup failures and verify the recovery key without changing live data. Test restoring profiles, events, household data, layout and sync state. Require fresh provider authorization and display pairing. See [backup and recovery](../adr/0009-backup-encryption-and-recovery.md). |
| R-15 Integration independence | HA-01, AI-03 | App runs when no smart home or AI provider is configured; disabled or failed optional integration never prevents calendar access. |
| R-16 Appliance operation | UI-08, SYS-05 | The server starts at boot. Kiosk autostart is an explicit setup option. Document restart recovery and verify screen blank/wake behavior on the reference hardware before publishing support claims. |
| R-17 Accessibility | SYS-10 | Keyboard navigation and focus, accessible names and labels, reduced motion/transparency, sufficient contrast, and non-gesture alternative for core actions. |
| R-18 Chores and routines | TASK-01, TASK-02, TASK-03 | Administrators manage chore definitions. One-time, daily and selected-weekday chores have distinct household dates. Missed occurrences remain overdue without duplicates. A shared occurrence has one completion. The wall can complete or undo it. Keep assignee, completion time, and skipped status in history where relevant. See [chore behavior](../adr/0007-recurring-chores-have-dated-occurrences.md). |
| R-19 Shared lists | LIST-01 | At the wall, create or rename grocery/to-do/custom lists and add, edit, reorder, check off, or remove items. Unchecking restores the item's prior manual order. An entire shared list is deleted at a wall display with the administrator password, which authorizes that one deletion and signs no one in. Changes persist during a WAN outage. |
| R-20 Meal planning | MEAL-01, MEAL-02 | At the wall, edit one text entry per breakfast, lunch, dinner or snack slot in a weekly plan. Toggle the meal overlay from the calendar. The plan stays available without external services and its entries stay local. |
| R-21 HA connection and dashboard | HA-01, HA-02, HA-03 | Connect/disconnect; show permitted entities, rooms/favorites and freshness; handle unavailable states and reconnect without affecting calendar. |
| R-22 HA controls and widgets | HA-04, HA-05 | Authorized selected lights/switches/climate/scenes can be controlled; server rejects forbidden entities/actions; show confirmed state or failure, not optimistic success alone. |
| R-23 Calendar privacy | CAL-08, SYS-04 | Public shows authorized details. Busy-only shows time and availability. Hidden omits events. An explicitly private or confidential Google event is at most busy-only on the wall. Apply the same rules on the server to all display surfaces and cached data. Wall edits require both full-detail visibility and per-calendar administrator opt-in, subject to write access. |
| R-24 Navigation | UI-15 | Switch between top and bottom navigation; selection persists and reflows without overlapping controls or widget regions. |
| R-25 Native Linux client | SYS-13, SYS-07 | Packaged shared-frontend Linux client and browser kiosk have equivalent core flows, registration and reconnect. Native server/display runs without containers; each supported on AMD64 and ARM64. |
| R-26 Offline native modules | SYS-03, TASK-01, LIST-01, MEAL-01 | Disconnect WAN while LAN/server remain available; native calendar, household modules, settings and built-in local widgets remain operational; optional remote services degrade explicitly. |
| R-27 Cameras and doorbell overlays | HA-06 | View an allowlisted camera. A mapped doorbell press opens a dismissible overlay when the display is awake and available. Camera feeds are silent in v0.1. Preserve editors and protected screens with a tappable notice. Test timeout, two simultaneous feeds, stream failure and authorization on direct media requests. Doorbell media is live only. See [doorbell behavior](../adr/0010-doorbell-overlays-preserve-work-in-progress.md). |
| R-28 Disconnected display | SYS-03, CAL-08 | Show the authorized read-only snapshot, refresh time and disconnected indicator for up to 24 hours from the last authorized refresh, including across a restart. If the snapshot is absent, invalid or expired, show connection loss. On reconnect clear the old snapshot and verify current authorization before displaying fresh data or accepting writes. Revocation returns the display to pairing. |
| R-29 Updates | SYS-07 | The administrator initiates updates through the documented deployment-specific command. Require a successful pre-update backup before any change to stored data. Pause writes through migration and health checks. Restore the previous version and its matching data if either fails. |

## 4. Calendar semantics and Google synchronization

The native calendar is application-owned; an external calendar is provider-owned. Cache provider data locally, but honor provider access rights and event semantics. Do not silently turn a read-only external event into an editable native copy.

Proposed model concepts (not database schema): household, profile, calendar, provider connection, event, recurrence/exception, provider mapping, sync cursor, pending mutation, display registration, widget layout, task definition, task occurrence/completion, shared list/item, meal plan/slot, HA connection and entity permission. Profile membership is separate from authenticated user identity. Preserve stable provider identifiers and revisions, event timezone, all-day date semantics, recurrence rules, cancellations and tombstones. Avoid exposing provider event identifiers as global local IDs.

Self-hosters supply their own OAuth client credentials. One connected account can select multiple owned or shared calendars. The flow must work for a separate LAN server without a public endpoint or household-owned domain. A one-time desktop helper is acceptable if the server can subsequently sync and refresh without it. Consent setup, scopes, revocation, refresh and quotas need live validation. See [private LAN Google Calendar setup](../adr/0001-private-lan-google-calendar-setup.md).

Proposed sync implementation (explicit user conflict resolution confirmed): initial full import, incremental updates, durable queue, idempotent mutations, retry/backoff, provider-aware revision checks and explicit conflict resolution. Provider notifications are optional; private LAN deployments must not require a publicly reachable callback unless explicitly accepted. Use periodic incremental polling as a candidate fallback. Do not assume Google support for every local field or every series editing operation. For an invalidated provider sync cursor, rebuild provider cache while retaining local data and queued changes.

Reference: [Google Calendar incremental sync](https://developers.google.com/workspace/calendar/api/guides/sync), [Google events update and ETags](https://developers.google.com/workspace/calendar/api/v3/reference/events/update).

## 5. Authorization and security

- The installer claims the first administrator account using a one-time code from the server or installer. Admin devices and browser kiosks use encrypted, authenticated transport to the LAN server. A documented per-device trust step is acceptable. See [first-run administration](../adr/0006-first-run-administration-on-a-private-lan.md).
- A paired display has revocable, restricted device access. An authenticated administrator approves the display by the single-use code the wall shows, choosing it from the displays waiting to pair or typing it. A wall device's physical accessibility is part of its threat model. See [display pairing](../adr/0005-wall-display-pairing-and-protected-actions.md).
- The optional PIN unlocks local layout changes. A series edit or deletion at the wall display requires the administrator password for that action, without an administrator session. Other protected calendar operations require an administrator password session. Public means full detail on an authorized household display. Calendar visibility and access are server-enforced.
- An administrator session [ends after 24 hours without a request and 7 days after sign-in whatever its activity](../adr/0018-administrator-session-is-extended-on-activity-within-a-cap.md), at sign-out or at a server restart. Repeated wrong passwords at the sign-in page start a refusal period, [counted per recognized browser](../adr/0019-wrong-passwords-at-sign-in-counted-per-recognized-browser.md) and never by client address. Secret storage, the private-LAN transport and media access are not delivered yet; gate O-11b names the component that owns each.
- Store integration secrets server-side; protect at rest using a documented key management scheme, avoid sending them to clients or logs. Prefer scoped OAuth grants. Provide disconnect/revoke and credential rotation flows.
- Authenticate all privileged API calls; validate input; use appropriate session, CSRF, transport and origin controls. Do not expose server automatically to the internet. LAN location alone is not authentication.
- Default to no telemetry; no remote AI transfer without explicit user configuration and disclosure. Avoid logging calendar content or sensitive personal data by default.
- Backups are encrypted by default and retain household data and integration settings. Restore requires the separately saved recovery key, fresh integration authorization, and display pairing. The [recovery requirements](../adr/0009-backup-encryption-and-recovery.md) also cover held edits, off-device copies, and rollback.
- No untrusted executable extensions in MVP. Built-in widgets operate through application-defined permissions and data access boundaries.

Home Assistant in MVP: use a dedicated connection and server-side allowlist, enforce application authorization on every state/action request, allow only explicitly configured cameras and doorbell events, keep camera streams access-controlled, and keep locks, garages and alarms disabled until a robust authorization policy is approved. A confirmation dialog alone is not authorization.

## 6. Offline and failure modes

Differentiate internet failure from loss of the local server. With WAN disconnected and the local server reachable, users can read and edit native data, use household modules and configuration, and see cached external data with clear pending or stale states. On internet reconnect, recheck permissions before sending queued Google changes and hold changes that fail the check.

When the display loses the local server, show the read-only authorized calendar snapshot and its last refresh time. Disable mutations, smart home actions, and live overlays. Cache only the authorized view, excluding hidden details, secrets, and camera frames. Expire the snapshot 24 hours after the last authorized refresh. A restart keeps that expiry. If no valid snapshot remains, show the connection-loss screen. Clear the old snapshot and recheck authorization before resuming on reconnect. Local cache storage and protection still need validation. See [snapshot behavior](../adr/0003-disconnected-calendar-snapshot-expiration.md).

## 7. Nonfunctional requirements (initial targets, unvalidated)

| ID | Area | Proposed target / verification |
| --- | --- | --- |
| N-01 | Responsiveness | Visual feedback within 100 ms for local tap interactions; calendar view switch p95 within 500 ms on reference hardware with warm local data. |
| N-02 | Startup | Reach usable local calendar within 10 seconds of client launch on a ready server; cold OS boot measured separately. |
| N-03 | Sync freshness | Target normal connected changes within 2 minutes, subject to provider quotas and poll strategy. Show actual last sync; not a hard guarantee. |
| N-04 | Data integrity | No duplicate provider events after retries, no silent conflict overwrite, durable native edits survive process restart. |
| N-05 | Accessibility | Target WCAG 2.2 AA for applicable web UI; manually test touch, contrast, keyboard and reduced effects. |
| N-06 | Stability | 72-hour reference-device soak test with repeated wake/restart and network interruption; no unrecovered UI failure. |
| N-07 | Portability | Server/display separation over LAN; AMD64 and ARM64 both required for MVP. Define and verify supported Linux distribution, runtime, package and browser matrix. |
| N-08 | Operability | Versioned deployment, health endpoint, redacted diagnostics, documented backup/restore and upgrade path. |

Benchmark with a synthetic household of six profiles and at least 2,000 events including recurrence; these are proposed test parameters. Record hardware, browser, dataset and measurement method before accepting numeric targets.

## 8. Release acceptance checklist

An item is ticked only from the signed [release evidence record](../release/v0.1-evidence-record.md), which holds every item's owning component, evidence and result.

- [x] Approve MVP scope and all three rounds of product decisions (VISION.md).
- [ ] Close technical architecture gates below; approved product scope is not reopened by default.
- [ ] Verify native Linux touchscreen input, coordinate accuracy, multitouch, reboot and sleep/wake on actual NUC/display; record controller and OS.
- [ ] Verify calendar view, event CRUD, recurrence, timezone/DST and profile filters.
- [ ] Verify Google create/edit/delete in both directions, read-only rejection, expired credentials, duplicate prevention, offline retry and conflict cases.
- [ ] Verify no-provider startup, local offline operation and separate display over LAN.
- [ ] Verify first administrator setup and sign-in from a second device over direct private-LAN HTTPS, with browser certificate verification and no public DNS or household-owned domain.
- [ ] Verify four-region constrained layout, resizing, navigation relocation, overflow guard, persistence, calendar-only mode and accessibility.
- [ ] Verify chores/recurrence, lists and meals with WAN disconnected.
- [ ] Verify HA connected/disconnected/no-provider states, allowlist and action restrictions, live state, widgets, authorized cameras and doorbell overlay/dismissal; reject unauthorized media access.
- [ ] Verify privacy rules across API, widgets, search, caches and visibility changes.
- [ ] Install and verify Compose/browser, packaged client and native container-free server/display on AMD64 and ARM64, including restart and reconnect.
- [ ] Verify unauthorized requests cannot alter protected settings or retrieve secrets.
- [ ] Verify automatic scheduled backup, restore in clean environment, admin-controlled update and restart procedures; test failed backup and migration recovery.
- [ ] Verify local-server loss shows only privacy-filtered cached calendar, read-only, with disconnected indicator; reconnect and authorization refresh before writes.
- [ ] Document setup, license notices, known limitations and recovery; run soak test.

## 9. Architecture gates and remaining blockers

Product choices in VISION.md are confirmed. The following are implementation decisions, proposed defaults or evidence gaps, not requests to reapprove scope.

| ID | Gate / unresolved detail | Required evidence or deliverable |
| --- | --- | --- |
| O-06a | Google OAuth feasibility | Demonstrate private-LAN authorization with one account and owned, shared writable and shared read-only calendars. Prove token refresh on the server after restart and document consent, scopes, revocation and quotas. |
| O-07a | Calendar model and library | Resolved for the native calendar: recurrence expansion is hand-written with no calendar library and no new runtime dependency. See [native series model](../adr/0014-native-series-calendar-model.md). Still required: validate the agreed recurrence, DST, date, and exception behavior and prove safe preservation of Google fields. Check dependency licenses. |
| O-11b | Authorization and security | Validate first-run and display pairing, revocation, and the approved action boundaries. Wall password attempts are limited per wall display. Session expiry and sign-in limits are decided: see [the administrator session](../adr/0018-administrator-session-is-extended-on-activity-within-a-cap.md) and [wrong passwords at sign-in](../adr/0019-wrong-passwords-at-sign-in-counted-per-recognized-browser.md). Not delivered here: secret storage (`home-assistant`, #88, whose integration secret store `google-calendar-sync`, #84, also uses; `backups-updates`, #76, for the recovery key and what a backup archive leaves out), the private-LAN transport (`packaging`, #90, and `release-validation`, #91), and media access (`cameras-doorbell`, #89). |
| O-12b | Privacy and write access | Test server-side redaction of busy-only and hidden data, including private Google events. Verify wall editing opt-in, deletion confirmation and protected conflict review. |
| O-13b | Sync architecture | Prove provider revision checks, durable queue handling, permission rechecks, account replacement, held-edit review, and idempotent retries. |
| O-14b | Disconnected display cache | Validate safe storage, the 24-hour expiry across restarts, read-only rendering, purge, and reconnect authorization. |
| O-15b | Deployment and shared frontend | Compare Linux wrappers and browser renderers, choose native service packaging, and verify manual server URL setup, updates and cross-architecture builds. |
| O-16a | Backup and update mechanics | Validate encrypted nightly backups, recovery-key checks, unavailable mounts, catch-up, clean restore, and migration rollback using the temporary rollback copy on all installation paths. |
| O-17a | Support matrix and CI | Select one supported native Linux release after testing AMD64 and ARM64. Validate packaging, the mixed-architecture LAN pair, and performance on representative hardware. |
| O-18 | Reference hardware | Obtain NUC specs and ARM64 test platform; verify ERCGWOP Linux touch, sleep/wake, multi-touch, kiosk and GPU effects. |
| O-25a | Home Assistant integration | Validate API authentication, real-time state, allowlisted services, media authorization, doorbell mapping and side-by-side playback. Keep HA credentials on the server. |
| O-26 | Household behavior | Verify recurrence and overdue handling across an outage and timezone change, completion history, wall permissions, list ordering, and local meal overlay behavior. |
| A-01 | Storage and application architecture | Compare data stores, backend/frontend candidates, migrations and concurrency; establish module boundaries, API and real-time contracts. |
| A-02 | License and supply chain | Audit dependencies, fonts/icons, native runtimes and bundled media libraries for AGPL-3.0-only distribution compatibility; define notices and SBOM strategy. |

### Architecture planning work packages (proposed order)

1. Record the system context, trust boundaries, single-household domain model, frontend/backend/module interfaces and deployment constraints. Produce draft architecture decision records (ADRs), with criteria and alternatives rather than preselected technologies.
2. Run feasibility spikes for Google OAuth/sync/recurrence, HA cameras/doorbell, disconnected privacy-filtered cache, Linux renderer/touch and dual-architecture native packaging. Capture reproducible results; unresolved failures block the affected release gates.
3. Compare stack candidates using correctness, license compatibility, AMD64/ARM64 Linux support, GPU/renderer performance, maintainability, security, offline behavior and testability. Decide storage, server, frontend, desktop packaging, real-time transport, migrations and backups. The native calendar uses no calendar library (see [native series model](../adr/0014-native-series-calendar-model.md)).
4. First prototype month-view density, widget rail sizes, and event editing at 1920 × 1080 with mock data. Expand the review to all seven initial widget types, family modules, protected actions, Home, and camera overlays. Validate physical touch, text entry, and wake when the hardware is ready.
5. Publish architecture and deployment ADRs, data model, security model, test matrix and implementation backlog. Do not begin irreversible production architecture work before high-risk spikes are understood. Hardware validation may proceed in parallel.

## 10. Related documents

[VISION.md](VISION.md) defines approved product direction; [FEATURES.md](FEATURES.md) defines backlog and IDs; [DESIGN.md](DESIGN.md) defines interface and interaction principles. Do not select specific frameworks or database engine until architecture evaluation. The native calendar uses no calendar library (see [native series model](../adr/0014-native-series-calendar-model.md)).

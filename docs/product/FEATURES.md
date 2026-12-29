# OpenSkyframe | Feature inventory and release backlog

**Status:** Working product draft  
**Date:** 2026-12-05

## 1. Scope and reading guide

Skylight Calendar and Calendar Plus are the functional benchmark. The goal is to surpass them over time, not to ship all capabilities in the first release. This inventory combines documented benchmark capabilities with proposed OpenSkyframe features. It is not a claim that any OpenSkyframe feature is implemented.

- **MVP:** first usable wall-display release covering the confirmed calendar, family organization and optional Home Assistant scope. Third-round scope decisions are confirmed in VISION.md; finer feature cuts below remain proposals where not explicitly approved.
- **Next:** candidate post-MVP expansion; internal development milestones do not redefine the public MVP.
- **Later:** deferred expansion or research.
- **Alternative:** reproduce the user benefit, not proprietary branding, service or assets.
- **Research:** requirements or provider feasibility not yet established.

Benchmark column: `Basic`, `Plus`, `Skylight` (documented but tier not asserted), or `OSF` (OpenSkyframe proposal, not an assertion of competitor absence). Feature IDs are stable cross-document references. No release dates are implied.

## 2. Calendar and identity

| ID | Feature | Benchmark | Target | Notes |
| --- | --- | --- | --- | --- |
| CAL-01 | Shared household calendar | Basic | MVP | Default monthly screen; one household. |
| CAL-02 | Month, week, day and agenda views | Skylight | MVP | Monthly default confirmed; other views proposed. |
| CAL-03 | Native event create, edit, delete | Basic | MVP | No external account required. On the wall display each opens as a panel over the calendar. |
| CAL-04 | All-day, timed, multi-day and recurring events | Skylight | MVP | Edit a single occurrence on a wall-editable calendar. Entire-series changes require administrator authorization. See [calendar semantics](../adr/0012-calendar-dates-recurrence-and-household-profiles.md). |
| CAL-05 | Event details, location, notes, reminders | Skylight | MVP / Next | Details MVP; reminder delivery later. |
| CAL-06 | Today, date navigation, event search | OSF | MVP / Next | Search may follow initial navigation. |
| CAL-07 | Profile color coding and filters | Basic | MVP | Events can have zero or more locally assigned household profiles. Use accessible labels alongside color. |
| CAL-08 | Multiple selected calendars, visibility and read-only controls | Skylight | MVP | Server-enforced visibility and separate opt-in wall editing. New Google calendars default to busy-only. Private Google events are at most busy-only on the wall. See [wall permissions](../adr/0002-wall-calendar-editing-permissions.md). |
| CAL-09 | Calendar sharing and invitations | Skylight | Later | External invite semantics and privacy need definition. |
| CAL-10 | Conflict detection and departure suggestions | OSF | Later | Travel estimates optional. |
| ID-01 | Household member profiles | Basic | MVP | Profiles do not automatically grant privileges. |
| ID-02 | Avatars, display names and colors | Basic | MVP | v0.1 has no avatars, by the owner's ruling: a household profile is a display name and a colour from a fixed palette, as PRD R-04 asks, and nothing else. Any later avatar uses original or user-owned assets. |
| ID-03 | Protected settings and parental controls | Basic | MVP / Later | Administrator password and optional protected-action PIN; parental approval and advanced roles deferred. |
| ID-04 | Guest/privacy mode | OSF | Next | Dedicated guest mode later; per-calendar privacy is MVP under CAL-08. |
| ID-05 | Multiple linked displays, one household | Skylight | Later | Server/display separation required from initial release. |

## 3. Calendar connections

| ID | Feature | Benchmark | Target | Notes |
| --- | --- | --- | --- | --- |
| SYN-01 | Google Calendar account and calendar selection | Basic | MVP | One account with multiple owned or shared calendars. User-provided OAuth credentials work without a public endpoint or household-owned domain. The OAuth flow still needs [live validation](../adr/0001-private-lan-google-calendar-setup.md). |
| SYN-02 | Two-way Google event synchronization | Skylight | MVP | Confirmed direction; authorized writable calendars only. |
| SYN-03 | Read-only subscriptions and calendars | Skylight | MVP | Honor provider access permissions. |
| SYN-04 | Local cache, pending changes, retry and conflict handling | OSF | MVP | Detect conflicts and hold affected edits for administrator review. See [administrator review](../adr/0004-administrator-review-for-google-calendar-edits.md). |
| SYN-05 | Apple iCloud / CalDAV | Skylight | Next | Research credentials, provider semantics and write support. |
| SYN-06 | Microsoft Outlook / Microsoft 365 | Skylight | Next | Research Graph API and OAuth scopes. |
| SYN-07 | ICS/iCalendar feeds and import/export | Skylight | Next | Feeds normally read-only; export separate. |
| SYN-08 | Cozi, TeamSnap, Yahoo and other services | Skylight | Later | Validate each provider's actual supported access. |
| SYN-09 | Event forwarding via email | Skylight | Later | Secure ingestion; no required hosted inbox. |

## 4. Household organization

| ID | Feature | Benchmark | Target | Notes |
| --- | --- | --- | --- | --- |
| TASK-01 | Chore charts, assignment, completion | Basic | MVP | Per member or shared. |
| TASK-02 | Recurring routines and checklists | Basic | MVP | Chores can occur once, daily, or weekly on selected weekdays. A missed occurrence stays overdue. See [chore behavior](../adr/0007-recurring-chores-have-dated-occurrences.md). |
| TASK-03 | Task history and parental approval | OSF | MVP / Later | History includes assignee, completion time, and skipped status where applicable. Parental approval is deferred. |
| TASK-04 | Stars/points, rewards and redemption | Plus | Later | Free first-party feature. |
| TASK-05 | Celebrations, avatars and reward animations | Plus | Later / Alternative | Original art; no Disney or licensed content. |
| LIST-01 | Shared to-do, grocery and custom lists | Basic | MVP | Create and rename lists at the wall. Add, edit, reorder, complete, and remove items. An entire shared list is deleted at a wall display with the administrator password, which authorizes that one deletion and signs no one in. |
| LIST-02 | Grocery categories and meal-to-list conversion | OSF | Next | Not necessary for basic meal planning and lists; ingredient normalization later. |
| LIST-03 | External grocery ordering | Skylight | Research | Optional; no mandatory vendor partnership. |
| MEAL-01 | Weekly meal plan | Plus | MVP | One text entry per breakfast, lunch, dinner, or snack slot. |
| MEAL-02 | Display meals on calendar | Plus | MVP | Toggle the local calendar overlay from the wall. Meal entries stay in OpenSkyframe. |
| MEAL-03 | Recipe box, ingredients and instructions | Plus | Later | Manual entry and import. |
| MEAL-04 | Recipe import from URLs or images | Plus | Later | Review before saving; copyright considerations. |
| MEAL-05 | Meal suggestions and pantry-aware planning | OSF | Later | Optional AI or rule-based suggestions. |
| MEAL-06 | Mealie/Tandoor integration | OSF | Research | Provider APIs and licensing. |

## 5. Display, widgets and personalization

| ID | Feature | Benchmark | Target | Notes |
| --- | --- | --- | --- | --- |
| UI-01 | Touch-first landscape wall display | Basic | MVP | 1920 x 1080 reference; no mobile client initially. |
| UI-02 | Glass-inspired UI, light/dark themes | OSF | MVP | Original visual identity; readable content. |
| UI-03 | Four configurable perimeter regions | OSF | MVP | Top, right, bottom, left; independent visibility. |
| UI-04 | Calendar-only mode | OSF | MVP | Preserve settings while hiding widgets. |
| UI-05 | Widget registry, settings and layout editor | OSF | MVP | Three selectable layout presets, first-party widgets, constrained grid, configurable sizes, and independent rails. |
| UI-06 | Clock, upcoming events and agenda widgets | OSF | MVP | Confirmed catalog also includes chores, meals, lists and Home Assistant (see module rows). |
| UI-07 | Weather widget | Skylight | Next | Provider, location and cost decision pending. |
| UI-08 | Sleep/wake schedule and idle display behavior | Skylight | MVP / Next | Appliance-level blanking first; hardware verification required. What an idle display shows, and when, is spec #358. |
| UI-09 | Photo/video screensaver and albums | Plus | Later | Local media first proposed; Immich optional. |
| UI-10 | Wallpapers, custom themes and contrast settings | OSF | MVP / Later | Basic themes and accessibility first; advanced theming later. |
| UI-11 | Mobile-responsive client / PWA | Skylight | Later | Explicitly deferred by F13. |
| UI-12 | Portrait layout | OSF | Later | Explicitly deferred by D12. |
| UI-13 | Different saved layouts per display | OSF | Later | Multi-display capability. |
| UI-14 | Community add-on registry / SDK | OSF | Later | Trust, permissions and license policy required. |
| UI-15 | Configurable navigation location | OSF | MVP | Top or bottom; one primary navigation surface at a time. |
| UI-16 | Screensaver: a moving picture of the calendar on an idle wall display | OSF | Next | Spec #358. Falling pieces starts on the month view after 10 minutes without a touch (#359), and on the week, day and agenda views with the pieces of each (#361), in the look of the page (#404), and takes a changed calendar while it runs (#360), which a touch then shows at once (#383), with reduced effects a still calendar that shifts each minute takes its place (#363), and six hours after the last touch any page goes dark (#364); a lost server leaves it running under "Connection lost", and the disconnected calendar page has the same idle rules (#365); a screensaver plugin can run in a sandbox, where the still calendar also takes the place of one that fails or hangs, though none can be installed yet (#368); the administrator chooses the screensaver, dark or both for each display, and after how long (#366), and night hours in which it is dark after two minutes and after which the calendar is back without a touch (#367); installing community screensavers follows. |

## 6. Home Assistant and contextual add-ons

Home Assistant is an optional secondary application. Never require it to boot or use the calendar. Prefer using its integration and automation APIs rather than rebuilding device drivers.

| ID | Feature | Benchmark | Target | Notes |
| --- | --- | --- | --- | --- |
| HA-01 | Connect and disconnect Home Assistant | OSF | MVP | Server-side credentials and connection health. |
| HA-02 | Dedicated Home dashboard with room views | OSF | MVP | Same design system as calendar. |
| HA-03 | Entity state and favorites | OSF | MVP | Explicit entity allowlist. |
| HA-04 | Light, switch, climate and scene controls | OSF | MVP | Respect permissions and device state. |
| HA-05 | Calendar perimeter smart home widgets | OSF | MVP | Reuse widget framework. |
| HA-06 | Cameras and doorbell overlays | OSF | MVP | Allowlisted cameras, opt-in interruption, authorization, timeout/dismissal and media privacy; other contextual alerts later. |
| HA-07 | Locks, garage doors and alarms | OSF | Later / Research | Strong authorization and confirmation before actions. |
| HA-08 | Calendar-triggered automations | OSF | Later | Prefer explicit mappings to HA automations. |
| HA-09 | Energy, presence and floor plan views | OSF | Later | Presence opt-in. |
| HA-10 | Home Assistant Assist voice control | OSF | Later | Optional microphone and privacy policy. |
| WID-01 | Timers, countdowns and announcements | OSF | Next | Candidate built-ins. |
| WID-02 | Maintenance reminders and daily briefings | OSF | Later | Useful household extensions. |
| WID-03 | Context-aware widgets, music and whiteboard | OSF | Later | Avoid distraction from calendar. |

## 7. Optional intelligence

| ID | Feature | Benchmark | Target | Notes |
| --- | --- | --- | --- | --- |
| AI-01 | Extract events/tasks from emails, PDFs, flyers and photos | Plus | Later | Explicit review and approval before writing. |
| AI-02 | Natural language scheduling and list creation | Plus | Later | No autonomous destructive actions. |
| AI-03 | Local or cloud AI provider adapters | OSF | Later | User chooses provider; no default cloud transfer. |
| AI-04 | Meal/recipe generation and summarization | Plus | Later | Optional provider, disclose data flow. |

## 8. Platform capabilities

| ID | Feature | Target | Notes |
| --- | --- | --- | --- |
| SYS-01 | Single-household setup | MVP | No tenant isolation or household switching. |
| SYS-02 | Independent server and wall display client | MVP | Same-host and LAN deployment. |
| SYS-03 | Local-first native data and provider caching | MVP | Full native functionality when the LAN server is reachable. A disconnected display shows a read-only calendar snapshot that expires 24 hours after the last authorized refresh. |
| SYS-04 | Authentication, restricted display access, secrets | MVP | Admin password, optional protected-action PIN; trusted display ordinary edits, task completion and list updates. |
| SYS-05 | Health, sync status, logs and recovery | MVP | No credentials or event bodies in default logs. |
| SYS-06 | Scheduled backup, restore and portable export | MVP / Next | Nightly encrypted backups, seven successful scheduled copies, and recovery-key verification. See [backup and recovery](../adr/0009-backup-encryption-and-recovery.md). Broader export is deferred. |
| SYS-07 | Documented deployment, updates and rollback | MVP | Compose/browser kiosk and container-free server/display; administrator-controlled updates; AMD64 and ARM64. |
| SYS-08 | API and webhooks | Later | Internal module boundary initially; public contract later. |
| SYS-09 | Secure remote access | Later | No automatic public exposure. |
| SYS-10 | Accessibility and keyboard interaction | MVP | See DESIGN.md. |
| SYS-11 | Optional telemetry | Research | Recommend none initially. |
| SYS-12 | Internationalization | Later | Prepare locale/timezone abstraction early. |
| SYS-13 | Native Linux wall application | MVP | Packaged shared frontend, separate-server support and native installation on AMD64 and ARM64; runtime/package TBD. |

## 9. Proposed release sequence and gates

| Stage | Outcome | Gate |
| --- | --- | --- |
| First prototype | Mock-data month view, widget rails, and event editor at 1920 × 1080 | Review calendar density, rail sizing, and event editing. Verify physical touch, text entry, and wake separately when the reference hardware is ready. |
| Native calendar checkpoint | Paired browser wall display and native event creation | A native event survives server restart. Loss of the LAN server shows the authorized read-only snapshot. |
| Internal A | Calendar foundation | Native calendar, profiles, privacy, Google two-way sync, layout and authentication validated. |
| Internal B | Family organization | Proposed basic chores, routines, lists and meal plans usable offline. |
| Internal C | Connected home and packaging | Optional HA controls, cameras and doorbell overlays; all deployment paths validated on AMD64 and ARM64. |
| v0.1 | Combined public MVP | All three internal slices and PRD MVP acceptance gates pass. |
| v0.2+ | Expanded platform | Additional providers, media, rewards, mobile, portrait and extensions as prioritized. |
| v1.0 | Stable self-hosted release | Security, accessibility, backup/restore, upgrades and documentation gates satisfied. |

The first prototype and native calendar checkpoint are agreed. Internal A through C are the proposed sequence for the rest of v0.1. AI and community executable extensions are post-MVP.

## 10. Material backlog decisions

- O-05/O-05a/O-25: Basic family modules and HA cameras and doorbell overlays are in scope. See [family permissions](../adr/0008-wall-access-to-household-organization.md) and [doorbell behavior](../adr/0010-doorbell-overlays-preserve-work-in-progress.md). Media integration needs live validation. Rewards, parental approval, and recipe workflows are deferred.
- O-06a: Validate the private-LAN OAuth flow, scopes, and token refresh with one connected account and multiple calendars.
- O-07: Resolved: series and single occurrence editing. Provider field fidelity and exception handling require testing.
- O-08/O-08a: Resolved grid and initial widget catalog. Size variants, default layout and overflow rules remain prototype work.
- O-09: Decide post-MVP provider, mobile and multiple display sequencing later.
- O-10: First-party modules confirmed; community SDK trust, licensing and distribution decisions deferred.
- O-15a/O-16/O-17: The [deployment baseline](../adr/0011-linux-deployment-and-release-validation.md) and [backup behavior](../adr/0009-backup-encryption-and-recovery.md) are agreed. The native package format and distribution release still need evaluation and validation.

## 11. Benchmark sources

Reviewed 2026-12-05. Feature tiers can change; these sources describe the competitor, not OpenSkyframe requirements.

- [Skylight Support: Calendar Features](https://skylight.zendesk.com/hc/en-us/articles/48778850390171-Calendar-Features) (updated 2026-04-06).
- [Skylight Support: Calendar Plus](https://skylight.zendesk.com/hc/en-us/articles/57326775089691-Calendar-Plus) (updated 2026-10-16).
- [Skylight Calendar Plus product page](https://myskylight.com/products/calendar-skylight-plus).
- [Skylight Calendar product feature details](https://myskylight.com/products/the-skylight-calendar-pro-149/).
- [Skylight Support: Photo Settings](https://skylight.zendesk.com/hc/en-us/articles/36835919949339-Photo-Settings) (updated 2026-11-24).

See [PRD.md](PRD.md) for functional acceptance and [DESIGN.md](DESIGN.md) for interaction requirements.

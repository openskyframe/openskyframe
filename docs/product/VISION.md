# OpenSkyframe | Product vision

**Status:** Working product draft  
**Date:** 2026-12-05  
**Website:** https://openskyframe.com  
**GitHub:** https://github.com/openskyframe  
**License:** `AGPL-3.0-only`

## 1. Mission

OpenSkyframe is an independent, open-source, self-hosted family command center and alternative to Skylight Calendar. It helps households coordinate schedules, routines and daily life on a shared touchscreen, while giving them control over their hardware, software and data.

The calendar is the product's primary experience. An optional, visually unified Home Assistant dashboard extends it into household control without making smart home infrastructure a prerequisite.

**Your household. Your hardware. Your data.** (Proposed tagline.)

## 2. Confirmed product decisions

The following selections were explicitly approved during product discovery. IDs correspond to the discovery questionnaire.

| ID | Decision |
| --- | --- |
| V02 | Position as both an independent family command center and an open-source Skylight alternative. |
| V03 | Aim to surpass Skylight, not simply reproduce it. |
| V04 | Self-hosted first; optional managed hosting may be considered later. |
| V05 | All first-party software features are free; no feature-paywall subscription. |
| V07 | Home Assistant is optional. |
| V10 | AGPL-3.0-only; do not automatically authorize future versions. |
| F04 | Google Calendar is the first external calendar integration. |
| F05 | Two-way calendar synchronization. |
| F11 | Optional local and cloud AI providers. |
| F13 | Wall display only initially; mobile experience deferred. |
| P01 | One household per installation. |
| P10 | Server and display can run on different machines. |
| D02 | Monthly calendar is the default view. |
| D03 | Configurable widget regions on all four sides. |
| D12 | Landscape first, portrait later. |

### Second-round confirmed decisions

| ID | Decision |
| --- | --- |
| O-05 | MVP includes calendar, family organization and optional Home Assistant dashboard. |
| O-06 | User-provided Google OAuth credentials initially; consider a managed option later. |
| O-11 | Trusted restricted wall display with protected administration. |
| O-12 | Per-calendar public (full details on authorized displays), busy-only and hidden visibility. |
| O-13 | Native calendar plus provider-owned external calendars. |
| O-14 | Full native functionality during internet outages when the local server is reachable. |
| O-08 | Constrained widget grid with configurable sizes. |
| O-19 | Configurable navigation location. |
| O-15 | Both browser kiosk with Docker Compose and native Linux application deployment supported initially; packaging details open. |
| O-10 | First-party modules initially; community SDK later. |

### Third-round confirmed decisions

| ID | Decision |
| --- | --- |
| O-05a | MVP family organization: chores, routines, lists and basic meal planning. |
| O-25 | Home Assistant MVP includes cameras and doorbell overlays in addition to baseline device controls. |
| O-15a | Support both a packaged shared-frontend Linux client with separate server support and a complete container-free native Linux server/display installation, alongside Compose/browser kiosk. |
| O-11a | Administrator password; optional PIN for protected display actions. |
| O-12a | Trusted display permits ordinary calendar edits, task completion and list updates. |
| O-07 | Recurring events: edit individual occurrences and entire series. |
| O-13a | Detect synchronization conflicts and let users resolve them. |
| O-14a | On loss of local server, show read-only last-known calendar with clear disconnected indicator. |
| O-19a | Configurable top or bottom navigation. |
| O-08a | Initial widget catalog: clock, upcoming events, agenda, chores, meals, lists and Home Assistant. |
| O-16 | Automatic scheduled backups and administrator-controlled updates. |
| O-17 | AMD64 and ARM64 supported from MVP. |

All 37 discovery selections across the three rounds are confirmed. Product scope is ready for technical architecture planning; detailed acceptance thresholds and implementation choices remain draft proposals. Native deployment means both the packaged client and container-free server installation, not two independent UI codebases. Architecture must evaluate shared frontend feasibility without choosing a framework in advance. Cameras and doorbell overlays are in scope; locks, garages and alarms are not assumed to be MVP controls. Rewards, parental approval workflows and recipe management are deferred.


Previously established: original greenfield codebase, not a fork of The Burrow; calendar-first experience; Apple Liquid Glass-inspired visual direction; modular add-ons; local-first self-hosting. Reference hardware is an Intel NUC and an ERCGWOP 27-inch 1920 x 1080 touchscreen. Development reference environment is Omarchy; deployment OS and Linux touch compatibility remain unverified.

The [PRD](PRD.md) incorporates the subsequent decisions on calendar access, household organization, recovery, doorbell overlays, and deployment. The [decision records](../adr/) preserve the rationale.

## 3. Audience and jobs to be done

The first public release is for households looking for a shared, glanceable calendar. A self-hoster handles installation and recovery. Ordinary wall use is designed for children, visitors, and adults without a technical background. Home Assistant users are likely early adopters.

| Persona | Job to be done |
| --- | --- |
| Household organizer | See everyone’s schedule, add events and avoid missed commitments. |
| Household member | Understand today’s plans and complete routine activities without a phone. |
| Child | Recognize their own events and complete chores independently. |
| Administrator | Connect calendars, manage display layout, secure settings and recover data. |
| Smart home user | Access selected home controls and contextual status without leaving the calendar unnecessarily. |

The launch audience is confirmed. The personas are working assumptions pending user research.

## 4. Product principles

1. **Calendar first.** The calendar remains the dominant, default surface. Add-ons enrich rather than replace it.
2. **Beautiful and legible.** Use a restrained glass-inspired functional layer over stable, readable content; prioritize touch interaction and glanceability.
3. **Local ownership.** No mandatory vendor account, proprietary device, remote service or internet dependency for native calendar operations.
4. **Open by design.** Original source is developed under AGPL-3.0-only. Preserve license notices and provide corresponding source as required, including for applicable modified network deployments.
5. **No first-party feature paywalls.** Optional third-party services can charge independently. Future managed hosting, if approved, must not gate software features from self-hosters.
6. **Modular, not fragmented.** Calendar, household tools and home controls share interaction patterns and a design system. Optional integrations degrade gracefully when unavailable.
7. **Privacy and safety.** A communal display must not expose secrets, private events or sensitive home actions by default without a deliberate permission model.
8. **Hardware flexibility.** Support the reference display first but avoid binding core software to a specific Linux distribution, processor or touchscreen.

## 5. Differentiation and ambition

Skylight is a feature benchmark, not an implementation or brand template. Functional parity is a long-term target; differentiation is local control, no mandatory subscription, customizable perimeter widgets, optional Home Assistant integration, portability and extensibility.

Do not replicate proprietary visual assets, licensed characters, brand marks or vendor-specific interfaces. Build equivalent household outcomes using original design and code. No dependency on The Burrow is planned.

## 6. Release philosophy

- First public MVP: a reliable wall calendar with native event management, two-way Google Calendar synchronization, family profiles, configurable widgets, household organization and an optional Home Assistant dashboard. Compose/browser kiosk, packaged Linux client and container-free Linux server/display installation must be supported on AMD64 and ARM64. The family slice includes basic chores, routines, lists and meal planning; the Home slice includes cameras and doorbell overlays.
- Internal milestones may deliver calendar, family and connected-home slices sequentially, but none alone satisfies the approved MVP. Later releases expand provider coverage, media, advanced household capabilities and optional AI. See [FEATURES.md](FEATURES.md).
- Mobile access and portrait support are explicitly outside the first release. One installation supports a single household; this does not prevent multiple displays serving that household in the future.
- The first release must not require Home Assistant, AI, a mobile client, or a hosted OpenSkyframe service.

## 7. Success measures (proposed)

- Household members can find today's and next week's plans without assistance.
- A locally created event survives server restart and an internet outage.
- An authorized Google calendar event can be changed from either side and converges without silent data loss.
- The interface remains readable with widgets enabled and can return to calendar-only mode.
- A self-hosted installation can be configured without paid OpenSkyframe features.
- Chores, shared lists and meal plans remain usable during internet outages.
- Adding a Home Assistant connection does not compromise the standalone calendar experience; approved controls and widgets function when the local HA server is reachable.
- All approved deployment paths deliver equivalent core user experience on AMD64 and ARM64. Scheduled backups restore successfully and administrator-controlled updates preserve data.

Quantitative targets and evaluation methods are proposed in [PRD.md](PRD.md); these are not measured results.

## 8. Non-goals for the initial release

Native mobile apps, multi-tenant hosting, a managed cloud service, public social features, untrusted third-party executable add-ons, AI dependency, locks, garage and alarm controls, rewards, parental approval, recipe management and other advanced household or smart home workflows and hardware manufacturing. Do not assume every Skylight capability ships at launch.

## 9. Open policy decisions

| ID | Question | Suggested default, not approved |
| --- | --- | --- |
| O-02 | Contribution and copyright policy? | DCO, no copyright assignment; determine separate SDK/docs/hardware licenses deliberately. |
| O-03 | Managed hosting, donation and sponsorship boundaries? | Donations/sponsorship allowed; optional paid hosting only, no first-party feature gating. |
| O-04 | Brand and trademark policy? | Original logo and identity; check naming conflicts before public launch. |

See [PRD.md](PRD.md) for launch-blocking operational choices and [DESIGN.md](DESIGN.md) for visual choices.

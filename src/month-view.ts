import { createHash } from "node:crypto";
import { escapeHtml } from "./admin-view.ts";
import {
  newWallEventPath, wallCalendarPath, wallCalendarUrl, wallEventDetailsPath, wallEventUrl,
} from "./browser/wall-addresses.ts";
import { wallHooks } from "./browser/wall-markup.ts";
import { isCalendarMonth } from "./calendar-date.ts";
import { householdPeriod, occurrencesIn, type Occurrence, type Period } from "./event-timing.ts";
import type { WallCalendar, WallCalendarEvent } from "./native-calendar.ts";
import { wallScript } from "./wall-view.ts";

// What a wall display is told after its change to an event, to one occurrence of a series, or to an entire series succeeds.
const receipts = {
  saved: "Event saved.",
  deleted: "Event deleted.",
  "occurrence saved": "Occurrence saved.",
  "occurrence cancelled": "Occurrence cancelled.",
  "series saved": "Series saved.",
  "series deleted": "Series deleted.",
};
export type EventReceiptKind = keyof typeof receipts;

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const monthLabel = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "long", timeZone: "UTC" });

function monthLink(date: Date, label: string) {
  const month = date.toISOString().slice(0, 7);
  return isCalendarMonth(month) ? `<a href="${wallCalendarUrl(month)}">${label}</a>` : "";
}

const repeatMarker = '<span role="img" aria-label="Repeats">↻</span>';

// A card is rendered once for each day its occurrence is shown on, so a linked card takes the day to keep its ids unique.
function eventCard(
  { event, startsAt, endsAt, clock, occurrenceDate, replacement }: Occurrence<WallCalendarEvent>, link?: { month: string; date: string },
) {
  const clockTimes = clock ? `
    <time datetime="${escapeHtml(startsAt)}">${clock.start}</time>
    <span aria-hidden="true">–</span>
    <time datetime="${escapeHtml(endsAt)}">${clock.end}</time>` : "All day";
  if (event.visibility === "busy-only") {
    // A busy-only calendar shows time and availability: not that the time is part of a series.
    return `<li><strong>Busy</strong><div class="event-timing">${clockTimes}</div></li>`;
  }
  // The repeat marker: an occurrence of a series carries it, and a single event's card does not.
  const timing = occurrenceDate === undefined ? clockTimes : `${clockTimes} ${repeatMarker}`;
  // A changed occurrence is a complete replacement: the card shows its own title, location and notes, not its series'.
  const shown = replacement && "title" in replacement ? replacement : event;
  const title = escapeHtml(shown.title);
  const details = [shown.location, shown.notes].filter(Boolean).map((value) => `<p>${escapeHtml(value)}</p>`).join("");
  if (!link) {
    return `<li>${details ? `<details><summary>${title}</summary>${details}</details>` : `<strong>${title}</strong>`}
    <div class="event-timing">${timing}</div></li>`;
  }
  const href = escapeHtml(wallEventUrl(wallEventDetailsPath, event.id, link.month, occurrenceDate));
  if (!details) {
    return `<li><strong><a href="${href}">${title}</a></strong>
    <div class="event-timing">${timing}</div></li>`;
  }
  // A link never sits inside a summary: one tap would both follow it and toggle the disclosure.
  // The disclosure is named after its event by reference, so the title is written once.
  // Two occurrences of one series can be shown on the same day, so an occurrence's ids take its own date too.
  const card = occurrenceDate === undefined ? `${event.id}-${link.date}` : `${event.id}-${occurrenceDate}-${link.date}`;
  const titleId = escapeHtml(`event-title-${card}`);
  const disclosureId = escapeHtml(`event-disclosure-${card}`);
  return `<li><strong><a id="${titleId}" href="${href}">${title}</a></strong>
    <div class="event-timing">${timing}</div>
    <details><summary id="${disclosureId}" aria-labelledby="${titleId} ${disclosureId}">Details</summary>${details}</details></li>`;
}

/** The period a wall display's month view shows: every date of one calendar month in the household timezone. */
export function monthPeriod(month: string, householdTimezone: string) {
  const lastDay = new Date(`${month}-01T00:00:00Z`);
  lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
  return householdPeriod(`${month}-01`, lastDay.toISOString().slice(0, 10), householdTimezone);
}

/**
 * The month view of a calendar that was read for the same period, which is one calendar month. Today is the
 * household date the request read when it chose the month, so that the month, the date marked as today and the
 * revision all come from one reading of the clock.
 */
export function wallMonth(period: Period, today: string, calendar: WallCalendar, linkEvents = false) {
  const timezone = period.householdTimezone;
  const shownMonth = period.firstDate.slice(0, 7);
  // Dates in the grid are calendar dates. UTC arithmetic keeps days independent of DST and the server's timezone.
  const firstDay = new Date(`${shownMonth}-01T00:00:00Z`);
  const year = firstDay.getUTCFullYear();
  const month = firstDay.getUTCMonth();
  const offset = firstDay.getUTCDay();
  const dayCount = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const occurrences = occurrencesIn(calendar.events, period);
  const weeks = Array.from({ length: Math.ceil((offset + dayCount) / 7) }, (_, week) => {
    const days = weekdays.map((_, weekday) => {
      const date = new Date(Date.UTC(year, month, week * 7 + weekday - offset + 1));
      if (date.getUTCMonth() !== month) return '<td class="outside"></td>';
      const isoDate = date.toISOString().slice(0, 10);
      const current = isoDate === today ? ' aria-current="date"' : "";
      const cards = occurrences.filter(({ dates }) => dates.includes(isoDate))
        .map((occurrence) => eventCard(occurrence, linkEvents ? { month: shownMonth, date: isoDate } : undefined));
      return `<td><time class="day-number"${current} datetime="${isoDate}">${date.getUTCDate()}</time>
        ${cards.length ? `<ul class="events">${cards.join("")}</ul>` : ""}</td>`;
    });
    return `<tr>${days.join("")}</tr>`;
  });
  const title = monthLabel.format(firstDay);
  const calendarHtml = `
      <table aria-label="${title} calendar">
        <thead><tr>${weekdays.map((day) => `<th scope="col" abbr="${day}">${day.slice(0, 3)}</th>`).join("")}</tr></thead>
        <tbody>${weeks.join("")}</tbody>
      </table>
      ${occurrences.length ? "" : '<p class="empty">No events this month.</p>'}`;
  const calendarRevision = createHash("sha256").update(JSON.stringify({
    period: shownMonth, today, timezone, canEdit: calendar.canEdit, events: occurrences.map(({ event }) => event),
  })).digest("hex");
  return { title, shownMonth, year, month, calendarHtml, calendarRevision };
}

function calendarDocument(title: string, content: string, script: string, guardLiveView = false) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} · OpenSkyframe</title>
  <style>
    :root { color: #142638; background: #e5eff8; font: 16px/1.4 system-ui, sans-serif; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100dvh; padding: clamp(10px, 2.4vw, 36px);
      background: radial-gradient(ellipse at 12% 16%, #bdd2f8, transparent 60%),
        radial-gradient(ellipse at 90% 85%, #c5e9e5, transparent 54%); }
    main { width: min(100%, 1640px); margin: auto; }
    header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px;
      padding: clamp(12px, 2vw, 26px); border: 1px solid #fff; border-radius: 22px;
      background: #f8fbffae; backdrop-filter: blur(20px) saturate(145%);
      box-shadow: inset 0 1px #fff, 0 10px 34px #28466d24; }
    h1 { margin: 0; font-size: clamp(24px, 4vw, 46px); letter-spacing: -.035em; line-height: 1.1; }
    nav { display: flex; flex-wrap: wrap; gap: 6px; }
    nav a, .retry { display: inline-flex; align-items: center; min-width: 48px; min-height: 48px; padding: 0 12px;
      border: 1px solid #7c98b8; border-radius: 100px; background: #fcfdffe6; color: #173e68;
      font-weight: 650; text-decoration: none; box-shadow: inset 0 1px #fff, 0 3px 8px #28466d1a; }
    nav .add-event { color: #fff; background: #1e4e83; }
    nav .add-event:hover { background: #153f6e; }
    .receipt { margin: 4px 0 0; color: #205535; font-weight: 650; }
    nav a:hover, .retry:hover { background: #ecf5ff; }
    .retry[aria-disabled="true"] { border-color: #b7c4d2; background: #e6ecf2; color: #4f6276; box-shadow: none; cursor: default; }
    nav a:focus-visible, .retry:focus-visible { outline: 3px solid #2973af; outline-offset: 2px; }
    .connection { margin: 4px 0 0; color: #405a72; }
    .calendar { overflow: hidden; margin-top: 16px; border: 1px solid #a9bacb; border-radius: 18px; background: #fcfdff; }
    table { width: 100%; table-layout: fixed; border-collapse: collapse; }
    th { padding: 10px 2px; color: #334f69; background: #edf3f9; font-size: .875rem; }
    th:first-child, th:last-child { text-decoration: underline; text-underline-offset: .25em; }
    td { height: clamp(45px, 11vh, 132px); padding: clamp(2px, 1vw, 12px); vertical-align: top; border-top: 1px solid #c3d1df; }
    td + td { border-left: 1px solid #c3d1df; }
    .outside { background: #eef3f8; }
    .day-number { display: grid; place-items: center; width: 1.75em; aspect-ratio: 1; font-variant-numeric: tabular-nums; }
    time[aria-current] { border-radius: 50%; background: #1e4e83; color: #fff; font-weight: 750; }
    .access { margin: 0; color: #405a72; font-weight: 650; }
    .events { margin: 4px 0 0; padding: 0; list-style: none; font-size: .84rem; overflow-wrap: anywhere; }
    .events li { padding: 4px 6px; margin-bottom: 4px; border-radius: 6px; background: #e7eff8; }
    .events summary { min-height: 48px; padding: 12px 0; cursor: pointer; font-weight: 650; }
    .events a { display: flex; align-items: center; min-height: 48px; color: #173e68; text-underline-offset: .15em; }
    .events a:focus-visible, .events summary:focus-visible { outline: 3px solid #2973af; outline-offset: 2px; }
    .events p { margin: 4px 0; white-space: pre-wrap; }
    .event-timing { color: #334f69; }
    .event-timing time { white-space: nowrap; }
    .empty { margin: 0; padding: 12px 16px; border-top: 1px solid #c3d1df; color: #405a72; }
    @media (prefers-reduced-transparency: reduce) { header { background: #f8fbff; backdrop-filter: none; } }
  </style>
  ${guardLiveView ? "<noscript><style>main[hidden]{display:block}</style></noscript>" : ""}
</head>
<body>
  <main${guardLiveView ? " hidden" : ""}>${content}</main>
  ${script}
</body>
</html>`;
}

export function monthPage(
  period: Period, today: string, calendar: WallCalendar, refreshedAt: number, receipt?: EventReceiptKind,
) {
  const { title, shownMonth, year, month, calendarHtml, calendarRevision } = wallMonth(period, today, calendar, true);
  return calendarDocument(title, `
    <header>
      <div>
        <h1>${title}</h1>
        <p class="access">${calendar.canEdit ? "Wall editing permitted" : "Read-only"}</p>
        ${receipt ? `<p class="receipt" role="status">${receipts[receipt]}</p>` : ""}
      </div>
      <nav aria-label="Calendar navigation">
        ${monthLink(new Date(Date.UTC(year, month - 1, 1)), "Previous month")}
        <a href="${wallCalendarPath}">Today</a>
        ${monthLink(new Date(Date.UTC(year, month + 1, 1)), "Next month")}
        ${calendar.canEdit ? `<a class="add-event" href="${newWallEventPath}?month=${shownMonth}">Add event</a>` : ""}
      </nav>
    </header>
    <div class="calendar" ${wallHooks.pairedCalendar}="${shownMonth}" ${wallHooks.refreshedAt}="${refreshedAt}" ${wallHooks.calendarRevision}="${calendarRevision}">${calendarHtml}</div>`,
    `<script>${wallScript}</script>`, true);
}

export function disconnectedMonthPage(script: string) {
  return calendarDocument("Connection lost", `
    <header>
      <div>
        <h1>Connection lost</h1>
        <p class="connection" ${wallHooks.connectionMessage} role="status">The local server is unreachable.</p>
        <p class="connection" ${wallHooks.refresh} hidden>Last refreshed <time></time></p>
      </div>
      <a class="retry" href="${wallCalendarPath}" ${wallHooks.retryWall}>Try again</a>
    </header>
    <div class="calendar" ${wallHooks.snapshotCalendar} hidden></div>`,
    `<script>${script}</script>`);
}

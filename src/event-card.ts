// The card that writes one occurrence for a calendar view: its title, or "Busy" on a busy-only calendar, its timing,
// the repeat marker of an occurrence of a series, its location and notes, and the link to its details. Every calendar
// view writes an occurrence with this card, so that what a card shows is added once and appears in every view.
import { escapeHtml } from "./admin-view.ts";
import { wallEventDetailsPath, wallEventUrl, type CalendarViewAddress } from "./browser/wall-addresses.ts";
import { dateRangeText } from "./calendar-date.ts";
import { allDayLastDate, type Occurrence } from "./event-timing.ts";
import type { WallCalendarEvent } from "./native-calendar.ts";

const repeatMarker = '<span role="img" aria-label="Repeats">↻</span>';

/**
 * An occurrence drawn as a block of a timed region rather than as an entry in a list: the markup hooks that place
 * it, written into its list item as attributes, and the words that say it continues from the day before or into
 * the next, if it does. A block of the week view has room for its title, its timing and the repeat marker alone, and
 * leaves its location out.
 */
export interface Block {
  hooks: string;
  continues?: string;
  withoutLocation?: true;
}

function continues({ continues }: Block) {
  return continues ? `<p class="continues">${continues}</p>` : "";
}

/**
 * One occurrence's card, as a list item. With `link`, a card of a full-detail occurrence links to its details,
 * which lead back to the calendar view `link.returnView`. A card is rendered once for each day its occurrence is shown on, so a linked
 * card takes that day (`link.date`) to keep its ids unique. With `allDayDates`, the card of an all-day occurrence
 * that occupies several dates names its first and last, as a timed one crossing midnight names its dated start and end.
 * With `block`, the card is a block of a timed region: its title, its timing, the repeat marker and its location,
 * with no disclosure and no notes.
 */
export function eventCard(
  { event, startsAt, endsAt, clock, occurrenceDate, replacement }: Occurrence<WallCalendarEvent>, link?: { returnView: CalendarViewAddress; date: string },
  { allDayDates = false, block }: { allDayDates?: boolean; block?: Block } = {},
) {
  const lastDate = allDayLastDate({ endsAt });
  const allDay = allDayDates && lastDate !== startsAt ? `All day, ${dateRangeText(startsAt, lastDate)}` : "All day";
  const clockTimes = clock ? `
    <time datetime="${escapeHtml(startsAt)}">${clock.start}</time>
    <span aria-hidden="true">–</span>
    <time datetime="${escapeHtml(endsAt)}">${clock.end}</time>` : allDay;
  if (event.visibility === "busy-only") {
    // A busy-only calendar shows time and availability: not that the time is part of a series.
    return block
      ? `<li${block.hooks}><strong>Busy</strong><div class="event-timing">${clockTimes}</div>${continues(block)}</li>`
      : `<li><strong>Busy</strong><div class="event-timing">${clockTimes}</div></li>`;
  }
  // The repeat marker: an occurrence of a series carries it, and a single event's card does not.
  const timing = occurrenceDate === undefined ? clockTimes : `${clockTimes} ${repeatMarker}`;
  // A changed occurrence is a complete replacement: the card shows its own title, location and notes, not its series'.
  const shown = replacement && "title" in replacement ? replacement : event;
  const title = escapeHtml(shown.title);
  const details = [shown.location, shown.notes].filter(Boolean).map((value) => `<p>${escapeHtml(value)}</p>`).join("");
  const href = link && escapeHtml(wallEventUrl(wallEventDetailsPath, event.id, link.returnView, occurrenceDate));
  if (block) {
    // A block has no room for a disclosure: it writes its location, and leaves the notes to the event's details.
    const location = shown.location && !block.withoutLocation ? `<p class="location">${escapeHtml(shown.location)}</p>` : "";
    return `<li${block.hooks}><strong>${href ? `<a href="${href}">${title}</a>` : title}</strong>
    <div class="event-timing">${timing}</div>${continues(block)}${location}</li>`;
  }
  if (!link) {
    return `<li>${details ? `<details><summary>${title}</summary>${details}</details>` : `<strong>${title}</strong>`}
    <div class="event-timing">${timing}</div></li>`;
  }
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

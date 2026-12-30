// The card that writes one occurrence for a calendar view: its title, or "Busy" on a busy-only calendar, its timing,
// the repeat marker of an occurrence of a series, the labels of the profiles it is for, its location and notes, and
// the link to its details. Every calendar view writes an occurrence with this card, so that what a card shows is added
// once and appears in every view; the month view writes the one line of it that a date's cell has room for.
import { escapeHtml } from "./admin-view.ts";
import { wallEventDetailsPath, wallEventUrl, type CalendarViewAddress } from "./browser/wall-addresses.ts";
import { continuesWords } from "./browser/wall-markup.ts";
import { dateRangeText, dateWithWeekday } from "./calendar-date.ts";
import { allDayLastDate, minutesInADay, type Occurrence } from "./event-timing.ts";
import { profilesNamed, type HouseholdProfile } from "./household-profiles.ts";
import { shownVersion, type WallCalendarEvent } from "./native-calendar.ts";
import { profileLabels } from "./profiles-view.ts";

const repeatMarker = '<span role="img" aria-label="Repeats">↻</span>';

/**
 * A paragraph of a card, given its text as HTML. It is a paragraph to a screen reader, but not a `<p>`: once a page is
 * painted, Firefox reads the place of every `<p>` on it to tell whether the page suits its Reader View, and each of those in
 * closed Details made it lay the page out again. The thousands of them in a full agenda held the page for 9 seconds.
 */
function paragraph(html: string, className?: string) {
  return `<div ${className ? `class="${className}" ` : ""}role="paragraph">${html}</div>`;
}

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

/** What a part that continues from the day before, or into the next, says in words. */
export function continuesText({ start, end }: { start: number; end: number }, startsBefore: boolean, endsAfter: boolean) {
  const before = startsBefore && start === 0;
  const after = endsAfter && end === minutesInADay;
  if (before && after) return `Continues ${continuesWords.before} and ${continuesWords.after}`;
  if (before) return `Continues ${continuesWords.before}`;
  return after ? `Continues ${continuesWords.after}` : undefined;
}

function continues({ continues }: Block) {
  return continues ? paragraph(continues, "continues") : "";
}

/**
 * One occurrence's card, as a list item, on the date `shown.date`. A card is rendered once for each date its
 * occurrence is shown on, and an occurrence of a series on each date of the series, so its link and its disclosure are
 * named, for a screen reader, with its title, the date it is shown on and the time it starts: that is what tells the
 * entries of one event apart. With `shown.returnView`, a card of a full-detail occurrence links to its details, which
 * lead back to that calendar view. With `allDayDates`, the card of an all-day occurrence that occupies several dates
 * names its first and last, as a timed one crossing midnight names its dated start and end. With `block`, the card is
 * a block of a timed region: its title, its timing, the repeat marker, its profiles and its location, with no
 * disclosure and no notes. With `line`, the card is an entry of the month view: one line, the time it starts, or "All
 * day", with its repeat marker, and its title in its link, with its location, notes and profiles left to its details
 * (#134). `shown.profiles` is every profile of the household, in its order, of which a full-detail card names
 * those its occurrence is for, after its timing.
 */
export function eventCard(
  { event, startsAt, endsAt, clock, occurrenceDate, replacement }: Occurrence<WallCalendarEvent>,
  shown: { date: string; returnView?: CalendarViewAddress; profiles: readonly HouseholdProfile[] },
  { allDayDates = false, block, line = false }: { allDayDates?: boolean; block?: Block; line?: boolean } = {},
) {
  const lastDate = allDayLastDate({ endsAt });
  const allDay = allDayDates && lastDate !== startsAt ? `All day, ${dateRangeText(startsAt, lastDate)}` : "All day";
  const clockTimes = clock ? `
    <time datetime="${escapeHtml(startsAt)}">${clock.start}</time>
    <span aria-hidden="true">–</span>
    <time datetime="${escapeHtml(endsAt)}">${clock.end}</time>` : allDay;
  if (line) {
    const starts = clock ? `<time datetime="${escapeHtml(startsAt)}">${clock.start}</time>` : allDay;
    if (event.visibility === "busy-only") return lineEntry(starts, "Busy");
    const lineTitle = shownVersion(event, replacement).title;
    const repeats = occurrenceDate === undefined ? "" : ` ${repeatMarker}`;
    if (shown.returnView === undefined) return lineEntry(starts + repeats, lineTitle);
    const lineName = `${lineTitle}, ${dateWithWeekday(shown.date)}${clock ? `, starting ${clock.start}` : ""}`;
    return lineEntry(starts + repeats, lineTitle, { href: wallEventUrl(wallEventDetailsPath, event.id, shown.returnView, occurrenceDate), name: lineName });
  }
  if (event.visibility === "busy-only") {
    // A busy-only calendar shows time and availability: not that the time is part of a series.
    const busy = `<strong><span class="event-title">Busy</span></strong><div class="event-timing">${clockTimes}</div>`;
    return block ? `<li${block.hooks}>${busy}${continues(block)}</li>` : `<li>${busy}</li>`;
  }
  // The repeat marker: an occurrence of a series carries it, and a single event's card does not.
  const timing = occurrenceDate === undefined ? clockTimes : `${clockTimes} ${repeatMarker}`;
  // A changed occurrence is a complete replacement: the card shows its own title, location and notes, not its series'.
  const shownEvent = shownVersion(event, replacement);
  const { title: shownTitle, location, notes } = shownEvent;
  // Who it is for, after its timing: a changed occurrence is for its own profiles, not its series'.
  const labels = profileLabels(profilesNamed(shown.profiles, shownEvent.profiles));
  const shownOn = `${dateWithWeekday(shown.date)}${clock ? `, starting ${clock.start}` : ""}`;
  // The name is given whole as a label: Firefox reads a space into a name between a title and text hidden after it.
  const name = escapeHtml(`${shownTitle}, ${shownOn}`);
  const title = `<span class="event-title">${escapeHtml(shownTitle)}</span>`;
  const linked = shown.returnView === undefined ? title
    : `<a href="${escapeHtml(wallEventUrl(wallEventDetailsPath, event.id, shown.returnView, occurrenceDate))}" aria-label="${name}">${title}</a>`;
  if (block) {
    // A block has no room for a disclosure: it writes its location, and leaves the notes to the event's details.
    const where = location && !block.withoutLocation ? paragraph(escapeHtml(location), "location") : "";
    return `<li${block.hooks}><strong>${linked}</strong>
    <div class="event-timing">${timing}</div>${continues(block)}${labels}${where}</li>`;
  }
  const details = [location, notes].filter(Boolean).map((value) => paragraph(escapeHtml(value))).join("");
  // A link never sits inside a summary: one tap would both follow it and toggle the disclosure.
  if (!details) return `<li><strong>${linked}</strong>
    <div class="event-timing">${timing}</div>${labels}</li>`;
  return `<li><strong>${linked}</strong>
    <div class="event-timing">${timing}</div>${labels}
    <details><summary aria-label="${name} Details">Details</summary>${details}</details></li>`;
}

/**
 * The one line of an entry of the month view: its title, and when it starts, which the stylesheet draws before it. With
 * `link`, the title is the link to its details, named as a card's is, and the link lies under the whole line, as a
 * card's lies under its timing, so that the words it shows are the start of its name.
 */
function lineEntry(starts: string, title: string, link?: { href: string; name: string }) {
  const words = `<span class="event-title">${escapeHtml(title)}</span>`;
  const linked = link ? `<a href="${escapeHtml(link.href)}" aria-label="${escapeHtml(link.name)}">${words}</a>` : words;
  return `<li><strong>${linked}</strong><span class="event-timing">${starts}</span></li>`;
}

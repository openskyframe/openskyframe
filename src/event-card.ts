// The card that writes one occurrence for a calendar view: its title, or "Busy" on a busy-only calendar, its timing,
// the repeat marker of an occurrence of a series, the labels of the profiles it is for, its location and notes, and
// the link to its details. Every calendar view writes an occurrence with this card, so that what a card shows is added
// once and appears in every view.
import { escapeHtml } from "./admin-view.ts";
import { wallEventDetailsPath, wallEventUrl, type CalendarViewAddress } from "./browser/wall-addresses.ts";
import { dateRangeText, dateWithWeekday } from "./calendar-date.ts";
import { allDayLastDate, minutesInADay, type Occurrence } from "./event-timing.ts";
import { profilesNamed, type HouseholdProfile } from "./household-profiles.ts";
import { shownVersion, type WallCalendarEvent } from "./native-calendar.ts";
import { profileLabels } from "./profiles-view.ts";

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

/** What a part that continues from the day before, or into the next, says in words. */
export function continuesText({ start, end }: { start: number; end: number }, startsBefore: boolean, endsAfter: boolean) {
  const before = startsBefore && start === 0;
  const after = endsAfter && end === minutesInADay;
  if (before && after) return "Continues from the day before and into the next day";
  if (before) return "Continues from the day before";
  return after ? "Continues into the next day" : undefined;
}

function continues({ continues }: Block) {
  return continues ? `<p class="continues">${continues}</p>` : "";
}

/**
 * One occurrence's card, as a list item, on the date `shown.date`. A card is rendered once for each date its
 * occurrence is shown on, and an occurrence of a series on each date of the series, so its link and its disclosure are
 * named, for a screen reader, with its title, the date it is shown on and the time it starts: that is what tells the
 * entries of one event apart. With `shown.returnView`, a card of a full-detail occurrence links to its details, which
 * lead back to that calendar view. With `allDayDates`, the card of an all-day occurrence that occupies several dates
 * names its first and last, as a timed one crossing midnight names its dated start and end. With `block`, the card is
 * a block of a timed region: its title, its timing, the repeat marker, its profiles and its location, with no
 * disclosure and no notes. `shown.profiles` is every profile of the household, in its order, of which a full-detail
 * card names those its occurrence is for, after its timing.
 */
export function eventCard(
  { event, startsAt, endsAt, clock, occurrenceDate, replacement }: Occurrence<WallCalendarEvent>,
  shown: { date: string; returnView?: CalendarViewAddress; profiles: readonly HouseholdProfile[] },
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
    const where = location && !block.withoutLocation ? `<p class="location">${escapeHtml(location)}</p>` : "";
    return `<li${block.hooks}><strong>${linked}</strong>
    <div class="event-timing">${timing}</div>${continues(block)}${labels}${where}</li>`;
  }
  const details = [location, notes].filter(Boolean).map((value) => `<p>${escapeHtml(value)}</p>`).join("");
  // A link never sits inside a summary: one tap would both follow it and toggle the disclosure.
  if (!details) return `<li><strong>${linked}</strong>
    <div class="event-timing">${timing}</div>${labels}</li>`;
  return `<li><strong>${linked}</strong>
    <div class="event-timing">${timing}</div>${labels}
    <details><summary aria-label="${name} Details">Details</summary>${details}</details></li>`;
}

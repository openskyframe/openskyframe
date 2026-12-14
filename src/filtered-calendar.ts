// What a calendar view draws of a wall calendar under the wall display's profile filter: the occurrences of its view
// period that the filter shows, the words that say what it hides, the message of a view period with nothing drawn,
// and what the calendar's revision covers of the profiles and the filter. Every calendar view draws its occurrences
// through it, so that the month, week, day and agenda views agree on what the filter shows and say it the same way.
import { escapeHtml } from "./admin-view.ts";
import { occurrencesIn, type Occurrence, type Period } from "./event-timing.ts";
import { profilesNamed } from "./household-profiles.ts";
import type { WallCalendar, WallCalendarEvent } from "./native-calendar.ts";
import { hidesAnything, shownUnderFilter, showsEveryone } from "./profile-filter.ts";

/**
 * The occurrences of a view period after recurrence expansion: every one of them (`inPeriod`), and those the wall
 * display's profile filter shows (`occurrences`), which are all the view draws.
 */
export interface FilteredOccurrences {
  inPeriod: Occurrence<WallCalendarEvent>[];
  occurrences: Occurrence<WallCalendarEvent>[];
}

export function filteredOccurrences(calendar: WallCalendar, period: Period): FilteredOccurrences {
  const filter = calendar.filter ?? showsEveryone;
  const inPeriod = occurrencesIn(calendar.events, period);
  // The display's profile filter, applied after recurrence expansion and before anything is rendered.
  return { inPeriod, occurrences: inPeriod.filter((occurrence) => shownUnderFilter(occurrence, filter)) };
}

/**
 * The words that say what the display's profile filter hides, in the household's order with the events with no
 * profile last, or nothing when it hides nothing. They are part of the calendar, so the snapshot carries them.
 */
export function filterStatus({ profiles = [], filter = showsEveryone }: WallCalendar) {
  const hidden = [
    // In the household's order, with a profile the household no longer has left out.
    ...profilesNamed(profiles, filter.hiddenProfiles).map(({ name }) => `events for ${escapeHtml(name)}`),
    ...(filter.hidesNoProfile ? ["events with no profile"] : []),
  ];
  return hidden.length ? `
      <p class="profile-filter-status">Hidden: ${hidden.join("; ")}.</p>` : "";
}

/**
 * What a view period with nothing drawn says, or nothing when it draws an occurrence: "No events this month.", or
 * "No events shown this month." when the period has occurrences and the filter hides every one. `when` names the
 * view period as the sentence does: "this month", "this week", "on this day" or "in these four weeks".
 */
export function emptyMessage({ inPeriod, occurrences }: FilteredOccurrences, when: string) {
  if (occurrences.length) return "";
  return `<p class="empty">No events${inPeriod.length ? " shown" : ""} ${when}.</p>`;
}

/**
 * What a calendar revision covers of the profiles and the filter, spread last into what the calendar was drawn from.
 * The profiles are covered whole, so that a rename, a new colour or another order brings an open view up to date,
 * and so is what the filter hides, when it hides anything, with whether the view period has any occurrence at all,
 * which decides the message of a view period the filter empties. Nothing for a household without profiles and a
 * filter that hides nothing, so that such a calendar's revision is what it was before there were profiles.
 */
export function filterRevision({ profiles = [], filter = showsEveryone }: WallCalendar, { inPeriod }: FilteredOccurrences) {
  return {
    ...(profiles.length ? { profiles } : {}),
    ...(hidesAnything(filter)
      ? { hidden: { profiles: filter.hiddenProfiles, noProfile: filter.hidesNoProfile, anyInPeriod: inPeriod.length > 0 } } : {}),
  };
}

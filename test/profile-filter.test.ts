// The rule that says whether an occurrence is shown under a wall display's profile filter, as a table: the interface
// that every calendar view calls after recurrence expansion and before rendering.
import assert from "node:assert/strict";
import { test } from "node:test";
import { shownUnderFilter, type ProfileFilter } from "../src/profile-filter.ts";
import type { WallCalendarEvent } from "../src/native-calendar.ts";

const parent = "parent-id";
const teen = "teen-id";
const grandparent = "grandparent-id";

const timing = { kind: "timed", startsAt: "2027-06-10T21:00:00.000Z", endsAt: "2027-06-10T22:00:00.000Z" } as const;
const details = { title: "Lesson", notes: "", location: "" };

function event(profiles?: string[]): WallCalendarEvent {
  return { visibility: "public", id: "event", ...timing, ...details, ...(profiles ? { profiles } : {}) };
}

/** An occurrence of a series for the series' profiles, changed and replaced by one for its own. */
function changed(seriesProfiles: string[] | undefined, ownProfiles: string[] | undefined) {
  return {
    event: event(seriesProfiles),
    replacement: { startsAt: timing.startsAt, endsAt: timing.endsAt, ...details, ...(ownProfiles ? { profiles: ownProfiles } : {}) },
  };
}

const occurrences = {
  "no profile": { event: event() },
  "for Teen": { event: event([teen]) },
  "for Parent and Teen": { event: event([parent, teen]) },
  "changed to Teen from a series for Parent": changed([parent], [teen]),
  "changed to no profile from a series for Teen": changed([teen], undefined),
  "busy-only": { event: { visibility: "busy-only", ...timing } as WallCalendarEvent },
  // A changed occurrence of a busy-only calendar carries its timing alone.
  "busy-only, changed": { event: { visibility: "busy-only", ...timing } as WallCalendarEvent, replacement: { startsAt: timing.startsAt, endsAt: timing.endsAt } },
};

const filters: Record<string, ProfileFilter> = {
  "nothing hidden": { hiddenProfiles: [], hidesNoProfile: false },
  "Teen hidden": { hiddenProfiles: [teen], hidesNoProfile: false },
  "events with no profile hidden": { hiddenProfiles: [], hidesNoProfile: true },
  "everything hidden": { hiddenProfiles: [parent, teen, grandparent], hidesNoProfile: true },
};

const shown = true;
const hidden = false;
const table: Record<keyof typeof occurrences, Record<keyof typeof filters, boolean>> = {
  "no profile": { "nothing hidden": shown, "Teen hidden": shown, "events with no profile hidden": hidden, "everything hidden": hidden },
  "for Teen": { "nothing hidden": shown, "Teen hidden": hidden, "events with no profile hidden": shown, "everything hidden": hidden },
  "for Parent and Teen": { "nothing hidden": shown, "Teen hidden": shown, "events with no profile hidden": shown, "everything hidden": hidden },
  "changed to Teen from a series for Parent": {
    "nothing hidden": shown, "Teen hidden": hidden, "events with no profile hidden": shown, "everything hidden": hidden,
  },
  "changed to no profile from a series for Teen": {
    "nothing hidden": shown, "Teen hidden": shown, "events with no profile hidden": hidden, "everything hidden": hidden,
  },
  "busy-only": { "nothing hidden": shown, "Teen hidden": shown, "events with no profile hidden": shown, "everything hidden": shown },
  "busy-only, changed": { "nothing hidden": shown, "Teen hidden": shown, "events with no profile hidden": shown, "everything hidden": shown },
};

for (const [occurrenceName, row] of Object.entries(table)) {
  for (const [filterName, expected] of Object.entries(row)) {
    test(`an occurrence ${occurrenceName} is ${expected ? "shown" : "hidden"} with ${filterName}`, () => {
      assert.equal(shownUnderFilter(occurrences[occurrenceName as keyof typeof occurrences], filters[filterName]), expected);
    });
  }
}

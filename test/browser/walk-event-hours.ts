// When the walk's event for the widget profile labels takes place (touch-target-walk.ts): in progress at `instant`,
// so that Up next and the agenda both show it, and inside the household's date at `instant` whatever the time of day,
// so that neither widget meets an event that crosses midnight. It reads no clock, so that
// test/walk-event-hours.test.ts can give it any instant.
import { householdDateAt } from "../../src/browser/widget-entries.ts";
import { householdPeriod } from "../../src/event-timing.ts";

const minute = 60 * 1000;
const hour = 60 * minute;
/** The least time the event has left when it is stored: the walk measures the state it shows well within it. */
const leastLeft = 2 * minute;

/**
 * Two hours that hold `instant`: an hour either side of it, shifted later within an hour after midnight and earlier
 * within an hour before it. Within `leastLeft` of midnight there are none: `notBefore` is that midnight, after which
 * the walk asks again.
 */
export function eventInProgressAt(instant: number, householdTimezone: string): { startsAt: string; endsAt: string } | { notBefore: string } {
  const today = householdDateAt(instant, householdTimezone);
  const day = householdPeriod(today, today, householdTimezone);
  const [dayStarts, dayEnds] = [Date.parse(day.startsAt), Date.parse(day.endsAt)];
  if (dayEnds - instant < leastLeft) return { notBefore: day.endsAt };
  const endsAt = Math.min(instant + hour, dayEnds);
  const startsAt = Math.max(Math.min(instant - hour, endsAt - 2 * hour), dayStarts);
  return { startsAt: new Date(startsAt).toISOString(), endsAt: new Date(endsAt).toISOString() };
}

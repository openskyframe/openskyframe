// In an event editor, moves an all-day event's last day with its first day, so that the event keeps its length.
// Browser source (ADR-0013).

type DayField = { value: string; addEventListener(type: "change" | "input", listener: () => void): void };

export type AllDayDays = {
  /** The "First day" field. Its value is a calendar date, or something else while a person is changing it. */
  firstDay: DayField;
  /** The "Last day" field: the last calendar date the event occupies. */
  lastDay: { value: string };
  /** Calls the listener each time the page is shown, including when the browser restores it with its fields filled. */
  whenPageShown(listener: () => void): void;
};

const millisecondsInADay = 24 * 60 * 60 * 1000;

/** The count of days to a calendar date, or undefined for anything that is not one. */
function dayCountOfCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const instant = Date.parse(value);
  return Number.isFinite(instant) && new Date(instant).toISOString().slice(0, 10) === value ? instant / millisecondsInADay : undefined;
}

export function keepAllDayLength({ firstDay, lastDay, whenPageShown }: AllDayDays) {
  // The first day the last day was last measured from. An emptied or half-typed first day does not replace it,
  // so the next valid first day still moves the last day by the length the event had.
  let knownFirstDay: number | undefined;
  function readFirstDay() {
    knownFirstDay = dayCountOfCalendarDate(firstDay.value) ?? knownFirstDay;
  }

  function moveLastDay() {
    const from = knownFirstDay;
    const to = dayCountOfCalendarDate(firstDay.value);
    if (to === undefined) return;
    knownFirstDay = to;
    const last = dayCountOfCalendarDate(lastDay.value);
    if (from === undefined || last === undefined || to === from) return;
    const moved = new Date((last + to - from) * millisecondsInADay).toISOString().slice(0, 10);
    // A date outside the years a date field holds is not written: the server then says what is wrong with the days.
    if (dayCountOfCalendarDate(moved) !== undefined) lastDay.value = moved;
  }

  // A date field tells of a change by either event, depending on how the date was entered. Hearing the second
  // one moves nothing, because the first day is then where it was last read.
  firstDay.addEventListener("change", moveLastDay);
  firstDay.addEventListener("input", moveLastDay);
  whenPageShown(readFirstDay);
  readFirstDay();
}

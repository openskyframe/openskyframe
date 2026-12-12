// The clock widget (`clock`): the date in the household timezone as the server writes it, and the time while the wall
// display's script runs (browser/wall-clock.ts), following the server's clock. Tapping it returns to today.
import { escapeHtml } from "./page-shell.ts";
import { wallCalendarPath } from "./browser/wall-addresses.ts";
import { householdClockReading } from "./browser/wall-clock.ts";
import { wallHooks } from "./browser/wall-markup.ts";
import type { WidgetType } from "./wall-widgets.ts";

const tapReturnsToToday = "tapReturnsToToday";

export const clockWidget: WidgetType = {
  type: "clock",
  title: "Clock",
  fits: { column: { small: 1, medium: 2 }, row: { small: 2 } },
  options: [{ name: tapReturnsToToday, label: "Tap returns to today", kind: "switch", default: "on" }],
  available: () => true,
  keptWhileDisconnected: true,
  examples: [{ state: "ready" }, { state: "ready", options: { [tapReturnsToToday]: "off" } }],
  render({ options, householdTimezone, now }) {
    const { date, isoDate } = householdClockReading(now, householdTimezone);
    const face = `<time class="clock-time" ${wallHooks.clockTime} hidden></time>`
      + `<time class="clock-date" ${wallHooks.clockDate} datetime="${isoDate}">${escapeHtml(date)}</time>`;
    const clock = `${wallHooks.clock}="${escapeHtml(householdTimezone)}" ${wallHooks.clockShows}="date"`;
    // The calendar's current month: the address with no month in it, as the calendar's own Today is.
    const content = options[tapReturnsToToday] === "on"
      ? `<a class="clock" href="${wallCalendarPath}" ${clock}>${face}</a>`
      : `<div class="clock" ${clock}>${face}</div>`;
    return { state: "ready", content };
  },
};

// The page that shows, adds, edits or deletes an event: a panel over the calendar view it leads back to, which the server draws
// behind it (ADR-0028). Every answer to an event form is one of these pages, a refused one and the review of a series edit
// among them, so the calendar is behind each. In a browser without scripts the stylesheet draws the page as a sheet of
// its own, with no calendar.
import { calendarViewMark, calendarViewMarked, type CalendarViewAddress } from "./browser/wall-addresses.ts";
import { wallHooks } from "./browser/wall-markup.ts";
import { pageDocument, stylesheetFirst } from "./page-shell.ts";
import { wallScript } from "./wall-view.ts";

const opens = `<div class="wall-calendar" ${wallHooks.calendarBehind}="`;
// Nothing behind the panel takes focus or a press, and a screen reader meets none of it.
const closes = '" inert aria-hidden="true">';

/**
 * The panel's page. `messages` stay under the heading. `content` is one element, the form or the event's details: it holds
 * what scrolls, in an element with the class `panel-fields`, and then its buttons. The calendar's place is empty until
 * `withCalendarBehind` fills it.
 */
export function eventPanelPage(title: string, returnView: CalendarViewAddress, { messages = "", content }: { messages?: string; content: string }) {
  return pageDocument({
    title, layout: "over-calendar", head: `<script>${stylesheetFirst}</script>`,
    body: `<div class="sheet"><main ${wallHooks.eventPanel}><p class="brand">OpenSkyframe</p><section><h1>${title}</h1>
    ${messages}
    ${content}</section></main></div>
${opens}${calendarViewMark(returnView)}${closes}</div>
  <script>${wallScript}</script>
`,
  });
}

/**
 * The page with its calendar view drawn behind the panel, by `draw`, which is told the view. A page without a panel is
 * returned as it is. Text that somebody typed cannot be taken for the calendar's place: a page writes it escaped.
 */
export function withCalendarBehind(page: string, draw: (view: CalendarViewAddress) => string) {
  const place = page.indexOf(opens);
  if (place === -1) return page;
  const mark = place + opens.length;
  const end = page.indexOf(closes, mark);
  const contents = end + closes.length;
  return page.slice(0, contents) + draw(calendarViewMarked(page.slice(mark, end))) + page.slice(contents);
}

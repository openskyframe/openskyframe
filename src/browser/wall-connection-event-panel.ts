// What a form about an event and an event's details have in common as pages in an event panel (ADR-0028): the calendar
// behind the panel is as the server last said it is.
// Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import type { SnapshotReply } from "./snapshot-reply.ts";
import type { CalendarViewAddress } from "./wall-addresses.ts";
import type { EventPanel, WallClock } from "./wall-connection.ts";

/**
 * Keeps the calendar behind `panel`, which is that of `returnView`, as the snapshot replies say. Nothing is drawn behind a
 * page that `isHeld`: it would be on screen again, with whatever the calendar says by the time the page is replaced.
 */
export function calendarBehind(panel: EventPanel, returnView: CalendarViewAddress, clock: WallClock, isHeld: () => boolean) {
  // The revision of the calendar that is there. Undefined while none is.
  let shown = panel.calendarRevision;
  return {
    /** What the household may see of the calendar can have changed, besides what is in it. */
    follow({ revision, title, calendarHtml, perimeterHtml, refreshedAt }: SnapshotReply) {
      if (revision === shown || isHeld()) return;
      panel.showCalendar({ shows: returnView, title, calendarHtml, perimeterHtml, refreshedAt, displayTimeAtRefresh: clock.now() });
      shown = revision;
    },
    mayNotBeShown() {
      shown = undefined;
      panel.hideCalendar();
    },
  };
}

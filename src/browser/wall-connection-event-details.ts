// The event details page's part in the connection behaviour: it replaces itself when the event, or what the wall
// display may do with it, is no longer what the page was rendered for. In its panel (ADR-0028) it keeps the calendar
// behind it current, and closes on that calendar.
// Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import {
  calendarViewParameters, calendarViewUrl, disconnectedCalendarViewUrl, occurrenceParameter, returnViewOf,
} from "./wall-addresses.ts";
import { calendarBehind } from "./wall-connection-event-panel.ts";
import { keepLivePageCurrent } from "./wall-connection-live-page.ts";
import type { SnapshotStore } from "./calendar-snapshot.ts";
import type { EventDetailsView, WallDisplayAdapters } from "./wall-connection.ts";

export function connectEventDetailsView(adapters: WallDisplayAdapters, snapshots: SnapshotStore, view: EventDetailsView) {
  // The snapshot the page keeps, and the pages it leaves for, are those of the view it leads back to.
  const returnView = returnViewOf(view);
  const { panel } = view;
  const behind = panel && calendarBehind(panel, returnView, adapters.clock, () => live.isHeld());
  const live = keepLivePageCurrent(adapters, snapshots, {
    snapshotQuery: () => ({
      ...calendarViewParameters(returnView), event: view.event, revision: view.revision,
      ...(view.occurrence === undefined ? {} : { [occurrenceParameter]: view.occurrence }),
    }),
    afterReply(reply) {
      // A form of the event that was closed before may have left a draft of it.
      if (reply.eventState === "missing") panel?.discardDraft("gone");
      if (reply.eventState === "restricted") {
        panel?.discardDraft("not shown");
        return { goTo: calendarViewUrl(returnView) };
      }
      // The page was rendered for another state of the event: the server's current answer replaces it.
      if (reply.eventState !== "current" || reply.canEdit !== view.canEdit) return "reload";
      behind?.follow(reply);
      return "stay";
    },
    afterConnectionLoss: () => ({ goTo: disconnectedCalendarViewUrl(returnView) }),
    ...(behind ? { calendarMayNotBeShown: behind.mayNotBeShown } : {}),
  });
  // Nothing is typed into the details: however they are closed, a draft of a form of the event stays as it is.
  panel?.onDismiss(() => {
    if (!live.isLeaving()) live.leave(calendarViewUrl(returnView), true, panel.close);
  });
}

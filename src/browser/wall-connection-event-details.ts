// The event details page's part in the connection behaviour: it replaces itself when the event, or what the wall
// display may do with it, is no longer what the page was rendered for.
// Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import {
  calendarViewParameters, calendarViewUrl, disconnectedCalendarViewUrl, occurrenceParameter, returnViewOf,
} from "./wall-addresses.ts";
import { keepLivePageCurrent } from "./wall-connection-live-page.ts";
import type { SnapshotStore } from "./calendar-snapshot.ts";
import type { EventDetailsView, WallDisplayAdapters } from "./wall-connection.ts";

export function connectEventDetailsView(adapters: WallDisplayAdapters, snapshots: SnapshotStore, view: EventDetailsView) {
  // The snapshot the page keeps, and the pages it leaves for, are those of the view it leads back to.
  const returnView = returnViewOf(view);
  keepLivePageCurrent(adapters, snapshots, {
    snapshotQuery: () => ({
      ...calendarViewParameters(returnView), event: view.event, revision: view.revision,
      ...(view.occurrence === undefined ? {} : { [occurrenceParameter]: view.occurrence }),
    }),
    afterReply(reply) {
      if (reply.eventState === "restricted") return { goTo: calendarViewUrl(returnView) };
      // The page was rendered for another state of the event: the server's current answer replaces it.
      return reply.eventState === "current" && reply.canEdit === view.canEdit ? "stay" : "reload";
    },
    afterConnectionLoss: () => ({ goTo: disconnectedCalendarViewUrl(returnView) }),
  });
}

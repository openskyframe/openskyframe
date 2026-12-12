// A live calendar view's part in the connection behaviour, whatever its kind: it keeps its own calendar as the
// disconnected calendar snapshot before anyone sees it, and replaces itself when the server's calendar is no longer
// the one it shows. Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import { snapshotLifetime } from "./calendar-snapshot.ts";
import { calendarViewParameters, disconnectedCalendarViewUrl } from "./wall-addresses.ts";
import { keepLivePageCurrent } from "./wall-connection-live-page.ts";
import type { SnapshotStore } from "./calendar-snapshot.ts";
import type { CalendarView, WallDisplayAdapters } from "./wall-connection.ts";

export function connectCalendarView(adapters: WallDisplayAdapters, snapshots: SnapshotStore, view: CalendarView) {
  const { page } = adapters;
  const parameters = calendarViewParameters(view.shows);

  keepLivePageCurrent(adapters, snapshots, {
    snapshotQuery: () => ({ ...parameters }),
    /** Keeps the page's own calendar before anyone sees it. */
    async open() {
      const retained = await snapshots.keep({
        version: 1,
        title: view.title,
        ...parameters,
        calendarHtml: view.calendarHtml,
        perimeterHtml: view.perimeterHtml,
        refreshedAt: view.refreshedAt,
        expiresAt: view.refreshedAt + snapshotLifetime,
        appearance: page.appearance(),
      }, view.requestedAt, true);
      // A page older than the disconnection is not the display's current authorization.
      if (!retained && snapshots.wasDisconnected()) {
        page.goTo(disconnectedCalendarViewUrl(view.shows));
        return false;
      }
      page.reveal();
      return true;
    },
    afterReply: (reply) => reply.revision === view.revision ? "stay" : "reload",
    afterConnectionLoss: () => ({ goTo: disconnectedCalendarViewUrl(view.shows) }),
  });
}

// The live month view's part in the connection behaviour: it keeps its own calendar as the disconnected calendar
// snapshot before anyone sees it, and replaces itself when the server's calendar is no longer the one it shows.
// Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import { snapshotLifetime } from "./calendar-snapshot.ts";
import { disconnectedCalendarUrl } from "./wall-addresses.ts";
import { keepLivePageCurrent } from "./wall-connection-live-page.ts";
import type { SnapshotStore } from "./calendar-snapshot.ts";
import type { MonthView, WallDisplayAdapters } from "./wall-connection.ts";

export function connectMonthView(adapters: WallDisplayAdapters, snapshots: SnapshotStore, view: MonthView) {
  const { page } = adapters;

  keepLivePageCurrent(adapters, snapshots, {
    snapshotQuery: () => ({ month: view.month }),
    /** Keeps the page's own calendar before anyone sees it. */
    async open(canWorkDisconnected) {
      if (canWorkDisconnected) {
        const retained = await snapshots.keep({
          version: 1,
          title: view.title,
          month: view.month,
          calendarHtml: view.calendarHtml,
          refreshedAt: view.refreshedAt,
          expiresAt: view.refreshedAt + snapshotLifetime,
        }, view.requestedAt, true);
        // A page older than the disconnection is not the display's current authorization.
        if (!retained && snapshots.wasDisconnected()) {
          page.goTo(disconnectedCalendarUrl(view.month));
          return false;
        }
      } else {
        await snapshots.clearDisconnected();
      }
      page.reveal();
      return true;
    },
    afterReply: (reply) => reply.revision === view.revision ? "stay" : "reload",
    afterConnectionLoss: () => ({ goTo: disconnectedCalendarUrl(view.month) }),
  });
}

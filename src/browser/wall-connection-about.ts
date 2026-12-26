// The About page's part in the connection behaviour, as a paired wall display is sent it: it stays while the server
// answers, and leaves for the disconnected calendar page when the server is lost, as every wall page that is not the
// calendar and holds no draft does, as ruled. When the server answers again, that page returns to the
// calendar, never to the About page.
// Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import { carriedSnapshotParameters, disconnectedCalendarViewUrl } from "./wall-addresses.ts";
import { keepLivePageCurrent } from "./wall-connection-live-page.ts";
import type { SnapshotStore } from "./calendar-snapshot.ts";
import type { AboutView, WallDisplayAdapters } from "./wall-connection.ts";

export function connectAboutView(adapters: WallDisplayAdapters, snapshots: SnapshotStore, view: AboutView) {
  keepLivePageCurrent(adapters, snapshots, {
    // The snapshot reply says nothing of the About page: that the server answers is all it tells. It is asked about
    // the calendar view the wall left, so that the snapshot kept stays of that view.
    snapshotQuery: () => carriedSnapshotParameters(view.returnView),
    afterReply: () => "stay",
    afterConnectionLoss: () => ({ goTo: disconnectedCalendarViewUrl(view.returnView) }),
  });
}

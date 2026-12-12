// A confirmation about a shared list's part in the connection behaviour: it stays while the server answers, and
// leaves for the disconnected calendar page when the server is lost. It holds no draft to keep through an outage: the
// administrator password typed into the deletion confirmation is not one, and goes with the page.
// Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import { carriedSnapshotParameters, disconnectedCalendarViewUrl } from "./wall-addresses.ts";
import { keepLivePageCurrent } from "./wall-connection-live-page.ts";
import type { SnapshotStore } from "./calendar-snapshot.ts";
import type { ListsConfirmationView, WallDisplayAdapters } from "./wall-connection.ts";

export function connectListsConfirmationView(adapters: WallDisplayAdapters, snapshots: SnapshotStore, view: ListsConfirmationView) {
  keepLivePageCurrent(adapters, snapshots, {
    // The snapshot reply says nothing about a list: that the server answers is all it tells. It is asked about the
    // calendar view the wall left, so that the snapshot kept stays of that view.
    snapshotQuery: () => carriedSnapshotParameters(view.returnView),
    afterReply: () => "stay",
    // The disconnected page of the view the wall left.
    afterConnectionLoss: () => ({ goTo: disconnectedCalendarViewUrl(view.returnView) }),
  });
}

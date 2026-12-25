// A confirmation about a shared list's part in the connection behaviour, which the chores page shares: it stays while
// the server answers, and leaves for the disconnected calendar page when the server is lost. Neither holds a draft to
// keep through an outage: the administrator password typed into the deletion confirmation is not one, and goes with
// the page.
// Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import { carriedCalendarUrl, carriedSnapshotParameters, disconnectedCalendarViewUrl } from "./wall-addresses.ts";
import { keepLivePageCurrent } from "./wall-connection-live-page.ts";
import type { SnapshotStore } from "./calendar-snapshot.ts";
import type { ChoresView, ListsConfirmationView, WallDisplayAdapters } from "./wall-connection.ts";

export function connectListsConfirmationView(adapters: WallDisplayAdapters, snapshots: SnapshotStore, view: ListsConfirmationView | ChoresView) {
  keepLivePageCurrent(adapters, snapshots, {
    // The snapshot reply says nothing about a list or a chore: that the server answers is all it tells. It is asked about the
    // calendar view the wall left, so that the snapshot kept stays of that view.
    snapshotQuery: () => carriedSnapshotParameters(view.returnView),
    afterReply: () => "stay",
    // The page can be the answer to a post that was refused.
    insteadOfReload: carriedCalendarUrl(view.returnView),
    // The disconnected page of the view the wall left.
    afterConnectionLoss: () => ({ goTo: disconnectedCalendarViewUrl(view.returnView) }),
  });
}

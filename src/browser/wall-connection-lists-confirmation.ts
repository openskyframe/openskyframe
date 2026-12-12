// A confirmation about a shared list's part in the connection behaviour: it stays while the server answers, and
// leaves for the disconnected calendar page when the server is lost. It holds no draft to keep through an outage: the
// administrator password typed into the deletion confirmation is not one, and goes with the page.
// Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import { disconnectedCalendarViewUrl } from "./wall-addresses.ts";
import { keepLivePageCurrent } from "./wall-connection-live-page.ts";
import type { SnapshotStore } from "./calendar-snapshot.ts";
import type { WallDisplayAdapters } from "./wall-connection.ts";

export function connectListsConfirmationView(adapters: WallDisplayAdapters, snapshots: SnapshotStore) {
  keepLivePageCurrent(adapters, snapshots, {
    // The snapshot reply says nothing about a list: that the server answers is all it is asked.
    snapshotQuery: () => ({}),
    afterReply: () => "stay",
    afterConnectionLoss: () => ({ goTo: disconnectedCalendarViewUrl() }),
  });
}

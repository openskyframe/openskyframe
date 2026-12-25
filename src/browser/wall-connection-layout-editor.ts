// The layout editor's part in the connection behaviour at the wall display: it asks the server as every live wall
// page does, and when the connection is lost it leaves for the disconnected calendar unless a draft is open on it,
// that is a draft that differs from the stored layout. A draft that is open stays, kept as it is, with Save paused
// until the server answers again. Once the editor has left, the disconnected calendar returns to the calendar, and
// never to the editor. The browser sends the editor's form, so the draft and the wall PIN are never read here, and
// nothing of them is kept.
// Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import { calendarViewUrl, disconnectedCalendarViewUrl } from "./wall-addresses.ts";
import { keepLivePageCurrent } from "./wall-connection-live-page.ts";
import { refreshInterval, retryInterval } from "./wall-connection-timing.ts";
import type { SnapshotStore } from "./calendar-snapshot.ts";
import type { LayoutEditorView, WallDisplayAdapters } from "./wall-connection.ts";

/** What the editor's status line says while Save is paused. */
export const layoutEditorMessages = {
  connectionLost: "Calendar connection lost. Saving is paused until the server answers. The draft is kept.",
  serverUnavailable: "The calendar server is unavailable. Saving is paused until it answers. The draft is kept.",
} as const;

export function connectLayoutEditorView(adapters: WallDisplayAdapters, snapshots: SnapshotStore, view: LayoutEditorView) {
  // Until the first reply Save is as the server rendered it, which is pressable.
  let canSave = true;
  function show(message: string) {
    canSave = message === "";
    view.show({ message, canSave });
  }
  keepLivePageCurrent(adapters, snapshots, {
    snapshotQuery: () => ({ month: view.month }),
    // Each step of the draft is posted, and the editor is the answer.
    insteadOfReload: calendarViewUrl({ kind: "month", date: view.month + "-01" }),
    // The editor shows the draft it was rendered with, whatever the stored layout has become since: a Save of a
    // stale draft is told so by the server.
    afterReply() {
      show("");
      return "stay";
    },
    afterConnectionLoss() {
      if (!view.draftChanged) return { goTo: disconnectedCalendarViewUrl({ kind: "month", date: view.month + "-01" }) };
      show(layoutEditorMessages.connectionLost);
      return "stay";
    },
    afterServerError: () => show(layoutEditorMessages.serverUnavailable),
    // An editor whose Save is paused asks again soon, so that Save comes back as soon as the server answers.
    nextRequestAfter: () => canSave ? refreshInterval : retryInterval,
  });
}

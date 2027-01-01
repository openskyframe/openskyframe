// The layout editor's part in the connection behaviour at the wall display: it asks the server as every live wall
// page does, and when the connection is lost it leaves for the disconnected calendar unless a draft is open on it,
// that is a draft that differs from the stored layout. A draft that is open stays, kept as it is, with Save and every
// step of the draft paused until the server answers again: each of them posts the draft. One that was posted before the
// editor knew that the server is lost leaves the editor where it is (`draftPosts`), which then asks the server at once. Once the editor has left, the disconnected calendar returns to the calendar, and
// never to the editor. The browser sends the editor's form, so the draft and the wall PIN are never read here, and
// nothing of them is kept.
// Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import { disconnectedCalendarViewUrl, mayNotBeSaved, wallLayoutEditorPath } from "./wall-addresses.ts";
import { keepLivePageCurrent } from "./wall-connection-live-page.ts";
import { followPost } from "./wall-connection-post.ts";
import { refreshInterval, retryInterval } from "./wall-connection-timing.ts";
import type { SnapshotStore } from "./calendar-snapshot.ts";
import type { LayoutEditorView, WallDisplayAdapters } from "./wall-connection.ts";

/** What the editor's status line says while nothing of the draft can be posted. */
export const layoutEditorMessages = {
  connectionLost: "Calendar connection lost. Saving is paused until the server answers. The draft is kept.",
  serverUnavailable: "The calendar server is unavailable. Saving is paused until it answers. The draft is kept.",
} as const;

/** What it says of a post that got no answer, whether or not the server answers since. The wall PIN's field is emptied. */
export const unansweredLayoutPosts = {
  save: `The server did not answer. ${mayNotBeSaved} Type the wall PIN again to save.`,
  step: "The server did not answer, so the last step was not made. It can be made again. The wall PIN has to be typed again.",
} as const;

export function connectLayoutEditorView(adapters: WallDisplayAdapters, snapshots: SnapshotStore, view: LayoutEditorView) {
  // What the connection has to say. Until the first reply that is nothing, and the buttons are as the server rendered
  // them, which is pressable.
  let shown = "";
  // What is said of the last post when it got no answer.
  let unanswered = "";
  // The post the browser is sending, which holds every button until its answer takes the page's place.
  const post = followPost<keyof typeof unansweredLayoutPosts>(adapters.clock, {
    changed: () => show(shown),
    unanswered(sent) {
      unanswered = unansweredLayoutPosts[sent];
      if (sent === "save") view.markSaveUnanswered();
      view.forgetPin();
      show(shown);
    },
  });
  function show(message: string) {
    shown = message;
    view.show({ message: [post.words(), unanswered, message].filter(Boolean).join(" "), canPost: message === "" && post.onItsWay() === undefined });
  }
  view.onPost((sent) => {
    // Said anew should this one get no answer either, which a screen reader then hears.
    unanswered = "";
    post.begin(sent);
  });
  keepLivePageCurrent(adapters, snapshots, {
    snapshotQuery: () => ({ month: view.month }),
    // The editor shows the draft it was rendered with, whatever the stored layout has become since: a Save of a
    // stale draft is told so by the server.
    afterReply() {
      show("");
      return "stay";
    },
    afterConnectionLoss() {
      if (!view.draftChanged && unanswered === "" && post.onItsWay() === undefined) return { goTo: disconnectedCalendarViewUrl({ kind: "month", date: view.month + "-01" }) };
      show(layoutEditorMessages.connectionLost);
      return "stay";
    },
    afterUnansweredPost: post.end,
    afterServerError: () => show(layoutEditorMessages.serverUnavailable),
    // The page can be the server's answer to a step or a refused Save, which loading it again would send again.
    restoredAt: wallLayoutEditorPath,
    // An editor that is paused asks again soon, so that its buttons come back as soon as the server answers.
    nextRequestAfter: () => shown === "" ? refreshInterval : retryInterval,
  });
}

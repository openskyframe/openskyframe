// A live calendar view's part in the connection behaviour, whatever its kind: it keeps its own calendar as the
// disconnected calendar snapshot before anyone sees it, and replaces itself when the server's calendar is no longer
// the one it shows. Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import { snapshotLifetime } from "./calendar-snapshot.ts";
import { calendarViewParameters, carriedSnapshotParameters, disconnectedCalendarViewUrl } from "./wall-addresses.ts";
import { keepLivePageCurrent } from "./wall-connection-live-page.ts";
import type { SnapshotStore } from "./calendar-snapshot.ts";
import type { CalendarView, WallDisplayAdapters } from "./wall-connection.ts";

export function connectCalendarView(adapters: WallDisplayAdapters, snapshots: SnapshotStore, view: CalendarView) {
  const { page } = adapters;
  const parameters = calendarViewParameters(view.shows);
  // The disconnected page it drops to: of its kind with no date when its address names none, so that the wall goes on
  // following today when the server answers again; otherwise of the view it shows.
  const dropsTo = view.followsToday ? { kind: view.shows.kind } : view.shows;
  // The snapshot it asks for names what its address names, its kind alone when it follows today, so that the reply's
  // widgets, whose links carry the view the address names, are the page's and the reply has the page's revision.
  const asks = view.followsToday ? carriedSnapshotParameters({ kind: view.shows.kind }) : parameters;

  async function keepAndReveal() {
    // The calendar is on screen already, from the page before this one, and does not go away while this one waits for
    // the lock to keep it. A display that was disconnected since then waits for the answer below, as any does.
    if (page.followsReadOnly() && !snapshots.wasDisconnected()) page.reveal();
    const kept = snapshots.keep({
      version: 1,
      title: view.title,
      ...parameters,
      calendarHtml: view.calendarHtml,
      perimeterHtml: view.perimeterHtml,
      householdTimezone: view.householdTimezone,
      refreshedAt: view.refreshedAt,
      expiresAt: view.refreshedAt + snapshotLifetime,
      appearance: page.appearance(),
      idleSettings: page.idleSettings(),
    }, view.requestedAt, true);
    page.undertakeReveal();
    const retained = await kept;
    // A page older than the disconnection is not the display's current authorization.
    if (!retained && snapshots.wasDisconnected()) {
      page.goTo(disconnectedCalendarViewUrl(dropsTo));
      return false;
    }
    page.reveal();
    return true;
  }

  keepLivePageCurrent(adapters, snapshots, {
    snapshotQuery: () => ({ ...asks }),
    /**
     * Keeps the page's own calendar before anyone sees it. A page that cannot, as when the browser refuses the lock,
     * could neither clear what a disconnection left nor keep a later calendar, and does not ask for one: it says that
     * its calendar is not shown, also when that is on screen already, where it would go out of date without saying so.
     */
    async open() {
      try {
        return await keepAndReveal();
      } catch {
        page.sayCalendarNotShown();
        return false;
      }
    },
    afterReply: (reply) => reply.revision === view.revision ? "stay" : "reload",
    showsReplysCalendar: true,
    afterConnectionLoss: () => ({ goTo: disconnectedCalendarViewUrl(dropsTo) }),
  });
}

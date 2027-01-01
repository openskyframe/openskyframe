// A live calendar view's part in the connection behaviour, whatever its kind: it keeps its own calendar as the
// disconnected calendar snapshot as it opens, and replaces itself when the server's calendar is no longer
// the one it shows. Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import { snapshotLifetime } from "./calendar-snapshot.ts";
import { calendarViewParameters, carriedSnapshotParameters, disconnectedCalendarViewUrl } from "./wall-addresses.ts";
import { keepLivePageCurrent } from "./wall-connection-live-page.ts";
import type { SnapshotStore } from "./calendar-snapshot.ts";
import type { CalendarView, WallDisplayAdapters } from "./wall-connection.ts";

export function connectCalendarView(adapters: WallDisplayAdapters, snapshots: SnapshotStore, view: CalendarView) {
  const { page, idleness } = adapters;
  const parameters = calendarViewParameters(view.shows);
  // The disconnected page it drops to: of its kind with no date when its address names none, so that the wall goes on
  // following today when the server answers again; otherwise of the view it shows.
  const dropsTo = view.followsToday ? { kind: view.shows.kind } : view.shows;
  // The snapshot it asks for names what its address names, its kind alone when it follows today, so that the reply's
  // widgets, whose links carry the view the address names, are the page's and the reply has the page's revision.
  const asks = view.followsToday ? carriedSnapshotParameters({ kind: view.shows.kind }) : parameters;

  let saysNotShown = false;

  /** Says it once. The browser can refuse the lock after the page has said that it waited too long for it. */
  function sayNotShown() {
    if (saysNotShown) return;
    saysNotShown = true;
    page.sayCalendarNotShown();
    // A picture that began meanwhile shows the same calendar.
    idleness?.endPicture();
  }

  async function keepAndReveal() {
    // The calendar does not wait for the lock to keep it, which the browser can take long to grant, unless the display was
    // disconnected: only then can this page be older than what the display may still show.
    const atOnce = !snapshots.wasDisconnected();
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
    if (atOnce) page.reveal();
    const retained = await kept;
    // A page older than the disconnection is not the display's current authorization. Another page of this display can
    // have lost the server since this one was shown.
    if (!retained && snapshots.wasDisconnected()) {
      if (atOnce && !saysNotShown) page.hide();
      return { goTo: disconnectedCalendarViewUrl(dropsTo) };
    }
    // The page opens its calendar again by itself, and asks for nothing.
    if (saysNotShown) return false;
    if (!atOnce) page.reveal();
    return true;
  }

  keepLivePageCurrent(adapters, snapshots, {
    snapshotQuery: () => ({ ...asks }),
    sayNotShown,
    /**
     * Keeps the page's own calendar. A page that cannot, as when the browser refuses the lock,
     * could neither clear what a disconnection left nor keep a later calendar, and does not ask for one: it says that
     * its calendar is not shown, also when that is on screen already, where it would go out of date without saying so.
     */
    async open() {
      try {
        return await keepAndReveal();
      } catch {
        sayNotShown();
        return false;
      }
    },
    afterReply: (reply) => reply.revision === view.revision ? "stay" : "reload",
    showsReplysCalendar: true,
    afterConnectionLoss: () => ({ goTo: disconnectedCalendarViewUrl(dropsTo) }),
  });
}

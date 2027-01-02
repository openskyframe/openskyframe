// The disconnected calendar page's part in the connection behaviour: it shows the kept snapshot read-only for as
// long as the snapshot may be shown, looks for the server, and clears the snapshot before the wall display goes
// back to a live page. While a picture covers the page, or the display is dark, a server that is back does not have it
// replaced: the kept snapshot is brought up to date under the picture until the display is touched.
// Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import { defaultAppearance } from "./appearance.ts";
import { defaultIdleSettings } from "./idle-settings.ts";
import { clockTolerance, invalidationKey, snapshotKey, snapshotLifetime } from "./calendar-snapshot.ts";
import {
  calendarViewNamed, calendarViewTodayUrl, calendarViewUrl, carriedSnapshotParameters, disconnectedCalendarViewUrl, wallCalendarPath,
  wallPairingPath, wallPairingStatusPath, wallSnapshotPath,
} from "./wall-addresses.ts";
import { longestWaitBetweenExpiryChecks, refreshInterval, retryInterval, serverAnswerTimeout } from "./wall-connection-timing.ts";
import type { CalendarSnapshot, KeptSnapshot, SnapshotStore } from "./calendar-snapshot.ts";
import type { DisconnectedScreen, DisconnectedView, WallDisplayAdapters } from "./wall-connection.ts";

const checkingAccess = "Checking calendar access\u2026";

/** A screen of the page before it is said whether "Try again" can be pressed: one predicate says that for all of them. */
type Screen = Omit<DisconnectedScreen, "canRetry">;

export function connectDisconnectedView(
  { storage, clock, network, page, idleness }: WallDisplayAdapters,
  snapshots: SnapshotStore,
  view: DisconnectedView,
) {
  // The refresh time of the snapshot on screen, so that a check redraws only what has changed.
  let shownRefresh: number | undefined;
  let stopWaitingForExpiry = (): void => undefined;
  // Once the server has answered, the page only clears up and leaves.
  let reconnecting = false;
  // Once the browser has put the page away its calendar stays hidden and it no longer looks for the server: the only
  // way back is a restore, which reloads.
  let putAway = false;
  let looking = false;
  // The server has answered while a picture or dark covered the page, which has yet to be replaced.
  let serverIsBack = false;
  let stopWaitingToLook = (): void => undefined;
  // From a press of "Try again" until the attempt it belongs to has its outcome: the one in flight at the press, or
  // the one the press started.
  let retryPressed = false;
  // What the page shows when no attempt the household asked for is under way. Undefined until its first look at the snapshot.
  let screenWhenIdle: Screen | undefined;
  // Said after each of the page's own messages for as long as it is on screen.
  const afterMessage = view.unansweredPress === undefined ? "" : " " + view.unansweredPress;
  const openedAt = clock.now();
  const openedAtMonotonic = clock.monotonic();

  /**
   * Draws the page as the live pages are drawn, and has it state the display's idle settings as they do: a snapshot kept
   * before it carried an appearance is light with full effects, and one kept before it carried idle settings has the default ones.
   */
  function drawAs(snapshot: CalendarSnapshot) {
    page.applyAppearance(snapshot.appearance ?? defaultAppearance);
    page.applyIdleSettings(snapshot.idleSettings ?? defaultIdleSettings);
  }

  /** Whether a press of "Try again" starts an attempt. Every screen shows the link as this says. */
  const canRetry = () => !reconnecting && !putAway && !retryPressed;

  /** Shows the screen, saying instead of its message that an attempt the household asked for is under way while one is. */
  function show(screen: Screen) {
    screenWhenIdle = screen;
    view.show({ ...screen, message: retryPressed ? checkingAccess : screen.message, canRetry: canRetry() });
  }

  function showSnapshot(snapshot: KeptSnapshot) {
    if (shownRefresh === snapshot.refreshedAt) return;
    drawAs(snapshot);
    show({
      title: snapshot.title,
      tabTitle: snapshot.title + " \u00b7 OpenSkyframe",
      message: "Disconnected \u00b7 Calendar read-only" + (afterMessage && "." + afterMessage),
      calendar: {
        refreshedAt: snapshot.refreshedAt,
        // The wall display's clock at the start of the request the snapshot answered.
        displayTimeAtRefresh: snapshot.requestedAt,
        html: snapshot.calendarHtml,
        perimeterHtml: snapshot.perimeterHtml ?? "",
        shows: calendarViewNamed(snapshot),
        householdTimezone: snapshot.householdTimezone,
      },
    });
    shownRefresh = snapshot.refreshedAt;
    // The page has its calendar by now, which a picture that begins by this draws.
    idleness?.idleSettingsChanged();
  }

  function showConnectionLoss() {
    snapshots.clear();
    shownRefresh = undefined;
    show({
      title: "Connection lost",
      tabTitle: "Connection lost \u00b7 OpenSkyframe",
      message: "The local server is unreachable." + afterMessage,
      calendar: undefined,
    });
    // With no snapshot the page follows the browser's preference. The display's idle settings, which tell nothing of the
    // calendar, stay, so that it goes on being dark at its own time.
    page.applyAppearance(undefined);
    idleness?.endPicture();
  }

  /** The address of the snapshot of the calendar view this page returns to. */
  function snapshotUrl({ followsToday, shown }: ReturnType<typeof returnsTo>) {
    const query = new URLSearchParams(carriedSnapshotParameters(followsToday ? { kind: followsToday } : shown));
    return String(query) === "" ? wallSnapshotPath : wallSnapshotPath + "?" + query;
  }

  /**
   * Where the page goes once the server answers. A page whose address names a kind of view with no date returns to that
   * kind's view of the household's date now, whichever date the snapshot it kept was of: the wall follows today.
   * Otherwise the view the kept snapshot shows: a snapshot kept before it named one is the page's own.
   */
  function returnsTo() {
    const asked = view.shows;
    return {
      followsToday: asked !== undefined && asked.date === undefined ? asked.kind : undefined,
      shown: calendarViewNamed(snapshots.lastKept() ?? {}) ?? (asked?.date === undefined ? undefined : asked),
    };
  }

  /**
   * The server is back while the page is covered. Replacing it would light a dark display, or start the picture anew:
   * the snapshot is brought up to date instead, which is all that is shown of the calendar. Resolves to whether the
   * display is still paired.
   */
  async function refreshUnderPicture() {
    serverIsBack = true;
    const requestedAt = clock.now();
    const reply = await network.request({ url: snapshotUrl(returnsTo()), timeout: serverAnswerTimeout });
    if (reply.status === 403) return false;
    if (reply.status !== 200) return true;
    const body = await reply.text();
    let snapshot: CalendarSnapshot;
    try {
      snapshot = JSON.parse(body);
    } catch {
      return true;
    }
    if (putAway || !await snapshots.keep(snapshot, requestedAt, true)) return true;
    await check();
    if (snapshots.mayShowReplyOf(requestedAt)) idleness?.showCalendar(snapshot);
    return true;
  }

  /** Asks the server whether this wall display is still paired. Any answer to that means the server is back. */
  async function lookForServer() {
    if (reconnecting || putAway || looking) return;
    stopWaitingToLook();
    looking = true;
    let refreshed = false;
    try {
      const reply = await network.request({ url: wallPairingStatusPath, timeout: serverAnswerTimeout });
      // Paired, pairing pending, without access, or not paired. Anything else is not the server's answer to the question.
      if (reply.status !== 200 && reply.status !== 204 && reply.status !== 403 && reply.status !== 410) return;
      // The page was put away while the request was in flight: its reply draws nothing, clears nothing and goes nowhere.
      if (putAway) return;
      let paired = reply.status === 200;
      if (paired && idleness?.holdsPage()) {
        paired = await refreshUnderPicture();
        refreshed = paired;
        if (paired || putAway) return;
      }

      const { followsToday, shown } = returnsTo();
      reconnecting = true;
      stopWaitingForExpiry();
      // Nothing of the calendar stays on screen or in storage while the display finds out what it may show now.
      view.show({
        title: "Reconnecting",
        tabTitle: undefined,
        message: checkingAccess,
        calendar: undefined,
        // A press does nothing more: the page only clears up and leaves.
        canRetry: canRetry(),
      });
      // A picture shows the calendar too, and a revoked pairing does not wait for a touch.
      if (idleness?.holdsPage()) idleness.end();
      // The live page that returns keeps its own calendar as it opens, also when its start reads as this millisecond or earlier.
      if (!paired) page.forgetDrafts();
      if (paired) await snapshots.clearOnReconnect();
      else await snapshots.clearDisconnected(true);
      if (putAway) return;
      if (!paired) page.goTo(wallPairingPath);
      else if (followsToday) page.goTo(calendarViewTodayUrl(followsToday));
      else if (shown) page.goTo(calendarViewUrl(shown));
      else page.goTo(wallCalendarPath);
    } catch {
      // The last authorized snapshot stays on screen while the server is unreachable.
      if (serverIsBack) {
        serverIsBack = false;
        snapshots.markDisconnected();
        idleness?.loseServer();
      }
    } finally {
      looking = false;
      if (!reconnecting && !putAway) {
        // Once the display is touched the page is replaced as soon as the server says that it is there.
        const covered = idleness?.holdsPage() ?? false;
        stopWaitingToLook = clock.wait(!refreshed ? retryInterval : covered ? refreshInterval : 0, lookForServer);
        // The attempt the household asked for kept the snapshot: the page goes back to what it would otherwise show.
        if (retryPressed) {
          retryPressed = false;
          if (screenWhenIdle) show(screenWhenIdle);
        }
      }
    }
  }

  function check() {
    return snapshots.withLock(update);
  }

  function update() {
    if (reconnecting || putAway) return;
    stopWaitingForExpiry();
    const snapshot = snapshots.read();
    const now = clock.now();
    // A clock that was set back would keep the snapshot past its 24 hours.
    const clockWentBack = now - openedAt + clockTolerance < clock.monotonic() - openedAtMonotonic;
    if (!snapshot || clockWentBack) {
      showConnectionLoss();
      return;
    }
    // Records this look, so that a clock later found reading earlier than it is known to have been set back.
    try {
      snapshots.checked(snapshot, now);
    } catch {
      showConnectionLoss();
      return;
    }
    showSnapshot(snapshot);
    // Looks again at least once a minute, and exactly when the snapshot's time is up.
    const remaining = snapshotLifetime - (now - snapshot.requestedAt);
    stopWaitingForExpiry = clock.wait(Math.min(longestWaitBetweenExpiryChecks, remaining), check);
  }

  snapshots.markDisconnected();
  idleness?.loseServer();
  idleness?.onRelease(() => { if (serverIsBack) lookForServer(); });
  // Before the first check of the snapshot, which waits for its lock: the page before this one showed a calendar, and
  // the wall is not blank between the two, nor does a dark wall display turn bright.
  const keptAtOpening = snapshots.read();
  if (keptAtOpening) showSnapshot(keptAtOpening);
  page.listen((happened) => {
    if (happened === "retry") {
      // A press while "Try again" cannot be pressed does nothing.
      if (!canRetry()) return;
      retryPressed = true;
      if (screenWhenIdle) show(screenWhenIdle);
      lookForServer();
    } else if (happened === "restored") {
      // The page that answers a one-press post is at the address posted to, where loading it again sends the post: it
      // opens the disconnected page of the view it carries in its place.
      if (view.unansweredPress !== undefined) page.goTo(disconnectedCalendarViewUrl(view.shows));
      else page.reload();
    } else if (happened === "put away") {
      page.hide();
      putAway = true;
      stopWaitingForExpiry();
      stopWaitingToLook();
    } else if (happened !== "about to leave") {
      // Shown, or its visibility changed. A page about to leave has nothing to do: only a live wall page acts on that.
      check();
    }
  });
  // Another page of this wall display cleared the snapshot: a pairing page did, or the snapshot's time ran out there,
  // or everything kept was cleared at once, which the browser reports with no key.
  storage.onChange((key, value) => {
    if (key === null || key === invalidationKey || (key === snapshotKey && value === null)) check();
  });
  network.onConnectivity((online) => { if (online) lookForServer(); });
  check();
  lookForServer();
}

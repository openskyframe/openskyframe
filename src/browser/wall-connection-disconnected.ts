// The disconnected calendar page's part in the connection behaviour: it shows the kept snapshot read-only for as
// long as the snapshot may be shown, looks for the server, and clears the snapshot before the wall display goes
// back to a live page.
// Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import { defaultAppearance } from "./appearance.ts";
import { clockTolerance, invalidationKey, snapshotKey, snapshotLifetime } from "./calendar-snapshot.ts";
import {
  calendarViewNamed, calendarViewTodayUrl, calendarViewUrl, disconnectedCalendarViewUrl, wallCalendarPath, wallPairingPath, wallPairingStatusPath,
} from "./wall-addresses.ts";
import { retryInterval, serverAnswerTimeout } from "./wall-connection-timing.ts";
import type { CalendarSnapshot, KeptSnapshot, SnapshotStore } from "./calendar-snapshot.ts";
import type { DisconnectedScreen, DisconnectedView, WallDisplayAdapters } from "./wall-connection.ts";

const longestWaitBetweenExpiryChecks = 60_000;
const checkingAccess = "Checking calendar access\u2026";
// What the page adds to its message when it answers a chore's Complete or Undo that could not reach the server.
const nothingRecorded = " Nothing was recorded.";

/** A screen of the page before it is said whether "Try again" can be pressed: one predicate says that for all of them. */
type Screen = Omit<DisconnectedScreen, "canRetry">;

export function connectDisconnectedView(
  { storage, clock, network, page }: WallDisplayAdapters,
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
  let stopWaitingToLook = (): void => undefined;
  // From a press of "Try again" until the attempt it belongs to has its outcome: the one in flight at the press, or
  // the one the press started.
  let retryPressed = false;
  // What the page shows when no attempt the household asked for is under way. Undefined until its first look at the snapshot.
  let screenWhenIdle: Screen | undefined;
  // Said after each of the page's own messages for as long as it is on screen.
  const afterMessage = view.answersChorePress ? nothingRecorded : "";
  const openedAt = clock.now();
  const openedAtMonotonic = clock.monotonic();

  /** Draws the page as the live pages are drawn: a snapshot kept before it carried an appearance is light with full effects. */
  function drawAs(snapshot: CalendarSnapshot) {
    page.applyAppearance(snapshot.appearance ?? defaultAppearance);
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
      },
    });
    shownRefresh = snapshot.refreshedAt;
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
    // With no snapshot the page follows the browser's preference.
    page.applyAppearance(undefined);
  }

  /** Asks the server whether this wall display is still paired. Any answer to that means the server is back. */
  async function lookForServer() {
    if (reconnecting || putAway || looking) return;
    stopWaitingToLook();
    looking = true;
    try {
      const reply = await network.request({ url: wallPairingStatusPath, timeout: serverAnswerTimeout });
      // Paired, pairing pending, without access, or not paired. Anything else is not the server's answer to the question.
      if (reply.status !== 200 && reply.status !== 204 && reply.status !== 403 && reply.status !== 410) return;
      // The page was put away while the request was in flight: its reply draws nothing, clears nothing and goes nowhere.
      if (putAway) return;

      // A page whose address names a kind of view with no date returns to that kind's view of the household's date
      // now, whichever date the snapshot it kept was of: the wall follows today. Otherwise the view the kept snapshot
      // shows: a snapshot kept before it named one is the page's own.
      const asked = view.shows;
      const followsToday = asked !== undefined && asked.date === undefined ? asked.kind : undefined;
      const shown = calendarViewNamed(snapshots.lastKept() ?? {}) ?? (asked?.date === undefined ? undefined : asked);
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
      await snapshots.clearDisconnected(true);
      if (putAway) return;
      if (reply.status !== 200) page.goTo(wallPairingPath);
      else if (followsToday) page.goTo(calendarViewTodayUrl(followsToday));
      else if (shown) page.goTo(calendarViewUrl(shown));
      else page.goTo(wallCalendarPath);
    } catch {
      // The last authorized snapshot stays on screen while the server is unreachable.
    } finally {
      looking = false;
      if (!reconnecting && !putAway) {
        stopWaitingToLook = clock.wait(retryInterval, lookForServer);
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
      // The page that answers a chore's Complete or Undo is at the completion address, where loading it again sends
      // the post: it opens the disconnected page of the view it carries in its place.
      if (view.answersChorePress) page.goTo(disconnectedCalendarViewUrl(view.shows));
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

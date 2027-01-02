// What every live wall page does to stay truthful: it asks the server for a snapshot every 15 seconds, applies only
// the reply to its latest request, and stops applying anything once it has started to leave. A calendar view, event
// details, the forms, the layout editor and the meal plan each say what a reply and a lost connection mean for them
// (wall-connection-calendar.ts, wall-connection-event-details.ts, wall-connection-form.ts,
// wall-connection-layout-editor.ts, wall-connection-meal-plan.ts). While a picture covers the page of an idle display,
// or the display is dark, a page that a reply would replace is hidden and stays under it until the display is touched.
// So is a page that a lost server would replace. The picture then shows the kept calendar for as long as that may be shown.
// Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import { readListsReply } from "./lists-reply.ts";
import { readMealPlanReply } from "./meal-plan-reply.ts";
import { clockTolerance, invalidationKey, snapshotKey, snapshotLifetime } from "./calendar-snapshot.ts";
import { calendarReturnedTo, calendarViewNamed, isDisconnectedCalendarUrl, wallListsReplyUrl, wallPairingPath, wallSnapshotPath } from "./wall-addresses.ts";
import { longestDeparture, longestWaitBetweenExpiryChecks, longestWaitForChecks, refreshInterval, retryInterval, serverAnswerTimeout } from "./wall-connection-timing.ts";
import type { SnapshotStore } from "./calendar-snapshot.ts";
import type { ListsReply } from "./lists-reply.ts";
import type { MealPlanReply } from "./meal-plan-reply.ts";
import type { SnapshotReply } from "./snapshot-reply.ts";
import type { EventPanel, PressedLink, WallDisplayAdapters } from "./wall-connection.ts";

/** What becomes of a live wall page: it stays, is replaced by the server's current answer, or by another page. */
export type PageOutcome = "stay" | "reload" | { goTo: string; keepsPlace?: true };

/** What the lists reply says of what the index or a list's page shows: its revision now, or that the list is gone. */
export type ListsState = ListsReply | "missing";

/** What one kind of live wall page does at the points where the kinds differ. */
export type LivePage = {
  /** What the next snapshot request says the page shows. */
  snapshotQuery(): Record<string, string>;
  /**
   * On the index and a list's page: what the lists reply is asked about, after each snapshot reply has been kept.
   * The list of a list's page, and none on the index. Left out, or undefined, the page asks for the snapshot reply alone.
   */
  listsAbout?(): { list: string | undefined } | undefined;
  /**
   * On the meal plan: the address of the meal plan reply it asks, after each snapshot reply has been kept, whether its
   * week has changed. Left out, the page asks for no meal plan reply.
   */
  mealPlanReplyUrl?(): string;
  /**
   * Readies storage and lets the household see the page, before that unless the display was disconnected. Resolves to
   * false when the page cannot be kept current, which it then says itself, and to where the page goes when it is not to
   * be shown. Left out, or in a browser that can never open the disconnected calendar page, the page is revealed, on a
   * display that was disconnected once it has cleared what that left behind.
   */
  open?(): Promise<boolean | { goTo: string }>;
  /**
   * On a page that opens itself again about once a minute from then on: says that what it shows is not shown, in place of
   * that. It is called when the page has waited for the lock on what the display keeps for longer than that ever takes
   * (`longestWaitForChecks`), and when the server is lost with no disconnected calendar page to go to. The page asks for
   * nothing and follows nothing after that. Left out, a late lock has the page do what it does when the server is lost,
   * and ask once it has the lock; and a page with nowhere to go says that the connection is lost, and goes on asking.
   */
  sayNotShown?(): void;
  /**
   * Shows what a snapshot reply means for the page, once the reply has been kept, and says what becomes of the page.
   * `lists` is what the lists reply said, on a page that asks for it, and `plan` what the meal plan reply said, on the
   * meal plan.
   */
  afterReply(reply: SnapshotReply, lists?: ListsState, plan?: MealPlanReply): PageOutcome;
  /**
   * Whether the calendar of a snapshot reply is what this page would show if it were loaded again, so that the reply's
   * calendar can stand in for the page until that is done. Left out, it is not, and the page is hidden until then.
   */
  showsReplysCalendar?: true;
  /** Shows that the connection is lost, once the display has been marked disconnected, and says what becomes of the page. */
  afterConnectionLoss(): PageOutcome;
  /**
   * Shows that the server answered a snapshot request with an error, or with a body that is not JSON. Left out, the
   * page stays as it is.
   */
  afterServerError?(): void;
  /** Whether the page is sending a change. Nothing else is asked meanwhile. Left out, it never is. */
  isSendingChange?(): boolean;
  /**
   * On a page that stays while the server is lost and shows a calendar beside its own content: takes that calendar off
   * the page. It may not be shown any more: it is a day old, or another page of this display cleared what is kept.
   */
  calendarMayNotBeShown?(): void;
  /**
   * A form with a draft that a page of this display posted got no answer, and the browser stayed on that page. Called
   * before the server is asked, on every page that is open.
   */
  afterUnansweredPost?(): void;
  /**
   * The address that a page restored from the back-forward cache is opened anew at, on a page that can be the server's
   * answer to a form the browser posted: the browser loads such a page again by sending that form a second time. Left
   * out, the page is loaded again.
   */
  restoredAt?: string;
  /**
   * The address that a page which took its content off the screen, as the server was lost with no disconnected calendar
   * page to go to, is opened anew at once the server answers. Left out, that is where it is opened anew when restored.
   */
  opensAgainAt?: string;
  /** How long after a snapshot request has its outcome the page asks again. Left out, the refresh interval. */
  nextRequestAfter?(): number;
};

/** In place of a revision: a held page shows nothing. */
const hidden = "hidden";

/**
 * Opens a live wall page and keeps it current. Returns what the page needs for a change it sends itself.
 * Only here is a reply checked against the latest request, a revoked pairing followed to the pairing page, and
 * the page put away, restored, or told that the connection went or came back.
 */
export function keepLivePageCurrent({ storage, clock, network, page, idleness }: WallDisplayAdapters, snapshots: SnapshotStore, live: LivePage) {
  // Nothing is applied once the page has started to leave.
  let leaving = false;
  let asking = false;
  // Only the reply to the latest snapshot request is applied.
  let latestRequest = 0;
  // How many times the browser has said it is about to leave the page. As it starts to, it cancels the requests in
  // flight, and each fails as one to an unreachable server does: while its reply has yet to arrive, or while the
  // reply's body is read. That explains the failure of a request sent before the browser said so, and of no other (#56).
  // A request in flight just then can also be answered before the page is left: a reply that would replace the page
  // must not replace the page the browser is leaving for (#59).
  let timesAboutToLeave = 0;
  // Until when, on the monotonic clock, the page the household pressed for may still be arriving. This page goes on
  // asking meanwhile, but only a revoked pairing may then replace it. It counts from the first press since a reply was
  // last followed, so that further presses do not put that off again and again. Undefined with no such press.
  let pressArrivesUntil: number | undefined;
  // The cancelled request said nothing about the connection, the reply that was not followed has yet to be, and the
  // browser may not leave after all.
  let askAgainSoon = false;
  let stopWaiting = (): void => undefined;
  // What a reply made of the page while the display was idle, or while the page the household pressed for was arriving,
  // to be followed once that is over: the latest move's. While there is one nothing of the page as it was is on screen, so
  // it is never dropped: only the page's own replacement ends it. After a lost server `returnsTo` is the calendar that the
  // disconnected calendar page returns to.
  let held: { outcome: PageOutcome; timesAboutToLeave: number; returnsTo?: string } | undefined;
  // The last reply, and the revision of the one whose calendar a page that is held shows, for reading only. It is
  // "hidden" while such a page shows nothing, and undefined while the page is not held.
  let lastReply: { snapshot: SnapshotReply; requestedAt: number } | undefined;
  let readOnly: string | undefined;
  // When the browser began to ask for the page: until the first reply, what the page shows is no newer than that.
  const openedAt = Math.floor(clock.now() - clock.monotonic());
  // The two clocks as the server was lost, until the next calendar that is kept, and the wait for the end of what is kept.
  let serverLost: { at: number; monotonic: number } | undefined;
  let stopWaitingForExpiry = (): void => undefined;
  // The wait for the lock on what the display keeps, and how many are waiting for it: the page as it opens, and its checks.
  let stopWaitingForLock = (): void => undefined;
  let waitingForLock = 0;
  // The last request whose answer may have waited for the lock too long: none up to it is shown or kept any more.
  let lastTooLate = 0;
  // Whether there is a disconnected calendar page to go to, and the wait for the service worker that has it.
  let canGoDisconnected = false;
  let stopWaitingForWorker = (): void => undefined;
  let giveUpOnWorker = (): void => undefined;
  // Whether the checks have begun.
  let checking = false;
  // The server was lost with no such page to go to: nothing of the page is left on the screen, which says so. It asks on, and
  // is opened anew once the server answers.
  let saysConnectionLost = false;
  // The page says that what it shows is not shown. It opens that again by itself, and here it does no more than see to presses.
  let saysNotShown = false;
  // The press whose page the server is being asked for before this one is left for it: the latest.
  let trying: PressedLink | undefined;

  /** Marks the page as leaving and takes it off the screen. A page that leaves asks no more, so no timer stays waiting. */
  function startLeaving(takeOffScreen = () => page.hide()) {
    showHeld();
    leaving = true;
    stopWaiting();
    stopWaitingForExpiry();
    stopWaitingForLock();
    stopWaitingForWorker();
    // The last reply's calendar stays until the next page is there.
    if (readOnly === undefined || readOnly === hidden) takeOffScreen();
  }

  /**
   * Has a page that is held show the calendar of the last reply, for reading only, or nothing: on wake it is on screen
   * until the page is replaced. A page as it was could show what may not be shown any more, and so it never is. Nor is
   * a calendar for longer than the snapshot of it may be kept, or after another page of this display has cleared that.
   */
  function showHeld() {
    if (!held) return;
    if (!live.showsReplysCalendar || !lastReply || !snapshots.mayShowReplyOf(lastReply.requestedAt)) {
      hideHeld();
      return;
    }
    const { snapshot, requestedAt } = lastReply;
    if (leaving || snapshot.revision === readOnly) return;
    const { title, calendarHtml, perimeterHtml, refreshedAt } = snapshot;
    page.showReadOnly({ shows: calendarViewNamed(snapshot), title, calendarHtml, perimeterHtml, refreshedAt, displayTimeAtRefresh: requestedAt });
    readOnly = snapshot.revision;
  }

  function hideHeld() {
    if (readOnly === hidden) return;
    readOnly = hidden;
    page.hideEverything();
  }

  /**
   * Replaces the page with the one at `url`, or with the server's current answer for its own address. `takeOffScreen` is
   * for a page of which something may stay on screen until then.
   */
  function leave(url?: string, keepsPlace?: true, takeOffScreen?: () => void) {
    endTry();
    startLeaving(takeOffScreen);
    // Nothing of a page that was held while the display was idle can be used. Should the browser not leave it after
    // all, the page asks again, and the answer replaces it.
    if (held) {
      stopWaiting = clock.wait(longestDeparture, () => {
        leaving = false;
        if (waitingForLock > 0) stopWaitingForLock = waitTooLong(lockIsLate);
        void refresh();
      });
    }
    if (url === undefined) page.reload();
    else page.goTo(url, keepsPlace);
  }

  function follow(outcome: PageOutcome) {
    if (outcome === "reload") leave();
    else if (outcome === "stay") return;
    else if (!canGoDisconnected && isDisconnectedCalendarUrl(outcome.goTo)) giveUpContent();
    else leave(outcome.goTo, outcome.keepsPlace);
  }

  /**
   * There is no disconnected calendar page to go to: the browser would show a page of its own, from which nothing returns. So
   * the page stays, with nothing on it of what it showed, and opens again by itself.
   */
  function giveUpContent() {
    if (live.sayNotShown) {
      sayNotShown(live.sayNotShown);
      return;
    }
    held = undefined;
    saysConnectionLost = true;
    idleness?.giveTouchesToPage();
    page.sayConnectionLost();
    if (checking && !asking) waitForNextRequest();
  }

  /** Has the page say that what it shows is not shown. Nothing that was to become of it is followed after that. */
  function sayNotShown(say: () => void) {
    saysNotShown = true;
    held = undefined;
    startLeaving(() => undefined);
    idleness?.giveTouchesToPage();
    say();
  }

  /**
   * Follows what a reply means for the page. While a picture covers it, the page would be replaced under a picture that
   * then starts anew, and one under a dark display would light it: it is held instead, with nothing on it that is out of
   * date, and replaced on wake.
   */
  function followReply(outcome: PageOutcome) {
    // The server is back after it was lost: the display goes where the disconnected calendar page would have taken it.
    // The hidden page is not loaded again, whatever the reply means for it.
    if (held?.returnsTo) hold({ goTo: held.returnsTo }, held.returnsTo);
    else hold(outcome);
  }

  function hold(outcome: PageOutcome, returnsTo?: string) {
    if (outcome === "stay" || !idleness?.holdsPage()) {
      follow(outcome);
      return;
    }
    if (!holdFor(outcome, returnsTo)) return;
    idleness.keepTouchesFromPage();
  }

  /** Holds the page, with nothing on it that is out of date. Returns whether it was not held already. */
  function holdFor(outcome: PageOutcome, returnsTo?: string) {
    const heldAlready = held !== undefined;
    held = { outcome, timesAboutToLeave, returnsTo };
    if (!heldAlready) showHeld();
    return !heldAlready;
  }

  /** Replaces a page that was held, unless the display is idle. */
  function followHeld() {
    if (held && !leaving && !idleness?.holdsPage()) follow(held.outcome);
  }

  // What may be shown can have ended since the last check: its time is up, or another page of this display learned that
  // the pairing was revoked, before the touch or while the page waits to be replaced.
  idleness?.onUncover(showHeld);
  storage.onChange((key) => {
    if (key !== null && key !== invalidationKey && key !== snapshotKey) return;
    showHeld();
    // Another page can have cleared what was kept and kept a calendar again before this one hears of either. So the time
    // of the clearing counts too: what this page shows goes unless the server confirmed it since.
    // With no key everything was cleared, the time of that too.
    const cleared = key === null || !snapshots.mayShowReplyOf(lastReply?.requestedAt ?? openedAt);
    if (cleared) live.calendarMayNotBeShown?.();
    // Another page of this display found the server back, or the pairing revoked. A picture that goes on without the
    // server shows what was cleared: the server is asked now. If it does not answer, the picture ends, unless a calendar
    // was kept again. That one is there does not tell of a clearing: each page without the server writes it anew at every
    // request that fails, and two of them would have each other ask without end.
    if (serverLost && cleared && (key !== snapshotKey || snapshots.read() === undefined)) void refresh();
  });

  idleness?.onRelease(() => {
    // The household is already on its way to another page. In case the browser does not leave after all, the page is
    // replaced as the next request ends, whatever its answer.
    if (held && timesAboutToLeave !== held.timesAboutToLeave) stayAndAskAgain();
    else followHeld();
  });

  /**
   * The server is lost. While a picture or dark covers the page the move is held as any other is: the disconnected
   * calendar page would light the room.
   */
  function loseConnection() {
    serverLost ??= { at: clock.now(), monotonic: clock.monotonic() };
    snapshots.markDisconnected();
    idleness?.loseServer();
    // Should the service worker be ready by now, the page goes to the disconnected calendar after all.
    if (saysConnectionLost && !canGoDisconnected) {
      // A picture that began since goes on for as long as what it shows may be shown.
      if (idleness?.holdsPage()) void watchKeptCalendar();
      return;
    }
    const outcome = live.afterConnectionLoss();
    if (!idleness?.holdsPage()) {
      follow(outcome);
      if (!leaving && live.calendarMayNotBeShown) void watchKeptCalendar();
      return;
    }
    hold(outcome, typeof outcome === "object" ? calendarReturnedTo(outcome.goTo) : undefined);
    void watchKeptCalendar();
  }

  /**
   * The disconnected calendar page does not open, which would clear the kept snapshot as its 24 hours end or as the
   * display's clock is found set back. That is done here meanwhile, and a picture ends with what it shows.
   */
  async function watchKeptCalendar() {
    stopWaitingForExpiry();
    if (serverLost && clock.now() - serverLost.at + clockTolerance < clock.monotonic() - serverLost.monotonic) snapshots.clear();
    await snapshots.clearExpired();
    if (!serverLost || leaving) return;
    const kept = snapshots.read();
    if (!kept) {
      idleness?.endPicture();
      live.calendarMayNotBeShown?.();
      return;
    }
    stopWaitingForExpiry();
    const remaining = snapshotLifetime - (clock.now() - kept.requestedAt);
    stopWaitingForExpiry = clock.wait(Math.min(longestWaitBetweenExpiryChecks, remaining), watchKeptCalendar);
  }

  const pressArrivesFor = () => (pressArrivesUntil ?? -Infinity) - clock.monotonic();

  /**
   * The page stays as it is for the page the browser is leaving for, and asks again soon in case it does not leave. After
   * a request that was `sentSince` it asks as it usually does: over a slow network each one delays the page to come.
   */
  function stayAndAskAgain(sentSince = false) {
    askAgainSoon = !sentSince;
    if (!asking && !leaving) waitForNextRequest();
  }

  /**
   * Called as a request is sent, a snapshot request or a change. Returns whether the browser has said since then
   * that it is about to leave the page, and what to call if the request fails: the connection is lost, unless it has.
   */
  function sendingRequest(isCheck = false) {
    const sentAfter = timesAboutToLeave;
    // A check sent after the press finds the page the household pressed for still arriving.
    const aboutToLeaveSince = () => timesAboutToLeave !== sentAfter || isCheck && pressArrivesFor() > 0;
    const stay = () => stayAndAskAgain(timesAboutToLeave === sentAfter);
    function requestFailed() {
      // A lost connection would replace the page the browser is leaving for.
      if (aboutToLeaveSince()) stay();
      else loseConnection();
    }
    return { aboutToLeaveSince, stay, requestFailed };
  }

  /**
   * The pairing was revoked: nothing of the calendar may remain on screen or in storage when the pairing page opens.
   * That does not wait for a touch: the picture shows the calendar too.
   */
  async function returnToPairing() {
    endTry();
    lastReply = undefined;
    if (idleness?.holdsPage()) hideHeld();
    startLeaving();
    page.forgetDrafts();
    idleness?.end();
    await snapshots.clearDisconnected(true);
    page.goTo(wallPairingPath);
  }

  /**
   * Asks for the lists reply, on a page that asks for it. Resolves to what it says; to undefined on a page that does
   * not ask; and to "not shown" when the page left for pairing or showed a server error instead. A request that
   * fails rejects, as a snapshot request does.
   */
  async function askListsReply(isCurrent: () => boolean): Promise<ListsState | "not shown" | undefined> {
    const about = live.listsAbout?.();
    if (about === undefined) return undefined;
    const reply = await network.request({ url: wallListsReplyUrl(about.list), timeout: serverAnswerTimeout });
    const body = reply.status >= 200 && reply.status <= 299 ? await reply.text() : "";
    if (!isCurrent()) return "not shown";
    if (reply.status === 403) {
      await returnToPairing();
      return "not shown";
    }
    if (reply.status === 404) return "missing";
    // Any other status, or a body that is not a lists reply: a server error, not a lost connection.
    const lists = readListsReply(body);
    if (lists === undefined) live.afterServerError?.();
    return lists ?? "not shown";
  }

  /**
   * Asks for the meal plan reply, on the meal plan. Resolves to what it says; to undefined on a page that does not ask;
   * and to "not shown" when the page left for pairing or showed a server error instead. A request that fails rejects,
   * as a snapshot request does.
   */
  async function askMealPlanReply(isCurrent: () => boolean): Promise<MealPlanReply | "not shown" | undefined> {
    const url = live.mealPlanReplyUrl?.();
    if (url === undefined) return undefined;
    const reply = await network.request({ url, timeout: serverAnswerTimeout });
    const body = reply.status >= 200 && reply.status <= 299 ? await reply.text() : "";
    if (!isCurrent()) return "not shown";
    if (reply.status === 403) {
      await returnToPairing();
      return "not shown";
    }
    // Any other status, or a body that is not a meal plan reply: a server error, not a lost connection.
    const plan = readMealPlanReply(body);
    if (plan === undefined) live.afterServerError?.();
    return plan ?? "not shown";
  }

  /** Asks the server for a snapshot. Resolves to the reply once it has been kept and shown, and to undefined otherwise. */
  async function askServer() {
    const query = new URLSearchParams(live.snapshotQuery());
    const requestedAt = clock.now();
    const request = ++latestRequest;
    const isCurrent = () => request === latestRequest && request > lastTooLate && !leaving;
    const { aboutToLeaveSince, stay, requestFailed } = sendingRequest(true);
    try {
      // A query that names nothing is answered about the household's current month.
      const url = String(query) === "" ? wallSnapshotPath : wallSnapshotPath + "?" + query;
      const reply = await network.request({ url, timeout: serverAnswerTimeout });
      if (!isCurrent()) return undefined;
      if (reply.status === 403) {
        await returnToPairing();
        return undefined;
      }
      if (reply.status < 200 || reply.status > 299) {
        live.afterServerError?.();
        return undefined;
      }
      const body = await reply.text();
      if (!isCurrent()) return undefined;
      let snapshot: SnapshotReply;
      try {
        snapshot = JSON.parse(body);
      } catch {
        // The server answered, with something that is not a snapshot: a server error, not a lost connection.
        live.afterServerError?.();
        return undefined;
      }
      if (!await whileWaitingForLock(snapshots.keep(snapshot, requestedAt, true, () => request > lastTooLate)) || !isCurrent()) return undefined;
      serverLost = undefined;
      stopWaitingForExpiry();
      lastReply = { snapshot, requestedAt };
      // The server is back. The page can be let go before this reply is followed, by the idle settings it brings, and then
      // goes where the disconnected calendar page would have taken it, and not to that page.
      if (held?.returnsTo) held.outcome = { goTo: held.returnsTo };
      if (snapshot.appearance) page.applyAppearance(snapshot.appearance);
      idleness?.showCalendar(snapshot);
      if (snapshot.idleSettings) {
        page.applyIdleSettings(snapshot.idleSettings);
        idleness?.idleSettingsChanged(snapshot);
      }
      const lists = await askListsReply(isCurrent);
      if (lists === "not shown" || !isCurrent()) return undefined;
      const plan = await askMealPlanReply(isCurrent);
      if (plan === "not shown" || !isCurrent()) return undefined;
      const means = live.afterReply(snapshot, lists, plan);
      const opensAgainAt = live.opensAgainAt ?? live.restoredAt;
      const outcome = !saysConnectionLost || means !== "stay" ? means : opensAgainAt === undefined ? "reload" : { goTo: opensAgainAt };
      // A reload or a move of the page's own would replace the navigation the household started, so it waits. What is out
      // of date may be what may no longer be shown, and leaves the screen now all the same.
      if (aboutToLeaveSince()) {
        if (outcome !== "stay") holdFor(outcome, held?.returnsTo);
        stay();
      } else followReply(outcome);
      return snapshot;
    } catch {
      if (isCurrent()) requestFailed();
      return undefined;
    }
  }

  async function refresh() {
    if (asking || leaving) return;
    stopWaiting();
    if (live.isSendingChange?.()) {
      stopWaiting = clock.wait(retryInterval, refresh);
      return;
    }
    asking = true;
    const { aboutToLeaveSince } = sendingRequest(true);
    try {
      await askServer();
    } finally {
      asking = false;
      showHeld();
      if (!aboutToLeaveSince()) {
        pressArrivesUntil = undefined;
        followHeld();
      }
      if (!leaving) waitForNextRequest();
    }
  }

  function waitForNextRequest() {
    stopWaiting();
    const usual = saysConnectionLost ? retryInterval : live.nextRequestAfter?.() ?? refreshInterval;
    const arrivesFor = pressArrivesFor();
    stopWaiting = clock.wait(askAgainSoon ? retryInterval : arrivesFor > 0 ? Math.min(usual, arrivesFor) : usual, refresh);
    askAgainSoon = false;
  }

  /**
   * Shows the page: at once, unless the display was disconnected. What that left behind is cleared before anyone sees the
   * page. Should another page of this display lose the server as this one waits for the lock, what that page keeps stays.
   */
  async function openAndReveal() {
    const wasDisconnected = snapshots.wasDisconnected();
    const ready = wasDisconnected ? snapshots.clearDisconnected() : snapshots.withLock(() => undefined).catch(() => undefined);
    page.undertakeReveal();
    if (!wasDisconnected) page.reveal();
    await ready;
    if (wasDisconnected) page.reveal();
    return true;
  }

  /** The browser is about to leave the page, for what the household pressed. */
  function pressBegins() {
    timesAboutToLeave++;
    // A page that leaves by itself asks no more.
    if (!leaving) pressArrivesUntil ??= clock.monotonic() + longestDeparture;
  }

  /**
   * Whether a pressed page is asked for before this one is left for it. With no service worker ready the browser would show
   * a page of its own in place of one that does not come, and nothing returns from there. A page that leaves already is
   * leaving for something the server has just sent.
   */
  const triesPresses = () => canWorkDisconnected && !canGoDisconnected && (!leaving || saysNotShown);

  function endTry() {
    trying?.showTrying(false);
    trying = undefined;
  }

  /**
   * Opens a pressed page once the server has answered a request for it. Until then the press counts as one whose page is
   * arriving: no check replaces the page. If the server does not answer, it is lost, as it is when a check fails, and
   * `unanswered` is called before the page says so. A later press takes the place of this one.
   */
  async function tryPress(pressed: PressedLink, unanswered?: () => void) {
    if (trying?.url === pressed.url) return;
    endTry();
    trying = pressed;
    pressed.showTrying(true);
    pressBegins();
    let answered = true;
    try {
      await (await network.request({ url: pressed.url, timeout: serverAnswerTimeout })).text();
    } catch {
      answered = false;
    }
    if (trying !== pressed) return;
    endTry();
    // The service worker that got ready meanwhile answers for the server.
    if (answered || canGoDisconnected) {
      pressed.open();
      return;
    }
    pressArrivesUntil = undefined;
    if (!leaving) {
      unanswered?.();
      loseConnection();
      giveUpOnWorker();
      if (checking && !leaving && !asking) waitForNextRequest();
    }
    page.sayServerUnreachable();
  }

  /** Calls `isLate` once the page has waited, awake, for longer than what it waits for ever takes. Returns what calls that off. */
  function waitTooLong(isLate: () => void) {
    let looks = 0;
    const look = () => {
      // The page the household pressed for is arriving, which this one would get in the way of.
      if (pressArrivesFor() <= 0) looks++;
      if (looks < longestWaitForChecks.times) stop = clock.wait(longestWaitForChecks.between, look);
      else isLate();
    };
    let stop = clock.wait(longestWaitForChecks.between, look);
    return () => stop();
  }

  /** Nothing is asked until the page has the lock, so it does not stand there as current for longer. */
  function lockIsLate() {
    lastTooLate = latestRequest;
    if (live.sayNotShown) sayNotShown(live.sayNotShown);
    // A page that knows already that the server is lost has said so.
    else if (!serverLost) loseConnection();
  }

  /** Resolves as `done` does, which comes once the browser has granted the page the lock, and looks meanwhile whether that is late. */
  async function whileWaitingForLock<Done>(done: Promise<Done>) {
    if (waitingForLock++ === 0) stopWaitingForLock = waitTooLong(lockIsLate);
    try {
      return await done;
    } finally {
      waitingForLock--;
      stopWaitingForLock();
      if (waitingForLock > 0 && !leaving) stopWaitingForLock = waitTooLong(lockIsLate);
    }
  }

  /**
   * Resolves once the service worker is ready, and so the disconnected calendar page; and without it when the browser
   * refuses it, or has not had it ready for longer than that ever takes. The page then checks with the server all the same.
   */
  function workerReadyOrGivenUp(ready: Promise<unknown>) {
    return new Promise<void>((resolve) => {
      stopWaitingForWorker = waitTooLong(resolve);
      const settle = () => {
        stopWaitingForWorker();
        resolve();
      };
      giveUpOnWorker = settle;
      ready.then(() => {
        canGoDisconnected = true;
        settle();
      }, settle);
    });
  }

  /** The page is not to be shown, and is on no screen. Where it goes is the disconnected calendar page, if there is one. */
  function openElsewhere(url: string) {
    if (canGoDisconnected) page.goTo(url);
    else giveUpContent();
  }

  function beginChecks() {
    checking = true;
    network.onConnectivity((online) => {
      if (online) {
        refresh();
      } else if (!leaving) {
        // Whatever is in flight was asked before the connection went and must not be applied after it.
        latestRequest++;
        loseConnection();
        // A page that stays asks as soon as it does after a failed request; a request in flight sets that wait as
        // it settles.
        if (!leaving && !asking) waitForNextRequest();
      }
    });
    // No page is coming in answer to that post: the server is asked at once, or soon after the request in flight, which
    // the browser may have cancelled as it sent the post.
    network.onUnansweredPost(() => {
      pressArrivesUntil = undefined;
      askAgainSoon = asking;
      live.afterUnansweredPost?.();
      refresh();
    });
    refresh();
  }

  page.listen((happened) => {
    if (happened === "about to leave") {
      endTry();
      pressBegins();
    } else if (happened === "put away") {
      endTry();
      if (held) hideHeld();
      else page.hide();
    } else if (happened === "restored") leave(live.restoredAt);
  });
  const disconnectedPageReady = network.whenDisconnectedPageReady();
  const canWorkDisconnected = disconnectedPageReady !== undefined;
  page.onLinkPress((pressed) => {
    if (!triesPresses()) return false;
    void tryPress(pressed);
    return true;
  });
  const opened = live.open && canWorkDisconnected ? live.open() : openAndReveal();
  // Without the disconnected calendar page the live page is the server's own: it is shown and never asks.
  if (disconnectedPageReady !== undefined) {
    const workerSettled = workerReadyOrGivenUp(disconnectedPageReady);
    Promise.all([whileWaitingForLock(opened), workerSettled]).then(([revealed]) => {
      if (revealed === true) beginChecks();
      else if (revealed) openElsewhere(revealed.goTo);
    }).catch(() => {
      // The live page works without the disconnected calendar page.
    });
  }

  return {
    /** Whether this browser can ever open the disconnected calendar page. */
    canWorkDisconnected,
    isLeaving: () => leaving || saysConnectionLost,
    /** Whether the page waits to be replaced, with nothing on screen that is out of date. It is never shown again as it was. */
    isHeld: () => held !== undefined || saysConnectionLost,
    /** Asks at once, for a press on this page: the household is still here, and what the server says is followed. */
    askServer() {
      pressArrivesUntil = undefined;
      return askServer();
    },
    leave,
    /** Closes an event panel, over the calendar view at `url` that it leads back to. Should it not be closed after all, `keepDraft` keeps what is typed in it. */
    close(url: string, panel: EventPanel, keepDraft?: () => void) {
      // A change that was sent meanwhile is not closed over.
      const open = () => { if (!live.isSendingChange?.()) leave(url, true, panel.close); };
      if (triesPresses()) void tryPress({ url, open, showTrying: panel.showTrying }, keepDraft);
      else open();
    },
    sendingRequest: () => sendingRequest(),
  };
}

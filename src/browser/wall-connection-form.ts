// A form's part in the connection behaviour: what the form shows about the connection and what it changes, whether
// its button can be pressed, and how its change is sent. The draft stays as the household typed it throughout.
// What the form changes is its subject (FormSubject in wall-connection.ts): an event of the calendar, as on the add
// form, the edit form and the delete confirmation, or anything else the server stores. A form about an event reached
// from a calendar view other than the month view leaves for that view's disconnected page when the connection is lost.
// Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import { readChangeReply } from "./change-reply.ts";
// The words a page shows in place of everything of a list beside a draft while the server is lost, as a widget whose
// content is not kept shows them on the disconnected calendar page.
import { unavailableWhileDisconnected } from "./kept-regions.ts";
import {
  calendarViewParameters, calendarViewUrl, carriedSnapshotParameters, carryingCalendarView, changeScopes, disconnectedCalendarViewUrl,
  mayNotBeSaved, newWallEventUrl, occurrenceParameter, returnViewOf, scopeParameter, wallListsPath, wallListsReplyUrl, wallListUrl,
} from "./wall-addresses.ts";
import { listNoLongerAvailable, readListsReply } from "./lists-reply.ts";
import { keepLivePageCurrent } from "./wall-connection-live-page.ts";
import { followPost } from "./wall-connection-post.ts";
import { calendarBehind } from "./wall-connection-event-panel.ts";
import { refreshInterval, retryInterval, serverAnswerTimeout } from "./wall-connection-timing.ts";
import type { SnapshotStore } from "./calendar-snapshot.ts";
import type { ListsState } from "./wall-connection-live-page.ts";
import type { EventFormSubject, FormState, FormView, WallDisplayAdapters } from "./wall-connection.ts";

/**
 * What a form's messages call the event it changes: a single event, one occurrence of a series, or an entire series.
 * `sinceOpened` says that it changed without saying who changed it.
 */
function eventNamesOf(subject: EventFormSubject) {
  const sinceOpened = " has changed since you opened this form.";
  if (subject.scope === changeScopes.series) {
    return { name: "series", changed: "this series", sinceOpened: "This series" + sinceOpened, missing: "Series" };
  }
  if (subject.occurrence !== undefined) {
    return {
      name: "occurrence", changed: "this occurrence or its series", sinceOpened: "This occurrence or its series" + sinceOpened, missing: "Occurrence",
    };
  }
  return { name: "event", changed: "this event", sinceOpened: "This event" + sinceOpened, missing: "Event" };
}

/** What a form's messages say about the server, by its subject: the calendar's server, or the server as a whole. */
function serverWordsOf(view: FormView) {
  if (view.subject.about === "event") {
    return {
      connectionLost: "Calendar connection lost. " + view.action + " is unavailable.",
      unavailable: "The calendar server is unavailable. " + view.action + " is paused.",
      notAccepted: "The calendar server did not accept this change.",
    };
  }
  return {
    connectionLost: "Server connection lost. " + view.action + " is paused.",
    unavailable: "The server is unavailable. " + view.action + " is paused.",
    notAccepted: "The server did not accept this change.",
  };
}

/**
 * What a page about an entire series says of a post that got no answer, whether or not the server answers since. The
 * password's field is emptied.
 */
export const unansweredSeriesPosts = {
  save: `The server did not answer. ${mayNotBeSaved} Type the administrator password again to save.`,
  cancel: "The server did not answer, so nothing was cancelled. Press Cancel again. To save, type the administrator password again.",
  review: "The server did not answer, so the current series is not shown. Press the button again.",
} as const;

export function connectFormView(adapters: WallDisplayAdapters, snapshots: SnapshotStore, view: FormView) {
  const { network } = adapters;
  // Undefined on a form about anything else the server stores.
  const event = view.subject.about === "event" ? view.subject : undefined;
  // On a form about an event, the snapshot the form keeps, and the view it leaves for, are those of the view it leads
  // back to.
  const returnView = event && returnViewOf(event);
  // On the index and a list's page: what the page shows around its form, and what its messages call what it changes.
  // Undefined on every other form.
  const page = view.subject.about === "stored" && view.subject.page ? { ...view.subject.page, name: view.subject.name } : undefined;
  // On a form about anything else the server stores: the calendar view its address carries, the view the wall left.
  const carried = view.subject.about === "stored" ? view.subject.returnView : undefined;
  // Whether a lost connection leaves for the disconnected calendar while no draft is open on it: the index, a list's
  // page, the rename and item forms and a meal slot's form. Every other form stays, whatever it holds. A rename, item
  // or meal slot form the server rendered with an error was refused a save of the draft it was rendered with, which
  // is open on it whether or not it has been typed into since.
  const leavesWithoutDraft = page !== undefined
    || (view.subject.about === "stored" && view.subject.staysOnlyWithDraft === true && view.renderedError === "");
  // Where the page is opened anew by itself: the page that is the server's answer to a form is at the address of that post.
  const pageAddress = page === undefined ? undefined : page.list === undefined ? carryingCalendarView(wallListsPath, carried) : wallListUrl(page.list, carried);
  const words = serverWordsOf(view);
  // The add form, a form about an entire series, which carries the administrator password, and the form of the
  // index or a list's page, which adds something new: the browser sends it as an ordinary form. Of such a form's
  // fields this module reads the revision alone, for its snapshot requests: the whole form is read only where the
  // change is sent from here, which is never the case for these.
  const sentByBrowser = event === undefined ? page !== undefined : event.event === undefined || event.scope === changeScopes.series;
  // The revision of what the index or a list's page shows around the form, which the lists reply is compared with.
  let shownRevision = page?.revision;
  // Whether the current panel holds what the form changes as it is now: as the server rendered it, or as the module
  // put it from a stale change reply.
  let holdsCurrent = view.renderedCurrent;
  // On a form of its own: whether that is being asked for afresh after the server was lost. Until it is told the form
  // cannot be saved: the answer puts a new revision into the form, and a save pressed before would carry one that the
  // household was not shown (#453).
  let asksAfresh = false;
  // Whether that was answered with something other than what the form changes, which is that it is gone, or nothing that
  // can be read. It is not asked again until the server is lost again.
  let askedInVain = false;
  // How many times the connection was lost: what was asked before a loss is not shown after it.
  let losses = 0;
  // How many of those there had been as the form asked for what it changes afresh.
  let lossesAsAsked = 0;
  // From the press of the button until the change has an outcome. Nothing else is asked meanwhile.
  let saving = false;
  // What the form shows now. Until the first reply it shows what the server rendered.
  let canSubmit = true;
  let showsDraft = true;
  // What the page shows in place of its subject beside the draft: empty while it shows the subject.
  let replacedBy = "";
  // The error line: what the server said when it refused the last change. It starts as the server rendered it: a
  // form the browser sends is refused with a whole new page, and that page's error line is all this module learns
  // of the refusal (#92).
  let error = view.renderedError;
  // The field that refusal is about, marked in error for as long as the error line says so.
  let fieldInError = view.renderedFieldInError;
  // The panel a form about an event is in, and the calendar behind it.
  const { panel } = view;
  const behind = panel && returnView && calendarBehind(panel, returnView, adapters.clock, () => live.isHeld());
  // A deletion that was stored leaves nothing that could have changed: what it is told of is another wall display's change.
  const deletes = view.action === "Deleting";
  // Whether the answer to a save was lost and the form has shown no change since. The change it shows next may be that
  // save's own, so it does not say who made it. On a form about an event a later save that is
  // refused as invalid or during a pause ends it too: the server looks at the revision before either, so nothing had
  // changed. Whether the event is there and the calendar may be changed it looks at first: those answers end nothing. The
  // draft the form was opened with may have been kept after such a save.
  let answerLost = panel?.draftAfterLostAnswer ?? false;
  // On a form about a saved event: the revision the last snapshot request asked about, and the one the form holds since. A
  // review can put a newer one into the form while that request is on its way: what its reply then says of a change is
  // about what the household has just been shown.
  let askedRevision: string | undefined;
  let heldRevision: string | undefined;
  // Whether a save is on its way whose answer may still come.
  let awaitsAnswer = false;
  // Whether that refusal arrived while the form could not be saved, as one does after the offline signal.
  let refusedWhileUnavailable = false;
  // Whether the button asks for the current event, which another wall display changed, in place of sending the change.
  let asksForCurrentEvent = false;
  // Whether the browser is sending the form: until its answer comes, or the server has said something else.
  let sentNatively = false;
  // What is said of the last post of a page about an entire series when it got no answer.
  let unanswered = "";
  // Shows the form as it was last shown, with the error line as it is now.
  let showAgain: (() => void) | undefined;
  // Such a post that the browser is sending, which holds the form until its answer takes the page's place.
  const post = followPost<keyof typeof unansweredSeriesPosts>(adapters.clock, {
    changed: showWait,
    unanswered(sent) {
      sentNatively = false;
      unanswered = unansweredSeriesPosts[sent];
      view.forgetPassword();
      showWait();
    },
  });
  /** Shows the form as it was last shown, or else as the server rendered it, with what there is to say of a post. */
  function showWait() {
    if (showAgain) showAgain();
    else show("", { showsDraft, showsCurrentEvent: view.renderedCurrent });
  }

  /** Keeps the draft for the next time the form is opened, which then knows whether a save of it was never answered. */
  function keepDraft() {
    panel?.keepDraft(answerLost || awaitsAnswer);
  }

  /** Puts this on the error line, with the field it is about. A line about no field marks none. */
  function setError(message: string, field?: string) {
    error = message;
    fieldInError = field;
  }

  function show(message: string, shown: Partial<Omit<FormState, "error" | "fieldInError">> & Pick<FormState, "showsDraft" | "showsCurrentEvent">) {
    const state = {
      message,
      canSubmit: message === "",
      awaitsServer: false,
      isSending: false,
      buttonReads: undefined,
      checksRequiredFields: true,
      offersReturn: false,
      // What replaced the subject stays until the subject is asked for afresh.
      subjectReplacedBy: replacedBy,
      ...shown,
    };
    canSubmit = state.canSubmit;
    showsDraft = state.showsDraft;
    replacedBy = state.subjectReplacedBy;
    asksForCurrentEvent = state.buttonReads !== undefined;
    showAgain = () => view.show({
      ...state, message: [post.words(), unanswered, state.message].filter(Boolean).join(" "), isSending: post.onItsWay() !== undefined,
      error, fieldInError,
    });
    showAgain();
  }

  /** The server answered, but not with what was asked for. The draft stays as visible as it was. */
  function showServerUnavailable() {
    show(words.unavailable, { awaitsServer: true, showsDraft, showsCurrentEvent: false });
  }

  /**
   * The server answers again. An error line from before the form could not be saved is about a draft the household has
   * since been unable to send, and goes. One that arrived while it could not be saved has not had its press yet, and
   * stays until that press.
   */
  function dropOldError() {
    if (!canSubmit && !refusedWhileUnavailable) setError("");
  }

  /** Saving has come back. */
  function resumeSaving(panels: Pick<FormState, "showsDraft" | "showsCurrentEvent"> & { subjectReplacedBy?: string }) {
    dropOldError();
    show("", panels);
  }

  /**
   * The server answers again after it was lost, and the page showed "Unavailable while disconnected" in place of its
   * subject: what the page showed of it is asked for afresh around the draft. The index and a list's page ask the
   * lists reply for it; a form of its own whose current panel held its subject asks for its subject as it is now, as the
   * press of "Review current event" does, and cannot be saved until that is answered; any other form showed nothing of
   * its subject but the draft.
   */
  async function askForSubjectAfresh(lists: ListsState | undefined) {
    if (page === undefined) {
      if (!holdsCurrent) {
        resumeSaving({ showsDraft: true, showsCurrentEvent: true, subjectReplacedBy: "" });
        return;
      }
      // The snapshot requests go on meanwhile, and ask nothing more. Should this one get no answer, the connection is
      // lost again, and the next reply asks again.
      if (asksAfresh) return;
      asksAfresh = true;
      lossesAsAsked = losses;
      dropOldError();
      showAgain?.();
      try {
        await askForCurrentEvent();
      } finally {
        asksAfresh = false;
      }
      return;
    }
    // Only a list's page is told its list is missing: the index is about no one list. It offers the way back to Lists,
    // and no draft can be saved to a list that is gone.
    if (lists === "missing") {
      show(listNoLongerAvailable, { showsDraft: true, showsCurrentEvent: true, offersReturn: true });
      return;
    }
    const lossesBefore = losses;
    const { requestFailed } = live.sendingRequest();
    try {
      const reply = await network.request({ url: wallListsReplyUrl(page.list, true, carried), timeout: serverAnswerTimeout });
      const fresh = reply.status >= 200 && reply.status <= 299 ? readListsReply(await reply.text()) : undefined;
      if (losses !== lossesBefore || live.isLeaving()) return;
      if (fresh?.content === undefined) {
        showServerUnavailable();
        return;
      }
      view.putPage(fresh.content);
      shownRevision = fresh.revision;
      show("", { showsDraft: true, showsCurrentEvent: true, subjectReplacedBy: "" });
    } catch {
      if (losses === lossesBefore) requestFailed();
    }
  }

  const live = keepLivePageCurrent(adapters, snapshots, {
    snapshotQuery(): Record<string, string> {
      // A form about anything else the server stores asks only whether the server answers, about the view the wall left.
      if (event === undefined || returnView === undefined) return carriedSnapshotParameters(carried);
      if (event.event === undefined) return calendarViewParameters(returnView);
      // The form holds a newer revision once the household has reviewed a stale change. A form about one
      // occurrence of a series asks about that occurrence: the series' one revision changes with any of them.
      // A form about an entire series says that it is: its series is there whatever became of that occurrence.
      const revision = String(view.revision());
      askedRevision = heldRevision = revision;
      return {
        ...calendarViewParameters(returnView), event: event.event, revision,
        ...(event.occurrence === undefined ? {} : { [occurrenceParameter]: event.occurrence }),
        ...(event.scope === changeScopes.series ? { [scopeParameter]: event.scope } : {}),
      };
    },
    // The index and a list's page ask the lists reply whether what they show has changed.
    listsAbout: () => page && { list: page.list },
    afterReply(reply, lists) {
      // The snapshot reply says nothing about anything else the server stores: that the server answered is all it
      // tells. The lists reply tells the index and a list's page whether what they show changed.
      if (event === undefined) {
        const changed = lists !== undefined && (lists === "missing" || lists.revision !== shownRevision);
        // With no draft in progress the page is replaced by what it shows now. With one, it stays as it is. It is opened
        // by its own address and never loaded again: it can be the server's answer to a form, a refused one or a move
        // or a removal, and the browser loads such a page again by sending that form a second time.
        if (pageAddress && !view.hasDraft() && (changed || replacedBy !== "")) return { goTo: pageAddress, keepsPlace: true };
        const isToldAfresh = replacedBy !== "" && !askedInVain;
        // A form of its own stays as it was, paused, until it is told: the index and a list's page only add something.
        if (page || !isToldAfresh) resumeSaving({ showsDraft: true, showsCurrentEvent: true });
        if (isToldAfresh) void askForSubjectAfresh(lists);
        return "stay";
      }
      sentNatively = false;
      const names = eventNamesOf(event);
      // A change since the review is told by the next reply, which is asked for at the revision the form holds now.
      const eventState = reply.eventState === "changed" && askedRevision !== heldRevision ? "current" : reply.eventState;
      const panels = { showsDraft: eventState !== "missing", showsCurrentEvent: eventState === "current" };
      if (eventState === "restricted") {
        panel?.discardDraft("not shown");
        return { goTo: calendarViewUrl(returnViewOf(event)) };
      }
      behind?.follow(reply);
      if (eventState === "missing") {
        panel?.discardDraft("gone");
        show(names.missing + " no longer available.", { ...panels, offersReturn: true });
      } else if (reply.canEdit !== true) {
        show("Calendar is read-only. " + view.action + " is unavailable.", panels);
      } else if (eventState === "changed") {
        show(answerLost ? names.sinceOpened : "Another wall display changed " + names.changed + ".", {
          ...panels, canSubmit: true, buttonReads: "Review current " + names.name, checksRequiredFields: false,
        });
      } else {
        resumeSaving(panels);
      }
      return "stay";
    },
    /**
     * The draft stays as visible as it was: the household can read it and go on typing through an outage. A form about
     * an event reached from a calendar view other than the month view leaves for that view's disconnected page, as the
     * details it was reached through do. Of anything else the server stores nothing else stays: the index, a list's
     * page, and the rename, item and meal slot forms with no draft in progress leave for the disconnected calendar,
     * and every other page says "Unavailable while disconnected" in place of its subject.
     */
    afterConnectionLoss() {
      losses++;
      askedInVain = false;
      sentNatively = false;
      if (event !== undefined) {
        // The page goes and the draft does not: the form has it again once it is opened again.
        // The series review stays, reached from any view: nothing keeps the draft it holds. So does a form that has to say
        // that a post of it got no answer.
        const leaves = event.returnView !== undefined && !view.cancelPosts && unanswered === "" && post.onItsWay() === undefined;
        if (leaves) keepDraft();
        if (leaves && event.returnView !== undefined) return { goTo: disconnectedCalendarViewUrl(event.returnView) };
        show(words.connectionLost, { awaitsServer: true, showsDraft, showsCurrentEvent: false });
        return "stay";
      }
      if (leavesWithoutDraft && !view.hasDraft()) return { goTo: disconnectedCalendarViewUrl(carried) };
      show(words.connectionLost, { awaitsServer: true, showsDraft, showsCurrentEvent: true, subjectReplacedBy: unavailableWhileDisconnected });
      return "stay";
    },
    afterUnansweredPost: post.end,
    afterServerError() {
      sentNatively = false;
      showServerUnavailable();
    },
    ...(behind ? { calendarMayNotBeShown: behind.mayNotBeShown } : {}),
    isSendingChange: () => saving,
    // A page about an entire series can be the server's answer to a form the browser posted, the series review among them,
    // which loading it again would send again. The form's own address opens it, with the draft that was kept.
    restoredAt: event?.scope === changeScopes.series ? view.address : undefined,
    opensAgainAt: pageAddress ?? (returnView && event?.event === undefined ? newWallEventUrl(returnView) : view.address),
    // A form that cannot be sent is waiting for the connection or the permission to come back.
    nextRequestAfter: () => canSubmit ? refreshInterval : retryInterval,
  });

  /** Puts what the server said of a refused change on the error line, and shows the form: as it was, unless told how. */
  function showRefusal(message: string, showForm = () => showAgain?.(), field?: string) {
    setError(message, field);
    // The form that asks for what it changes afresh is unavailable for that alone, and is not once this is shown, unless
    // the connection was lost again before this came.
    refusedWhileUnavailable = !canSubmit && !(asksAfresh && losses === lossesAsAsked);
    showForm();
  }

  /**
   * What the form changes was asked for afresh and not told. The form can be saved at the revision it holds, which the
   * server refuses if it is no longer the current one, and goes on showing nothing of what it changes.
   */
  function showAskedInVain(message: string) {
    askedInVain = true;
    showRefusal(message, () => show("", { showsDraft: true, showsCurrentEvent: true }));
  }

  /**
   * Shows a refusal that is about the draft: what it holds, or that what it changes has changed. On the rename,
   * item and meal slot forms the field that holds it is marked in error. Focus moves to it only in answer to a press,
   * so that it does not move from under the household when the module asks for the current state on its own.
   */
  function showDraftRefusal(message: string, answersPress: boolean, showForm = () => showAgain?.()) {
    const field = view.subject.about === "stored" ? view.subject.draftField : undefined;
    showRefusal(message, showForm, field);
    if (field !== undefined && answersPress) view.focusField(field);
  }

  /** Sends the change once. */
  function sendChange() {
    return requestChangeReply({ form: view.read() });
  }

  /** Asks the form's own address for the event as it is now, and sends no change: the form is not read. */
  function askForCurrentEvent() {
    return requestChangeReply({ asksForJson: true });
  }

  /**
   * Sends one request to the form's own address, which is answered with a change reply, and shows what that reply
   * says. Whatever becomes of the request, the display never sends it again on its own.
   */
  async function requestChangeReply(request: { form: string } | { asksForJson: true }) {
    const { requestFailed } = live.sendingRequest();
    const sendsChange = "form" in request;
    const saves = sendsChange && !deletes;
    awaitsAnswer = saves;
    try {
      const reply = await network.request({ url: view.address, timeout: serverAnswerTimeout, ...request });
      const change = readChangeReply(await reply.text());
      // Acted on even after the offline signal, unlike a snapshot reply: the server has answered about this very change.
      if (change === undefined) {
        // The server answered, but not with a change reply. With a status that says the request succeeded it may
        // have applied the change, and so it may with a server error, which something in front of the server can answer
        // with once the change is stored: the next reply tells the household. With any other it did not.
        const mayBeStored = (reply.status >= 200 && reply.status <= 299) || reply.status >= 500;
        if (saves && mayBeStored) answerLost = true;
        if (mayBeStored) showServerUnavailable();
        else if (asksAfresh) showAskedInVain("");
        else showRefusal(words.notAccepted);
      } else if (change.outcome === "applied") {
        if (deletes) panel?.discardDraft("gone");
        else panel?.discardDraft();
        // The calendar is there again at once, and with the change as the next page comes.
        live.leave(change.location, panel && true, panel?.close);
      } else if (change.outcome === "missing" && view.subject.about === "stored") {
        // No snapshot reply can say so of anything but an event: the error line does, and the draft stays. The reply
        // says what is gone when it is not what the form changes, as the list of an item form.
        const gone = change.message ?? view.subject.name + " no longer available.";
        if (asksAfresh) showAskedInVain(gone);
        else showRefusal(gone);
      } else if (change.outcome === "missing" || change.outcome === "not-permitted") {
        // No such event, or no longer permitted: the next snapshot reply says which, and what to show.
        await live.askServer();
      } else if (change.outcome === "stale") {
        // The server answers every question about anything but an event as a stale save, changed or not: at the
        // revision the form holds nothing changed, and there is nothing to say (#453).
        const unchanged = !sendsChange && view.subject.about === "stored" && change.revision === view.revision();
        view.putCurrent({ html: change.currentEventHtml, revision: change.revision });
        heldRevision = change.revision;
        holdsCurrent = true;
        const showCurrent = () => show("", { showsDraft: true, showsCurrentEvent: true, subjectReplacedBy: "" });
        if (unchanged) {
          showCurrent();
          return;
        }
        const message = answerLost ? change.messageAfterLostAnswer ?? change.message : change.message;
        answerLost = false;
        showDraftRefusal(message, sendsChange, showCurrent);
      } else if (change.outcome === "invalid") {
        showDraftRefusal(change.message, sendsChange);
      } else {
        showRefusal(change.message);
      }
      if (saves && event !== undefined && (change?.outcome === "invalid" || change?.outcome === "paused")) answerLost = false;
    } catch {
      // The change may or may not have reached the server, or the current event was not told. The next snapshot
      // reply tells the household.
      if (saves) answerLost = true;
      requestFailed();
    } finally {
      awaitsAnswer = false;
    }
  }

  /**
   * The household pressed the button: the change is sent only if the server says, now, that the display may make it.
   * The calendar's permission is asked of a form about an event alone: of any other, only that the server answers.
   * A press of "Review current event" sends no change. It makes one request, which asks for the current event, and
   * asks for no snapshot first: the change reply to it says whether the event is there and may be changed. A form
   * the browser sends is posted by the browser, as before, and the page that answers it shows the current event.
   */
  async function save() {
    if (!canSubmit || saving || post.onItsWay() !== undefined || live.isLeaving()) return;
    saving = true;
    // What the error line says was about the press before this one, and so is what is said of a post without an answer.
    if (error !== "" || unanswered !== "") {
      setError("");
      unanswered = "";
      showAgain?.();
    }
    try {
      if (asksForCurrentEvent && !sentByBrowser) {
        await askForCurrentEvent();
        return;
      }
      const reviewed = event === undefined ? view.revision() : undefined;
      const reply = await live.askServer();
      const mayChange = reply !== undefined && (event === undefined || reply.canEdit === true);
      // Cancel can have been pressed on the series review while the server was asked, and its post is on its way.
      if (!mayChange || !canSubmit || post.onItsWay() !== undefined || live.isLeaving()) return;
      // What the form changes, asked for afresh after an outage, was told while the server was asked, and it is another
      // than at the press: the form now shows it for review with the error line that says so, and the next press saves.
      if (event === undefined && view.revision() !== reviewed) return;
      if (sentByBrowser) {
        sentNatively = true;
        const lostBefore = answerLost;
        // The page that answers replaces this one: while this one is here, nobody has heard what became of the save. The
        // press of the review saves nothing, as the server has said that the form is out of date.
        if (!asksForCurrentEvent && !deletes) answerLost = true;
        // Should the answer never come, the draft is there with the identity of its one save.
        panel?.keepDraft(answerLost, "sent");
        const sent = view.submitNatively(lostBefore);
        if (sent && event?.scope === changeScopes.series && view.action === "Saving") post.begin(asksForCurrentEvent ? "review" : "save");
      } else await sendChange();
    } finally {
      saving = false;
    }
  }

  view.onCancelPost(() => {
    unanswered = "";
    post.begin("cancel");
    // The series form that answers can find the series changed, which may be by the save that got no answer.
    return answerLost;
  });

  // A change that is on its way is not closed over: what became of it is told on the panel.
  panel?.onDismiss((dismissal) => {
    if (saving || sentNatively || post.onItsWay() !== undefined || live.isLeaving() || returnView === undefined) return;
    if (dismissal === "keeps the draft") keepDraft();
    else panel.discardDraft();
    live.leave(calendarViewUrl(returnView), true, panel.close);
  });

  // Without the disconnected calendar page the form is the server's own: the browser sends it.
  if (live.canWorkDisconnected) view.onSubmit(save);
}

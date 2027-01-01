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

/** What a form's messages call the event it changes: a single event, one occurrence of a series, or an entire series. */
function eventNamesOf(subject: EventFormSubject) {
  if (subject.scope === changeScopes.series) return { name: "series", changed: "this series", missing: "Series" };
  if (subject.occurrence !== undefined) return { name: "occurrence", changed: "this occurrence or its series", missing: "Occurrence" };
  return { name: "event", changed: "this event", missing: "Event" };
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
  // How many times the connection was lost: what was asked before a loss is not shown after it.
  let losses = 0;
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
  // Whether that refusal arrived while the form could not be saved, as one does after the offline signal.
  let refusedWhileUnavailable = false;
  // Whether the button asks for the current event, which another wall display changed, in place of sending the change.
  let asksForCurrentEvent = false;
  // The panel a form about an event is in, and the calendar behind it.
  const { panel } = view;
  const behind = panel && returnView && calendarBehind(panel, returnView, adapters.clock, () => live.isHeld());
  // Whether the browser is sending the form: until its answer comes, or the server has said something else.
  let sentNatively = false;
  // What is said of the last post of a page about an entire series when it got no answer.
  let unanswered = "";
  // Whether a save of this form got no answer: a change of the series since may be that save.
  let saveUnanswered = false;
  // Shows the form as it was last shown, with the error line as it is now.
  let showAgain: (() => void) | undefined;
  // Such a post that the browser is sending, which holds the form until its answer takes the page's place.
  const post = followPost<keyof typeof unansweredSeriesPosts>(adapters.clock, {
    changed: showWait,
    unanswered(sent) {
      sentNatively = false;
      unanswered = unansweredSeriesPosts[sent];
      if (sent === "save") saveUnanswered = true;
      view.forgetPassword();
      showWait();
    },
  });
  /** Shows the form as it was last shown, or else as the server rendered it, with what there is to say of a post. */
  function showWait() {
    if (showAgain) showAgain();
    else show("", { showsDraft, showsCurrentEvent: view.renderedCurrent });
  }

  function show(message: string, shown: Partial<Omit<FormState, "error">> & Pick<FormState, "showsDraft" | "showsCurrentEvent">) {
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
      ...state, message: [post.words(), unanswered, state.message].filter(Boolean).join(" "), isSending: post.onItsWay() !== undefined, error,
    });
    showAgain();
  }

  /** The server answered, but not with what was asked for. The draft stays as visible as it was. */
  function showServerUnavailable() {
    show(words.unavailable, { awaitsServer: true, showsDraft, showsCurrentEvent: false });
  }

  /**
   * Saving has come back. An error line from before the form could not be saved is about a draft the household has
   * since been unable to send, and goes. One that arrived while it could not be saved has not had its press yet, and
   * stays until that press.
   */
  function resumeSaving(panels: Pick<FormState, "showsDraft" | "showsCurrentEvent">) {
    if (!canSubmit && !refusedWhileUnavailable) error = "";
    show("", panels);
  }

  /**
   * The server answers again after it was lost, and the page showed "Unavailable while disconnected" in place of its
   * subject: what the page showed of it is asked for afresh around the draft. The index and a list's page ask the
   * lists reply for it; a form of its own whose current panel held its subject asks for its subject as it is now, as the
   * press of "Review current event" does, and any other form showed nothing of its subject but the draft.
   */
  async function askForSubjectAfresh(lists: ListsState | undefined) {
    if (page === undefined) {
      if (holdsCurrent) await askForCurrentEvent();
      else show("", { showsDraft: true, showsCurrentEvent: true, subjectReplacedBy: "" });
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
      return {
        ...calendarViewParameters(returnView), event: event.event, revision: String(view.revision()),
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
        resumeSaving({ showsDraft: true, showsCurrentEvent: true });
        if (replacedBy !== "") void askForSubjectAfresh(lists);
        return "stay";
      }
      sentNatively = false;
      const names = eventNamesOf(event);
      const panels = { showsDraft: reply.eventState !== "missing", showsCurrentEvent: reply.eventState === "current" };
      if (reply.eventState === "restricted") {
        panel?.discardDraft("not shown");
        return { goTo: calendarViewUrl(returnViewOf(event)) };
      }
      behind?.follow(reply);
      if (reply.eventState === "missing") {
        panel?.discardDraft("gone");
        show(names.missing + " no longer available.", { ...panels, offersReturn: true });
      } else if (reply.canEdit !== true) {
        show("Calendar is read-only. " + view.action + " is unavailable.", panels);
      } else if (reply.eventState === "changed") {
        show(saveUnanswered || post.onItsWay() === "save" ? "This " + names.name + " has changed since you opened this form." : "Another wall display changed " + names.changed + ".", {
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
      sentNatively = false;
      if (event !== undefined) {
        // The page goes and the draft does not: the form has it again once it is opened again.
        // The series review stays, reached from any view: nothing keeps the draft it holds. So does a form that has to say
        // that a post of it got no answer.
        const leaves = event.returnView !== undefined && !view.cancelPosts && unanswered === "" && post.onItsWay() === undefined;
        if (leaves) panel?.keepDraft();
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
  function showRefusal(message: string, showForm = () => showAgain?.()) {
    error = message;
    refusedWhileUnavailable = !canSubmit;
    showForm();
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
    try {
      const reply = await network.request({ url: view.address, timeout: serverAnswerTimeout, ...request });
      const change = readChangeReply(await reply.text());
      // Acted on even after the offline signal, unlike a snapshot reply: the server has answered about this very change.
      if (change === undefined) {
        // The server answered, but not with a change reply. With a status that says the request succeeded it may
        // have applied the change: the next snapshot reply tells the household. With any other it did not.
        if (reply.status >= 200 && reply.status <= 299) showServerUnavailable();
        else showRefusal(words.notAccepted);
      } else if (change.outcome === "applied") {
        if (view.action === "Deleting") panel?.discardDraft("gone");
        else panel?.discardDraft();
        // The calendar is there again at once, and with the change as the next page comes.
        live.leave(change.location, panel && true, panel?.close);
      } else if (change.outcome === "missing" && view.subject.about === "stored") {
        // No snapshot reply can say so of anything but an event: the error line does, and the draft stays. The reply
        // says what is gone when it is not what the form changes, as the list of an item form.
        showRefusal(change.message ?? view.subject.name + " no longer available.");
      } else if (change.outcome === "missing" || change.outcome === "not-permitted") {
        // No such event, or no longer permitted: the next snapshot reply says which, and what to show.
        await live.askServer();
      } else if (change.outcome === "stale") {
        view.putCurrent({ html: change.currentEventHtml, revision: change.revision });
        holdsCurrent = true;
        showRefusal(change.message, () => show("", { showsDraft: true, showsCurrentEvent: true, subjectReplacedBy: "" }));
      } else {
        showRefusal(change.message);
      }
    } catch {
      // The change may or may not have reached the server, or the current event was not told. The next snapshot
      // reply tells the household.
      requestFailed();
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
      error = unanswered = "";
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
        // Should the answer never come, the draft is there with the identity of its one save.
        panel?.keepDraft("sent");
        const sent = view.submitNatively();
        if (sent && event?.scope === changeScopes.series && view.action === "Saving") post.begin(asksForCurrentEvent ? "review" : "save");
      } else await sendChange();
    } finally {
      saving = false;
    }
  }

  view.onCancelPost(() => {
    unanswered = "";
    post.begin("cancel");
  });

  // A change that is on its way is not closed over: what became of it is told on the panel.
  panel?.onDismiss((dismissal) => {
    if (saving || sentNatively || post.onItsWay() !== undefined || live.isLeaving() || returnView === undefined) return;
    if (dismissal === "keeps the draft") panel.keepDraft();
    else panel.discardDraft();
    live.leave(calendarViewUrl(returnView), true, panel.close);
  });

  // Without the disconnected calendar page the form is the server's own: the browser sends it.
  if (live.canWorkDisconnected) view.onSubmit(save);
}

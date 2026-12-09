// A form's part in the connection behaviour: what the form shows about the connection and what it changes, whether
// its button can be pressed, and how its change is sent. The draft stays as the household typed it throughout.
// What the form changes is its subject (FormSubject in wall-connection.ts): an event of the calendar, as on the add
// form, the edit form and the delete confirmation, or anything else the server stores.
// Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import { readChangeReply } from "./change-reply.ts";
import { changeScopes, occurrenceParameter, scopeParameter, wallCalendarUrl } from "./wall-addresses.ts";
import { keepLivePageCurrent } from "./wall-connection-live-page.ts";
import { refreshInterval, retryInterval, serverAnswerTimeout } from "./wall-connection-timing.ts";
import type { SnapshotStore } from "./calendar-snapshot.ts";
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

export function connectFormView(adapters: WallDisplayAdapters, snapshots: SnapshotStore, view: FormView) {
  const { network } = adapters;
  // Undefined on a form about anything else the server stores.
  const event = view.subject.about === "event" ? view.subject : undefined;
  const words = serverWordsOf(view);
  // The add form, and a form about an entire series, which carries the administrator password: the browser sends
  // it as an ordinary form. Of such a form's fields this module reads the revision alone, for its snapshot requests:
  // the whole form is read only where the change is sent from here, which is never the case for these.
  const sentByBrowser = event !== undefined && (event.event === undefined || event.scope === changeScopes.series);
  // From the press of the button until the change has an outcome. Nothing else is asked meanwhile.
  let saving = false;
  // What the form shows now. Until the first reply it shows what the server rendered.
  let canSubmit = true;
  let showsDraft = true;
  // The error line: what the server said when it refused the last change. It starts as the server rendered it: a
  // form the browser sends is refused with a whole new page, and that page's error line is all this module learns
  // of the refusal (#92).
  let error = view.renderedError;
  // Whether that refusal arrived while the form could not be saved, as one does after the offline signal.
  let refusedWhileUnavailable = false;
  // Whether the button asks for the current event, which another wall display changed, in place of sending the change.
  let asksForCurrentEvent = false;
  // Shows the form as it was last shown, with the error line as it is now.
  let showAgain = (): void => undefined;

  function show(message: string, shown: Partial<Omit<FormState, "error">> & Pick<FormState, "showsDraft" | "showsCurrentEvent">) {
    const state = {
      message,
      canSubmit: message === "",
      buttonReads: undefined,
      checksRequiredFields: true,
      offersReturn: false,
      ...shown,
    };
    canSubmit = state.canSubmit;
    showsDraft = state.showsDraft;
    asksForCurrentEvent = state.buttonReads !== undefined;
    showAgain = () => view.show({ ...state, error });
    showAgain();
  }

  /** The server answered, but not with what was asked for. The draft stays as visible as it was. */
  function showServerUnavailable() {
    show(words.unavailable, { showsDraft, showsCurrentEvent: false });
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

  const live = keepLivePageCurrent(adapters, snapshots, {
    snapshotQuery(): Record<string, string> {
      // A form about anything else the server stores asks only whether the server answers.
      if (event === undefined) return {};
      if (event.event === undefined) return { month: event.month };
      // The form holds a newer revision once the household has reviewed a stale change. A form about one
      // occurrence of a series asks about that occurrence: the series' one revision changes with any of them.
      // A form about an entire series says that it is: its series is there whatever became of that occurrence.
      return {
        month: event.month, event: event.event, revision: String(view.revision()),
        ...(event.occurrence === undefined ? {} : { [occurrenceParameter]: event.occurrence }),
        ...(event.scope === changeScopes.series ? { [scopeParameter]: event.scope } : {}),
      };
    },
    afterReply(reply) {
      // The reply says nothing about anything else the server stores: that the server answered is all it tells.
      if (event === undefined) {
        resumeSaving({ showsDraft: true, showsCurrentEvent: true });
        return "stay";
      }
      const names = eventNamesOf(event);
      const panels = { showsDraft: reply.eventState !== "missing", showsCurrentEvent: reply.eventState === "current" };
      if (reply.eventState === "restricted") return { goTo: wallCalendarUrl(event.month) };
      if (reply.eventState === "missing") {
        show(names.missing + " no longer available.", { ...panels, offersReturn: true });
      } else if (reply.canEdit !== true) {
        show("Calendar is read-only. " + view.action + " is unavailable.", panels);
      } else if (reply.eventState === "changed") {
        show("Another wall display changed " + names.changed + ".", {
          ...panels, canSubmit: true, buttonReads: "Review current " + names.name, checksRequiredFields: false,
        });
      } else {
        resumeSaving(panels);
      }
      return "stay";
    },
    /** The draft stays as visible as it was: the household can read it and go on typing through an outage. */
    afterConnectionLoss() {
      show(words.connectionLost, { showsDraft, showsCurrentEvent: false });
      return "stay";
    },
    afterServerError: showServerUnavailable,
    isSendingChange: () => saving,
    // A form that cannot be sent is waiting for the connection or the permission to come back.
    nextRequestAfter: () => canSubmit ? refreshInterval : retryInterval,
  });

  /** Puts what the server said of a refused change on the error line, and shows the form: as it was, unless told how. */
  function showRefusal(message: string, showForm = showAgain) {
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
        live.leave(change.location);
      } else if (change.outcome === "missing" && view.subject.about === "stored") {
        // No snapshot reply can say so of anything but an event: the error line does, and the draft stays.
        showRefusal(view.subject.name + " no longer available.");
      } else if (change.outcome === "missing" || change.outcome === "not-permitted") {
        // No such event, or no longer permitted: the next snapshot reply says which, and what to show.
        await live.askServer();
      } else if (change.outcome === "stale") {
        view.putCurrentEvent({ html: change.currentEventHtml, revision: change.revision });
        showRefusal(change.message, () => show("", { showsDraft: true, showsCurrentEvent: true }));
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
    if (!canSubmit || saving || live.isLeaving()) return;
    saving = true;
    // What the error line says was about the press before this one.
    if (error !== "") {
      error = "";
      showAgain();
    }
    try {
      if (asksForCurrentEvent && !sentByBrowser) {
        await askForCurrentEvent();
        return;
      }
      const reply = await live.askServer();
      const mayChange = reply !== undefined && (event === undefined || reply.canEdit === true);
      if (!mayChange || !canSubmit || live.isLeaving()) return;
      if (sentByBrowser) view.submitNatively();
      else await sendChange();
    } finally {
      saving = false;
    }
  }

  // Without the disconnected calendar page the form is the server's own: the browser sends it.
  if (live.canWorkDisconnected) view.onSubmit(save);
}

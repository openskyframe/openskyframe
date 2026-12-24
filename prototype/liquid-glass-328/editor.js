// PROTOTYPE, throwaway: opens the real Add event form in a dialog over the calendar. switcher.js decides when.
(() => {
  const focusable = "a[href], button, input, select, textarea";
  let dialog;
  const usable = (panel) => [...panel.querySelectorAll(focusable)].filter((each) => !each.disabled && each.offsetParent && each.type !== "hidden");

  /** What the real page's script does for this form, with the application's own functions. */
  function wire(form) {
    const named = (name) => form.querySelector(`[name="${name}"]`);
    const group = (element) => Object.assign(element, { controls: element.querySelectorAll("input, select") });
    const whenPageShown = () => {};
    const [kind, startsAt, date] = [named("kind"), named("startsAt"), named("date")];
    showEventTypeFields({ eventType: kind, timingFields: form.querySelectorAll("[data-event-kind]"), whenPageShown });
    keepAllDayLength({ firstDay: date, lastDay: named("lastDate"), whenPageShown });
    const end = form.querySelector("[data-recurrence-end]");
    showRecurrenceFields({
      repeats: named("repeats"), ends: named("ends"), message: form.querySelector("[data-months-without-occurrence]"),
      weekdays: group(form.querySelector("[data-recurrence-weekdays]")), end: group(end),
      endFields: [...end.querySelectorAll("[data-recurrence-end]")].map(group),
      startDate: () => (kind.value === "all-day" ? date.value : startsAt.value.slice(0, 10)),
      whenStartChanges(listener) { for (const field of [kind, startsAt, date]) for (const type of ["change", "input"]) field.addEventListener(type, listener); },
      whenPageShown,
    });
  }

  function build(dismiss) {
    dialog = document.createElement("dialog");
    dialog.id = "proto-dialog";
    dialog.setAttribute("aria-labelledby", "proto-heading");
    const veil = document.createElement("div");
    veil.className = "proto-veil";
    dialog.append(veil, document.querySelector("#proto-editor").content.cloneNode(true));
    const panel = dialog.querySelector("section");
    const heading = panel.querySelector("h1");
    heading.id = "proto-heading";
    heading.tabIndex = -1;
    const form = panel.querySelector("form");
    form.hidden = false;
    // A tap outside and Escape put the panel away and keep what was typed; Cancel throws it away.
    veil.addEventListener("click", () => dismiss());
    dialog.addEventListener("cancel", (event) => { event.preventDefault(); dismiss(); });
    form.querySelector(".cancel").addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      dialog.remove();
      dialog = undefined;
    });
    dialog.addEventListener("keydown", (event) => {
      if (event.key !== "Tab") return;
      const stops = usable(panel);
      const [first, last] = [stops[0], stops[stops.length - 1]];
      const at = document.activeElement;
      const outside = !panel.contains(at);
      if (event.shiftKey ? outside || at === first || at === heading : outside || at === last) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    });
    document.body.append(dialog);
    wire(form);
  }

  window.protoEditor = {
    available: () => document.querySelector("#proto-editor") !== null,
    open(bar, dismiss) {
      if (!dialog?.isConnected) build(dismiss);
      if (dialog.open) return;
      dialog.append(bar);
      dialog.showModal();
      // The heading, not the title field: focus in a field would bring the on-screen keyboard up at once.
      dialog.querySelector("h1").focus();
    },
    close(bar) {
      if (!dialog?.open) return;
      document.body.append(bar);
      dialog.close();
      document.querySelector("a.add-event")?.focus();
    },
  };

  // Saving is a stub, on the separate page of variant A too.
  addEventListener("submit", (event) => {
    if (!event.target.matches("form[data-event-editor]")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    let said = event.target.querySelector(".proto-saved");
    if (!said) {
      said = document.createElement("p");
      said.className = "proto-saved";
      said.setAttribute("role", "status");
      event.target.querySelector(".event-fields").after(said);
    }
    said.textContent = "Prototype: nothing was saved.";
  }, true);
})();

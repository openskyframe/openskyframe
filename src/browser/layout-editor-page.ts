// What the layout editor's page runs: a drag handle on each widget of the draft, which a touch or a mouse drags to
// another place in its region or into another region. A drop posts the draft with the step the move buttons would
// produce (layout-drag.ts), and a drop the widget's type does not allow changes nothing and says why. Without the
// script the editor has no handle, and its buttons do all of it.
// Browser source (ADR-0013). The Firefox suite is what proves it.
import { dropOutcome } from "./layout-drag.ts";
import { hookDataKey, hookSelector, wallFormFields, wallHooks } from "./wall-markup.ts";
import type { ListedWidget } from "./layout-drag.ts";

/** The parts of a browser window the layout editor's page uses. A page passes its own global object. */
export type LayoutEditorWindow = { document: Document; innerHeight: number; scrollBy(x: number, y: number): void };

/** How near the top or bottom of the window a drag scrolls the page, in CSS px: the editor is taller than a screen. */
const dragScrollEdge = 64;

/** Whether the wall display's connection module has paused the editor, which can also be while a widget is dragged. */
const cannotBePressed = (handle: HTMLElement) => handle.getAttribute("aria-disabled") === "true";

/** Where a drag is over: a region, and how many of that region's widgets are listed above the pointer. */
type DropPlace = { region: HTMLElement; before: number };

export function startLayoutEditor(browser: LayoutEditorWindow) {
  const { document } = browser;
  const regions = Array.from(document.querySelectorAll<HTMLElement>(hookSelector(wallHooks.layoutRegion)));
  const form = regions[0]?.closest("form");
  if (!form) return;
  const regionKey = hookDataKey(wallHooks.layoutRegion);
  const widgetSelector = hookSelector(wallHooks.layoutWidget);

  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.className = "layout-drag-status";
  status.hidden = true;
  form.prepend(status);
  function say(sentence: string) {
    status.textContent = sentence;
    status.hidden = sentence === "";
  }

  const widgetsOf = (region: HTMLElement) => Array.from(region.querySelectorAll<HTMLElement>(widgetSelector));

  function listed(item: HTMLElement, region: HTMLElement): ListedWidget {
    return {
      region: region.dataset[regionKey] ?? "",
      index: widgetsOf(region).indexOf(item),
      name: item.dataset[hookDataKey(wallHooks.layoutWidget)] ?? "",
      movesTo: (item.dataset[hookDataKey(wallHooks.layoutMovesTo)] ?? "").split(" ").filter((to) => to !== ""),
    };
  }

  function placeAt(x: number, y: number): DropPlace | undefined {
    const region = document.elementFromPoint(x, y)?.closest<HTMLElement>(hookSelector(wallHooks.layoutRegion));
    if (!region) return undefined;
    const before = widgetsOf(region).filter((item) => {
      const box = item.getBoundingClientRect();
      return box.top + box.height / 2 < y;
    }).length;
    return { region, before };
  }

  function markPlace(place: DropPlace | undefined) {
    for (const marked of Array.from(form?.querySelectorAll(".layout-drop-region, .layout-drop-before, .layout-drop-after") ?? [])) {
      marked.classList.remove("layout-drop-region", "layout-drop-before", "layout-drop-after");
    }
    if (!place) return;
    place.region.classList.add("layout-drop-region");
    const widgets = widgetsOf(place.region);
    widgets[place.before]?.classList.add("layout-drop-before");
    if (place.before > 0 && place.before === widgets.length) widgets[place.before - 1].classList.add("layout-drop-after");
  }

  function drop(widget: ListedWidget, place: DropPlace) {
    const outcome = dropOutcome(widget, place.region.dataset[regionKey] ?? "", place.before);
    if (!outcome) return;
    if ("refusal" in outcome) {
      // Said where the widget was dropped: the editor is taller than a screen, and its top may be out of view.
      place.region.append(status);
      say(outcome.refusal);
      status.scrollIntoView({ block: "nearest" });
      return;
    }
    const action = document.createElement("input");
    action.type = "hidden";
    action.name = wallFormFields.layoutAction;
    action.value = outcome.action;
    form?.append(action);
    form?.requestSubmit();
    // The form holds it only as it is sent. The editor can stay on screen, when the server is lost, and the next post is
    // of another step.
    action.remove();
  }

  for (const region of regions) {
    for (const item of widgetsOf(region)) {
      const widget = listed(item, region);
      const handle = document.createElement("button");
      handle.type = "button";
      // The move buttons are the keyboard's way to reorder, so the handle is not a stop of its own.
      handle.tabIndex = -1;
      handle.className = "layout-drag-handle";
      handle.textContent = "Drag";
      handle.setAttribute("aria-label", "Drag " + widget.name + " in the " + widget.region + " region");
      item.prepend(handle);

      let dragging: number | undefined;
      const stop = () => {
        dragging = undefined;
        item.classList.remove("layout-dragging");
        markPlace(undefined);
      };
      handle.addEventListener("pointerdown", (event) => {
        if (!event.isPrimary || event.button !== 0 || cannotBePressed(handle)) return;
        event.preventDefault();
        try {
          handle.setPointerCapture(event.pointerId);
        } catch {
          // A pointer the browser no longer knows still sends its events here.
        }
        dragging = event.pointerId;
        say("");
        item.classList.add("layout-dragging");
      });
      handle.addEventListener("pointermove", (event) => {
        if (event.pointerId !== dragging) return;
        const y = event.clientY;
        if (y < dragScrollEdge) browser.scrollBy(0, y - dragScrollEdge);
        else if (y > browser.innerHeight - dragScrollEdge) browser.scrollBy(0, y - browser.innerHeight + dragScrollEdge);
        markPlace(placeAt(event.clientX, y));
      });
      handle.addEventListener("pointerup", (event) => {
        if (event.pointerId !== dragging) return;
        const dropped = placeAt(event.clientX, event.clientY);
        stop();
        if (dropped && !cannotBePressed(handle)) drop(widget, dropped);
      });
      handle.addEventListener("pointercancel", stop);
    }
  }
}

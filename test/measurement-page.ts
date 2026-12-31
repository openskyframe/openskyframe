// What the measurement harness (measurement.ts) has every page of the wall display do before the page's own scripts run
// (spec #91, #249): mark on the page's own performance timeline when a control was pressed, when it was first drawn
// differently for that, and when a calendar view can be tapped. It runs in the browser, handed over as text, so it uses
// nothing of this module's outside its one function. It changes nothing that the page shows.

export interface PageMarks {
  tapped: string;
  feedback: string;
  viewShown: string;
  viewReady: string;
}

/** A view as the calendar's markup hook names it, and when it was shown, in milliseconds since the epoch by the page's own timeline. */
export interface ViewShown {
  view: string;
  at: number;
}

/**
 * What the view-ready mark carries: the view; when the tap that led to it was, if one did; and the first view that was
 * shown after that tap, which is another when the page it opened left by itself before it answered a tap.
 */
export interface ViewReady {
  view: string;
  tappedAt: number | null;
  first: ViewShown;
}

/** What the harness calls in a page. */
export interface PageMeasurement {
  /**
   * Has the next press of this control measured, and keeps that press from being followed. Resolves once the control is
   * drawn the same from frame to frame, as it is not while it is still drawn back from the press before; rejects when
   * it is not within the milliseconds given.
   */
  arm(control: Element, within: number): Promise<void>;
  /** Ends what `arm` began. */
  disarm(): void;
  /** Whether this page still is the one that was armed, and not one that came in its place. */
  isArmed(): boolean;
}

export function markMeasurements({ marks, calm, calendarHook, tapKey, global }: {
  marks: PageMarks; calm: { longestFrame: number; lasts: number }; calendarHook: string; tapKey: string; global: string;
}) {
  // Not in the frames of a page, such as a screensaver's.
  if (window.top !== window) return;

  /** Runs an action in the first task after the frame being drawn, from an animation frame callback of that frame. */
  const afterThisFrame = (action: () => void) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      action();
    };
    channel.port2.postMessage(null);
  };

  // A tap that opens a page: its time goes with it to the page it opens, which the same window shows, and on to the page
  // that one leaves for by itself, with what was shown first, until the next tap.
  let tap: { tappedAt: number; first?: ViewShown } | undefined;
  try {
    tap = JSON.parse(sessionStorage.getItem(tapKey) ?? "null") ?? undefined;
  } catch { /* A page without storage, such as the browser's own. */ }
  const keepTap = (kept: { tappedAt: number; first?: ViewShown }) => {
    try {
      sessionStorage.setItem(tapKey, JSON.stringify(kept));
    } catch { /* As above. */ }
  };

  /** When the press began that a click is the end of. */
  let pressedAt: number | undefined;
  let armed: Element | undefined;
  let drawn = "";
  /** How a control is drawn, as far as a style can say it. */
  const drawing = (control: Element) => [undefined, "::before", "::after"].map((part) => {
    const style = getComputedStyle(control, part);
    return [style.backgroundColor, style.backgroundImage, style.color, style.borderColor, style.boxShadow, style.outline, style.opacity, style.transform,
      style.filter, style.textDecoration].join("|");
  }).join("||");

  // Before the page's own listeners: this runs before any script of the page.
  addEventListener("pointercancel", () => { pressedAt = undefined; }, { capture: true, passive: true });
  addEventListener("pointerdown", (event) => {
    pressedAt = event.timeStamp;
    if (!armed || !(event.target instanceof Node) || !armed.contains(event.target)) return;
    performance.mark(marks.tapped, { startTime: event.timeStamp });
    const control = armed;
    const look = () => {
      if (armed !== control) return;
      if (drawing(control) === drawn) requestAnimationFrame(look);
      else afterThisFrame(() => performance.mark(marks.feedback));
    };
    requestAnimationFrame(look);
  }, { capture: true, passive: true });
  addEventListener("click", (event) => {
    // The press's own time, and not the click's: of a page that is frozen as it is pressed, the click is stamped only
    // once the page goes on. A click with no press, as the keyboard makes, has its own.
    const tappedAt = performance.timeOrigin + (pressedAt ?? event.timeStamp);
    pressedAt = undefined;
    if (armed) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    keepTap({ tappedAt });
  }, { capture: true });

  const measurement: PageMeasurement = {
    async arm(control, within) {
      const until = performance.now() + within;
      const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      let before = "";
      for (let same = 0; same < 3;) {
        await nextFrame();
        const now = drawing(control);
        same = now === before && control.getAnimations({ subtree: true }).length === 0 ? same + 1 : 0;
        before = now;
        if (performance.now() > until) throw new Error("the control does not stop changing before it is pressed");
      }
      const { left, top, width, height } = control.getBoundingClientRect();
      if (!control.contains(document.elementFromPoint(left + width / 2, top + height / 2))) throw new Error("something else is over the control");
      performance.clearMarks(marks.tapped);
      performance.clearMarks(marks.feedback);
      drawn = before;
      armed = control;
    },
    disarm() { armed = undefined; },
    isArmed: () => armed !== undefined,
  };
  Object.assign(window, { [global]: measurement });

  // Until the calendar of a view is shown and its view selector can be tapped, each frame looks again.
  const look = () => {
    const calendar = document.querySelector(`[${calendarHook}]`);
    const control = document.querySelector(".view-selector a:not([aria-current])");
    if (calendar && control && calendar.getClientRects().length > 0) {
      const { left, top, width, height } = control.getBoundingClientRect();
      if (width > 0 && control.contains(document.elementFromPoint(left + width / 2, top + height / 2))) {
        const view = calendar.getAttribute(calendarHook) ?? "";
        afterThisFrame(() => {
          const shown = performance.mark(marks.viewShown, { detail: { view } });
          const first = tap?.first ?? { view, at: performance.timeOrigin + shown.startTime };
          if (tap && !tap.first) keepTap({ ...tap, first });
          const detail: ViewReady = { view, tappedAt: tap?.tappedAt ?? null, first };
          // Shown is not yet ready: a page can be shown and then draw nothing and answer nothing for seconds.
          let frame = shown.startTime;
          let calmSince = shown.startTime;
          const answering = () => {
            const now = performance.now();
            if (now - frame > calm.longestFrame) calmSince = now;
            frame = now;
            if (now - calmSince >= calm.lasts) performance.mark(marks.viewReady, { startTime: calmSince, detail });
            else requestAnimationFrame(answering);
          };
          requestAnimationFrame(answering);
        });
        return;
      }
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

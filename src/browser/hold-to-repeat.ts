// A button whose press is a step, and which repeats the step while it is held: slowly at first, and then faster.
// Browser source (ADR-0013). event-time-control.ts hands it its buttons.

const firstRepeatAfter = 500;
const slowestRepeat = 300;
const fastestRepeat = 80;
/** How much shorter the wait is before each repeat than before the last. */
const hastening = 0.85;

export type HeldButton = {
  /** Calls the action once, after the delay in ms. One action waits at a time. */
  later(action: () => void, delay: number): void;
  /** Forgets the action that waits. */
  cancel(): void;
  /** Whether the button can still be seen: not once its panel has closed. */
  shown(): boolean;
  step(): void;
  /** Called once after the step of a press, or after the last step of one that was held. */
  over(): void;
};

/** What a button tells of the presses on it. */
export function holdToRepeat({ later, cancel, shown, step, over }: HeldButton) {
  let repeated = false;
  let telling = false;

  function repeatAfter(wait: number, next: number) {
    later(() => {
      if (!shown()) return;
      repeated = telling = true;
      step();
      repeatAfter(next, Math.max(fastestRepeat, next * hastening));
    }, wait);
  }

  return {
    /** A finger, or the mouse, goes down on the button. */
    press() {
      cancel();
      repeated = false;
      repeatAfter(firstRepeatAfter, slowestRepeat);
    },
    /** It lifts, leaves the button, or is taken for something else, such as scrolling. */
    release() {
      cancel();
      if (telling) over();
      telling = false;
    },
    /** The browser takes the press for a click: the step, unless holding the button has made steps already. */
    click(by: "pointer" | "keys") {
      if (by === "pointer" && repeated) return;
      step();
      over();
    },
  };
}

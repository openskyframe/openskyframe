import assert from "node:assert/strict";
import { test } from "node:test";
import { holdToRepeat } from "../src/browser/hold-to-repeat.ts";

/** A step button on a clock of its own: when each step came, and when the steps were told to be over. */
function stepButton({ shown = () => true }: { shown?: () => boolean } = {}) {
  let now = 0;
  let waiting: { action: () => void; at: number } | undefined;
  const steps: number[] = [], over: number[] = [];
  const button = holdToRepeat({
    later: (action, delay) => { waiting = { action, at: now + delay }; },
    cancel: () => { waiting = undefined; },
    shown, step: () => { steps.push(now); }, over: () => { over.push(now); },
  });
  return {
    ...button, steps, over,
    pass(milliseconds: number) {
      const until = now + milliseconds;
      while (waiting && waiting.at <= until) {
        now = waiting.at;
        const { action } = waiting;
        waiting = undefined;
        action();
      }
      now = until;
    },
  };
}

test("a short press is one step, told once", () => {
  const button = stepButton();
  button.press();
  button.pass(120);
  button.release();
  button.click("pointer");
  button.pass(5_000);
  assert.deepEqual([button.steps, button.over], [[120], [120]]);
});

test("a button held repeats its step, slowly at first and then faster, and lifting the finger adds none and tells once", () => {
  const button = stepButton();
  button.press();
  button.pass(3_000);
  const gaps = button.steps.map((at, index) => at - (button.steps[index - 1] ?? 0));
  assert.ok(gaps[0] >= 400, `Expected time to lift the finger before the first repeat, got ${gaps[0]} ms`);
  assert.ok(gaps[1] >= 200, `Expected slow repeats first, got ${gaps[1]} ms`);
  assert.ok(gaps.at(-1)! <= 100, `Expected fast repeats in the end, got ${gaps.at(-1)} ms`);
  for (const [index, gap] of gaps.entries()) assert.ok(index === 0 || gap <= gaps[index - 1], `Expected no repeat slower than the one before, got ${gaps.join(", ")}`);
  assert.deepEqual(button.over, [], "Expected nothing told while the button is held");
  const held = button.steps.length;
  button.release();
  button.click("pointer");
  button.pass(5_000);
  assert.deepEqual([button.steps.length, button.over], [held, [3_000]]);
});

test("a finger that slides off ends the steps at once, and the next press of a key is a step", () => {
  const button = stepButton();
  button.press();
  button.pass(1_000);
  const held = button.steps.length;
  // No click follows a finger that left the button, and the browser may tell of its leaving twice.
  button.release();
  button.release();
  button.pass(5_000);
  assert.deepEqual([button.steps.length, button.over], [held, [1_000]]);
  button.click("keys");
  assert.deepEqual([button.steps.length, button.over], [held + 1, [1_000, 6_000]]);
});

test("a button that is no longer shown, as when the panel closes, makes no further step", () => {
  let open = true;
  const button = stepButton({ shown: () => open });
  button.press();
  button.pass(1_000);
  const held = button.steps.length;
  open = false;
  button.pass(5_000);
  assert.equal(button.steps.length, held);
});

// The administration screens of the walk of touch-target-walk.ts in a light colour scheme: a group of the Firefox
// suite of its own (#303). Its wall screens are touch-targets-wall-calendar.test.ts and
// touch-targets-wall-others.test.ts.
import { test } from "node:test";
import { walkEveryEntry } from "./touch-target-walk.ts";

test("every page and state of household administration the walk opens has touch-sized controls, text at its role's size, no sideways scrolling, the contrast WCAG 2.2 AA asks of what the browser drew, named controls, a whole focus outline on each control Tab reaches in reading order and no WCAG 2.2 A or AA violation the automated audit finds, with full effects and in reduced-effects mode", { timeout: 450_000 }, async (t) => {
  await walkEveryEntry(t, {}, "admin");
});

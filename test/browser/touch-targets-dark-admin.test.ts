// The administration screens of the walk of touch-target-walk.ts in a dark colour scheme: a group of the Firefox suite
// of its own, apart from the walk in a light one (#303). Its wall screens are touch-targets-dark-wall-calendar.test.ts
// and touch-targets-dark-wall-others.test.ts.
import { test } from "node:test";
import { walkEveryEntry } from "./touch-target-walk.ts";

test("in a browser that asks for a dark colour scheme, every page and state of household administration the walk opens is drawn in the dark theme, with touch-sized controls, text at its role's size, no sideways scrolling, the contrast WCAG 2.2 AA asks of what the browser drew, named controls, a whole focus outline on each control Tab reaches and no WCAG 2.2 A or AA violation the automated audit finds, with full effects and in reduced-effects mode", { timeout: 450_000 }, async (t) => {
  await walkEveryEntry(t, { colorScheme: "dark" }, "admin");
});

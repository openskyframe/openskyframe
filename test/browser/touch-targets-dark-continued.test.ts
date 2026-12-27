// The second part of the walk of touch-target-walk.ts in a dark colour scheme, after touch-targets-dark.test.ts and
// before touch-targets-dark-last.test.ts. It is a file of its own so that it runs in a group of its own of the Firefox
// suite (#303, #409).
import { test } from "node:test";
import { walkEveryEntry } from "./touch-target-walk.ts";

test("in the walk's second part, in a browser that asks for a dark colour scheme, every page and state the walk opens is drawn in the dark theme, with touch-sized controls, text at its role's size, no sideways scrolling, the contrast WCAG 2.2 AA asks of what the browser drew, named controls, a whole focus outline on each control Tab reaches and no WCAG 2.2 A or AA violation the automated audit finds, with full effects and in reduced-effects mode", { timeout: 450_000 }, async (t) => {
  await walkEveryEntry(t, { colorScheme: "dark" }, "second");
});

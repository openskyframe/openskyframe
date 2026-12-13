// The wall screens of the calendar, its views, forms and events, of the walk of touch-target-walk.ts in a light colour
// scheme: a group of the Firefox suite of its own (#303). The other wall screens are touch-targets-wall-others.test.ts
// and its administration screens touch-targets-admin.test.ts.
import { test } from "node:test";
import { walkEveryEntry } from "./touch-target-walk.ts";

test("every wall display's screen of the calendar, its views, forms and events, the walk opens has touch-sized controls, text at its role's size, no sideways scrolling, the contrast WCAG 2.2 AA asks of what the browser drew, named controls, a whole focus outline on each control Tab reaches in reading order and no WCAG 2.2 A or AA violation the automated audit finds, with full effects and in reduced-effects mode", { timeout: 450_000 }, async (t) => {
  await walkEveryEntry(t, {}, "wallCalendar");
});

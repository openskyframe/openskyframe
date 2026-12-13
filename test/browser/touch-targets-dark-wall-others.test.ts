// The wall screens after the calendar's, the lists, the meals, the disconnected pages and the connection pages, of the
// walk of touch-target-walk.ts in a dark colour scheme: a group of the Firefox suite of its own (#303). The other wall
// screens are touch-targets-dark-wall-calendar.test.ts and its administration screens touch-targets-dark-admin.test.ts.
import { test } from "node:test";
import { walkEveryEntry } from "./touch-target-walk.ts";

test("in a browser that asks for a dark colour scheme, every other wall display's page and state the walk opens, the lists, the meals, the disconnected pages and the connection pages, is drawn in the dark theme, with touch-sized controls, text at its role's size, no sideways scrolling, the contrast WCAG 2.2 AA asks of what the browser drew, named controls, a whole focus outline on each control Tab reaches and no WCAG 2.2 A or AA violation the automated audit finds, with full effects and in reduced-effects mode", { timeout: 450_000 }, async (t) => {
  await walkEveryEntry(t, { colorScheme: "dark" }, "wallOthers");
});

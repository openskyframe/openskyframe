// Which control of a calendar view has focus again once an event panel closes on it (#353, #420), with the page's links in
// memory. That the browser focuses it is told in the Firefox suite.
import assert from "node:assert/strict";
import { test } from "node:test";
import { controlToFocus, forgetFocusLeft, leaveFocusOn, rememberEntry } from "../src/browser/focus-return.ts";
import { inMemoryStorage } from "../src/browser/wall-connection-memory.ts";

const details = (event: string, occurrence?: string) =>
  `/wall/events/view?event=${event}&month=2027-06${occurrence ? `&occurrence=${occurrence}` : ""}`;

/** A calendar view with these links, in the page's order. `inMain` are the calendar's own, the others those of widgets. */
function calendarWith(links: { name: string; href: string; inMain?: boolean; outOfSight?: boolean }[]) {
  let focused: string | undefined;
  const controls = links.map(({ name, href, outOfSight }) => ({
    getAttribute: () => href, getClientRects: () => ({ length: outOfSight ? 0 : 1 }), focus() { focused = name; },
  }));
  return {
    document: {
      querySelectorAll: (selector: string) => controls.filter((_, at) =>
        selector === "a.add-event" ? links[at].name === "Add event" : selector === "a[href]" || links[at].inMain === true),
    },
    press: (name: string) => controls[links.findIndex((link) => link.name === name)],
    focused: () => focused,
  };
}
const add = { name: "Add event", href: "/wall/events/new" };

test("focus returns to the entry that was pressed, of all that open the same event", () => {
  const links = [
    { name: "widget", href: details("7") }, { name: "another widget", href: details("7") },
    { name: "first week", href: details("7"), inMain: true }, { name: "second week", href: details("7"), inMain: true },
    { name: "other", href: details("8"), inMain: true }, add,
  ];
  for (const name of ["widget", "another widget", "first week", "second week", "other"]) {
    const session = inMemoryStorage();
    const opened = calendarWith(links);
    rememberEntry(opened.document, session, opened.press(name));
    // The panel's page, and that of the form it leads to, are between.
    forgetFocusLeft(session, true);
    forgetFocusLeft(session, true);
    leaveFocusOn(session, { event: name === "other" ? "8" : "7", visible: false });
    const back = calendarWith(links);
    controlToFocus(back.document, session)?.();
    assert.equal(back.focused(), name);
  }
});

test("without the entry that was pressed focus goes to the event's own in the calendar, then to a widget's, then to Add event", () => {
  const widget = { name: "widget", href: details("7", "2027-06-09") };
  const month = { name: "month", href: details("7", "2027-06-09"), inMain: true };
  const left = { event: "7", occurrence: "2027-06-09", visible: false };
  for (const [links, expected] of [
    [[widget, month, add], "month"], [[widget, { ...month, outOfSight: true }, add], "widget"],
    [[{ ...month, href: details("7", "2027-06-16") }, add], "Add event"],
  ] as const) {
    const session = inMemoryStorage();
    // One of another event, as a press before this one left it.
    const opened = calendarWith([{ name: "other", href: details("8") }]);
    rememberEntry(opened.document, session, opened.press("other"));
    leaveFocusOn(session, left);
    const back = calendarWith([...links]);
    controlToFocus(back.document, session)?.();
    assert.equal(back.focused(), expected);
  }
});

test("a page that is not an event panel forgets the entry that was pressed, and a link to anything else is none", () => {
  const links = [{ name: "widget", href: details("7") }, { name: "month", href: details("7"), inMain: true }, add];
  for (const between of ["another page", "Add event"]) {
    const session = inMemoryStorage();
    const opened = calendarWith(links);
    if (between === "another page") {
      rememberEntry(opened.document, session, opened.press("widget"));
      forgetFocusLeft(session, false);
    } else rememberEntry(opened.document, session, opened.press("Add event"));
    leaveFocusOn(session, { event: "7", visible: false });
    const back = calendarWith(links);
    controlToFocus(back.document, session)?.();
    assert.equal(back.focused(), "month", between);
  }
});

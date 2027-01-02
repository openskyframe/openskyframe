// The event form's own control for a day and a time, which is set by taps alone: Firefox's fields for them open no
// picker for a time and bring up no on-screen keyboard (#570). The form's fields stay in it, out of sight, and hold what
// the form sends and its draft keeps: the control writes to them and shows what they hold. Its own buttons have no name.
// Browser source (ADR-0013). The page behaviours (wall-page-behaviours.ts) hand it the page. The Firefox suite is what
// proves it, and event-time.ts holds what a press makes of a time.
import { dateOf, dayOf, isCalendarDate } from "./calendar-date.ts";
import {
  eventLengths, fittingLength, householdClock, isLocalTime, localTimeAfter, minutesBetween, saidDay, saidTime, shownTime, stepDay, stepHour, stepMinutes, withHalf,
} from "./event-time.ts";
import { holdToRepeat } from "./hold-to-repeat.ts";

type ButtonSign = "previous" | "next" | "minus" | "plus";
type ControlEvent = { target: Pick<ControlElement, "hasPointerCapture" | "releasePointerCapture">; key: string; button: number; detail: number; pointerId: number; preventDefault(): void };
type ControlElement = {
  textContent: string | null;
  hidden: boolean;
  tabIndex: number;
  classList: { add(name: string): void; toggle(name: string, on: boolean): void };
  setAttribute(name: string, value: string): void;
  append(...nodes: unknown[]): void;
  after(...nodes: unknown[]): void;
  replaceChildren(...nodes: unknown[]): void;
  addEventListener(type: string, listener: (event: ControlEvent) => void): void;
  focus(options?: { preventScroll: boolean }): void;
  matches(selector: string): boolean;
  checkVisibility(): boolean;
  scrollIntoView(options: { block: "nearest" }): void;
  hasPointerCapture(pointer: number): boolean;
  releasePointerCapture(pointer: number): void;
};

/** A field of the form that holds a time or a date, in the label that names it. */
export type TimeField = {
  value: string;
  defaultValue: string;
  closest(selector: "label"): (ControlElement & { firstChild: { textContent: string | null } | null }) | null;
  addEventListener(type: "invalid", listener: (event: { preventDefault(): void }) => void): void;
  dispatchEvent(event: unknown): boolean;
};

export type EventTimePage = {
  createElement(tag: string): unknown;
  /** The event the browser sends of a field that was changed by hand. */
  changeEvent(type: "input" | "change"): unknown;
  /** The form's element that holds its fields. What is heard of a change to a field is heard here last. */
  form: { append(...nodes: unknown[]): void; addEventListener(type: "input" | "change", listener: () => void): void };
  startsAt?: TimeField | null;
  endsAt?: TimeField | null;
  /** The fields that hold a date alone. One that may be empty opens its month at the event's own. */
  dates: Iterable<TimeField | null | undefined>;
  /** The event's first day as the form holds it now, or text that is no date. */
  startDate(): string;
  later(action: () => void, delay: number): unknown;
  cancel(waiting: unknown): void;
  whenPageShown(listener: () => void): void;
};

const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const monthName = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const wholeDay = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
const daysByArrow: Partial<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

/** Puts the control in the place of the form's fields for a time or a date. Called once the fields' other behaviours run. */
export function showEventTimeControls(page: EventTimePage) {
  const make = (tag: string, className: string, text = "") => {
    const element = page.createElement(tag) as ControlElement;
    if (className) element.classList.add(className);
    element.textContent = text;
    return element;
  };
  const makeButton = (className: string, text: string, name: string) => {
    const button = make("button", className, text);
    button.setAttribute("type", "button");
    if (name !== text) button.setAttribute("aria-label", name);
    return button;
  };

  /** A button drawn as a sign. The stylesheet draws it, as it is no text of the button, whose name says it in words. */
  const makeSignButton = (sign: ButtonSign, name: string) => {
    const button = makeButton("time-step", "", name);
    button.classList.add(`${sign}-sign`);
    return button;
  };

  const draws: (() => void)[] = [];
  const draw = () => { for (const drawPart of draws) drawPart(); };
  // Says what a press made of the form to a screen reader, once the press is over.
  const said = make("span", "visually-hidden");
  said.setAttribute("aria-live", "polite");
  page.form.append(said);

  function write(field: TimeField, value: string) {
    if (field.value === value) return;
    field.value = value;
    for (const type of ["input", "change"] as const) field.dispatchEvent(page.changeEvent(type));
  }

  function bringIntoView(parts: readonly ControlElement[]) {
    for (const part of parts) part.scrollIntoView({ block: "nearest" });
  }

  /** A button that steps what the form holds, and goes on while it is held. `inSight` is then brought into view, its last part for certain. */
  function stepButton(sign: ButtonSign, name: string, { step, says, inSight }: { step(): void; says(): string; inSight: readonly ControlElement[] }) {
    const button = makeSignButton(sign, name);
    let waiting: unknown;
    let pressedBy: number | undefined;
    const held = holdToRepeat({
      later: (action, delay) => { waiting = page.later(action, delay); },
      cancel: () => page.cancel(waiting),
      shown: () => button.checkVisibility(),
      step,
      over() {
        said.textContent = says();
        bringIntoView(inSight);
      },
    });
    button.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      // A finger is captured by what it pressed: that it slides off would else not be told.
      if (event.target.hasPointerCapture(event.pointerId)) event.target.releasePointerCapture(event.pointerId);
      pressedBy = event.pointerId;
      held.press();
    });
    // Of the pointer that pressed: a mouse that rests elsewhere leaves the button too as a finger comes.
    for (const type of ["pointerup", "pointerleave", "pointercancel"]) button.addEventListener(type, (event) => {
      if (event.pointerId === pressedBy) held.release();
    });
    button.addEventListener("click", (event) => held.click(event.detail > 0 ? "pointer" : "keys"));
    // A long touch is a held button here, and opens no menu.
    button.addEventListener("contextmenu", (event) => event.preventDefault());
    return button;
  }

  /** What a day or a time makes of the event, and the line of the form that says it. */
  type Outcome = { says(): string; line: ControlElement };

  let closeOpenMonth: (() => void) | undefined;

  /** The day between the previous and the next one. A press on it opens its month. */
  function dayControl(name: string, { read, choose }: { read(): { date: string; chosen: boolean }; choose(date: string): void }, outcome?: Outcome) {
    const part = make("div", "day-control");
    const row = make("div", "day-row");
    const day = makeButton("day-chosen", "", "");
    const month = make("div", "month-choice");
    const title = make("strong", "");
    const grid = make("div", "month-days");
    let shownMonth = "";
    let isOpen = false;
    const says = () => `${name}, ${wholeDay.format(new Date(read().date))}${outcome ? `. ${outcome.says()}` : ""}`;

    function close(focusDay = false) {
      if (!isOpen) return;
      isOpen = false;
      closeOpenMonth = undefined;
      drawMonth();
      if (focusDay) day.focus({ preventScroll: true });
    }

    function drawMonth(focused?: string) {
      month.hidden = !isOpen;
      day.setAttribute("aria-expanded", String(isOpen));
      if (!isOpen) return grid.replaceChildren();
      const { date: current, chosen } = read();
      const first = `${shownMonth}-01`;
      title.textContent = monthName.format(new Date(first));
      // Tab stops at one day of the month, and the arrow keys go on from there.
      const stop = focused ?? (current.startsWith(shownMonth) ? current : first);
      const days: ControlElement[] = [];
      let focusedDay: ControlElement | undefined;
      for (let date = first; date.startsWith(shownMonth); date = dateOf(dayOf(date) + 1)) {
        const button = makeButton("", String(Number(date.slice(-2))), wholeDay.format(new Date(date)));
        button.setAttribute("aria-pressed", String(chosen && date === current));
        button.tabIndex = date === stop ? 0 : -1;
        if (date === first) button.classList.add(`from-weekday-${new Date(first).getUTCDay()}`);
        if (date === focused) focusedDay = button;
        button.addEventListener("click", () => {
          choose(date);
          close(true);
          said.textContent = says();
        });
        button.addEventListener("keydown", (event) => {
          const by = daysByArrow[event.key];
          if (by === undefined) return;
          event.preventDefault();
          const next = stepDay(date, by);
          shownMonth = next.slice(0, 7);
          drawMonth(next);
        });
        days.push(button);
      }
      grid.replaceChildren(...days);
      focusedDay?.focus({ preventScroll: false });
    }

    function turn(by: 1 | -1) {
      const next = by === 1 ? dateOf(dayOf(`${shownMonth}-28`) + 4) : dateOf(dayOf(`${shownMonth}-01`) - 1);
      if (isCalendarDate(next)) shownMonth = next.slice(0, 7);
      drawMonth();
      said.textContent = title.textContent;
    }

    day.addEventListener("click", () => {
      if (isOpen) return close();
      closeOpenMonth?.();
      isOpen = true;
      closeOpenMonth = close;
      shownMonth = read().date.slice(0, 7);
      drawMonth();
      month.scrollIntoView({ block: "nearest" });
    });
    part.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !isOpen) return;
      // The panel takes an Escape that nothing else has, and closes.
      event.preventDefault();
      close(true);
    });

    const stepBy = (by: 1 | -1) => ({
      says, inSight: outcome ? [outcome.line, part] : [part],
      step() {
        close();
        choose(stepDay(read().date, by));
      },
    });
    row.append(stepButton("previous", `${name}, the day before`, stepBy(-1)), day, stepButton("next", `${name}, the day after`, stepBy(1)));
    const head = make("div", "month-head");
    const turnButton = (sign: ButtonSign, label: string, by: 1 | -1) => {
      const button = makeSignButton(sign, label);
      button.addEventListener("click", () => turn(by));
      return button;
    };
    head.append(turnButton("previous", "Previous month", -1), title, turnButton("next", "Next month", 1));
    const names = make("div", "month-weekdays");
    names.setAttribute("aria-hidden", "true");
    names.append(...weekdays.map((weekday) => make("span", "", weekday)));
    month.append(head, names, grid);
    part.append(row, month);

    draws.push(() => {
      const { date, chosen } = read();
      day.textContent = chosen ? saidDay(date) : "Choose a day";
      day.setAttribute("aria-label", `${name}, ${day.textContent}`);
      drawMonth();
    });
    return { part, day };
  }

  /** The hour and the minutes, each between minus and plus, and the half of the day. */
  function timeControl(name: string, { read, choose, says, line }: { read(): string; choose(value: string): void; says(): string; line?: ControlElement }) {
    const part = make("div", "time-control");
    const inSight = line ? [line, part] : [part];
    const stepped = (className: string, what: string, step: (value: string, by: 1 | -1) => string) => {
      const group = make("div", "time-stepped");
      const shown = make("strong", className);
      const button = (sign: ButtonSign, by: 1 | -1, when: string) =>
        stepButton(sign, `${name}, ${what} ${when}`, { step: () => choose(step(read(), by)), says, inSight });
      group.append(button("minus", -1, "earlier"), shown, button("plus", 1, "later"));
      return { group, shown };
    };
    const hour = stepped("time-hour", "an hour", stepHour);
    const minutes = stepped("time-minutes", "5 minutes", stepMinutes);
    const colon = make("strong", "time-colon", ":");
    part.append(hour.group, colon, minutes.group);
    const halves = shownTime(read(), householdClock).half === undefined ? [] : (["AM", "PM"] as const).map((half) => {
      const button = makeButton("", half, `${name}, ${half}`);
      button.addEventListener("click", () => {
        choose(withHalf(read(), half));
        said.textContent = says();
        bringIntoView(inSight);
      });
      return { half, button };
    });
    if (halves.length) {
      const group = make("div", "time-halves");
      group.append(...halves.map(({ button }) => button));
      part.append(group);
    }
    draws.push(() => {
      const shown = shownTime(read(), householdClock);
      hour.shown.textContent = shown.hour;
      minutes.shown.textContent = shown.minutes;
      for (const { half, button } of halves) button.setAttribute("aria-pressed", String(half === shown.half));
    });
    return part;
  }

  /** Puts what stands in for a field in its place: the field is out of sight and out of reach, and is still sent. */
  function standInFor(field: TimeField, build: (name: string) => { parts: ControlElement[]; day: ControlElement; outcome?: Outcome }) {
    const label = field.closest("label");
    if (!label) return;
    const name = (label.firstChild?.textContent ?? "").trim();
    const box = make("div", "event-time-control");
    const { parts, day, outcome } = build(name);
    box.append(make("span", "event-time-name", name), ...parts);
    label.classList.add("visually-hidden");
    label.setAttribute("inert", "");
    label.after(box);
    // A draft may hold an emptied field, which the browser will not send: it cannot point at a field out of sight.
    field.addEventListener("invalid", (event) => {
      event.preventDefault();
      day.focus();
      if (!outcome) return;
      said.textContent = outcome.says();
      bringIntoView([outcome.line, day]);
    });
  }

  const { startsAt, endsAt } = page;
  if (startsAt && endsAt) {
    const clockOf = (field: TimeField) => isLocalTime(field.value) ? field.value : field.defaultValue;
    const dayOfField = (field: TimeField) => ({
      read: () => ({ date: clockOf(field).slice(0, 10), chosen: isLocalTime(field.value) }),
      choose: (date: string) => write(field, date + clockOf(field).slice(10)),
    });
    const endsAfterStart = () => (minutesBetween(startsAt.value, endsAt.value) ?? 0) > 0;
    const ending = () => {
      if (!isLocalTime(startsAt.value)) return "Choose a day for the start.";
      if (!isLocalTime(endsAt.value)) return "Choose a day for the end.";
      if (!endsAfterStart()) return "The end is not after the start.";
      const [starts, ends] = [startsAt.value.slice(0, 10), endsAt.value.slice(0, 10)];
      return `Ends ${saidTime(endsAt.value, householdClock)}${starts === ends ? "" : ` on ${saidDay(ends)}`}`;
    };

    const outcome = { says: ending, line: make("div", "event-ends") };

    standInFor(startsAt, (name) => {
      const { part, day } = dayControl(name, dayOfField(startsAt));
      const says = () => `${name}, ${saidTime(clockOf(startsAt), householdClock)}. ${ending()}`;
      return { parts: [part, timeControl(name, { read: () => clockOf(startsAt), choose: (value) => write(startsAt, value), says })], day, outcome };
    });

    standInFor(endsAt, (name) => {
      // Asked for with "Other", or needed because no length fits. It then stays until a length is chosen or "Other" is
      // pressed: a step that reaches a length is on its way to the next, and would take the pressed button away.
      let asked = false;
      const fits = () => fittingLength(startsAt.value, endsAt.value);
      const row = make("div", "event-lengths");
      const lengths = eventLengths.map((length) => {
        const button = makeButton("", length.says, `${name} after ${length.says}`);
        button.addEventListener("click", () => {
          asked = false;
          write(endsAt, localTimeAfter(clockOf(startsAt), length.minutes) ?? endsAt.value);
          draw();
          said.textContent = ending();
        });
        return { length, button };
      });
      const other = makeButton("", "Other", `${name}, Other`);
      const own = make("div", "event-own-end");
      const ends = outcome.line;
      other.addEventListener("click", () => {
        asked = !asked;
        draw();
        if (!own.hidden) bringIntoView([ends, own]);
      });
      row.append(...lengths.map(({ button }) => button), other);
      const { part, day } = dayControl(name, dayOfField(endsAt), outcome);
      own.append(part, timeControl(name, { read: () => clockOf(endsAt), choose: (value) => write(endsAt, value), says: () => `${name}, ${saidTime(clockOf(endsAt), householdClock)}. ${ending()}`, line: ends }));
      draws.push(() => {
        const fitting = fits();
        // Without a start no end is chosen either: the start, once it is, brings one.
        const ofItsOwn = !fitting && isLocalTime(startsAt.value);
        if (ofItsOwn) asked = true;
        for (const { length, button } of lengths) button.setAttribute("aria-pressed", String(length === fitting));
        other.setAttribute("aria-pressed", String(ofItsOwn));
        other.setAttribute("aria-expanded", String(asked));
        own.hidden = !asked;
        ends.textContent = ending();
        ends.classList.toggle("event-ends-early", !endsAfterStart());
      });
      return { parts: [row, own, ends], day, outcome };
    });
  }

  for (const field of page.dates) {
    if (!field) continue;
    standInFor(field, (name) => {
      const { part, day } = dayControl(name, {
        read() {
          const date = [field.value, field.defaultValue, page.startDate()].find(isCalendarDate);
          return { date: date ?? dateOf(0), chosen: isCalendarDate(field.value) };
        },
        choose: (date) => write(field, date),
      });
      return { parts: [part], day };
    });
  }

  for (const type of ["input", "change"] as const) page.form.addEventListener(type, draw);
  page.whenPageShown(draw);
  draw();
}

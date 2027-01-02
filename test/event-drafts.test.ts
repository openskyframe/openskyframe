import assert from "node:assert/strict";
import { test } from "node:test";
import { draftIn, draftLifetime, eventDrafts, putDraft, type Draft, type DraftField } from "../src/browser/event-drafts.ts";
import { openEventPanel, type PanelWindow } from "../src/browser/event-panel-browser.ts";
import { inMemoryClock, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";

const text = (name: string, defaultValue = "", value = defaultValue): DraftField => ({ name, type: "text", value, defaultValue });
const hidden = (name: string, value: string): DraftField => ({ name, type: "hidden", value, defaultValue: value });
const box = (name: string, value: string, defaultChecked = false, checked = defaultChecked): DraftField =>
  ({ name, type: "checkbox", value, defaultValue: value, checked, defaultChecked });
const choice = (name: string, offered: string[], value = offered[0]): DraftField =>
  ({ name, type: "select-one", value, options: offered.map((each) => ({ value: each, defaultSelected: false })) });

/** An add form as the server renders it for a date. */
function addForm(day: string) {
  const fields = [
    hidden("month", day.slice(0, 7)), hidden("requestId", `request for ${day}`), text("title"), choice("kind", ["timed", "all-day"]),
    text("startsAt", `${day}T09:00`), text("endsAt", `${day}T10:00`), text("date", day), text("lastDate", day),
    choice("repeats", ["none", "weekly"]), box("weekdays", "monday"), choice("ends", ["never", "on-date"]), text("endDate"), text("notes"),
  ];
  return {
    fields,
    type(values: Record<string, string>) { for (const field of fields) if (field.name in values) field.value = values[field.name]; },
    values: (...names: string[]) => names.map((name) => fields.find((field) => field.name === name)?.value),
  };
}
const titled = (title: string): Draft => ({ units: ["title"], entries: [["title", title]], typedStarts: [] });
const titleOf = (draft: Draft | undefined) => draft?.entries[0][1];

function display() {
  const session = inMemoryStorage();
  const clock = inMemoryClock(Date.UTC(2027, 5, 1, 12));
  return { session, clock, drafts: eventDrafts({ session, clock }) };
}

const occurrence = (date: string) => ({ event: "7", occurrence: date, scope: "occurrence" });

test("a draft is there for the form about the same event, occurrence or series, until it is forgotten", () => {
  const { drafts } = display();
  drafts.keep({}, titled("New"));
  drafts.keep({ event: "7" }, titled("Single"));
  drafts.keep(occurrence("2027-06-01"), titled("One"));
  drafts.keep({ event: "7", occurrence: "2027-06-01", scope: "series" }, titled("All"));
  assert.equal(drafts.kept(occurrence("2027-06-08")), undefined);
  assert.equal(titleOf(drafts.kept({ event: "7", occurrence: "2027-06-08", scope: "series" })), "All");
  assert.equal(titleOf(drafts.kept(occurrence("2027-06-01"))), "One");
  assert.equal(titleOf(drafts.kept({ event: "7" })), "Single");
  assert.equal(titleOf(drafts.kept({})), "New");
  drafts.forget({});
  assert.equal(drafts.kept({}), undefined);
  assert.equal(titleOf(drafts.kept({ event: "7" })), "Single");
});

test("an occurrence that is gone takes its own draft with it, and an event or a series takes every draft about it", () => {
  for (const [gone, left] of [
    [occurrence("2027-06-01"), ["Single", "All", undefined, "Other", "New"]],
    [{ event: "7" }, [undefined, undefined, undefined, "Other", "New"]],
    [{ event: "7", occurrence: "2027-06-08", scope: "series" }, [undefined, undefined, undefined, "Other", "New"]],
  ] as const) {
    for (const how of ["at once", "by a deletion the browser sent"]) {
      const { drafts } = display();
      const about = [{ event: "7" }, { event: "7", scope: "series" }, occurrence("2027-06-01"), { event: "77" }, {}];
      for (const [at, title] of ["Single", "All", "One", "Other", "New"].entries()) drafts.keep(about[at], titled(title));
      if (how === "at once") drafts.forgetGone(gone);
      else {
        drafts.markGoneAsSent(gone);
        drafts.forgetSent();
      }
      assert.deepEqual(about.map((subject) => titleOf(drafts.kept(subject))), left, how);
    }
  }
});

test("an event that may not be shown any more takes every draft about it, whichever occurrence of it was open", () => {
  for (const hiddenFrom of [occurrence("2027-06-01"), occurrence("2027-06-08"), { event: "7", scope: "series" }, { event: "7" }]) {
    const { drafts } = display();
    const about = [{ event: "7" }, { event: "7", scope: "series" }, occurrence("2027-06-01"), { event: "77" }, {}];
    for (const subject of about) drafts.keep(subject, titled("Typed"));
    drafts.forgetEvent(hiddenFrom);
    assert.deepEqual(about.map((subject) => titleOf(drafts.kept(subject))), [undefined, undefined, undefined, "Typed", "Typed"]);
  }
});

test("a draft is kept for 24 hours, and none is while the clock reads before it was kept", () => {
  for (const [passes, kept] of [[draftLifetime - 1, true], [draftLifetime, false], [-1, false]] as const) {
    const { session, clock, drafts } = display();
    drafts.keep({}, titled("New"));
    const later = eventDrafts({ session, clock: { now: () => clock.now() + passes } });
    assert.equal(later.kept({}) !== undefined, kept, String(passes));
  }
});

test("a saved form's draft is forgotten and any other stays, one whose form is on screen again was not saved, and a display without access keeps none", () => {
  const { drafts, session } = display();
  drafts.keep({}, titled("Sent"), true);
  drafts.keep({ event: "7" }, titled("Closed"));
  drafts.forgetSent();
  assert.equal(drafts.kept({}), undefined);
  assert.equal(titleOf(drafts.kept({ event: "7" })), "Closed");
  drafts.keep({}, titled("Refused"), true);
  drafts.holdSent();
  drafts.forgetSent();
  assert.equal(titleOf(drafts.kept({})), "Refused");
  drafts.forgetAll();
  assert.equal(session.getItem("openskyframe.wall.eventDrafts"), null);
});

test("a draft kept after a lost answer says so until the server answers its form at the revision it was made on (#456)", () => {
  const { drafts } = display();
  const about = { event: "7", scope: "series" };
  const onRevision = (revision: string): Draft => ({ units: ["title"], entries: [["revision", revision], ["title", "Moved"]], typedStarts: [] });
  drafts.keep({ event: "7" }, titled("Another form"), false, true);
  drafts.keep(about, onRevision("r1"), true, true);
  // Neither another form on screen nor a deletion says what became of it.
  drafts.holdSent();
  assert.equal(drafts.kept(about)?.answerLost, true);
  // An answer at another revision tells what changed on that page alone: this draft is still on the earlier one.
  drafts.answered(about, "r2");
  assert.equal(drafts.kept(about)?.answerLost, true);
  drafts.answered(about, "r1");
  assert.equal(drafts.kept(about)?.answerLost, false);
  assert.equal(titleOf(drafts.kept({ event: "7" })), "Another form");
  assert.equal(drafts.kept({ event: "7" })?.answerLost, true);

  drafts.keep(about, onRevision("r1"));
  drafts.markGoneAsSent(about);
  drafts.holdSent();
  assert.equal(drafts.kept(about)?.answerLost, false);
});

test("once every draft is forgotten, as on a display whose pairing was revoked, the page keeps none any more, whatever is done to its form", () => {
  const { session, drafts } = display();
  drafts.keep({}, titled("Typed before"));
  const form = addForm("2027-06-01");
  const panel = openedPanel(drafts, form.fields);
  form.type({ title: "Typed" });
  drafts.forgetAll();
  const stored = () => session.getItem("openskyframe.wall.eventDrafts");
  assert.equal(stored(), null);
  panel.submit();
  assert.equal(stored(), null, "sent by the browser");
  drafts.keep({}, titled("Typed"));
  assert.equal(stored(), null, "kept as the panel closes");
});

test("what is not a draft is none, and a browser without session storage keeps none", () => {
  const { session, clock } = display();
  for (const broken of ["{", "null", '{"[\\"\\",\\"\\",\\"\\"]":{"units":["title"],"entries":[[1,2]],"keptAt":1}}']) {
    session.setItem("openskyframe.wall.eventDrafts", broken);
    assert.equal(eventDrafts({ session, clock }).kept({}), undefined, broken);
  }
  session.setItem("openskyframe.wall.eventDrafts", '{"[\\"\\",\\"\\",\\"\\"]":{"units":["title"],"entries":[["title","Kept by an earlier build"]],"keptAt":1}}');
  assert.equal(eventDrafts({ session, clock: { now: () => 2 } }).kept({}), undefined);
  const refuses = () => { throw new Error("disabled"); };
  const without = eventDrafts({ clock, session: { getItem: refuses, setItem: refuses, removeItem: refuses } });
  without.keep({}, titled("New"));
  assert.equal(without.kept({}), undefined);
});

test("a draft holds only what differs from what the server rendered, with its revision, and never a password, where its form leads or a weekday the page ticked", () => {
  const fields = [
    hidden("month", "2027-06"), hidden("event", "7"), hidden("revision", "r1"), text("title", "Dentist", "Dentist, moved"), text("location", "Here"),
    box("profiles", "a", true, false), box("profiles", "b"), { ...box("weekdays", "monday", false, true), disabled: true },
    { name: "password", type: "password", value: "secret", defaultValue: "" }, { name: "", type: "submit", value: "" },
  ];
  assert.deepEqual(draftIn(fields), { units: ["title", "profiles"], entries: [["revision", "r1"], ["title", "Dentist, moved"]], typedStarts: [], openedFor: undefined });
  assert.equal(draftIn(addForm("2027-06-09").fields), undefined);
});

test("a form the server answered with holds what was sent as rendered: the draft that was sent says which of it was changed", () => {
  const answer = addForm("2027-06-12");
  answer.fields[2] = text("title", "Dentist");
  const sent: Draft = { units: ["title"], entries: [], typedStarts: [], openedFor: "2027-06-09" };
  assert.deepEqual(draftIn(answer.fields, sent, true), {
    units: ["title"], entries: [["requestId", "request for 2027-06-12"], ["title", "Dentist"]], typedStarts: [], openedFor: "2027-06-09",
  });
  answer.type({ notes: "Bring the referral" });
  assert.deepEqual(draftIn(answer.fields, sent, true)?.units, ["title", "notes"]);
  // A day that was typed before it was sent stays typed, though the answer has it as rendered.
  const typedDay = draftIn(addForm("2027-07-15").fields, { units: ["timing"], entries: [], typedStarts: ["startsAt"], openedFor: "2027-06-09" }, true);
  assert.deepEqual([typedDay?.typedStarts, typedDay?.openedFor], [["startsAt"], "2027-06-09"]);
  // Without it the form is taken as a whole, and nothing says what date it was opened for.
  const whole = draftIn(answer.fields, undefined, true);
  assert.deepEqual([whole?.units, whole?.typedStarts, whole?.openedFor], [["title", "timing", "recurrence", "notes"], ["startsAt", "date"], undefined]);
});

test("a title typed for one date is put into the form for another, which keeps its own date", () => {
  const before = addForm("2027-06-09");
  before.type({ title: "Dentist" });
  const now = addForm("2027-06-20");
  putDraft(now.fields, draftIn(before.fields)!);
  assert.deepEqual(now.values("title", "startsAt", "endsAt", "date", "lastDate", "month"),
    ["Dentist", "2027-06-20T09:00", "2027-06-20T10:00", "2027-06-20", "2027-06-20", "2027-06"]);
});

const times = ["startsAt", "endsAt", "date", "lastDate"];
/** What a form opened for one date and typed into holds when it is opened again for another, and what the panel says of it. */
function reopened(typed: Record<string, string>, openedFor: string, now: string, read = times) {
  const before = addForm(openedFor);
  before.type(typed);
  const again = addForm(now);
  const draft = draftIn(before.fields)!;
  const said = putDraft(again.fields, draft);
  return { values: again.values(...read), said, again, draft };
}

test("what was typed is there again as it was for the same date, whatever it says", () => {
  const typed = { startsAt: "2027-06-12T22:30", endsAt: "2027-06-09T10:00", date: "2027-06-28", lastDate: "2027-07-02" };
  assert.deepEqual(reopened(typed, "2027-06-09", "2027-06-09").values, Object.values(typed));
  assert.equal(reopened(typed, "2027-06-09", "2027-06-09").said, "as typed");
});

test("a start whose day was typed is there again with its end as both were typed, whatever date the form is opened for", () => {
  const timed = { title: "Dentist", startsAt: "2027-07-15T14:30", endsAt: "2027-07-15T15:00" };
  // From another month's view, and from the same month once the day it opens for is another, after midnight.
  for (const now of ["2027-07-01", "2027-06-10"]) {
    const { values, said, again, draft: before } = reopened(timed, "2027-06-09", now);
    assert.deepEqual(values, ["2027-07-15T14:30", "2027-07-15T15:00", now, now]);
    assert.equal(said, "as typed");
    // It stays so when the form is closed and opened once more.
    const third = addForm("2027-08-01");
    putDraft(third.fields, draftIn(again.fields, before)!);
    assert.deepEqual(third.values("startsAt", "endsAt"), ["2027-07-15T14:30", "2027-07-15T15:00"]);
  }
  const allDay = reopened({ kind: "all-day", date: "2027-07-15", lastDate: "2027-07-17" }, "2027-06-09", "2027-07-01");
  assert.deepEqual([allDay.values, allDay.said], [["2027-07-01T09:00", "2027-07-01T10:00", "2027-07-15", "2027-07-17"], "as typed"]);
});

test("a typed day stays through a form that is opened for that very day, with and without a typed time", () => {
  for (const typed of [
    { startsAt: "2027-07-15T09:00", endsAt: "2027-07-15T10:00" }, { startsAt: "2027-07-15T14:30", endsAt: "2027-07-15T15:00" },
    { kind: "all-day", date: "2027-07-15", lastDate: "2027-07-15" },
  ] as Record<string, string>[]) {
    let form = addForm("2027-06-01");
    form.type(typed);
    let kept: Draft | undefined;
    for (const opened of ["2027-07-15", "2027-07-01", "2027-07-15", "2027-08-01"]) {
      kept = draftIn(form.fields, kept);
      assert.ok(kept, opened);
      form = addForm(opened);
      const said = putDraft(form.fields, kept);
      assert.deepEqual(form.values(...Object.keys(typed)), Object.values(typed), opened);
      assert.equal(said, opened === "2027-07-15" && typed.endsAt === "2027-07-15T10:00" ? undefined : "as typed", opened);
    }
  }
});

test("what was changed back, as a title that was cleared, is no draft any more", () => {
  const before = addForm("2027-06-09");
  before.type({ title: "Dentist", notes: "Bring the referral", repeats: "weekly" });
  const kept = draftIn(before.fields)!;
  const again = addForm("2027-06-09");
  putDraft(again.fields, kept);
  again.type({ title: "", repeats: "none" });
  assert.deepEqual(draftIn(again.fields, kept)?.units, ["notes"]);
  again.type({ notes: "" });
  assert.equal(draftIn(again.fields, kept), undefined);
});

test("an edit form whose day was changed and put back leaves no draft, nor the event's revision with it", () => {
  const editForm = () => [hidden("event", "7"), hidden("revision", "r1"), text("title", "Dentist"), text("startsAt", "2027-06-09T09:00"), text("endsAt", "2027-06-09T10:00")];
  const setDay = (fields: DraftField[], day: string) => { for (const at of [3, 4]) fields[at].value = day + fields[at].value.slice(10); };
  const first = editForm();
  setDay(first, "2027-06-12");
  const kept = draftIn(first);
  assert.ok(kept);
  const again = editForm();
  putDraft(again, kept);
  assert.equal(again[3].value, "2027-06-12T09:00");
  setDay(again, "2027-06-09");
  assert.equal(draftIn(again, kept), undefined);
});

test("through any four openings, the start is on the day typed last or on the date the form is opened for, all else is as it was left, and the panel says what is so", () => {
  const dates = ["2027-06-01", "2027-06-09", "2027-07-01", "2027-07-15"];
  const later = (day: string, days: number) => new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);
  /** What somebody typed so far. A pair without a typed `day` starts on the date the form is opened for. */
  type Typed = { title: string; kind: string; repeats: string; timed: { day?: string; nights: number; half: boolean }; allDay: { day?: string; nights: number } };
  const shown = ({ title, kind, repeats, timed, allDay }: Typed, opened: string) => {
    const [start, first] = [timed.day ?? opened, allDay.day ?? opened];
    return { title, kind, repeats, startsAt: start + (timed.half ? "T14:30" : "T09:00"), endsAt: later(start, timed.nights) + (timed.half ? "T15:00" : "T10:00"),
      date: first, lastDate: later(first, allDay.nights) };
  };
  const untouched = (): Typed => ({ title: "", kind: "timed", repeats: "none", timed: { nights: 0, half: false }, allDay: { nights: 0 } });
  const steps: ((typed: Typed) => void)[] = [
    (typed) => { typed.title = "Dentist"; }, (typed) => { typed.title = ""; },
    (typed) => { typed.kind = "all-day"; }, (typed) => { typed.kind = "timed"; },
    (typed) => { typed.repeats = "weekly"; }, (typed) => { typed.repeats = "none"; },
    (typed) => { typed.timed.half = true; }, (typed) => { typed.timed.half = false; },
    (typed) => { typed.timed.nights = 2; }, (typed) => { typed.timed.nights = 0; },
    (typed) => { typed.allDay.nights = 3; }, (typed) => { typed.allDay.nights = 0; },
    ...["2027-06-09", "2027-07-15"].flatMap((day) => [
      (typed: Typed) => { typed.timed.day = day; }, (typed: Typed) => { typed.allDay.day = day; },
    ]),
  ];
  // The same sequences each time: a small generator of its own (mulberry32) picks them.
  let seed = 353;
  const pick = (from: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % from;
  };
  const seen = new Set<string>();
  for (let sequence = 0; sequence < 5_000; sequence++) {
    const typed = untouched();
    let kept: Draft | undefined;
    const told: string[] = [];
    for (let opening = 0; opening < 4; opening++) {
      const opened = dates[pick(dates.length)];
      const form = addForm(opened);
      const said = kept && putDraft(form.fields, kept);
      const expected = shown(typed, opened);
      const names = Object.keys(expected);
      told.push(`${opened} ${JSON.stringify(expected)}`);
      assert.deepEqual(form.values(...names), Object.values(expected), told.join("\n"));
      const pair = typed.kind === "all-day" ? { ...typed.allDay, half: false } : typed.timed;
      const isMoved = kept?.openedFor !== opened && pair.day === undefined && (pair.nights > 0 || pair.half);
      const differs = JSON.stringify(expected) !== JSON.stringify(shown(untouched(), opened));
      const line = !differs ? undefined : isMoved ? "moved" : "as typed";
      assert.equal(said, line, told.join("\n"));
      seen.add(String(line));
      const before = [typed.timed.day, typed.allDay.day];
      for (let times = pick(4); times > 0; times--) steps[pick(steps.length)](typed);
      form.type(shown(typed, opened));
      // A day that is, as the form closes, the one it opened with was not changed: it is typed only if it was before.
      for (const [index, pair] of [typed.timed, typed.allDay].entries()) if (pair.day === (before[index] ?? opened)) pair.day = before[index];
      kept = draftIn(form.fields, kept);
    }
  }
  assert.deepEqual([...seen].sort(), ["as typed", "moved", "undefined"]);
});

test("a changed time alone, and a last day alone, start on the date the form is opened for with the length they had", () => {
  const time = reopened({ startsAt: "2027-06-09T14:30", endsAt: "2027-06-09T15:00" }, "2027-06-09", "2027-06-10");
  assert.deepEqual([time.values, time.said], [["2027-06-10T14:30", "2027-06-10T15:00", "2027-06-10", "2027-06-10"], "moved"]);
  const nights = reopened({ endsAt: "2027-06-11T10:00" }, "2027-06-09", "2027-07-31");
  assert.deepEqual([nights.values, nights.said], [["2027-07-31T09:00", "2027-08-02T10:00", "2027-07-31", "2027-07-31"], "moved"]);
  const days = reopened({ kind: "all-day", lastDate: "2027-06-12" }, "2027-06-09", "2027-07-01");
  assert.deepEqual([days.values, days.said], [["2027-07-01T09:00", "2027-07-01T10:00", "2027-07-01", "2027-07-04"], "moved"]);
  // An all-day event whose dates nobody changed is on the date the form is opened for, as the form has it.
  const kind = reopened({ kind: "all-day" }, "2027-06-09", "2027-07-01", ["kind", "date", "lastDate"]);
  assert.deepEqual([kind.values, kind.said], [["all-day", "2027-07-01", "2027-07-01"], "as typed"]);
});

test("a start or an end that is not whole, or an end before its start, is not taken to another date, and the panel says that a part is missing", () => {
  for (const typed of [{ startsAt: "" }, { endsAt: "" }, { startsAt: "2027-06-09T18:00" }] as Record<string, string>[]) {
    const { values, said } = reopened({ title: "Dentist", ...typed }, "2027-06-09", "2027-06-20", ["title", "startsAt", "endsAt"]);
    assert.deepEqual([values, said], [["Dentist", "2027-06-20T09:00", "2027-06-20T10:00"], "in part"], JSON.stringify(typed));
  }
});

test("a series' last day that is before its start on another date is asked for again, and one after it stays", () => {
  const series = { repeats: "weekly", ends: "on-date", endDate: "2027-06-19" };
  const read = ["repeats", "ends", "endDate", "startsAt"];
  const past = reopened(series, "2027-06-09", "2027-06-20", read);
  assert.deepEqual([past.values, past.said], [["weekly", "on-date", "", "2027-06-20T09:00"], "in part"]);
  const ahead = reopened(series, "2027-06-09", "2027-06-10", read);
  assert.deepEqual([ahead.values, ahead.said], [["weekly", "on-date", "2027-06-19", "2027-06-10T09:00"], "as typed"]);
  const typedDay = reopened({ ...series, startsAt: "2027-06-12T09:00", endsAt: "2027-06-12T10:00" }, "2027-06-09", "2027-07-01", read);
  assert.deepEqual([typedDay.values, typedDay.said], [["weekly", "on-date", "2027-06-19", "2027-06-12T09:00"], "as typed"]);
});

test("a draft of a saved event is put into the fields it names, with the revision it was made on, and any other field stays as it is now", () => {
  const fields = [
    hidden("month", "2027-07"), hidden("revision", "r2"), text("title", "Now"), text("location", "Here"),
    text("startsAt", "2027-06-20T09:00"), text("endsAt", "2027-06-20T10:00"), box("profiles", "a"), box("profiles", "b", true),
    { name: "password", type: "password", value: "" },
  ];
  putDraft(fields, {
    units: ["title", "profiles", "timing"], typedStarts: [], openedFor: "2027-06-09",
    entries: [["month", "2027-06"], ["revision", "r1"], ["title", "Typed"], ["profiles", "a"], ["password", "x"],
      ["startsAt", "2027-06-09T11:00"], ["endsAt", "2027-06-09T12:00"]],
  });
  assert.deepEqual(fields.map(({ type, value, checked }) => type === "checkbox" ? checked : value),
    ["2027-07", "r1", "Typed", "Here", "2027-06-09T11:00", "2027-06-09T12:00", true, false, ""]);
});

/**
 * The page of an event form whose wall script threw once the panel had its draft back: nothing was started, and the
 * browser sends the form (#417). `editor`: whether the form holds a draft, as every one but a deletion's does.
 */
function openedPanel(drafts: ReturnType<typeof eventDrafts>, fields: DraftField[], { editor = true } = {}) {
  type Listener = (event: object) => void;
  const listeners: { on: unknown; type: string; listener: Listener }[] = [];
  const element = (more: object = {}) => ({ hidden: true, textContent: "", setAttribute() {}, addEventListener() {}, hasAttribute: () => false, querySelector: () => null, ...more });
  const form = element({ elements: fields, querySelector: (selector: string) => editor && selector === "[data-event-draft]" ? element() : null });
  const parts: Record<string, object> = { section: element(), h1: element(), "form[data-event-mutation]": form, "[data-draft-restored]": element() };
  const cancel = element({ addEventListener(type: string, listener: Listener) { listeners.push({ on: cancel, type, listener }); } });
  parts["a.cancel"] = cancel;
  const page = element({ closest: () => element(), querySelector: (selector: string) => parts[selector] ?? null });
  const browser = {
    document: { querySelector: () => page },
    addEventListener(type: string, listener: Listener) { listeners.push({ on: browser, type, listener }); },
  };
  const panel = openEventPanel(browser as unknown as PanelWindow, drafts);
  /** Tells what is on the target of an event, then what is on the window, as the event comes by them. */
  function tell(type: string, target: object, more: object) {
    const event = { target, defaultPrevented: false, ...more, preventDefault() { event.defaultPrevented = true; } };
    for (const on of [target, browser]) for (const each of listeners) if (each.on === on && each.type === type) each.listener(event);
    return event;
  }
  return {
    /** A form of the page is submitted, by the browser itself unless a script `prevented` that. */
    submit({ prevented = false, target = form as object } = {}) { tell("submit", target, { defaultPrevented: prevented }); },
    /** Cancel is pressed. Returns whether the browser follows the link itself. */
    pressCancel: (more: object = {}) => !tell("click", cancel, { button: 0, ...more }).defaultPrevented,
    /** What the page's script does when it does not throw: `dismissed` is told how the panel is closed. */
    start: (dismissed: (dismissal: string) => void) => { panel?.start().onDismiss(dismissed); },
    /** What the connection module does as it has the form sent, and as it is not: it keeps the draft, saying what it knows. */
    keepDraft: (answerLost: boolean, sent?: "sent") => { panel?.start().keepDraft(answerLost, sent); },
  };
}

test("a draft in a form that the browser sends, its script having thrown, is forgotten once the calendar says it was saved, and kept until then", () => {
  const editForm = () => [hidden("event", "7"), hidden("revision", "2"), text("title", "Dentist"), text("location")];
  for (const [subject, form] of [[{}, () => addForm("2027-06-01").fields], [{ event: "7" }, editForm]] as const) {
    const { drafts } = display();
    drafts.keep(subject, titled("Typed before"));
    const refused = openedPanel(drafts, form());
    refused.submit();
    assert.deepEqual(drafts.kept(subject)?.entries.filter(([name]) => name === "title"), [["title", "Typed before"]]);
    // The answer is a form again, so nothing was saved; a calendar that is opened then says nothing of this draft.
    const again = openedPanel(drafts, form());
    drafts.forgetSent();
    assert.ok(drafts.kept(subject), "refused");
    // A submission that the script takes over, and one of another form of the page, are not this form's.
    again.submit({ prevented: true });
    again.submit({ target: {} });
    drafts.forgetSent();
    assert.ok(drafts.kept(subject), "not sent");
    again.submit();
    drafts.forgetSent();
    assert.equal(drafts.kept(subject), undefined, "saved");
  }
});

test("whether the answer to a save was lost stays in the draft as the connection module kept it when the browser then sends the form, and is not known of a form the browser sends by itself (#417, #456)", () => {
  const editForm = () => [hidden("event", "7"), hidden("revision", "2"), text("title", "Dentist")];
  const subject = { event: "7" };
  const sentWith = (before: (panel: ReturnType<typeof openedPanel>) => void) => {
    const { drafts } = display();
    drafts.keep(subject, titled("Typed before"));
    const panel = openedPanel(drafts, editForm());
    before(panel);
    panel.submit();
    return drafts.kept(subject)?.answerLost;
  };
  // A save, whose answer may be lost: the module keeps the draft so, and has the browser send the form at once.
  assert.equal(sentWith((panel) => panel.keepDraft(true, "sent")), true);
  // The review of a series edit, which saves nothing.
  assert.equal(sentWith((panel) => panel.keepDraft(false, "sent")), false);
  // The page's script threw: nobody hears what becomes of the save.
  assert.equal(sentWith(() => {}), true);
  // Nor of a later one that the browser sends by itself after one the module knew of.
  assert.equal(sentWith((panel) => { panel.keepDraft(false, "sent"); panel.submit(); }), true);
  // Nor of one after a draft that was kept as the panel closed, which sent nothing, on a page the browser then restored.
  assert.equal(sentWith((panel) => panel.keepDraft(false)), true);
});

test("a deletion that the browser sends, its script having thrown, takes the drafts about the event with it once the calendar says it was done", () => {
  const { drafts } = display();
  drafts.keep({ event: "7" }, titled("Typed"));
  drafts.keep({}, titled("New"));
  const deletion = openedPanel(drafts, [hidden("event", "7"), hidden("revision", "2")], { editor: false });
  assert.ok(drafts.kept({ event: "7" }));
  deletion.submit();
  drafts.forgetSent();
  assert.deepEqual([drafts.kept({ event: "7" }), titleOf(drafts.kept({}))], [undefined, "New"]);
});

test("Cancel discards the draft that was given back also when the script then threw, and not when it opens the link elsewhere", () => {
  for (const [subject, form] of [[{}, addForm("2027-06-01").fields], [{ event: "7" }, [hidden("event", "7"), text("title", "Dentist")]]] as const) {
    const { drafts } = display();
    drafts.keep(subject, titled("Typed before"));
    drafts.keep({ event: "8" }, titled("Another"));
    const panel = openedPanel(drafts, [...form]);
    for (const elsewhere of [{ button: 1 }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }]) {
      assert.equal(panel.pressCancel(elsewhere), true);
      assert.ok(drafts.kept(subject), JSON.stringify(elsewhere));
    }
    assert.equal(panel.pressCancel(), true, "the link is followed");
    assert.deepEqual([drafts.kept(subject), titleOf(drafts.kept({ event: "8" }))], [undefined, "Another"]);
  }
});

test("Cancel on a page whose script runs is left to the script, which alone decides whether the panel closes", () => {
  const { drafts } = display();
  drafts.keep({}, titled("Typed before"));
  const panel = openedPanel(drafts, addForm("2027-06-01").fields);
  const dismissals: string[] = [];
  panel.start((dismissal) => { dismissals.push(dismissal); });
  assert.equal(panel.pressCancel(), false, "the link is not followed");
  assert.deepEqual([dismissals, titleOf(drafts.kept({}))], [["discards the draft"], "Typed before"]);
});

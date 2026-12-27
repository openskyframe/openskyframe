import assert from "node:assert/strict";
import { test } from "node:test";
import { draftIn, draftLifetime, eventDrafts, putDraft, type Draft, type DraftField } from "../src/browser/event-drafts.ts";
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
const titled = (title: string): Draft => ({ units: ["title"], entries: [["title", title]] });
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
        drafts.markSent(gone, "gone");
        drafts.forgetSent();
      }
      assert.deepEqual(about.map((subject) => titleOf(drafts.kept(subject))), left, how);
    }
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
  // The page that asks for a second look at a series edit holds no draft itself, and sends the one that was kept.
  drafts.keep({ event: "7", scope: "occurrence", occurrence: "2027-06-01" }, titled("One"));
  drafts.markSent({ event: "7" }, "saved");
  drafts.forgetSent();
  assert.equal(drafts.kept({ event: "7" }), undefined);
  assert.equal(titleOf(drafts.kept(occurrence("2027-06-01"))), "One");
  drafts.forgetAll();
  assert.equal(session.getItem("openskyframe.wall.eventDrafts"), null);
});

test("what is not a draft is none, and a browser without session storage keeps none", () => {
  const { session, clock } = display();
  for (const broken of ["{", "null", '{"[\\"\\",\\"\\",\\"\\"]":{"units":["title"],"entries":[[1,2]],"keptAt":1}}']) {
    session.setItem("openskyframe.wall.eventDrafts", broken);
    assert.equal(eventDrafts({ session, clock }).kept({}), undefined, broken);
  }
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
  assert.deepEqual(draftIn(fields), { units: ["title", "profiles"], entries: [["revision", "r1"], ["title", "Dentist, moved"]], openedFor: undefined });
  assert.equal(draftIn(addForm("2027-06-09").fields), undefined);
});

test("a form the server answered with holds what was sent as rendered: the draft that was sent says which of it was changed", () => {
  const answer = addForm("2027-06-12");
  answer.fields[2] = text("title", "Dentist");
  const sent: Draft = { units: ["title"], entries: [], openedFor: "2027-06-09" };
  assert.deepEqual(draftIn(answer.fields, sent), {
    units: ["title"], entries: [["requestId", "request for 2027-06-12"], ["title", "Dentist"]], openedFor: "2027-06-09",
  });
  answer.type({ notes: "Bring the referral" });
  assert.deepEqual(draftIn(answer.fields, sent)?.units, ["notes", "title"]);
  // Without it the form is taken as a whole, and nothing says what date it was opened for.
  const whole = draftIn(answer.fields, "unknown");
  assert.deepEqual([whole?.units, whole?.openedFor], [["title", "timing", "recurrence", "notes"], undefined]);
});

test("a title typed for one date is put into the form for another, which keeps its own date", () => {
  const before = addForm("2027-06-09");
  before.type({ title: "Dentist" });
  const now = addForm("2027-06-20");
  putDraft(now.fields, draftIn(before.fields)!);
  assert.deepEqual(now.values("title", "startsAt", "endsAt", "date", "lastDate", "month"),
    ["Dentist", "2027-06-20T09:00", "2027-06-20T10:00", "2027-06-20", "2027-06-20", "2027-06"]);
});

test("times and dates that were changed are there again for the same date, and for another they start on it with the length they had", () => {
  const before = addForm("2027-06-09");
  before.type({ startsAt: "2027-06-12T22:30", endsAt: "2027-06-13T01:00", date: "2027-06-28", lastDate: "2027-07-02", repeats: "weekly", ends: "on-date", endDate: "2027-06-19" });
  const draft = draftIn(before.fields)!;
  const times = ["startsAt", "endsAt", "date", "lastDate", "repeats", "ends", "endDate"];
  const same = addForm("2027-06-09");
  putDraft(same.fields, draft);
  assert.deepEqual(same.values(...times), before.values(...times));
  const other = addForm("2027-06-20");
  putDraft(other.fields, draft);
  // The series would have ended before it starts, so its end is asked for again.
  assert.deepEqual(other.values(...times), ["2027-06-20T22:30", "2027-06-21T01:00", "2027-06-20", "2027-06-24", "weekly", "on-date", ""]);
});

test("a start or an end that is not whole, or an end before its start, is not taken to another date", () => {
  for (const typed of [{ startsAt: "" }, { endsAt: "" }, { startsAt: "2027-06-09T18:00" }] as Record<string, string>[]) {
    const before = addForm("2027-06-09");
    before.type({ kind: "all-day", ...typed });
    const now = addForm("2027-06-20");
    putDraft(now.fields, draftIn(before.fields)!);
    assert.deepEqual(now.values("kind", "startsAt", "endsAt"), ["all-day", "2027-06-20T09:00", "2027-06-20T10:00"], JSON.stringify(typed));
  }
});

test("a draft of a saved event is put into the fields it names, with the revision it was made on, and any other field stays as it is now", () => {
  const fields = [
    hidden("month", "2027-07"), hidden("revision", "r2"), text("title", "Now"), text("location", "Here"),
    text("startsAt", "2027-06-20T09:00"), text("endsAt", "2027-06-20T10:00"), box("profiles", "a"), box("profiles", "b", true),
    { name: "password", type: "password", value: "" },
  ];
  putDraft(fields, {
    units: ["title", "profiles", "timing"], openedFor: "2027-06-09",
    entries: [["month", "2027-06"], ["revision", "r1"], ["title", "Typed"], ["profiles", "a"], ["password", "x"],
      ["startsAt", "2027-06-09T11:00"], ["endsAt", "2027-06-09T12:00"]],
  });
  assert.deepEqual(fields.map(({ type, value, checked }) => type === "checkbox" ? checked : value),
    ["2027-07", "r1", "Typed", "Here", "2027-06-09T11:00", "2027-06-09T12:00", true, false, ""]);
});

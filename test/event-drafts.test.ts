import assert from "node:assert/strict";
import { test } from "node:test";
import { draftEntries, draftLifetime, eventDrafts, putDraft, type DraftField } from "../src/browser/event-drafts.ts";
import { inMemoryClock, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";

const text = (name: string, value = ""): DraftField => ({ name, type: "text", value });
const hidden = (name: string, value: string): DraftField => ({ name, type: "hidden", value });
const box = (name: string, value: string, checked = false): DraftField => ({ name, type: "checkbox", value, checked });

function display() {
  const session = inMemoryStorage();
  const clock = inMemoryClock(Date.UTC(2027, 5, 1, 12));
  return { session, clock, drafts: eventDrafts({ session, clock }) };
}

test("a draft is taken once, by the form about the same event, occurrence or series", () => {
  const { drafts } = display();
  drafts.keep({}, [["title", "New"]]);
  drafts.keep({ event: "7" }, [["title", "Single"]]);
  drafts.keep({ event: "7", occurrence: "2027-06-01", scope: "occurrence" }, [["title", "One"]]);
  drafts.keep({ event: "7", occurrence: "2027-06-01", scope: "series" }, [["title", "All"]]);
  assert.equal(drafts.take({ event: "7", occurrence: "2027-06-08", scope: "occurrence" }), undefined);
  assert.deepEqual(drafts.take({ event: "7", occurrence: "2027-06-08", scope: "series" }), [["title", "All"]]);
  assert.deepEqual(drafts.take({ event: "7", occurrence: "2027-06-01", scope: "occurrence" }), [["title", "One"]]);
  assert.deepEqual(drafts.take({ event: "7" }), [["title", "Single"]]);
  assert.deepEqual(drafts.take({}), [["title", "New"]]);
  assert.equal(drafts.take({}), undefined);
});

test("a draft is kept for 24 hours, and none is while the clock reads before it was kept", () => {
  for (const [passes, kept] of [[draftLifetime - 1, true], [draftLifetime, false], [-1, false]] as const) {
    const { session, clock, drafts } = display();
    drafts.keep({}, [["title", "New"]]);
    const later = eventDrafts({ session, clock: { now: () => clock.now() + passes } });
    assert.equal(later.take({}) !== undefined, kept, String(passes));
  }
});

test("a saved form's draft is forgotten and any other stays, and a display without access keeps none", () => {
  const { drafts, session } = display();
  drafts.keep({}, [["title", "Sent"]], true);
  drafts.keep({ event: "7" }, [["title", "Closed"]]);
  drafts.forgetSent();
  assert.equal(drafts.take({}), undefined);
  assert.deepEqual(drafts.take({ event: "7" }), [["title", "Closed"]]);
  drafts.keep({}, [["title", "Private"]]);
  drafts.forgetAll();
  assert.equal(session.getItem("openskyframe.wall.eventDrafts"), null);
});

test("what is not a draft is none, and a browser without session storage keeps none", () => {
  const { session, clock } = display();
  for (const broken of ["{", "null", '{"[\\"\\",\\"\\",\\"\\"]":{"entries":[[1,2]],"keptAt":1}}']) {
    session.setItem("openskyframe.wall.eventDrafts", broken);
    assert.equal(eventDrafts({ session, clock }).take({}), undefined, broken);
  }
  const refuses = () => { throw new Error("disabled"); };
  const without = eventDrafts({ clock, session: { getItem: refuses, setItem: refuses, removeItem: refuses } });
  without.keep({}, []);
  assert.equal(without.take({}), undefined);
});

test("a draft holds what was typed and ticked, its revision and its request, and never a password or where its form leads", () => {
  const entries = draftEntries([
    hidden("month", "2027-06"), hidden("event", "7"), hidden("revision", "r1"), text("title", "Dentist"),
    box("profiles", "a", true), box("profiles", "b"), { name: "password", type: "password", value: "secret" },
    // The review page carries its draft in hidden fields.
    hidden("password", "secret"), { name: "", type: "submit", value: "" },
  ]);
  assert.deepEqual(entries, [["revision", "r1"], ["title", "Dentist"], ["profiles", "a"]]);
});

test("a draft is put into the fields it names, and any other field stays as the server rendered it", () => {
  const fields = [
    hidden("month", "2027-07"), hidden("revision", "r2"), text("title", "Now"), text("location", "Here"),
    box("profiles", "a"), box("profiles", "b", true), { name: "password", type: "password", value: "" },
  ];
  putDraft(fields, [["month", "2027-06"], ["revision", "r1"], ["title", "Typed"], ["profiles", "a"], ["password", "x"]]);
  assert.deepEqual(fields.map(({ type, value, checked }) => type === "checkbox" ? checked : value),
    ["2027-07", "r1", "Typed", "Here", true, false, ""]);
});

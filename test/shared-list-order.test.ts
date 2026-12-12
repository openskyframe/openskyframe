// The ordering rules of shared lists, as tables at the shared lists module's interface: each row is a sequence of
// changes and the unchecked and checked items it leaves, in the order a list's page shows them.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateHouseholdDatabase } from "../src/household-migrations.ts";
import { prepareSharedLists } from "../src/shared-lists.ts";

const list = "6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d";

/** A household database with one empty list, whose changes run inside a transaction as the household store runs them. */
function sharedListsFixture(t: TestContext) {
  const database = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
  t.after(() => database.close());
  migrateHouseholdDatabase(database);
  const sharedLists = prepareSharedLists(database);
  function inTransaction<Result>(change: () => Result) {
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = change();
      database.exec("COMMIT");
      return result;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }
  assert.deepEqual(inTransaction(() => sharedLists.create(list, "Groceries")), { status: "created" });
  // Each item's identity is its text, so that a row reads as the list does.
  const steps = {
    add: (text: string) => inTransaction(() => sharedLists.addItem(list, text, text)),
    check: (text: string, at: number) => inTransaction(() => sharedLists.mark(list, text, at)),
    uncheck: (text: string) => inTransaction(() => sharedLists.mark(list, text, undefined)),
    up: (text: string) => inTransaction(() => sharedLists.move(list, text, sharedLists.find(list)?.revision ?? "", "up")),
    down: (text: string) => inTransaction(() => sharedLists.move(list, text, sharedLists.find(list)?.revision ?? "", "down")),
    remove: (text: string) => inTransaction(() => sharedLists.remove(list, text, sharedLists.find(list)?.revision ?? "")),
    removeChecked: () => inTransaction(() => sharedLists.removeChecked(list, sharedLists.find(list)?.revision ?? "")),
  };
  const shown = () => {
    const found = sharedLists.find(list);
    assert.ok(found);
    return { unchecked: found.unchecked.map(({ text }) => text), checked: found.checked.map(({ text }) => text) };
  };
  return { sharedLists, inTransaction, steps, shown, revision: () => sharedLists.find(list)?.revision };
}

type Step = ["add" | "check" | "uncheck" | "up" | "down" | "remove", string] | ["removeChecked"];

const orderingCases: { name: string; steps: Step[]; unchecked: string[]; checked: string[] }[] = [
  { name: "items are added after every other item", steps: [["add", "A"], ["add", "B"], ["add", "C"]], unchecked: ["A", "B", "C"], checked: [] },
  {
    name: "a checked item leaves the unchecked items for the checked ones",
    steps: [["add", "A"], ["add", "B"], ["add", "C"], ["check", "B"]], unchecked: ["A", "C"], checked: ["B"],
  },
  {
    name: "an item checked then unchecked is back in its place",
    steps: [["add", "A"], ["add", "B"], ["add", "C"], ["check", "B"], ["uncheck", "B"]], unchecked: ["A", "B", "C"], checked: [],
  },
  {
    name: "an item unchecked while its neighbour stays checked is back in its place",
    steps: [["add", "A"], ["add", "B"], ["add", "C"], ["add", "D"], ["check", "B"], ["check", "C"], ["uncheck", "C"]],
    unchecked: ["A", "C", "D"], checked: ["B"],
  },
  {
    name: "checked items are shown latest checked first",
    steps: [["add", "A"], ["add", "B"], ["add", "C"], ["check", "C"], ["check", "A"], ["check", "B"]], unchecked: [], checked: ["B", "A", "C"],
  },
  {
    name: "an item checked again after being unchecked is shown by its latest check",
    steps: [["add", "A"], ["add", "B"], ["check", "A"], ["check", "B"], ["uncheck", "A"], ["check", "A"]], unchecked: [], checked: ["A", "B"],
  },
  {
    name: "an item added after others were checked goes after every item, checked or not, and an unchecked one comes back before it",
    steps: [["add", "A"], ["add", "B"], ["check", "B"], ["add", "C"], ["uncheck", "B"]], unchecked: ["A", "B", "C"], checked: [],
  },
  { name: "an item moved up goes before the item above it", steps: [["add", "A"], ["add", "B"], ["add", "C"], ["up", "C"]], unchecked: ["A", "C", "B"], checked: [] },
  { name: "an item moved down goes after the item below it", steps: [["add", "A"], ["add", "B"], ["add", "C"], ["down", "A"]], unchecked: ["B", "A", "C"], checked: [] },
  {
    name: "an item moved up goes immediately before the nearest unchecked item above it, past a checked one",
    steps: [["add", "A"], ["add", "B"], ["add", "C"], ["add", "D"], ["check", "B"], ["up", "C"]], unchecked: ["C", "A", "D"], checked: ["B"],
  },
  {
    name: "an item moved past a checked one leaves the checked one where it was, so that unchecking it puts it between the items around it",
    steps: [["add", "A"], ["add", "B"], ["add", "C"], ["add", "D"], ["check", "B"], ["up", "C"], ["uncheck", "B"]],
    unchecked: ["C", "A", "B", "D"], checked: [],
  },
  {
    name: "an item moved down goes immediately after the nearest unchecked item below it, past a checked one",
    steps: [["add", "A"], ["add", "B"], ["add", "C"], ["add", "D"], ["check", "C"], ["down", "B"], ["uncheck", "C"]],
    unchecked: ["A", "C", "D", "B"], checked: [],
  },
  {
    name: "the first unchecked item moved up, the last moved down, or a checked item moved, stays where it is",
    steps: [["add", "A"], ["add", "B"], ["add", "C"], ["check", "A"], ["up", "B"], ["down", "C"], ["up", "A"], ["down", "A"], ["uncheck", "A"]],
    unchecked: ["A", "B", "C"], checked: [],
  },
  {
    name: "a removed item is gone and every other item keeps its place",
    steps: [["add", "A"], ["add", "B"], ["add", "C"], ["add", "D"], ["check", "C"], ["remove", "B"], ["uncheck", "C"]],
    unchecked: ["A", "C", "D"], checked: [],
  },
  { name: "a checked item can be removed", steps: [["add", "A"], ["add", "B"], ["check", "B"], ["remove", "B"]], unchecked: ["A"], checked: [] },
  {
    name: "removing the checked items removes every checked item and leaves the unchecked ones in their order",
    steps: [["add", "A"], ["add", "B"], ["add", "C"], ["add", "D"], ["check", "B"], ["check", "D"], ["up", "C"], ["removeChecked"]],
    unchecked: ["C", "A"], checked: [],
  },
];

for (const { name, steps, unchecked, checked } of orderingCases) {
  test(`ordering: ${name}`, (t) => {
    const fixture = sharedListsFixture(t);
    let clock = 1_000;

    for (const [step, text] of steps) {
      const result = step === "removeChecked" ? fixture.steps.removeChecked()
        : step === "check" ? fixture.steps.check(text, clock += 1_000) : fixture.steps[step](text);
      assert.ok(!["missing", "item-missing", "stale"].includes(result.status), `${step} ${text ?? ""}: ${result.status}`);
    }

    assert.deepEqual(fixture.shown(), { unchecked, checked });
  });
}

test("checking or unchecking an item replaces the list's revision, and the index's unchecked count follows", (t) => {
  const { sharedLists, steps, revision } = sharedListsFixture(t);
  steps.add("A");
  steps.add("B");
  const added = revision();

  assert.deepEqual(steps.check("A", 2_000), { status: "marked" });
  const checked = revision();
  assert.notEqual(checked, added);
  assert.deepEqual(sharedLists.lists().map(({ uncheckedCount }) => uncheckedCount), [1]);
  assert.deepEqual(steps.uncheck("A"), { status: "marked" });
  assert.notEqual(revision(), checked);
  assert.deepEqual(sharedLists.lists().map(({ uncheckedCount }) => uncheckedCount), [2]);
});

test("checking an item that is checked, or unchecking one that is not, stores nothing and keeps the revision", (t) => {
  const { sharedLists, steps, revision } = sharedListsFixture(t);
  steps.add("A");
  steps.add("B");
  steps.check("A", 2_000);
  const before = { revision: revision(), list: sharedLists.find(list) };

  assert.deepEqual(steps.check("A", 3_000), { status: "unchanged" });
  assert.deepEqual(steps.uncheck("B"), { status: "unchanged" });

  assert.equal(revision(), before.revision);
  assert.deepEqual(sharedLists.find(list), before.list);
  assert.equal(sharedLists.find(list)?.checked[0].checkedAt, 2_000);
});

test("checking or unchecking an item the list does not have, or on a list there is not, says which is missing", (t) => {
  const { sharedLists, inTransaction, steps } = sharedListsFixture(t);
  const other = "1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b";
  inTransaction(() => sharedLists.create(other, "Packing"));
  inTransaction(() => sharedLists.addItem(other, "Passport", "Passport"));
  steps.add("A");

  assert.deepEqual(steps.check("Nothing", 2_000), { status: "item-missing" });
  assert.deepEqual(steps.uncheck("Passport"), { status: "item-missing" });
  assert.deepEqual(inTransaction(() => sharedLists.mark("00000000-0000-4000-8000-000000000000", "A", 2_000)), { status: "missing" });
  assert.deepEqual(sharedLists.find(other)?.unchecked.map(({ text }) => text), ["Passport"]);
});

test("checking or unchecking an item outside a transaction is refused", (t) => {
  const { sharedLists, steps } = sharedListsFixture(t);
  steps.add("A");

  assert.throws(() => sharedLists.mark(list, "A", 2_000), /inside a transaction/);
  assert.throws(() => sharedLists.mark(list, "A", undefined), /inside a transaction/);
});

test("every stored change to a list or to one of its items replaces the list's revision: add, check, uncheck, rename and edit", (t) => {
  const { sharedLists, inTransaction, steps, revision } = sharedListsFixture(t);
  const seen = [revision()];
  const changes: [string, () => { status: string }][] = [
    ["add", () => steps.add("A")],
    ["check", () => steps.check("A", 2_000)],
    ["uncheck", () => steps.uncheck("A")],
    ["rename", () => inTransaction(() => sharedLists.rename(list, revision() ?? "", "Saturday market"))],
    ["edit", () => inTransaction(() => sharedLists.editItem(list, "A", revision() ?? "", "2 litres of milk"))],
  ];

  for (const [change, run] of changes) {
    assert.notEqual(run().status, "unchanged", change);
    assert.ok(!seen.includes(revision()), change);
    seen.push(revision());
  }

  assert.deepEqual(sharedLists.find(list)?.name, "Saturday market");
  assert.deepEqual(sharedLists.find(list)?.unchecked, [{ id: "A", text: "2 litres of milk" }]);
});

test("a rename or an item edit answers a missing list, then a missing item, then a stale revision, then an invalid draft, in that order", (t) => {
  const { sharedLists, inTransaction, steps, revision } = sharedListsFixture(t);
  const other = "1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b";
  inTransaction(() => sharedLists.create(other, "Packing"));
  inTransaction(() => sharedLists.addItem(other, "Passport", "Passport"));
  steps.add("A");
  const current = revision() ?? "";
  const gone = "00000000-0000-4000-8000-000000000000";
  const rename = (id: string, at: string, name: string) => inTransaction(() => sharedLists.rename(id, at, name));
  const edit = (item: string, at: string, text: string, id = list) => inTransaction(() => sharedLists.editItem(id, item, at, text));

  assert.deepEqual(rename(gone, "out-of-date", ""), { status: "missing" });
  assert.deepEqual(rename(list, "out-of-date", ""), { status: "stale" });
  assert.deepEqual(rename(list, current, " "), { status: "refused", refusal: { reason: "name-length" } });
  assert.deepEqual(rename(list, current, "PACKING"), { status: "refused", refusal: { reason: "name-taken", taken: "Packing" } });
  assert.deepEqual(edit("A", "out-of-date", "", gone), { status: "missing" });
  assert.deepEqual(edit("Passport", "out-of-date", ""), { status: "item-missing" });
  assert.deepEqual(edit("A", "out-of-date", ""), { status: "stale" });
  assert.deepEqual(edit("A", current, "x".repeat(201)), { status: "refused", refusal: { reason: "text-length" } });

  assert.equal(revision(), current);
  assert.equal(sharedLists.find(list)?.name, "Groceries");
  assert.deepEqual(sharedLists.find(list)?.unchecked, [{ id: "A", text: "A" }]);
});

test("a rename or an item edit to what is stored already, once trimmed and on one line, stores nothing and keeps the revision", (t) => {
  const { sharedLists, inTransaction, steps, revision } = sharedListsFixture(t);
  steps.add("A");
  const current = revision() ?? "";

  assert.deepEqual(inTransaction(() => sharedLists.rename(list, current, "  Groceries ")), { status: "unchanged" });
  assert.deepEqual(inTransaction(() => sharedLists.editItem(list, "A", current, "\tA\n")), { status: "unchanged" });

  assert.equal(revision(), current);
});

test("a list renamed to its own name in another case is renamed, and an edited item keeps its place and its check", (t) => {
  const { sharedLists, inTransaction, steps, revision, shown } = sharedListsFixture(t);
  steps.add("A");
  steps.add("B");
  steps.add("C");
  steps.check("C", 2_000);

  assert.deepEqual(inTransaction(() => sharedLists.rename(list, revision() ?? "", "GROCERIES")), { status: "renamed" });
  assert.deepEqual(inTransaction(() => sharedLists.editItem(list, "A", revision() ?? "", "A edited")), { status: "edited" });
  assert.deepEqual(inTransaction(() => sharedLists.editItem(list, "C", revision() ?? "", "C edited")), { status: "edited" });

  assert.equal(sharedLists.find(list)?.name, "GROCERIES");
  assert.deepEqual(shown(), { unchecked: ["A edited", "B"], checked: ["C edited"] });
});

test("renaming a list or editing an item outside a transaction is refused", (t) => {
  const { sharedLists, steps, revision } = sharedListsFixture(t);
  steps.add("A");

  assert.throws(() => sharedLists.rename(list, revision() ?? "", "Other"), /inside a transaction/);
  assert.throws(() => sharedLists.editItem(list, "A", revision() ?? "", "B"), /inside a transaction/);
});

test("every move and removal replaces the list's revision: move up, move down, remove and remove the checked items", (t) => {
  const { steps, revision, shown } = sharedListsFixture(t);
  for (const text of ["A", "B", "C", "D"]) steps.add(text);
  steps.check("D", 2_000);
  const seen = [revision()];
  const changes: [string, () => { status: string }][] = [
    ["move up", () => steps.up("B")],
    ["move down", () => steps.down("B")],
    ["remove", () => steps.remove("A")],
    ["remove checked", () => steps.removeChecked()],
  ];

  for (const [change, run] of changes) {
    assert.ok(["moved", "removed"].includes(run().status), change);
    assert.ok(!seen.includes(revision()), change);
    seen.push(revision());
  }

  assert.deepEqual(shown(), { unchecked: ["B", "C"], checked: [] });
});

test("a move that has nowhere to go, or a removal of the checked items when none is checked, stores nothing and keeps the revision", (t) => {
  const { steps, revision } = sharedListsFixture(t);
  steps.add("A");
  steps.add("B");
  steps.check("B", 2_000);
  const current = revision();

  assert.deepEqual(steps.up("A"), { status: "unmoved" });
  assert.deepEqual(steps.down("A"), { status: "unmoved" });
  assert.deepEqual(steps.up("B"), { status: "unmoved" });
  assert.equal(revision(), current);
  steps.uncheck("B");
  const unchecked = revision();
  assert.deepEqual(steps.removeChecked(), { status: "removed", count: 0 });

  assert.equal(revision(), unchecked);
});

test("removing the checked items says how many it removed", (t) => {
  const { steps } = sharedListsFixture(t);
  for (const text of ["A", "B", "C"]) steps.add(text);
  steps.check("A", 2_000);
  steps.check("C", 3_000);

  assert.deepEqual(steps.removeChecked(), { status: "removed", count: 2 });
});

test("a move or a removal answers a missing list, then a missing item, then a stale revision, in that order, and stores nothing", (t) => {
  const { sharedLists, inTransaction, steps, revision, shown } = sharedListsFixture(t);
  const other = "1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b";
  inTransaction(() => sharedLists.create(other, "Packing"));
  inTransaction(() => sharedLists.addItem(other, "Passport", "Passport"));
  steps.add("A");
  steps.add("B");
  steps.check("B", 2_000);
  const current = revision() ?? "";
  const gone = "00000000-0000-4000-8000-000000000000";

  for (const direction of ["up", "down"] as const) {
    assert.deepEqual(inTransaction(() => sharedLists.move(gone, "A", "out-of-date", direction)), { status: "missing" });
    assert.deepEqual(inTransaction(() => sharedLists.move(list, "Passport", "out-of-date", direction)), { status: "item-missing" });
    assert.deepEqual(inTransaction(() => sharedLists.move(list, "B", "out-of-date", direction)), { status: "stale" });
  }
  assert.deepEqual(inTransaction(() => sharedLists.remove(gone, "A", "out-of-date")), { status: "missing" });
  assert.deepEqual(inTransaction(() => sharedLists.remove(list, "Passport", "out-of-date")), { status: "item-missing" });
  assert.deepEqual(inTransaction(() => sharedLists.remove(list, "A", "out-of-date")), { status: "stale" });
  assert.deepEqual(inTransaction(() => sharedLists.removeChecked(gone, "out-of-date")), { status: "missing" });
  assert.deepEqual(inTransaction(() => sharedLists.removeChecked(list, "out-of-date")), { status: "stale" });

  assert.equal(revision(), current);
  assert.deepEqual(shown(), { unchecked: ["A"], checked: ["B"] });
  assert.deepEqual(sharedLists.find(other)?.unchecked.map(({ text }) => text), ["Passport"]);
});

test("moving or removing an item, or removing the checked items, outside a transaction is refused", (t) => {
  const { sharedLists, steps, revision } = sharedListsFixture(t);
  steps.add("A");

  assert.throws(() => sharedLists.move(list, "A", revision() ?? "", "down"), /inside a transaction/);
  assert.throws(() => sharedLists.remove(list, "A", revision() ?? ""), /inside a transaction/);
  assert.throws(() => sharedLists.removeChecked(list, revision() ?? ""), /inside a transaction/);
});

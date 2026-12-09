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
    check: (text: string, at: number) => inTransaction(() => sharedLists.check(list, text, at)),
    uncheck: (text: string) => inTransaction(() => sharedLists.uncheck(list, text)),
  };
  const shown = () => {
    const found = sharedLists.find(list);
    assert.ok(found);
    return { unchecked: found.unchecked.map(({ text }) => text), checked: found.checked.map(({ text }) => text) };
  };
  return { sharedLists, inTransaction, steps, shown, revision: () => sharedLists.find(list)?.revision };
}

type Step = ["add" | "check" | "uncheck", string];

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
];

for (const { name, steps, unchecked, checked } of orderingCases) {
  test(`ordering: ${name}`, (t) => {
    const fixture = sharedListsFixture(t);
    let clock = 1_000;

    for (const [step, text] of steps) {
      const result = step === "check" ? fixture.steps.check(text, clock += 1_000) : fixture.steps[step](text);
      assert.notEqual(result.status, "missing", `${step} ${text}`);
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
  assert.deepEqual(inTransaction(() => sharedLists.check("00000000-0000-4000-8000-000000000000", "A", 2_000)), { status: "missing" });
  assert.deepEqual(sharedLists.find(other)?.unchecked.map(({ text }) => text), ["Passport"]);
});

test("checking or unchecking an item outside a transaction is refused", (t) => {
  const { sharedLists, steps } = sharedListsFixture(t);
  steps.add("A");

  assert.throws(() => sharedLists.check(list, "A", 2_000), /inside a transaction/);
  assert.throws(() => sharedLists.uncheck(list, "A"), /inside a transaction/);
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

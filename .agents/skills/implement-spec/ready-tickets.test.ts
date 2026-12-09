// node --test .agents/skills/implement-spec/ready-tickets.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { frontier, mergedNumbers, type Ticket } from "./ready-tickets.ts";

test("a ticket is merged when a first-parent merge names it before 'into', or a message closes it", () => {
  const merged = mergedNumbers(
    [
      "Merge #102 (complete or roll back an update) into spec-76-backups-updates",
      "Merge ticket #100 (restore a backup archive) into spec-76-backups-updates",
      "Merge main into the spec #76 integration branch, bringing in spec #77 (native calendar completion, #281)",
      "Merge remote-tracking branch 'origin/spec-76-backups-updates' into 103-observability",
    ],
    ["Add the update command\n\nCloses #279\n", "Mention #300 in passing, and fixes #301"],
  );
  assert.deepEqual([...merged].sort((a, b) => a - b), [100, 102, 279, 301]);
});

const ticket = (number: number, state: Ticket["state"], blockedBy: Ticket["blockedBy"] = []): Ticket =>
  ({ number, title: `ticket ${number}`, state, blockedBy });

test("a ticket is ready once each blocker is closed or a spec ticket merged into the integration branch", () => {
  const tickets = [
    ticket(1, "CLOSED"),
    ticket(2, "OPEN", [{ number: 1, state: "CLOSED", parent: 9 }]),
    ticket(3, "OPEN", [{ number: 2, state: "OPEN", parent: 9 }]),
    ticket(4, "OPEN", [{ number: 2, state: "OPEN", parent: 9 }, { number: 50, state: "CLOSED", parent: 8 }]),
    ticket(5, "OPEN", [{ number: 60, state: "OPEN", parent: null }]),
    ticket(6, "OPEN", [{ number: 61, state: "OPEN", parent: 8 }]),
  ];
  const result = frontier(9, tickets, new Set([2, 61]));
  assert.deepEqual(result.mergedStillOpen.map((t) => t.number), [2]);
  assert.deepEqual(result.ready.map(({ ticket, outside }) => [ticket.number, outside.map((b) => b.number)]), [[3, []], [4, [50]]]);
  assert.deepEqual(result.waiting.map(({ ticket, on }) => [ticket.number, on.map((b) => b.number)]), [[5, [60]], [6, [61]]]);
});

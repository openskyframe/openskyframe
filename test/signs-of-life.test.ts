// What a page of the wall display says to the packaged client so that it is not taken to hang (#512), and when, with
// in-memory adapters. What the client makes of it is in firefox-watch.test.ts and idle-link.test.ts, and what Firefox
// lets a page say in test/browser/signs-of-life.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { KioskMessage } from "../src/browser/kiosk-link.ts";
import { giveSignsOfLife } from "../src/browser/signs-of-life.ts";
import { inMemoryClock } from "../src/browser/wall-connection-memory.ts";

const minute = 60_000;

function page(post: () => Promise<unknown> = async () => true) {
  const clock = inMemoryClock(Date.UTC(2027, 5, 10, 17));
  const said: KioskMessage[] = [];
  let leaves = () => {};
  giveSignsOfLife({ clock, post: (message) => { said.push(message); return post(); }, whenLeaving: (listener) => { leaves = listener; } });
  return { clock, said, leaves: () => leaves() };
}

test("a page says that it is alive as it opens and each minute, and that it leaves, with nothing else in either", () => {
  const wall = page();
  assert.deepEqual(wall.said, [{ kind: "alive" }]);
  wall.clock.advance(minute - 1);
  assert.equal(wall.said.length, 1);
  wall.clock.advance(1);
  wall.clock.advance(minute);
  wall.leaves();
  assert.deepEqual(wall.said, [{ kind: "alive" }, { kind: "alive" }, { kind: "alive" }, { kind: "leaving" }]);
});

test("a client that refuses it, as one from before this does, cannot be reached or never answers leaves no error on the page, which goes on saying it", async (t) => {
  const unhandled: unknown[] = [];
  const note = (error: unknown) => { unhandled.push(error); };
  process.on("unhandledRejection", note);
  t.after(() => process.off("unhandledRejection", note));
  for (const post of [async () => false, () => Promise.reject(new TypeError("NetworkError")), () => new Promise(() => {}), () => { throw new Error("fetch is not there"); }]) {
    const wall = page(post);
    wall.clock.advance(minute);
    wall.clock.advance(minute);
    assert.equal(wall.said.length, 3);
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(unhandled, []);
});

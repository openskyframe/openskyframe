// What a wall page says to the packaged client's kiosk session, and when (#405), with in-memory adapters. What the client
// makes of it is in idle-link.test.ts, and what Firefox lets the page send in test/browser/kiosk-link.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultIdleSettings, idleChoices, idleMinutes, type IdleSettings } from "../src/browser/idle-settings.ts";
import { kioskLink, type KioskMessage } from "../src/browser/kiosk-link.ts";
import { wallHandoverUrl } from "../src/browser/wall-addresses.ts";
import { inMemoryClock, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";

const minute = 60_000;
const settings = { darkAfterMinutes: 360, nightHours: null };
const handover = new URL(wallHandoverUrl("https://192.168.1.20:8443")).hash;

type Post = (message: KioskMessage) => Promise<boolean>;
function page({ fragment = handover, storage = inMemoryStorage(), paired = true, post = (async () => true) as Post } = {}) {
  const clock = inMemoryClock(Date.UTC(2027, 5, 10, 17));
  const said: KioskMessage[] = [];
  let own = defaultIdleSettings;
  const screen = kioskLink({ fragment, storage, clock, paired, idleSettings: () => own, post: (message) => { said.push(message); return post(message); } });
  return { clock, storage, said, screen, setOwn(settings: Partial<IdleSettings>) { own = { ...defaultIdleSettings, ...settings }; }, answered: () => new Promise((resolve) => setImmediate(resolve)) };
}

test("a wall page of the packaged client says its idle settings as it opens, and each minute that it is alive", async () => {
  const wall = page();
  assert.deepEqual(wall.said, [{ kind: "heartbeat", settings }]);
  await wall.answered();
  wall.clock.advance(minute - 1);
  assert.equal(wall.said.length, 1);
  wall.clock.advance(1);
  wall.clock.advance(minute);
  assert.deepEqual(wall.said.slice(1), [{ kind: "heartbeat" }, { kind: "heartbeat" }]);
});

test("the pages after the one that was handed over know that they are the packaged client's; a page of any other browser says nothing, whatever becomes of it", () => {
  const storage = inMemoryStorage();
  page({ storage });
  assert.deepEqual(page({ storage, fragment: "" }).said, [{ kind: "heartbeat", settings }]);
  for (const fragment of ["", "#connect=https%3A%2F%2F192.168.1.20%3A8443", "#client=other"]) {
    const elsewhere = page({ fragment });
    assert.equal(elsewhere.screen, undefined);
    elsewhere.clock.advance(10 * minute);
    assert.deepEqual([elsewhere.said, elsewhere.clock.waiting()], [[], 0]);
  }
});

test("a browser that keeps nothing says so for the page that was handed over alone", () => {
  const storage = { getItem() { throw new Error("storage is off"); }, setItem() { throw new Error("storage is off"); } };
  assert.equal(page({ storage: storage as never }).said.length, 1);
  assert.equal(page({ storage: storage as never, fragment: "" }).said.length, 0);
});

test("the page says that it goes dark and that it is awake again; with its pairing revoked it says that it has no settings, and nothing more", () => {
  const wall = page();
  wall.screen?.dark();
  wall.screen?.awake();
  wall.screen?.revoked();
  wall.clock.advance(10 * minute);
  assert.deepEqual(wall.said.slice(1), [{ kind: "dark" }, { kind: "awake" }, { kind: "no settings" }]);
});

test("a page that pairs the display says that it has no settings, and no heartbeat, as after a pairing that was revoked while no page was open", () => {
  const wall = page({ paired: false });
  wall.clock.advance(10 * minute);
  assert.deepEqual(wall.said, [{ kind: "no settings" }]);
});

test("a post that is refused, fails, never ends or cannot be made is silent: the page goes on, and says its settings again until they are taken", async (t) => {
  const unhandled: unknown[] = [];
  const note = (error: unknown) => { unhandled.push(error); };
  process.on("unhandledRejection", note);
  t.after(() => process.off("unhandledRejection", note));
  const outcomes: Record<string, Post> = {
    refused: async () => false, fails: () => Promise.reject(new TypeError("NetworkError")), "never ends": () => new Promise(() => {}),
    "cannot be made": () => { throw new Error("fetch is not there"); },
  };
  for (const [name, post] of Object.entries(outcomes)) {
    const wall = page({ post });
    wall.screen?.dark();
    wall.screen?.awake();
    await wall.answered();
    wall.clock.advance(minute);
    await wall.answered();
    assert.deepEqual(wall.said, [{ kind: "heartbeat", settings }, { kind: "dark" }, { kind: "awake" }, { kind: "heartbeat", settings }], name);
  }
  assert.deepEqual(unhandled, []);
});

test("the display's own idle settings are read at each heartbeat and said as they change, once: its dark time, or none with Screensaver only", async () => {
  const wall = page();
  const said: unknown[] = [];
  for (const changed of [{ darkAfterMinutes: idleMinutes.min }, {}, { darkAfterMinutes: idleMinutes.max }, ...idleChoices.map((whenIdle) => ({ whenIdle, darkAfterMinutes: 20 }))]) {
    await wall.answered();
    wall.setOwn(changed);
    const before = wall.said.length;
    wall.clock.advance(minute);
    await wall.answered();
    wall.clock.advance(minute);
    assert.deepEqual(wall.said.at(-1), { kind: "heartbeat" });
    said.push((wall.said[before] as { settings?: unknown }).settings);
  }
  assert.deepEqual(said, [1, 360, 1440, 20, null, 20].map((darkAfterMinutes) => ({ darkAfterMinutes, nightHours: null })));
});

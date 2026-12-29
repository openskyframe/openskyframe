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
function page({ fragment = handover, storage = inMemoryStorage(), session = inMemoryStorage(), paired = true, post = (async () => true) as Post } = {}) {
  const clock = inMemoryClock(Date.UTC(2027, 5, 10, 17));
  const said: KioskMessage[] = [];
  let own = defaultIdleSettings;
  const screen = kioskLink({ fragment, storage, session, clock, paired, idleSettings: () => own, post: (message) => { said.push(message); return post(message); } });
  return { clock, storage, session, said, screen, setOwn(settings: Partial<IdleSettings>) { own = { ...defaultIdleSettings, ...settings }; }, answered: () => new Promise((resolve) => setImmediate(resolve)) };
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

test("the page says that it goes dark and that it is awake again; with its pairing revoked it says that it has no settings, and nothing more", async () => {
  const wall = page();
  wall.screen?.dark();
  wall.screen?.awake();
  wall.screen?.revoked();
  await wall.answered();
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
    assert.deepEqual(wall.said.filter(({ kind }) => kind === "heartbeat"), [{ kind: "heartbeat", settings }, { kind: "heartbeat", settings }], name);
    assert.equal(wall.said.filter(({ kind }) => kind === "dark").length, 1, name);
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

const second = 1_000;
const awakes = (wall: ReturnType<typeof page>) => wall.said.filter(({ kind }) => kind === "awake").length;
/** Time passes a second at a time, with every post answered. */
async function passes(wall: ReturnType<typeof page>, time: number) {
  for (let passed = 0; passed < time; passed += second) {
    wall.clock.advance(second);
    await wall.answered();
  }
}

test("a word of awake that is not taken, whether it is refused, fails or gets no answer, is said again until it is, first after 2 seconds, or 15 without an answer, and in the end each minute, and then no more", async () => {
  for (const [name, post, first] of [
    ["refused", async () => false, 2], ["fails", () => Promise.reject(new TypeError("NetworkError")), 2], ["no answer", () => new Promise<boolean>(() => {}), 15],
  ] as [string, Post, number][]) {
    let answers = false;
    const wall = page({ post: (message) => answers || message.kind !== "awake" ? Promise.resolve(true) : post(message) });
    wall.screen?.awake();
    await wall.answered();
    await passes(wall, (first - 1) * second);
    assert.equal(awakes(wall), 1, name);
    await passes(wall, second);
    assert.equal(awakes(wall), 2, name);
    await passes(wall, 30 * minute);
    const before = awakes(wall);
    await passes(wall, 10 * minute);
    assert.ok(awakes(wall) - before >= 7 && awakes(wall) - before <= 10, `${name}: ${awakes(wall) - before} in 10 minutes`);
    answers = true;
    await passes(wall, 80 * second);
    const taken = awakes(wall);
    await passes(wall, 10 * minute);
    assert.equal(awakes(wall), taken, name);
  }
});

test("a word of awake that was not taken is said by the page that comes next, also one that pairs the display, until it is taken; dark ends it on either", async () => {
  for (const paired of [true, false]) {
    const before = page({ post: async () => false });
    before.screen?.awake();
    await before.answered();
    const { storage, session } = before;
    const wall = page({ storage, session, fragment: "", paired });
    assert.equal(awakes(wall), 0);
    await passes(wall, 2 * second);
    assert.equal(awakes(wall), 1);
    await passes(wall, 10 * minute);
    assert.equal(awakes(wall), 1);
    assert.equal(awakes(page({ storage, session, fragment: "" })), 0);
  }
  const before = page({ post: async () => false });
  before.screen?.awake();
  await before.answered();
  const wall = page({ storage: before.storage, session: before.session, fragment: "", post: async () => false });
  wall.screen?.dark();
  await passes(wall, 10 * minute);
  assert.equal(awakes(wall), 0);
  const last = page({ storage: before.storage, session: before.session, fragment: "" });
  await passes(last, 10 * minute);
  assert.equal(awakes(last), 0);
});

test("an answer to an earlier word changes nothing of a later one: awake, dark and awake again, with the first taken late", async () => {
  const answers: ((taken: boolean) => void)[] = [];
  const wall = page({ post: (message) => message.kind === "awake" ? new Promise((resolve) => { answers.push(resolve); }) : Promise.resolve(true) });
  wall.screen?.awake();
  wall.screen?.dark();
  wall.screen?.awake();
  answers[0]!(true);
  await wall.answered();
  await passes(wall, 15 * second);
  assert.equal(awakes(wall), 3);
});

test("the display's night hours are said with the household's timezone, which the client goes by", async () => {
  const wall = page();
  await wall.answered();
  const nightHours = { from: "22:00", to: "06:30", timezone: "America/Chicago" };
  wall.setOwn({ nightHours });
  wall.clock.advance(minute);
  assert.deepEqual(wall.said.at(-1), { kind: "heartbeat", settings: { darkAfterMinutes: 360, nightHours } });
  await wall.answered();
  wall.setOwn({});
  wall.clock.advance(minute);
  assert.deepEqual(wall.said.at(-1), { kind: "heartbeat", settings });
});

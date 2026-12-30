// What a wall page in Firefox sends the packaged client's page server (#405): which pages send, under the page's own policy,
// and that the page does without an answer. What it says and when is in test/kiosk-link.test.ts. The kiosk session itself,
// where the page is at a private address and Firefox is Debian's, is checked in CI (kiosk-blanking.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { wallHandoverUrl } from "../../src/browser/wall-addresses.ts";
import { reachedByTouch, recordPage } from "../client-package/page-record.ts";
import { withDatabase } from "../recorded-household.ts";
import { householdNow } from "./household-clock.ts";
import { answered, dark, holdClock, idleWall, jump, minutes, turn, untilDark } from "./idle-wall.ts";
import { pluginWall } from "./plugin-wall.ts";
import { standInClient } from "./stand-in-client.ts";
import { claimHousehold, replaceWithNewPage, setWallIdleSettings, unclaimedHousehold } from "./support.ts";

/** The month view of a paired wall display, opened as the packaged client opens it, its clock held, and what the kiosk check records in it. */
async function handedOver(household: Awaited<ReturnType<typeof idleWall>>) {
  const wall = await replaceWithNewPage(household.wall);
  const record = await recordPage(wall);
  const errors: string[] = [];
  wall.on("pageerror", (error) => errors.push(error.message));
  await wall.clock.install({ time: householdNow() });
  await wall.goto(wallHandoverUrl(household.origin));
  await wall.getByRole("link", { name: "Dentist" }).first().waitFor();
  await holdClock(wall);
  return { wall, errors, record };
}

const settings = { darkAfterMinutes: 360, nightHours: null };

for (const [does, plugin, fails] of [
  ["hangs in its first frame", "export function start() { return { frame() { for (;;); }, stop() {} }; }", false],
  ["hangs as it starts", "export function start() { for (;;); }", false],
  ["throws in a frame", "export function start() { return { frame() { throw new Error('Broken'); }, stop() {} }; }", true],
] as const) {
  test(`with a screensaver plugin that ${does}, the client is told within a second that the page goes dark and that it is awake again (#368)`, { timeout: 90_000 }, async (t) => {
    const client = await standInClient(t);
    const household = await pluginWall(t, plugin, { firefoxSettings: client.firefoxSettings });
    const { wall, errors } = await handedOver(household);
    const frame = wall.locator("iframe.idle-plugin");
    /** Whether the client is told of it, and how long that takes in real milliseconds, from the moment the act begins. */
    const tells = async (kind: string, act: () => Promise<unknown>) => {
      const before = client.sent.length;
      const began = performance.now();
      const told = () => client.sent.slice(before).some(({ body }) => (JSON.parse(body) as { kind: string }).kind === kind);
      const acting = act();
      while (!told() && performance.now() - began < 10_000) await new Promise((resolve) => setTimeout(resolve, 5));
      const took = performance.now() - began;
      await acting;
      assert.ok(told(), `the client was not told ${kind}`);
      t.diagnostic(`${kind}: ${Math.round(took)} ms`);
      assert.ok(took < 1000, `${kind} took ${took} ms`);
    };
    // The plugin has 5 seconds for its first frame by the display's clock, which stands still but for the last second.
    await untilDark(wall, { shortBy: 1000 });
    if (fails) await wall.locator("canvas.idle-layer").waitFor();
    else {
      await frame.waitFor({ state: "attached" });
      await wall.waitForTimeout(1500);
      assert.equal(await frame.count(), 1);
    }
    await tells("dark", () => jump(wall, 1000));
    await wall.locator(dark).waitFor();
    assert.equal(await frame.count(), 0);
    await tells("awake", () => wall.touchscreen.tap(960, 540));
    assert.equal(await wall.locator(dark).count(), 0);
    assert.deepEqual(errors, []);
  });
}

test("a page that the packaged client opened tells it of its idle settings, that it is alive, that it goes dark and that it is awake, in simple requests without a credential; before that, the same display's page sends it nothing", { timeout: 90_000 }, async (t) => {
  const client = await standInClient(t);
  const household = await idleWall(t, { firefoxSettings: client.firefoxSettings });
  await jump(household.wall, 5 * minutes);
  await untilDark(household.wall);
  await household.wall.locator(dark).waitFor();
  await household.wall.keyboard.press("Shift");
  await household.wall.locator(dark).waitFor({ state: "detached" });
  assert.equal(client.sent.length, 0, JSON.stringify(client.sent));

  const { wall, errors } = await handedOver(household);
  assert.deepEqual((await client.until(1))[0], { kind: "heartbeat", settings });
  assert.deepEqual({ ...client.sent[0], body: "" }, {
    method: "POST", host: "127.0.0.1:47380", origin: household.origin, type: "text/plain;charset=UTF-8", cookie: undefined, body: "",
  });
  await client.until(2);
  await untilDark(wall);
  await wall.locator(dark).waitFor();
  await wall.keyboard.press("Shift");
  await wall.locator(dark).waitFor({ state: "detached" });
  const kinds = () => client.sent.map(({ body }) => (JSON.parse(body) as { kind: string }).kind);
  for (let tries = 0; !kinds().includes("awake") && tries < 100; tries++) await wall.waitForTimeout(50);
  assert.deepEqual(kinds().filter((kind) => kind !== "heartbeat"), ["dark", "awake"]);
  assert.deepEqual([...new Set(client.sent.map(({ method }) => method))], ["POST"]);
  assert.equal(client.sent.filter(({ body }) => body.includes("settings")).length, 1);
  assert.deepEqual(errors, []);
});

test("a client that never answers, or whose page server is gone, keeps the page neither from going dark nor from waking, and leaves no error on it", { timeout: 90_000 }, async (t) => {
  const client = await standInClient(t, () => {});
  const household = await idleWall(t, { firefoxSettings: client.firefoxSettings });
  const { wall, errors } = await handedOver(household);
  await client.until(1);
  for (const round of ["never answers", "gone"]) {
    await untilDark(wall);
    await wall.locator(dark).waitFor();
    await wall.keyboard.press("Shift");
    await wall.locator(dark).waitFor({ state: "detached" });
    assert.equal(await wall.getByRole("link", { name: "Dentist" }).first().isVisible(), true, round);
    if (round === "never answers") client.close();
  }
  assert.deepEqual(errors, []);
});

test("a calendar that changes while the display is blank has the hidden page load itself again: the page that comes is lit and says that it is alive, not that it is awake; the kiosk check's record tells that from a press, one that a cover takes too (CI run 52386518722)", { timeout: 90_000 }, async (t) => {
  const client = await standInClient(t);
  const household = await idleWall(t, { firefoxSettings: client.firefoxSettings });
  const { wall, record } = await handedOver(household);
  const kinds = () => client.sent.map(({ body }) => (JSON.parse(body) as { kind: string }).kind);
  await untilDark(wall);
  await wall.locator(dark).waitFor();
  await record.begin();
  for (let tries = 0; !kinds().includes("dark") && tries < 100; tries++) await wall.waitForTimeout(50);
  const saidBefore = client.sent.length;

  await turn(wall, true);
  withDatabase(household.dataDirectory, (database) => { database.exec("UPDATE native_calendar_events SET title = 'Orthodontist' WHERE title = 'Dentist'"); });
  await jump(wall, 16_000);
  await wall.getByRole("link", { name: "Orthodontist" }).first().waitFor();
  await client.until(saidBefore + 1);
  assert.deepEqual([...new Set(kinds().slice(saidBefore))], ["heartbeat"]);
  assert.equal(await wall.locator(dark).count(), 0);
  // Playwright's clock takes the browser's word on how a page came away, so that word is told apart below, without it.
  const reloaded = (await record.read()).map((entry) => entry.happened === "document" ? { ...entry, came: "reload" } : entry);
  assert.equal(reloaded.filter(({ happened }) => happened === "document").length, 1);
  assert.equal(reachedByTouch(reloaded), undefined, JSON.stringify(reloaded));

  // A press that takes the page elsewhere is still told after it.
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").waitFor();
  assert.match(reachedByTouch(await record.read()) ?? "", /received pointerdown.* on a "Add event"/);

  await wall.goto(household.origin + "/wall/calendar");
  await wall.getByRole("link", { name: "Orthodontist" }).first().waitFor();
  await holdClock(wall);
  await untilDark(wall);
  await wall.locator(dark).waitFor();
  await record.begin();
  await wall.mouse.click(400, 400);
  assert.match(reachedByTouch(await record.read()) ?? "", /received pointerdown/);

  const { admin, origin } = household;
  const unheld = await recordPage(admin);
  await admin.goto(origin + "/admin");
  await unheld.begin();
  await admin.reload();
  const itself = await unheld.read();
  assert.deepEqual(itself.filter(({ happened }) => happened === "document").map(({ came }) => came), ["reload"]);
  assert.equal(reachedByTouch(itself), undefined, JSON.stringify(itself));
  await admin.goto(origin + "/admin");
  assert.match(reachedByTouch(await unheld.read()) ?? "", /^it went to .*\/admin \(navigate\)$/);
});

test("idle settings that the administrator changes reach the client with the page's next heartbeat, and end dark there by the page's word, with no touch, whether the page is shown or its screen's power is off", { timeout: 120_000 }, async (t) => {
  const client = await standInClient(t);
  const household = await idleWall(t, { firefoxSettings: client.firefoxSettings });
  const { wall, errors } = await handedOver(household);
  const { admin } = household;
  type Said = { kind: string; settings?: unknown };
  const words = () => client.sent.map(({ body }) => JSON.parse(body) as Said);
  const changes = async (settings: Parameters<typeof setWallIdleSettings>[2]) => {
    const before = client.sent.length;
    await setWallIdleSettings(admin, 1, settings);
    await jump(wall, 16_000);
    await answered(wall);
    return before;
  };
  /** What is said from then on, once the word waited for is among it. */
  const saidSince = async (before: number, awaited: (said: Said) => boolean) => {
    for (const deadline = Date.now() + 10_000; !words().slice(before).some(awaited);) {
      assert.ok(Date.now() < deadline, JSON.stringify(words()));
      await wall.waitForTimeout(50);
    }
    return words().slice(before);
  };
  const states = (darkAfterMinutes: number | null) => ({ settings }: Said) => JSON.stringify(settings) === JSON.stringify({ darkAfterMinutes, nightHours: null });
  const notHeartbeats = (said: Said[]) => said.map(({ kind }) => kind).filter((kind) => kind !== "heartbeat");

  const awake = await changes({ darkAfterMinutes: 1440 });
  await jump(wall, minutes);
  assert.deepEqual(notHeartbeats(await saidSince(awake, states(1440))), []);

  for (const hidden of [false, true]) {
    await changes({ whenIdle: "both", darkAfterMinutes: 360 });
    await untilDark(wall);
    await wall.locator(dark).waitFor();
    if (hidden) await turn(wall, true);
    const changed = await changes({ whenIdle: "screensaver" });
    await saidSince(changed, ({ kind }) => kind === "awake");
    await jump(wall, minutes);
    assert.deepEqual(notHeartbeats(await saidSince(changed, states(null))), ["awake"], `hidden: ${hidden}`);
    assert.equal(await wall.locator(dark).count(), 0);
    if (hidden) await turn(wall, false);
    else await wall.keyboard.press("Shift");
    await jump(wall, 1000);
  }
  assert.deepEqual(errors, []);
});

for (const [how, approve] of [
  ["from the list of waiting displays", async (admin, code) => {
    await admin.goto(new URL("/admin", admin.url()).href);
    await admin.getByRole("button", { name: `Approve the wall display showing ${code}`, exact: true }).click();
  }],
  ["by its typed code", async (admin, code) => {
    await admin.getByLabel("Pairing code").fill(code);
    await admin.getByRole("button", { name: "Approve display" }).click();
  }],
] as [string, (admin: Page, code: string) => Promise<void>][]) {
  test(`a wall display of the packaged client that is approved ${how} says once that it is awake, and not before (#513)`, { timeout: 90_000 }, async (t) => {
    const client = await standInClient(t);
    const { admin, wall, origin, setupCode } = await unclaimedHousehold(t, { firefoxSettings: client.firefoxSettings });
    await claimHousehold(admin, origin, setupCode);
    await wall.goto(wallHandoverUrl(origin));
    await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor();
    const kinds = () => client.sent.map(({ body }) => (JSON.parse(body) as { kind: string }).kind);
    await wall.waitForTimeout(3_500);
    assert.deepEqual([...new Set(kinds())], ["no settings"]);
    await approve(admin, (await wall.locator("code").innerText()).trim());
    await wall.locator("[data-paired-calendar]").waitFor();
    for (let tries = 0; !kinds().includes("awake") && tries < 200; tries++) await wall.waitForTimeout(50);
    // A second word would come 2 seconds after the first.
    await wall.waitForTimeout(3_000);
    assert.deepEqual(kinds().filter((kind) => kind !== "no settings"), ["heartbeat", "awake"]);
  });
}

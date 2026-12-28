// What a wall page in Firefox sends the packaged client's page server (#405): which pages send, under the page's own policy,
// and that the page does without an answer. What it says and when is in test/kiosk-link.test.ts. The kiosk session itself,
// where the page is at a private address and Firefox is Debian's, is checked in CI (kiosk-blanking.ts).
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { wallHandoverUrl } from "../../src/browser/wall-addresses.ts";
import { dark, holdClock, idleWall, jump, minutes, untilDark } from "./idle-wall.ts";
import { replaceWithNewPage } from "./support.ts";

type Sent = { method?: string; host?: string; origin?: string; type?: string; cookie?: string; body: string };

/** A page server in the client's place. Firefox takes it for the one at the client's fixed port, whatever else runs there. */
async function standInClient(t: TestContext, answer = (_request: IncomingMessage, response: ServerResponse) => { response.writeHead(204).end(); }) {
  const sent: Sent[] = [];
  const server = createServer(async (request, response) => {
    const { host, origin, cookie, "content-type": type } = request.headers;
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    sent.push({ method: request.method, host, origin, type, cookie, body: Buffer.concat(parts).toString("utf8") });
    if (origin) response.setHeader("Access-Control-Allow-Origin", origin);
    answer(request, response);
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  t.after(close);
  return {
    close,
    sent,
    aboutConfig: { "network.socket.forcePort": `47380=${(server.address() as AddressInfo).port}` },
    async until(count: number) {
      for (const deadline = Date.now() + 10_000; sent.length < count;) {
        if (Date.now() > deadline) assert.fail(`The page sent ${sent.length} of ${count} messages: ${JSON.stringify(sent)}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return sent.map(({ body }) => JSON.parse(body) as unknown);
    },
  };
}

/** The month view of a paired wall display, opened as the packaged client opens it, its clock held. */
async function handedOver(household: Awaited<ReturnType<typeof idleWall>>) {
  const wall = await replaceWithNewPage(household.wall);
  const errors: string[] = [];
  wall.on("pageerror", (error) => errors.push(error.message));
  await wall.clock.install({ time: Date.now() });
  await wall.goto(wallHandoverUrl(household.origin));
  await wall.getByRole("link", { name: "Dentist" }).first().waitFor();
  await holdClock(wall);
  return { wall, errors };
}

const settings = { darkAfterMinutes: 360, nightHours: null };

test("a page that the packaged client opened tells it of its idle settings, that it is alive, that it goes dark and that it is awake, in simple requests without a credential; before that, the same display's page sends it nothing", { timeout: 90_000 }, async (t) => {
  const client = await standInClient(t);
  const household = await idleWall(t, { aboutConfig: client.aboutConfig });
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
  const household = await idleWall(t, { aboutConfig: client.aboutConfig });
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

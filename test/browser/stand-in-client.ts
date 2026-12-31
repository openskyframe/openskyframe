// A page server in the packaged client's place, for what a wall page in Firefox sends it (kiosk-link.test.ts,
// idle-night.test.ts).
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";

type Sent = { method?: string; host?: string; origin?: string; type?: string; cookie?: string; body: string };

/** A page server in the client's place. Firefox takes it for the one at the client's fixed port, whatever else runs there. */
export async function standInClient(t: TestContext, answer = (_request: IncomingMessage, response: ServerResponse) => { response.writeHead(204).end(); }) {
  const sent: Sent[] = [];
  /** The signs of life (signs-of-life.ts), which come between the rest at any time, are kept apart from it. */
  const signs: Sent[] = [];
  const server = createServer(async (request, response) => {
    const { host, origin, cookie, "content-type": type } = request.headers;
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    const body = Buffer.concat(parts).toString("utf8");
    (/^{"kind":"(?:alive|leaving)"/.test(body) ? signs : sent).push({ method: request.method, host, origin, type, cookie, body });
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
    signs,
    firefoxSettings: { "network.socket.forcePort": `47380=${(server.address() as AddressInfo).port}` },
    async until(count: number) {
      for (const deadline = Date.now() + 10_000; sent.length < count;) {
        if (Date.now() > deadline) assert.fail(`The page sent ${sent.length} of ${count} messages: ${JSON.stringify(sent)}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return sent.map(({ body }) => JSON.parse(body) as unknown);
    },
  };
}

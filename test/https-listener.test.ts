import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { startHttpsListener } from "../src/server.ts";
import { testCertificates } from "./test-certificates.ts";

const directory = mkdtempSync(join(tmpdir(), "openskyframe-listener-"));
const certificates = testCertificates(directory);
const ca = readFileSync(certificates.caPath);
const replies = new Map<string, () => Response>();
const listener = await startHttpsListener({ host: "127.0.0.1", port: 0, ...certificates }, () => ({
  handle: async (request) => replies.get(new URL(request.url).pathname)!(),
  close: () => {},
}));

after(async () => {
  await listener.close();
  rmSync(directory, { recursive: true, force: true });
});

/** Asks the listener for a path, and resolves with the reply once its headers arrive. */
function open(path: string) {
  return new Promise<{ reply: IncomingMessage; destroy: () => void }>((resolve, rejectOpen) => {
    const asked = httpsRequest(listener.origin + path, { ca }, (reply) => resolve({ reply, destroy: () => asked.destroy() }));
    asked.on("error", rejectOpen);
    asked.end();
  });
}

/** A reply body the test writes to part by part, which records when the listener cancels it. */
function streamedReply() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled!: () => void;
  const cancellation = new Promise<void>((resolve) => { cancelled = resolve; });
  const body = new ReadableStream<Uint8Array>({
    start(started) { controller = started; },
    cancel() { cancelled(); },
  });
  return {
    reply: () => new Response(body, { headers: { "Content-Type": "text/event-stream" } }),
    send: (text: string) => controller.enqueue(new TextEncoder().encode(text)),
    cancellation,
  };
}

/** Resolves when the connection carrying a reply ends, however it ends. */
function ended(reply: IncomingMessage) {
  return new Promise<void>((resolve) => {
    reply.on("data", () => {});
    reply.on("error", () => resolve());
    reply.on("close", () => resolve());
  });
}

// The idle timeout is observed in real time, which takes 30 and 46 seconds. Both observations start when this file is
// loaded, before any test runs, so that they run alongside the rest of the suite; the tests below await what they saw.
const silentReply = (async () => {
  const streamed = streamedReply();
  replies.set("/silent", () => {
    streamed.send(": opened\n\n");
    return streamed.reply();
  });
  // Not Date, which a test of another file in the same process may have replaced meanwhile.
  const opened = performance.now();
  const { reply } = await open("/silent");
  await ended(reply);
  const closedAfter = performance.now() - opened;
  const cancelled = await Promise.race([streamed.cancellation.then(() => true), wait(1_000).then(() => false)]);
  return { closedAfter, cancelled };
})();

const heartbeatReply = (async () => {
  const streamed = streamedReply();
  replies.set("/heartbeat", () => {
    streamed.send(": opened\n\n");
    return streamed.reply();
  });
  const heartbeat = setInterval(() => streamed.send(": heartbeat\n\n"), 15_000);
  try {
    const { reply, destroy } = await open("/heartbeat");
    let closed = false;
    void ended(reply).then(() => { closed = true; });
    await wait(46_000);
    destroy();
    await streamed.cancellation;
    return { closedWithin46Seconds: closed };
  } finally {
    clearInterval(heartbeat);
  }
})();

test("the first part of a reply reaches the browser before the second is produced, and the reply is cancelled within a second when the browser goes away", { timeout: 5_000 }, async () => {
  const streamed = streamedReply();
  let secondProduced = false;
  replies.set("/parts", () => {
    streamed.send("first part\n");
    setTimeout(() => { secondProduced = true; streamed.send("second part\n"); }, 500);
    return streamed.reply();
  });

  const { reply, destroy } = await open("/parts");
  const chunks = reply[Symbol.asyncIterator]();
  const first = await chunks.next();

  assert.equal(String(first.value), "first part\n");
  assert.equal(secondProduced, false, "The first part arrived only after the second was produced");
  assert.equal(String((await chunks.next()).value), "second part\n");

  const gone = performance.now();
  destroy();
  await Promise.race([streamed.cancellation, wait(1_000).then(() => assert.fail("The reply was not cancelled within a second"))]);
  assert.ok(performance.now() - gone < 1_000);
});

test("a reply whose body is bytes that are not valid text arrives at the browser byte for byte", { timeout: 5_000 }, async () => {
  const bytes = Uint8Array.from([0x00, 0xff, 0xfe, 0xc3, 0x28, 0x80, 0xe2, 0x82, 0x41, 0x0a, 0xed, 0xa0, 0x80]);
  replies.set("/bytes", () => new Response(bytes, { headers: { "Content-Type": "application/octet-stream" } }));

  const { reply } = await open("/bytes");
  const received: Buffer[] = [];
  for await (const chunk of reply) received.push(chunk);

  assert.deepEqual(new Uint8Array(Buffer.concat(received)), bytes);
});

test("a reply that sends nothing for longer than the idle timeout is closed by the listener", async () => {
  const { closedAfter, cancelled } = await silentReply;

  assert.ok(closedAfter >= 29_000 && closedAfter < 35_000, `The silent reply was closed after ${closedAfter} ms`);
  assert.equal(cancelled, true, "The silent reply was not cancelled when the listener closed it");
});

test("a reply that sends a line every 15 seconds stays open for at least 45 seconds", async () => {
  assert.equal((await heartbeatReply).closedWithin46Seconds, false, "The reply sending a line every 15 seconds was closed");
});

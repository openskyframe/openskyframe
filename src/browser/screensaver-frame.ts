// The one script of the page that a screensaver plugin's frame holds. It has no origin, no network and no storage
// (src/screensaver-frame.ts), starts the worker that the plugin runs in, hands it the canvas, and passes on each call of
// the wall page and each plain status of the worker. No code of the plugin runs in it: it shares its thread with the
// wall page, which must hear the waking touch.
// Browser source (ADR-0013).
import { readPluginStatus } from "./screensaver-plugin.ts";
import type { PluginCall, PluginStatus } from "./screensaver-plugin.ts";

/** What the wall page sends: the plugin's text, once and first, and then each call. */
export type FrameMessage = { plugin: string } | PluginCall;

type Sent = { source: unknown; data: unknown };
type PluginWorker = {
  postMessage(message: unknown, transfer?: unknown[]): void;
  terminate(): void;
  onmessage: ((event: Sent) => void) | null;
  onerror: ((event: { preventDefault(): void }) => void) | null;
};
type Styled = { style: { setProperty(name: string, value: string): void } };
type FrameCanvas = Styled & { width: number; height: number; transferControlToOffscreen(): unknown };

/** The parts of the frame's window its script uses. The page passes its own global object. */
export type FrameWindow = {
  parent: { postMessage(status: PluginStatus, origin: string): void };
  location: { origin: string };
  document: { body: Styled; querySelector(selector: string): FrameCanvas | null };
  Worker: new (address: string) => PluginWorker;
  Blob: new (parts: string[], options: { type: string }) => unknown;
  URL: { createObjectURL(blob: unknown): string };
  addEventListener(type: "message", listener: (event: Sent) => void): void;
};

export function startScreensaverFrame(frame: FrameWindow, prelude: string) {
  const { document, parent } = frame;
  const addressOf = (script: string) => frame.URL.createObjectURL(new frame.Blob([script], { type: "text/javascript" }));
  const tell = (status: PluginStatus) => parent.postMessage(status, frame.location.origin);
  const calls: PluginCall[] = [];
  let worker: PluginWorker | undefined;
  let plugin: string | undefined;
  let imports = false;
  /** The worker has a call that it has not answered. It is given one at a time. */
  let busy = false;

  const canvas = document.querySelector("canvas");
  // The page's policy allows no style sheet and no style in its markup.
  for (const [name, value] of [["margin", "0"], ["overflow", "hidden"]]) document.body.style.setProperty(name, value);
  for (const [name, value] of [["display", "block"], ["width", "100vw"], ["height", "100vh"]]) canvas?.style.setProperty(name, value);

  function fail() {
    worker?.terminate();
    worker = undefined;
    tell({ status: "failed" });
  }

  function next() {
    if (busy || !worker) return;
    const call = calls.shift();
    if (!call) return;
    busy = true;
    if (call.call !== "start") return worker.postMessage(call);
    if (!canvas) return;
    const { width, height, pixelRatio } = call.options.size;
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    const drawnOn = canvas.transferControlToOffscreen();
    worker.postMessage({ ...call, canvas: drawnOn, plugin, imports }, [drawnOn]);
  }

  frame.addEventListener("message", ({ source, data }) => {
    if (source !== parent) return;
    const message = data as FrameMessage;
    if (!("plugin" in message)) {
      calls.push(message);
      return next();
    }
    if (plugin !== undefined) return;
    plugin = addressOf(message.plugin);
    // The browser asks the page's thread for each script that is imported, also for one that it then refuses. The word
    // cannot be written in another way, and nothing in the worker makes code of text, so a plugin without it has none.
    imports = /\bimport\b/.test(message.plugin);
    worker = new frame.Worker(addressOf(prelude));
    worker.onmessage = (event) => {
      const status = readPluginStatus(event.data);
      if (!status || !worker) return;
      if (status.status === "failed") return fail();
      if (status.status !== "moved") busy = false;
      tell(status);
      next();
    };
    worker.onerror = (event) => {
      event.preventDefault();
      if (worker) fail();
    };
    next();
  });
}

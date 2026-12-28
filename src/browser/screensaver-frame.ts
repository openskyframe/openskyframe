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

/**
 * Whether the text of a plugin may ask for another script: it has the word `import`, or `from` with a string after it,
 * as `export … from "…"` has, with nothing between the two but white space and comments. Neither word can be written in
 * another way. A comment or a string that reads like that counts too, since the text is not parsed. It is read once,
 * from its end, so that the time grows with the length alone: nobody has checked the text, and the page waits for this.
 */
export function asksForScripts(text: string) {
  if (/\bimport\b/.test(text)) return true;
  // For each place: whether a string is the first thing from there that is neither white space nor a comment.
  const stringNext = new Uint8Array(text.length + 1);
  let lineEnd = text.length;
  let commentEnd = text.length;
  for (let at = text.length - 1; at >= 0; at--) {
    const letter = text[at];
    if (/[\n\r\u2028\u2029]/.test(letter)) lineEnd = at;
    // The nearest end of a comment that begins here: its first two letters are no part of that.
    if (text[at + 2] === "*" && text[at + 3] === "/") commentEnd = at + 4;
    if (letter === '"' || letter === "'") stringNext[at] = 1;
    else if (/\s/.test(letter)) stringNext[at] = stringNext[at + 1];
    else if (letter === "/" && text[at + 1] === "/") stringNext[at] = stringNext[lineEnd];
    else if (letter === "/" && text[at + 1] === "*") stringNext[at] = stringNext[commentEnd];
    else if (letter === "f" && stringNext[at + 4] && text.startsWith("from", at) && !/[\w$]/.test(text[at - 1] ?? "")) return true;
  }
  return false;
}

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
    // The browser asks the page's thread for each script that is asked for, also for one that it then refuses.
    imports = asksForScripts(message.plugin);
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

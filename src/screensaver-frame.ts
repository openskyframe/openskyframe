// The page of the frame that a screensaver plugin runs in, with the policy that confines it, and the trusted prelude
// that its script starts a worker from (ADR-0029). The page is the same for every plugin, whose text the wall page posts
// into it, and the policy is the frame's own: the wall page's allows it to be framed, and holds it to this server.
import { createHash } from "node:crypto";
import { linkBrowserScript } from "./browser-script.ts";

/**
 * Every name that a plugin finds on its worker's global object: the language's own, without what compiles text and what
 * shares memory, and what draws. Whatever a browser has besides, now or later, is taken away.
 */
export const pluginNames = [
  "globalThis", "undefined", "NaN", "Infinity", "isFinite", "isNaN", "parseFloat", "parseInt",
  "decodeURI", "decodeURIComponent", "encodeURI", "encodeURIComponent", "escape", "unescape",
  "Object", "Boolean", "Symbol", "Number", "BigInt", "Math", "Date", "Temporal", "String", "RegExp", "JSON", "Intl",
  "Error", "AggregateError", "EvalError", "RangeError", "ReferenceError", "SuppressedError", "SyntaxError", "TypeError", "URIError",
  "Array", "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array", "BigInt64Array",
  "BigUint64Array", "Float16Array", "Float32Array", "Float64Array", "ArrayBuffer", "DataView",
  "Map", "Set", "WeakMap", "WeakSet", "WeakRef", "FinalizationRegistry", "Iterator", "Promise", "Proxy", "Reflect",
  "DisposableStack", "AsyncDisposableStack",
  "OffscreenCanvas", "OffscreenCanvasRenderingContext2D", "Path2D", "CanvasGradient", "CanvasPattern", "ImageData", "ImageBitmap",
  "createImageBitmap", "TextMetrics", "DOMMatrix", "DOMMatrixReadOnly", "DOMPoint", "DOMPointReadOnly", "DOMRect", "DOMRectReadOnly",
  "FontFace", "fonts", "performance", "structuredClone", "queueMicrotask", "setTimeout", "clearTimeout", "setInterval", "clearInterval",
];

/**
 * The prelude's script, which leaves a plugin the names given and, unless `withholds` is false, no use of them that
 * compiles text or loads from an address. It is one function: what a script declares outside any
 * is on the global object for good, where a plugin would find it.
 */
export function screensaverPrelude(names: readonly string[] = pluginNames, { withholds = true } = {}) {
  return `(() => {\n"use strict";\n${linkBrowserScript("screensaver-prelude.worker.ts")}\nrunScreensaverPlugin(self, ${JSON.stringify(names)}, ${withholds});\n})();\n`;
}

/** The frame's page and its policy, with the prelude given. */
export function screensaverFrame(prelude = screensaverPrelude()) {
  const script = `${linkBrowserScript("screensaver-frame.ts")}\nstartScreensaverFrame(globalThis, ${JSON.stringify(prelude)});\n`;
  const hash = createHash("sha256").update(script).digest("base64");
  return {
    page: `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Screensaver · OpenSkyframe</title>
</head>
<body><canvas></canvas><script>${script}</script></body>
</html>`,
    // A second script and a worker come from blobs alone. A worker started from a blob has this policy too.
    policy: `default-src 'none'; script-src 'sha256-${hash}' blob:; worker-src blob:; sandbox allow-scripts; frame-ancestors 'self'; base-uri 'none'; form-action 'none'`,
  };
}

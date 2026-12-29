// The trusted prelude: the first and only script of the worker that a screensaver plugin runs in. It takes everything
// off the worker but the language and what draws, and only then loads the plugin, as a script of its own, and calls it.
// Nothing else in the worker can send a message, and the prelude sends one for each call and a few more. A browser also
// tells the page's own thread of things that it refuses in a worker, and a loop of those holds up the waking touch, so
// the ways to that which were found are taken away here as well. One is not: a plugin can still hold up the page for
// tens of seconds with promises that it leaves rejected (ADR-0029).
// Browser source (ADR-0013), checked against the worker's types (tsconfig.worker.json). After the plugin is loaded this
// uses no method that the plugin could have replaced on a prototype: such a method would be handed what this holds.
import type { PluginCall, PluginStatus } from "./screensaver-plugin.ts";
import type { PaintedCanvas, RunningScreensaver, Screensaver } from "./screensaver.ts";

type WorkerScope = typeof globalThis & {
  postMessage(status: PluginStatus): void;
  close(): void;
  addEventListener(type: "message" | "error" | "unhandledrejection", listener: (event: MessageEvent) => void): void;
};
/** A call as the frame's script sends it on: the start with the canvas, the address of the plugin's own script, and whether that may ask for another script. */
type FrameCall = Exclude<PluginCall, { call: "start" }> | Extract<PluginCall, { call: "start" }> & { canvas: PaintedCanvas; plugin: string; imports: boolean };

/**
 * Leaves on the worker's global object, and on every prototype of it but the language's own, only the names given.
 * Returns whether that is done: a name that cannot be taken away, or that is there again, is one a plugin could use.
 */
function keepOnly(names: readonly string[], scope: object) {
  const { deleteProperty, getPrototypeOf, ownKeys, has } = Reflect;
  const kept = new Set<string | symbol>(names);
  const holders: object[] = [];
  for (let holder: object | null = scope; holder && holder !== Object.prototype; holder = getPrototypeOf(holder)) holders.push(holder);
  const others = holders.flatMap((holder) => ownKeys(holder).filter((name) => typeof name === "string" && !kept.has(name)).map((name) => ({ holder, name })));
  for (const { holder, name } of others) deleteProperty(holder, name);
  return others.every(({ holder, name }) => !Object.hasOwn(holder, name) && (name in Object.prototype || !has(scope, name)));
}

/** Stands for what is not there for a plugin. */
function refused(): never {
  throw new TypeError("A screensaver plugin does not have this");
}

/**
 * Takes away what compiles text, what loads from an address and what makes a Blob, where it is not a name of the global
 * object but a use or a property of one that a plugin is left. Throws if any of it cannot be.
 */
function withholdTextAndAddresses(scope: WorkerScope) {
  const { apply, getPrototypeOf, construct } = Reflect;
  const { defineProperty, hasOwn } = Object;
  // Each kind of function leads to what makes one from text.
  for (const made of [function () {}, async function () {}, function* () {}, async function* () {}]) {
    defineProperty(getPrototypeOf(made), "constructor", { value: refused, writable: false, configurable: false });
  }
  for (const name of ["setTimeout", "setInterval"] as const) {
    const timer = scope[name];
    const ofFunction = (action: unknown, ...more: unknown[]) => typeof action === "function" ? apply(timer, scope, [action, ...more]) : refused();
    for (let holder: object | null = scope; holder; holder = getPrototypeOf(holder)) {
      if (hasOwn(holder, name)) defineProperty(holder, name, { value: ofFunction });
    }
  }
  const { FontFace, OffscreenCanvas } = scope as unknown as Record<"FontFace" | "OffscreenCanvas", { prototype: object } & (new (...given: unknown[]) => object)>;
  const { isView } = ArrayBuffer;
  const lengthOf = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")?.get as () => number;
  /** A face from the bytes of a font. Anything else would be taken for the text of an address, also an object that writes itself as one. */
  const FaceOfBytes = function (family: unknown, bytes: unknown, descriptors?: object) {
    // Throws for what is no buffer.
    if (!isView(bytes)) apply(lengthOf, bytes, []);
    return construct(FontFace, [family, bytes, descriptors]);
  };
  defineProperty(FaceOfBytes, "prototype", { value: FontFace.prototype, writable: false });
  defineProperty(FontFace.prototype, "constructor", { value: FaceOfBytes, writable: false, configurable: false });
  defineProperty(scope, "FontFace", { value: FaceOfBytes });
  // Each gives a Blob, whose `constructor` makes others. Not every browser has both.
  for (const name of ["convertToBlob", "toBlob"]) if (!Reflect.deleteProperty(OffscreenCanvas.prototype, name)) refused();
}

/**
 * Runs the plugin whose start is the first message, with only the names given left to it. `withholds` is false only in a
 * test that shows what the policy does by itself.
 */
export function runScreensaverPlugin(scope: WorkerScope, names: readonly string[], withholds: boolean) {
  const send = scope.postMessage.bind(scope);
  const end = scope.close.bind(scope);
  const { apply } = Reflect;
  const { preventDefault } = Event.prototype;
  let running: RunningScreensaver | undefined;
  let over = false;
  let moved = false;

  /** The first error ends the run. Whatever the plugin still does, nothing more is said. */
  function fail() {
    if (over) return;
    over = true;
    send({ status: "failed" });
    end();
  }

  function start({ plugin, imports, canvas, options }: Extract<FrameCall, { call: "start" }>) {
    if (imports && withholds) return fail();
    const loaded = import(plugin) as Promise<Partial<Screensaver>>;
    // Said before the plugin's first line runs.
    loaded.then((module) => {
      if (over) return;
      try {
        if (typeof module.start !== "function") return fail();
        const begun = module.start({
          canvas, size: options.size, data: options.data, now: options.now, theme: options.theme, notice: options.notice, replaces: options.replaces,
          moved() {
            if (over || moved) return;
            moved = true;
            send({ status: "moved" });
          },
        });
        const has = (call: keyof RunningScreensaver) => typeof begun[call] === "function";
        if (!has("frame") || !has("stop")) return fail();
        const takes = { update: has("update"), clock: has("clock"), resize: has("resize"), theme: has("theme") };
        if (over) return;
        running = begun;
        send({ status: "started", takes });
      } catch {
        fail();
      }
    }, fail);
  }

  scope.addEventListener("message", ({ data }) => {
    if (over) return;
    const asked = data as FrameCall;
    if (asked.call === "start") return start(asked);
    try {
      switch (asked.call) {
        case "frame": running?.frame(asked.time); break;
        case "update": running?.update?.(asked.data); break;
        case "clock": running?.clock?.(asked.now); break;
        case "resize": running?.resize?.(asked.size, asked.place); break;
        case "theme": running?.theme?.(asked.theme); break;
        case "stop": running?.stop();
      }
    } catch {
      return fail();
    }
    if (over) return;
    if (asked.call === "stop") over = true;
    send({ status: "done" });
    if (over) end();
  });
  // An error outside a call, as in a timer or in a promise that nothing waits for. The browser is not to tell the page
  // of each of them as well.
  for (const type of ["error", "unhandledrejection"] as const) {
    scope.addEventListener(type, (event) => {
      apply(preventDefault, event, []);
      fail();
    });
  }

  if (withholds) withholdTextAndAddresses(scope);
  if (!keepOnly(names, scope)) fail();
}

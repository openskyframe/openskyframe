// The trusted prelude: the first and only script of the worker that a screensaver plugin runs in. It takes everything
// off the worker but the language and what draws, and only then loads the plugin, as a script of its own, and calls it.
// Nothing else in the worker can send a message, and the prelude sends one for each call and a few more, so a plugin
// can neither reach anything nor flood the page.
// Browser source (ADR-0013), checked against the worker's types (tsconfig.worker.json). After the plugin is loaded this
// uses no method that the plugin could have replaced on a prototype: such a method would be handed what this holds.
import type { PluginCall, PluginStatus } from "./screensaver-plugin.ts";
import type { PaintedCanvas, RunningScreensaver, Screensaver } from "./screensaver.ts";

type WorkerScope = typeof globalThis & {
  postMessage(status: PluginStatus): void;
  close(): void;
  addEventListener(type: "message" | "error", listener: (event: MessageEvent) => void): void;
};
/** A call as the frame's script sends it on: the start with the canvas and the address of the plugin's own script. */
type FrameCall = Exclude<PluginCall, { call: "start" }> | Extract<PluginCall, { call: "start" }> & { canvas: PaintedCanvas; plugin: string };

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

/** Runs the plugin whose start is the first message, with only the names given left to it. */
export function runScreensaverPlugin(scope: WorkerScope, names: readonly string[]) {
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

  function start({ plugin, canvas, options }: Extract<FrameCall, { call: "start" }>) {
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
  // An error outside a call, as in a timer. The browser is not to tell the frame of each of them as well.
  scope.addEventListener("error", (event) => {
    apply(preventDefault, event, []);
    fail();
  });

  if (!keepOnly(names, scope)) fail();
}

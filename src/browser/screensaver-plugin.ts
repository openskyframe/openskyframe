// What the wall page, the frame that a screensaver plugin runs in (screensaver-frame.ts) and the prelude in that frame's
// worker (screensaver-prelude.worker.ts) say to each other: each call of the plugin on its way in, and a few plain
// statuses on their way out. It goes in as the contract has it (screensaver.ts).
// Browser source (ADR-0013). Linked into all three.
import type { CalendarData, CalendarPlace, RunningScreensaver, ScreensaverNow, ScreensaverStart, ScreensaverTheme, ScreenSize } from "./screensaver.ts";

/** One call of the plugin. The frame brings the canvas, and the prelude `moved`. */
export type PluginCall =
  | { call: "start"; options: Omit<ScreensaverStart, "canvas" | "moved"> }
  | { call: "frame"; time: number }
  | { call: "update"; data: CalendarData }
  | { call: "clock"; now: ScreensaverNow }
  | { call: "resize"; size: ScreenSize; place: CalendarPlace }
  | { call: "theme"; theme: ScreensaverTheme }
  | { call: "stop" };

/** Which of the calls that a screensaver may leave out this one has. */
export type PluginTakes = Record<Exclude<keyof RunningScreensaver, "frame" | "stop">, boolean>;

/** `started` answers the start, and `done` each other call once it has returned. After `failed` nothing more comes. */
export type PluginStatus = { status: "started"; takes: PluginTakes } | { status: "done" | "moved" | "failed" };

const optionalCalls = ["update", "clock", "resize", "theme"] as const;

/** What was sent, if it is a status of exactly its own shape. */
export function readPluginStatus(sent: unknown): PluginStatus | undefined {
  if (typeof sent !== "object" || sent === null) return undefined;
  const { status, takes } = sent as { status?: unknown; takes?: unknown };
  const parts = Object.keys(sent).length;
  if (status === "done" || status === "moved" || status === "failed") return parts === 1 ? { status } : undefined;
  if (status !== "started" || parts !== 2 || typeof takes !== "object" || takes === null) return undefined;
  if (Object.keys(takes).length !== optionalCalls.length) return undefined;
  const { update, clock, resize, theme } = takes as Record<string, unknown>;
  if (typeof update !== "boolean" || typeof clock !== "boolean" || typeof resize !== "boolean" || typeof theme !== "boolean") return undefined;
  return { status, takes: { update, clock, resize, theme } };
}

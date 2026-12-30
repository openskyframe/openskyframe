// The sign of life by which the packaged client tells a page that runs from a Firefox that hangs (#512, ADR-0017): each
// minute the page says that it is alive, and as it leaves, that it does, since what comes may be a page that says
// nothing, as the browser's own error page. The client ends a Firefox only for silence that no such word came before
// (src/client/firefox-watch.ts). The disconnected calendar page says this too, and nothing else: it is no heartbeat
// (kiosk-link.ts), which would have the session's backstop leave the night hours to a page that cannot follow them.
// Browser source (ADR-0013).
import type { KioskMessage } from "./kiosk-link.ts";
import type { WallClock } from "./wall-connection.ts";

const aliveEvery = 60_000;

export type SignsOfLife = {
  clock: Pick<WallClock, "wait">;
  /** Sends a message to the client. May as well fail or never end. */
  post(message: KioskMessage): Promise<unknown>;
  /** Calls the listener as the page leaves for another, before it is gone. */
  whenLeaving(listener: () => void): void;
};

/** Starts saying it, for a page that the packaged client opened. */
export function giveSignsOfLife({ clock, post, whenLeaving }: SignsOfLife) {
  async function say(message: KioskMessage) {
    try { await post(message); } catch { /* The next minute's says it again. */ }
  }
  function alive() {
    clock.wait(aliveEvery, alive);
    void say({ kind: "alive" });
  }
  alive();
  whenLeaving(() => { void say({ kind: "leaving" }); });
}

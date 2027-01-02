// What the kiosk session's CI checks say about it when they fail (#421): the windows labwc lists, which of them is
// active or minimized, the on-screen keyboard's state and Firefox's processes. Two CI jobs had
// Firefox running with no window listed by labwc. Two more failed as a keyboard that did not come up, with the page
// loaded, and are read as the same: with remote debugging, document.hasFocus() is true without a window, so a check that
// reads the page alone cannot tell the two apart. Never used on a household's machine.
import type { KioskProgram } from "./kiosk-session.ts";

/** Why a program run in the session failed, in one line. */
function failure(error: unknown) {
  const { stderr, message } = (error ?? {}) as { stderr?: unknown; message?: unknown };
  return (String(stderr ?? "").trim() || String(message ?? error)).split("\n")[0]!.slice(0, 200);
}

/** The windows labwc lists, a minimized one too, or why they could not be listed. */
export async function kioskWindowList(run: KioskProgram): Promise<{ windows: string[]; failed?: string }> {
  try {
    return { windows: String(await run(["wlrctl", "toplevel", "list"])).split("\n").filter(Boolean) };
  } catch (error) {
    return { windows: [], failed: failure(error) };
  }
}

/** Whether squeekboard runs, and whether it says it shows its keyboard, which it answers on the session's bus. */
export async function keyboardState(run: KioskProgram) {
  if (!await run(["pgrep", "--exact", "squeekboard"]).then(() => true, () => false)) return "squeekboard does not run";
  const visible = await run(["busctl", "--user", "get-property", "sm.puri.OSK0", "/sm/puri/OSK0", "sm.puri.OSK0", "Visible"])
    .then((said) => String(said).trim(), (error) => `not known (${failure(error)})`);
  if (visible === "b true") return "squeekboard runs and says its keyboard is shown";
  if (visible === "b false") return "squeekboard runs and says its keyboard is hidden";
  return `squeekboard runs; whether its keyboard is shown is ${visible}`;
}

/** The session's windows, the active one and the keyboard's state, for a failure message. */
export async function describedSession(run: KioskProgram) {
  const { windows, failed } = await kioskWindowList(run);
  const described = await Promise.all(windows.map(async (window) => {
    const title = `title:${window.slice(window.indexOf(": ") + 2)}`;
    const is = (state: string) => run(["wlrctl", "toplevel", "find", title, `state:${state}`]).then(() => true, () => false);
    return `${window} (${await is("active") ? "active" : "not active"}${await is("minimized") ? ", minimized" : ""})`;
  }));
  const listed = failed ? `labwc's windows could not be listed (${failed})`
    : windows.length === 0 ? "labwc lists no window" : `labwc lists ${windows.length} window(s): ${described.join("; ")}`;
  return `${listed}; ${await keyboardState(run)}`;
}

/** Rejects when labwc lists no window: the client runs without one, whatever its page says of itself. */
export async function assertWindow(run: KioskProgram, during: string) {
  const { windows, failed } = await kioskWindowList(run);
  if (failed) throw new Error(`labwc's windows could not be listed ${during} (${failed})`);
  if (windows.length === 0) throw new Error(`the wall display has no window ${during}: Firefox shows its page to nobody, as labwc lists no window (#421), so this is not the on-screen keyboard's doing`);
}

/**
 * Waits until labwc lists a window of the kiosk session, and resolves with what it lists. `late.tell` is called once
 * when none is listed after `late.after` seconds, and again when the wait fails: the session ends a client without a
 * window after 60 seconds, and what that client showed of the cause, which is not known (#421), ends with it.
 */
export async function windowListed(run: KioskProgram, seconds: number, pause: () => Promise<void>,
  late?: { after: number; tell: () => Promise<void> }, now: () => number = Date.now) {
  const from = now();
  for (let told = false; ; await pause()) {
    const { windows, failed } = await kioskWindowList(run);
    if (windows.length > 0) return windows;
    const failing = now() >= from + seconds * 1_000;
    if (late && (failing || (!told && now() >= from + late.after * 1_000))) {
      told = true;
      await late.tell();
    }
    if (failing) {
      throw new Error(`the wall display had no window for ${seconds} seconds: ${failed ? `labwc's windows could not be listed (${failed})` : "labwc lists none"}`);
    }
  }
}

/**
 * The script that prints what the kiosk session's processes show, each reading bounded: the Wayland sockets of the kiosk
 * account, labwc and each Firefox that is not a content process with its state, kernel wait and seconds running, and
 * the newest Firefox's Wayland display and child processes; and the window state Firefox last saved, as a start from a
 * saved maximized window is the suspect for a window that is never shown (#421). Firefox is told by its command name: its crash helper's
 * command line names firefox-esr too, and once had its own children, none, reported as Firefox's (#421).
 */
export function sessionProcessesScript(account: string) {
  return [
    `uid=$(id -u ${account})`,
    `echo "Wayland sockets: $(timeout -s KILL 5 ls -l /run/user/$uid/wayland-* 2>&1 | tr -s ' ' | tr '\\n' ';')"`,
    `timeout -s KILL 5 ps -u ${account} -o pid,stat,wchan:32,etimes,args --sort=start_time 2>&1`
      + ` | awk 'NR == 1 || (/labwc|firefox-esr/ && !/-contentproc/)' | cut -c1-200`,
    `newest=$(timeout -s KILL 5 ps -u ${account} -o pid=,comm=,args= --sort=start_time | awk '$2 == "firefox-esr" && !/-contentproc/ { pid = $1 } END { print pid }')`,
    `if [ -n "$newest" ]; then`
      + ` children=$(timeout -s KILL 5 ps --ppid "$newest" -o comm=);`
      + ` echo "newest firefox-esr, $newest: $(timeout -s KILL 5 tr '\\0' '\\n' 2>&1 < /proc/$newest/environ | grep '^WAYLAND_DISPLAY=' || echo 'no WAYLAND_DISPLAY'),`
      + ` $(printf '%s' "$children" | grep -c '') child process(es)$(printf '%s' "$children" | sed 's/^/, /' | tr -d '\\n')";`
      + ` else echo "no firefox-esr runs"; fi`,
    `saved=$(getent passwd ${account} | cut -d: -f6)/.local/share/openskyframe-client/profile/xulstore.json`,
    `echo "window state saved by Firefox: $(timeout -s KILL 5 head -c 1000 "$saved" 2>/dev/null | tr -d '\\n' | grep . || echo none)"`,
  ].join("\n");
}

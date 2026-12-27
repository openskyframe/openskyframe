# Kiosk idle-settings spike: how the kiosk session learns a display's idle settings (#374)

Spike for spec #358 (the screensaver). Today nothing connects the server's settings to the kiosk session. This document compares four ways to make that link, records what CI's kiosk session showed, and recommends one for the owner to accept or change. Nothing from the spike is product code. The CI evidence is on the unmerged branch `spike-374-kiosk-idle`.

Checked on 2026-12-25. The versions are the ones CI installed in Debian 13 that day: Firefox ESR 153.9.0esr, labwc 0.8.3, squeekboard 1.43.1, swayidle 1.8.0, wlopm 0.1.0, wlrctl 0.2.2. Both AMD64 and ARM64 ran.

## The answer in brief

- **Recommended: the client's own page server on the loopback address, with the page as the only clock.** The wall page already keeps the idle timer (ADR-0025). The client's page server on `127.0.0.1:47380` already runs for exactly as long as the kiosk's Firefox does. The page posts the display's idle settings to it, plus "dark now" and "awake now" and a heartbeat once a minute. The session powers the screen when it is told to, and remembers the last settings in `~/.config/openskyframe-client`. Its own timer, swayidle, runs only as a backstop while the page is silent. The display pairing credential stays in the browser's profile.
- **Who decides that it is time:** the page, whenever it is alive. The session decides only while the page has not sent a heartbeat for two minutes: Firefox hung, a page with no idle module, or the server lost before the page started.
- **Is the page told it is hidden?** Yes. In Firefox ESR 153 under labwc, minimizing the window makes `document.visibilityState` `hidden`, and showing it again makes it `visible`. So does powering the output down with the window still shown. #237's wake therefore leaves the page **awake**, not still black. The page is shown again 1 second after the last input, and the idle module treats `shown` as a touch.
- **The morning, with no touch:** the page's timers keep running while it is hidden, throttled to once a second. When night hours end, the page tells the session "awake now". The session powers the display up and shows the window with no input, and the page becomes visible.
- **The on-screen keyboard goes away** within 0.3 s when the focused field gives up focus, as the screensaver's `releaseField` makes it do. It comes back within 0.3 s when focus is given back on wake. Details are in [The on-screen keyboard](#the-on-screen-keyboard-for-362-and-353).
- **swayidle cannot be the clock by itself.** After the display is powered up without input, swayidle's timeout does not fire again until input comes. A screen woken at the end of night hours would then never go dark again that day.

## The CI evidence

The workflow is `.github/workflows/spike-374-probe.yml` on `spike-374-kiosk-idle`. The scripts are in `spike-374/` on that branch. `probe-in-systemd.sh` boots the packaged client's kiosk session the way the `kiosk-autostart` job does: Debian 13 with systemd, kiosk autostart on, labwc on a headless output, the idle time 0. Then `probe.ts` drives the kiosk's own Firefox over WebDriver BiDi and the session with `wlrctl`, `wlopm` and `swayidle`.

The server ran at the runner's **private** address (10.1.0.x), not at the loopback address. That way, a request from the wall page to the client's page server goes from the private address space to the local one, as it would on a household's LAN.

The probes ran in run 51835786242, commit `01365fe`, and passed on AMD64 and ARM64 with the same results. Commit `ac0e166`, which repeats probe A under the wall pages' own policy and adds a wake-lock probe, was not pushed: the push failed on a connection error. That branch's name is not one that may retry a push, so it was left as it is. See [Not yet tried](#not-yet-tried).

| Probe | What was done | What both architectures showed |
|---|---|---|
| A. Loopback | A page of the server, and a `data:` page, posted to `http://127.0.0.1:47380/spike-374/idle`. The spike's client page server answers only the saved server's origin, with CORS. | From the server's page: refused before any request was sent. That page was served with `default-src 'none'`, so `connect-src` blocked it, which says nothing about Firefox's own rules. From the `data:` page: **the request reached the client's page server**, `Origin: null`, which refused it with 403. So Firefox ESR 153 applies no local-network block to a page reaching `http://127.0.0.1`, and asks nothing. A `data:` page is not HTTPS, so mixed content was not tested here. |
| B. Window title | The page set `document.title`, and `wlrctl toplevel list` read it back. | labwc listed `firefox-esr: osf-idle 10 360 22:00-06:30 — Mozilla Firefox` within 1 s. |
| C. Visibility | `wlrctl toplevel minimize`, `wlopm --off`, `wlopm --on`, `display-power show`, and power off/on with the window shown. A recorder in the page logged events and counted timer ticks. | Minimized: `hidden`. Minimized and powered down for 20 s: still `hidden`, and a 250 ms interval ran 20 times, once a second. Powered up but still minimized: `hidden`. `display-power show` with no input: `visible`. Powered down with the window shown: `hidden`, then `visible` when powered up. On minimize, the page also got a `blur`, a brief `visible`/`focus` 0.1–0.2 s later, and `hidden` again at 3 s. `document.hasFocus()` stayed `true` throughout. |
| D. On-screen keyboard | A text field was focused, blurred, focused again, minimized with focus, shown again, then removed. | Focused: squeekboard came up and the page shrank from 720 to 360 px in 0.3 s. `blur()`: the keyboard went away and the page was 720 px again in 0.3 s. Focused again: up in 0.3 s. Minimized: the keyboard went away. Shown again: it came back by itself in 0.3 s, with the field still focused. |
| E. swayidle | `swayidle -w timeout 4 … resume …`. After it fired, `wlopm --on` and `display-power show` ran with no input, then 12 s passed, then a pointer move. | `idled` once, and nothing more for 12 s after the power-up without input. After the pointer move: `resumed`, then `idled` again 4 s later. A screen wake lock asked for by the page was granted. Whether it holds off swayidle was not measured (commit `ac0e166`). |

## The four candidates

### 1. The client's own page server on the loopback address: recommended

The launcher's page server (`src/client/setup-screen.ts`) already listens on `127.0.0.1:47380` for as long as the kiosk's Firefox runs (`src/client/launcher.ts` closes it only after Firefox exits). It already refuses any `Host` other than its own, which protects it from DNS rebinding.

**Tried:** probe A, in part. Firefox ESR 153 let a page reach the loopback server with no local-network block and no prompt, and the server refused the request on its `Origin` check. Mixed content should not block it either: a loopback origin such as `http://127.0.0.1` is "potentially trustworthy" ([W3C Secure Contexts, "Is origin potentially trustworthy?"](https://www.w3.org/TR/secure-contexts/#is-origin-trustworthy)), and Mixed Content blocks only requests that are not. Still untried: the wall page itself, at a private address and with `connect-src` naming the loopback origin (commit `ac0e166`, not pushed), which would confirm both.

**What it needs:**
- **From the wall page's policy:** `connect-src 'self' http://127.0.0.1:47380` on the wall pages, and on the disconnected calendar page that the service worker serves (`src/wall-snapshot-worker.ts`). The port is fixed. A client run with `OPENSKYFRAME_CLIENT_PORT` set would not be reached, so that override becomes test-only.
- **From the page:** a way to know it runs in the packaged client. The start page's handover (`wallHandoverUrl`) can carry a marker in the fragment, as `#connect=` does already, and the page keeps it in its storage. An ordinary browser never sees the marker, never sends anything, and its dark stays a black page.
- **From the package:**
  - A route on the page server that takes a small JSON body. It answers only `Origin` equal to the saved server's origin, with CORS for that origin alone.
  - It saves the settings to `~/.config/openskyframe-client` and runs `display-power off`, `on` and `show`.
  - It keeps the time of the last heartbeat.
  - `kiosk-idle` changes from one fixed timeout to the backstop below.
  - The setup screen's idle field goes away, as the spec says.
- **From the server:** the idle settings in the snapshot reply, as the appearance travels (ADR-0021), and the policy change above. There is no new credential and no new route.

**Security:** the endpoint can do two things, power the screen and replace the remembered settings. A page of another site is refused on `Origin` (shown in probe A). A program on the machine could post to it, as it could run `wlopm` itself. The display pairing credential never leaves the browser's profile.

### 2. A signal in the window that labwc lists (the title)

**Tried:** probe B. It works: labwc lists the page's title through wlr-foreign-toplevel, and `wlrctl` reads it.

**What it needs:** nothing from the policy or the server. The package needs a watcher that polls `wlrctl toplevel list`. wlrctl 0.2.2 has no way to watch for a change of title, and `kiosk-window` already explains why the session's helpers must not use wlrctl's waits.

**Why it is not recommended:**
- It is one way only. The session cannot answer, so the page never learns that the screen really went dark.
- The title is the window's accessible name, and a screen reader announces it (story 16).
- It carries only the active tab's title, and every value has to be squeezed into a short string.
- Polling the title every few seconds costs more than one request a minute.

It stays the fallback if the wall page's policy may not name the loopback origin.

### 3. A small browser extension the package installs

**Ruled out without trying.** Reaching the session from an extension takes native messaging: a host manifest under `/usr/lib/mozilla/native-messaging-hosts/` and a host program. On top of that, the extension has to be installed system-wide for Debian's `firefox-esr` and be either signed or loaded with signature checks off. That is three new parts against one route in a server that already exists. The Firefox suite would not run the extension, so it would prove nothing about it. The extension would also have to follow every ESR's WebExtension changes. The only gain over candidate 1 is that the wall pages' policy needs no `connect-src` entry, and candidate 2 offers that gain more cheaply.

### 4. A credential of the client's own

**Ruled out without trying.** It needs the most server work:
- a second kind of credential for a wall display, and a way to issue it, either another approval or one derived from the display pairing;
- revoking both together, or one stays live after the other;
- a second implementation of the timing function in Node, with the server-clock offset and the household timezone, so that two clocks decide.

The one thing it adds is that it works with no page running. Candidate 1's backstop covers that case with the remembered settings.

## Who decides, and what happens when the two disagree

**The page decides.** It already counts the idle time across reloads, takes the waking touch, and tells time by the server's clock in the household timezone (spec #358: night hours "follow the server's clock as the clock widget does"). The session has only the machine's clock and the compositor's input. If both decided, the spec's story 37 ("no idle time of its own to disagree with") would be broken from the start.

**The session decides only while the page is silent.** If no heartbeat has come for 2 minutes, the session falls back to its own swayidle timeout. That timeout is the remembered dark time plus a margin of 2 minutes, so in normal running it always fires after the page's own decision. After every power-up that came with no input, the session restarts swayidle, because of probe E.

**Today, with the page and swayidle both at 360 minutes** (#364 fixes 6 hours in the page, and `kiosk-idle` reads the same 360), the two disagree by a few seconds. The page counts from the last input that reached the page. swayidle counts from the last input the compositor saw. A tap on squeekboard's keys counts only for swayidle. The page's "shown" counts only for the page. The page also reads the wall clock, while swayidle's timers are monotonic. Each order has been worked through, using what probe C showed:

| What happens first | Then | A touch afterwards |
|---|---|---|
| The page goes dark (a black page); seconds later swayidle runs `display-power off` | The window is minimized and the page is `hidden` | The touch-down powers the screen up with the window still minimized. 1 s after the lift the window is shown, the page is `visible`, and #364's rule ("hidden while dark and shown again is awake") puts it back on the calendar. The calendar shows, and nothing is pressed. |
| swayidle runs `display-power off` first | The page is `hidden` before its own dark time. A hidden page starts nothing (`idle-timing.ts`) and stops a running screensaver | The same as above: the calendar shows, and nothing is pressed. |
| The page goes dark, and a touch comes before swayidle acts | The dark layer takes the touch (#364), and swayidle's idle time starts again | The calendar shows at once, and nothing is pressed. |

So a gap of a few seconds is harmless in either order. The only cost is a black but powered screen for those seconds. With the recommendation in place, the order is always the first row, and the session's off follows the page's "dark now" in well under a second.

## The rest of the questions

**The end of night hours, without a touch.** The page's timers run while it is hidden (probe C: once a second). At the end of night hours, the page posts "awake now" and starts its idle times from that moment (spec #358). The session runs `display-power on` and then `display-power show`. Probe C showed that this pair, with no input, makes the page visible. The session then restarts swayidle, because a power-up without input does not re-arm it (probe E). In the backstop, the session does the same at the end of the remembered night hours, by the machine's clock.

**Before the first settings arrive.** The page runs the defaults it already has (10 minutes to the screensaver, 360 to dark, no night hours). It posts them with its first heartbeat. Until then the session's backstop uses the remembered settings, or, on a new machine, the package's default of 360 minutes plus the margin.

**With the server lost at boot.** The disconnected calendar page has no idle module (ADR-0025), so it sends no heartbeat. After 2 minutes the session falls back to the remembered settings: dark after the remembered time since the last input, and night hours by the machine's clock. That meets story 36 ("keep its last settings, so that it still goes dark at night") without changing the disconnected page. If the disconnected page later gets the idle module, it posts like the live page, and the worker's policy then needs the same `connect-src` entry.

**After the pairing is revoked.** The page learns it from the server's refusal and shows the pairing page. Just before that, it posts that it has no settings. The session then forgets the remembered settings and goes back to the package's default, because a revoked display no longer has the household's night hours. If the display is revoked while it is offline, the remembered settings stay until it next reaches the server.

## The on-screen keyboard: for #362 and #353

This was measured in CI's kiosk session (probe D), on the headless 1280 × 720 output, with the focus moved by script and the session driven through wlrctl. The headless output has no touchscreen.

1. **A field that gives up focus takes the keyboard away.** After `field.blur()`, which is what `releaseField` in `idle-display-browser.ts` does, squeekboard went away in 0.3 s. The page then grew back to the full height, with a `resize` event. **For #362:** when the screensaver starts over a form, expect one `resize` (from the keyboard height to the full height) about 0.3 s after the picture starts. Either start drawing after it, or let the picture take the new size (the idle module already listens for `resized`).
2. **Giving focus back brings the keyboard back.** After `focus({ preventScroll: true })`, which is what the wake does, squeekboard came up again in 0.3 s and the page shrank with a `resize`. **For #353:** a glass panel open over the calendar is laid out again right after the wake, and the field focused in it must still be in sight above the keyboard after that resize.
3. **Minimizing the window takes the keyboard away, and showing it brings it back by itself.** During #237's blank, the keyboard goes away with the window even if no field was blurred. When the window is shown again, it comes back if a field still has focus. With `releaseField` the field has already given focus up, so the keyboard comes back only when the idle module gives focus back.
4. **On 1280 × 720 the keyboard takes half the screen** (720 → 360 px). The 1920 × 1080 figures are in the kiosk check (`test/client-package/kiosk-session.ts`).
5. **`document.hasFocus()` stays `true` while the window is minimized.** The page cannot use it to tell that it has been put away. `visibilitychange` and the window's `blur` are what it gets.

## What #237's code loses and gains

- **Loses:**
  - the setup screen's idle field and `src/client/display-blanking.ts`'s reading of `idleMinutes` (the spec removes the field);
  - `kiosk-idle`'s one fixed timeout as the clock.
- **Keeps:**
  - `display-power off`, `on` and `show`;
  - the window minimized before power-down, so that the waking touch reaches no page;
  - the window shown again only after 1 s with no input.

  Probe C shows that this order gives the page `hidden` and then `visible`, so the page wakes on its own.
- **Gains:**
  - night hours, and the morning without a touch;
  - settings from the server, remembered offline;
  - one clock instead of two;
  - a backstop that restarts swayidle after a power-up with no input, which fixes the gap probe E found. Today, a display woken by anything other than input would never blank again.

## Not yet tried

These can be answered in CI, with no hardware. Pushing `ac0e166` on `spike-374-kiosk-idle` runs both:

- the wall page itself (private address, `connect-src` naming `http://127.0.0.1:47380`) posting to the loopback route, both a simple request and one with a preflight;
- whether a page's screen wake lock holds off swayidle through labwc's idle inhibition, and whether swayidle fires once the lock is released.

## Questions only the reference hardware can answer

Hand these to the hardware sessions (#238 for AMD64, #239 for the ARM64 board):

1. **Real power-down.** Does `wlopm --off` on the DRM output make the panel's backlight go dark, and does the page get `hidden` as it does on the headless output? How long does the panel take to light up after `wlopm --on`? Does an HDMI panel show a "no signal" message or switch input when it is powered down?
2. **A real touch on a powered-down panel.** Does the waking touch reach swayidle's resume? Do touches made while the panel lights up still reach no page with the window shown 1 s after the lift? (The re-test of 10 touches from #237 applies, from both the dark page and a powered-down panel.)
3. **squeekboard under a real finger.** Does it go away on blur and come back on focus as it does in CI? How high is it at 1920 × 1080? Does a tap on its keys keep swayidle awake while the page's idle time goes on, which is the source of disagreement in the second table row?
4. **A whole night with the page hidden.** Over 8 hours or more, do Firefox ESR's throttling of hidden pages and its unloading of tabs on low memory, with the reference machine's memory, still let the page post "awake now" at the end of night hours within a minute?
5. **The machine's clock at boot with the server lost.** The backstop applies night hours by the machine's clock. Does the ARM64 board have a real-time clock, or does it boot with the wrong time until it reaches a time server?
6. **Heat and power while dark,** with the page hidden and its timer running once a second, against Firefox closed. This is part of the spec's whole-night measurements.

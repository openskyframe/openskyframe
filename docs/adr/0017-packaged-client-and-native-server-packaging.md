# The packaged client runs Debian's Firefox ESR under labwc, and the native server is a `.deb` with the pinned Node

The **Packaged client** is a `.deb` that launches the distribution's Firefox ESR with `--kiosk` in labwc, a single-application Wayland compositor, with an input-method on-screen keyboard. In the kiosk session the window covers the screen as a maximized window with no decorations, not as a full-screen one: labwc hides the layer the keyboard is drawn on behind a full-screen window, while it shrinks a maximized window to the space the keyboard leaves (#90). It has three parts: a launcher that creates the client's own Firefox profile with the household's certificate authority imported into it and persistent storage; the local client setup screen; and a kiosk session, run by **Kiosk autostart**, that runs labwc with a one-window configuration and an input-method keyboard (wvkbd or squeekboard) and restarts Firefox if it exits. The project builds and ships no browser engine.

The native server of the container-free **Installation path** is one `.deb` per architecture, built from the **Release tree**. It holds the application source, the exact pinned Node 24 runtime (checksum-verified, without npm) and a systemd unit that runs the server as an unprivileged account, confined to the **Data directory**, at boot and again after a failure. Removing the package keeps the data directory, and purging deletes it.

The owner has chosen Debian 13 as the supported Linux release on both architectures (#240). The choice stays provisional until the ARM64 hardware checks (#239) pass, and is settled on the **Reference hardware**, as ADR-0011, as amended, says.

## Context

Spec #90 (gate O-15b) left the packaging of the client and the native server to a spike, #225. The spike's comparison, CI evidence and recommendation are in [`docs/research/packaging-spike-225.md`](../research/packaging-spike-225.md), merged by PR #289. Its CI workflows stay on the unmerged branch `spike-225-packaging`.

In CI, on AMD64 and ARM64, each client option opened the wall page of a test server over HTTPS with a private certificate authority, was paired, and showed the **Disconnected calendar snapshot** after the server was stopped and the client restarted (run 48251298755). Each server option was installed, started by the service manager as its own account, and answered over verified HTTPS, again after a reboot and after a SIGKILL (run 48249821468). The `.deb` passed in Debian 13 and in Ubuntu 26.04.

The spike changed one assumption of the spec. Cage, the compositor the spec named, passed the CI check, but it has no input-method-v2, text-input-v3 or output-power-management protocol, so it can neither give the on-screen keyboard of story 43 nor power the display down. labwc has these protocols, and Debian 13 packages labwc 0.8.3.

## Considered Options

- **WebKitGTK system web view (the engine Tauri uses).** Passed the same CI check, uses less memory, and is security-supported in Debian 13. It trusts the household's authority only through the machine's whole trust store, and the Firefox suite proves nothing about it. Kept as the fallback.
- **Electron (embedded Chromium, standing for CEF as well).** Passed CI, but the project would ship and patch a 275 MiB engine on Electron's eight-week cadence, and its sandbox needs an AppArmor profile on Ubuntu.
- **Cog on WPE WebKit.** Rejected: Debian 13's WPE 2.48.3 rejects the wall stylesheet's unprefixed `backdrop-filter`, and Debian does not security-support it.
- **Firefox in Cage.** Rejected for the reasons above.
- **An archive with an install script.** Passed CI, but it re-implements what dpkg and apt do and needs an uninstall of its own.
- **A snap.** Passed CI, but snapd's own refreshes and reverts would compete with the **Update command**, and its daemon runs as root.
- **Flatpak.** Cannot run a system service.
- **The distribution's Node.** Debian 13 has Node 20 and Ubuntu 26.04 has Node 22; neither runs the server.

## Consequences

- The client costs memory: about 1.25 GiB of summed resident memory in CI, the most of the four client options. #238 records the reference machine's memory and #239 measures the ARM64 board.
- The project no longer controls the engine version. Debian moves stable to each new Firefox ESR line about once a year, and the **Install check** run against the client's own launcher is what catches a break.
- The Firefox suite keeps proving the engine family the household runs.
- Each Node 24 security release means a rebuild of the server package. The previous package is kept in a root-only cache until an update completes, so a **Rollback** can install it again.
- On Ubuntu 26.04 the distribution's Firefox is a snap. That is the main reason Debian 13 stays provisional.
- The kiosk's window is maximized rather than full-screen, so that labwc keeps showing its top layer, where squeekboard draws the on-screen keyboard (#90). Firefox ends the maximized state of a window it sizes itself on a screen of 1280 × 1040 or more, so a window keeper in the session maximizes each new window again in the seconds after it is shown. Firefox is still started with `--kiosk`, and keeps its toolbars hidden only through its own full screen inside the window (`full-screen-api.ignore-widgets`), which is Firefox's behaviour rather than a documented setting. The kiosk check's shortcut part, which types Ctrl+N, Ctrl+Shift+P, Ctrl+T, Ctrl+L, Alt+D and F6 in the session and finds nothing opened, is what catches a Firefox release that breaks this. A page that asks for full screen fills only the window.
- labwc's window rule takes full screen back from the Firefox window as it is first shown, because Firefox with `--kiosk` asks for full screen before then. A Firefox window that had not asked would be made full-screen by the same rule, which hides the on-screen keyboard again but opens no toolbar.
- Firefox has run in the kiosk session with no window listed by labwc, in 2 of 293 CI jobs, for a reason not known (#421). In 2 more, the page was loaded and the on-screen keyboard did not come up, which is read as the same failure, though no list of the windows was kept. So the session's client loop (`kiosk-client`) watches each client it starts: one for which labwc has listed no window within 60 seconds is ended and started again, and each further one in a row is given twice as long, up to 480 seconds. A window minimized for blanking is still listed, and a client that has shown a window is no longer watched. The session also sets `MOZ_DISABLE_AUTO_SAFE_MODE`, as Firefox would otherwise offer Troubleshoot Mode, in a window of its own, after more than 3 starts in 6 hours that were ended before it had finished starting. `browser.restoreWindowState.disabled`, which keeps Firefox from restoring its saved window size and state, is not set: the saved maximized state is only a suspect, and without it every start on a 1920 × 1080 screen would show the 1280 × 972 window first, until the window keeper maximizes it.
- A client that outlives its session would keep the client's port and profile, and each client of the next session would find the port taken and exit. labwc's end does not end the programs it started, so `kiosk-client` runs a guard beside each client, which asks the client to end within about 2 seconds of labwc's end and kills it 5 seconds later if it is still there (#421). A client that ends with labwc, as Firefox normally does, is not waited for.

What hardware finding would change each choice:

- **Client engine.** If Firefox ESR's backdrop blur is not smooth at 1920 × 1080 on the reference hardware (or on the ARM64 board) while another engine's is, and the reduced-effects mode is not acceptable, the client becomes a WebKitGTK system web view, and the project adds a WebKit browser suite. The same holds if Firefox under labwc does not bring up the on-screen keyboard for the wall's text fields, or handles touch wrongly where another engine on the same compositor does not.
- **Compositor.** Cage becomes possible again only if the hardware sessions show that no on-screen keyboard is needed, and even then the display must be powered down some other way.
- **Server package.** Essentially nothing on the reference machine, since the server does not touch the GPU, touch or display. It would change if the ARM64 platform runs a release whose dpkg or systemd is too old for the package, if the owner chooses a release outside the Debian family for the **Support matrix**, or if a measured cold start or memory figure on the ARM64 board makes the bundled Node unacceptable.
- **Linux release.** If the supported release becomes Ubuntu 26.04, the client must use either the Firefox snap or Mozilla's own APT repository, and that choice needs its own ruling.

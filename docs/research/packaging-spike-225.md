# Packaging spike: Linux wrappers, renderers and service packaging (#225)

Spike for spec #90 (gate O-15b). This document compares ways to build the **Packaged client** and the native server of the container-free **Installation path**, and ends with a recommendation for the owner to accept or change. The accepted choice becomes an ADR, and #233 and #234 start from it. Nothing from the spike is product code. The CI evidence lives on the unmerged branch `spike-225-packaging`.

Checked on 2026-12-09. Version numbers are those that CI installed that day unless a source is cited.

## The answer in brief

- **Client:** a kiosk launcher around the distribution's Firefox (Debian 13's `firefox-esr`), packaged as a `.deb`, running in a single-application Wayland compositor. This is the option the spec assumed, and the spike confirms it, with one change. The compositor should be **labwc** (or sway), not Cage. Cage passed the CI check, but it lacks the protocols for an on-screen keyboard (input-method-v2, text-input-v3) and has no output-power-management protocol, so it cannot meet stories 37, 38 and 43 as it is.
- **Server:** a distribution package (`.deb`) holding the release tree, the pinned Node 24 runtime and a systemd unit. This is also the spec's assumption, and CI confirms it on both architectures and both candidate releases.
- **Ruled out by CI:** Cog on WPE WebKit. Debian 13's WPE 2.48.3 does not accept the wall stylesheet's unprefixed `backdrop-filter`, and Debian does not security-support it.
- **Linux release:** Debian 13 stays the provisional choice. On Ubuntu 26.04 LTS the distribution's Firefox is a snap, so the client would depend on either the snap or Mozilla's own APT repository.

## Options and the short-list

| Option | Kind | Built in CI? | Why |
|---|---|---|---|
| Firefox ESR in kiosk mode (`firefox-esr --kiosk`) in Cage | client: kiosk launcher | yes | the candidate to beat |
| A small wrapper around the system web view (WebKitGTK 4.1, the engine Tauri uses on Linux) | client: system web view | yes | the CI wrapper is 30 lines of Python with PyGObject. Tauri adds a Rust build around the same engine and the same trust and storage behaviour, so engine results carry over to Tauri; Tauri's own costs are scored from its documentation |
| Electron (embedded Chromium) | client: embedded Chromium | yes | stands for CEF as well: CEF is the same engine with a C++ host program the project would have to write and build |
| Cog on WPE WebKit | client: embedded WPE renderer | yes | the WPE-style renderer named in the spec |
| `.deb` with a systemd unit and a bundled Node runtime | server: distribution package | yes, in Debian 13 and Ubuntu 26.04 | the spec's assumption |
| `.tar.xz` with the bundled runtime and an `install.sh` | server: self-contained archive | yes, in Debian 13 and Ubuntu 26.04 | |
| Snap with a `daemon:` app, strict confinement | server: sandboxed format | yes, on the Ubuntu 24.04 runner | the only sandboxed format that can run a system service |
| Flatpak | server: sandboxed format | **no, ruled out** | Flatpak is "best suited for desktop applications" and "won't export … systemd services from the sandbox to the host" ([Flatpak docs](https://docs.flatpak.org/en/latest/introduction.html)). The server cannot start at boot as a system service, a hard requirement (stories 10–12) |

No client option is ruled out on licence. Firefox (MPL-2.0), WebKit (LGPL-2.1 and BSD), Chromium and CEF (BSD-3-Clause; [CEF licence](https://bitbucket.org/chromiumembedded/cef/raw/master/LICENSE.txt)), Electron ([MIT](https://github.com/electron/electron/blob/main/LICENSE)), Tauri (MIT or Apache-2.0, [repository](https://github.com/tauri-apps/tauri)) and Cog ([MIT](https://github.com/Igalia/cog)) can all be shipped beside AGPL-3.0-only code. When the engine is a separate distribution package (Firefox, WebKitGTK, WPE), the project ships no engine at all, and the question does not arise.

## The CI evidence

Workflows: `.github/workflows/spike-225-clients.yml` and `spike-225-servers.yml` on `spike-225-packaging`. Scripts: `spike-225/`. They ran on GitHub's `ubuntu-24.04` (AMD64) and `ubuntu-24.04-arm` (ARM64) runners. Both are free for this public repository.

**Client check** (`spike-225/client/run.sh`), the same steps for every option, in a fresh Debian 13 container:

1. A test server runs from `src/server.ts` on the pinned Node 24 (24.23.0) at the container's bridge address, on HTTPS. Its certificate is issued by a private certificate authority made with `openssl` for this run.
2. The client is given the authority in its own way, with verification left on:
   - Firefox: imported into its profile's NSS store.
   - Electron: imported into the user's NSS store.
   - WebKitGTK and Cog: added to the system store with `update-ca-certificates`.
3. The client runs full-screen as an unprivileged account, inside Cage on a headless wlroots output (1280 × 720, software rendering), and opens `https://<address>:8443/wall`.
4. The address is typed into the connect page through the Wayland virtual keyboard (`wtype`). The administrator side (claim, full details, one event today, approve the pairing code) is done over HTTP by `spike-225/client/admin.mjs`.
5. The screen is read back with `grim` (screencopy) and `tesseract` (OCR) until it shows the live month view with the event.
6. After 15 s the server is stopped and the client is ended with SIGTERM. A new client is started at the same address, and the check waits until the screen shows the **Disconnected calendar snapshot** ("Read-only", "Try again", and the event title).
7. The screenshots of each stage, the OCR text, and the kiosk session's per-process resident memory are kept as run artefacts.

Before the check, the same kiosk opens a local page that writes in large words whether `CSS.supports` accepts the stylesheet's unprefixed `backdrop-filter` and the `-webkit-` spelling, and OCR reads the answer.

**Server check** (`spike-225/server/check-in-systemd.sh`):

- **`.deb` and archive:** a fresh container of the release runs systemd as PID 1. The artefact is installed. The check then confirms:
  - the unit is enabled and active, and the service manager started it as the `openskyframe` account;
  - `GET /health` over HTTPS answers, verified against the household authority;
  - the container is rebooted, and the unit is active again and answers (start at boot);
  - after a SIGKILL of the main process, systemd restarts it and it answers (restart on failure);
  - for the `.deb`, `remove` keeps `/var/lib/openskyframe` and `purge` deletes it.
- **Snap:** built with `snapcraft pack --destructive-mode` on the runner (Ubuntu 24.04, base core24), installed with `--dangerous`, then the same checks of the daemon's systemd unit, without the reboot.

### Runs

Final runs, every job green: clients [run 48251298755](https://github.com/openskyframe/openskyframe/actions/runs/48251298755) (commit `877be3f`), servers [run 48249821468](https://github.com/openskyframe/openskyframe/actions/runs/48249821468) (commit `b463dfd`).

| Option | AMD64 (`ubuntu-24.04`) | ARM64 (`ubuntu-24.04-arm`) |
|---|---|---|
| Client: Firefox ESR 153.8 kiosk (Debian 13) | [pass](https://github.com/openskyframe/openskyframe/actions/runs/48251298755/job/148122068975) | [pass](https://github.com/openskyframe/openskyframe/actions/runs/48251298755/job/148122068969) |
| Client: WebKitGTK 2.54.3 system web view (Debian 13) | [pass](https://github.com/openskyframe/openskyframe/actions/runs/48251298755/job/148122068938) | [pass](https://github.com/openskyframe/openskyframe/actions/runs/48251298755/job/148122068586) |
| Client: Electron 45.6.2 (Chromium) in Debian 13 | [pass](https://github.com/openskyframe/openskyframe/actions/runs/48251298755/job/148122068952) | [pass](https://github.com/openskyframe/openskyframe/actions/runs/48251298755/job/148122068990) |
| Client: Cog 0.18.4 on WPE WebKit 2.48.3 (Debian 13) | [pass](https://github.com/openskyframe/openskyframe/actions/runs/48251298755/job/148122068961) | [pass](https://github.com/openskyframe/openskyframe/actions/runs/48251298755/job/148122069004) |
| Server: `.deb` in Debian 13 | [pass](https://github.com/openskyframe/openskyframe/actions/runs/48249821468/job/148117149882) | [pass](https://github.com/openskyframe/openskyframe/actions/runs/48249821468/job/148117149742) |
| Server: `.deb` in Ubuntu 26.04 | [pass](https://github.com/openskyframe/openskyframe/actions/runs/48249821468/job/148117149944) | [pass](https://github.com/openskyframe/openskyframe/actions/runs/48249821468/job/148117150396) |
| Server: archive in Debian 13 | [pass](https://github.com/openskyframe/openskyframe/actions/runs/48249821468/job/148117149961) | [pass](https://github.com/openskyframe/openskyframe/actions/runs/48249821468/job/148117150135) |
| Server: archive in Ubuntu 26.04 | [pass](https://github.com/openskyframe/openskyframe/actions/runs/48249821468/job/148117149852) | [pass](https://github.com/openskyframe/openskyframe/actions/runs/48249821468/job/148117150164) |
| Server: snap (core24, on the Ubuntu 24.04 runner) | [pass](https://github.com/openskyframe/openskyframe/actions/runs/48249821468/job/148117149884) | [pass](https://github.com/openskyframe/openskyframe/actions/runs/48249821468/job/148117149456) |

Each job keeps its screenshots (connect page, pairing code, live month view, disconnected snapshot after restart), OCR text and logs as an artefact of the run. Earlier runs on the branch failed on harness faults (screenshot permissions, the address the launcher opened, how OCR read the badge, a read of the pairing code while the server held SQLite's write lock), each fixed by a commit on the branch; none was a failure of an option.

What CI does not show: real GPU compositing, touch, an on-screen keyboard, display power-down and wake, and boot from cold. These are the hardware questions at the end of this document.

### Notes from making the checks pass

These are findings too:

- **Engine sandboxes in containers.** In a default Docker container, WebKit's bubblewrap sandbox cannot mount `/proc`, so Cog stopped at once ("bwrap: Can't mount proc on /proc"). The client containers therefore run `--privileged`. On a real Debian 13 machine this does not arise.
- **Ubuntu blocks unprivileged user namespaces.** From 24.04, Ubuntu forbids them to programs with no AppArmor profile (`kernel.apparmor_restrict_unprivileged_userns`; [24.04 release notes](https://documentation.ubuntu.com/release-notes/24.04/)). That restriction breaks the sandboxes of Electron and WebKit unless a profile is shipped, or Electron's setuid `chrome-sandbox` is installed root-owned ([Chromium's note](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md)). The CI host turns the restriction off to behave like Debian 13. A client packaged for Ubuntu with its own engine (Electron, Tauri) must ship an AppArmor profile. A distribution's Firefox already has one.
- **The server refuses a data directory that is not private.** A snap daemon's directory under `$SNAP_DATA` is created `0755`, and the server refused to start ("Use a private data directory with permissions 0700") until the start script made it `0700`. The `.deb` and the archive create it `0700` themselves.
- **Cog does not keep cookies by default.** Cog keeps nothing between runs until it is started with `--cookie-store=always --cookie-jar=sqlite:<path>`. Without that, the display pairing is lost on every restart. Its other site data goes under `$XDG_DATA_HOME` ([source](https://github.com/Igalia/cog/blob/master/core/cog-shell.c)).

## Client options scored

Ratings: **good**, **fair** (works with a cost or a caveat), **poor** (fails a requirement or needs work the project would own).

| Criterion | Firefox ESR kiosk launcher | System web view (WebKitGTK; Tauri) | Electron / CEF (embedded Chromium) | Cog on WPE WebKit |
|---|---|---|---|---|
| Service worker and site storage across restarts | **good.** CI: the snapshot appeared after restart on both architectures, with the profile the launcher creates. | **good.** CI: as Firefox, with a persistent data manager and a SQLite cookie store set by the wrapper. Service workers have been on by default since WebKitGTK 2.28 ([release notes](https://webkitgtk.org/2020/03/10/webkitgtk2.28.0-released.html)). | **good.** CI: as Firefox, with `userData` set. | **fair.** CI: works only with the cookie jar turned on (see above). |
| Private certificate authority without disabling verification | **good.** Per profile: the launcher imports the authority into the client's own profile, as the Firefox suite does today. Or system-wide through the `Certificates.Install` policy. `ImportEnterpriseRoots` does not work on Linux ([policy templates](https://mozilla.github.io/policy-templates/), [bug 1600509](https://bugzilla.mozilla.org/show_bug.cgi?id=1600509)). | **fair.** WebKit verifies with GnuTLS against the system trust store ([glib-networking](https://gitlab.gnome.org/GNOME/glib-networking/-/blob/master/tls/gnutls/gtlsdatabase-gnutls.c)). The household authority is trusted by the whole machine, or the wrapper must set its own TLS database in code. The only per-site API is an exception that "ignore[s] further TLS errors" ([API](https://webkitgtk.org/reference/webkitgtk/stable/method.NetworkSession.allow_tls_certificate_for_host.html)), which story 23 forbids. | **good.** User NSS store, or the wrapper verifies against the bundled authority in `setCertificateVerifyProc`. | **fair.** As WebKitGTK: the system trust store. |
| Touch, multi-touch, on-screen keyboard under Wayland | **fair.** Firefox uses Wayland by default since 121 ([notes](https://www.firefox.com/en-US/firefox/121.0/releasenotes/)). Text input goes through GTK3's text-input-v3 ([GTK](https://gitlab.gnome.org/GNOME/gtk/-/blob/gtk-3-24/modules/input/imwayland.c)), so an input-method keyboard (wvkbd, squeekboard) can serve it. **Cage cannot**: it implements virtual-keyboard but not input-method-v2 or text-input-v3 ([cage.c](https://github.com/cage-kiosk/cage/blob/master/cage.c)). labwc has both since 0.7.2 ([NEWS](https://github.com/labwc/labwc/blob/master/NEWS.md)); Debian 13 has 0.8.3. On the reference hardware squeekboard served Firefox's text fields, but labwc kept it behind Firefox's full-screen window, so the kiosk's window is maximized instead (hardware question 2). Real touch: hardware. | **fair.** Same GTK3 path. Same compositor caveat. | **fair.** Chromium's Ozone/Wayland has been the default since Electron 38.2, with listed gaps ([Electron](https://www.electronjs.org/blog/tech-talk-wayland)). Text-input support is Chromium's own. | **fair.** Cog's Wayland platform implements text-input-v3 and touch ([source](https://github.com/Igalia/cog/tree/master/platform/wayland)). |
| Accelerated backdrop blur | **good (desk), hardware to confirm.** Supported since Firefox 103 ([MDN data](https://github.com/mdn/browser-compat-data/blob/main/css/properties/backdrop-filter.json)). CI probe: `CSS.supports` accepts the unprefixed property on both architectures. Smoothness needs the GPU. | **good (CI), hardware to confirm.** CI probe: WebKitGTK 2.54.3 accepts both the unprefixed and the `-webkit-` property on both architectures. (Desk research had found the unprefixed property behind a build flag that GTK and WPE leave off, [PlatformEnable.h](https://github.com/WebKit/WebKit/blob/main/Source/WTF/wtf/PlatformEnable.h). The 2.54 runtime contradicts that for WebKitGTK.) | **good.** Chrome 76+. CI probe: unprefixed accepted on both architectures. | **poor.** CI probe: WPE 2.48.3 rejects the unprefixed property on both architectures and accepts only `-webkit-backdrop-filter`, which the stylesheet does not use. The wall's glass would render without blur. |
| AMD64 and ARM64 | **good.** Debian `firefox-esr` on both, and CI passed on both. Mozilla's own builds and APT repository have covered ARM64 since Firefox 136 ([notes](https://www.firefox.com/en-US/firefox/136.0/releasenotes/), [repository Release file](https://packages.mozilla.org/apt/dists/mozilla/Release)). | **good.** Debian on both, CI passed on both. Tauri builds ARM64 natively or cross-compiled ([Tauri](https://v2.tauri.app/distribute/debian/)). | **good.** Electron publishes `linux-arm64` ([releases](https://github.com/electron/electron/releases)), and CI ran it. | **fair.** Debian has both, CI ran both. **Ubuntu packages neither cog nor wpewebkit** (Launchpad). |
| Licence with AGPL-3.0-only | **good.** The engine is a separate distribution package. | **good.** Same. Tauri is MIT/Apache-2.0. | **fair.** MIT/BSD, but the project ships Chromium, its third-party notices, and ffmpeg built with proprietary codecs ([Electron build args](https://github.com/electron/electron/blob/main/build/args/all.gn)). The notices and the codec question go to `release-validation`'s licence audit. | **good.** Separate packages, Cog is MIT. |
| Installed size and memory | **fair.** `firefox-esr` is 294 MiB installed (Debian `Installed-Size` 301 524 KiB), plus 109 packages on a bare system. Summed RSS of the kiosk session on the disconnected snapshot (overcounts pages shared between its eight processes): 1.26 GiB (AMD64) and 1.25 GiB (ARM64). The heaviest option here. | **good.** WebKitGTK 4.1 libraries are about 127 MiB (Debian 13). Summed session RSS: 0.58 GiB (AMD64) and 0.57 GiB (ARM64). A Tauri binary adds a few MiB on top. | **poor.** 275 MiB (AMD64) and 279 MiB (ARM64) unpacked, carried by the project in every release. Summed session RSS: 0.74 GiB (AMD64) and 0.68 GiB (ARM64). | **good.** `libwpewebkit-2.0-1` is 117 MiB. Summed session RSS: 0.45 GiB (AMD64) and 0.43 GiB (ARM64). |
| How the artefact is updated | **good.** The engine gets Debian security updates. Debian moves stable to each new ESR line: trixie-security carries 153.8.0esr ([tracker](https://tracker.debian.org/pkg/firefox-esr)). The client package changes only when the launcher changes. | **good** for the WebKitGTK system wrapper: security-supported in Debian 13 ([release notes](https://www.debian.org/releases/trixie/release-notes/issues.en.html)). **Fair** for Tauri: its updater covers only AppImage on Linux and requires signing ([updater](https://v2.tauri.app/plugin/updater/)). | **poor.** Every Chromium security fix reaches the wall only as a new release of our client. Electron supports the latest three majors, one every 8 weeks, about 6 months each ([timelines](https://www.electronjs.org/docs/latest/tutorial/electron-timelines), [schedule](https://releases.electronjs.org/schedule)). | **poor.** Debian marks wpewebkit **not security-supported** from bookworm on ([debian-security-support](https://salsa.debian.org/debian/debian-security-support/-/blob/master/security-support.deb13)). trixie is held at 2.48.3 with hundreds of open CVEs ([tracker](https://security-tracker.debian.org/tracker/source-package/wpewebkit)). |
| Whether the Firefox suite still proves what runs | **good.** Same engine family. The suite runs Playwright's Firefox build, and the household runs ESR. The install check should run against the client's own launcher, as #90 plans. | **poor.** Different engine. The suite proves nothing about WebKit, and a WebKit suite would have to be added. | **poor.** Different engine. Same as WebKit. | **poor.** Different engine. |
| What the project must build, sign or patch for security | **good.** A launcher, a setup screen and a kiosk session. No engine. | **good** for the WebKitGTK system wrapper (no engine, and a little wrapper code to maintain). **Fair** for Tauri: a Rust toolchain and dependency tree to build and audit. | **poor.** The whole engine, on Electron's cadence. Plus an AppArmor profile or setuid sandbox on Ubuntu. | **poor.** No engine to build, but an engine nobody patches. |

## Server options scored

| Criterion | `.deb` with unit and bundled Node | Archive with `install.sh` | Snap (`daemon:`, strict) |
|---|---|---|---|
| Installed, started by the service manager, first request | **good.** CI: both architectures, in Debian 13 and Ubuntu 26.04. | **good.** CI: the same eight runs. | **good.** CI: both architectures. |
| Start at boot, restart on failure | **good.** CI: back after a container reboot and after SIGKILL. | **good.** CI: the same. | **good.** CI: restarted after SIGKILL. Boot not exercised. |
| Unprivileged account, private data directory, confinement | **good.** `adduser --system` (Debian Policy 9.2.2, [policy](https://www.debian.org/doc/debian-policy/ch-opersys.html)). `ProtectSystem=strict`, `NoNewPrivileges`, `PrivateTmp`, `ReadWritePaths` ([systemd.exec](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html)). | **fair.** The same unit, but the script creates and must remove everything itself. | **fair.** The AppArmor sandbox confines it, but the daemon runs as root. It is confined by snapd, not by the unit's own account. |
| Remove keeps data, purge removes it | **good.** CI: `remove` kept `/var/lib/openskyframe` and `purge` deleted it. Conffiles survive upgrades (Policy 10.7, [policy](https://www.debian.org/doc/debian-policy/ch-files.html)). | **poor.** No uninstall. The project would write and test one. | **fair.** `snap remove` (snapd's automatic snapshot on removal; not exercised here) and `--purge`. The data directory follows snapd's rules, not the project's. |
| AMD64 and ARM64 | **good.** CI on both. | **good.** CI on both. | **good.** CI: both architectures. snapd is in Debian 13 as well. |
| Licence | **good** | **good** | **good** |
| Size and memory | **good.** 29 MiB `.deb`, 123 MiB installed: Node 24 without npm and headers is most of it. Service memory from the unit's cgroup after the first request: 47 MiB (AMD64) and 47 MiB (ARM64). | **good.** The same tree. | **good.** 37 MiB snap (AMD64), 35 MiB (ARM64). The daemon's cgroup reported 136 MiB, which includes the start script's certificate setup and page cache.|
| Update story | **good.** `apt install ./openskyframe_<version>_<arch>.deb` is the install step, and the previous `.deb` can be kept in a root-only cache for a **Rollback**, as #90 rules. No repository is needed for v0.1. | **fair.** The script must do the install step and keep the previous tree itself. CI's script keeps `/opt/openskyframe.previous` until the new one starts. | **poor** for this project's update rules. snapd refreshes on its own schedule, four times a day, unless held (up to 90 days, or `--hold` forever; [snap docs](https://snapcraft.io/docs/how-to-guides/manage-snaps/manage-updates/)). The **Update command**'s order, backup and **Rollback** would compete with snapd's own refresh and revert. Snaps are distributed through the Snap Store, which the spec's "downloadable artefacts" do not plan for. |
| Firefox suite still proves what runs | n/a (the same server and pages on every option) | n/a | n/a |
| What the project must build, sign or patch | **good.** The Node runtime is pinned and bundled on every option. Debian 13 has nodejs 20 and Ubuntu 26.04 has 22, so neither can run the server ([Debian](https://api.ftp-master.debian.org/madison?package=nodejs)). A rebuild on each Node 24 security release follows. | **good.** The same. | **fair.** The same, plus snapcraft, the core24 base, and the store. |

## Candidate Linux releases and the reference hardware

### Debian 13 "trixie" (provisional choice in #90)

- **Release and support:** released 2025-08-09, point release 13.8 on 2026-11-21. Regular security support until 2028-08-09, LTS until 2030-06-30 ([Debian](https://www.debian.org/releases/trixie/)).
- **Stack:** kernel 6.12 LTS, GNOME 48, systemd 257 ([announcement](https://www.debian.org/News/2025/20250809)), Mesa 25.0.7. AMD64 and ARM64 are both release architectures.
- **What the spike needs is all packaged on both architectures:**
  - `firefox-esr` 153.8.0esr (security-supported, ESR line rebased in stable), `cage` 0.2.0, `labwc` 0.8.3 and `sway` 1.10.1;
  - on-screen keyboards: `wvkbd` 0.15 and `squeekboard` 1.43.1;
  - `webkit2gtk` 2.54.3, `wpewebkit` 2.48.3 (not security-supported) and `cog` 0.18.4.
- **CI result:** every client option, and the server `.deb` and archive, passed in Debian 13 containers on both architectures (see Runs). The snap ran on the Ubuntu 24.04 runner itself.
- **Firmware for the NUC:** the Tiger Lake GuC, HuC and DMC firmware is in `firmware-intel-graphics` (non-free-firmware) ([file list](https://packages.debian.org/trixie/all/firmware-intel-graphics/filelist)), and Wi-Fi firmware is in `firmware-iwlwifi`. The installer includes non-free firmware and installs it when the hardware needs it ([Debian wiki](https://wiki.debian.org/Firmware)). VA-API: `intel-media-va-driver` in main has reduced features; `-non-free` has all of them.
- **On ARM64:** Raspberry Pi OS is now based on trixie, with a labwc Wayland desktop ([Raspberry Pi](https://www.raspberrypi.com/news/trixie-the-new-version-of-raspberry-pi-os/)). The same packages and the same compositor serve a likely ARM64 board.

### Ubuntu 26.04 LTS (the owner's development release)

- **Release and support:** released 2026-04-23, supported until April 2031 (ten years with Ubuntu Pro) ([release notes](https://documentation.ubuntu.com/release-notes/26.04/)). Kernel 7.0, GNOME 50, Wayland-only desktop session, Mesa 26.0.
- **ARM64:** a generic ARM64 desktop image and Raspberry Pi images exist ([summary for LTS users](https://documentation.ubuntu.com/release-notes/26.04/summary-for-lts-users/)).
- **CI result:** the `.deb` and the archive installed, started and answered on both architectures in an `ubuntu:26.04` container (26.04.1, systemd 259). The server side is therefore release-neutral.
- **The client side differs:**
  - `firefox` is a snap; the deb is a transitional package ([Launchpad](https://launchpad.net/ubuntu/+source/firefox)).
  - A kiosk launcher would drive the snap, with its own confinement, its profile under `~/snap`, and refreshes on snapd's schedule. Or it would depend on Mozilla's APT repository (AMD64 and ARM64), which is a third-party repository the household must add.
  - `cog` and `wpewebkit` are not packaged at all.
  - Engines the project ships itself (Electron, Tauri) need an AppArmor profile for their sandboxes.
- **Kernel and Mesa:** newer than Debian 13's, which helps the newest hardware but does not matter for an i5-1135G7 (Tiger Lake), which both kernels have supported for years.

### Ubuntu 24.04 LTS

Named in #90 only as the alternative. Its kernel is 6.8, Firefox is a snap, and Cage is 0.1.5. Its labwc is 0.7.1, which predates labwc's input-method support. That rules it out for the on-screen keyboard without backports.

### Likely reference hardware: Intel NUC 11 Performance, NUC11PAHi5 (AMD64, not yet delivered)

The product docs name an ERCGWOP 27-inch 1920 × 1080 touchscreen ([DESIGN.md](../product/DESIGN.md)). Its model and touch controller are not recorded, so "a USB touchscreen under Wayland" stays the assumption.

- **CPU and GPU:** Core i5-1135G7 (Tiger Lake, launched Q3 2020, now discontinued) with Iris Xe graphics (Gen12) ([Intel](https://www.intel.com/content/www/us/en/products/sku/208658/intel-core-i51135g7-processor-8m-cache-up-to-4-20-ghz/specifications.html)).
  - The kernel driver is i915. The newer `xe` driver supports Tiger Lake only as a prototype behind `force_probe` ([kernel docs](https://docs.kernel.org/gpu/xe/index.html)).
  - The Mesa driver is iris on both releases.
  - Accelerated compositing, and so a GPU-composited `backdrop-filter`, is expected to work with Firefox's WebRender on this GPU. Whether a 12–24 px blur stays smooth at 1920 × 1080 is unverified.
- **Ports and network** (Technical Product Spec, rev 7.0, [ASUS](https://kmpic.asus.com/images/nuc/NUC11PA_TechProdSpec.pdf)):
  - outputs: HDMI 2.0b, 2 × DisplayPort 1.4 over USB-C/Thunderbolt 3, mini DisplayPort 1.4;
  - Intel I225-V 2.5 GbE (`igc`), Wi-Fi 6 AX201.
  - Early I225-V steppings (B1/B2) have widely reported link drops, which Intel staff said the B3 stepping fixes ([Intel community](https://community.intel.com/t5/Ethernet-Products/Are-boards-using-the-I225-V-B1-B2-Ethernet-Controller-faulty-or/m-p/1250266)). The stepping in this unit is unknown.
- **Firmware support:** NUC support moved to ASUS. ASUS's table lists the end of security updates for this model as 2025-06-30, with a contradictory second date ([ASUS FAQ](https://www.asus.com/us/support/faq/1052545/)), yet it posted BIOS 0059 on 2026-09-21 ([ASUS BIOS](https://www.asus.com/supportonly/nuc11pahi5/helpdesk_bios)). The boot is UEFI only.
- **Power-cut recovery:** the BIOS setting "After Power Failure" = "Power On" ([ASUS FAQ](https://www.asus.com/us/support/faq/1052162/)) is what makes the wall come back by itself after a power cut. #238's protocol should set and record it.
- **Ubuntu certification:** none found for this model.
- **Touch:** a generic USB HID multitouch screen is driven by the kernel's `hid-multitouch` with no vendor driver ([Kconfig](https://github.com/torvalds/linux/blob/master/drivers/hid/Kconfig), [driver](https://github.com/torvalds/linux/blob/master/drivers/hid/hid-multitouch.c)), on both releases.

### What the Android Firefox testing proves

The owner has been running the wall in Firefox for Android, full-screen, against the server. That is installation path 1's "any browser, full-screen".

**What it proves:**

- Gecko renders the wall pages and runs the connection module and service worker on a real touchscreen.
- A Firefox-family engine shows the disconnected calendar snapshot when the server stops, if it was observed (the Firefox suite already asserts this on desktop).
- The pages need no wrapper features beyond a browser.
- It is direct evidence for the Firefox kiosk option's engine. It is not evidence for WebKit or Chromium.

**What it does not prove:**

- Anything about Linux, Wayland, the kiosk compositor, the Linux on-screen keyboard or display power-down.
- Desktop Firefox ESR's GPU path on Iris Xe.
- Trust of the private certificate authority in the packaged client's own profile. Android has its own user certificate store, and Firefox for Android can be set to use it.
- Persistence after a full restart of the client, unless the app was force-stopped and reopened with the server down.

If that last test was done, it corroborates the CI result on a real device. #238 should record whether it was.

## Recommendation

### Client: a kiosk launcher around Debian 13's `firefox-esr`, in labwc

Package the **Packaged client** as a `.deb` with three parts:

1. a launcher that creates the client's own Firefox profile, with the household authority imported into it, no first-run pages, no update prompts, and persistent storage;
2. the local setup screen;
3. a kiosk session, run by **Kiosk autostart**, that runs labwc with a one-window configuration and an input-method on-screen keyboard (wvkbd or squeekboard) and restarts Firefox if it exits.

Why:

- It passed the CI check on both architectures.
- The project builds and patches no engine, and Debian ships the engine's security fixes.
- The Firefox suite proves the engine family the household runs.
- The Android testing already exercises the same engine.
- The client adds a few hundred KiB, not 275 MiB.

It also costs memory. In CI it was the heaviest of the four options, at about 1.25 GiB of summed RSS. The NUC kit's memory is fitted by the buyer, so #238 should record it. An ARM64 board with 2 GiB would be tight, and #239 should measure it.

It costs control of the engine version: ESR moves to a new major about once a year, inside stable. The install check against the client's launcher is what catches a break.

Cage remains possible only if the hardware sessions show that no on-screen keyboard is needed, for example when every text field is reached from another device. Even then the display would need to be powered down without the output-power protocol.

**What hardware finding would change it:**

1. Firefox ESR on Iris Xe (or the ARM64 board) cannot render the wall's backdrop blur smoothly at 1920 × 1080 while WebKitGTK or Chromium can, and the reduced-effects mode from #80 is not acceptable. Then the system web view wrapper becomes the choice: WebKitGTK in Debian 13 is security-supported, and CI shows it passes the same check. The project would add a WebKit browser suite.
2. Firefox under labwc does not bring up the on-screen keyboard for the wall's text fields, or touch is wrong (coordinates, multi-touch) in Firefox but right in another engine on the same compositor.
3. The supported release becomes Ubuntu 26.04. Then the choice is between the Firefox snap and Mozilla's APT repository, and that choice needs its own ruling.

### Server: a `.deb` with a systemd unit and the bundled, pinned Node 24

One `.deb` per architecture, built from the **Release tree**:

- the application source and the exact Node 24 runtime (checksum-verified, without npm);
- a unit with an unprivileged account, `ProtectSystem=strict` and `ReadWritePaths` for the **Data directory**;
- start at boot and restart on failure;
- `openssl` as a dependency;
- conffiles for the environment file;
- remove keeps the data, purge deletes it.

The CI passed on both architectures in both candidate releases, so the server does not decide the release question. The archive works too, but it re-implements what dpkg and apt already do (ownership of files, remove and purge, upgrade of configuration), and it would need an uninstall of its own. The snap works on AMD64, but snapd's own refreshes and reverts would compete with the **Update command**, and its daemon runs as root. Flatpak cannot run a system service.

**What hardware finding would change it:** essentially nothing on the NUC; the server does not touch the GPU, touch or display. Three findings would:

- the ARM64 test platform runs a release whose dpkg or systemd is too old for the package (Raspberry Pi OS is trixie-based, so this is unlikely);
- the owner chooses a non-Debian-family release for the support matrix;
- a measured cold start or memory figure on the ARM64 board makes the bundled Node runtime unacceptable. That is unlikely, since every option bundles the same runtime.

## Questions only hardware can answer

For #238 (AMD64 reference hardware) and #239 (ARM64 and one mixed-architecture pair):

1. **Touch:** the touchscreen's controller (USB IDs, and whether `hid-multitouch` binds), coordinate accuracy at the corners and edges, and multi-touch in Firefox under labwc. The same with Cage, for comparison. (#238, #239)
2. **On-screen keyboard:**
   - Does wvkbd or squeekboard appear when a wall text field is focused in Firefox under labwc?
     **Answered on the AMD64 reference hardware (#90): squeekboard appears, but was hidden behind the full-screen window.** With squeekboard 1.43.1, labwc 0.8.3 and Firefox ESR 153 in `--kiosk` on Debian 13, focusing a wall text field made squeekboard map its layer-shell surface (namespace `osk`, 1920 × 540, in the top layer), and its `SetVisible true` succeeded, so text-input-v3 and input-method-v2 work end to end. The keyboard was not visible. It became visible with Firefox minimized, and was hidden again when Firefox came back. labwc 0.8.3 hides an output's top layer while the topmost window on it is full-screen (`desktop_update_top_layer_visibility` in [src/desktop.c](https://github.com/labwc/labwc/blob/0.8.3/src/desktop.c)), and has no setting that changes this. Squeekboard always asks for the top layer, with an exclusive zone of its height ([src/panel.c](https://gitlab.gnome.org/World/Phosh/squeekboard/-/blob/v1.43.1/src/panel.c)). Firefox's `--kiosk` always enters full-screen mode ([browser-init.js](https://github.com/mozilla-firefox/firefox/blob/esr153/browser/base/content/browser-init.js)). The kiosk session now sets `full-screen-api.ignore-widgets`, under which Firefox enters that mode, with every toolbar hidden, without asking the compositor for full screen ([nsGlobalWindowOuter.cpp](https://github.com/mozilla-firefox/firefox/blob/esr153/dom/base/nsGlobalWindowOuter.cpp)). Firefox's GTK widget still asks for full screen once, as it creates each window in kiosk mode, before the window is first shown ([widget/gtk/nsWindow.cpp](https://github.com/mozilla-firefox/firefox/blob/esr153/widget/gtk/nsWindow.cpp)), so a labwc window rule takes full screen back as the window is first shown and maximizes it. Firefox then sets the window to the size mode it saved for it or, with none saved, to a size of at most 1280 × 1040, leaving it maximized only on a smaller screen ([browser-init.js](https://github.com/mozilla-firefox/firefox/blob/esr153/browser/base/content/browser-init.js)). On the reference hardware's 1920 × 1080 screen its widget log shows labwc's maximized configure, then Firefox asking for its normal size, after which the window was 1280 × 972, not maximized, in the middle of the screen, and the keyboard covered the page; CI's 1280 × 720 screen hid this, as Firefox maximizes a new window there by itself. The session's window keeper (`kiosk-window`) maximizes each new window again, through wlr-foreign-toplevel, in the seconds after it appears, and the kiosk check runs on a 1920 × 1080 screen. labwc's list was never wrong about the state: wlrctl 0.2.2 never matches `state:maximized`, because the maximized state is 0 in the protocol and its `contains_value` takes 0 for none ([toplevel.c](https://git.sr.ht/~brocellous/wlrctl/tree/v0.2.2/item/toplevel.c)). Firefox keeps its toolbars hidden when the compositor ends its full screen, as `showNavToolbox` does nothing in kiosk mode ([browser-fullScreenAndPointerLock.js](https://github.com/mozilla-firefox/firefox/blob/esr153/browser/base/content/browser-fullScreenAndPointerLock.js)). labwc shrinks a maximized window to the output's usable area, which the keyboard's exclusive zone reduces, so the page is laid out again above the keyboard. CI's kiosk check asserts this in the booted session.
   - Does it type the event title?
   - Does it go away when the field loses focus?
   (#238, #239)
3. **Blur smoothness:** the wall's backdrop blur at 1920 × 1080 on Iris Xe with Firefox ESR's WebRender: frame rate while scrolling and opening the event editor. Is WebRender hardware-accelerated or software (`about:support`)? Is VA-API used? The same on the ARM64 board (V3D 7.1 on a Raspberry Pi 5-class board). (#238, #239)
4. **Blank and wake:**
   - Can labwc's output-power protocol (or `wlr-randr --off` under Cage) power the screen down over HDMI and over DisplayPort/USB-C?
   - Does the screen (ERCGWOP or other) actually sleep?
   - Does a touch wake it, and can the waking touch be kept from the page?
     **Partly answered on the AMD64 reference hardware (#90):** with the idle time at 1 minute, the display blanked at 59 s and the panel went dark, and a touch woke it. Only 5 of 7 waking touches pressed nothing on the page: the window was shown again on the touch-down that woke the display, and the panel takes a moment to light up, so a touch made while it was still dark, or the rest of the waking touch, could reach the page. labwc emulates a pointer press for a touch that lands on no surface, and sends later events of that touch to whatever is under the pointer ([src/input/touch.c](https://github.com/labwc/labwc/blob/0.8.3/src/input/touch.c)). The wake now powers the display up on the first input and shows the window again only after 1 second with no input, counted from the lift of the waking touch (swayidle's second `timeout`, [swayidle(1)](https://github.com/swaywm/swayidle/blob/master/swayidle.1.scd)). The re-test is 10 waking touches, none of which may press anything.
   (#238, #239)
5. **Boot to wall display from cold:** with kiosk autostart on, and with the BIOS "After Power Failure" set to "Power On" after a power cut. Time from power to calendar. (#238; for the ARM64 board, its own power-on behaviour, #239)
6. **Persistence on the device:** pairing and snapshot survive a full reboot with the server down on the client's real disk, and the same with the Android Firefox already in use, if the owner wants that path recorded. (#238, #239)
7. **NUC specifics:**
   - the memory fitted, and the kiosk session's real memory use (PSS, not summed RSS) over a day;
   - the I225-V stepping (`lspci -vv`) and link stability over a soak;
   - the BIOS version installed, and whether BIOS 0059 is needed;
   - whether Debian 13's installer picked up `firmware-intel-graphics` and `firmware-iwlwifi` without help.
   (#238)
8. **The same release on both:** whether Debian 13 (or the chosen release) installs and runs the client and server on the ARM64 platform with the same packages, which #240 needs for one supported release on both architectures. (#239)
9. **Mixed pair:** an ARM64 server with the AMD64 wall display, or the reverse, over the LAN, with the client trusting the server's household authority. (#239)

## Sources

Each claim above links its primary source inline. Package versions not linked come from the CI runs' own `dpkg-query` and `apt-cache` output on 2026-12-09. A desk-research claim that the WebKitGTK runtime contradicted is marked where it appears.

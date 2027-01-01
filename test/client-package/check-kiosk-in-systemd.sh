#!/bin/bash
# Kiosk autostart's CI check (spec #90, #235): installs the packaged client in a Debian 13 container whose init is
# systemd, as on a machine of its own with a display manager, and checks from outside what each boot starts:
#
#   1. installed and booted, no kiosk session runs, and the display manager does;
#   2. turned on and booted again, the kiosk session runs with no login, shows the client, and the install check passes
#      with it as the wall display;
#   3. on a 1920x1080 screen, as the reference machine's, with the client started again and no window size saved: in
#      the kiosk session, Firefox's shortcuts for a new window, a new tab and the address bar open nothing, and the
#      kiosk's window is maximized, not full-screen, covering the screen, so that a focused text field in the bottom
#      half brings the on-screen keyboard up above it, with the window shrunk to the space the keyboard leaves and the
#      field in sight above it once scrolled to; with its window saved as maximized, Firefox started again shows the
#      window, covering the screen, with the keyboard coming up above it;
#   4. the client killed, the kiosk shows the wall display again with no manual start; and a client whose Firefox runs
#      and loads its page with no window is ended by the session after 60 seconds and started again, with a line in the
#      journal, and the wall display then has its window (#421);
#   5. the kiosk session powers the display down when the wall page goes dark, wakes it on a touch that reaches no page,
#      and shows the wall display current; it powers it down by itself when the page is silent, and by the idle time saved
#      on its setup screen, 360 minutes when none is saved, while no wall display is paired (#237, #405,
#      kiosk-blanking.ts); a client whose window the blank hides is not started again. Until then the kiosk account's
#      idle time is 0, so the display is never blanked while parts 2 to 4 drive it;
#   6. while the kiosk runs, the machine switches to a console;
#   7. turned off and booted again, no kiosk session runs, and the machine boots to its display manager as before.
#
# With KIOSK_CHECK=hang in its environment, parts 1 and 2 are followed by a Firefox that hangs, in place of the rest
# (#512, kiosk-hang.ts). It waits for minutes at a time, so CI runs it as a job of its own.
#
# The container has no display: its drop-in starts the kiosk session's labwc on a headless output, and has the
# client's Firefox listen for WebDriver BiDi on 127.0.0.1:9222, where this check reads what the kiosk shows. It runs
# from the checkout, with Node, the Node dependencies and Playwright's Firefox installed, against a running server
# whose household is not claimed yet, started with Docker Compose under the project given, and the client package
# built for this machine.
#
# Usage: test/client-package/check-kiosk-in-systemd.sh <client package directory> <server address> <certificate authority file> <Compose project>
#
# The server address is a private one of this machine, as a server's is on a household's network: what Firefox lets the
# wall page send to the client's own page server is checked for such an address.
#
# The certificate authority file must be at a path the container can be given at the same path, as the client's
# setup screen is handed the path.
#
# It runs only on CI's throwaway runners: the container it starts is privileged, boots systemd as its init and opens a
# login session on a console, and on a desktop such a container can take over the machine's own consoles.
set -euo pipefail
if [ "${GITHUB_ACTIONS-}" != true ]; then
  echo "This check boots systemd in a privileged container, and runs only on CI's runners (GITHUB_ACTIONS=true)." >&2
  exit 2
fi
if [ $# -ne 4 ]; then
  echo "Usage: test/client-package/check-kiosk-in-systemd.sh <client package directory> <server address> <certificate authority file> <Compose project>" >&2
  exit 2
fi
packages=$(cd "$1" && pwd)
origin=$2
ca=$3
project=$4
repo=$(cd "$(dirname "$0")/../.." && pwd)
cd "$repo"

name=openskyframe-kiosk-check
image=openskyframe-kiosk-check-debian
account=openskyframe-kiosk
session=openskyframe-client-kiosk.service
bidi=9222
client_pages=http://127.0.0.1:47380

log() { printf '\n=== %s: %s\n' "$(date -u +%T)" "$*"; }
fail() { echo "FAILED: $*" >&2; exit 1; }
# Each command in the container is given a limit, so that nothing waits for ever.
inside() { timeout --signal=TERM --kill-after=10s 600s docker exec "$name" "$@"; }
inside_reading() { timeout --signal=TERM --kill-after=10s 600s docker exec --interactive "$name" "$@"; }
kiosk() { timeout --signal=TERM --kill-after=10s 300s node test/client-package/kiosk-session.ts "$@"; }
# The kiosk shows the page, as "kiosk shows" takes it, in a window. That reads the page alone, which a
# Firefox with no window may have loaded too (#421); the session then starts it again after 60 seconds, so the page is waited for again once labwc lists the window.
kiosk_shows_in_a_window() {
  kiosk shows "$@"
  kiosk window "$bidi" 120 "$in_session"
  kiosk shows "$@"
}
# How many clients the kiosk session has ended since the machine's boot because they showed no window.
clients_without_a_window() { inside sh -c "journalctl _UID=\$(id -u $account) --boot --output cat --no-pager | grep -c '^kiosk-client: labwc listed no window'" || true; }

# The container is given the machine's own consoles, so a login prompt of the runner's on tty1 and the kiosk session would
# be on one terminal, which each hangs up as it starts: the kiosk session's start ended the login prompt, and the runner's
# systemd, which starts that again at once, then ended the kiosk session by SIGHUP, now and then. A wall display's machine
# has one systemd, which keeps the two apart. So the runner's own is stopped, and kept from starting, before the container is.
free_first_console() {
  sudo --non-interactive systemctl mask --runtime getty@tty1.service
  # A runner that has none has none to stop.
  sudo --non-interactive systemctl stop getty@tty1.service || true
  if systemctl --quiet is-active getty@tty1.service; then fail "the runner's login prompt still has the first console"; fi
}

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    inside journalctl --unit "$session" --no-pager --lines 120 || true
    # What the session's programs printed: logind moves them out of the unit into the login session.
    inside sh -c "journalctl _UID=\$(id -u $account) --no-pager --lines 120" || true
    inside loginctl list-sessions --no-legend || true
  fi
  docker rm --force --volumes "$name" >/dev/null 2>&1 || true
  docker image rm "$image" >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT

wait_for_systemd() {
  for _ in $(seq 90); do
    state=$(timeout --signal=TERM --kill-after=5s 10s docker exec "$name" systemctl is-system-running 2>/dev/null) || true
    case $state in running | degraded) return 0 ;; esac
    sleep 1
  done
  fail "systemd did not finish starting in the container"
}
boot() {
  docker restart "$name" >/dev/null
  wait_for_systemd
}

# What the machine's boot does for logins: the default target, the display manager, and whether each is enabled.
login_behaviour() {
  inside systemctl get-default
  inside readlink /etc/systemd/system/display-manager.service || echo "no display manager"
  for unit in stand-in-display-manager.service "$session"; do
    echo "$unit $(inside systemctl is-enabled "$unit" 2>/dev/null || true)"
  done
}
# Whether a process of the kiosk account runs whose command name is the one given.
kiosk_runs() { inside pgrep --uid "$account" --exact "$1" >/dev/null 2>&1; }
no_kiosk_session() {
  if inside systemctl --quiet is-active "$session"; then fail "the kiosk session runs"; fi
  if inside pgrep --exact labwc >/dev/null; then fail "a labwc runs"; fi
  if inside pgrep --exact firefox-esr >/dev/null; then fail "a Firefox runs"; fi
  if inside loginctl list-sessions --no-legend | grep -F "$account"; then fail "the kiosk account has a login session"; fi
  inside systemctl --quiet is-active stand-in-display-manager.service || fail "the display manager does not run"
}

log "a Debian 13 container with systemd as its init, and a display manager it boots to"
docker build --quiet --tag "$image" - <<'DOCKERFILE'
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
ENV DEBIAN_FRONTEND=noninteractive
# procps, wtype, grim, wlr-randr and kbd are the check's own: it finds and kills processes, types in the kiosk session,
# takes screenshots of it, sets the size of its screen and switches consoles with them.
RUN apt-get update && apt-get install --yes --no-install-recommends systemd systemd-sysv dbus login ca-certificates procps wtype grim wlr-randr kbd
# A stand-in for the display manager a desktop machine boots to, enabled as Debian's display managers are.
RUN printf '[Unit]\nDescription=Stand-in display manager\n[Service]\nExecStart=/bin/sleep infinity\n[Install]\nAlias=display-manager.service\nWantedBy=graphical.target\n' \
      >/etc/systemd/system/stand-in-display-manager.service \
 && systemctl enable stand-in-display-manager.service && systemctl set-default graphical.target
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
DOCKERFILE
free_first_console
# On the runner's network, so that the client reaches the server at the address the household would give, and this
# check reaches the kiosk's Firefox.
docker run --detach --name "$name" --privileged --cgroupns=host --volume /sys/fs/cgroup:/sys/fs/cgroup:rw \
  --tmpfs /run --tmpfs /run/lock --network host --shm-size 1g \
  --mount type=bind,src="$packages",dst=/packages,readonly \
  --mount type=bind,src="$(dirname "$ca")",dst="$(dirname "$ca")",readonly \
  "$image" >/dev/null
wait_for_systemd
inside sh -c '. /etc/os-release; echo "$PRETTY_NAME $(uname -m)"; systemctl --version | head -1'

log "install the packaged client"
inside sh -c 'apt-get update -qq && apt-get install --yes -qq --no-install-recommends /packages/*.deb'
inside dpkg-query --show --showformat '${Package} ${Version} ${Architecture}\n' openskyframe-client labwc squeekboard swayidle wlopm wlrctl firefox-esr
before=$(login_behaviour)
echo "$before"

log "1. installed and booted: no kiosk session runs, and the machine boots to its display manager"
boot
no_kiosk_session
test "$(inside openskyframe-client-kiosk-autostart status)" = "Kiosk autostart is off."
test "$(login_behaviour)" = "$before"

log "turn kiosk autostart on"
inside openskyframe-client-kiosk-autostart on
# The container has no display, and the check reads what the kiosk shows through its Firefox.
inside mkdir -p "/etc/systemd/system/$session.d"
inside_reading sh -c "cat >/etc/systemd/system/$session.d/ci.conf" <<CONF
[Service]
Environment=WLR_BACKENDS=headless WLR_HEADLESS_OUTPUTS=1 WLR_RENDERER=pixman WLR_LIBINPUT_NO_DEVICES=1
ExecStart=
ExecStart=/usr/lib/openskyframe-client/kiosk-session --remote-debugging-port=$bidi
CONF
inside systemctl daemon-reload
# The kiosk account's idle time is 0 until part 5, so that a slow part before it cannot have the display blanked and
# the window minimized while it is driven. It is saved as a machine prepared for the kiosk has it, before any server
# address: the first launch still opens the setup screen, which offers it and saves it with the address.
inside su --shell /bin/sh --command 'umask 077 && mkdir -p ~/.config/openskyframe-client && printf "{\"idleMinutes\": 0}\n" >~/.config/openskyframe-client/client.json' "$account"

log "2. booted again: the kiosk session runs with no login and shows the client, and the install check passes against it"
boot
inside systemctl --quiet is-active "$session" || fail "the kiosk session does not run"
if inside systemctl --quiet is-active stand-in-display-manager.service; then fail "the display manager runs beside the kiosk session"; fi
inside loginctl list-sessions --no-legend | grep -F "$account" || fail "the kiosk account has no login session"
kiosk shows "$bidi" "$client_pages" 180
kiosk_runs labwc || fail "labwc does not run as the kiosk account"
uid=$(inside id -u "$account")
inside sh -c "ls /run/user/$uid/wayland-*"
wayland=$(inside sh -c "cd /run/user/$uid && ls wayland-* | grep -v lock | head -1")
printf '#!/bin/sh\nexec node %s/test/client-package/kiosk-session.ts attach %s\n' "$repo" "$bidi" >"$RUNNER_TEMP/kiosk-firefox"
chmod +x "$RUNNER_TEMP/kiosk-firefox"
npm run install-check -- "$origin" --certificate-authority "$ca" --adapter container --compose-project "$project" \
  --packaged-client "$RUNNER_TEMP/kiosk-firefox"
# The install check ends with the display pairing revoked and the client closed: the client the session starts again
# opens the saved server's wall page, which connects with the address handed over and shows a new pairing code (#305).
# Part 3 types into that page, so it waits for it rather than for the connect page that submits itself.
kiosk shows "$bidi" "$origin/wall" 120 "Pair this wall display"

if [ "${KIOSK_CHECK-}" = hang ]; then
  log "a Firefox that hangs is ended and started again, and one that is silent and well is not"
  timeout --signal=TERM --kill-after=10s 2100s node test/client-package/kiosk-hang.ts "$bidi" "$origin" "$ca" "$name" "$project"
  log "PASS"
  exit 0
fi

log "3. on a 1920x1080 screen, the shortcuts for a new window, a new tab and the address bar open nothing, and the on-screen keyboard shows above the wall"
in_session="docker exec --user $account --env XDG_RUNTIME_DIR=/run/user/$uid --env WAYLAND_DISPLAY=$wayland $name"
# The headless output starts at 1280x720, where Firefox maximizes a window it has no saved size for by itself; at
# 1920x1080 it gives the window 1280x972 and ends the maximized state labwc gives it (#90). The client is started again
# on the larger screen with the window size it saved taken away, as on the reference machine's first start.
output=$($in_session wlr-randr | head -1 | cut -d' ' -f1)
$in_session wlr-randr --output "$output" --custom-mode 1920x1080
$in_session wlr-randr | grep -F 'current' || true
firefox=$(inside pgrep --oldest --uid "$account" --exact firefox-esr)
inside kill -KILL "$firefox"
home=$(inside getent passwd "$account" | cut -d: -f6)
inside rm -f "$home/.local/share/openskyframe-client/profile/xulstore.json"
kiosk_shows_in_a_window "$bidi" "$origin/wall" 120 "Pair this wall display"
kiosk shortcuts "$bidi" "$in_session"
# labwc hides its top layer, where squeekboard draws the keyboard, behind a full-screen window (#90).
kiosk_runs squeekboard || fail "squeekboard does not run in the kiosk session"
kiosk keyboard "$bidi" "$in_session"
# A Firefox that saved its window as maximized, as one the session maximized may when it ends, asks for that state
# before the window is first shown when it starts, and a saved maximized state once left the window unshown on ARM64
# (#90). The window is saved so, as Firefox saves it, and the client started again on it; the keyboard part needs the
# window shown, focused, covering the screen and shrunk for the keyboard.
inside su --shell /bin/sh --command "printf '%s\\n' '{\"chrome://browser/content/browser.xhtml\":{\"main-window\":{\"sizemode\":\"maximized\",\"screenX\":\"0\",\"screenY\":\"0\",\"width\":\"1920\",\"height\":\"1080\"}}}' >$home/.local/share/openskyframe-client/profile/xulstore.json" "$account"
inside cat "$home/.local/share/openskyframe-client/profile/xulstore.json"
firefox=$(inside pgrep --oldest --uid "$account" --exact firefox-esr)
inside kill -KILL "$firefox"
kiosk_shows_in_a_window "$bidi" "$origin/wall" 120 "Pair this wall display"
kiosk keyboard "$bidi" "$in_session"

log "4. the client killed: the kiosk shows the wall display again with no manual start"
firefox=$(inside pgrep --oldest --uid "$account" --exact firefox-esr)
inside kill -KILL "$firefox"
kiosk shows "$bidi" "$origin/wall" 120
if inside kill -0 "$firefox" 2>/dev/null; then fail "the killed Firefox still runs"; fi
launcher=$(inside pgrep --oldest --uid "$account" --full 'openskyframe-client/app/src/client/launcher.ts')
firefox=$(inside pgrep --oldest --uid "$account" --exact firefox-esr)
inside kill -KILL "$launcher"
sleep 5
kiosk shows "$bidi" "$origin/wall" 120
if inside kill -0 "$firefox" 2>/dev/null; then fail "the Firefox of the killed launcher still runs"; fi
inside systemctl show --property NRestarts "$session"

log "4, continued. a client whose Firefox runs with no window: the session ends it and starts it again, and the wall display has its window"
kiosk window "$bidi" 120 "$in_session"
# That client may have come after one without a window that this check did not cause (#421). kiosk-client, which looks every
# 2 seconds, gives the next one 60 seconds again only once it has seen this window.
sleep 5
# What makes Firefox start without its window is not known, so the check has it start so by its own means, once: a
# firefox-esr found before Debian's, which runs Debian's with --headless when a file asks for it. That Firefox
# runs, answers WebDriver BiDi and loads its page, and labwc lists no window, which is how the failures are read.
inside_reading sh -c 'cat >/usr/local/bin/firefox-esr && chmod 755 /usr/local/bin/firefox-esr' <<WINDOWLESS
#!/bin/sh
if rm "$home/start-without-window" 2>/dev/null; then exec /usr/bin/firefox-esr --headless "\$@"; fi
exec /usr/bin/firefox-esr "\$@"
WINDOWLESS
before_windowless=$(clients_without_a_window)
inside su --shell /bin/sh --command "touch $home/start-without-window" "$account"
firefox=$(inside pgrep --oldest --uid "$account" --exact firefox-esr)
inside kill -KILL "$firefox"
started=$SECONDS
kiosk shows "$bidi" "$origin/wall" 45
if inside test -e "$home/start-without-window"; then fail "the client was not started without a window, so the check proves nothing"; fi
windowless=$(inside pgrep --oldest --uid "$account" --exact firefox-esr)
listed=$($in_session wlrctl toplevel list) || fail "labwc's windows could not be listed"
if [ -n "$listed" ]; then fail "the client started without a window has one: $listed"; fi
echo "Firefox, process $windowless, shows its page and labwc lists no window."
# The session ends it 60 seconds after its start, or up to 10 later when it does not end as asked.
for _ in $(seq 90); do
  inside kill -0 "$windowless" 2>/dev/null || break
  sleep 1
done
if inside kill -0 "$windowless" 2>/dev/null; then fail "the session did not end the Firefox without a window"; fi
# The next client may run without a window too, which this check did not cause (#421): the session gives it 120 seconds
# and starts another. That is the recovery working, so it is waited for, and reported on the run at the end.
kiosk window "$bidi" 180 "$in_session"
took=$((SECONDS - started))
if [ "$took" -lt 60 ]; then fail "the client without a window was given $took seconds, not 60"; fi
ended=$(($(clients_without_a_window) - before_windowless))
if [ "$ended" -lt 1 ]; then fail "the journal does not say that a client showed no window"; fi
if [ "$ended" -eq 1 ] && [ "$took" -gt 100 ]; then fail "the wall display had its window only $took seconds after the client without one was started"; fi
kiosk shows "$bidi" "$origin/wall" 120
inside rm /usr/local/bin/firefox-esr
echo "Passed: the client without a window was ended and started again, and the wall display had its window $took seconds after the client without one was started (clients ended for having no window: $ended)."

log "5. blank after idle and wake on touch"
# The display is the headless output's, and labwc reports its power through the protocol a real display's goes through.
# The touches are wlrctl's virtual pointer: the headless output has no touchscreen.
timeout --signal=TERM --kill-after=10s 2100s node test/client-package/kiosk-blanking.ts "$bidi" "$RUNNER_TEMP/kiosk-firefox" "$origin" "$ca" "$name"

log "6. while the kiosk runs, the machine switches to a console"
# The documented action is Ctrl+Alt+F2, which labwc turns into a switch to the second console on a machine with a
# display. The container's kiosk has a headless output and no console of its own, so the check makes the same switch.
active=$(inside cat /sys/class/tty/tty0/active)
inside chvt 2
test "$(inside cat /sys/class/tty/tty0/active)" = tty2 || fail "the machine did not switch to the second console"
inside systemctl --quiet is-active "$session" || fail "the kiosk session ended when the machine switched to a console"
inside chvt "${active#tty}"

# The checks above wait for the session to start a client without a window again, so one that they did not cause passes
# them. It is reported on the run, as its cause is not known (#421).
unasked=$(($(clients_without_a_window) - 1))
if [ "$unasked" -gt 0 ]; then
  echo "::warning title=The kiosk's client showed no window::The kiosk session started its client again $unasked time(s) because Firefox ran with no window, which the check had not caused (#421)."
fi

log "turn kiosk autostart off"
inside openskyframe-client-kiosk-autostart off
inside rm -r "/etc/systemd/system/$session.d"
inside systemctl daemon-reload

log "7. booted again: no kiosk session runs, and the machine boots to its display manager as before"
boot
no_kiosk_session
test "$(inside openskyframe-client-kiosk-autostart status)" = "Kiosk autostart is off."
after=$(login_behaviour)
echo "$after"
test "$after" = "$before" || fail "the machine's login behaviour is not what it was before kiosk autostart was turned on"
log "PASS"

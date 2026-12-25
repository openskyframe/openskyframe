#!/bin/bash
# SPIKE #374, throwaway, CI only. Boots the kiosk session as kiosk autostart's CI check does (copied from
# test/client-package/check-kiosk-in-systemd.sh), then runs spike-374/probe.ts against it. Below: the check's own comment.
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
#   4. the client killed, the kiosk shows the wall display again with no manual start;
#   5. the kiosk session blanks the display after the idle time saved on its setup screen, 360 minutes when none is
#      saved, wakes it on a touch that reaches no page, and shows the wall display current; with the idle time 0 it
#      never blanks it (#237, kiosk-blanking.ts). Until then the kiosk account's idle time is 0, so the display is
#      never blanked while parts 2 to 4 drive it;
#   6. while the kiosk runs, the machine switches to a console;
#   7. turned off and booted again, no kiosk session runs, and the machine boots to its display manager as before.
#
# The container has no display: its drop-in starts the kiosk session's labwc on a headless output, and has the
# client's Firefox listen for WebDriver BiDi on 127.0.0.1:9222, where this check reads what the kiosk shows. It runs
# from the checkout, with Node, the Node dependencies and Playwright's Firefox installed, against a running server
# whose household is not claimed yet, started with Docker Compose under the project given, and the client package
# built for this machine.
#
# Usage: spike-374/probe-in-systemd.sh <client package directory> <server address> <certificate authority file> <Compose project>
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
  echo "Usage: spike-374/probe-in-systemd.sh <client package directory> <server address> <certificate authority file> <Compose project>" >&2
  exit 2
fi
packages=$(cd "$1" && pwd)
origin=$2
ca=$3
project=$4
repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo"

name=openskyframe-spike-374
image=openskyframe-spike-374-debian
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


log "turn kiosk autostart on, with the server address and authority saved for the kiosk account, the idle time 0"
inside openskyframe-client-kiosk-autostart on
inside mkdir -p "/etc/systemd/system/$session.d"
inside_reading sh -c "cat >/etc/systemd/system/$session.d/ci.conf" <<CONF
[Service]
Environment=WLR_BACKENDS=headless WLR_HEADLESS_OUTPUTS=1 WLR_RENDERER=pixman WLR_LIBINPUT_NO_DEVICES=1
ExecStart=
ExecStart=/usr/lib/openskyframe-client/kiosk-session --remote-debugging-port=$bidi
CONF
inside systemctl daemon-reload
inside su --shell /bin/sh --command "umask 077 && mkdir -p ~/.config/openskyframe-client && printf '{\"serverAddress\": \"$origin\", \"idleMinutes\": 0}\n' >~/.config/openskyframe-client/client.json" "$account"
home=$(inside getent passwd "$account" | cut -d: -f6)
inside install -o "$account" -g "$account" -m 0600 "$ca" "$home/.config/openskyframe-client/certificate-authority.pem"
inside cat "$home/.config/openskyframe-client/client.json"

log "boot into the kiosk session"
boot
for _ in $(seq 30); do inside systemctl --quiet is-active "$session" && break; sleep 1; done
inside systemctl --quiet is-active "$session" || fail "the kiosk session does not run"
kiosk shows "$bidi" "$origin/wall" 180
inside dpkg-query --show --showformat '${Package} ${Version}\n' firefox-esr labwc squeekboard swayidle wlopm wlrctl libwlroots-0.18 2>/dev/null || true
uid=$(inside id -u "$account")
wayland=$(inside sh -c "cd /run/user/$uid && ls wayland-* | grep -v lock | head -1")
in_session="docker exec --user $account --env XDG_RUNTIME_DIR=/run/user/$uid --env WAYLAND_DISPLAY=$wayland $name"
status=0
timeout --signal=TERM --kill-after=10s 900s node spike-374/probe.ts "$bidi" "$in_session" "$origin" "$name" || status=$?
log "the session's journal"
inside sh -c "journalctl _UID=$uid --no-pager --output cat | grep -E 'spike-374|squeekboard|swayidle|display-power' | tail -80" || true
exit "$status"

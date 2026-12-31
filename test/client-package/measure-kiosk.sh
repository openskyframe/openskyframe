#!/bin/sh
# Runs the measurement harness (test/measurement.ts, spec #91, #249) on a wall display's own machine against its own
# kiosk: the packaged client that the kiosk session runs, on the screen it runs on. Run as root, from a checkout with its
# Node dependencies installed, on a machine with kiosk autostart on, whose kiosk session is running, and against an
# installation that holds the benchmark household.
#
#   sudo --preserve-env=OPENSKYFRAME_ADMINISTRATOR_PASSWORD test/client-package/measure-kiosk.sh \
#     <address> --certificate-authority <file> [--seed <number>] [--minutes <number>] [--record <file>] [--report <file>]
#
# For as long as the harness runs, the kiosk's Firefox listens for it on a debugging port of this machine's loopback,
# which a household's kiosk never opens. A drop-in for the kiosk session's unit asks for it, kept where systemd forgets it
# at the next boot; when the harness ends, however it ends, the drop-in is removed and the kiosk session started again
# without the port. Stopped with Ctrl-C, it has the harness end first, which writes the record of what it measured by then
# and unpairs its wall display. The harness itself runs as the account that called sudo, not as root.
set -eu
session=openskyframe-client-kiosk.service
port=9222
# Another place only in the test of this script.
units=${OPENSKYFRAME_RUNTIME_UNITS:-/run/systemd/system}
checkout=$(cd "$(dirname "$0")/../.." && pwd)

if [ $# -lt 3 ]; then
  echo "Usage: sudo --preserve-env=OPENSKYFRAME_ADMINISTRATOR_PASSWORD test/client-package/measure-kiosk.sh <address> --certificate-authority <file> [--seed <number>] [--minutes <number>] [--record <file>] [--report <file>]" >&2
  exit 2
fi
if [ "$(id -u)" -ne 0 ]; then
  echo "Run measure-kiosk.sh as root, with sudo: it starts the kiosk session again." >&2
  exit 1
fi
if ! systemctl --quiet is-active "$session"; then
  echo "The kiosk session is not running on this machine: turn it on with openskyframe-client-kiosk-autostart on, and start the machine again." >&2
  exit 1
fi
# Before the session is started again, which would take up a request to open the setup screen.
home=$(getent passwd openskyframe-kiosk | cut -d: -f6)
settings=$home/.config/openskyframe-client
if ! grep -q '"serverAddress"' "$settings/client.json" 2>/dev/null; then
  echo "The kiosk's client has no server address yet: set it up on its setup screen, for the installation measured, and run this again." >&2
  exit 1
fi
# An address as the client saves it: the origin, in small letters and without the port that https has anyway.
origin() { sed -n 's#^\([a-z]*://[^/?]*\).*#\1#p' | sed 's#^\(https://.*\):443$#\1#'; }
saved=$(sed -n 's/.*"serverAddress": *"\([^"]*\)".*/\1/p' "$settings/client.json" | origin)
if [ "$saved" != "$(printf '%s\n' "$1" | tr '[:upper:]' '[:lower:]' | origin)" ]; then
  echo "The kiosk's client is set up for another server than the one to be measured." >&2
  exit 1
fi
if [ -e "$settings/setup-requested" ]; then
  echo "The kiosk's client is to open its setup screen at its next start: finish there first, and run this again." >&2
  exit 1
fi
# The Node the packaged client carries, when the machine has none of its own.
PATH=$PATH:/usr/lib/openskyframe-client/node/bin
export PATH

scratch=$(mktemp -d)
harness=
put_back() {
  status=$?
  trap - EXIT
  # What is being ended is not to be cut short by another press of Ctrl-C.
  trap '' INT TERM HUP
  if [ -n "$harness" ]; then
    kill -TERM "$harness" 2>/dev/null || true
    wait "$harness" 2>/dev/null || true
  fi
  rm -rf "$scratch" "$units/$session.d/measurement.conf"
  rmdir "$units/$session.d" 2>/dev/null || true
  systemctl daemon-reload && systemctl restart "$session" \
    || echo "The kiosk session could not be started again. Start the machine again: the debugging port is not opened after that." >&2
  exit "$status"
}
trap put_back EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

mkdir -p "$units/$session.d"
printf '[Service]\nExecStart=\nExecStart=/usr/lib/openskyframe-client/kiosk-session --remote-debugging-port=%s\n' "$port" >"$units/$session.d/measurement.conf"
systemctl daemon-reload
systemctl restart "$session"

# Stands in for the client's launcher: the kiosk session starts the client, and starts it again when the harness closes it.
printf '#!/bin/sh\nexec node "%s/test/client-package/kiosk-session.ts" attach %s\n' "$checkout" "$port" >"$scratch/kiosk"
chmod 0755 "$scratch" "$scratch/kiosk"
set -- node "$checkout/test/measurement.ts" "$@" --kiosk --packaged-client "$scratch/kiosk"
# setpriv becomes the harness, where runuser would stay before it and kill it 2 seconds after it is told to end.
if [ -n "${SUDO_UID:-}" ]; then
  HOME=$(getent passwd "$SUDO_UID" | cut -d: -f6)
  export HOME
  set -- setpriv --reuid="$SUDO_UID" --regid="$SUDO_GID" --init-groups -- "$@"
fi
# Beside this shell and not before it: a shell acts on a signal only once what it waits for in the foreground has ended.
# timeout keeps the harness out of the terminal's reach, so that it is told to end once, by put_back.
timeout --signal=TERM --kill-after=10s 10800s "$@" &
harness=$!
ended=0
wait "$harness" || ended=$?
harness=
exit "$ended"

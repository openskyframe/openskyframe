#!/bin/sh
# Runs the measurement harness (test/measurement.ts, spec #91, #249) on a wall display's own machine against its own
# kiosk: the packaged client that the kiosk session runs, on the screen it runs on. Run as root, from a checkout with its
# Node dependencies installed, on a machine with kiosk autostart on, whose kiosk session is running, and against an
# installation that holds the benchmark household.
#
#   sudo --preserve-env=OPENSKYFRAME_ADMINISTRATOR_PASSWORD test/client-package/measure-kiosk.sh \
#     <address> --certificate-authority <file> [--seed <number>] [--record <file>] [--report <file>]
#
# For as long as the harness runs, the kiosk's Firefox listens for it on a debugging port of this machine's loopback,
# which a household's kiosk never opens. A drop-in for the kiosk session's unit asks for it, kept where systemd forgets it
# at the next boot; when the harness ends, however it ends, the drop-in is removed and the kiosk session started again
# without the port. The harness itself runs as the account that called sudo, not as root.
set -eu
session=openskyframe-client-kiosk.service
port=9222
# Another place only in the test of this script.
units=${OPENSKYFRAME_RUNTIME_UNITS:-/run/systemd/system}
checkout=$(cd "$(dirname "$0")/../.." && pwd)

if [ $# -lt 3 ]; then
  echo "Usage: sudo --preserve-env=OPENSKYFRAME_ADMINISTRATOR_PASSWORD test/client-package/measure-kiosk.sh <address> --certificate-authority <file> [--seed <number>] [--record <file>] [--report <file>]" >&2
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
# The Node the packaged client carries, when the machine has none of its own.
PATH=$PATH:/usr/lib/openskyframe-client/node/bin
export PATH

scratch=$(mktemp -d)
put_back() {
  status=$?
  trap - EXIT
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
set -- node "$checkout/test/measurement.ts" "$@" --packaged-client "$scratch/kiosk"
if [ -n "${SUDO_USER:-}" ]; then set -- runuser -u "$SUDO_USER" -- "$@"; fi
timeout --signal=TERM --kill-after=10s 10800s "$@"

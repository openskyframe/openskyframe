#!/bin/sh
# Stands in for Firefox when the soak test's kiosk adapter (#400) attaches to the kiosk's Firefox on the reference wall
# display from another machine, as `kiosk-session.ts attach` does on the machine itself: it forwards 127.0.0.1:9222
# here to the port on which the debugging-port drop-in of README.md has the kiosk's Firefox listen, on the loopback of
# the wall display's machine only; says, as a Firefox started over WebDriver BiDi does, where it listens once it does;
# and exits once that Firefox has exited, so that a restart of the wall display is the kiosk session starting it again.
# The arguments Playwright gives a Firefox are left out.
#
# Usage: OPENSKYFRAME_WALL_DISPLAY_SSH=root@<wall display address> test/client-package/kiosk-firefox-over-ssh.sh
#
# It is never used on a household's machine, whose kiosk session opens no such port.
set -eu
port=9222
destination=${OPENSKYFRAME_WALL_DISPLAY_SSH:?Set OPENSKYFRAME_WALL_DISPLAY_SSH to the ssh destination of the machine of the wall display}
listening="ss -Hltn 'sport = :$port' | grep -q ."
exec ssh -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=10 -L "127.0.0.1:$port:127.0.0.1:$port" "$destination" \
  "until $listening; do sleep 1; done; echo 'WebDriver BiDi listening on ws://127.0.0.1:$port' >&2; while $listening; do sleep 1; done"

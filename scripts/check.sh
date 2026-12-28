#!/bin/sh
# Runs the check of every group of application tests side by side: sh scripts/check.sh <group>...
# Each is npm run check:<group>, which stops itself at a time limit of its own; there is none around them all (#423). Side
# by side the groups take about as long as the longest of them, in place of the sum of their times (#428). Each group's output is
# kept in a file until the group ends and then printed whole, so that the groups' lines never mix. Every group runs to
# its end, those that failed or ran out of time are named, and the first of them in the order given gives the status.
# A check that is stopped prints what each group had written by its end, so that a failure already there is not lost.
[ "$#" -gt 0 ] || { echo "Usage: sh scripts/check.sh <group>..." >&2; exit 1; }
folder="$(mktemp -d)" || exit 1
trap 'rm -rf "$folder"' EXIT
running=""
unprinted="$*"
# A signal ends the groups too: npm passes the TERM on to the group's timeout, which check:<group> starts with
# exec, and that to the tests.
stop() {
  trap '' HUP INT TERM
  [ -z "$running" ] || kill -TERM $running 2>/dev/null
  wait
  for group in $unprinted; do
    [ ! -f "$folder/$group" ] || cat "$folder/$group"
  done
  exit "$1"
}
# From hold to release a signal is only noted, and stops the check at the release.
stopped=""
hold() {
  trap 'stopped=129' HUP
  trap 'stopped=130' INT
  trap 'stopped=143' TERM
}
release() {
  trap 'stop 129' HUP
  trap 'stop 130' INT
  trap 'stop 143' TERM
  [ -z "$stopped" ] || stop "$stopped"
}
# Held while the groups are being started, as the group just started may not be in the list yet.
hold
echo "check: running side by side: $*"
for group in "$@"; do
  npm run "check:$group" >"$folder/$group" 2>&1 &
  running="$running $!"
done
release
result=0
for group in "$@"; do
  set -- $running
  wait "$1"
  status=$?
  shift
  running="$*"
  # Held until the group is noted as printed, so that stop does not print it again. A Ctrl-C reaches cat too, which
  # ignores it, so as not to end halfway; ended before that, it has printed nothing and leaves the group to stop.
  hold
  if (trap '' HUP INT TERM; exec cat "$folder/$group"); then
    unprinted="${unprinted#"$group"}"
    unprinted="${unprinted# }"
  fi
  release
  [ "$status" -ne 0 ] || continue
  [ "$result" -ne 0 ] || result=$status
  if [ "$status" -eq 124 ]; then
    echo "check: check:$group ran out of time."
  # timeout --kill-after ends with the status of any other kill, 137, but says first that it sends the KILL (--verbose).
  elif [ "$status" -eq 137 ] && grep -q '^timeout: sending signal KILL ' "$folder/$group"; then
    echo "check: check:$group ran out of time and was killed, as it did not stop when asked."
  else
    echo "check: check:$group failed with exit status $status."
  fi
done
exit "$result"

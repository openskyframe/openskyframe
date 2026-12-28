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
# While the groups are being started a signal is only noted, as the group just started may not be in the list yet.
stopped=""
trap 'stopped=129' HUP
trap 'stopped=130' INT
trap 'stopped=143' TERM
echo "check: running side by side: $*"
for group in "$@"; do
  npm run "check:$group" >"$folder/$group" 2>&1 &
  running="$running $!"
done
trap 'stop 129' HUP
trap 'stop 130' INT
trap 'stop 143' TERM
[ -z "$stopped" ] || stop "$stopped"
result=0
for group in "$@"; do
  set -- $running
  wait "$1"
  status=$?
  shift
  running="$*"
  cat "$folder/$group"
  unprinted="${unprinted#"$group"}"
  unprinted="${unprinted# }"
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

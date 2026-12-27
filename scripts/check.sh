#!/bin/sh
# Runs the check of every group of application tests side by side: sh scripts/check.sh <group>...
# Each is npm run check:<group>, which stops itself at a time limit of its own; there is none around them all (#423). Side
# by side the two groups take about two thirds of the time they take one after the other (#428). Each group's output is
# kept in a file until the group ends and then printed whole, so that the groups' lines never mix. Every group runs to
# its end, those that failed or ran out of time are named, and the first of them in the order given gives the status.
[ "$#" -gt 0 ] || { echo "Usage: sh scripts/check.sh <group>..." >&2; exit 1; }
folder="$(mktemp -d)" || exit 1
trap 'rm -rf "$folder"' EXIT
running=""
# A signal ends the groups too: npm passes the TERM on to the group's timeout, which check:<group> starts with
# exec, and that to the tests.
stop() {
  trap '' HUP INT TERM
  [ -z "$running" ] || kill -TERM $running 2>/dev/null
  wait
  exit "$1"
}
trap 'stop 129' HUP
trap 'stop 130' INT
trap 'stop 143' TERM
echo "check: running side by side: $*"
for group in "$@"; do
  npm run "check:$group" >"$folder/$group" 2>&1 &
  running="$running $!"
done
result=0
for group in "$@"; do
  set -- $running
  wait "$1"
  status=$?
  shift
  running="$*"
  cat "$folder/$group"
  [ "$status" -ne 0 ] || continue
  [ "$result" -ne 0 ] || result=$status
  if [ "$status" -eq 124 ]; then
    echo "check: check:$group ran out of time."
  else
    echo "check: check:$group failed with exit status $status."
  fi
done
exit "$result"

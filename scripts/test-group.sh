#!/bin/sh
# Runs one group of tests: sh scripts/test-group.sh <group> [node option]...
# The group's test files are listed in test/groups/<group>.txt, one to a line, sorted (#427), so that branches that each
# add a test file change different lines. They run in one Node process, which takes this shell's place (exec), so signals
# and the exit status, 124 of a timeout around it included, pass through. Node given no file, or one that is not there,
# passes without running it, so a list that is missing or empty or names such a file is refused here.
refuse() {
  echo "test-group: $1" >&2
  exit 1
}
list="test/groups/$1.txt"
shift
[ -f "$list" ] || refuse "there is no list $list"
files=0
while IFS= read -r file || [ -n "$file" ]; do
  [ -n "$file" ] || continue
  [ -f "$file" ] || refuse "$list names $file, which is not there"
  files=$((files + 1))
  set -- "$@" "$file"
done <"$list"
[ "$files" -gt 0 ] || refuse "$list names no test file"
# A group that a signal stops does not pass, which Node alone does not see to (scripts/stopped-group.ts).
folder="$(cd "$(dirname "$0")" && pwd)" || refuse "its own folder cannot be read"
exec node --import "$folder/stopped-group.ts" --test --experimental-test-isolation=none "$@"

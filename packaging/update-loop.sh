# shellcheck shell=sh
# The update loop of every update script, written once for both server installation paths (#354), and the version
# grammar every packaging script and build takes. Each update script sources it: the server package installs it as
# /usr/lib/openskyframe/update-loop.sh, where openskyframe-update reads it, and the Compose path's installation
# directory holds it beside update.sh. Sourcing it defines functions and settings and runs nothing.
#
# The loop asks the update command for the next part of the install step, performs that one part, tells the update
# command the part's result, and asks again, until the update command's last line is "finished:" or "stopped:". The
# order of the parts and every failure branch, the rollback included, are the update command's.
#
# Before calling run_update_loop, the update script defines:
#
#   ask_update_command [--part <part> --result <result>]
#       asks the update command "update --to <version>" with those flags, writing what it prints, its operational log
#       and its own lines, as one stream on standard output, and returns its exit status
#   perform_part stop | install <version> | start | check-health <version> <schema version>
#       performs one part of the install step with the path's own tools, and returns non-zero when the part failed
#   finish_update <exit status>
#       what the path does once the update command's last line is "finished:", before the script exits with its status
#
# and sets update_again, the command that goes on with the update, and update_by_hand, the command that asks the
# update command by hand, without the flags of the last part's result.

# The version grammar: X.Y.Z with an optional "-" pre-release, never "+". It is declared here once, as an extended
# regular expression for a whole line; packaging/version.ts reads it from this line for the release tree, the package
# builds and the release workflow.
version_grammar='[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?'
# A package's version has "~" wherever the version has "-", so that a pre-release sorts before its release.
version_separator='-'
package_version_separator='~'

# The most questions an update asks the update command: more than any update has parts.
update_question_limit=32

# Whether the one argument is a version.
is_version() {
  case $1 in *'
'*) return 1 ;; esac
  printf '%s\n' "$1" | LC_ALL=C grep -Eqx -- "$version_grammar"
}

# The version a package's version carries.
application_version() { printf '%s\n' "$1" | tr "$package_version_separator" "$version_separator"; }

# Whether a line names one part of the install step, written as the update command writes it: the part's name and
# exactly the arguments the part takes, one space apart.
names_part() {
  case $1 in "next-part: "*) ;; *) return 1 ;; esac
  named=$1
  set -f
  # shellcheck disable=SC2086 # The part is split into its name and its arguments.
  set -- ${named#next-part: }
  set +f
  [ "$named" = "next-part: $*" ] || return 1
  case "${1-} $#" in
    "stop 1" | "start 1") ;;
    "install 2") is_version "$2" ;;
    "check-health 3") is_version "$2" && case $3 in '' | *[!0-9]*) false ;; esac ;;
    *) false ;;
  esac
}

run_update_loop() {
  told=
  last_done="nothing yet: the update command was asked for the first part"
  questions=0
  while [ "$questions" -lt "$update_question_limit" ]; do
    questions=$((questions + 1))
    # shellcheck disable=SC2086 # $told is empty or the four words "--part <part> --result <result>".
    answer=$(ask_update_command $told)
    status=$?
    if [ -n "$answer" ]; then printf '%s\n' "$answer"; fi
    last=$(printf '%s\n' "$answer" | tail -n 1)
    case $last in
      "finished: "*)
        finish_update "$status"
        exit "$status" ;;
      "stopped: "*)
        echo "The update command stopped the update: ${last#stopped: }"
        echo "Nothing further was done."
        exit 1 ;;
    esac
    if [ "$status" -ne 0 ] || ! names_part "$last"; then
      # shellcheck disable=SC2154 # The update script sets update_again and update_by_hand.
      {
        echo "The update command did not name a part (exit status $status). Its last line was: ${last:-nothing}"
        echo "Last done: $last_done."
        echo "Nothing further was done. To go on with the update, run the update script again: $update_again"
        echo "To ask the update command by hand: $update_by_hand${told:+ $told}"
      } >&2
      exit 1
    fi
    set -f
    # shellcheck disable=SC2086 # The part is split into its name and its arguments.
    set -- ${last#next-part: }
    set +f
    if perform_part "$@"; then result=succeeded; else result=failed; fi
    echo "The part $1 $result."
    told="--part $1 --result $result"
    last_done="the part $1, which $result"
  done
  echo "The update command named more parts than an update has. Last done: $last_done." >&2
  exit 1
}

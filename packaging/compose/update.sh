#!/bin/sh
# The Compose path's update script. Run it as root on the host, from the installation directory that holds
# compose.yaml and .env, with the version to install:
#
#   sh update.sh <version>
#
# It needs nothing on the host beyond Docker and Compose. It asks the update command, in a one-off container started
# from the server's own service definition, for the next part of the install step, performs that one part through
# Compose, tells the update command the part's result, and asks again, until the update command's last line is
# "finished:" or "stopped:". The order of the parts and every failure branch, the rollback included, are the update
# command's: the script holds none of its own.
#
# The install step of this path, one part at a time, as the script performs each part the update command names:
#
#   stop the server         docker compose stop openskyframe
#   install a version       set OPENSKYFRAME_VERSION=<version> in .env, pulling the version's image if it is not on
#                           the host
#   start the server        docker compose up --detach --wait --wait-timeout 120 openskyframe, which is done only
#                           when the image's own health check passes within the limit: a failed migration is "did
#                           not start"
#   check health            docker compose exec -T openskyframe node src/command.ts health --expect-version <version>
#                           --expect-schema-version <schema version>, in the running server container
#
# The previous version's image stays on the host until the update is completed, so that a rollback can install it
# again, and is removed after.
set -u

service=openskyframe
start_limit=120
default_image=ghcr.io/openskyframe/openskyframe

usage() {
  echo "Usage: sh update.sh <version>, run as root from the installation directory, where <version> is the version to install, such as 0.2.0." >&2
  exit 2
}

[ "$#" -eq 1 ] || usage
to=$1
case $to in
  '' | [!0-9A-Za-z]* | *[!0-9A-Za-z.+_-]*) usage ;;
esac

script=$0
cd "$(dirname "$0")" || exit 1

if [ ! -f .env ]; then
  echo "There is no .env file in $(pwd). Run the update script from the installation directory." >&2
  exit 1
fi

# The last value .env gives a setting, as Compose reads it.
setting() {
  sed -n "s/^$1=//p" .env | tail -n 1
}

image=$(setting OPENSKYFRAME_IMAGE)
image=${image:-$default_image}
previous=$(setting OPENSKYFRAME_VERSION)
if [ -z "$previous" ]; then
  echo ".env names no installed version in OPENSKYFRAME_VERSION. The update was not started." >&2
  exit 1
fi

# The image of a version on the host, pulled if it is not there yet.
image_on_host() {
  docker image inspect "$image:$1" >/dev/null 2>&1 || docker pull "$image:$1" >/dev/null
}

# Records a version in .env as the installed one, replacing the file whole so that it never names half a version.
record_version() {
  cp -p .env .env.updating \
    && sed "s/^OPENSKYFRAME_VERSION=.*/OPENSKYFRAME_VERSION=$1/" .env >.env.updating \
    && mv .env.updating .env
}

if ! image_on_host "$to"; then
  echo "The image of version $to, $image:$to, could not be pulled. The update was not started." >&2
  exit 1
fi

told=
last_done="nothing yet: the update command was asked for the first part"
questions=0
while :; do
  questions=$((questions + 1))
  # The update command writes its operational log on standard output and, when it exits non-zero, its own lines on
  # standard error, after the log: the two are read as one stream, in the order written, whose last line is the
  # update command's.
  # shellcheck disable=SC2016,SC2086 # The container's shell expands "$@"; the result told is flags, one word each.
  answer=$(docker compose run --rm --no-deps -T "$service" sh -c 'exec node src/command.ts "$@" 2>&1' sh update --to "$to" $told)
  status=$?
  [ -n "$answer" ] && printf '%s\n' "$answer"
  last=$(printf '%s\n' "$answer" | tail -n 1)

  part=
  case $status:$last in
    "0:next-part: stop")
      part=stop
      docker compose stop "$service"
      ;;
    "0:next-part: install "*)
      version=${last#next-part: install }
      case $version in
        '' | [!0-9A-Za-z]* | *[!0-9A-Za-z.+_-]*) ;;
        *)
          part=install
          image_on_host "$version" && record_version "$version"
          ;;
      esac
      ;;
    "0:next-part: start")
      part=start
      docker compose up --detach --wait --wait-timeout "$start_limit" "$service"
      ;;
    "0:next-part: check-health "*)
      expected=${last#next-part: check-health }
      expected_version=${expected% *}
      expected_schema=${expected#* }
      case $expected_version:$expected_schema in
        *' '* | :* | *: | *:*[!0-9]*) ;;
        *)
          part=check-health
          docker compose exec -T "$service" node src/command.ts health \
            --expect-version "$expected_version" --expect-schema-version "$expected_schema"
          ;;
      esac
      ;;
    *":finished: "*)
      if [ "$status" -eq 0 ] && [ "$previous" != "$to" ]; then
        docker image rm "$image:$previous" >/dev/null && echo "The image of version $previous was removed from the host."
      fi
      exit "$status"
      ;;
    *":stopped: "*)
      echo "The update command stopped the update: ${last#stopped: }"
      exit 1
      ;;
  esac
  performed=$?

  if [ -z "$part" ]; then
    {
      echo "The update command did not name a part (exit status $status). Its last line was: ${last:-nothing}"
      echo "Last done: $last_done."
      echo "Nothing further was done. To go on with the update, run the update script again: sh $script $to"
      echo "To ask the update command by hand: docker compose run --rm --no-deps -T $service node src/command.ts update --to $to${told:+ $told}"
    } >&2
    exit 1
  fi
  if [ "$performed" -eq 0 ]; then result=succeeded; else result=failed; fi
  echo "The part $part $result."
  told="--part $part --result $result"
  last_done="the part $part, which $result"
  if [ "$questions" -ge 16 ]; then
    echo "The update command named more parts than an update has. Last done: $last_done." >&2
    exit 1
  fi
done

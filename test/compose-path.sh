#!/usr/bin/env bash
# shellcheck disable=SC2016 # The commands run in containers expand their own variables.
# The Compose path in CI (spec #90): an installation from the private-LAN Compose definition (packaging/compose),
# made and checked as an administrator makes it, and updated with its update script. The images are built in CI and
# kept on the host under the image name given, which is a test-only name except when a release publishes the image
# it checked. Run from the checkout, with Docker and jq, as a user who can run sudo without a password.
#
#   test/compose-path.sh build <version> [<test patch>]   build the image of a version, from the checkout with the
#                                                          test patch applied when one is given
#   test/compose-path.sh install <version>                install and start that version, with and then without the
#                                                          optional backup destination, and check its mounts
#   test/compose-path.sh install-check                    run the install check, restarting the container engine
#   test/compose-path.sh soak-rehearsal                   run the soak test's compressed rehearsal, restarting the
#                                                          container engine as the server's machine restart, and then
#                                                          its variant whose wall display is kept from recovering,
#                                                          which must fail naming the interruption
#   test/compose-path.sh measure                          stop the server, generate the benchmark household on a fresh
#                                                          installation of the same version, and run the measurement
#                                                          harness against it, keeping its record beside the installation
#   test/compose-path.sh set-up-backups                   set up backups, as an update needs them
#   test/compose-path.sh install-step <version>           install a version with the install step, by hand
#   test/compose-path.sh update <version> <expected>      run the update script as root without Node, recording what
#                                                          it gives Docker; <expected> is completed or rolled-back
#   test/compose-path.sh reports <version>                the server reports that version and holds the event
#   test/compose-path.sh restore-check                    restore the newest backup archive onto a fresh installation,
#                                                          then copy an archive off it, give it a backup destination,
#                                                          end an unfinished update by hand and reset the administrator
#                                                          password, each with the commands of the backup, restore and
#                                                          update documentation, as it shows them
#
# Settings: IMAGE, the image name; INSTALL, the installation directory; COMPOSE_PROJECT_NAME. On a machine where the
# check may not restart Docker or run sudo, RESTART=service restarts the service instead of the engine, and AS_ROOT=
# runs as the user what CI runs as root, and HOST_PATH replaces the PATH the update script is run with, which
# has no Node on the hosted runners; CI sets none of them.
set -euo pipefail

: "${IMAGE:?Set IMAGE to the image name}" "${INSTALL:?Set INSTALL to the installation directory}"
: "${COMPOSE_PROJECT_NAME:=openskyframe}" "${RESTART:=engine}"
as_root=${AS_ROOT-sudo}
host_path=${HOST_PATH:-/usr/sbin:/usr/bin:/sbin:/bin}
export COMPOSE_PROJECT_NAME
checkout=$(cd "$(dirname "$0")/.." && pwd)
origin=https://127.0.0.1:8443
tls_dir=$INSTALL-tls
backup_dir=$INSTALL-backups
recovery_key_file=$INSTALL-recovery-key
# The fresh installation the restore check restores onto: a directory, a Compose project and volumes of its own.
fresh=$INSTALL-fresh
fresh_tls=$INSTALL-fresh-tls
fresh_backup_dir=$INSTALL-fresh-backups
fresh_project=$COMPOSE_PROJECT_NAME-fresh
# The fresh installation the measurement harness measures, which holds the benchmark household.
measured=$INSTALL-measured
measured_tls=$INSTALL-measured-tls
measured_project=$COMPOSE_PROJECT_NAME-measured
event_title="Install check appointment"

compose_in() { local directory=$1 project=$2; shift 2; (cd "$directory" && COMPOSE_PROJECT_NAME=$project docker compose "$@"); }
compose() { compose_in "$INSTALL" "$COMPOSE_PROJECT_NAME" "$@"; }
measured_compose() { compose_in "$measured" "$measured_project" "$@"; }
fresh_compose() { compose_in "$fresh" "$fresh_project" "$@"; }
setting() { sed -n "s/^$1=//p" "$INSTALL/.env" | tail -n 1; }

# The household's data that an update keeps, as rows: the household, its wall displays and its events, or with
# "events", its calendar and events alone, which a restore keeps too.
household_data() {
  local tables='["household", "wall_display", "native_calendar", "native_calendar_events", "native_calendar_deleted_events"]'
  if [ "${1:-}" = events ]; then tables='["native_calendar", "native_calendar_events", "native_calendar_deleted_events"]'; shift; fi
  "${@:-compose}" exec -T openskyframe node --input-type=module -e '
    import { DatabaseSync } from "node:sqlite";
    const database = new DatabaseSync(process.env.OPENSKYFRAME_DATA_DIR + "/household.sqlite3", { readOnly: true });
    for (const table of '"$tables"') {
      console.log(table, JSON.stringify(database.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()));
    }'
}

# The commands of a block of the backup, restore and update documentation (#104) or of the administrator guide (#260),
# as it shows them.
documented_commands() { (cd "$checkout" && node test/documented-commands.ts "$1" "$2"); }

# Runs a block of commands of the documentation as it shows them, as root in an installation directory, with the
# shell variables given, which the documentation names: documented compose <name> <directory> [<name>=<value>...].
# The Compose project is the one the directory's .env names, as for an administrator.
documented() {
  local runner=$1 name=$2 directory=$3 commands
  shift 3
  commands=$(documented_commands "$runner" "$name")
  printf '\n--- %s, as the documentation shows it, in %s with %s:\n%s\n' "$name" "$directory" "${*:-no variables}" "$commands" >&2
  (cd "$directory" && $as_root env -u COMPOSE_PROJECT_NAME "$@" sh -e -c "$commands")
}

# The files and settings of a new installation from the private-LAN definition, not started yet.
new_installation() {
  local directory=$1 tls=$2 version=$3 project=$4
  mkdir -p "$directory"
  cp "$checkout"/packaging/compose/{compose.yaml,backup-destination.yaml,update.sh,renew-certificate.sh} "$directory/"
  cp "$checkout"/packaging/update-loop.sh "$directory/"
  $as_root install -d -o 1000 -g 1000 -m 0755 "$tls"
  # The settings env.example names, and no tunnel setting.
  sed -e "s|^OPENSKYFRAME_VERSION=.*|OPENSKYFRAME_VERSION=$version|" -e "s|^OPENSKYFRAME_ORIGIN=.*|OPENSKYFRAME_ORIGIN=$origin|" \
    "$checkout/packaging/compose/env.example" >"$directory/.env"
  printf 'COMPOSE_PROJECT_NAME=%s\nOPENSKYFRAME_IMAGE=%s\nOPENSKYFRAME_PUBLISH=127.0.0.1:8443\nOPENSKYFRAME_TLS_DIR=%s\n' \
    "$project" "$IMAGE" "$tls" >>"$directory/.env"
}

build() {
  local version=$1 patch=${2:-}
  if [ -n "$patch" ]; then git -C "$checkout" apply -C1 "$patch"; fi
  local built=0
  # One image for the runner's architecture, with no attestation beside it, so that what is pushed is that image.
  docker build --pull --provenance=false --sbom=false --target runtime --build-arg "OPENSKYFRAME_VERSION_TAG=v$version" \
    --build-arg "OPENSKYFRAME_COMMIT=$(git -C "$checkout" rev-parse HEAD)" --tag "$IMAGE:$version" "$checkout" || built=$?
  if [ -n "$patch" ]; then git -C "$checkout" apply -R -C1 "$patch"; fi
  return "$built"
}

install_path() {
  local version=$1
  new_installation "$INSTALL" "$tls_dir" "$version" "$COMPOSE_PROJECT_NAME"
  $as_root install -d -o 1000 -g 1000 -m 0700 "$backup_dir"
  if grep -i -E 'tunnel|cloudflare' "$INSTALL/.env" | grep -v '^#'; then echo "The installation's .env has a tunnel setting"; exit 1; fi
  if compose --profile setup config --format json | jq -e '[.. | strings | select(test("tunnel|cloudflare"; "i"))] | length > 0'; then
    echo "The private-LAN definition has a tunnel setting or service"
    exit 1
  fi

  compose run --rm certificate-setup set-up-certificates 127.0.0.1
  test -s "$tls_dir/ca.pem"

  # Without the backup destination: the server starts and has none.
  compose up --detach --wait --wait-timeout 120 openskyframe

  # The setup code and the server's log, as the administrator guide shows them. The log never holds the code.
  local code server_log
  code=$(documented compose setup-code "$INSTALL")
  test -n "$code"
  server_log=$(documented compose server-log "$INSTALL")
  grep -F "is available at $origin/" <<<"$server_log"
  if grep -qF "$code" <<<"$server_log"; then echo "The server's log holds the setup code"; exit 1; fi

  compose exec -T openskyframe sh -c 'test -z "${OPENSKYFRAME_BACKUP_DESTINATION:-}" && test ! -e /var/lib/openskyframe-backups'
  compose run --rm --no-deps -T openskyframe sh -c 'test -z "${OPENSKYFRAME_BACKUP_DESTINATION:-}"'

  # With it: the server and a one-off container of its service both write to it.
  printf 'COMPOSE_FILE=compose.yaml:backup-destination.yaml\nOPENSKYFRAME_BACKUP_DIR=%s\n' "$backup_dir" >>"$INSTALL/.env"
  compose up --detach --wait --wait-timeout 120 openskyframe
  compose exec -T openskyframe sh -c 'test "$OPENSKYFRAME_BACKUP_DESTINATION" = /var/lib/openskyframe-backups && test -w /var/lib/openskyframe-backups'
  compose run --rm --no-deps -T openskyframe sh -c 'test "$OPENSKYFRAME_BACKUP_DESTINATION" = /var/lib/openskyframe-backups && test -w /var/lib/openskyframe-backups'

  # The certificate authority's key: in its own volume, which only the one-off setup container mounts.
  compose run --rm --entrypoint sh certificate-setup -c 'test -s "$OPENSKYFRAME_CERTIFICATE_AUTHORITY_DIR/ca.key"'
  local server
  server=$(compose ps --quiet openskyframe)
  if docker inspect --format '{{json .Mounts}}' "$server" \
    | jq -e 'any(.[]; (.Destination | test("certificate-authority")) or (.Name // "" | test("certificate-authority")))' >/dev/null; then
    echo "The server container mounts the certificate authority's volume"
    exit 1
  fi
  compose exec -T openskyframe sh -c '! ls /var/lib/openskyframe-certificate-authority 2>/dev/null && test -z "${OPENSKYFRAME_CERTIFICATE_AUTHORITY_DIR:-}"'
  compose run --rm --no-deps -T openskyframe sh -c '! ls /var/lib/openskyframe-certificate-authority 2>/dev/null && test -z "${OPENSKYFRAME_CERTIFICATE_AUTHORITY_DIR:-}"'
  echo "Version $version is installed and started from the private-LAN definition."
}

install_check() {
  (cd "$checkout" && npm run install-check -- "$origin" --certificate-authority "$tls_dir/ca.pem" \
    --adapter container --compose-project "$COMPOSE_PROJECT_NAME" --restart "$RESTART")
}

# The soak test's compressed rehearsal (spec #91, #257): each kind of interruption the Compose path and a Firefox wall
# display can cause, once, each recovered from, and a pass at the end; then a rehearsal whose wall display never gets
# its network back, which must fail, naming that interruption. The logs are kept beside the installation.
soak_rehearsal() {
  local log=$INSTALL-soak.log prevented=$INSTALL-soak-prevented.log status=0
  local kinds=("client restart" "server restart" "short network loss" "long network loss")
  if [ "$RESTART" = engine ]; then kinds+=("server machine restart"); fi
  rm -f "$log" "$prevented"
  (cd "$checkout" && npm run soak -- "$origin" --certificate-authority "$tls_dir/ca.pem" --adapter container \
    --compose-project "$COMPOSE_PROJECT_NAME" --restart "$RESTART" --rehearsal --log "$log") || status=$?
  if [ "$status" -ne 0 ]; then echo "The soak rehearsal failed, with exit status $status"; exit 1; fi
  for kind in "${kinds[@]}"; do
    grep -E " interruption [0-9]+ \($kind\): recovered [0-9.]+ s after it ended, showing \"Soak event" "$log" >/dev/null \
      || { echo "The soak rehearsal's log has no recovery from a $kind"; exit 1; }
  done
  grep -E "\(long network loss\): ended .*; the wall display showed the disconnected calendar snapshot while it lasted$" "$log" >/dev/null \
    || { echo "The soak rehearsal's long network loss did not show the disconnected calendar snapshot"; exit 1; }
  grep -E " sample server: memory [0-9.]+ MB, storage [0-9.]+ MB$" "$log" >/dev/null || { echo "The soak rehearsal sampled no server"; exit 1; }
  grep -E " sample wall display: memory [0-9.]+ MB, storage [0-9.]+ MB$" "$log" >/dev/null || { echo "The soak rehearsal sampled no wall display"; exit 1; }
  tail -n 1 "$log" | grep -E " result: pass: " >/dev/null || { echo "The soak rehearsal's log does not end with a pass"; exit 1; }
  echo "The soak rehearsal passed."

  status=0
  (cd "$checkout" && npm run soak -- "$origin" --certificate-authority "$tls_dir/ca.pem" --adapter container \
    --compose-project "$COMPOSE_PROJECT_NAME" --restart "$RESTART" --rehearsal --prevent-recovery --log "$prevented") || status=$?
  if [ "$status" -ne 1 ]; then echo "The soak rehearsal kept from recovering ended with exit status $status, not 1"; exit 1; fi
  tail -n 1 "$prevented" | grep -F " result: fail: interruption 1 (short network loss) was not recovered from within 30 s: " >/dev/null \
    || { echo "The soak rehearsal kept from recovering does not end naming the interruption:"; tail -n 1 "$prevented"; exit 1; }
  # Both runs were against one household, which the first claimed and set up: each has titles of its own, and removes its
  # events, the failed one as well (#440).
  local run runs=()
  for run in "$log" "$prevented"; do
    grep -E ' changed: removed "Soak event [0-9]+(, moved)?" at the end of the run$' "$run" >/dev/null || { echo "A soak rehearsal removed no event at its end: $run"; exit 1; }
    if grep -E " could not (remove|turn|unpair) " "$run"; then echo "A soak rehearsal left something of its own in the household"; exit 1; fi
    grep -E ' put back: unpaired the wall displays the run paired: [0-9]+, [0-9]+$' "$run" >/dev/null || { echo "A soak rehearsal left its wall displays paired: $run"; exit 1; }
    runs+=("$(sed -n -E 's/.* changed: created "(Soak event [0-9]+)[0-9]{4}" .*/\1/p' "$run" | sort -u)")
  done
  grep -F ' turned "Allow wall editing" on in the household it claimed' "$log" >/dev/null || { echo "The soak rehearsal did not set up the household it claimed"; exit 1; }
  if grep -F 'turned "Allow wall editing"' "$prevented"; then echo "A soak rehearsal changed a setting of a household it did not claim"; exit 1; fi
  if [ "${runs[0]}" = "${runs[1]}" ]; then echo "Two soak rehearsals titled their events alike: ${runs[0]}"; exit 1; fi
  echo "The soak rehearsal kept from recovering failed, naming the interruption, and both rehearsals removed their events and unpaired their wall displays."
}

# The measurement harness (spec #91, #249) on a fresh installation that holds the benchmark household, generated as an
# administrator generates it, before the server's first start. It fails when an interaction does not complete, and
# never for a time it measured: the run ends after MEASURE_MINUTES, 10 unless set, and the record says how many samples it
# has. The record and its report are kept beside the installation.
measure() {
  local password="benchmark lantern meadow river" seed=91 record=$INSTALL-measurement.json report=$INSTALL-measurement.md
  compose stop openskyframe
  new_installation "$measured" "$measured_tls" "$(setting OPENSKYFRAME_VERSION)" "$measured_project"
  measured_compose run --rm certificate-setup set-up-certificates 127.0.0.1
  measured_compose run --rm --no-deps -T openskyframe node src/command.ts benchmark-household --seed "$seed" <<<"$password"
  measured_compose up --detach --wait --wait-timeout 120 openskyframe
  rm -f "$record" "$report"
  (cd "$checkout" && OPENSKYFRAME_ADMINISTRATOR_PASSWORD=$password npm run measure -- "$origin" \
    --certificate-authority "$measured_tls/ca.pem" --seed "$seed" --minutes "${MEASURE_MINUTES:-10}" --record "$record" --report "$report")
  test -s "$report"
  # The record is of the installation's own version, as the image was built.
  jq --exit-status --arg version "$(setting OPENSKYFRAME_VERSION)" --argjson seed "$seed" \
    '.configuration | .artefactVersion == $version and .datasetSeed == $seed' "$record" >/dev/null || { echo "The measurement record is of another installation"; exit 1; }
}

set_up_backups() {
  (cd "$checkout" && NODE_EXTRA_CA_CERTS="$tls_dir/ca.pem" node test/compose-path.ts set-up-backups "$origin" "$recovery_key_file")
}

reports() {
  local version=$1 reply
  compose exec -T openskyframe node src/command.ts health --expect-version "$version"
  reply=$(curl --silent --show-error --fail --cacert "$tls_dir/ca.pem" "$origin/health")
  jq --exit-status --arg version "$version" '.status == "working" and .version == $version' <<<"$reply"
  household_data | grep -F "\"title\":\"$event_title\"" >/dev/null || { echo "The event the install check created is gone"; exit 1; }
}

# The install step, by hand, as compose.yaml documents it: stop the server, install the version, start the server.
install_step() {
  local version=$1
  compose stop openskyframe
  sed -i "s/^OPENSKYFRAME_VERSION=.*/OPENSKYFRAME_VERSION=$version/" "$INSTALL/.env"
  compose up --detach --wait --wait-timeout 120 openskyframe
  reports "$version"
}

# Runs the update script as root, with Docker and Compose and no Node on its PATH, through a stand-in for docker that
# records each command, with the version .env names and whether the previous version's image is on the host as the
# command is given, while every one-off container of the server's service is inspected as it starts.
update() {
  local version=$1 expected=$2 previous record status=0
  previous=$(setting OPENSKYFRAME_VERSION)
  record=$(mktemp -d)
  mkdir "$record/bin"
  cat >"$record/bin/docker" <<SH
#!/bin/sh
if $(command -v docker) image inspect '$IMAGE:$previous' >/dev/null 2>&1; then previous=present; else previous=absent; fi
printf '%s\t%s\t%s\n' "\$previous" "\$(sed -n 's/^OPENSKYFRAME_VERSION=//p' .env | tail -n 1)" "\$*" >>'$record/given'
exec $(command -v docker) "\$@"
SH
  chmod 0755 "$record/bin/docker"
  : >"$record/given"
  : >"$record/one-offs"
  local before
  before=$(household_data)

  mkfifo "$record/events"
  docker events --filter type=container --filter event=start --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME" \
    --filter label=com.docker.compose.oneoff=True --format '{{.Actor.ID}}' >"$record/events" &
  local events=$!
  while read -r id; do
    docker inspect --format '{{json .}}' "$id" >>"$record/one-offs" 2>/dev/null || echo "{\"gone\":\"$id\"}" >>"$record/one-offs"
  done <"$record/events" &
  local reader=$!
  sleep 1

  local home=/root commands
  if [ -z "$as_root" ]; then home=$HOME; fi
  # The update script is run with the documentation's command, in the installation directory.
  commands=$(documented_commands compose update)
  echo "documented compose update, with version=$version: $commands"
  $as_root env -i "PATH=$record/bin:$host_path" "HOME=$home" "version=$version" sh -c '
    if command -v node; then echo "Node is on the update script'"'"'s PATH"; exit 100; fi
    cd "$1" && exec sh -e -c "$2"' _ "$INSTALL" "$commands" | tee "$record/output" || status=$?
  sleep 2
  kill "$events"
  wait "$reader" || true
  echo "The update script exited with $status. It gave Docker:"
  cat "$record/given"

  local server_settings questions
  server_settings=$(docker inspect --format '{{json .Config.Env}}' "$(compose ps --quiet openskyframe)" | jq -c '[.[] | select(startswith("OPENSKYFRAME_"))] | sort')
  questions=$(grep -c $'\tcompose run --rm --no-deps -T openskyframe sh -c exec node src/command.ts "$@" 2>&1 sh update --to '"$version" "$record/given" || true)
  # Every command the script gave Docker was a question to the update command, a part it named, or an image.
  if grep -v -E $'\t(compose (run --rm --no-deps -T openskyframe sh -c exec node src/command.ts "\$@" 2>&1 sh update --to |stop openskyframe$|up --detach --wait --wait-timeout 120 openskyframe$|exec -T openskyframe node src/command.ts health )|image (inspect|rm) |pull )' "$record/given"; then
    echo "The update script gave Docker a command that is no part of the install step"
    exit 1
  fi
  # Each one-off container was started from the server's service definition, with its settings, data volume and
  # backup destination, and without the certificate authority's volume.
  test "$(wc -l <"$record/one-offs")" -eq "$questions"
  jq -e -s --argjson settings "$server_settings" --arg project "$COMPOSE_PROJECT_NAME" 'all(.[];
    .Config.Labels["com.docker.compose.service"] == "openskyframe"
    and .Config.Labels["com.docker.compose.oneoff"] == "True"
    and ([.Config.Env[] | select(startswith("OPENSKYFRAME_"))] | sort) == $settings
    and any(.Mounts[]; .Type == "volume" and .Name == ($project + "_household") and .Destination == "/var/lib/openskyframe")
    and any(.Mounts[]; .Type == "bind" and .Destination == "/var/lib/openskyframe-backups" and .RW)
    and all(.Mounts[]; (.Name // "" | test("certificate-authority") | not) and (.Destination | test("certificate-authority") | not)))' \
    "$record/one-offs" >/dev/null || { echo "A one-off container was not started from the server's service definition:"; cat "$record/one-offs"; exit 1; }
  # When the update command named check health, it ran in the running server container, and its result was told.
  if grep -q $'\tcompose exec -T openskyframe node src/command.ts health ' "$record/given"; then
    grep -A1 $'\tcompose exec -T openskyframe node src/command.ts health ' "$record/given" | tail -n 1 \
      | grep -E -- '--part check-health --result (succeeded|failed)$' >/dev/null
  fi
  # The previous version's image was on the host at every moment of the run, until the update command's last line.
  local last_question
  last_question=$(grep -n $'\tcompose run ' "$record/given" | tail -n 1 | cut -d: -f1)
  if head -n "$last_question" "$record/given" | grep -v '^present'; then echo "The previous version's image was not on the host"; exit 1; fi

  case $expected in
    completed)
      test "$status" -eq 0
      grep -x "finished: .*" "$record/output" >/dev/null
      # .env named the previous version until the update command named the install of the new one, and the new
      # one after; the previous version's image was removed after the last line, and only then.
      awk -F '\t' -v previous="$previous" -v version="$version" '
        index($3, "--part install --result succeeded") { installed = 1 }
        installed { if ($2 != version) exit 1; next }
        { if ($2 != previous) exit 1 }' "$record/given"
      tail -n +"$((last_question + 1))" "$record/given" | cut -f3 | grep -x "image rm $IMAGE:$previous" >/dev/null
      if docker image inspect "$IMAGE:$previous" >/dev/null 2>&1; then echo "The previous version's image is still on the host"; exit 1; fi
      test "$(setting OPENSKYFRAME_VERSION)" = "$version"
      reports "$version"
      (cd "$checkout" && NODE_EXTRA_CA_CERTS="$tls_dir/ca.pem" node test/compose-path.ts updates "$origin") | tee "$record/updates"
      grep -F "An update from version $previous at schema version" "$record/updates" \
        | grep -F " to version $version at schema version" | grep -F "was completed" >/dev/null
      ;;
    rolled-back)
      test "$status" -ne 0
      grep -x "finished: .*" "$record/output" >/dev/null
      docker image inspect "$IMAGE:$previous" >/dev/null
      test "$(setting OPENSKYFRAME_VERSION)" = "$previous"
      reports "$previous"
      test "$(household_data)" = "$before" || { echo "The household's data changed in an update that was rolled back"; exit 1; }
      (cd "$checkout" && NODE_EXTRA_CA_CERTS="$tls_dir/ca.pem" node test/compose-path.ts updates "$origin") | tee "$record/updates"
      grep -F "was rolled back" "$record/updates" >/dev/null
      ;;
    *) echo "Expected completed or rolled-back, not $expected"; exit 2 ;;
  esac
  echo "The update to version $version ended as expected: $expected."
}

# As the administrator of the installation in a directory, with its certificate authority file: an action of
# test/compose-path.ts.
administration() { (cd "$checkout" && NODE_EXTRA_CA_CERTS="$1" node test/compose-path.ts "$2" "$origin"); }

# A restore onto a fresh server (#104), as the documentation shows it: the newest backup archive of the installation,
# copied off it, restored with its recovery key onto a fresh installation of the same version, which issues a
# certificate of its own; then, on the restored installation, the health and diagnostics commands, an archive copied
# off from the default backup destination, a backup destination of its own, and an unfinished update, left as a power
# cut leaves one and ended by hand, completed and then rolled back, and the administrator password reset.
restore_check() {
  local version archive events newest updates
  version=$(setting OPENSKYFRAME_VERSION)
  events=$(household_data events)
  archive=$($as_root ls -t "$backup_dir" | grep -E '^openskyframe-[a-z-]+-[0-9TZ.-]+\.sqlite3\.gz\.age$' | head -n 1)
  test -n "$archive" || { echo "The installation has no backup archive to restore"; exit 1; }
  echo "Restoring $archive onto a fresh installation of version $version."
  # The installation is stopped, as a lost server is; the archive is copied off it, into the fresh installation's directory.
  compose stop openskyframe
  new_installation "$fresh" "$fresh_tls" "$version" "$fresh_project"
  $as_root install -m 0600 "$backup_dir/$archive" "$fresh/$archive"

  documented compose issue-certificate "$fresh" address=127.0.0.1
  test -s "$fresh_tls/ca.pem"
  if cmp -s "$tls_dir/ca.pem" "$fresh_tls/ca.pem"; then echo "The fresh installation has the old certificate authority"; exit 1; fi
  documented compose restore "$fresh" "archive=$archive" <"$recovery_key_file"
  fresh_compose exec -T openskyframe node src/command.ts health --expect-version "$version"
  test "$(household_data events fresh_compose)" = "$events" || { echo "The restored household does not hold the events of the archive"; exit 1; }
  administration "$fresh_tls/ca.pem" restored

  documented compose health "$fresh" | tee "$fresh/health.txt"
  grep -F "OpenSkyframe $version is working" "$fresh/health.txt"
  documented compose diagnostics "$fresh" | tee "$fresh/diagnostics.txt"
  grep -F "Application version: $version" "$fresh/diagnostics.txt"
  grep -A3 -F "== Last restore ==" "$fresh/diagnostics.txt" | grep -F "Outcome: restored"

  # An archive in the default backup destination, copied off with the documentation's commands.
  administration "$fresh_tls/ca.pem" back-up-now
  newest=$(fresh_compose exec -T openskyframe ls -t /var/lib/openskyframe/household/backups | head -n 1)
  documented compose copy-off "$fresh" "archive=$newest"
  test "$($as_root head -n 1 "$fresh/$newest")" = age-encryption.org/v1 || { echo "The archive copied off is not a backup archive"; exit 1; }

  # A backup destination, set as the documentation shows, confirmed and written to.
  documented compose use-destination "$fresh" "backup_dir=$fresh_backup_dir"
  administration "$fresh_tls/ca.pem" use-destination
  administration "$fresh_tls/ca.pem" back-up-now
  $as_root find "$fresh_backup_dir" -name 'openskyframe-on-demand-*.sqlite3.gz.age' | grep .

  # An update left unfinished, as a power cut leaves one: prepared, with the update hold placed, and never ended.
  # Completed by hand with the version running, as the documentation shows.
  fresh_compose stop openskyframe
  fresh_compose run --rm --no-deps -T openskyframe node src/command.ts prepare-update
  fresh_compose up --detach --wait --wait-timeout 120 openskyframe
  documented compose complete-update "$fresh"
  updates=$(administration "$fresh_tls/ca.pem" updates)
  echo "$updates"
  grep -F "to version $version" <<<"$updates" | grep -F "was completed"
  # Left unfinished again, and rolled back by hand.
  fresh_compose stop openskyframe
  fresh_compose run --rm --no-deps -T openskyframe node src/command.ts prepare-update
  documented compose roll-back-update "$fresh"
  updates=$(administration "$fresh_tls/ca.pem" updates)
  echo "$updates"
  grep -F "was rolled back" <<<"$updates" | grep -F "The update was interrupted, and the administrator rolled it back."
  fresh_compose exec -T openskyframe node src/command.ts health --expect-version "$version"
  test "$(household_data events fresh_compose)" = "$events" || { echo "The household's events changed in the update ended by hand"; exit 1; }

  # The administrator password, forgotten and reset, with spaces at its ends and characters outside ASCII. It comes last,
  # since what comes before signs in with the install check's password.
  local new_password="  Größe orchard ladder 日本 "
  printf '%s\n' "$new_password" | documented compose reset-administrator-password "$fresh" | tee "$fresh/password-reset.txt"
  grep -F "step=reset-administrator-password outcome=reset" "$fresh/password-reset.txt"
  if grep -F "orchard" "$fresh/password-reset.txt"; then echo "The command shows the new password"; exit 1; fi
  printf '%s\n' "$new_password" | administration "$fresh_tls/ca.pem" password-reset
  test "$(household_data events fresh_compose)" = "$events" || { echo "The household's events changed in the reset"; exit 1; }
  echo "The backup archive was restored onto a fresh installation, and the documentation's commands did what it says."
}

# Removes the installation: its containers, volumes and network, found by the Compose project's label, its images
# and its directories.
remove() {
  local project
  for project in "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME" "label=com.docker.compose.project=$fresh_project" \
    "label=com.docker.compose.project=$measured_project"; do
    docker ps --all --quiet --filter "$project" | xargs -r docker rm --force || true
    docker volume ls --quiet --filter "$project" | xargs -r docker volume rm || true
    docker network ls --quiet --filter "$project" | xargs -r docker network rm || true
  done
  docker image ls --format '{{.Repository}}:{{.Tag}}' "$IMAGE" | xargs -r docker image rm || true
  $as_root rm -rf "$INSTALL" "$tls_dir" "$backup_dir" "$recovery_key_file" "$fresh" "$fresh_tls" "$fresh_backup_dir" \
    "$measured" "$measured_tls" "$INSTALL-measurement.json" "$INSTALL-measurement.md"
}

command=${1:-}
shift || true
case $command in
  build) build "$@" ;;
  install) install_path "$@" ;;
  install-check) install_check ;;
  soak-rehearsal) soak_rehearsal ;;
  measure) measure ;;
  set-up-backups) set_up_backups ;;
  install-step) install_step "$@" ;;
  update) update "$@" ;;
  reports) reports "$@" ;;
  restore-check) restore_check ;;
  remove) remove ;;
  *) sed -n '2,/^set -euo/p' "$0" | sed '$d'; exit 2 ;;
esac

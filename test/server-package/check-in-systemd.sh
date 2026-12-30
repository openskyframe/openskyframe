#!/bin/bash
# The server package's CI check (spec #90, #233): installs the native server package in a Debian 13 container whose
# init is systemd, as on a machine of its own, and checks every path from outside: the setup command, the install
# check with the service adapter, start at boot, restart after a failure, the service account and its confinement,
# the certificate authority's key, a removal and reinstallation, a purge, the install step, and updates with the
# update script, one completed and two rolled back; then a restore onto the purged machine, a fresh server, and on it
# the health and diagnostics commands, an archive copied off, a backup destination, an unfinished update ended by
# hand and the administrator password reset, each with the commands of the backup, restore and update documentation as it shows them (#104). It is run
# from the checkout, with Node, the Node dependencies and
# Playwright's Firefox installed, against the packages packaging/packages.ts built.
#
# Usage: test/server-package/check-in-systemd.sh <packages directory> <output directory>
#
# The server listens on port 8443, published on this machine's 127.0.0.1, unless OPENSKYFRAME_CHECK_PORT names another.
#
# It runs only on CI's throwaway runners: the container it starts is privileged and boots systemd as its init, and on
# a desktop such a container can take over the machine's own consoles.
set -euo pipefail
if [ "${GITHUB_ACTIONS-}" != true ]; then
  echo "This check boots systemd in a privileged container, and runs only on CI's runners (GITHUB_ACTIONS=true)." >&2
  exit 2
fi
if [ $# -ne 2 ]; then
  echo "Usage: test/server-package/check-in-systemd.sh <packages directory> <output directory>" >&2
  exit 2
fi
packages=$(cd "$1" && pwd)
mkdir -p "$2"
out=$(cd "$2" && pwd)
repo=$(cd "$(dirname "$0")/../.." && pwd)
cd "$repo"

name=openskyframe-package-check
image=openskyframe-package-check-debian
port=${OPENSKYFRAME_CHECK_PORT:-8443}
origin=https://127.0.0.1:$port
ca="$out/ca.pem"
first=0.1.0-ci.1 second=0.1.0-ci.2 third=0.1.0-ci.3
failing_migration=0.1.0-ci.4-failing-migration failing_health_check=0.1.0-ci.4-failing-health-check
data=/var/lib/openskyframe
cache=/var/cache/openskyframe/packages
key_file="$data/integration-secrets.key"
destination=/srv/openskyframe-backups

log() { printf '\n=== %s: %s\n' "$(date -u +%T)" "$*"; }
fail() { echo "FAILED: $*" >&2; exit 1; }
. test/server-package/journal.sh
# Each command in the container is given a limit, so that nothing waits for ever.
inside() { timeout --signal=TERM --kill-after=10s 600s docker exec "$name" "$@"; }
# A command in the container that reads its standard input: docker exec passes the input on only with --interactive,
# and without it the command reads nothing.
inside_reading() { timeout --signal=TERM --kill-after=10s 600s docker exec --interactive "$name" "$@"; }
installed_package() { echo "/packages/$(basename "$(ls "$packages"/openskyframe_"${1//-/\~}"_*.deb)")"; }
administration() { node test/server-package/administration.ts "$origin" "$ca" "$@"; }
# Runs a block of commands of the backup, restore and update documentation (#104) or of the administrator guide (#260)
# as it shows them, as root in the container's /root, with the shell variables given, which the documentation names,
# and this check's standard input:
# documented native <name> [<name>=<value>...].
documented() {
  local runner=$1 block=$2 commands variable
  shift 2
  commands=$(node test/documented-commands.ts "$runner" "$block")
  local settings=()
  for variable in "$@"; do settings+=(--env "$variable"); done
  printf '\n--- %s, as the documentation shows it, with %s:\n%s\n' "$block" "${*:-no variables}" "$commands" >&2
  timeout --signal=TERM --kill-after=10s 600s docker exec --interactive --workdir /root "${settings[@]}" "$name" sh -e -c "$commands"
}

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then inside journalctl --unit openskyframe.service --no-pager --lines 80 || true; fi
  docker rm --force --volumes "$name" >/dev/null 2>&1 || true
  docker image rm "$image" >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT

wait_for_systemd() {
  for _ in $(seq 90); do
    # Degraded is enough: a container cannot load kernel modules, and nothing of the server needs it to.
    state=$(timeout --signal=TERM --kill-after=5s 10s docker exec "$name" systemctl is-system-running 2>/dev/null) || true
    case $state in running | degraded) return 0 ;; esac
    sleep 1
  done
  fail "systemd did not finish starting in the container"
}

# The health reply's version, read from outside over HTTPS that trusts only the household's certificate authority,
# once the server answers, within the seconds given.
answering_version() {
  local within=$1 reply
  for _ in $(seq "$within"); do
    if reply=$(curl --silent --fail --cacert "$ca" --max-time 5 "$origin/health" 2>/dev/null); then
      jq --raw-output .version <<<"$reply"
      return 0
    fi
    sleep 1
  done
  return 1
}

# Every event of the household as the database holds it, read as the service account with the bundled Node.
events() {
  inside runuser -u openskyframe -- /usr/lib/openskyframe/node/bin/node --input-type=module --eval '
    import { DatabaseSync } from "node:sqlite";
    const database = new DatabaseSync("/var/lib/openskyframe/household.sqlite3", { readOnly: true });
    console.log(JSON.stringify(database.prepare("SELECT * FROM native_calendar_events ORDER BY id").all()));'
}

key_file_state() { inside stat --format '%a %U %G %s' "$key_file"; inside sha256sum "$key_file"; }

no_npm_and_no_container_runtime() {
  inside sh -ec '
    for tool in npm npx corepack yarn node nodejs docker podman containerd runc crun; do
      if command -v "$tool"; then echo "Unexpected on the target: $tool"; exit 1; fi
    done
    if dpkg-query --show --showformat "\${Package} \${Status}\n" nodejs npm docker.io docker-ce podman containerd runc 2>/dev/null | grep "install ok installed"; then exit 1; fi
    if find / -xdev -name node_modules -print -quit | grep .; then echo "Unexpected node_modules on the target"; exit 1; fi'
}

log "a Debian 13 container with systemd as its init"
docker build --quiet --tag "$image" - <<'DOCKERFILE'
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install --yes --no-install-recommends systemd systemd-sysv dbus ca-certificates nftables
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
DOCKERFILE
docker run --detach --name "$name" --privileged --cgroupns=host --volume /sys/fs/cgroup:/sys/fs/cgroup:rw \
  --tmpfs /run --tmpfs /run/lock --publish "127.0.0.1:$port:$port" "$image" >/dev/null
wait_for_systemd
inside sh -c '. /etc/os-release; echo "$PRETTY_NAME $(uname -m)"; systemctl --version | head -1'
docker cp "$packages" "$name:/packages"

log "the packages: built from the release tree, holding nothing of a household and no npm"
for file in $(inside sh -c 'ls /packages/*.deb'); do
  inside dpkg-deb --field "$file" Package Version Architecture Depends
  listing=$(inside dpkg-deb --contents "$file")
  if grep -E '\./var/|integration-secrets\.key|household\.sqlite3|/npm|node_modules' <<<"$listing"; then fail "$file holds what no package may"; fi
  grep -q '\./usr/lib/openskyframe/app/src/server\.ts$' <<<"$listing" || fail "$file does not hold the release tree"
done


log "install version $first"
inside apt-get install --yes --no-install-recommends "$(installed_package "$first")"
no_npm_and_no_container_runtime
if [ "$port" != 8443 ]; then inside sed -i "s/^OPENSKYFRAME_PORT=.*/OPENSKYFRAME_PORT=$port/" /etc/openskyframe/openskyframe.env; fi

log "the setup command prints the HTTPS address and the command that shows the setup code, not the code"
inside openskyframe-setup 127.0.0.1 | tee "$out/setup.txt"
grep -F "OpenSkyframe is running at $origin/ and starts at boot." "$out/setup.txt"
grep -F "openskyframe setup-code" "$out/setup.txt"
code=$(documented native setup-code)
test -n "$code" || fail "the setup-code command, as the administrator guide shows it, showed no code"
if grep -qF "$code" "$out/setup.txt"; then fail "the setup command printed the setup code"; fi
server_log=$(documented native server-log)
grep -F "is available at $origin/" <<<"$server_log"
journal_lacks "$code" "the server's log holds the setup code"
docker cp "$name:/etc/openskyframe/tls/ca.pem" "$ca"
test "$(answering_version 30)" = "$first"

log "the install check with the service adapter"
npm run install-check -- "$origin" --certificate-authority "$ca" --adapter service --through "docker exec $name"
if inside test -e "$data/setup-code.txt"; then fail "the setup code file is still there after the first administrator was claimed"; fi
if inside openskyframe setup-code; then fail "the setup-code command still shows a code"; fi
journal_lacks "$code" "the server's log holds the setup code after the first administrator was claimed with it"
installed_events=$(events)
grep -qF '"title":"Install check appointment"' <<<"$installed_events" || fail "the install check's event is not in the household database"

log "everyone but one device kept from the server, as the administrator guide shows it, and let in again"
# This machine reaches the published port from the container network's gateway, so that is the device named. The first
# block names another device, as a mistyped address does, and the second corrects it.
this_machine=$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}' "$name")
test -n "$this_machine" || fail "the container's network names no gateway"
documented native block-others device=192.0.2.1 "port=$port"
if answering_version 2; then fail "a device that is kept out still reaches the server"; fi
if documented native block-others device= "port=$port"; then fail "the block was accepted without a device"; fi
documented native block-others "device=$this_machine" "port=$port"
inside systemctl restart openskyframe.service
test "$(answering_version 30)" = "$first" || fail "the device the block names does not reach the server"
documented native block-others device=192.0.2.1 "port=$port"
if answering_version 2; then fail "a device that is kept out again still reaches the server"; fi
documented native unblock-others
test "$(answering_version 30)" = "$first"

log "the server runs as the unprivileged service account, and no other account reads the data directory"
pid=$(inside systemctl show --property MainPID --value openskyframe.service)
test "$(inside stat --format %U "/proc/$pid")" = openskyframe
inside id openskyframe
test "$(inside id -u openskyframe)" -ne 0
test "$(inside stat --format '%a %U' "$data")" = "700 openskyframe"
if inside runuser -u nobody -- ls "$data"; then fail "another unprivileged account lists the data directory"; fi
if inside runuser -u nobody -- cat "$data/household.sqlite3" >/dev/null; then fail "another unprivileged account reads the household database"; fi

log "the certificate authority's key is root's alone"
test "$(inside stat --format '%a %U' /etc/openskyframe/certificate-authority/ca.key)" = "600 root"
if inside runuser -u openskyframe -- cat /etc/openskyframe/certificate-authority/ca.key >/dev/null; then fail "the service account reads the certificate authority's key"; fi
if inside nsenter --target "$pid" --mount -- runuser -u openskyframe -- ls /etc/openskyframe/certificate-authority; then fail "the certificate authority's directory is visible to the server"; fi

log "an owner-only file in the data directory, as the integration secret store's key file is, stays the service account's"
inside nsenter --target "$pid" --mount -- runuser -u openskyframe -- sh -c "umask 077 && head -c 32 /dev/urandom >$key_file"
key_state=$(key_file_state)
echo "$key_state"
grep -q '^600 openskyframe openskyframe 32$' <<<"$key_state"
if inside runuser -u nobody -- cat "$key_file" >/dev/null; then fail "another unprivileged account reads the key file"; fi

log "a restart of the container: the server answers again without a manual start"
docker restart "$name" >/dev/null
wait_for_systemd
test "$(answering_version 90)" = "$first"
inside systemctl is-active openskyframe.service

log "the server process killed: systemd starts it again"
pid=$(inside systemctl show --property MainPID --value openskyframe.service)
# Through the shell's kill: the slim image has no kill program, as it holds no procps.
inside sh -c 'kill -KILL "$1"' kill "$pid"
sleep 3
test "$(answering_version 90)" = "$first"
test "$(inside systemctl show --property MainPID --value openskyframe.service)" != "$pid"
inside systemctl show --property NRestarts openskyframe.service

log "without a backup destination, the unit lets the server write to the data directory and nowhere else"
test "$(inside systemctl show --property ReadWritePaths --value openskyframe.service)" = "$data"
test "$(inside systemctl show --property ProtectSystem --value openskyframe.service)" = strict
inside install -d -m 0700 -o openskyframe -g openskyframe "$destination"
pid=$(inside systemctl show --property MainPID --value openskyframe.service)
for probe in "$destination/probe" /etc/openskyframe/tls/probe; do
  if inside nsenter --target "$pid" --mount -- runuser -u openskyframe -- touch "$probe"; then fail "the server can write $probe"; fi
done
inside nsenter --target "$pid" --mount -- runuser -u openskyframe -- touch "$data/probe"
inside rm "$data/probe"

log "with the backup destination set, the server writes to it under the unit's confinement"
administration set-up-backups "$out/recovery-key"
inside sh -c "echo OPENSKYFRAME_BACKUP_DESTINATION=$destination >>/etc/openskyframe/openskyframe.env"
# Restarted with the setting but without the setup command, the unit still keeps the server from writing there.
inside systemctl restart openskyframe.service
if administration use-destination; then fail "the server wrote to the backup destination without the setup command's drop-in"; fi
inside openskyframe-setup 127.0.0.1
inside systemctl show --property ReadWritePaths --value openskyframe.service
administration use-destination
administration back-up-now
inside find "$destination" -name '*.age' -user openskyframe | grep .

log "removed, the package leaves the data; installed again and set up, the server holds the event"
inside apt-get remove --yes openskyframe
inside test -d "$data"
test "$(key_file_state)" = "$key_state"
inside apt-get install --yes --no-install-recommends "$(installed_package "$first")"
test "$(key_file_state)" = "$key_state"
inside openskyframe-setup 127.0.0.1
test "$(answering_version 30)" = "$first"
test "$(events)" = "$installed_events"

log "the install step: stop the server, install version $second, start it"
inside /usr/lib/openskyframe/install-step stop
if answering_version 3; then fail "the server answers after the install step's stop"; fi
inside /usr/lib/openskyframe/install-step install "$(installed_package "$second")"
if answering_version 3; then fail "the server answers after the install step's install, before its start"; fi
inside /usr/lib/openskyframe/install-step start
test "$(answering_version 5)" = "$second"
test "$(events)" = "$installed_events"

# The update command, as the update script runs it, recorded with whether the cache held the package of the version
# installed when the update started, at the moment of each question.
record_cache_at_each_question() {
  inside_reading sh -c "cat >/usr/local/bin/openskyframe" <<SH
#!/bin/sh
if [ "\$1" = update ]; then
  if [ -f "$cache/openskyframe_$1.deb" ]; then echo kept; else echo missing; fi >>/run/cache-at-each-question
fi
exec /usr/bin/openskyframe "\$@"
SH
  inside chmod 0755 /usr/local/bin/openskyframe
  inside grep -qF 'exec /usr/bin/openskyframe' /usr/local/bin/openskyframe || fail "the recording update command was not written"
  inside rm -f /run/cache-at-each-question
}
cache_kept_at_each_question() {
  inside cat /run/cache-at-each-question
  test "$(inside sort -u /run/cache-at-each-question)" = kept
}

log "the update script: version $second to version $third"
record_cache_at_each_question "$second"
documented native update-first "package=$(installed_package "$third")" "installed_package=$(installed_package "$second")" | tee "$out/update.txt"
cache_kept_at_each_question
test "$(answering_version 5)" = "$third"
administration updates | tee "$out/updates.txt"
grep -F "from version $second" "$out/updates.txt" | grep -F "to version $third" | grep -F "was completed"
test "$(events)" = "$installed_events"
test "$(inside stat --format '%a %U' "$cache")" = "700 root"
test "$(inside ls "$cache")" = "openskyframe_$third.deb"

# rolled_back <version> <reason text>: an update to a test build with an injected fault ends rolled back.
rolled_back() {
  record_cache_at_each_question "$third"
  if documented native update "package=$(installed_package "$1")" | tee "$out/update-$1.txt"; then fail "the update to $1 was completed"; fi
  cache_kept_at_each_question
  test "$(answering_version 5)" = "$third"
  administration updates | tee "$out/updates-$1.txt"
  grep -F "from version $third" "$out/updates-$1.txt" | grep -F "was rolled back" | grep -F "$2"
  test "$(events)" = "$installed_events"
  test "$(inside ls "$cache")" = "openskyframe_$third.deb"
}

log "an update to a build whose migration fails: the new version does not start, and the update is rolled back"
rolled_back "$failing_migration" "The new version did not start, or one of its migrations failed."
log "an update to a build that fails its health check: the update is rolled back"
rolled_back "$failing_health_check" "The new version failed its health check."
no_npm_and_no_container_runtime

log "the newest backup archive, copied off the server before it is lost"
archive=$(inside ls -t "$destination" | grep -E '^openskyframe-[a-z-]+-[0-9TZ.-]+\.sqlite3\.gz\.age$' | head -n 1)
test -n "$archive" || fail "the backup destination holds no backup archive"
docker cp "$name:$destination/$archive" "$out/$archive"

log "purged, the package removes the data directory"
inside apt-get purge --yes openskyframe
if inside test -e "$data"; then fail "the data directory is still there after the purge"; fi

log "a fresh server: the package installed, and the archive restored onto it and set up as the documentation shows"
inside apt-get install --yes --no-install-recommends "$(installed_package "$third")"
if [ "$port" != 8443 ]; then inside sed -i "s/^OPENSKYFRAME_PORT=.*/OPENSKYFRAME_PORT=$port/" /etc/openskyframe/openskyframe.env; fi
docker cp "$out/$archive" "$name:/root/$archive"
documented native restore "archive=$archive" address=127.0.0.1 <"$out/recovery-key"
docker cp "$name:/etc/openskyframe/tls/ca.pem" "$ca"
test "$(answering_version 30)" = "$third"
test "$(events)" = "$installed_events" || fail "the restored household does not hold the events of the archive"
administration restored

log "the health and diagnostics commands, as the documentation shows them"
documented native health | tee "$out/health.txt"
grep -F "OpenSkyframe $third is working" "$out/health.txt"
documented native diagnostics | tee "$out/diagnostics.txt"
grep -A3 -F "== Last restore ==" "$out/diagnostics.txt" | grep -F "Outcome: restored"

log "an archive in the default backup destination, copied off as the documentation shows"
administration back-up-now
newest=$(inside ls -t "$data/backups" | head -n 1)
documented native copy-off "archive=$newest"
test "$(inside head -n 1 "/root/$newest")" = age-encryption.org/v1 || fail "the archive copied off is not a backup archive"

log "a backup destination, set as the documentation shows, confirmed and written to"
documented native use-destination "backup_dir=$destination" address=127.0.0.1
administration use-destination
administration back-up-now
inside find "$destination" -newer "/root/$newest" -name 'openskyframe-on-demand-*.sqlite3.gz.age' -user openskyframe | grep .

log "an update left unfinished, as a power cut leaves one, and completed by hand as the documentation shows"
inside systemctl stop openskyframe.service
inside openskyframe prepare-update
inside systemctl start openskyframe.service
documented native complete-update
administration updates | tee "$out/updates-completed-by-hand.txt"
grep -F "to version $third" "$out/updates-completed-by-hand.txt" | grep -F "was completed"

log "an update left unfinished again, and rolled back by hand as the documentation shows"
inside systemctl stop openskyframe.service
inside openskyframe prepare-update
documented native roll-back-update
administration updates | tee "$out/updates-rolled-back-by-hand.txt"
grep -F "was rolled back" "$out/updates-rolled-back-by-hand.txt" | grep -F "The update was interrupted, and the administrator rolled it back."
test "$(answering_version 30)" = "$third"
test "$(events)" = "$installed_events" || fail "the household's events changed in the update ended by hand"

log "the administrator password, forgotten and reset as root as the documentation shows, with no file left that is not the server's"
others_files() { inside find "$data" ! -user openskyframe | sort; }
others_before=$(others_files)
new_password="  Größe orchard ladder 日本 "
printf '%s\n' "$new_password" | documented native reset-administrator-password | tee "$out/password-reset.txt"
grep -F "step=reset-administrator-password outcome=reset" "$out/password-reset.txt"
if grep -F "orchard" "$out/password-reset.txt"; then fail "the command shows the new password"; fi
test "$(others_files)" = "$others_before" || fail "the reset left a file that is not the service account's"
test "$(answering_version 30)" = "$third"
printf '%s\n' "$new_password" | administration password-reset
test "$(events)" = "$installed_events" || fail "the household's events changed in the reset"
log "PASS"

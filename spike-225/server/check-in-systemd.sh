#!/bin/bash
# Spike #225, throwaway: install a server artefact in a fresh container of the given Linux release that runs systemd
# as its init, and show it installed, started by the service manager, answering its first request, back after a
# container reboot (start at boot), and restarted after it is killed (restart on failure).
# Usage: check-in-systemd.sh <image> <deb|archive> <artefact-dir> <out-dir>
set -euo pipefail
image=$1 kind=$2 artefacts=$3 out=$4
mkdir -p "$out"
name=spike225-$kind
log() { printf '\n=== %s: %s\n' "$(date -u +%T)" "$*"; }

log "a $image container with systemd as init"
docker build -q -t spike225-systemd - <<DOCKERFILE
FROM $image
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends systemd systemd-sysv dbus curl ca-certificates iproute2 xz-utils procps \
 && rm -rf /var/lib/apt/lists/*
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
DOCKERFILE
docker run -d --name "$name" --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw \
  --tmpfs /run --tmpfs /run/lock spike225-systemd >/dev/null
inside() { docker exec "$name" "$@"; }
for _ in $(seq 60); do inside systemctl is-system-running 2>/dev/null | grep -qE 'running|degraded' && break; sleep 1; done
inside sh -c '. /etc/os-release; echo "$PRETTY_NAME $(uname -m)"; systemctl --version | head -1'

log "install the $kind artefact"
docker cp "$artefacts" "$name:/artefacts"
start=$(date +%s)
case $kind in
  deb) inside sh -c 'apt-get update -qq && apt-get install -y -qq /artefacts/*.deb' ;;
  archive) inside sh -c 'cd /tmp && tar -xJf /artefacts/*.tar.xz && apt-get update -qq && apt-get install -y -qq --no-install-recommends openssl >/dev/null && sh /tmp/openskyframe-*/install.sh' ;;
esac
echo "Install took $(( $(date +%s) - start )) s"
inside du -sh /usr/lib/openskyframe /opt/openskyframe 2>/dev/null || true

first_request() {
  local origin
  origin=$(inside sh -c '. /etc/openskyframe/tls/origin.env; echo "$OPENSKYFRAME_ORIGIN"')
  for _ in $(seq 60); do
    if inside curl -fsS --cacert /etc/openskyframe/tls/ca.pem "$origin/health" >"$out/health-$1.json" 2>/dev/null; then
      echo "$origin/health answered (certificate verified against the household authority):"; cat "$out/health-$1.json"; echo
      return 0
    fi
    sleep 1
  done
  echo "No answer from $origin"; inside journalctl -u openskyframe --no-pager | tail -40; return 1
}
state() { inside systemctl show openskyframe -p ActiveState -p SubState -p MainPID -p NRestarts -p UnitFileState -p User; }

log "started by the service manager"
inside systemctl is-enabled openskyframe
inside systemctl is-active openskyframe
state
first_request installed
inside systemctl show openskyframe -p MemoryCurrent -p MemoryPeak | tee "$out/memory.txt"
inside journalctl -u openskyframe --no-pager -o cat | grep -v 'setup code' | tail -5

log "reboot the container: the unit must start at boot"
docker restart "$name" >/dev/null
for _ in $(seq 60); do inside systemctl is-system-running 2>/dev/null | grep -qE 'running|degraded' && break; sleep 1; done
inside systemctl is-active openskyframe
state
first_request after-reboot

log "kill the server: the service manager must restart it"
pid=$(inside systemctl show -p MainPID --value openskyframe)
inside kill -KILL "$pid"
sleep 5
state
first_request after-kill
test "$(inside systemctl show -p MainPID --value openskyframe)" != "$pid"

log "remove keeps the data, purge removes it"
case $kind in
  deb)
    inside apt-get remove -y -qq openskyframe >/dev/null
    inside test -d /var/lib/openskyframe/household && echo "data kept after remove"
    inside apt-get purge -y -qq openskyframe >/dev/null
    inside test ! -e /var/lib/openskyframe && echo "data gone after purge" ;;
  archive) echo "The archive has no uninstall: every file it placed must be removed by hand or by a script of our own." ;;
esac
log "PASS: $kind on $image"
docker rm -f "$name" >/dev/null

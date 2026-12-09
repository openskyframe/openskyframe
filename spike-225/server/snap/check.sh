#!/bin/bash
# Spike #225, throwaway: build the server snap on the runner (Ubuntu 24.04, matching base core24), install it, and show
# the daemon started by systemd through snapd and answering its first request.
# Usage: check.sh <repo-dir> <out-dir>
set -euo pipefail
repo=$1 out=$2
mkdir -p "$out"
log() { printf '\n=== %s: %s\n' "$(date -u +%T)" "$*"; }
log "snapd and snapcraft"
command -v snap || { sudo apt-get update -qq && sudo apt-get install -y -qq snapd && sudo systemctl start snapd.socket; }
snap version
sudo snap wait system seed.loaded
sudo snap install snapcraft --classic
build=$(mktemp -d)
mkdir -p "$build/snap" "$build/launcher"
cp "$repo/spike-225/server/snap/snapcraft.yaml" "$build/snap/"
cp "$repo/spike-225/server/snap/start.sh" "$build/launcher/"
chmod 0755 "$build/launcher/start.sh"
"$repo/spike-225/server/stage.sh" "$repo" "$build/stage"
log "build the snap (destructive mode, on the host)"
(cd "$build" && sudo snapcraft pack --destructive-mode --verbosity=brief)
ls -l "$build"/*.snap
cp "$build"/*.snap "$out/"
log "install"
sudo snap install --dangerous "$build"/*.snap
snap services openskyframe-spike225
systemctl show snap.openskyframe-spike225.server.service -p ActiveState -p SubState -p MainPID -p UnitFileState
ca=/var/snap/openskyframe-spike225/common/tls/ca.pem
for _ in $(seq 60); do sudo test -s /var/snap/openskyframe-spike225/common/tls/address && break; sleep 1; done
ip=$(sudo cat /var/snap/openskyframe-spike225/common/tls/address)
sudo cp "$ca" "$out/ca.pem"; sudo chmod a+r "$out/ca.pem"
for _ in $(seq 60); do
  if curl -fsS --cacert "$out/ca.pem" "https://$ip:8443/health" -o "$out/health.json"; then
    echo "https://$ip:8443/health answered (certificate verified against the household authority):"; cat "$out/health.json"; echo
    break
  fi
  sleep 1
done
test -s "$out/health.json" || { sudo journalctl -u snap.openskyframe-spike225.server --no-pager | tail -40; exit 1; }
systemctl show snap.openskyframe-spike225.server.service -p MemoryCurrent -p MemoryPeak | tee "$out/memory.txt"
log "kill the daemon: systemd restarts it"
pid=$(systemctl show -p MainPID --value snap.openskyframe-spike225.server.service)
sudo kill -KILL "$pid"
sleep 6
systemctl show snap.openskyframe-spike225.server.service -p ActiveState -p MainPID -p NRestarts
curl -fsS --cacert "$out/ca.pem" "https://$ip:8443/health"; echo
log "what confinement denied"
sudo journalctl --no-pager -k | grep -i 'apparmor="DENIED"' | grep -i openskyframe | tail -10 || echo "no AppArmor denials"
snap info --verbose "$build"/*.snap | sed -n '1,20p' || true
log "PASS: snap"

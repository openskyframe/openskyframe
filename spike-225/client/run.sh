#!/bin/bash
# Spike #225, throwaway. Runs inside a fresh Debian 13 container on an AMD64 or ARM64 runner, as root.
# Usage: run.sh <firefox|webkitgtk|cog|electron> <repo-dir> <out-dir>
#
# The client check: a test server with a private certificate authority; the client under test, full-screen in the
# cage kiosk compositor on a headless Wayland output, opens the wall page and is paired (keyboard input through the
# Wayland virtual keyboard, approval over HTTP); the live month view shows the event; the server is stopped and the
# client restarted at the saved address; the disconnected calendar snapshot must appear. What the screen shows is
# read back with a screenshot (grim) and OCR (tesseract), so the same check works for every engine.
set -euo pipefail
client=$1 repo=$2 out=$3
mkdir -p "$out"
chmod 0777 "$out"
log() { printf '\n=== %s: %s\n' "$(date -u +%T)" "$*"; }
export DEBIAN_FRONTEND=noninteractive

log "install the kiosk session tools and the $client client"
base=(ca-certificates curl xz-utils openssl cage grim wtype tesseract-ocr libnss3-tools procps fonts-dejavu-core)
case $client in
  firefox)   extra=(firefox-esr) ;;
  webkitgtk) extra=(python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.1) ;;
  cog)       extra=(cog) ;;
  electron)  extra=(unzip libgtk-3-0t64 libnss3 libgbm1 libasound2t64 libxss1 libxshmfence1 libdrm2 libcups2t64 libsecret-1-0) ;;
esac
apt-get update -qq
apt-get install -y -qq --no-install-recommends "${base[@]}" "${extra[@]}" >/dev/null
. /etc/os-release; echo "Distribution: $PRETTY_NAME, $(uname -m), kernel $(uname -r)"
dpkg-query -W -f '${Package} ${Version}\n' cage wtype grim tesseract-ocr "${extra[@]}" 2>/dev/null || true

log "install the pinned Node 24 runtime for the test server"
case $(uname -m) in x86_64) narch=x64 ;; aarch64) narch=arm64 ;; esac
nver=$(curl -fsSL https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt | grep -o "node-v[0-9.]*-linux-$narch.tar.xz" | head -1)
curl -fsSLO "https://nodejs.org/dist/latest-v24.x/$nver"
curl -fsSL https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt | grep " $nver\$" | sha256sum -c -
mkdir -p /opt/node && tar -xJf "$nver" -C /opt/node --strip-components=1
export PATH=/opt/node/bin:$PATH
node --version

ip=$(hostname -I | awk '{print $1}')
port=8443
origin="https://$ip:$port"
work=/srv/spike && mkdir -p "$work/tls" && cd "$work/tls"
log "issue a private certificate authority and a server certificate for $ip"
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=Spike 225 Household CA" -keyout ca.key -out ca.pem \
  -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign,cRLSign 2>/dev/null
openssl req -new -newkey rsa:2048 -nodes -subj "/CN=openskyframe" -keyout server.key -out server.csr 2>/dev/null
printf 'subjectAltName=IP:%s\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n' "$ip" > server.ext
openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 30 -extfile server.ext -out server.pem 2>/dev/null
openssl verify -CAfile ca.pem -verify_ip "$ip" server.pem
cd "$work"

log "make the unprivileged account the kiosk session runs as"
useradd --create-home --shell /bin/bash wall
home=/home/wall
runtime=/run/user/$(id -u wall); mkdir -p "$runtime"; chown wall: "$runtime"; chmod 0700 "$runtime"
data=$home/client-data; mkdir -p "$data"
# The launcher opens the wall display's own address; the connect form is given the server's address.
url="$origin/wall"

log "give the $client client the certificate authority, without turning verification off"
case $client in
  firefox)
    # The client's own profile: the authority imported into its NSS store, no first-run pages or update prompts.
    certutil -N --empty-password -d "sql:$data"
    certutil -A -d "sql:$data" -n "Spike 225 Household CA" -t "C,," -i tls/ca.pem
    cat > "$data/user.js" <<'JS'
user_pref("browser.aboutwelcome.enabled", false);
user_pref("browser.startup.homepage_override.mstone", "ignore");
user_pref("startup.homepage_welcome_url", "");
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("datareporting.policy.dataSubmissionEnabled", false);
user_pref("browser.sessionstore.resume_from_crash", false);
user_pref("signon.rememberSignons", false);
user_pref("app.update.enabled", false);
JS
    client_proc=firefox-esr
    launch=(firefox-esr --kiosk --no-remote --profile "$data" "$url") ;;
  webkitgtk|cog)
    # WebKit's network process verifies with GnuTLS against the system trust store, so the authority goes there.
    cp tls/ca.pem /usr/local/share/ca-certificates/spike-225-household-ca.crt
    update-ca-certificates >/dev/null
    if [ "$client" = webkitgtk ]; then
      cp "$repo/spike-225/client/webview.py" "$home/webview.py"
      client_proc=python3
      launch=(env GDK_BACKEND=wayland WRAPPER_DATA="$data" python3 "$home/webview.py" "$url")
    else
      cog --help 2>&1 | sed -n '/Application Options/,$p' || true
      cog --cookie-jar=help 2>&1 || true
      client_proc=cog
      launch=(env XDG_DATA_HOME="$data/share" XDG_CACHE_HOME="$data/cache" COG_PLATFORM_WL_VIEW_FULLSCREEN=1 cog --platform=wl --cookie-store=always --cookie-jar="sqlite:$data/cookies.sqlite" "$url")
    fi ;;
  electron)
    # Chromium on Linux reads locally added authorities from the user's NSS store.
    mkdir -p "$home/.pki/nssdb"
    certutil -N --empty-password -d "sql:$home/.pki/nssdb"
    certutil -A -d "sql:$home/.pki/nssdb" -n "Spike 225 Household CA" -t "C,," -i tls/ca.pem
    case $narch in x64) earch=x64 ;; arm64) earch=arm64 ;; esac
    ever=$(curl -fsSL -H "Authorization: Bearer ${GITHUB_TOKEN:-}" https://api.github.com/repos/electron/electron/releases/latest | grep -o '"tag_name": *"[^"]*"' | cut -d'"' -f4)
    echo "Electron $ever"
    curl -fsSLo electron.zip "https://github.com/electron/electron/releases/download/$ever/electron-$ever-linux-$earch.zip"
    mkdir -p /opt/electron && unzip -q electron.zip -d /opt/electron
    chown root:root /opt/electron/chrome-sandbox && chmod 4755 /opt/electron/chrome-sandbox
    du -sh /opt/electron
    cp -r "$repo/spike-225/client/electron" "$home/wall-app"
    client_proc=electron
    launch=(env WRAPPER_DATA="$data" WALL_URL="$url" /opt/electron/electron --ozone-platform=wayland "$home/wall-app") ;;
esac
chown -R wall: "$home"

log "start the test server"
mkdir -p "$work/data"
OPENSKYFRAME_HOST=0.0.0.0 OPENSKYFRAME_PORT=$port OPENSKYFRAME_ORIGIN=$origin OPENSKYFRAME_DATA_DIR=$work/data/household \
  OPENSKYFRAME_TLS_CERT=$work/tls/server.pem OPENSKYFRAME_TLS_KEY=$work/tls/server.key \
  node "$repo/src/server.ts" >"$out/server.log" 2>"$out/server.err" &
server=$!
for _ in $(seq 60); do grep -q 'setup code' "$out/server.err" 2>/dev/null && break; sleep 0.5; done
setup_code=$(sed -n 's/.*setup code: //p' "$out/server.err")
export NODE_EXTRA_CA_CERTS=$work/tls/ca.pem
curl -fsS --cacert tls/ca.pem "$origin/health"; echo
node "$repo/spike-225/client/admin.mjs" claim "$origin" "$work/data/household" "$setup_code"

session=(env XDG_RUNTIME_DIR="$runtime" WLR_BACKENDS=headless WLR_HEADLESS_OUTPUTS=1 WLR_RENDERER=pixman WLR_LIBINPUT_NO_DEVICES=1)
as_wall() { runuser -u wall -- "${session[@]}" WAYLAND_DISPLAY=wayland-0 "$@"; }
start_kiosk() {
  rm -f "$runtime"/wayland-0*
  runuser -u wall -- "${session[@]}" cage -- "${launch[@]}" >>"$out/kiosk-$1.log" 2>&1 &
  kiosk=$!
  for _ in $(seq 60); do [ -S "$runtime/wayland-0" ] && return 0; sleep 0.5; done
  echo "cage did not start"; cat "$out/kiosk-$1.log"; return 1
}
stop_kiosk() {
  pkill -TERM -o -u wall -x "$client_proc" || true
  for _ in $(seq 40); do kill -0 "$kiosk" 2>/dev/null || return 0; sleep 0.5; done
  pkill -KILL -u wall || true
}
shot() { as_wall grim "$out/$1.png" && chmod a+r "$out/$1.png"; }
# Waits until OCR of the screen finds every phrase given; keeps the last screenshot under the name given.
see() {
  local name=$1 seconds=$2; shift 2
  local deadline=$((SECONDS + seconds)) text missing
  while :; do
    if shot "$name"; then
      text=$(tesseract "$out/$name.png" - 2>/dev/null | tr '\n' ' ')
      missing=0
      for phrase in "$@"; do grep -qiF -- "$phrase" <<<"$text" || missing=1; done
      if [ $missing = 0 ]; then echo "Screen shows: $*"; echo "$text" > "$out/$name.txt"; return 0; fi
    fi
    if [ $SECONDS -ge $deadline ]; then echo "Screen never showed: $*"; echo "OCR: $text"; echo "$text" > "$out/$name.txt"; return 1; fi
    sleep 2
  done
}

log "what the engine supports: the wall stylesheet's unprefixed backdrop-filter"
# A local page that writes, in large words OCR can read, whether CSS.supports accepts each spelling of the blur.
cat > "$home/probe.html" <<'HTML'
<!doctype html><body style="font: 64px sans-serif; background: white; color: black">
<p id="a"></p><p id="b"></p>
<script>
const yes = (v) => (v ? "yes" : "no");
document.getElementById("a").textContent = "blur " + yes(CSS.supports("backdrop-filter", "blur(4px)"));
document.getElementById("b").textContent = "prefixed " + yes(CSS.supports("-webkit-backdrop-filter", "blur(4px)"));
</script>
HTML
chown wall: "$home/probe.html"
wall_launch=("${launch[@]}")
launch=("${wall_launch[@]/#$url/file://$home/probe.html}")
launch=("${launch[@]/#WALL_URL=$url/WALL_URL=file://$home/probe.html}")
start_kiosk probe
if see 00-backdrop-filter 60 "blur"; then
  echo "Backdrop filter support as the engine reports it: $(tr -s ' ' < "$out/00-backdrop-filter.txt")"
fi
stop_kiosk
launch=("${wall_launch[@]}")

log "first start of the $client client at $url"
start_kiosk first
see 01-connect 90 "Connect this wall display"
log "enter the server address through the Wayland virtual keyboard"
sleep 2
node "$repo/spike-225/client/admin.mjs" approve "$origin" "$work/data/household" &
approve=$!
# One virtual keyboard for the whole entry: a keyboard that appears and goes away between keys may never get focus.
# Tab to the address field, replace whatever is in it, type the server's address and submit. Tried up to three times.
for attempt in 1 2 3; do
  as_wall wtype -s 1500 -k Tab -s 300 -M ctrl -k a -m ctrl -s 200 "$origin" -s 300 -k Return
  if see 02-pairing 25 "Pair this wall display"; then break; fi
  echo "Attempt $attempt to enter the address did not reach the pairing page"
done
wait $approve
see 03-live-month 90 "Planning"
log "let the wall display keep its snapshot"
sleep 15
shot 04-live-month-kept

log "stop the server, then restart the client at the saved address"
kill -TERM "$server"; wait "$server" || true
stop_kiosk
if curl -s --max-time 3 --cacert tls/ca.pem "$origin/health"; then echo "server still answers"; exit 1; fi
start_kiosk second
# OCR misreads the small "Disconnected" badge on some engines; "Read-only" and "Try again" appear only on the
# disconnected calendar page, and the event title only when the snapshot holds it.
see 05-disconnected-after-restart 90 "Read-only" "Try again" "Planning"
log "PASS: $client showed the disconnected calendar snapshot after the server stopped and the client restarted"
ps -o rss=,comm= -u wall | sort -n | tail -8 > "$out/memory-rss-kib.txt" || true
cat "$out/memory-rss-kib.txt"
echo "Total RSS of the kiosk session (KiB): $(ps -o rss= -u wall | awk '{s+=$1} END {print s}')" | tee -a "$out/memory-rss-kib.txt"
stop_kiosk

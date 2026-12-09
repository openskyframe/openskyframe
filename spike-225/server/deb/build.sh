#!/bin/bash
# Spike #225, throwaway: a distribution package (.deb) holding the staged tree, the bundled Node runtime and a service
# unit. Built with dpkg-deb alone, so no build dependency beyond dpkg.
# Usage: build.sh <stage-dir> <out-dir>
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
stage=$1 out=$2
arch=$(dpkg --print-architecture)
root=$(mktemp -d)
prefix=/usr/lib/openskyframe
mkdir -p "$root$prefix" "$root/usr/lib/systemd/system" "$root/etc/openskyframe" "$root/DEBIAN" "$root/usr/share/doc/openskyframe"
cp -r "$stage/node" "$stage/app" "$root$prefix/"
cp "$stage/LICENSE" "$root/usr/share/doc/openskyframe/copyright"
cp "$here/certificates.sh" "$root$prefix/certificates.sh"
sed -e "s|@PREFIX@|$prefix|g" -e "s|@ENVFILE@|/etc/openskyframe/openskyframe.env|" -e "s|@TLSDIR@|/etc/openskyframe/tls|" \
  "$here/openskyframe.service" > "$root/usr/lib/systemd/system/openskyframe.service"
cat > "$root/etc/openskyframe/openskyframe.env" <<'ENV'
OPENSKYFRAME_HOST=0.0.0.0
OPENSKYFRAME_PORT=8443
OPENSKYFRAME_DATA_DIR=/var/lib/openskyframe/household
OPENSKYFRAME_TLS_CERT=/etc/openskyframe/tls/server.pem
OPENSKYFRAME_TLS_KEY=/etc/openskyframe/tls/server.key
ENV
echo /etc/openskyframe/openskyframe.env > "$root/DEBIAN/conffiles"
size=$(du -sk "$root" | cut -f1)
cat > "$root/DEBIAN/control" <<CONTROL
Package: openskyframe
Version: 0.1.0~spike225
Architecture: $arch
Maintainer: OpenSkyframe spike <noreply@invalid>
Installed-Size: $size
Depends: libc6 (>= 2.28), libstdc++6, openssl, adduser, systemd
Section: web
Priority: optional
Homepage: https://github.com/openskyframe/openskyframe
Description: OpenSkyframe household server (spike #225, not a release)
 Throwaway package built to compare native server packaging.
CONTROL
cat > "$root/DEBIAN/postinst" <<'SH'
#!/bin/sh
set -e
if [ "$1" = configure ]; then
  adduser --system --group --home /var/lib/openskyframe --no-create-home openskyframe >/dev/null
  install -d -m 0750 -o openskyframe -g openskyframe /var/lib/openskyframe
  install -d -m 0700 -o openskyframe -g openskyframe /var/lib/openskyframe/household
  /usr/lib/openskyframe/certificates.sh /etc/openskyframe/tls openskyframe
  if [ -d /run/systemd/system ]; then
    systemctl daemon-reload
    systemctl enable openskyframe.service
    systemctl restart openskyframe.service
  fi
fi
SH
cat > "$root/DEBIAN/prerm" <<'SH'
#!/bin/sh
set -e
if [ -d /run/systemd/system ]; then systemctl stop openskyframe.service || true; fi
if [ "$1" = remove ] && [ -d /run/systemd/system ]; then systemctl disable openskyframe.service || true; fi
SH
cat > "$root/DEBIAN/postrm" <<'SH'
#!/bin/sh
set -e
if [ "$1" = purge ]; then rm -rf /var/lib/openskyframe /etc/openskyframe/tls; deluser --system openskyframe >/dev/null 2>&1 || true; fi
if [ -d /run/systemd/system ]; then systemctl daemon-reload || true; fi
SH
chmod 0755 "$root/DEBIAN/postinst" "$root/DEBIAN/prerm" "$root/DEBIAN/postrm"
mkdir -p "$out"
dpkg-deb --root-owner-group -Zxz --build "$root" "$out/openskyframe_0.1.0~spike225_$arch.deb"
ls -l "$out"

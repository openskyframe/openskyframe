#!/bin/sh
# Spike #225, throwaway: install the unpacked archive as a system service. Run as root from the unpacked directory.
# Everything a package manager would track (account, files, unit, removal) this script must do and undo itself.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
prefix=/opt/openskyframe
getent passwd openskyframe >/dev/null || useradd --system --user-group --home-dir /var/lib/openskyframe --shell /usr/sbin/nologin openskyframe
rm -rf "$prefix.new"
mkdir -p "$prefix.new"
cp -r "$here/node" "$here/app" "$here/LICENSE" "$here/certificates.sh" "$prefix.new/"
[ -d "$prefix" ] && mv "$prefix" "$prefix.previous"
mv "$prefix.new" "$prefix"
install -d -m 0750 -o openskyframe -g openskyframe /var/lib/openskyframe
install -d -m 0700 -o openskyframe -g openskyframe /var/lib/openskyframe/household
mkdir -p /etc/openskyframe
[ -f /etc/openskyframe/openskyframe.env ] || cat > /etc/openskyframe/openskyframe.env <<'ENV'
OPENSKYFRAME_HOST=0.0.0.0
OPENSKYFRAME_PORT=8443
OPENSKYFRAME_DATA_DIR=/var/lib/openskyframe/household
OPENSKYFRAME_TLS_CERT=/etc/openskyframe/tls/server.pem
OPENSKYFRAME_TLS_KEY=/etc/openskyframe/tls/server.key
ENV
"$prefix/certificates.sh" /etc/openskyframe/tls openskyframe
sed -e "s|@PREFIX@|$prefix|g" -e "s|@ENVFILE@|/etc/openskyframe/openskyframe.env|" -e "s|@TLSDIR@|/etc/openskyframe/tls|" \
  "$here/openskyframe.service" > /etc/systemd/system/openskyframe.service
systemctl daemon-reload
systemctl enable openskyframe.service
systemctl restart openskyframe.service
rm -rf "$prefix.previous"
echo "OpenSkyframe installed in $prefix; certificate authority at /etc/openskyframe/tls/ca.pem"

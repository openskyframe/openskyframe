#!/bin/sh
# Spike #225, throwaway: the snap's daemon. Certificates and data live in $SNAP_DATA (per revision) and $SNAP_COMMON.
set -eu
export PATH="$SNAP/usr/bin:$PATH"
export OPENSSL_CONF=/dev/null
tls="$SNAP_COMMON/tls"
if [ ! -f "$tls/server.pem" ]; then
  # The stand-in for the setup command, run as the daemon's own (root) account inside the sandbox.
  ip=$(hostname -I 2>/dev/null | awk '{print $1}')
  [ -n "$ip" ] || ip=127.0.0.1
  mkdir -p "$tls"
  cd "$tls"
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=Spike 225 Household CA" -keyout ca.key -out ca.pem \
    -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign,cRLSign
  openssl req -new -newkey rsa:2048 -nodes -subj "/CN=openskyframe" -keyout server.key -out server.csr
  printf 'subjectAltName=IP:%s,IP:127.0.0.1\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n' "$ip" > server.ext
  openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 30 -extfile server.ext -out server.pem
  echo "$ip" > address
fi
ip=$(cat "$tls/address")
mkdir -p "$SNAP_DATA/household"
chmod 0700 "$SNAP_DATA/household"
export OPENSKYFRAME_HOST=0.0.0.0 OPENSKYFRAME_PORT=8443 OPENSKYFRAME_ORIGIN="https://$ip:8443" \
  OPENSKYFRAME_DATA_DIR="$SNAP_DATA/household" OPENSKYFRAME_TLS_CERT="$tls/server.pem" OPENSKYFRAME_TLS_KEY="$tls/server.key"
exec "$SNAP/node/bin/node" "$SNAP/app/src/server.ts"

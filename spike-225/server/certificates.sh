#!/bin/sh
# Spike #225 stand-in for the setup command (#232): issue, once, a private certificate authority and a server
# certificate for the machine's first address. The authority's key stays root-only; the server reads only its own key.
# Usage: certificates.sh <tls-dir> <server-group>
set -eu
dir=$1 group=$2
[ -f "$dir/server.pem" ] && exit 0
ip=$(hostname -I | awk '{print $1}')
umask 077
mkdir -p "$dir"
cd "$dir"
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=Spike 225 Household CA" -keyout ca.key -out ca.pem \
  -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign,cRLSign 2>/dev/null
openssl req -new -newkey rsa:2048 -nodes -subj "/CN=openskyframe" -keyout server.key -out server.csr 2>/dev/null
printf 'subjectAltName=IP:%s\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n' "$ip" > server.ext
openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 30 -extfile server.ext -out server.pem 2>/dev/null
printf 'OPENSKYFRAME_ORIGIN=https://%s:8443\n' "$ip" > origin.env
chmod 0644 ca.pem server.pem origin.env
chgrp "$group" server.key
chmod 0640 server.key
chmod 0755 "$dir"

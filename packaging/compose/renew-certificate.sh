#!/bin/sh
# The Compose path's certificate renewal script. Run it as root on the host, from the installation directory that
# holds compose.yaml and .env, before the server certificate expires:
#
#   sh renew-certificate.sh [--address <address>]
#
# It needs nothing on the host beyond Docker and Compose. It renews the server certificate in one command, in four
# steps, and stops at the first that fails, saying which:
#
#   read the version      docker compose run --rm --no-deps -T openskyframe node src/command.ts diagnostics, for the
#                         installed version and the schema version it supports
#   renew                 docker compose run --rm certificate-setup renew-certificate [--address <address>], which
#                         issues a new server certificate and key from the same certificate authority, so that a
#                         device that trusts the authority needs no change; --address issues it for another address
#   restart the server    docker compose restart openskyframe: the server presents the new certificate once restarted
#   check health          docker compose exec -T openskyframe node src/command.ts health --expect-version <version>
#                         --expect-schema-version <schema version> --wait 120, which accepts exactly the new certificate
set -u

service=openskyframe
health_wait=120

usage() {
  echo "Usage: sh renew-certificate.sh [--address <address>], run as root from the installation directory, where <address> is the server's new LAN address, if it changed." >&2
  exit 2
}

case $# in
  0) ;;
  2)
    [ "$1" = --address ] || usage
    case $2 in
      '' | -* | *[!0-9A-Za-z.:-]*) usage ;;
    esac
    ;;
  *) usage ;;
esac

cd "$(dirname "$0")" || exit 1

if [ ! -f .env ]; then
  echo "There is no .env file in $(pwd). Run the renewal script from the installation directory." >&2
  exit 1
fi

# The installed version and the schema version it supports, from the diagnostics report, which needs neither the
# server running nor its certificate.
report=$(docker compose run --rm --no-deps -T "$service" node src/command.ts diagnostics)
status=$?
version=$(printf '%s\n' "$report" | sed -n 's/^  Application version: //p' | head -n 1)
schema=$(printf '%s\n' "$report" | sed -n 's/^  Schema version supported: //p' | head -n 1)
[ "$status" -eq 0 ] || version=
case $version:$schema in
  :* | *: | *' '* | *:*[!0-9]*)
    {
      echo "The installed version and its schema version could not be read from the diagnostics report (exit status $status)."
      echo "Nothing was changed. To read it by hand: docker compose run --rm --no-deps -T $service node src/command.ts diagnostics"
    } >&2
    exit 1
    ;;
esac

if ! docker compose run --rm certificate-setup renew-certificate "$@"; then
  echo "The server certificate was not renewed, and the server was not restarted." >&2
  exit 1
fi

if ! docker compose restart "$service"; then
  {
    echo "A new server certificate was issued, and the server could not be restarted: it presents the new certificate only once restarted."
    echo "Restart it with: docker compose restart $service"
  } >&2
  exit 1
fi

if ! docker compose exec -T "$service" node src/command.ts health \
  --expect-version "$version" --expect-schema-version "$schema" --wait "$health_wait"; then
  {
    echo "A new server certificate was issued and the server was restarted, and its health check failed."
    echo "Check it with: docker compose exec -T $service node src/command.ts health --expect-version $version --expect-schema-version $schema"
    echo "Its log: docker compose logs $service"
  } >&2
  exit 1
fi

echo "The server certificate was renewed, and the server was restarted and is working."

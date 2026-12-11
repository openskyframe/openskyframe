#!/bin/bash
# Builds the native server packages the server package's CI check installs, for this machine's architecture, from
# release trees assembled from the checkout and the pinned Node runtime, downloaded from Node.js and checked against
# its published checksum by the package build: three versions of the checkout, and two test-only builds with an
# injected fault, each made from a committed test patch in packaging/test-patches/ and versioned as a test build, never as a release.
# Given a version tag, it builds that release's package alone, with the version the tag gives, as the release workflow
# publishes it.
#
# Usage: test/server-package/build-packages.sh <output directory> [--version-tag vX.Y.Z]
set -euo pipefail
usage() {
  echo "Usage: test/server-package/build-packages.sh <output directory> [--version-tag vX.Y.Z]" >&2
  exit 2
}
tag=
case $# in
  1) ;;
  3) if [ "$2" != --version-tag ] || ! [[ "$3" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then usage; fi
     tag=$3 ;;
  *) usage ;;
esac
mkdir -p "$1"
out=$(cd "$1" && pwd)
repo=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

pinned=$(tr -d '[:space:]' <"$repo/.node-version")
case $(uname -m) in
  x86_64) node_architecture=x64 ;;
  aarch64) node_architecture=arm64 ;;
  *) echo "The server package is built for amd64 and arm64 only." >&2; exit 1 ;;
esac
archive="node-v$pinned-linux-$node_architecture.tar.xz"
curl --fail --silent --show-error --location --retry 3 --output "$work/$archive" "https://nodejs.org/dist/v$pinned/$archive"
curl --fail --silent --show-error --location --retry 3 --output "$work/SHASUMS256.txt" "https://nodejs.org/dist/v$pinned/SHASUMS256.txt"
# The commit the trees are built from: the one checked out, unless OPENSKYFRAME_COMMIT names it.
commit=${OPENSKYFRAME_COMMIT:-$(git -C "$repo" rev-parse HEAD)}

# build <version> [<test patch>]: assembles the release tree of the checkout as it is, with the patch applied when
# one is given, stamped with the version, and builds its package.
build() {
  local version=$1 patch=${2-} source="$work/source-$1"
  mkdir "$source"
  cp -R "$repo/src" "$repo/packaging" "$repo/LICENSE" "$repo/package.json" "$source/"
  if [ -n "$patch" ]; then (cd "$source" && git apply "$repo/packaging/test-patches/$patch"); fi
  node "$source/packaging/release-tree.ts" "$work/tree-$version" --version-tag "v$version" --commit "$commit"
  node "$repo/packaging/server-package.ts" "$work/tree-$version" "$work/$archive" "$work/SHASUMS256.txt" "$out"
}

if [ -n "$tag" ]; then
  build "${tag#v}"
  ls -l "$out"
  exit 0
fi

build 0.1.0-ci.1
build 0.1.0-ci.2
build 0.1.0-ci.3
build 0.1.0-ci.4-failing-migration failing-migration.patch
build 0.1.0-ci.4-failing-health-check failing-health-check.patch
ls -l "$out"

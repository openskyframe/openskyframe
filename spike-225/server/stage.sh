#!/bin/bash
# Spike #225, throwaway: stage a release-tree stand-in (application source, licence, manifest) beside the pinned
# Node 24 runtime for this machine's architecture, checked against the published checksum.
# Usage: stage.sh <repo-dir> <stage-dir>
set -euo pipefail
repo=$1 stage=$2
case $(uname -m) in x86_64) narch=x64 ;; aarch64) narch=arm64 ;; esac
sums=$(curl -fsSL --retry 3 https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt)
tarball=$(grep -o "node-v[0-9.]*-linux-$narch.tar.xz" <<<"$sums" | head -1)
curl -fsSLO --retry 3 "https://nodejs.org/dist/latest-v24.x/$tarball"
grep " $tarball\$" <<<"$sums" | sha256sum -c -
mkdir -p "$stage/node" "$stage/app"
tar -xJf "$tarball" -C "$stage/node" --strip-components=1 --wildcards \
  --exclude='*/include' --exclude='*/lib/node_modules' --exclude='*/bin/npm' --exclude='*/bin/npx' \
  --exclude='*/bin/corepack' --exclude='*/share'
cp -r "$repo/src" "$stage/app/src"
cp "$repo/LICENSE" "$stage/LICENSE"
printf '%s\n' '{"type":"module"}' > "$stage/app/package.json"
echo "${tarball%.tar.xz}" > "$stage/node/VERSION"
du -sh "$stage" "$stage/node" "$stage/app"

#!/bin/bash
# Spike #225, throwaway: a self-contained archive (staged tree, bundled Node runtime, unit template) with an install
# script that does by hand what a package manager would.
# Usage: build.sh <stage-dir> <out-dir>
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
stage=$1 out=$2
case $(uname -m) in x86_64) arch=amd64 ;; aarch64) arch=arm64 ;; esac
root=$(mktemp -d)/openskyframe-0.1.0-spike225-linux-$arch
mkdir -p "$root"
cp -r "$stage/node" "$stage/app" "$stage/LICENSE" "$root/"
cp "$here/certificates.sh" "$here/openskyframe.service" "$here/archive/install.sh" "$root/"
mkdir -p "$out"
tar -C "$(dirname "$root")" -cJf "$out/$(basename "$root").tar.xz" "$(basename "$root")"
(cd "$out" && sha256sum ./*.tar.xz > SHA256SUMS)
ls -l "$out"

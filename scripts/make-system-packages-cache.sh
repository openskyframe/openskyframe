#!/bin/sh
# Makes the cache of the operating system packages, a small Ubuntu mirror, of what apt has just downloaded:
#   sh scripts/make-system-packages-cache.sh <cache folder> <work folder> <folder of apt's sources>
# scripts/install-system-packages.sh runs it with a limit, and says there what the cache is (#471). The cache is made in
# the work folder and moved to its place when it is whole.
set -u
cache="$1"
work="$2"
sources="$3"
archives="${APT_ARCHIVES:-/var/cache/apt/archives}"
new="$work/cache"

mkdir -p "$new" || exit 1
sudo apt-get indextargets -o Dir::Etc::sourcelist=/dev/null -o "Dir::Etc::sourceparts=$sources" \
  --format '$(CREATED_BY) $(RELEASE) $(METAKEY) $(FILENAME)' >"$work/targets" || exit 1
while read -r kind suite key file; do
  [ "$kind" = Packages ] || continue
  folder="$new/dists/$suite"
  mkdir -p "$folder/$(dirname "$key")" || exit 1
  "${APT_HELPER:-/usr/lib/apt/apt-helper}" cat-file "$file" >"$folder/$key" || exit 1
  cp "${file%"_$(echo "$key" | tr / _)"*}_InRelease" "$folder/InRelease" || exit 1
done <"$work/targets"
find "$new/dists" -name Packages -exec sed -n 's/^Filename: //p' {} + >"$work/paths" || exit 1
[ -s "$work/paths" ] || exit 1
# The path on the server of each package file. apt names a file <package>_<version>_<architecture>.deb, with the epoch
# that the server's name leaves out.
printf '%s\n' "$archives"/*.deb >"$work/files"
awk -F/ '
  NR == FNR { path[$NF] = $0; next }
  { name = $NF; sub(/_[0-9]*%3a/, "_", name) }
  !(name in path) { print "install-system-packages: " name " is in none of the package lists" >"/dev/stderr"; exit 1 }
  { print path[name], $0 }
' "$work/paths" "$work/files" >"$work/copies" || exit 1
while read -r path file; do
  mkdir -p "$new/${path%/*}" && cp "$file" "$new/$path" || exit 1
done <"$work/copies"
chmod -R a+rX "$new" && mv "$new" "$cache"

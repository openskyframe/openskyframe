#!/bin/sh
# Installs what Firefox and the tests need from the operating system, on CI's Ubuntu runners:
#   sh scripts/install-system-packages.sh <cache folder> <when to have ended, in seconds since 1970>
# .github/actions/install-system-packages runs it, and keeps the cache folder from one run to the next (#471).
#
# The cache folder is a small Ubuntu mirror: the signed package lists and the package files, at the paths they have on
# the server. apt installs from it as from any mirror, so it checks the lists against Ubuntu's signing key and each package
# against the lists, and a cache that anybody changed is refused. Files put in apt's own folders would not be checked so:
# there apt looks only at a package's size.
#
# With a cache that has everything, nothing is asked of the network. Otherwise the lists and what the cache lacks are
# downloaded, in attempts that each have a limit, as a mirror can be slow for minutes without ever stopping. apt keeps
# what an attempt fetched, for the next one.
set -u
cache="$1"
deadline="$2"
attempt_limit="${ATTEMPT_LIMIT:-75}"
# Kept free for the installation, which takes about 10 s, when the downloads take all the time they may.
install_limit="${INSTALL_LIMIT:-60}"
ubuntu_sources="${UBUNTU_SOURCES:-/etc/apt/sources.list.d/ubuntu.sources}"

say() { echo "install-system-packages: $1"; }
fail() {
  say "$1" >&2
  exit 1
}
left() { echo $((deadline - $(date +%s))); }

work="$(mktemp -d)" || exit 1
trap 'rm -rf "$work"' EXIT
# apt reads its sources as a user of its own.
chmod 0755 "$work"
mkdir "$work/bin" "$work/cache-only" "$work/ubuntu-only" "$work/sources"

# Playwright has no command that prints its packages: its dry run asks apt-get about them, and is given one that notes them.
printf '#!/bin/sh\nprintf "%%s\\n" "$@" >"%s"\n' "$work/asked" >"$work/bin/apt-get"
chmod +x "$work/bin/apt-get"
PATH="$work/bin:$PATH" npx --no-install playwright-core install-deps --dry-run firefox >"$work/dry-run" 2>&1 || { cat "$work/dry-run"; fail "Playwright did not name its packages"; }
playwright_packages="$(grep -v -e '^-' -e '^install$' "$work/asked" 2>/dev/null)"
[ -n "$playwright_packages" ] || { cat "$work/dry-run"; fail "Playwright named no packages"; }
packages="$playwright_packages libnss3-tools openssl"

# apt <seconds> <folder of sources> <argument>... runs apt-get with those sources alone, stopped after that time. The
# lists it got from other sources stay.
apt() {
  seconds="$1"
  sources="$work/$2"
  shift 2
  sudo timeout --signal=TERM --kill-after=5s "${seconds}s" apt-get -y -o "Dir::Etc::sourcelist=/dev/null" \
    -o "Dir::Etc::sourceparts=$sources" -o APT::Get::List-Cleanup=false -o Acquire::Languages=none "$@"
}
# Lists that fail their check are an error, which by default is a warning.
update() {
  seconds="$1"
  sources="$2"
  shift 2
  apt "$seconds" "$sources" update -o APT::Update::Error-Mode=any "$@"
}
download() { apt "$1" sources install --no-install-recommends --download-only $packages; }
install_packages() {
  seconds="$(left)"
  [ "$seconds" -gt 0 ] || fail "no time was left to install the packages"
  apt "$seconds" sources install --no-install-recommends $packages || fail "the packages could not be installed"
}

# The sources are read in the order of their names, so a package that both have comes from the cache.
if [ -d "$cache/dists" ]; then
  {
    echo "Types: deb"
    echo "URIs: file:$cache"
    echo "Suites: $(ls "$cache/dists" | tr '\n' ' ')"
    echo "Components: main universe"
    echo "Architectures: $(dpkg --print-architecture)"
    echo "Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg"
  } >"$work/cache-only/1-cache.sources"
  # The cache has the lists uncompressed, while apt would look for the compressed ones that the signed list also names.
  if update "$attempt_limit" cache-only -o Acquire::IndexTargets::deb::Packages::CompressionTypes=uncompressed; then
    cp "$work/cache-only/1-cache.sources" "$work/sources"
    if download "$attempt_limit"; then
      say "installing from the cache alone"
      install_packages
      exit 0
    fi
    say "the cache lacks a package, or has one that apt refuses: downloading what is missing"
  else
    say "the cache cannot be used: downloading everything"
  fi
else
  say "there is no cache: downloading everything"
fi

# Only Ubuntu's own sources, and of them the two components with these packages.
sed 's/^Components:.*/Components: main universe/' "$ubuntu_sources" >"$work/ubuntu-only/2-ubuntu.sources" || fail "$ubuntu_sources cannot be read"
cp "$work/ubuntu-only/2-ubuntu.sources" "$work/sources"
attempt=0
updated=""
while :; do
  time_left=$(($(left) - install_limit))
  [ "$time_left" -gt 0 ] || fail "the download of the operating system packages did not finish in $attempt attempts"
  [ "$time_left" -lt "$attempt_limit" ] || time_left="$attempt_limit"
  attempt=$((attempt + 1))
  attempt_end=$(($(date +%s) + time_left))
  status=0
  if [ -z "$updated" ]; then
    update "$time_left" ubuntu-only || status=$?
    [ "$status" -ne 0 ] || updated=yes
  fi
  if [ "$status" -eq 0 ]; then
    time_left=$((attempt_end - $(date +%s)))
    [ "$time_left" -gt 0 ] || time_left=1
    download "$time_left" || status=$?
    [ "$status" -ne 0 ] || break
  fi
  case "$status" in
    124 | 137) say "attempt $attempt to download the packages was stopped at its limit" ;;
    *)
      say "attempt $attempt to download the packages failed"
      # The lists may name packages the server no longer has, and the cache may be what is at fault.
      updated=""
      rm -f "$work/sources/1-cache.sources"
      sleep "${RETRY_PAUSE:-5}"
      ;;
  esac
done

# Makes the mirror of what was downloaded, for the next run. A cache that is there already is never replaced: GitHub
# does not change a saved cache, and the next runner image or Playwright version starts a new one.
make_cache() {
  new="$work/cache"
  mkdir -p "$new" || return
  sudo apt-get indextargets -o Dir::Etc::sourcelist=/dev/null -o "Dir::Etc::sourceparts=$work/ubuntu-only" \
    --format '$(CREATED_BY) $(RELEASE) $(METAKEY) $(FILENAME)' >"$work/targets" || return
  while read -r kind suite key file; do
    [ "$kind" = Packages ] || continue
    folder="$new/dists/$suite"
    mkdir -p "$folder/$(dirname "$key")" || return
    "${APT_HELPER:-/usr/lib/apt/apt-helper}" cat-file "$file" >"$folder/$key" || return
    cp "${file%"_$(echo "$key" | tr / _)"*}_InRelease" "$folder/InRelease" || return
  done <"$work/targets"
  find "$new/dists" -name Packages -exec sed -n 's/^Filename: //p' {} + | sort -u >"$work/paths" || return
  # apt names a file <package>_<version>_<architecture>.deb, with the epoch that the server's name leaves out.
  for file in "$archives"/*.deb; do
    name="$(basename "$file" | sed 's/_[0-9]*%3a/_/')"
    path="$(awk -F/ -v name="$name" '$NF == name { print; exit }' "$work/paths")"
    [ -n "$path" ] || continue
    mkdir -p "$new/$(dirname "$path")" && cp "$file" "$new/$path" || return
  done
  chmod -R a+rX "$new" && mv "$new" "$cache"
}
archives="${APT_ARCHIVES:-/var/cache/apt/archives}"
[ -d "$cache" ] || make_cache || say "the cache could not be made: the next run downloads the packages again"
install_packages

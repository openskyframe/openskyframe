#!/bin/sh
# Installs what Firefox and the tests need from the operating system, on CI's Ubuntu runners:
#   sh scripts/install-system-packages.sh <cache folder> <restored|make|none|""> <when the restore began>
# .github/actions/install-system-packages runs it (#471). The folder is used when it was restored whole, and made anew for
# the next run with "make". With "none" the job has no cache, and with "" its restore was stopped or failed: then neither.
# The time is in seconds since 1970, or "" where it is not known.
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
cache_is="$2"
# The restore and the installation have 285 s together, 15 s less than 5 minutes, so what a quick restore leaves goes to
# the download. Where it is not known when the restore began, it is taken to have used the minute it may take.
now="$(date +%s)"
case "$cache_is:$3" in
  none:*) began="$now" ;;
  *: | *:*[!0-9]*) began=$((now - 60)) ;;
  *) began="$3" ;;
esac
[ "$began" -le "$now" ] || began="$now"
deadline=$((began + 285))
attempt_limit="${ATTEMPT_LIMIT:-75}"
# Kept free for the installation, which took about 7 s on slow runners, when the downloads take all the time they may.
install_limit="${INSTALL_LIMIT:-30}"
ubuntu_sources="${UBUNTU_SOURCES:-/etc/apt/sources.list.d/ubuntu.sources}"

say() { echo "install-system-packages: $1"; }
# Shown on the page of the run too, as a cache that keeps failing would otherwise only make every job slower.
warn() { echo "::warning title=Operating system packages::$1"; }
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
if [ "$cache_is" = restored ] && [ -d "$cache/dists" ]; then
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
    warn "the restored cache lacks a package, or has one that apt refuses: downloading what is missing"
  else
    warn "the restored cache cannot be used: downloading everything"
  fi
else
  case "$cache_is" in
    restored) warn "the restored cache has no package lists: downloading everything" ;;
    make) say "there is no cache for this runner image and these packages yet: downloading everything, and making one" ;;
    none) say "this job uses no cache: downloading everything" ;;
    *) warn "the restore of the cache was stopped at its limit or failed: downloading everything" ;;
  esac
fi

# Only Ubuntu's own sources, and of them the two components with these packages.
sed 's/^Components:.*/Components: main universe/' "$ubuntu_sources" >"$work/ubuntu-only/2-ubuntu.sources" || fail "$ubuntu_sources cannot be read"
cp "$work/ubuntu-only/2-ubuntu.sources" "$work/sources"
say "the downloads have $(($(left) - install_limit)) seconds"
attempt=0
updated=""
last=""
while :; do
  time_left=$(($(left) - install_limit))
  # No attempt is made in the last few seconds: it would be stopped at once, and hide an error before it. The rule in
  # docs/agents/ticket-flow.md about running a job again goes by which of the two messages it is.
  if [ "$time_left" -le $((attempt_limit / 4)) ]; then
    [ "$last" != failed ] || fail "the download of the operating system packages failed: in the last of $attempt attempts apt reported an error, shown above"
    fail "the download of the operating system packages ran out of time after $attempt attempts"
  fi
  # The last attempt has all the time left, also where that is a little more than the others have.
  [ "$time_left" -le $((attempt_limit + attempt_limit / 4)) ] || time_left="$attempt_limit"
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
    124 | 137)
      last=stopped
      say "attempt $attempt to download the packages was stopped at its limit"
      ;;
    *)
      last=failed
      say "attempt $attempt to download the packages failed"
      # The lists may name packages the server no longer has, and the cache may be what is at fault.
      updated=""
      rm -f "$work/sources/1-cache.sources"
      sleep "${RETRY_PAUSE:-5}"
      ;;
  esac
done

# Makes the mirror of what was downloaded, for the next run, whole or not at all. What is in the folder by then is what
# a failed restore left. A restored cache that lacked a package is not made again: GitHub does not change a saved
# cache, and the next runner image or Playwright version starts a new one.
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
    [ -n "$path" ] || { say "$name is in none of the package lists"; return 1; }
    mkdir -p "$new/$(dirname "$path")" && cp "$file" "$new/$path" || return
  done
  chmod -R a+rX "$new" && mv "$new" "$cache"
}
archives="${APT_ARCHIVES:-/var/cache/apt/archives}"
# First what the job needs: the script ends in time without a cache made.
install_packages
if [ "$cache_is" = make ]; then
  rm -rf "$cache"
  if [ "$(left)" -lt 10 ]; then
    warn "no time was left to make the cache: the next run downloads the packages again"
  elif ! make_cache; then
    rm -rf "$cache"
    warn "the cache could not be made: the next run downloads the packages again"
  fi
fi

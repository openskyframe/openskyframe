// How CI installs what Firefox and the tests need from the operating system (#471): one step restores the package files
// from GitHub's cache, the next runs scripts/install-system-packages.sh, which installs from there or downloads, in
// attempts that each have a limit, and a third saves a new cache, each step within a limit of its own. The script
// runs here with stand-ins for apt-get, dpkg and sudo, as the machine that runs the tests may not be an Ubuntu; that the
// real apt refuses a changed cache is not shown here.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = readFileSync(join(root, "scripts/install-system-packages.sh"), "utf8");
const makeCache = readFileSync(join(root, "scripts/make-system-packages-cache.sh"), "utf8");
const restore = readFileSync(join(root, ".github/actions/restore-system-packages/action.yml"), "utf8");
const action = readFileSync(join(root, ".github/actions/install-system-packages/action.yml"), "utf8");
const workflows = readdirSync(join(root, ".github/workflows")).map((name) => ({ name, text: readFileSync(join(root, ".github/workflows", name), "utf8") }));
const scratch = mkdtempSync(join(tmpdir(), "system-packages-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

// Notes each call as "<command> <the sources it was given>". A download from Ubuntu hangs as often as the file hangs
// says, and otherwise puts each package the cache lacks into apt's folder. The packages are the libnss3-tools and
// openssl of the script and the libfirefox of the stand-in for Playwright. As on the runners, where command-not-found
// configures it, apt also wants an index of commands from each source that does not say which indexes it is for, and the
// cache has none.
const aptGet = `#!/bin/sh
for word in "$@"; do case "$word" in Dir::Etc::sourceparts=*) sources="\${word#*=}" ;; esac; done
names="$(ls "$sources" | tr '\\n' ' ' | sed 's/ $//')"
case " $* " in
  *" indextargets "*) echo "Packages noble main/binary-amd64/Packages $FAKE/lists/ubuntu_dists_noble_main_binary-amd64_Packages"; exit ;;
  *" update "*) echo "update $names" >>"$FAKE/calls"
    for source in "$sources"/*; do
      if ! grep -qx "Targets: Packages" "$source"; then
        echo "index of commands from \${source##*/}" >>"$FAKE/calls"
        case "$source" in *cache*) echo "E: Failed to fetch file:$CACHE/dists/noble/main/cnf/Commands-amd64  File not found" >&2; exit 100 ;; esac
      fi
    done
    case "$names" in *ubuntu*) ;; *) grep -q signed "$CACHE/dists/noble/InRelease"; exit ;; esac ;;
  *" --download-only "*) echo "download $names" >>"$FAKE/calls"
    for package in libfirefox libnss3-tools openssl; do
      case "$names" in *cache*) [ ! -f "$CACHE/pool/main/$package/\${package}_1_amd64.deb" ] || continue ;; esac
      case "$names" in *ubuntu*) ;; *) exit 100 ;; esac
      if [ -e "$FAKE/forbidden" ]; then echo "E: 403  Forbidden" >&2; exit 100; fi
      hangs="$(cat "$FAKE/hangs")"
      if [ "$hangs" -gt 0 ]; then echo $((hangs - 1)) >"$FAKE/hangs"; exec sleep 100; fi
      echo "fetched $package" >>"$FAKE/calls"
      echo "$package" >"$APT_ARCHIVES/\${package}_2%3a1_amd64.deb"
    done
    [ ! -e "$FAKE/unlisted" ] || echo other >"$APT_ARCHIVES/other_1_amd64.deb" ;;
  *) echo "install $names" >>"$FAKE/calls"; for word in "$@"; do case "$word" in lib*|openssl) echo "$word" >>"$FAKE/installed" ;; esac; done ;;
esac
`;

function run(name: string, { hangs = 0, cached, cache: cacheIs = cached ? "restored" : "make", seconds = 60, realPlaywright = false, forbidden = false, unlisted = false, slowCache = false, began, ownLimits = false }:
  { hangs?: number; cached?: string[]; cache?: "restored" | "make" | "none" | ""; seconds?: number; realPlaywright?: boolean; forbidden?: boolean; unlisted?: boolean; slowCache?: boolean; began?: string; ownLimits?: boolean }) {
  const folder = join(scratch, name);
  const [bin, lists, archives, cache] = ["bin", "lists", "archives", "cache"].map((part) => join(folder, part));
  for (const made of [bin, lists, archives]) mkdirSync(made, { recursive: true });
  const program = (file: string, text: string) => { writeFileSync(join(bin, file), text); chmodSync(join(bin, file), 0o755); };
  program("apt-get", aptGet);
  program("sudo", '#!/bin/sh\nexec "$@"\n');
  program("dpkg", "#!/bin/sh\necho amd64\n");
  program("apt-helper", `#!/bin/sh\n${slowCache ? "exec sleep 100" : 'cat "$2"'}\n`);
  if (!realPlaywright) program("npx", "#!/bin/sh\napt-get install -s --no-install-recommends libfirefox\n");
  writeFileSync(join(folder, "hangs"), String(hangs));
  writeFileSync(join(folder, "calls"), "");
  if (forbidden) writeFileSync(join(folder, "forbidden"), "");
  if (unlisted) writeFileSync(join(folder, "unlisted"), "");
  writeFileSync(join(folder, "ubuntu.sources"), "Types: deb\nURIs: http://ubuntu.example/\nSuites: noble\nComponents: main universe restricted multiverse\n");
  const inRelease = join(lists, "ubuntu_dists_noble_InRelease");
  writeFileSync(inRelease, "signed\n");
  writeFileSync(join(lists, "ubuntu_dists_noble_main_binary-amd64_Packages"), ["libfirefox", "libnss3-tools", "openssl"].map((one) => `Package: ${one}\nFilename: pool/main/${one}/${one}_1_amd64.deb\n`).join("\n"));
  if (cached) {
    mkdirSync(join(cache, "dists/noble"), { recursive: true });
    writeFileSync(join(cache, "dists/noble/InRelease"), "signed\n");
    for (const one of cached) {
      mkdirSync(join(cache, "pool/main", one), { recursive: true });
      writeFileSync(join(cache, "pool/main", one, `${one}_1_amd64.deb`), one);
    }
  }
  const deadline = Math.floor(Date.now() / 1000) + seconds;
  const result = spawnSync("sh", ["scripts/install-system-packages.sh", cache, cacheIs, began ?? String(deadline - seconds)], {
    cwd: root, encoding: "utf8", timeout: 90_000,
    env: {
      ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE: folder, CACHE: cache, APT_ARCHIVES: archives, APT_HELPER: join(bin, "apt-helper"),
      UBUNTU_SOURCES: join(folder, "ubuntu.sources"), ...(ownLimits ? {} : { TIME_LIMIT: String(seconds), ATTEMPT_LIMIT: "3", INSTALL_LIMIT: "2", RETRY_PAUSE: "0", CACHE_MINIMUM: "1" }), PLAYWRIGHT_HOST_PLATFORM_OVERRIDE: "ubuntu24.04-x64",
    },
  });
  const read = (file: string) => existsSync(join(folder, file)) ? readFileSync(join(folder, file), "utf8").trim().split("\n") : [];
  return { status: result.status, output: result.stdout + result.stderr, calls: read("calls"), installed: read("installed"), cache, inTime: Date.now() / 1000 <= deadline + 1 };
}

const fromUbuntu = (calls: string[]) => calls.filter((call) => call.includes("ubuntu") || call.startsWith("fetched"));

test("with a cache that has everything, nothing is asked of Ubuntu's mirror", () => {
  const { status, output, calls, installed } = run("cached", { cached: ["libfirefox", "libnss3-tools", "openssl"] });
  assert.equal(status, 0, output);
  assert.deepEqual(fromUbuntu(calls), []);
  assert.deepEqual(installed, ["libfirefox", "libnss3-tools", "openssl"]);
});

test("no index is asked for but the lists of packages, whatever else the runner image configures apt to fetch, so a cache without the others is used", () => {
  const hit = run("only-packages-cached", { cached: ["libfirefox", "libnss3-tools", "openssl"] });
  assert.match(hit.output, /installing from the cache alone/);
  assert.doesNotMatch(hit.output, /^::warning/m);
  const miss = run("only-packages-downloaded", {});
  for (const { status, output, calls } of [hit, miss]) {
    assert.equal(status, 0, output);
    assert.deepEqual(calls.filter((call) => call.startsWith("index of commands")), []);
  }
});

test("without a cache the packages are downloaded, and a cache with all of them and their signed lists is there for the next run", () => {
  const { status, output, calls, cache } = run("no-cache", {});
  assert.equal(status, 0, output);
  assert.deepEqual(calls, ["update 2-ubuntu.sources", "download 2-ubuntu.sources", "fetched libfirefox", "fetched libnss3-tools", "fetched openssl", "install 2-ubuntu.sources"]);
  assert.deepEqual(readdirSync(join(cache, "pool/main")).sort(), ["libfirefox", "libnss3-tools", "openssl"]);
  // The server's name of the file, without the epoch in apt's name for it.
  assert.ok(existsSync(join(cache, "pool/main/openssl/openssl_1_amd64.deb")));
  assert.equal(readFileSync(join(cache, "dists/noble/InRelease"), "utf8"), "signed\n");
  assert.match(readFileSync(join(cache, "dists/noble/main/binary-amd64/Packages"), "utf8"), /^Package: libfirefox$/m);
});

test("a download that does not finish is stopped at the attempt's own limit, and the second attempt succeeds", () => {
  const { status, output, calls } = run("hangs-once", { hangs: 1 });
  assert.equal(status, 0, output);
  assert.match(output, /attempt 1 to download the packages was stopped at its limit/);
  assert.doesNotMatch(output, /attempt 2/);
  // The lists that the first attempt got are kept.
  assert.equal(calls.filter((call) => call.startsWith("update")).length, 1);
  assert.equal(calls.at(-1), "install 2-ubuntu.sources");
});

test("a download that never finishes ends with an error that names it, before the time is over", () => {
  const { status, output, installed, inTime } = run("hangs-always", { hangs: 1000, seconds: 8 });
  assert.equal(status, 1, output);
  assert.match(output, /the download of the operating system packages ran out of time after \d+ attempts/);
  assert.ok(inTime, "Expected the script to end before its time was over");
  assert.deepEqual(installed, []);
});

test("a server that answers with an error is told from one that is slow, and the rules about running a job again name the message of each", () => {
  const { status, output, installed } = run("forbidden", { forbidden: true, seconds: 6 });
  assert.equal(status, 1, output);
  assert.match(output, /the download of the operating system packages failed: in the last of \d+ attempts apt reported an error, shown above/);
  assert.doesNotMatch(output, /ran out of time/);
  assert.deepEqual(installed, []);
  const rules = readFileSync(join(root, "docs/agents/ticket-flow.md"), "utf8");
  const slow = rules.match(/^- A Firefox download or OS package install that timed out.*$/m)?.[0] ?? "";
  assert.ok(slow.includes("`the download of the operating system packages ran out of time`"));
  assert.ok(script.includes("the download of the operating system packages ran out of time"));
  // Of the errors that apt reports, only a connection that could not be made.
  const unconnected = rules.match(/^- An OS package install that could not connect.*$/m)?.[0] ?? "";
  assert.ok(unconnected.includes("`the download of the operating system packages failed`"));
  assert.ok(unconnected.includes("`Could not connect to <server>`"));
});

test("what a failed restore left is not used, and the cache made in its place is whole", () => {
  const { status, output, calls, cache } = run("half-restored", { cached: ["libfirefox"], cache: "make" });
  assert.equal(status, 0, output);
  assert.equal(calls.filter((call) => call.startsWith("fetched")).length, 3);
  assert.deepEqual(readdirSync(join(cache, "pool/main")).sort(), ["libfirefox", "libnss3-tools", "openssl"]);
});

test("a package file that is in none of the lists leaves no cache to save, and the packages are installed all the same", () => {
  const { status, output, installed, cache } = run("unlisted", { unlisted: true });
  assert.equal(status, 0, output);
  assert.match(output, /other_1_amd64\.deb is in none of the package lists/);
  assert.match(output, /^::warning .*::the cache could not be made/m);
  assert.ok(!existsSync(cache));
  assert.equal(installed.length, 3);
});

test("making the cache is stopped before the script's time is over, and then there is none to save", () => {
  const { status, output, installed, cache, inTime } = run("slow-cache", { slowCache: true, seconds: 12 });
  assert.equal(status, 0, output);
  assert.match(output, /^::warning .*::making the cache ran out of time/m);
  assert.ok(!existsSync(cache));
  assert.ok(inTime, "Expected the script to end before its time was over");
  assert.equal(installed.length, 3);
});

test("after a restore that was stopped, and in the release, no cache is used and none is made", () => {
  for (const cacheIs of ["", "none"] as const) {
    const { status, output, calls, cache } = run(`unused-${cacheIs}`, { cached: ["libfirefox"], cache: cacheIs });
    assert.equal(status, 0, output);
    assert.equal(calls.filter((call) => call.startsWith("fetched")).length, 3);
    assert.deepEqual(readdirSync(join(cache, "pool/main")), ["libfirefox"]);
  }
});

test("each reason to download has a message of its own, and a cache that does not work is a warning on the page of the run", () => {
  const first = (name: string, options: Parameters<typeof run>[1]) => run(name, options).output.split("\n").find((line) => /^(::warning|install-system-packages:)/.test(line)) ?? "";
  assert.equal(first("said-hit", { cached: ["libfirefox", "libnss3-tools", "openssl"] }), "install-system-packages: installing from the cache alone");
  assert.match(first("said-miss", {}), /^install-system-packages: there is no cache for this runner image and these packages yet/);
  assert.match(first("said-release", { cache: "none" }), /^install-system-packages: this job uses no cache/);
  assert.match(first("said-stopped", { cache: "" }), /^::warning title=[^:]+::the restore of the cache was stopped at its limit or failed/);
  assert.match(first("said-incomplete", { cached: ["openssl"] }), /^::warning title=[^:]+::the restored cache lacks a package/);
  assert.match(first("said-empty", { cache: "restored" }), /^::warning title=[^:]+::the restored cache has no package lists/);
});

test("a package that the cache lacks is downloaded, and only that one", () => {
  const { status, output, calls, installed } = run("incomplete", { cached: ["libfirefox", "openssl"] });
  assert.equal(status, 0, output);
  assert.deepEqual(calls.filter((call) => call.startsWith("fetched")), ["fetched libnss3-tools"]);
  assert.deepEqual(installed, ["libfirefox", "libnss3-tools", "openssl"]);
});

test("a cache whose lists apt refuses is not used", () => {
  const folder = join(scratch, "refused");
  mkdirSync(join(folder, "cache/dists/noble"), { recursive: true });
  writeFileSync(join(folder, "cache/dists/noble/InRelease"), "changed\n");
  const { status, output, calls } = run("refused", { cache: "restored" });
  assert.equal(status, 0, output);
  assert.match(output, /^::warning .*::the restored cache cannot be used/m);
  assert.ok(calls.filter((call) => !call.startsWith("update")).every((call) => !call.includes("cache")), calls.join("\n"));
});

test("the packages are those that the installed Playwright names for Firefox, and the two that the tests use besides", () => {
  const { status, output, installed } = run("playwright", { realPlaywright: true });
  assert.equal(status, 0, output);
  for (const one of ["libgtk-3-0t64", "libdbus-1-3", "libnss3-tools", "openssl"]) assert.ok(installed.includes(one), `Expected ${one} in ${installed.join(" ")}`);
});

test("apt keeps checking signatures: nothing here turns a check off", () => {
  for (const text of [script, makeCache, action, restore]) assert.doesNotMatch(text, /trusted[:=]|allow-(?:unauthenticated|insecure|downgrade)|AllowInsecure|no-check|force-yes|Verify-/i);
  assert.match(script, /Signed-By: \/usr\/share\/keyrings\/ubuntu-archive-keyring\.gpg/);
});

test("the restore, the download and the installation end within 5 minutes in every case, and the download has what the restore leaves", () => {
  const now = () => Math.floor(Date.now() / 1000);
  // The seconds the restore took, what it says of the cache, and when it says it began.
  const cases = {
    "quick miss": { took: 3, cache: "make", began: () => String(now() - 3), least: 240 },
    "restore stopped at its minute": { took: 60, cache: "", began: () => String(now() - 60), least: 185 },
    "no time recorded": { took: 60, cache: "", began: () => "", least: 185 },
    "a time that is none": { took: 60, cache: "", began: () => "12:30", least: 185 },
    "a time to come": { took: 60, cache: "make", began: () => String(now() + 1000), least: 185 },
    "a time long ago": { took: 60, cache: "make", began: () => "5", least: 185 },
    "release": { took: 0, cache: "none", began: () => "", least: 240 },
  } as const;
  const kept = Number(script.match(/INSTALL_LIMIT:-(\d+)/)?.[1]);
  assert.ok(kept >= 20);
  for (const [name, { took, cache, began, least }] of Object.entries(cases)) {
    const { status, output } = run(`time-${name}`, { cache, began: began(), ownLimits: true });
    assert.equal(status, 0, output);
    const download = Number(output.match(/the downloads have (\d+) seconds/)?.[1]);
    assert.ok(download >= least, `${name}: ${download} s for the download`);
    // A second for the clock to tick between the two readings.
    assert.ok(took + download + kept <= 286, `${name}: ${took} s, ${download} s and ${kept} s`);
  }
});

test("the cache's key names the system release, the architecture, the runner image, the Playwright version and the script with the other packages", () => {
  assert.match(restore, /script=\$\(cat scripts\/install-system-packages\.sh scripts\/make-system-packages-cache\.sh \| sha256sum/);
  const key = restore.match(/key=(.*)" >>/)?.[1];
  assert.equal(key, "system-packages-$system-image-${ImageVersion:-unknown}-playwright-$playwright-script-$script");
  assert.match(restore, /system=.*\$ID-\$VERSION_ID-\$\(dpkg --print-architecture\)/);
  assert.doesNotMatch(restore, /^\s*restore-keys:/m);
});

const minutes = (step: string) => Number(step.match(/^ {8}timeout-minutes: (\d+)$/m)?.[1] ?? Infinity);

/**
 * What is wrong with how a workflow's jobs install the packages. Each job that has Playwright's Firefox installs them in
 * one step of at most 5 minutes, and no step does in another way. In the CI workflow a restore of at most 1 minute comes
 * before and a save after, neither able to fail the job, and the installation is told when the restore began, from which
 * the script counts the time they have together. The release uses no such cache.
 */
function problems(workflow: string, cached: boolean) {
  const found: string[] = [];
  const jobs = workflow.slice(workflow.search(/^jobs:$/m)).split(/^ {2}(?=[\w-]+:$)/m).slice(1);
  for (const job of jobs) {
    const name = job.slice(0, job.indexOf(":"));
    const steps = job.split(/^ {6}- /m).slice(1).map((step) => step.replace(/^ *#.*\n/gm, ""));
    const at = (pattern: RegExp) => steps.flatMap((step, index) => pattern.test(step) ? [index] : []);
    const installs = at(/uses: \.\/\.github\/actions\/install-system-packages$/m);
    const restores = at(/uses: \.\/\.github\/actions\/restore-system-packages$/m);
    const saves = at(/path: \/var\/tmp\/openskyframe-system-packages$/m);
    if (at(/playwright-core install firefox/).length > 0 && installs.length !== 1) found.push(`${name}: ${installs.length} steps install the packages`);
    for (const index of installs) {
      if (!(minutes(steps[index]) <= 5)) found.push(`${name}: ${minutes(steps[index])} minutes for the installation`);
      const order = cached ? [index - 1, index, index + 1] : [index];
      if (`${[...restores, index, ...saves]}` !== `${order}`) found.push(`${name}: the restore and the save are not as expected`);
      const told = cached ? "          cache: ${{ steps.system-packages.outputs.cache }}\n          began: ${{ steps.system-packages.outputs.began }}\n" : "          cache: none\n";
      if (!steps[index].includes(`        with:\n${told}`)) found.push(`${name}: the installation is not told of the cache`);
    }
    for (const [index, most] of [...restores.map((one) => [one, 1]), ...saves.map((one) => [one, 2])]) {
      if (minutes(steps[index]) > most || !/^ {8}continue-on-error: true$/m.test(steps[index])) found.push(`${name}: a cache step can hold up or fail the job`);
    }
    for (const index of saves) {
      if (!/^ {8}if: steps\.system-packages\.outputs\.cache == 'make'$/m.test(steps[index]) || !/uses: actions\/cache\/save@/.test(steps[index])) found.push(`${name}: the save is not only of a cache that was made`);
    }
    for (const step of steps) {
      // Not the step that installs age, nor what is installed inside a container.
      const own = step.split("\n").filter((line) => !/^\s*docker exec /.test(line)).join("\n").replace("sudo apt-get install -y --no-install-recommends age", "");
      if (/install-deps|install --with-deps|\bapt(?:-get)? |install-system-packages\.sh/.test(own)) found.push(`${name}: a step installs packages by itself`);
    }
  }
  return found;
}

test("every job with Firefox installs the packages with the action, within its limits, and the release without a cache", () => {
  for (const { name, text } of workflows) assert.deepEqual(problems(text, name !== "release.yml"), [], name);
  const using = workflows.flatMap(({ text }) => [...text.matchAll(/uses: \.\/\.github\/actions\/install-system-packages$/gm)]);
  assert.equal(using.length, 8, "Expected the seven jobs of ci.yml and the image job of release.yml");
  // A post step of an action has no limit, and actions/cache itself saves in one.
  for (const text of [restore, action]) assert.doesNotMatch(text, /uses: actions\/cache@/);
});

test("a job that installs the packages otherwise, or whose steps may take longer, is found", () => {
  const { text } = workflows.find(({ name }) => name === "ci.yml") ?? assert.fail("Expected ci.yml");
  const changed = (from: string, to: string) => {
    assert.ok(text.includes(from), `Expected ${from}`);
    return problems(text.replace(from, to), true);
  };
  const install = "        timeout-minutes: 5\n        uses: ./.github/actions/install-system-packages\n";
  const restoring = "        timeout-minutes: 1\n        continue-on-error: true\n        uses: ./.github/actions/restore-system-packages\n";
  assert.deepEqual(changed(install, install.replace("5", "6")), ["firefox: 6 minutes for the installation"]);
  assert.deepEqual(changed("          began: ${{ steps.system-packages.outputs.began }}\n", ""), ["firefox: the installation is not told of the cache"]);
  assert.deepEqual(changed(restoring, restoring.replace("1", "2")), ["firefox: a cache step can hold up or fail the job"]);
  assert.deepEqual(changed(restoring, restoring.replace("        timeout-minutes: 1\n", "")), ["firefox: a cache step can hold up or fail the job"]);
  assert.deepEqual(changed(restoring, restoring.replace("        continue-on-error: true\n", "")), ["firefox: a cache step can hold up or fail the job"]);
  assert.deepEqual(changed("        if: steps.system-packages.outputs.cache == 'make'\n", ""), ["firefox: the save is not only of a cache that was made"]);
  assert.deepEqual(changed(install, "        run: npx --no-install playwright-core install-deps firefox\n"), ["firefox: 0 steps install the packages", "firefox: a step installs packages by itself"]);
  const next = "      - name: Browser tests without WAN access\n";
  assert.deepEqual(changed(next, `      - run: sudo apt-get install -y libnss3-tools\n${next}`), ["firefox: a step installs packages by itself"]);
  const release = workflows.find(({ name }) => name === "release.yml") ?? assert.fail("Expected release.yml");
  assert.deepEqual(problems(release.text.replace("      - name: Install what Firefox", `      - name: Restore\n${restoring}      - name: Install what Firefox`), false).at(-1), "image: the restore and the save are not as expected");
});

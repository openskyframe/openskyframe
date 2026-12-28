// How CI installs what Firefox and the tests need from the operating system (#471): the action
// .github/actions/install-system-packages keeps the package files in GitHub's cache, and its script,
// scripts/install-system-packages.sh, installs from there or downloads, in attempts that each have a limit. The script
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
const action = readFileSync(join(root, ".github/actions/install-system-packages/action.yml"), "utf8");
const workflows = readdirSync(join(root, ".github/workflows")).map((name) => ({ name, text: readFileSync(join(root, ".github/workflows", name), "utf8") }));
const scratch = mkdtempSync(join(tmpdir(), "system-packages-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

// Notes each call as "<command> <the sources it was given>". A download from Ubuntu hangs as often as the file hangs
// says, and otherwise puts each package the cache lacks into apt's folder. The packages are the libnss3-tools and
// openssl of the script and the libfirefox of the stand-in for Playwright.
const aptGet = `#!/bin/sh
for word in "$@"; do case "$word" in Dir::Etc::sourceparts=*) sources="\${word#*=}" ;; esac; done
names="$(ls "$sources" | tr '\\n' ' ' | sed 's/ $//')"
case " $* " in
  *" indextargets "*) echo "Packages noble main/binary-amd64/Packages $FAKE/lists/ubuntu_dists_noble_main_binary-amd64_Packages"; exit ;;
  *" update "*) echo "update $names" >>"$FAKE/calls"
    case "$names" in *ubuntu*) ;; *) grep -q signed "$CACHE/dists/noble/InRelease"; exit ;; esac ;;
  *" --download-only "*) echo "download $names" >>"$FAKE/calls"
    for package in libfirefox libnss3-tools openssl; do
      case "$names" in *cache*) [ ! -f "$CACHE/pool/main/$package/\${package}_1_amd64.deb" ] || continue ;; esac
      case "$names" in *ubuntu*) ;; *) exit 100 ;; esac
      hangs="$(cat "$FAKE/hangs")"
      if [ "$hangs" -gt 0 ]; then echo $((hangs - 1)) >"$FAKE/hangs"; exec sleep 100; fi
      echo "fetched $package" >>"$FAKE/calls"
      echo "$package" >"$APT_ARCHIVES/\${package}_2%3a1_amd64.deb"
    done ;;
  *) echo "install $names" >>"$FAKE/calls"; for word in "$@"; do case "$word" in lib*|openssl) echo "$word" >>"$FAKE/installed" ;; esac; done ;;
esac
`;

function run(name: string, { hangs = 0, cached, seconds = 60, realPlaywright = false }: { hangs?: number; cached?: string[]; seconds?: number; realPlaywright?: boolean }) {
  const folder = join(scratch, name);
  const [bin, lists, archives, cache] = ["bin", "lists", "archives", "cache"].map((part) => join(folder, part));
  for (const made of [bin, lists, archives]) mkdirSync(made, { recursive: true });
  const program = (file: string, text: string) => { writeFileSync(join(bin, file), text); chmodSync(join(bin, file), 0o755); };
  program("apt-get", aptGet);
  program("sudo", '#!/bin/sh\nexec "$@"\n');
  program("dpkg", "#!/bin/sh\necho amd64\n");
  program("apt-helper", '#!/bin/sh\ncat "$2"\n');
  if (!realPlaywright) program("npx", "#!/bin/sh\napt-get install -s --no-install-recommends libfirefox\n");
  writeFileSync(join(folder, "hangs"), String(hangs));
  writeFileSync(join(folder, "calls"), "");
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
  const result = spawnSync("sh", ["scripts/install-system-packages.sh", cache, String(deadline)], {
    cwd: root, encoding: "utf8", timeout: 90_000,
    env: {
      ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE: folder, CACHE: cache, APT_ARCHIVES: archives, APT_HELPER: join(bin, "apt-helper"),
      UBUNTU_SOURCES: join(folder, "ubuntu.sources"), ATTEMPT_LIMIT: "3", INSTALL_LIMIT: "2", RETRY_PAUSE: "0", PLAYWRIGHT_HOST_PLATFORM_OVERRIDE: "ubuntu24.04-x64",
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
  assert.match(output, /the download of the operating system packages did not finish in \d+ attempts/);
  assert.ok(inTime, "Expected the script to end before its time was over");
  assert.deepEqual(installed, []);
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
  const { status, output, calls } = run("refused", {});
  assert.equal(status, 0, output);
  assert.match(output, /the cache cannot be used/);
  assert.ok(calls.filter((call) => !call.startsWith("update")).every((call) => !call.includes("cache")), calls.join("\n"));
});

test("the packages are those that the installed Playwright names for Firefox, and the two that the tests use besides", () => {
  const { status, output, installed } = run("playwright", { realPlaywright: true });
  assert.equal(status, 0, output);
  for (const one of ["libgtk-3-0t64", "libdbus-1-3", "libnss3-tools", "openssl"]) assert.ok(installed.includes(one), `Expected ${one} in ${installed.join(" ")}`);
});

test("apt keeps checking signatures: nothing here turns a check off", () => {
  for (const text of [script, action]) assert.doesNotMatch(text, /trusted[:=]|allow-(?:unauthenticated|insecure|downgrade)|AllowInsecure|no-check|force-yes|Verify-/i);
  assert.match(script, /Signed-By: \/usr\/share\/keyrings\/ubuntu-archive-keyring\.gpg/);
});

test("two attempts and the installation fit in the script's time, and that ends before the step's 5 minutes", () => {
  const number = (text: string, pattern: RegExp) => Number(text.match(pattern)?.[1] ?? assert.fail(`Expected ${pattern}`));
  const all = number(action, /date \+%s\) \+ (\d+)\)\)/);
  const attempt = number(script, /ATTEMPT_LIMIT:-(\d+)/);
  const install = number(script, /INSTALL_LIMIT:-(\d+)/);
  assert.ok(all < 300);
  assert.ok(2 * attempt + install <= all);
});

test("the cache's key names the system release, the architecture, the runner image, the Playwright version and the script with the other packages", () => {
  const key = action.match(/key=(.*)" >>/)?.[1];
  assert.equal(key, "system-packages-$system-image-${ImageVersion:-unknown}-playwright-$playwright-script-$script");
  assert.match(action, /system=.*\$ID-\$VERSION_ID-\$\(dpkg --print-architecture\)/);
  assert.doesNotMatch(action, /^\s*restore-keys:/m);
});

/** What is wrong with how a workflow's jobs install the packages: each job that has Playwright's Firefox uses the action once, within 5 minutes, and no step installs them otherwise. */
function problems(workflow: string) {
  const found: string[] = [];
  const jobs = workflow.slice(workflow.search(/^jobs:$/m)).split(/^ {2}(?=[\w-]+:$)/m).slice(1);
  for (const job of jobs) {
    const name = job.slice(0, job.indexOf(":"));
    const steps = job.split(/^ {6}- /m).slice(1).map((step) => step.replace(/^ *#.*\n/gm, ""));
    const uses = steps.filter((step) => /uses: \.\/\.github\/actions\/install-system-packages$/m.test(step));
    if (steps.some((step) => /playwright-core install firefox/.test(step)) && uses.length !== 1) found.push(`${name}: ${uses.length} steps use the action`);
    for (const step of uses) {
      const limit = Number(step.match(/^ {8}timeout-minutes: (\d+)$/m)?.[1] ?? Infinity);
      if (limit > 5) found.push(`${name}: a limit of ${limit} minutes`);
    }
    for (const step of steps) {
      // Not the step that installs age, nor what is installed inside a container.
      const own = step.split("\n").filter((line) => !/^\s*docker exec /.test(line)).join("\n").replace("sudo apt-get install -y --no-install-recommends age", "");
      if (/install-deps|install --with-deps|\bapt(?:-get)? |install-system-packages\.sh/.test(own)) found.push(`${name}: a step installs packages by itself`);
    }
  }
  return found;
}

test("every job with Firefox installs the packages with the action, within 5 minutes, and none in another way", () => {
  for (const { name, text } of workflows) assert.deepEqual(problems(text), [], name);
  const using = workflows.flatMap(({ text }) => [...text.matchAll(/uses: \.\/\.github\/actions\/install-system-packages$/gm)]);
  assert.equal(using.length, 6, "Expected the five jobs of ci.yml and the image job of release.yml");
});

test("a job that installs the packages otherwise, or has a longer limit, is found", () => {
  const { text } = workflows.find(({ name }) => name === "ci.yml") ?? assert.fail("Expected ci.yml");
  const step = "timeout-minutes: 5\n        uses: ./.github/actions/install-system-packages\n";
  assert.ok(text.includes(step));
  assert.deepEqual(problems(text.replace(step, step.replace("5", "6"))), ["firefox: a limit of 6 minutes"]);
  assert.deepEqual(problems(text.replace(step, step.replace("timeout-minutes: 5\n        ", ""))), ["firefox: a limit of Infinity minutes"]);
  assert.deepEqual(problems(text.replace(step, "timeout-minutes: 5\n        run: npx --no-install playwright-core install-deps firefox\n")),
    ["firefox: 0 steps use the action", "firefox: a step installs packages by itself"]);
  assert.deepEqual(problems(text.replace(step, `${step}      - run: sudo apt-get install -y libnss3-tools\n`)), ["firefox: a step installs packages by itself"]);
});

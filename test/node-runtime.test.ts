// The supported Node runtime: the range the server and every command check the running version against, and the one
// exact version a supported installation runs, recorded in .node-version.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { get } from "node:https";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { nodeVersionRefusal, supportedNodeRange } from "../src/node-runtime.ts";
import { serverCertificates } from "./update-household.ts";

const manifest: { engines: { node: string } } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const pinned = readFileSync(new URL("../.node-version", import.meta.url), "utf8").trim();
const dockerfile = readFileSync(new URL("../Dockerfile", import.meta.url), "utf8");
const record = readFileSync(new URL("../docs/release/v0.1-evidence-record.md", import.meta.url), "utf8");
const workflow = (name: string) => readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8");

test("a Node version below the supported range is refused, naming the version found and the range", () => {
  assert.equal(nodeVersionRefusal("22.17.1"), "OpenSkyframe 0.1.0-dev cannot run on Node 22.17.1: it runs on Node >=22.18.0 <25.");
  assert.equal(nodeVersionRefusal("20.19.0"), "OpenSkyframe 0.1.0-dev cannot run on Node 20.19.0: it runs on Node >=22.18.0 <25.");
});

test("a Node version above the supported range is refused, naming the version found and the range", () => {
  assert.equal(nodeVersionRefusal("25.0.0"), "OpenSkyframe 0.1.0-dev cannot run on Node 25.0.0: it runs on Node >=22.18.0 <25.");
  assert.equal(nodeVersionRefusal("26.13.1"), "OpenSkyframe 0.1.0-dev cannot run on Node 26.13.1: it runs on Node >=22.18.0 <25.");
});

test("a Node version inside the supported range is accepted", () => {
  for (const version of ["22.18.0", "22.23.3", "23.0.0", "24.0.0", "24.23.0", "24.99.99"]) {
    assert.equal(nodeVersionRefusal(version), undefined, version);
  }
});

test("with no Node version to check, as when a test drives an entry point's function without one, nothing is refused", () => {
  assert.equal(nodeVersionRefusal(undefined), undefined);
});

/** A data directory's path that is not there yet, removed when the test ends. */
function absentDataDirectory(t: TestContext) {
  const scratch = mkdtempSync(join(tmpdir(), "openskyframe-node-runtime-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  return join(scratch, "household");
}

/**
 * Runs an entry point of `src/` as a program, as a service manager does, with the settings given and nothing else.
 * Given a Node version, the program sees that version as the one running it: a module loaded before it replaces the
 * version Node reports, which stands in for running it on that Node.
 */
function runAsProgram(entryPoint: string, args: string[], environment: Record<string, string>, nodeVersion?: string) {
  const injected = nodeVersion === undefined ? [] : [
    `--import=data:text/javascript,Object.defineProperty(process.versions,"node",{value:${JSON.stringify(nodeVersion)}})`,
  ];
  const { status, stdout, stderr } = spawnSync(process.execPath, [
    ...injected, fileURLToPath(new URL(`../src/${entryPoint}`, import.meta.url)), ...args,
  ], { env: { PATH: process.env.PATH, ...environment }, encoding: "utf8", timeout: 20_000, input: "" });
  // Node warns on standard error when the server's modules strip browser source; that warning is Node's, not ours.
  const errors = stderr.split("\n").filter((line) => line !== "" && !/ExperimentalWarning|--trace-warnings/.test(line));
  return { status, output: stdout.split("\n").filter((line) => line !== ""), errors };
}

const refusedOn = (nodeVersion: string) => `OpenSkyframe 0.1.0-dev cannot run on Node ${nodeVersion}: it runs on Node >=22.18.0 <25.`;

test("the server's entry point started as a program on a Node version outside the supported range exits with status 1 and the refusal, before it reads its settings or opens the household's data", (t) => {
  const directory = absentDataDirectory(t);
  const { certPath, keyPath } = serverCertificates();
  const settings = {
    "with no TLS settings": { OPENSKYFRAME_DATA_DIR: directory },
    "with every setting": {
      OPENSKYFRAME_DATA_DIR: directory, OPENSKYFRAME_HOST: "127.0.0.1", OPENSKYFRAME_PORT: "0",
      OPENSKYFRAME_TLS_CERT: certPath, OPENSKYFRAME_TLS_KEY: keyPath,
    },
  };

  for (const nodeVersion of ["22.17.1", "25.0.0", "26.13.1"]) {
    for (const [name, environment] of Object.entries(settings)) {
      const started = runAsProgram("server.ts", [], environment, nodeVersion);

      assert.deepEqual(started, { status: 1, output: [], errors: [refusedOn(nodeVersion)] }, `On Node ${nodeVersion} ${name}`);
      assert.equal(existsSync(directory), false, `On Node ${nodeVersion} ${name} the data directory was made`);
    }
  }
});

test("the command entry point run as a program on a Node version outside the supported range exits with status 1 and the refusal", (t) => {
  const directory = absentDataDirectory(t);

  for (const nodeVersion of ["22.17.1", "26.13.1"]) {
    for (const args of [["diagnostics"], ["prepare-update"], []]) {
      const run = runAsProgram("command.ts", args, { OPENSKYFRAME_DATA_DIR: directory }, nodeVersion);

      assert.deepEqual(run, { status: 1, output: [], errors: [refusedOn(nodeVersion)] }, `${args.join(" ")} on Node ${nodeVersion}`);
    }
  }
  assert.equal(existsSync(directory), false);
});

// On a Node outside the supported range, as in CI's job on the current Node release line, the server refuses to start.
const skippedWhereNodeIsUnsupported = { skip: nodeVersionRefusal(process.versions.node) };

test("the server's entry point prints its version as its first line, so a start that fails still shows it", skippedWhereNodeIsUnsupported, (t) => {
  const started = runAsProgram("server.ts", [], { OPENSKYFRAME_DATA_DIR: absentDataDirectory(t) });

  assert.deepEqual(started, {
    status: 1,
    output: ["OpenSkyframe 0.1.0-dev is starting."],
    errors: ["Set OPENSKYFRAME_TLS_CERT and OPENSKYFRAME_TLS_KEY and use a valid OPENSKYFRAME_PORT."],
  });
});

test("the package manifest's supported range is the one the runtime check holds", () => {
  assert.equal(manifest.engines.node, ">=22.18.0 <25");
  assert.equal(supportedNodeRange, manifest.engines.node);
});

// The other Node 22 jobs run the newest 22, which hid a query that only the lowest version refuses (#572).
test("CI's lowest-node job runs exactly the lowest Node version that the manifest allows, and its failure fails CI", () => {
  const lowest = job(workflow("ci"), "lowest-node");
  const versions = [...lowest.matchAll(/^ {10}node-version.*$/gm)].map(([line]) => line.trim());

  assert.deepEqual(versions, [`node-version: "${/^>=(\S+) /.exec(manifest.engines.node)?.[1]}"`]);
  assert.doesNotMatch(lowest, /continue-on-error/);
});

test("the pinned Node version recorded in the repository is one exact Node 24 version inside the manifest's supported range", () => {
  assert.match(pinned, /^24\.\d+\.\d+$/);
  assert.equal(nodeVersionRefusal(pinned), undefined);
});

test("the README states the supported runtime and the range, and that Node 22.18 or later is a development configuration, and the ADRs state the same range", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const readme = read("../README.md");

  assert.match(readme, /The supported runtime is the one Node\.js 24 version pinned in \[`\.node-version`\]\(\.node-version\), which the runtime image and the native server package carry\./);
  assert.match(readme, /Node\.js 22\.18 or later is a development configuration/);
  assert.match(readme, /A Node\.js too old to load the server's TypeScript sources fails in Node's own module loader before the check runs/);
  const decision = read("../docs/adr/0016-supported-node-versions-are-pinned-and-bounded.md");
  assert.match(decision, /the one the runtime image and the native server package carry, so the container-free installation path/);
  assert.match(decision, /A Node too old to load the TypeScript sources, one without type stripping, fails in Node's own module loader before the check runs/);
  for (const path of ["../README.md", "../docs/adr/0013-browser-source-is-type-stripped-typescript.md", "../docs/adr/0016-supported-node-versions-are-pinned-and-bounded.md"]) {
    assert.deepEqual([...read(path).matchAll(/`(>=[^`]*)`/g)].map((match) => match[1]), [manifest.engines.node], path);
  }
});

test("the runtime image copies exactly the pinned Node version, and both its base images are pinned by digest", () => {
  const stages = [...dockerfile.matchAll(/^FROM (.+)$/gm)].map((match) => match[1]);

  assert.deepEqual(stages.map((stage) => stage?.replace(/@sha256:[0-9a-f]{64}/, "@sha256:<digest>")), [
    `node:${pinned}-trixie-slim@sha256:<digest> AS node`,
    "node AS release-tree",
    "debian:trixie-slim@sha256:<digest> AS runtime",
  ]);
  assert.match(dockerfile, /^COPY --from=node \/usr\/local\/bin\/node \/usr\/local\/bin\/node$/m);
});

test("the runtime image's health check is the health command, run as the server's own settings configure it, with a limit longer than the command's own wait", () => {
  const healthChecks = [...dockerfile.matchAll(/^HEALTHCHECK (.+)$/gm)].map((match) => match[1]);

  assert.deepEqual(healthChecks, [
    "--start-period=60s --start-interval=1s --interval=30s --timeout=10s --retries=3 CMD [\"node\", \"src/command.ts\", \"health\", \"--wait\", \"5\"]",
  ]);
});

/** The runtime warnings the release evidence record lists as the ones the server writes on the pinned Node. */
function listedRuntimeWarnings() {
  const start = record.indexOf("\n### Runtime warnings\n");
  assert.notEqual(start, -1, "the release evidence record has no runtime warnings section");
  const text = record.slice(start + 1).split(/\n#+ /)[0]!.slice("### Runtime warnings\n".length);
  return text.split("\n").filter((line) => line.startsWith("| `")).map((line) => /^\| `([^`]+)` \|/.exec(line)![1]!);
}

/** A port on the loopback address that nothing listens on. */
const freePort = () => new Promise<number>((resolve) => {
  const listener = createServer().listen(0, "127.0.0.1", () => {
    const address = listener.address();
    listener.close(() => resolve(typeof address === "object" && address ? address.port : 0));
  });
});

/** The status of a GET over HTTPS to the server on a loopback port, its certificate verified against the authority given. */
const statusOf = (port: number, path: string, ca: string) => new Promise<number>((resolve, reject) => {
  get({ host: "127.0.0.1", port, path, ca }, (reply) => {
    reply.resume();
    reply.on("end", () => resolve(reply.statusCode ?? 0));
  }).on("error", reject);
});

/** A line Node writes for a process warning, with or without the warning's code. */
const nodeWarning = /^\(node:\d+\) (?:\[[A-Z0-9_]+\] )?(\w*Warning): (.*)$/;
const traceHint = "(Use `node --trace-warnings ...` to show where the warning was created)";

// The record lists the runtime warnings of the pinned Node; on another Node, as in CI's Node 22 job, they differ.
const onThePinnedNode = { skip: process.versions.node === pinned ? false : `The record lists the runtime warnings of Node ${pinned}, and this is Node ${process.versions.node}` };

test("the server started on the pinned Node, serving its health and its first page, writes no runtime warning to its log other than those the release evidence record lists, and writes each of them", onThePinnedNode, async (t) => {
  const listed = listedRuntimeWarnings();
  const { certPath, keyPath, caPath } = serverCertificates();
  const port = await freePort();
  const server = spawn(process.execPath, [fileURLToPath(new URL("../src/server.ts", import.meta.url))], {
    env: {
      PATH: process.env.PATH, OPENSKYFRAME_DATA_DIR: absentDataDirectory(t), OPENSKYFRAME_HOST: "127.0.0.1",
      OPENSKYFRAME_PORT: String(port), OPENSKYFRAME_TLS_CERT: certPath, OPENSKYFRAME_TLS_KEY: keyPath,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => server.kill("SIGKILL"));
  let output = "";
  let errors = "";
  server.stderr.on("data", (chunk: Buffer) => { errors += chunk; });
  const exited = new Promise<number | null>((resolve) => server.on("close", resolve));
  await new Promise<void>((resolve, reject) => {
    server.stdout.on("data", (chunk: Buffer) => {
      output += chunk;
      if (/ is available at https:/.test(output)) resolve();
    });
    server.on("exit", () => reject(new Error(`The server stopped before it was available: ${errors}`)));
  });
  const ca = readFileSync(caPath, "utf8");
  assert.equal(await statusOf(port, "/health", ca), 200);
  assert.ok(await statusOf(port, "/", ca) < 500);
  server.kill("SIGTERM");
  assert.equal(await exited, 0);

  const lines = [...output.split("\n"), ...errors.split("\n")].filter((line) => line !== "");
  const written = [...new Set(lines.flatMap((line) => {
    const warning = nodeWarning.exec(line);
    return warning ? [`${warning[1]}: ${warning[2]}`] : [];
  }))];
  assert.deepEqual(written.filter((warning) => !listed.includes(warning)), [], "Runtime warnings the record does not list");
  assert.deepEqual(listed.filter((warning) => !written.includes(warning)), [], "Runtime warnings the record lists that the server no longer writes");
  const otherErrors = errors.split("\n").filter((line) => line !== "" && line !== traceHint && !nodeWarning.test(line));
  assert.deepEqual(otherErrors, [], "Standard error holds more than Node's runtime warnings");
});

/** The text of one job of a workflow, from its key to the next job's. */
function job(text: string, name: string) {
  const found = text.match(new RegExp(`^  ${name}:\\n((?: {4}.*\\n|\\n)*)`, "m"))?.[1];
  assert.ok(found, `no ${name} job`);
  return found;
}

/** The comparisons of a job's steps with the version .node-version pins, each by what it compares. */
const pinComparisons = (text: string) => [...text.matchAll(/^ *test "\$\((.+)\)" = "\$\(tr -d '\[:space:\]' <\.node-version\)"$/gm)].map((match) => match[1]);

test("on the pinned Node, CI's fast suite runs on the Node binary of the server package it builds, on AMD64 and on ARM64, after checking that binary is the pinned version", () => {
  const checks = job(workflow("ci"), "checks");
  assert.match(checks, /^ {8}runner: \[ubuntu-24\.04, ubuntu-24\.04-arm\]$/m);
  assert.match(checks, /^ {10}- \{ node: "22", runner: ubuntu-24\.04-arm \}$/m, "Expected Node 22 on AMD64 only");
  const bundled = checks.indexOf("- name: Run the fast suite on the Node runtime of the built server package");
  const suite = checks.indexOf("- name: Application tests of the group");
  assert.ok(bundled !== -1 && bundled < suite, "Expected the server package's Node set up before the fast suite");
  const step = checks.slice(bundled, suite);
  assert.match(step, /^ {8}if: matrix\.node == 'pinned'$/m);
  assert.match(step, /node packaging\/packages\.ts "\$RUNNER_TEMP\/server-package" --architecture "\$architecture" --only server/);
  assert.deepEqual(pinComparisons(step), ['"$bundled/node" -p process.versions.node']);
  assert.match(step, /echo "\$bundled" >> "\$GITHUB_PATH"/);
  assert.match(step, /echo "BUNDLED_NODE=\$bundled\/node" >> "\$GITHUB_ENV"/);
  assert.match(step, /^ {8}run: test "\$\(node -p process\.execPath\)" = "\$BUNDLED_NODE"$/m, "Expected a check that the steps after it run on the bundled Node");
});

test("the release workflow checks that the Node it runs on, the Node in the image it publishes and the Node in each server package it attaches are the pinned version", () => {
  const release = workflow("release");
  for (const name of ["image", "packages"]) {
    const text = job(release, name);
    assert.match(text, /^ {10}node-version-file: \.node-version$/m, `Expected the ${name} job to set up the pinned Node`);
    assert.doesNotMatch(text, /^ +node-version:/m, `Expected the ${name} job to name no other Node`);
  }
  assert.deepEqual(pinComparisons(job(release, "image")), [
    "node -p process.versions.node",
    'docker run --rm --network none --entrypoint node "$IMAGE:$VERSION" -p process.versions.node',
  ]);
  assert.deepEqual(pinComparisons(job(release, "packages")), [
    "node -p process.versions.node",
    '"$RUNNER_TEMP/server-package/usr/lib/openskyframe/node/bin/node" -p process.versions.node',
  ]);
});

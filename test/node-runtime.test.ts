// The supported Node runtime: the range the server and every command check the running version against, and the one
// exact version a supported installation runs, recorded in .node-version.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { nodeVersionRefusal, supportedNodeRange } from "../src/node-runtime.ts";
import { operationalLog } from "../src/operational-log.ts";
import { startAdministrationServer } from "../src/server.ts";
import { serverCertificates } from "./update-household.ts";

const manifest: { engines: { node: string } } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const pinned = readFileSync(new URL("../.node-version", import.meta.url), "utf8").trim();
const compose = readFileSync(new URL("../docker-compose.yml", import.meta.url), "utf8");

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

/** Starts the server on a Node version, with its log captured, on a data directory that is not there yet. */
async function startedOn(t: TestContext, nodeVersion: string) {
  const scratch = mkdtempSync(join(tmpdir(), "openskyframe-node-runtime-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const directory = join(scratch, "household");
  const lines: string[] = [];
  const started = startAdministrationServer({
    nodeVersion, directory, host: "127.0.0.1", port: 0, ...serverCertificates(), log: operationalLog((line) => lines.push(line)),
  });
  return { directory, lines, started };
}

test("starting the server on a Node version outside the supported range is refused before the household's data is opened", async (t) => {
  for (const nodeVersion of ["22.17.1", "26.13.1"]) {
    const { directory, lines, started } = await startedOn(t, nodeVersion);

    await assert.rejects(started, { message: `OpenSkyframe 0.1.0-dev cannot run on Node ${nodeVersion}: it runs on Node >=22.18.0 <25.` });
    assert.equal(existsSync(directory), false, "The data directory was made");
    assert.deepEqual(lines, []);
  }
});

test("starting the server on a Node version inside the supported range opens the household's data", async (t) => {
  const { directory, lines, started } = await startedOn(t, "24.23.0");
  const running = await started;
  t.after(() => running.close());

  assert.equal(existsSync(directory), true);
  assert.match(lines.join("\n"), /step=start outcome=started version=0\.1\.0-dev /);
});

test("the package manifest's supported range is the one the runtime check holds", () => {
  assert.equal(manifest.engines.node, ">=22.18.0 <25");
  assert.equal(supportedNodeRange, manifest.engines.node);
});

test("the pinned Node version recorded in the repository is one exact Node 24 version inside the manifest's supported range", () => {
  assert.match(pinned, /^24\.\d+\.\d+$/);
  assert.equal(nodeVersionRefusal(pinned), undefined);
});

test("the README states the supported runtime and the range, and that Node 22.18 or later is a development configuration, and the ADRs state the same range", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const readme = read("../README.md");

  assert.match(readme, /The supported runtime is the one Node\.js 24 version pinned in \[`\.node-version`\]/);
  assert.match(readme, /Node\.js 22\.18 or later is a development configuration/);
  for (const path of ["../README.md", "../docs/adr/0013-browser-source-is-type-stripped-typescript.md", "../docs/adr/0016-supported-node-versions-are-pinned-and-bounded.md"]) {
    assert.deepEqual([...read(path).matchAll(/`(>=[^`]*)`/g)].map((match) => match[1]), [manifest.engines.node], path);
  }
});

test("the runtime image copies exactly the pinned Node version, and both its stages are pinned by digest", () => {
  const stages = [...compose.matchAll(/^ *FROM (.+)$/gm)].map((match) => match[1]);

  assert.deepEqual(stages.map((stage) => stage?.replace(/@sha256:[0-9a-f]{64}/, "@sha256:<digest>")), [
    `node:${pinned}-trixie-slim@sha256:<digest> AS node`,
    "debian:trixie-slim@sha256:<digest>",
  ]);
  assert.match(compose, /^ *COPY --from=node \/usr\/local\/bin\/node \/usr\/local\/bin\/node$/m);
});

// The release tree: the one assembled copy of a release's application from which the runtime image and the server
// package are built. Assembly is run as a program, as the Dockerfile and CI run it, and the tree it assembles is
// started as a server is, from its own entry point.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { request } from "node:https";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { assembledBuildIdentity } from "../src/build-identity.ts";
import { nodeVersionRefusal } from "../src/node-runtime.ts";
import { serverCertificates } from "./update-household.ts";

const repository = fileURLToPath(new URL("..", import.meta.url));
const manifest: { version: string } = JSON.parse(readFileSync(join(repository, "package.json"), "utf8"));
const commit = "4e10589c0ffee5a1d2b3c4d5e6f708192a3b4c5d";

function scratch(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-release-tree-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** Runs the assembly program on this checkout, as the Dockerfile and CI run it, into a directory not there yet. */
function assemble(t: TestContext, args: string[]) {
  const tree = join(scratch(t), "release");
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(repository, "packaging/release-tree.ts"), tree, ...args], {
    cwd: repository, env: { PATH: process.env.PATH }, encoding: "utf8", timeout: 20_000,
  });
  return { tree, status, output: stdout.trim(), errors: stderr.trim() };
}

/** Every directory and file of a tree, with its mode and, for a file, the digest of its bytes. */
function listing(tree: string) {
  return (readdirSync(tree, { recursive: true }) as string[]).sort().map((path) => {
    const stat = statSync(join(tree, path));
    const mode = (stat.mode & 0o7777).toString(8);
    return stat.isDirectory() ? `${mode} directory ${path}`
      : `${mode} ${createHash("sha256").update(readFileSync(join(tree, path))).digest("hex")} ${path}`;
  });
}

/**
 * Starts the server from a tree's own entry point, as the image and the service unit start it, and asks it for its
 * health once it says it is available: its first line and its health reply.
 */
async function startedFrom(t: TestContext, tree: string) {
  const { certPath, keyPath, caPath } = serverCertificates();
  const port = await new Promise<number>((resolve) => {
    const listener = createServer().listen(0, "127.0.0.1", () => {
      const address = listener.address();
      listener.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
  const server = spawn(process.execPath, [join(tree, "src/server.ts")], {
    cwd: tree,
    env: {
      PATH: process.env.PATH, OPENSKYFRAME_DATA_DIR: join(scratch(t), "household"), OPENSKYFRAME_HOST: "127.0.0.1",
      OPENSKYFRAME_PORT: String(port), OPENSKYFRAME_TLS_CERT: certPath, OPENSKYFRAME_TLS_KEY: keyPath,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => server.kill("SIGKILL"));
  let output = "";
  let errors = "";
  server.stderr.on("data", (chunk: Buffer) => { errors += chunk; });
  const origin = await new Promise<string>((resolve, reject) => {
    server.stdout.on("data", (chunk: Buffer) => {
      output += chunk;
      const available = / is available at (https:\S+)\/$/m.exec(output);
      if (available?.[1]) resolve(available[1]);
    });
    server.on("exit", () => reject(new Error(`The server stopped before it was available: ${errors}`)));
  });
  const health = await new Promise<{ version?: string; buildIdentity?: string }>((resolve, reject) => {
    request(`${origin}/health`, { ca: readFileSync(caPath), agent: false }, (reply) => {
      const chunks: Buffer[] = [];
      reply.on("data", (chunk: Buffer) => chunks.push(chunk));
      reply.on("error", reject);
      reply.on("end", () => resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
    }).on("error", reject).end();
  });
  return { firstLine: output.split("\n")[0], health };
}

// The server refuses to start on a Node outside the supported range, as in CI's job on the current Node release line.
const skippedWhereNodeIsUnsupported = { skip: nodeVersionRefusal(process.versions.node) };

test("a release assembled from a version tag carries the tag's version in its one version file, and the server started from the tree reports it", skippedWhereNodeIsUnsupported, async (t) => {
  const { tree, status, errors } = assemble(t, ["--version-tag", "v1.4.2", "--commit", commit]);
  assert.equal(status, 0, errors);

  assert.match(readFileSync(join(tree, "src/application-version.ts"), "utf8"), /^export const applicationVersion = "1\.4\.2";$/m);
  const { firstLine, health } = await startedFrom(t, tree);
  assert.equal(firstLine, "OpenSkyframe 1.4.2 is starting.");
  assert.equal(health.version, "1.4.2");
});

test("a development build, assembled without a version tag, reports the package manifest's version with -dev appended", skippedWhereNodeIsUnsupported, async (t) => {
  assert.equal(manifest.version, "0.1.0");
  const { tree, status, errors } = assemble(t, ["--commit", commit]);
  assert.equal(status, 0, errors);

  const { firstLine, health } = await startedFrom(t, tree);
  assert.equal(firstLine, "OpenSkyframe 0.1.0-dev is starting.");
  assert.equal(health.version, "0.1.0-dev");
});

test("assembly refuses a version containing +, and assembles nothing", (t) => {
  for (const tag of ["v1.4.2+build.7", "v1.4.2-rc.1+7", "v+"]) {
    const { tree, status, output, errors } = assemble(t, ["--version-tag", tag, "--commit", commit]);

    assert.deepEqual({ status, output, errors }, {
      status: 1, output: "", errors: `A version never contains +, and the version tag ${tag} does.`,
    }, tag);
    assert.equal(existsSync(tree), false, tag);
  }
});

test("assembly refuses a version tag that is not v followed by a version, and assembles nothing", (t) => {
  for (const tag of ["1.4.2", "v1.4", "release-1.4.2", "v1.4.2 "]) {
    const { tree, status, errors } = assemble(t, ["--version-tag", tag, "--commit", commit]);

    assert.deepEqual({ status, errors }, {
      status: 1, errors: `The version tag ${tag} is not v followed by a version, such as v1.4.2 or v1.4.2-rc.1.`,
    }, tag);
    assert.equal(existsSync(tree), false, tag);
  }
});

test("the build identity in the staged tree names the commit it was assembled from, and the server started from the tree reports it", skippedWhereNodeIsUnsupported, async (t) => {
  const { tree, status, errors } = assemble(t, ["--commit", commit]);
  assert.equal(status, 0, errors);

  assert.match(readFileSync(join(tree, "src/build-identity.ts"), "utf8"), new RegExp(`^export const assembledBuildIdentity: string \\| undefined = "${commit}";$`, "m"));
  assert.equal((await startedFrom(t, tree)).health.buildIdentity, commit);
});

test("assembled without a commit given, the build identity names the commit checked out in the source directory", (t) => {
  const checkedOut = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repository, encoding: "utf8" }).trim();
  const { tree, status, errors } = assemble(t, []);
  assert.equal(status, 0, errors);

  assert.match(readFileSync(join(tree, "src/build-identity.ts"), "utf8"), new RegExp(`= "${checkedOut}";$`, "m"));
});

test("assembly refuses a commit that is not a full commit name, and assembles nothing", (t) => {
  for (const given of ["4e10589", "HEAD", commit.toUpperCase()]) {
    const { tree, status, errors } = assemble(t, ["--commit", given]);

    assert.deepEqual({ status, errors }, { status: 1, errors: `The commit ${given} is not a full commit name in lowercase hexadecimal.` }, given);
    assert.equal(existsSync(tree), false, given);
  }
});

test("two assemblies of the same commit and version produce identical trees", (t) => {
  const first = assemble(t, ["--version-tag", "v1.4.2", "--commit", commit]);
  const second = assemble(t, ["--version-tag", "v1.4.2", "--commit", commit]);
  assert.equal(first.status, 0, first.errors);
  assert.equal(second.status, 0, second.errors);

  assert.deepEqual(listing(second.tree), listing(first.tree));
});

test("the staged tree holds the application's sources, the licence, a notices file and a manifest that makes the sources modules, and nothing else", (t) => {
  const { tree, status, errors } = assemble(t, ["--version-tag", "v1.4.2", "--commit", commit]);
  assert.equal(status, 0, errors);

  assert.deepEqual(readdirSync(tree).sort(), ["LICENSE", "NOTICES", "package.json", "src"]);
  assert.equal(readFileSync(join(tree, "LICENSE"), "utf8"), readFileSync(join(repository, "LICENSE"), "utf8"));
  assert.deepEqual(JSON.parse(readFileSync(join(tree, "package.json"), "utf8")), { type: "module" });
  assert.match(readFileSync(join(tree, "NOTICES"), "utf8"), /^OpenSkyframe 1\.4\.2\n/);
  const sources = (readdirSync(join(repository, "src"), { recursive: true }) as string[]).sort();
  assert.deepEqual((readdirSync(join(tree, "src"), { recursive: true }) as string[]).sort(), sources);
  for (const path of sources) {
    if (statSync(join(repository, "src", path)).isDirectory() || ["application-version.ts", "build-identity.ts"].includes(path)) continue;
    assert.ok(readFileSync(join(tree, "src", path)).equals(readFileSync(join(repository, "src", path))), path);
  }
  for (const line of listing(tree)) assert.match(line, /^(755 directory|644 [0-9a-f]{64}) /);
});

test("the source directory, which is not assembled, carries no build identity of its own", () => {
  assert.equal(assembledBuildIdentity, undefined);
});

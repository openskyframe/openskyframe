// Writing a small file whole from contents at hand (src/part-written-file.ts), as the setup code, the certificates and
// the packaged client's configuration are written.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { partWrittenFor, writeWholeSync } from "../src/part-written-file.ts";

function directory(t: TestContext) {
  const made = mkdtempSync(join(tmpdir(), "openskyframe-part-written-"));
  t.after(() => rmSync(made, { recursive: true, force: true }));
  return made;
}

test("a file written whole replaces the one of its name with the mode asked for, owner-only unless another is asked, and leaves no part-written file", (t) => {
  const made = directory(t);
  const file = join(made, "server.pem");
  writeFileSync(file, "before");

  writeWholeSync(file, "after");
  assert.equal(readFileSync(file, "utf8"), "after");
  assert.equal(statSync(file).mode & 0o777, 0o600);

  writeWholeSync(file, Buffer.from("readable"), { mode: 0o644 });
  assert.equal(readFileSync(file, "utf8"), "readable");
  assert.equal(statSync(file).mode & 0o777, 0o644);
  assert.deepEqual(readdirSync(made), ["server.pem"]);
});

test("writing a file whole removes the part-written files an interrupted writing of it left, and no other file", (t) => {
  const made = directory(t);
  const file = join(made, "client.json");
  const leftover = `${file}.0123456789abcdef.partial`;
  const another = join(made, "certificate-authority.pem.0123456789abcdef.partial");
  assert.equal(partWrittenFor(leftover), file);
  writeFileSync(leftover, "half");
  writeFileSync(another, "half");

  writeWholeSync(file, "{}\n");

  assert.deepEqual(readdirSync(made).sort(), ["certificate-authority.pem.0123456789abcdef.partial", "client.json"]);
});

test("a file written whole over a link replaces the link, and the file it pointed to is left as it was", (t) => {
  const made = directory(t);
  const elsewhere = join(made, "elsewhere");
  writeFileSync(elsewhere, "untouched");
  const file = join(made, "server.key");
  symlinkSync(elsewhere, file);

  writeWholeSync(file, "key");

  assert.equal(readFileSync(elsewhere, "utf8"), "untouched");
  assert.equal(readFileSync(file, "utf8"), "key");
  assert.ok(statSync(file).isFile());
});

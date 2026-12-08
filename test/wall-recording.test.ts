import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test, type TestContext } from "node:test";
import { comparable } from "./wall-renderings.ts";
import { assertRecorded, recordCommand, writeRecording } from "./wall-recording.ts";

function emptyRecording(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-recording-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return { directory, recorded: pathToFileURL(directory + "/") };
}

function filesIn(directory: string) {
  return Object.fromEntries((readdirSync(directory, { recursive: true }) as string[]).sort()
    .filter((file) => /\.\w+$/.test(file)).map((file) => [file.replaceAll("\\", "/"), readFileSync(join(directory, file), "utf8")]));
}

const renderings = {
  pages: { "month-view": "<main>June</main>", connect: "<main>Connect</main>" }, replies: { "no-event": '{"version":1}' },
  changeReplies: { "edit-form-missing": '{"outcome":"missing"}' },
};

test("recording writes every wall page, every snapshot reply and every change reply, and removes a recorded file that no rendering produces any more", (t) => {
  const { directory, recorded } = emptyRecording(t);
  writeRecording(recorded, {
    pages: { ...renderings.pages, "page-that-is-gone": "<main></main>" }, replies: { ...renderings.replies, "reply-that-is-gone": "{}" },
    changeReplies: { ...renderings.changeReplies, "change-reply-that-is-gone": "{}" },
  });

  writeRecording(recorded, renderings);

  assert.deepEqual(filesIn(directory), {
    "change-replies/edit-form-missing.json": '{"outcome":"missing"}',
    "snapshot-replies/no-event.json": '{"version":1}',
    "wall-pages/connect.html": "<main>Connect</main>",
    "wall-pages/month-view.html": "<main>June</main>",
  });
});

test("recording again what is already recorded changes no file", (t) => {
  const { directory, recorded } = emptyRecording(t);
  writeRecording(recorded, renderings);
  const before = filesIn(directory);

  writeRecording(recorded, renderings);

  assert.deepEqual(filesIn(directory), before);
});

test("the comparison fails when a rendering differs from its recording, names the command that records again, and writes nothing", (t) => {
  const { directory, recorded } = emptyRecording(t);
  writeRecording(recorded, renderings);
  const before = filesIn(directory);

  assert.throws(() => assertRecorded(recorded, "wall-pages/", { ...renderings.pages, connect: "<main>Connect a display</main>" }),
    (error: Error) => error.message.includes(recordCommand));
  assert.throws(() => assertRecorded(recorded, "wall-pages/", { connect: renderings.pages.connect }),
    (error: Error) => error.message.includes(recordCommand));

  assert.deepEqual(filesIn(directory), before);
  assertRecorded(recorded, "wall-pages/", renderings.pages);
  assertRecorded(recorded, "snapshot-replies/", renderings.replies);
  assert.throws(() => assertRecorded(recorded, "change-replies/", { "edit-form-missing": '{"outcome":"not-permitted"}' }),
    (error: Error) => error.message.includes(recordCommand));
  assert.deepEqual(filesIn(directory), before);
  assertRecorded(recorded, "change-replies/", renderings.changeReplies);
});

test("the record command is the one package.json runs under a wall-clock limit", () => {
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

  assert.equal(recordCommand, "npm run record");
  assert.match(scripts.record, /^timeout --signal=TERM --kill-after=10s \d+s node test\/record\.ts$/);
});

test("a rendering that differs only in inline style text or inline script text compares equal, and one that differs in markup does not", () => {
  const page = (style: string, script: string, markup: string) =>
    `<head><link rel="stylesheet" href="/styles.css"><style>${style}</style><noscript><style>${style}</style></noscript></head><body>${markup}<script>${script}</script><script src="/wall/client.js" defer></script></body>`;

  assert.equal(comparable(page("main{color:red}", "one()", "<main></main>")), comparable(page("main{color:blue}", "two()", "<main></main>")));
  assert.notEqual(comparable(page("main{color:red}", "one()", "<main></main>")), comparable(page("main{color:red}", "one()", '<main class="calendar"></main>')));
  assert.match(comparable(page("main{color:red}", "one()", "<main></main>")), /<style><\/style><noscript><style><\/style><\/noscript>/);
});

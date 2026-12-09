import assert from "node:assert/strict";
import nodeCrypto, { createHash } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { execFileSync } from "node:child_process";
import { createWriteStream, existsSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync, inflateSync } from "node:zlib";
import {
  ageDecryption, ageEncryption, backupPublicKey, DamagedBackupArchive, generateRecoveryKey, MalformedKey, openBackupArchive,
  writeBackupArchive, WrongRecoveryKey,
} from "../src/backup-archive.ts";
import { privateDataDirectory } from "./recorded-household.ts";

/**
 * The age format's published test vectors (https://age-encryption.org/testkit), copied unchanged from the directory
 * age/testdata of https://github.com/C2SP/CCTV at commit b88c4b206254ac543df240097e0f1fcc6a664821: every vector whose
 * identities are X25519 recovery keys and which is not ASCII armored, scrypt_and_x25519 among them, whose header holds
 * a passphrase's stanza beside an X25519 one. Vectors for passphrases alone, for the hybrid recipient and for the
 * armor test features a backup archive does not use.
 */
const vectors = new URL("./recorded/age-vectors/", import.meta.url);

/** A published vector: what decrypting it is expected to do, the recovery key to try, and the age file itself. */
function vector(name: string) {
  const bytes = readFileSync(new URL(name, vectors));
  const end = bytes.indexOf("\n\n");
  const fields = bytes.toString("utf8", 0, end).split("\n").map((line) => line.split(": ") as [string, string]);
  const field = (key: string) => fields.filter(([name]) => name === key).map(([, value]) => value);
  const file = bytes.subarray(end + 2);
  return {
    expect: field("expect")[0], payloadHash: field("payload")[0], recoveryKeys: field("identity"),
    file: field("compressed")[0] === "zlib" ? inflateSync(file) : file,
  };
}

function decrypted(file: Uint8Array, recoveryKey: string) {
  return buffer(Readable.from([file]).pipe(ageDecryption(recoveryKey)));
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const vectorNames = readdirSync(vectors).sort();

/** Every vector recorded, by what decrypting it is expected to do. A vector file that goes missing is a failure. */
const recordedVectors = {
  success: [
    "stanza_empty_body", "stanza_empty_last_line", "stanza_valid_characters", "stream_257_chunks", "stream_257_chunks_full",
    "stream_258_chunks", "stream_empty_payload", "stream_last_chunk_full", "stream_last_chunk_full_second", "stream_three_chunks",
    "stream_two_chunks", "x25519", "x25519_grease", "x25519_multiple_recipients",
  ],
  "no match": ["x25519_bad_tag", "x25519_lowercase", "x25519_no_match"],
  "HMAC failure": ["hmac_bad"],
  "header failure": [
    "header_crlf", "hmac_extra_space", "hmac_garbage", "hmac_missing", "hmac_no_space", "hmac_not_canonical", "hmac_trailing_space",
    "hmac_truncated", "scrypt_and_x25519", "stanza_bad_start", "stanza_base64_padding", "stanza_empty_argument",
    "stanza_invalid_character", "stanza_long_line", "stanza_missing_body", "stanza_missing_final_line", "stanza_multiple_short_lines",
    "stanza_no_arguments", "stanza_not_canonical", "stanza_spurious_cr", "stream_no_nonce", "stream_short_nonce", "version_unsupported",
    "x25519_extra_argument", "x25519_identity", "x25519_long_file_key", "x25519_long_share", "x25519_low_order",
    "x25519_not_canonical_body", "x25519_not_canonical_share", "x25519_short_share",
  ],
  "payload failure": [
    "stream_bad_tag", "stream_bad_tag_second_chunk", "stream_bad_tag_second_chunk_full", "stream_last_chunk_empty", "stream_missing_tag",
    "stream_no_chunks", "stream_no_final", "stream_no_final_full", "stream_no_final_two_chunks", "stream_no_final_two_chunks_full",
    "stream_short_chunk", "stream_short_second_chunk", "stream_trailing_garbage_long", "stream_trailing_garbage_short",
    "stream_two_final_chunks", "stream_two_final_chunks_full", "stream_two_final_chunks_second", "stream_two_final_chunks_short",
  ],
};

test("the published vectors are all recorded, each with the outcome expected of it", () => {
  const found: Record<string, string[]> = {};
  for (const name of vectorNames) (found[vector(name).expect ?? ""] ??= []).push(name);
  assert.deepEqual(found, recordedVectors);
});

for (const name of vectorNames) {
  const { expect, payloadHash, recoveryKeys, file } = vector(name);
  const [recoveryKey] = recoveryKeys;
  assert.equal(recoveryKeys.length, 1, `${name} names one recovery key`);
  assert.ok(recoveryKey);
  if (expect === "success") {
    test(`published vector ${name} decrypts to the expected bytes`, async () => {
      assert.equal(sha256(await decrypted(file, recoveryKey)), payloadHash);
    });
  } else if (expect === "no match") {
    test(`published vector ${name} is rejected: the recovery key is the wrong one`, async () => {
      await assert.rejects(decrypted(file, recoveryKey), WrongRecoveryKey);
    });
  } else {
    test(`published vector ${name} is rejected: ${expect}`, async () => {
      await assert.rejects(decrypted(file, recoveryKey), DamagedBackupArchive);
    });
  }
}

// The text forms of the keys. The pair is the example the age specification gives for the X25519 recipient type.

const specificationRecoveryKey = "AGE-SECRET-KEY-1GFPYYSJZGFPYYSJZGFPYYSJZGFPYYSJZGFPYYSJZGFPYYSJZGFPQ4EGAEX";
const specificationPublicKey = "age1zvkyg2lqzraa2lnjvqej32nkuu0ues2s82hzrye869xeexvn73equnujwj";

test("a recovery key's backup public key is the one the age format gives it", () => {
  assert.equal(backupPublicKey(specificationRecoveryKey), specificationPublicKey);
});

test("a new recovery key is in the age format's text form and differs each time", () => {
  const recoveryKey = generateRecoveryKey();
  assert.match(recoveryKey, /^AGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}$/);
  assert.match(backupPublicKey(recoveryKey), /^age1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{58}$/);
  assert.notEqual(generateRecoveryKey(), recoveryKey);
});

test("text that is not a recovery key or a backup public key is refused as malformed", () => {
  const mistyped = specificationRecoveryKey.replace("GFPYYSJZ", "GFPYYSJY");
  const mixedCase = specificationRecoveryKey.slice(0, 30) + specificationRecoveryKey.slice(30).toLowerCase();
  for (const text of ["", "household", mistyped, mixedCase, specificationPublicKey]) {
    assert.throws(() => backupPublicKey(text), MalformedKey, text);
    assert.throws(() => ageDecryption(text), MalformedKey, text);
  }
  for (const text of ["", specificationRecoveryKey, specificationPublicKey.replace("zvkyg2", "zvkyg3")]) {
    assert.throws(() => ageEncryption(text), MalformedKey, text);
  }
});

// Bech32 written here a second time, apart from the module, so that texts it would never write can be made.

const bech32Characters = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

function bech32Polymod(values: readonly number[]) {
  let checksum = 1;
  for (const value of values) {
    const top = checksum >>> 25;
    checksum = ((checksum & 0x1ffffff) << 5) ^ value;
    [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3].forEach((generator, bit) => { if ((top >>> bit) & 1) checksum ^= generator; });
  }
  return checksum;
}

/** Bech32 text, in lower case, with a valid checksum over the 5-bit values given, whatever they spell. */
function bech32WithChecksum(prefix: string, values: readonly number[]) {
  const codes = [...prefix].map((character) => character.charCodeAt(0));
  const checksum = bech32Polymod([...codes.map((code) => code >> 5), 0, ...codes.map((code) => code & 31), ...values, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checked = [...values, ...[25, 20, 15, 10, 5, 0].map((shift) => (checksum >>> shift) & 31)];
  return `${prefix}1${checked.map((value) => bech32Characters[value]).join("")}`;
}

/** The 5-bit values a Bech32 text carries, without its checksum. */
function bech32Values(text: string) {
  const lower = text.toLowerCase();
  return [...lower.slice(lower.lastIndexOf("1") + 1, -6)].map((character) => bech32Characters.indexOf(character));
}

/** The bytes that 5-bit values spell, the padding bits at the end left out. */
function bech32Bytes(values: readonly number[]) {
  let bits = "";
  for (const value of values) bits += value.toString(2).padStart(5, "0");
  return Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)));
}

test("key text whose Bech32 padding is not zero, or is longer than it need be, is refused as malformed", () => {
  // The texts below differ from good ones only as named: the same writing gives the good ones back.
  assert.equal(bech32WithChecksum("age", bech32Values(specificationPublicKey)), specificationPublicKey);
  assert.equal(bech32WithChecksum("age-secret-key-", bech32Values(specificationRecoveryKey)).toUpperCase(), specificationRecoveryKey);
  // 32 bytes are 52 values of five bits: the last four bits are padding, and must be zero.
  const nonZeroPadding = (values: readonly number[]) => values.map((value, index) => (index === values.length - 1 ? value ^ 1 : value));
  const overLongPadding = (values: readonly number[]) => [...values, 0];
  for (const pad of [nonZeroPadding, overLongPadding]) {
    const publicKey = bech32WithChecksum("age", pad(bech32Values(specificationPublicKey)));
    assert.throws(() => ageEncryption(publicKey), MalformedKey, `${pad.name}: ${publicKey}`);
    const recoveryKey = bech32WithChecksum("age-secret-key-", pad(bech32Values(specificationRecoveryKey))).toUpperCase();
    assert.throws(() => backupPublicKey(recoveryKey), MalformedKey, `${pad.name}: ${recoveryKey}`);
    assert.throws(() => ageDecryption(recoveryKey), MalformedKey, `${pad.name}: ${recoveryKey}`);
  }
});

/** A public key of low order: 32 zero bytes, in Bech32 with a valid checksum. No shared secret can be agreed with it. */
const lowOrderPublicKey = "age1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq5cu47z";

test("a backup public key of low order is refused as malformed before any file is written", async (t) => {
  assert.throws(() => ageEncryption(lowOrderPublicKey), MalformedKey);
  const directory = privateDataDirectory(t);
  const from = join(directory, "copy.sqlite3");
  writeFileSync(from, content(1000));
  await assert.rejects(writeBackupArchive({ from, archive: join(directory, "household.age"), publicKey: lowOrderPublicKey }), MalformedKey);
  assert.deepEqual(readdirSync(directory), ["copy.sqlite3"]);
});

test("a failure while writing a backup archive is reported by the promise and leaves no file", async (t) => {
  const directory = privateDataDirectory(t);
  const from = join(directory, "copy.sqlite3");
  writeFileSync(from, content(1000));
  const failure = new Error("no key pair this time");
  // The writer makes its ephemeral key pair inside the stream, once the first bytes arrive.
  const writing = writeBackupArchive({ from, archive: join(directory, "household.age"), publicKey: specificationPublicKey });
  const keyPairs = t.mock.method(nodeCrypto, "generateKeyPairSync", () => { throw failure; });
  syncBuiltinESMExports();
  try {
    await assert.rejects(writing, failure);
  } finally {
    keyPairs.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(readdirSync(directory), ["copy.sqlite3"]);
});

// Writing and then reading.

const chunk = 64 * 1024;

/** Content that does not repeat, so that a chunk read in the wrong place cannot pass for the right one. */
function content(bytes: number) {
  const made = Buffer.alloc(bytes);
  let state = 0x2f6e2b1;
  for (let index = 0; index < bytes; index += 1) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    made[index] = state >>> 24;
  }
  return made;
}

function encrypted(bytes: Uint8Array, publicKey: string) {
  return buffer(Readable.from([bytes]).pipe(ageEncryption(publicKey)));
}

for (const [size, bytes] of [
  ["empty", 0], ["one byte", 1], ["exactly one chunk", chunk], ["one chunk and one byte", chunk + 1],
  ["exactly two chunks", 2 * chunk], ["several megabytes", 3 * 1024 * 1024 + 4321],
] as const) {
  test(`content that is ${size} is the same after it is encrypted and decrypted`, async () => {
    const original = content(bytes);
    const file = await encrypted(original, specificationPublicKey);
    assert.ok((await decrypted(file, specificationRecoveryKey)).equals(original));
    // The header, the payload's nonce, and a 16-byte tag for each chunk of up to 64 KiB: no chunk more than the content needs.
    const header = file.indexOf("\n--- ") + "\n--- ".length + 43 + 1;
    assert.equal(file.length - header, 16 + bytes + 16 * Math.max(1, Math.ceil(bytes / chunk)));
    assert.equal(file.toString("latin1", 0, 32), "age-encryption.org/v1\n-> X25519 ");
  });
}

test("the same content encrypted twice is two different files", async () => {
  const [first, second] = [await encrypted(content(100), specificationPublicKey), await encrypted(content(100), specificationPublicKey)];
  assert.ok(!first.equals(second));
});

// Backup archives as files.

async function writtenArchive(t: TestContext, original: Uint8Array, recoveryKey = specificationRecoveryKey) {
  const directory = privateDataDirectory(t);
  const from = join(directory, "copy.sqlite3");
  writeFileSync(from, original);
  const archive = join(directory, "household.age");
  await writeBackupArchive({ from, archive, publicKey: backupPublicKey(recoveryKey) });
  return { archive, to: join(directory, "opened.sqlite3") };
}

const permissions = (path: string) => statSync(path).mode & 0o777;

test("a backup archive written and opened again holds the same content, in files only their owner reads", async (t) => {
  const original = content(200_000);
  const { archive, to } = await writtenArchive(t, original);
  await openBackupArchive({ archive, recoveryKey: specificationRecoveryKey, to });
  assert.ok(readFileSync(to).equals(original));
  assert.equal(permissions(archive), 0o600);
  assert.equal(permissions(to), 0o600);
});

test("a backup archive's payload is a gzip stream inside the age format", async (t) => {
  const original = content(1000);
  const { archive } = await writtenArchive(t, original);
  assert.ok(gunzipSync(await decrypted(readFileSync(archive), specificationRecoveryKey)).equals(original));
});

test("a backup archive read with a recovery key other than its own reports a wrong recovery key and leaves no file", async (t) => {
  const { archive, to } = await writtenArchive(t, content(5000));
  await assert.rejects(openBackupArchive({ archive, recoveryKey: generateRecoveryKey(), to }), WrongRecoveryKey);
  assert.deepEqual(readdirSync(dirname(to)).sort(), ["copy.sqlite3", "household.age"]);
});

test("a file that is already there is not written over by opening a backup archive", async (t) => {
  const { archive, to } = await writtenArchive(t, content(5000));
  writeFileSync(to, "kept");
  await assert.rejects(openBackupArchive({ archive, recoveryKey: specificationRecoveryKey, to }), { code: "EEXIST" });
  assert.equal(readFileSync(to, "utf8"), "kept");
});

test("a name that is a link, to a file or to nothing, is not written through by opening a backup archive", async (t) => {
  const { archive, to } = await writtenArchive(t, content(5000));
  const directory = dirname(to);
  writeFileSync(join(directory, "kept"), "kept");
  symlinkSync(join(directory, "kept"), to);
  await assert.rejects(openBackupArchive({ archive, recoveryKey: specificationRecoveryKey, to }), { code: "EEXIST" });
  assert.equal(readFileSync(join(directory, "kept"), "utf8"), "kept");
  const dangling = join(directory, "dangling");
  symlinkSync(join(directory, "nowhere"), dangling);
  await assert.rejects(openBackupArchive({ archive, recoveryKey: specificationRecoveryKey, to: dangling }), { code: "EEXIST" });
  assert.equal(existsSync(join(directory, "nowhere")), false);
  assert.deepEqual(readdirSync(directory).sort(), ["copy.sqlite3", "dangling", "household.age", "kept", "opened.sqlite3"]);
});

/**
 * A named pipe in place of a file, which the test fills at its own pace, so that the directory can be looked at while
 * a backup archive is being read or written. `feed` writes some bytes into it; `end` closes it.
 */
function namedPipe(t: TestContext, path: string) {
  execFileSync("mkfifo", ["-m", "600", path]);
  const writer = createWriteStream(path);
  // A reader left waiting on the pipe would keep the tests from ending.
  t.after(() => new Promise<void>((resolve) => writer.end(resolve)));
  return {
    feed: (bytes: Uint8Array) => new Promise<void>((resolve, reject) => writer.write(bytes, (error) => (error ? reject(error) : resolve()))),
    end: () => new Promise<void>((resolve) => writer.end(resolve)),
  };
}

/** The files in a directory other than the ones named, once one of them holds bytes. */
async function filesBeingWritten(directory: string, known: readonly string[]) {
  for (let tries = 0; tries < 500; tries += 1) {
    const others = readdirSync(directory).filter((name) => !known.includes(name));
    if (others.some((name) => statSync(join(directory, name)).size > 0)) return others;
    await delay(10);
  }
  throw new Error("No file was being written.");
}

test("the opened content is under the name asked for only once all of it is checked, and it is never readable by others", async (t) => {
  const original = content(3 * chunk + 100);
  const { archive, to } = await writtenArchive(t, original);
  const directory = dirname(to);
  const whole = readFileSync(archive);
  const pipe = namedPipe(t, join(directory, "arriving.age"));
  const opening = openBackupArchive({ archive: join(directory, "arriving.age"), recoveryKey: specificationRecoveryKey, to });
  opening.catch(() => {});
  await pipe.feed(whole.subarray(0, 2 * chunk));
  const partial = await filesBeingWritten(directory, ["copy.sqlite3", "household.age", "arriving.age"]);
  assert.equal(existsSync(to), false, "the name asked for does not exist while the archive is read");
  assert.equal(partial.length, 1);
  assert.equal(permissions(join(directory, partial[0]!)), 0o600);
  await pipe.feed(whole.subarray(2 * chunk));
  await pipe.end();
  await opening;
  assert.ok(readFileSync(to).equals(original));
  assert.equal(permissions(to), 0o600);
  assert.deepEqual(readdirSync(directory).sort(), ["arriving.age", "copy.sqlite3", "household.age", "opened.sqlite3"]);
});

test("a backup archive is under the name asked for only once all of it is written, and it is never readable by others", async (t) => {
  const directory = privateDataDirectory(t);
  const original = content(3 * chunk + 100);
  const pipe = namedPipe(t, join(directory, "copy.sqlite3"));
  const archive = join(directory, "household.age");
  const writing = writeBackupArchive({ from: join(directory, "copy.sqlite3"), archive, publicKey: specificationPublicKey });
  writing.catch(() => {});
  await pipe.feed(original.subarray(0, 2 * chunk));
  const partial = await filesBeingWritten(directory, ["copy.sqlite3"]);
  assert.equal(existsSync(archive), false, "the name asked for does not exist while the archive is written");
  assert.equal(partial.length, 1);
  assert.equal(permissions(join(directory, partial[0]!)), 0o600);
  await pipe.feed(original.subarray(2 * chunk));
  await pipe.end();
  await writing;
  assert.equal(permissions(archive), 0o600);
  assert.deepEqual(readdirSync(directory).sort(), ["copy.sqlite3", "household.age"]);
  assert.ok(gunzipSync(await decrypted(readFileSync(archive), specificationRecoveryKey)).equals(original));
});

test("a part-written file left by an earlier run neither stops a backup archive opening nor is taken for what it holds", async (t) => {
  const original = content(5000);
  const { archive, to } = await writtenArchive(t, original);
  const directory = dirname(to);
  const leftovers = ["opened.sqlite3.partial", "opened.sqlite3.0000000000000000.partial", ".opened.sqlite3.partial"];
  for (const name of leftovers) writeFileSync(join(directory, name), "left by an earlier run");
  await assert.rejects(openBackupArchive({ archive, recoveryKey: generateRecoveryKey(), to }), WrongRecoveryKey);
  assert.equal(existsSync(to), false);
  await openBackupArchive({ archive, recoveryKey: specificationRecoveryKey, to });
  assert.ok(readFileSync(to).equals(original));
  for (const name of leftovers) assert.equal(readFileSync(join(directory, name), "utf8"), "left by an earlier run");
  assert.deepEqual(readdirSync(directory).sort(), ["copy.sqlite3", "household.age", "opened.sqlite3", ...leftovers].sort());
});

/** Where the parts of a backup archive's header are, by the offsets of their first bytes. */
function headerParts(file: Buffer) {
  const stanza = file.indexOf("\n-> ") + 1;
  const share = stanza + "-> X25519 ".length;
  const wrappedKey = file.indexOf("\n", share) + 1;
  const mark = file.indexOf("\n", wrappedKey) + 1;
  const mac = mark + "--- ".length;
  const payload = file.indexOf("\n", mac) + 1;
  return { stanza, type: stanza + "-> ".length, share, wrappedKey, mark, mac, payload };
}

type Place = (parts: ReturnType<typeof headerParts>) => number;

/** Opens a changed copy of an archive and gives the error, having checked that no file was left. */
async function openingChanged(archive: string, to: string, change: (file: Buffer) => Buffer, recoveryKey = specificationRecoveryKey) {
  writeFileSync(archive, change(Buffer.from(readFileSync(archive))));
  const before = readdirSync(dirname(to)).sort();
  let failure: unknown;
  try {
    await openBackupArchive({ archive, recoveryKey, to });
  } catch (error) {
    failure = error;
  }
  assert.equal(existsSync(to), false, "no output file is left");
  assert.deepEqual(readdirSync(dirname(to)).sort(), before, "no part-written file is left");
  return failure;
}

/**
 * One byte changed. A base64 character, "+" and "/" among them, becomes another letter, so that base64 stays base64;
 * any other byte has its lowest bit flipped.
 */
function withByteChanged(file: Buffer, offset: number) {
  const byte = file[offset] ?? 0;
  file[offset] = byte === 0x41 ? 0x42 : /[0-9A-Za-z+/]/.test(String.fromCharCode(byte)) ? 0x41 : byte ^ 1;
  return file;
}

const severalChunks = content(3 * chunk + 100);

for (const [where, offset] of [
  ["the version line", () => 5],
  ["the stanza's opening mark", (parts) => parts.stanza],
  ["the line break after the wrapped file key", (parts) => parts.mark - 1],
  ["the header's closing mark", (parts) => parts.mark + 1],
  ["the header's MAC", (parts) => parts.mac + 20],
  ["the payload's nonce", (parts) => parts.payload + 3],
  ["the first chunk", (parts) => parts.payload + 16 + 1000],
  ["a middle chunk", (parts) => parts.payload + 16 + 2 * (chunk + 16) + 50],
  ["the last byte", () => -1],
] as [string, Place][]) {
  test(`a backup archive with one byte changed in ${where} reports a damaged archive and leaves no file`, async (t) => {
    const { archive, to } = await writtenArchive(t, severalChunks);
    const failure = await openingChanged(archive, to, (file) => {
      const at = offset(headerParts(file));
      return withByteChanged(file, at < 0 ? file.length + at : at);
    });
    assert.ok(failure instanceof DamagedBackupArchive, String(failure));
  });
}

// The age format authenticates its header with a key that only the stanza gives up. A change inside the stanza that
// leaves it well formed therefore cannot be told from a recovery key that is not the archive's: both fail to unwrap.
for (const [where, offset] of [
  ["type name", (parts) => parts.type + 5],
  ["ephemeral share", (parts) => parts.share + 20],
  ["wrapped file key", (parts) => parts.wrappedKey + 20],
] as [string, Place][]) {
  test(`a backup archive with one byte changed in its stanza's ${where} reports a wrong recovery key and leaves no file`, async (t) => {
    const { archive, to } = await writtenArchive(t, severalChunks);
    const failure = await openingChanged(archive, to, (file) => withByteChanged(file, offset(headerParts(file))));
    assert.ok(failure instanceof WrongRecoveryKey, String(failure));
  });
}

test("a backup archive with any one byte of its header changed never opens and never leaves a file", async (t) => {
  const { archive, to } = await writtenArchive(t, content(300));
  const whole = readFileSync(archive);
  for (let at = 0; at < headerParts(whole).payload; at += 1) {
    const failure = await openingChanged(archive, to, () => withByteChanged(Buffer.from(whole), at));
    assert.ok(failure instanceof DamagedBackupArchive || failure instanceof WrongRecoveryKey, `byte ${at}: ${String(failure)}`);
  }
});

for (const [where, length] of [
  ["to nothing", () => 0],
  ["inside the version line", () => 10],
  ["inside the stanza", (parts) => parts.wrappedKey + 10],
  ["inside the header's MAC", (parts) => parts.mac + 10],
  ["at the end of the header", (parts) => parts.payload],
  ["inside the payload's nonce", (parts) => parts.payload + 8],
  ["at the end of the first chunk", (parts) => parts.payload + 16 + chunk + 16],
  ["inside a middle chunk", (parts) => parts.payload + 16 + chunk + 16 + 700],
  ["by its last byte", () => -1],
] as [string, Place][]) {
  test(`a backup archive cut short ${where} reports a damaged archive and leaves no file`, async (t) => {
    const { archive, to } = await writtenArchive(t, severalChunks);
    const failure = await openingChanged(archive, to, (file) => {
      const end = length(headerParts(file));
      return file.subarray(0, end < 0 ? file.length + end : end);
    });
    assert.ok(failure instanceof DamagedBackupArchive, String(failure));
  });
}

test("a backup archive whose gzip stream is cut short or absent inside intact encryption reports a damaged archive and leaves no file", async (t) => {
  const directory = privateDataDirectory(t);
  const zipped = gzipSync(content(50_000));
  const archive = join(directory, "household.age");
  const to = join(directory, "opened.sqlite3");
  for (const payload of [zipped.subarray(0, zipped.length - 9), zipped.subarray(0, 5), Buffer.from("not a gzip stream"), Buffer.alloc(0)]) {
    writeFileSync(archive, await encrypted(payload, specificationPublicKey));
    await assert.rejects(openBackupArchive({ archive, recoveryKey: specificationRecoveryKey, to }), DamagedBackupArchive);
    assert.deepEqual(readdirSync(directory), ["household.age"]);
  }
});

// The recorded archive: written once by this module and kept, so that a reader that no longer opens it fails here.
// `npm run record` does not write it again, because no two archives of the same content are the same bytes.

const recordedArchives = new URL("./recorded/archives/", import.meta.url);
/** A recovery key for tests alone. It protects nothing. */
const recordedRecoveryKey = "AGE-SECRET-KEY-1VPWNNFSW0MQMY4LCEWRHXU8K4FNNARG9RMTT89DK62PYX70NUARQ9SDJGS";

test("the recorded backup archive, encrypted to the fixed test key, still opens to the recorded content", async (t) => {
  const to = join(privateDataDirectory(t), "opened");
  await openBackupArchive({ archive: fileURLToPath(new URL("fixed-test-key.age", recordedArchives)), recoveryKey: recordedRecoveryKey, to });
  assert.ok(readFileSync(to).equals(readFileSync(new URL("fixed-test-key.content", recordedArchives))));
});

// A fresh archive's stanza holds random base64, so only some runs meet a "+" or "/" there. The recorded archive's
// ephemeral share holds a "/" and its wrapped file key a "+", so a change to each is tried on every run.
for (const [where, character, offset] of [
  ["ephemeral share", "/", (parts) => parts.share],
  ["wrapped file key", "+", (parts) => parts.wrappedKey],
] as [string, string, Place][]) {
  test(`the recorded backup archive with the "${character}" in its stanza's ${where} changed reports a wrong recovery key and leaves no file`, async (t) => {
    const directory = privateDataDirectory(t);
    const archive = join(directory, "household.age");
    writeFileSync(archive, readFileSync(new URL("fixed-test-key.age", recordedArchives)));
    const failure = await openingChanged(archive, join(directory, "opened.sqlite3"), (file) => {
      const start = offset(headerParts(file));
      const at = file.indexOf(character, start);
      assert.ok(at >= 0 && at < file.indexOf("\n", start), `a "${character}" in the ${where}`);
      return withByteChanged(file, at);
    }, recordedRecoveryKey);
    assert.ok(failure instanceof WrongRecoveryKey, String(failure));
  });
}

/**
 * What a backup archive's header gives up to the recovery key that opens it, found here apart from the module: the
 * ephemeral share, the file key its stanza wraps, and the payload's nonce. The recovery key's bytes come from its text.
 */
function unwrapped(file: Buffer, recoveryKey: string) {
  const privateKey = nodeCrypto.createPrivateKey({
    key: Buffer.concat([Buffer.from("302e020100300506032b656e04220420", "hex"), bech32Bytes(bech32Values(recoveryKey))]), format: "der", type: "pkcs8",
  });
  const recipient = nodeCrypto.createPublicKey(privateKey).export({ format: "der", type: "spki" }).subarray(-32);
  const [, stanza, body] = file.toString("latin1", 0, headerParts(file).payload).split("\n");
  const share = Buffer.from(stanza!.slice("-> X25519 ".length), "base64");
  const sharedSecret = nodeCrypto.diffieHellman({
    privateKey, publicKey: nodeCrypto.createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b656e032100", "hex"), share]), format: "der", type: "spki" }),
  });
  const wrapping = Buffer.from(nodeCrypto.hkdfSync("sha256", sharedSecret, Buffer.concat([share, recipient]), "age-encryption.org/v1/X25519", 32));
  const wrapped = Buffer.from(body!, "base64");
  const decipher = nodeCrypto.createDecipheriv("chacha20-poly1305", wrapping, Buffer.alloc(12), { authTagLength: 16 });
  decipher.setAuthTag(wrapped.subarray(16));
  const fileKey = Buffer.concat([decipher.update(wrapped.subarray(0, 16)), decipher.final()]);
  const payload = headerParts(file).payload;
  return { share, fileKey, payloadNonce: file.subarray(payload, payload + 16) };
}

test("two backup archives of the same content to the same key have their own file key, ephemeral share and payload nonce", async (t) => {
  const original = content(5000);
  const first = unwrapped(readFileSync((await writtenArchive(t, original, recordedRecoveryKey)).archive), recordedRecoveryKey);
  const second = unwrapped(readFileSync((await writtenArchive(t, original, recordedRecoveryKey)).archive), recordedRecoveryKey);
  assert.equal(first.fileKey.length, 16);
  assert.ok(!first.fileKey.equals(second.fileKey), "file keys");
  assert.ok(!first.share.equals(second.share), "ephemeral shares");
  assert.ok(!first.payloadNonce.equals(second.payloadNonce), "payload nonces");
});

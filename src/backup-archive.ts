// A backup archive is a file in version 1 of the age format (https://age-encryption.org/v1) with one X25519
// recipient, whose payload is a gzip stream. A stock age tool with the recovery key, and then a stock gunzip, open
// one. Everything here is Node's built-in cryptography: X25519, HKDF-SHA-256, HMAC-SHA-256 and ChaCha20-Poly1305.
import {
  createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync,
  hkdfSync, randomBytes, timingSafeEqual, type KeyObject,
} from "node:crypto";
import { createReadStream, type WriteStream } from "node:fs";
import { link, lstat, open, rm } from "node:fs/promises";
import { Transform, type TransformCallback } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";

/** The recovery key given is well formed and is not the one the backup archive was encrypted to. */
export class WrongRecoveryKey extends Error {
  constructor() {
    super("The recovery key does not open this backup archive.");
    this.name = "WrongRecoveryKey";
  }
}

/** The backup archive is not what was written: bytes of it have changed, or it has been cut short. */
export class DamagedBackupArchive extends Error {
  constructor() {
    super("The backup archive is damaged or incomplete.");
    this.name = "DamagedBackupArchive";
  }
}

/** The backup archive read back from the disk is not what was written to it. */
export class UnverifiedBackupArchive extends Error {
  constructor() {
    super("The backup archive read back after writing is not what was written.");
    this.name = "UnverifiedBackupArchive";
  }
}

/** The text given is not a recovery key, or not a backup public key, in the age format's text form. */
export class MalformedKey extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MalformedKey";
  }
}

// Bech32 as BIP 173 specifies it, without the limit on length, which the age format lifts.

const bech32Alphabet = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

function bech32Checksum(prefix: string, values: readonly number[]) {
  const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let checksum = 1;
  const expanded = [...prefix].map((character) => character.charCodeAt(0) >> 5)
    .concat(0, [...prefix].map((character) => character.charCodeAt(0) & 31));
  for (const value of expanded.concat(values)) {
    const top = checksum >>> 25;
    checksum = ((checksum & 0x1ffffff) << 5) ^ value;
    generators.forEach((generator, bit) => { if ((top >>> bit) & 1) checksum ^= generator; });
  }
  return checksum;
}

/** The Bech32 text of some bytes under a prefix given in lower case, itself in lower case. */
function bech32Encode(prefix: string, bytes: Uint8Array) {
  const values: number[] = [];
  let held = 0;
  let bits = 0;
  for (const byte of bytes) {
    held = (held << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      values.push((held >>> bits) & 31);
    }
  }
  if (bits > 0) values.push((held << (5 - bits)) & 31);
  const checksum = bech32Checksum(prefix, values.concat(0, 0, 0, 0, 0, 0)) ^ 1;
  for (let index = 0; index < 6; index += 1) values.push((checksum >>> (5 * (5 - index))) & 31);
  return prefix + "1" + values.map((value) => bech32Alphabet[value]).join("");
}

/** The bytes of a Bech32 text under the prefix expected, or nothing when the text is not canonical Bech32 with that prefix. */
function bech32Decode(prefix: string, text: string) {
  const lower = text.toLowerCase();
  if (text !== lower && text !== text.toUpperCase()) return undefined;
  if (!lower.startsWith(prefix + "1")) return undefined;
  const values = [...lower.slice(prefix.length + 1)].map((character) => bech32Alphabet.indexOf(character));
  if (values.length < 6 || values.includes(-1) || bech32Checksum(prefix, values) !== 1) return undefined;
  const bytes: number[] = [];
  let held = 0;
  let bits = 0;
  for (const value of values.slice(0, -6)) {
    held = ((held << 5) | value) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((held >>> bits) & 0xff);
    }
  }
  if (bits >= 5 || (held & ((1 << bits) - 1)) !== 0) return undefined;
  return Buffer.from(bytes);
}

// X25519 keys as Node holds them. Node reads a raw 32-byte key only inside its standard DER wrapping.

const recoveryKeyPrefix = "age-secret-key-";
const publicKeyPrefix = "age";
const privateKeyWrapping = Buffer.from("302e020100300506032b656e04220420", "hex");
const publicKeyWrapping = Buffer.from("302a300506032b656e032100", "hex");

function privateKeyOf(recoveryKey: string) {
  const bytes = bech32Decode(recoveryKeyPrefix, recoveryKey.trim());
  if (bytes?.length !== 32) {
    throw new MalformedKey("That is not a recovery key. A recovery key begins with AGE-SECRET-KEY-1.");
  }
  return createPrivateKey({ key: Buffer.concat([privateKeyWrapping, bytes]), format: "der", type: "pkcs8" });
}

function publicKeyFromBytes(bytes: Uint8Array) {
  return createPublicKey({ key: Buffer.concat([publicKeyWrapping, bytes]), format: "der", type: "spki" });
}

function publicKeyBytes(key: KeyObject) {
  return key.export({ format: "der", type: "spki" }).subarray(publicKeyWrapping.length);
}

/** A new recovery key in the age format's text form, which begins with AGE-SECRET-KEY-1. */
export function generateRecoveryKey() {
  const { privateKey } = generateKeyPairSync("x25519");
  const bytes = privateKey.export({ format: "der", type: "pkcs8" }).subarray(privateKeyWrapping.length);
  return bech32Encode(recoveryKeyPrefix, bytes).toUpperCase();
}

/** The public key that backup archives are encrypted to so that a recovery key opens them, in the age format's text form, which begins with age1. */
export function backupPublicKey(recoveryKey: string) {
  return bech32Encode(publicKeyPrefix, publicKeyBytes(createPublicKey(privateKeyOf(recoveryKey))));
}

// The age format.

const versionLine = "age-encryption.org/v1";
const chunkBytes = 64 * 1024;
const tagBytes = 16;
const payloadNonceBytes = 16;
const fileKeyBytes = 16;
const wrappedFileKeyBytes = fileKeyBytes + tagBytes;
const noNonce = Buffer.alloc(12);

function derive(inputKey: Uint8Array, salt: Uint8Array, info: string) {
  return Buffer.from(hkdfSync("sha256", inputKey, salt, info, 32));
}

function seal(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array) {
  const cipher = createCipheriv("chacha20-poly1305", key, nonce, { authTagLength: tagBytes });
  return Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}

/** The plaintext of a sealed message, or nothing when the key, the nonce or the bytes are not the ones it was sealed with. */
function unseal(key: Uint8Array, nonce: Uint8Array, sealed: Buffer) {
  if (sealed.length < tagBytes) return undefined;
  const decipher = createDecipheriv("chacha20-poly1305", key, nonce, { authTagLength: tagBytes });
  decipher.setAuthTag(sealed.subarray(sealed.length - tagBytes));
  try {
    return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - tagBytes)), decipher.final()]);
  } catch {
    return undefined;
  }
}

function wrapKey(sharedSecret: Uint8Array, ephemeralShare: Uint8Array, recipient: Uint8Array) {
  return derive(sharedSecret, Buffer.concat([ephemeralShare, recipient]), "age-encryption.org/v1/X25519");
}

function headerMac(fileKey: Uint8Array, headerUpToMark: Uint8Array) {
  return createHmac("sha256", derive(fileKey, Buffer.alloc(0), "header")).update(headerUpToMark).digest();
}

/** The nonce of one chunk of the payload: its number in eleven bytes, then whether it is the last. */
function chunkNonce(number: number, last: boolean) {
  const nonce = Buffer.alloc(12);
  nonce.writeUIntBE(number, 5, 6);
  nonce[11] = last ? 1 : 0;
  return nonce;
}

/** Base64 as the age format writes it: the standard alphabet without padding. */
function base64(bytes: Uint8Array) {
  return Buffer.from(bytes).toString("base64").replaceAll("=", "");
}

/** The bytes of unpadded base64 text, or nothing when the text is not the one canonical encoding of them. */
function fromBase64(text: string) {
  if (!/^[A-Za-z0-9+/]*$/.test(text)) return undefined;
  const bytes = Buffer.from(text, "base64");
  return base64(bytes) === text ? bytes : undefined;
}

/** The header of an age file for one X25519 recipient, and the file key it wraps. */
function writeHeader(recipient: Uint8Array) {
  const fileKey = randomBytes(fileKeyBytes);
  const ephemeral = generateKeyPairSync("x25519");
  const share = publicKeyBytes(ephemeral.publicKey);
  const sharedSecret = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: publicKeyFromBytes(recipient) });
  const body = seal(wrapKey(sharedSecret, share, recipient), noNonce, fileKey);
  const upToMark = Buffer.from(`${versionLine}\n-> X25519 ${base64(share)}\n${base64(body)}\n---`);
  return { fileKey, header: Buffer.concat([upToMark, Buffer.from(` ${base64(headerMac(fileKey, upToMark))}\n`)]) };
}

/** Whether a shared secret can be agreed with a public key: not so for a key of low order, which Node refuses. */
function agreesASecret(recipient: Uint8Array) {
  try {
    const ephemeral = generateKeyPairSync("x25519");
    const sharedSecret = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: publicKeyFromBytes(recipient) });
    return !sharedSecret.every((byte) => byte === 0);
  } catch {
    return false;
  }
}

interface Stanza {
  arguments: string[];
  body: Buffer;
}

/** The longest header this reader holds while looking for its end. A backup archive's header is under 200 bytes. */
const longestHeader = 64 * 1024;

/**
 * The header at the start of an age file: its stanzas, its MAC, the bytes the MAC covers and where the payload begins.
 * Nothing when the bytes held do not reach the header's end yet. Throws when they are not a version 1 header.
 */
function readHeader(held: Buffer) {
  let position = 0;
  let incomplete = false;
  function line() {
    const end = held.indexOf(0x0a, position);
    if (end === -1) {
      incomplete = true;
      return "";
    }
    const text = held.toString("latin1", position, end);
    position = end + 1;
    return text;
  }
  const stanzas: Stanza[] = [];
  const version = line();
  if (!incomplete && version !== versionLine) throw new DamagedBackupArchive();
  while (!incomplete) {
    const first = line();
    if (incomplete) break;
    if (first.startsWith("---")) {
      const mac = /^--- ([A-Za-z0-9+/]{43})$/.exec(first)?.[1];
      const macBytes = mac === undefined ? undefined : fromBase64(mac);
      if (macBytes === undefined || stanzas.length === 0) throw new DamagedBackupArchive();
      // The format allows a passphrase's scrypt stanza only as the one stanza of its header.
      if (stanzas.length > 1 && stanzas.some((stanza) => stanza.arguments[0] === "scrypt")) throw new DamagedBackupArchive();
      return { stanzas, mac: macBytes, upToMark: held.subarray(0, position - first.length - 1 + 3), payloadStart: position };
    }
    if (!/^-> [\x21-\x7e]+( [\x21-\x7e]+)*$/.test(first)) throw new DamagedBackupArchive();
    let body = "";
    for (;;) {
      const bodyLine = line();
      if (incomplete) break;
      if (bodyLine.length > 64 || !/^[A-Za-z0-9+/]*$/.test(bodyLine)) throw new DamagedBackupArchive();
      body += bodyLine;
      if (bodyLine.length < 64) break;
    }
    if (incomplete) break;
    const bodyBytes = fromBase64(body);
    if (bodyBytes === undefined) throw new DamagedBackupArchive();
    stanzas.push({ arguments: first.slice(3).split(" "), body: bodyBytes });
  }
  if (held.length > longestHeader) throw new DamagedBackupArchive();
  return undefined;
}

/**
 * The file key that a header's stanzas wrap for a recovery key. Throws a wrong recovery key when no stanza was
 * written for it, and a damaged archive when an X25519 stanza is not one the format allows.
 */
function unwrapFileKey(stanzas: readonly Stanza[], privateKey: KeyObject) {
  const recipient = publicKeyBytes(createPublicKey(privateKey));
  let fileKey: Buffer | undefined;
  for (const stanza of stanzas) {
    if (stanza.arguments[0] !== "X25519") continue;
    const share = stanza.arguments.length === 2 ? fromBase64(stanza.arguments[1] ?? "") : undefined;
    if (share?.length !== 32 || stanza.body.length !== wrappedFileKeyBytes) throw new DamagedBackupArchive();
    let sharedSecret: Buffer;
    try {
      sharedSecret = diffieHellman({ privateKey, publicKey: publicKeyFromBytes(share) });
    } catch {
      // Node refuses a share of low order, whose shared secret would be all zero bytes.
      throw new DamagedBackupArchive();
    }
    if (sharedSecret.every((byte) => byte === 0)) throw new DamagedBackupArchive();
    fileKey ??= unseal(wrapKey(sharedSecret, share, recipient), noNonce, stanza.body);
  }
  if (fileKey === undefined) throw new WrongRecoveryKey();
  return fileKey;
}

/**
 * A stream that turns bytes into an age file encrypted to one public key, given in the age format's text form.
 * Holding the public key is enough to write: only the recovery key opens what is written.
 */
export function ageEncryption(publicKey: string): Transform {
  const recipient = bech32Decode(publicKeyPrefix, publicKey.trim());
  if (recipient?.length !== 32) throw new MalformedKey("That is not a backup public key. A backup public key begins with age1.");
  if (!agreesASecret(recipient)) throw new MalformedKey("That backup public key cannot be encrypted to. Make a new recovery key.");
  let payloadKey: Buffer | undefined;
  let held: Buffer = Buffer.alloc(0);
  let number = 0;

  function begin(stream: Transform) {
    if (payloadKey) return payloadKey;
    const { fileKey, header } = writeHeader(recipient!);
    const nonce = randomBytes(payloadNonceBytes);
    stream.push(header);
    stream.push(nonce);
    payloadKey = derive(fileKey, nonce, "payload");
    return payloadKey;
  }

  return new Transform({
    transform(bytes: Buffer, _encoding, done: TransformCallback) {
      try {
        const key = begin(this);
        held = held.length === 0 ? bytes : Buffer.concat([held, bytes]);
        // A full chunk is written only once a byte follows it, because the last chunk of a payload may be a full one.
        while (held.length > chunkBytes) {
          this.push(seal(key, chunkNonce(number, false), held.subarray(0, chunkBytes)));
          held = held.subarray(chunkBytes);
          number += 1;
        }
        done();
      } catch (error) {
        done(error as Error);
      }
    },
    flush(done: TransformCallback) {
      try {
        this.push(seal(begin(this), chunkNonce(number, true), held));
        done();
      } catch (error) {
        done(error as Error);
      }
    },
  });
}

/**
 * A stream that turns an age file back into the bytes encrypted, given the recovery key in the age format's text
 * form. It fails with a wrong recovery key when the file was encrypted to another key, and with a damaged archive
 * when the file is not what was written. Bytes it has passed on before failing are not to be kept.
 */
export function ageDecryption(recoveryKey: string): Transform {
  const privateKey = privateKeyOf(recoveryKey);
  const sealedChunkBytes = chunkBytes + tagBytes;
  let fileKey: Buffer | undefined;
  let payloadKey: Buffer | undefined;
  let held: Buffer = Buffer.alloc(0);
  let number = 0;

  function open(last: boolean, sealed: Buffer) {
    const plaintext = unseal(payloadKey!, chunkNonce(number, last), sealed);
    // Only a payload that is empty altogether ends in an empty chunk.
    if (plaintext === undefined || (plaintext.length === 0 && number > 0)) throw new DamagedBackupArchive();
    number += 1;
    return plaintext;
  }

  function read(stream: Transform) {
    if (!fileKey) {
      const header = readHeader(held);
      if (!header) return;
      fileKey = unwrapFileKey(header.stanzas, privateKey);
      if (!timingSafeEqual(headerMac(fileKey, header.upToMark), header.mac)) throw new DamagedBackupArchive();
      held = held.subarray(header.payloadStart);
    }
    if (!payloadKey) {
      if (held.length < payloadNonceBytes) return;
      payloadKey = derive(fileKey, held.subarray(0, payloadNonceBytes), "payload");
      held = held.subarray(payloadNonceBytes);
    }
    // A chunk is opened as one that is not the last only once a byte follows it.
    while (held.length > sealedChunkBytes) {
      stream.push(open(false, held.subarray(0, sealedChunkBytes)));
      held = held.subarray(sealedChunkBytes);
    }
  }

  return new Transform({
    transform(bytes: Buffer, _encoding, done: TransformCallback) {
      try {
        held = held.length === 0 ? bytes : Buffer.concat([held, bytes]);
        read(this);
        done();
      } catch (error) {
        done(error as Error);
      }
    },
    flush(done: TransformCallback) {
      try {
        read(this);
        if (!payloadKey) throw new DamagedBackupArchive();
        this.push(open(true, held));
        done();
      } catch (error) {
        done(error as Error);
      }
    },
  });
}

// Backup archives as files.

function isMissingFile(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** Refuses a name that is taken, by a file, a directory or a link, as creating a file there would. */
async function refuseTaken(path: string) {
  try {
    await lstat(path);
  } catch (error) {
    if (isMissingFile(error)) return;
    throw error;
  }
  throw Object.assign(new Error(`${path} is already there.`), { code: "EEXIST" });
}

/**
 * Runs the writing of a new file that only its owner reads and writes. The file is written under a part-written
 * name beside the one asked for, made new for this run and owner-only from its creation, and is given the name asked
 * for only once all of it is written and on disk. A link to that name refuses a name taken by then, so nothing is
 * written over. The part-written name is removed whether the writing succeeds or fails.
 */
async function writingNewFile(path: string, write: (file: WriteStream, partWritten: string) => Promise<void>) {
  await refuseTaken(path);
  const partWritten = `${path}.${randomBytes(8).toString("hex")}.partial`;
  const handle = await open(partWritten, "wx", 0o600);
  try {
    // The stream puts what it wrote on disk, and closes the file, before it finishes.
    await write(handle.createWriteStream({ flush: true }), partWritten);
    await link(partWritten, path);
  } finally {
    await handle.close().catch(() => {});
    await rm(partWritten, { force: true });
  }
}

/**
 * Writes a file as a backup archive: gzip, then the age format, encrypted to the public key. The archive is a new
 * file that only its owner reads. Once it is on disk it is read back and compared against a checksum of what was
 * written, and it fails as unverified when the two differ. No file is left when writing fails. Gives the archive's
 * size in bytes.
 */
export async function writeBackupArchive(options: { from: string; archive: string; publicKey: string }) {
  const encryption = ageEncryption(options.publicKey);
  const written = createHash("sha256");
  let size = 0;
  const checksum = new Transform({
    transform(bytes: Buffer, _encoding, done: TransformCallback) {
      written.update(bytes);
      size += bytes.length;
      done(null, bytes);
    },
  });
  await writingNewFile(options.archive, async (file, partWritten) => {
    await pipeline(createReadStream(options.from), createGzip(), encryption, checksum, file);
    const readBack = createHash("sha256");
    for await (const bytes of createReadStream(partWritten)) readBack.update(bytes as Buffer);
    if (!timingSafeEqual(readBack.digest(), written.digest())) throw new UnverifiedBackupArchive();
  });
  return { size };
}

/**
 * Opens a backup archive with the recovery key and writes what it holds, decrypted and unzipped, to a new file that
 * only its owner reads. It fails with a wrong recovery key or with a damaged archive, and leaves no file either way.
 */
export async function openBackupArchive(options: { archive: string; recoveryKey: string; to: string }) {
  const decryption = ageDecryption(options.recoveryKey);
  await writingNewFile(options.to, async (file) => {
    try {
      await pipeline(createReadStream(options.archive), decryption, createGunzip(), file);
    } catch (error) {
      // The age layer has its own errors and a missing archive is the caller's to report. Anything else is the gzip stream inside, cut or changed.
      if (error instanceof WrongRecoveryKey || error instanceof DamagedBackupArchive || isMissingFile(error)) throw error;
      if (error instanceof Error && "code" in error && typeof error.code === "string" && /^(Z_|ERR_STREAM_PREMATURE_CLOSE)/.test(error.code)) {
        throw new DamagedBackupArchive();
      }
      throw error;
    }
  });
}

// The integration secret store: the one place the server keeps the secrets of every integration, each under a name,
// encrypted in the household database, and gives them back only to server code. It knows nothing about any
// integration. Each secret is encrypted with AES-256-GCM under a random 256-bit key, with a nonce made new for each
// write and the secret's name bound in as associated data, so a stored form read under another name does not open.
// The key is in its own owner-only file in the data directory, made at the first write, and never in a backup
// archive: only the database is archived. A secret that does not open, because the key file is gone, holds another
// key or its stored form was moved, reads as absent and never throws.
//
// Each secret is stored with a declaration of what it is, in the column its stored form is kept in: a live credential,
// the default, which a backup archive never holds, or a setting to keep, which is read through the store when an
// archive is made, carried in it under the recovery key alone, and put back into the restored installation's store at
// its first start.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, linkSync, openSync, readSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { StoredSettingPlace, TableDeclaration } from "./credential-registry.ts";
import { partWrittenName } from "./part-written-file.ts";

/** The key file of the integration secret store, in the data directory. */
export const integrationSecretKeyFile = "integration-secrets.key";

/** What a secret is: a live credential, which a backup archive never holds, or a setting to keep, which it carries. */
export type IntegrationSecretKind = "live-credential" | "setting-to-keep";

const keyLength = 32;
const nonceLength = 12;
const tagLength = 16;

/**
 * The key of a data directory's store: absent when there is no key file, unusable when the file does not hold a key.
 * A key file that any account but the server's may read, or that is not a regular file, is refused, in words that
 * give its permissions and nothing of what it holds.
 */
function storedKey(directory: string): { state: "absent" | "unusable" } | { state: "usable"; key: Buffer } {
  let handle;
  try {
    handle = openSync(join(directory, integrationSecretKeyFile), constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: "absent" };
    throw error;
  }
  try {
    const file = fstatSync(handle);
    if (!file.isFile() || (file.mode & 0o077) !== 0) {
      const permissions = (file.mode & 0o777).toString(8).padStart(4, "0");
      throw new Error(`The key file ${integrationSecretKeyFile} of the integration secret store in the data directory has `
        + `permissions ${permissions}${file.isFile() ? "" : " and is not a regular file"}. Use a regular file with permissions 0600.`);
    }
    const key = Buffer.alloc(keyLength + 1);
    const length = readSync(handle, key, 0, key.length, 0);
    return length === keyLength ? { state: "usable", key: key.subarray(0, keyLength) } : { state: "unusable" };
  } finally {
    closeSync(handle);
  }
}

/** The key of a data directory's store, made at its first use: written whole, owner-only, under a name no writer takes twice. */
function keyForWriting(directory: string) {
  const stored = storedKey(directory);
  if (stored.state === "usable") return stored.key;
  if (stored.state === "unusable") {
    throw new Error(`The key file ${integrationSecretKeyFile} of the integration secret store in the data directory does not hold a key.`);
  }
  const path = join(directory, integrationSecretKeyFile);
  const partWritten = partWrittenName(path);
  const handle = openSync(partWritten, "wx", 0o600);
  try {
    try {
      writeSync(handle, randomBytes(keyLength));
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    try {
      linkSync(partWritten, path);
    } catch (error) {
      // Another writer made the key first: that one is the key.
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  } finally {
    rmSync(partWritten, { force: true });
  }
  return keyForWriting(directory);
}

function sealed(key: Buffer, name: string, secret: string) {
  const nonce = randomBytes(nonceLength);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: tagLength });
  cipher.setAAD(Buffer.from(name, "utf8"));
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, encrypted, cipher.getAuthTag()]).toString("base64");
}

/** The secret a stored form holds under a name, or nothing when it does not open with the key under that name. */
function opened(directory: string, name: string, stored: string) {
  const key = storedKey(directory);
  if (key.state !== "usable") return undefined;
  const bytes = Buffer.from(stored, "base64");
  if (bytes.length < nonceLength + tagLength) return undefined;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key.key, bytes.subarray(0, nonceLength), { authTagLength: tagLength });
    decipher.setAAD(Buffer.from(name, "utf8"));
    decipher.setAuthTag(bytes.subarray(bytes.length - tagLength));
    return Buffer.concat([decipher.update(bytes.subarray(nonceLength, bytes.length - tagLength)), decipher.final()]).toString("utf8");
  } catch {
    return undefined;
  }
}

function nameOf({ row }: StoredSettingPlace) {
  return String(row.name);
}

/**
 * The store's table, declared to the credential registry: each live credential is removed from a backup archive's
 * copy with its row, and each setting to keep is read through the store into the copy and put back at the first
 * start after a restore, under that installation's own key. A setting that does not open is carried as nothing.
 * A restored household keeps the table, which then holds settings to keep alone.
 */
export const integrationSecretTables: readonly TableDeclaration[] = [{
  table: "integration_secrets", holds: "secrets", onRestore: "kept", columns: {
    name: { kind: "not-a-secret" },
    live_credential: { kind: "live-credential", removal: "row" },
    setting_to_keep: {
      kind: "setting-to-keep",
      readThroughStore: (stored, place) => opened(place.directory, nameOf(place), stored),
      putIntoStore: (setting, place) => sealed(keyForWriting(place.directory), nameOf(place), setting),
    },
  },
}];

/**
 * Prepares the integration secret store of a data directory on its household database, which has the store's table.
 * `open` gives the store, and refuses when the key file is there and any account but the server's may read it.
 */
export function prepareIntegrationSecretStore(database: DatabaseSync, directory: string) {
  const read = database.prepare("SELECT live_credential, setting_to_keep FROM integration_secrets WHERE name = ?");
  const write = database.prepare(`
    INSERT INTO integration_secrets (name, live_credential, setting_to_keep) VALUES (?, ?, ?)
    ON CONFLICT (name) DO UPDATE SET live_credential = excluded.live_credential, setting_to_keep = excluded.setting_to_keep
  `);
  const remove = database.prepare("DELETE FROM integration_secrets WHERE name = ?");
  const declared = database.prepare(`
    SELECT name, setting_to_keep IS NOT NULL AS kept FROM integration_secrets
    WHERE live_credential IS NOT NULL OR setting_to_keep IS NOT NULL ORDER BY name
  `);

  function named(name: string) {
    if (typeof name !== "string" || name === "") throw new Error("An integration secret has a name that is not empty.");
    return name;
  }

  return {
    open() {
      storedKey(directory);
      return {
        /** The secret stored under a name, or nothing when there is none or it does not open. */
        read(name: string): string | undefined {
          const row = read.get(named(name));
          const stored = row?.live_credential ?? row?.setting_to_keep;
          return typeof stored === "string" ? opened(directory, name, stored) : undefined;
        },
        /** Stores a secret under a name in place of any stored there, as a live credential unless it is declared a setting to keep. */
        write(name: string, secret: string, { kind = "live-credential" }: { kind?: IntegrationSecretKind } = {}) {
          const stored = sealed(keyForWriting(directory), named(name), secret);
          write.run(name, kind === "live-credential" ? stored : null, kind === "setting-to-keep" ? stored : null);
        },
        /** Deletes the secret stored under a name, if there is one. */
        delete(name: string) {
          remove.run(named(name));
        },
        /** What each secret stored is, by name, for the making of a backup archive. */
        declarations(): { name: string; kind: IntegrationSecretKind }[] {
          return declared.all().map(({ name, kept }) => ({ name: String(name), kind: kept ? "setting-to-keep" : "live-credential" }));
        },
      };
    },
  };
}

/** The integration secret store as the household store gives it. */
export type IntegrationSecretStore = ReturnType<ReturnType<typeof prepareIntegrationSecretStore>["open"]>;

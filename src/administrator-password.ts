// How the administrator password is stored and checked: as a slow hash with its salt, in the household's one record. It
// is kept apart from the web server, so that a command can store a new password with no server running: it opens the
// household store, and gives its `changeAdministratorPassword` what `newAdministratorPassword` makes. Such a command
// must hold the data directory's lock (`directory-lock.ts`) from before it opens the store until it has closed it: a
// running server would keep its administrator sessions, and whoever signed in with the old password would stay signed
// in. A new password's length is asked first, by the caller, with `validAdministratorPasswordLength` (`household.ts`).
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

/** The administrator password as stored: its slow hash and the salt the hash was made with, both hex. */
export interface StoredAdministratorPassword {
  passwordHash: string;
  salt: string;
}

/** The work scrypt does for the administrator password: its cost parameter N. */
export const administratorPasswordCost = 131072;

/** The slow hash of a secret. It takes memory and time on purpose, so the server makes one at a time. */
export function slowHash(secret: string, salt: Buffer, cost: number) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(secret, salt, 64, { N: cost, r: 8, p: 1, maxmem: 160 * 1024 * 1024 }, (error, hash) => {
      if (error) reject(error);
      else resolve(hash);
    });
  });
}

/** A new administrator password as it is to be stored, with a salt of its own. The password goes nowhere but into the hash. */
export async function newAdministratorPassword(password: string, cost = administratorPasswordCost): Promise<StoredAdministratorPassword> {
  const salt = randomBytes(16);
  return { passwordHash: (await slowHash(password, salt, cost)).toString("hex"), salt: salt.toString("hex") };
}

/** Whether a password is the stored one, given the cost that one was hashed at. The hashes are compared in constant time. */
export async function isStoredAdministratorPassword(password: string, stored: StoredAdministratorPassword, cost: number) {
  const hash = await slowHash(password, Buffer.from(stored.salt, "hex"), cost);
  return timingSafeEqual(hash, Buffer.from(stored.passwordHash, "hex"));
}

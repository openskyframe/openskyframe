// What CI does as the administrator of a Compose installation after the install check has claimed it (spec #90):
// sets up backups, as an update needs them, and reads the Updates section of administration. It signs in with the
// install check's administrator password, over HTTPS that trusts the certificate authority NODE_EXTRA_CA_CERTS names.
//
//   node test/compose-path.ts set-up-backups <address>
//   node test/compose-path.ts updates <address>
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { testAdministratorPassword } from "./browser/support.ts";

/** Signs in as the install check's administrator and sends requests with the session, from the address's origin. */
async function administrator(address: string) {
  const origin = new URL(address).origin;
  const post = (path: string, fields: Record<string, string>, cookie = "") => fetch(origin + path, {
    method: "POST", redirect: "manual", body: new URLSearchParams(fields), headers: { Origin: origin, Cookie: cookie },
  });
  const signedIn = await post("/sign-in", { password: testAdministratorPassword });
  const cookie = signedIn.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie, `Signing in was answered with ${signedIn.status} and no session`);
  return {
    post: (path: string, fields: Record<string, string> = {}) => post(path, fields, cookie),
    get: (path: string) => fetch(origin + path, { redirect: "manual", headers: { Cookie: cookie } }),
  };
}

/** Sets up backups as an administrator does: a recovery key, typed back, and the configured backup destination used. */
export async function setUpBackups(address: string) {
  const admin = await administrator(address);
  const shown = await admin.post("/admin/backups/recovery-key");
  const recoveryKey = (await shown.text()).match(/<code class="recovery-key">([^<]+)<\/code>/)?.[1];
  assert.ok(recoveryKey, `Asking for a recovery key was answered with ${shown.status} and no key`);
  const confirmed = await admin.post("/admin/backups/recovery-key/confirm", { recoveryKey });
  assert.equal(confirmed.status, 303, "Expected the recovery key to be confirmed");
  const used = await admin.post("/admin/backups/destination");
  assert.equal(used.status, 303, "Expected the configured backup destination to be used");
  const backedUp = await admin.post("/admin/backups");
  assert.equal(backedUp.status, 303, "Expected Back up now to write a backup archive");
}

/** The Updates section of administration, as text. */
export async function updatesSection(address: string) {
  const page = await (await (await administrator(address)).get("/admin")).text();
  const section = page.match(/<h2>Updates<\/h2>([\s\S]*?)(?=<h2>|<\/section>)/)?.[1] ?? "";
  return section.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, address] = process.argv.slice(2);
  if (command === "set-up-backups" && address) {
    await setUpBackups(address);
    console.log("Backups are set up.");
  } else if (command === "updates" && address) {
    console.log(await updatesSection(address));
  } else {
    console.error("Usage: node test/compose-path.ts set-up-backups | updates <address>");
    process.exitCode = 2;
  }
}

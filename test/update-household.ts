// The recorded household in a data directory, as the update tests take it through an update: stopped, prepared, and
// opened again, either by the application's handler or by a server on a listener of this machine, which the health
// command can ask. Each is driven with the same requests, so that a test asserts on both what an administrator and
// a wall display observe.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { runCommand, type CommandOptions } from "../src/command.ts";
import type { Migration } from "../src/household-migrations.ts";
import { startAdministrationServer } from "../src/server.ts";
import { recordedDatabase } from "./database-recording.ts";
import { privateDataDirectory, recordedPasswordCost, recordedWall, writeDatabase } from "./recorded-household.ts";
import { origin, password, type Fields } from "./series-fixture.ts";
import { testCertificates } from "./test-certificates.ts";

export const updateMessage = "The household is being updated. Nothing was changed. Try again in a few minutes.";

export type Options = Partial<Parameters<typeof openAdministration>[0]>;

/** Requests to a household, whether its application's handler takes them or a server on a listener does. */
export interface Requests {
  send(path: string, cookie?: string): Promise<Response>;
  post(path: string, fields: Record<string, string> | Fields, cookie?: string, headers?: Record<string, string>): Promise<Response>;
}

/** Requests to an application opened on a data directory, as the administration tests send them. */
export function opened(t: TestContext, directory: string, options: Options = {}) {
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost, ...options });
  let closed = false;
  const close = () => {
    if (!closed) app.close();
    closed = true;
  };
  t.after(close);
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string> | Fields, cookie = "", headers: Record<string, string> = {}) =>
    app.handle(new Request(origin + path, {
      method: "POST", headers: { Origin: origin, Cookie: cookie, ...headers }, body: new URLSearchParams(fields),
    }));
  const signIn = async () => {
    const cookie = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie, "Expected the recorded administrator to sign in");
    return cookie;
  };
  return { app, send, post, signIn, close };
}

export type Opened = ReturnType<typeof opened>;

const host = "127.0.0.1";
let certificates: ReturnType<typeof testCertificates> | undefined;

/**
 * The certificate of the servers these tests start, made once when the first is started and removed when the test
 * run ends: a hook registered from inside a test would run when that test ends.
 */
export function serverCertificates() {
  if (!certificates) {
    const directory = mkdtempSync(join(tmpdir(), "openskyframe-update-certificates-"));
    process.once("exit", () => rmSync(directory, { recursive: true, force: true }));
    certificates = testCertificates(directory, host);
  }
  return certificates;
}

/**
 * A server started on a data directory with the migrations and the version of the build it stands in for, and
 * requests to it over HTTPS. The settings it was started with are given as the commands read them from their
 * environment. The administrator does not sign in to it: the recorded password hash is checked at the cost it was
 * made with, which only the handler opened by `opened` is given.
 */
export async function served(
  t: TestContext, directory: string, { migrations, version }: { migrations?: readonly Migration[]; version?: string } = {},
) {
  const { certPath, keyPath, caPath } = serverCertificates();
  const server = await startAdministrationServer({ directory, host, port: 0, certPath, keyPath, migrations, version });
  let closed: Promise<void> | undefined;
  const close = () => (closed ??= server.close());
  t.after(close);
  const ca = readFileSync(caPath);
  const port = new URL(server.origin).port;
  const ask = (path: string, method: string, headers: Record<string, string>, body?: string) =>
    new Promise<Response>((resolve, reject) => {
      const asked = request(server.origin + path, { method, headers, ca, agent: false }, (reply) => {
        const chunks: Buffer[] = [];
        reply.on("data", (chunk: Buffer) => chunks.push(chunk));
        reply.on("error", reject);
        reply.on("end", () => {
          const replyHeaders = new Headers();
          for (const [name, value] of Object.entries(reply.headers)) {
            if (value !== undefined) replyHeaders.set(name, Array.isArray(value) ? value.join(", ") : value);
          }
          const status = reply.statusCode ?? 500;
          resolve(new Response(status === 204 || status === 304 ? null : Buffer.concat(chunks), { status, headers: replyHeaders }));
        });
      });
      asked.on("error", reject);
      asked.end(body);
    });
  const send = (path: string, cookie = "") => ask(path, "GET", cookie ? { Cookie: cookie } : {});
  const post = (path: string, fields: Record<string, string> | Fields, cookie = "", headers: Record<string, string> = {}) =>
    ask(path, "POST", {
      Origin: server.origin, "Content-Type": "application/x-www-form-urlencoded", ...(cookie ? { Cookie: cookie } : {}), ...headers,
    }, new URLSearchParams(fields).toString());
  const environment = { OPENSKYFRAME_DATA_DIR: directory, OPENSKYFRAME_HOST: host, OPENSKYFRAME_PORT: port, OPENSKYFRAME_TLS_CERT: certPath };
  return { send, post, close, environment };
}

/** Sets up backups from administration, as the administrator does: asks for a recovery key and types it back. */
export async function setUpBackups(household: Opened) {
  const admin = await household.signIn();
  const shown = await (await household.post("/admin/backups/recovery-key", {}, admin)).text();
  const recoveryKey = shown.match(/<code class="recovery-key">([^<]+)<\/code>/)?.[1];
  assert.ok(recoveryKey, "Expected a recovery key to be shown");
  assert.equal((await household.post("/admin/backups/recovery-key/confirm", { recoveryKey }, admin)).status, 303);
  return recoveryKey;
}

/**
 * A stopped household: the recorded household in a data directory, opened once by the application (which brings it
 * to the current schema version) and closed again, with backups set up unless said otherwise.
 */
export async function stoppedHousehold(t: TestContext, { backups = true } = {}) {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-1"));
  const household = opened(t, directory);
  const recoveryKey = backups ? await setUpBackups(household) : undefined;
  household.close();
  return { directory, recoveryKey };
}

export function prepare(directory: string, options: Partial<CommandOptions> = {}) {
  return runCommand(["prepare-update"], { environment: { OPENSKYFRAME_DATA_DIR: directory }, ...options });
}

export const destination = (directory: string) => join(directory, "backups");
export const destinationFiles = (directory: string) => existsSync(destination(directory)) ? readdirSync(destination(directory)).sort() : [];
export const rollbackCopy = (directory: string) => join(directory, "rollback-copy.sqlite3");
export const hold = (directory: string) => join(directory, "update-hold.json");

/** The Updates notice of the administration page, or nothing when the page has none. */
export async function updatesNotice(household: Opened) {
  const page = await (await household.send("/admin", await household.signIn())).text();
  return page.match(/<h2>Updates<\/h2>([\s\S]*?)<h2>/)?.[1];
}

/** Whether the application accepts a change: a new event saved from the paired wall display's add form. */
export async function acceptsAnEvent(household: Requests, title = "Swimming") {
  const saved = await household.post("/wall/events", {
    requestId: crypto.randomUUID(), title, kind: "all-day", date: "2027-06-23", month: "2027-06",
  }, recordedWall);
  const june = await (await household.send("/wall/calendar?month=2027-06", recordedWall)).text();
  return saved.status === 303 && june.includes(title);
}

/** The one instant at which every wall display's months are read, whenever that is done. */
const monthsReadAt = Date.now();

/**
 * What a wall display, the recorded household's own unless another's cookie is given, is served of the months that
 * hold the recorded household's events. The clock stands still at one instant while they are read, since the pages also
 * tell the time: read a minute apart, the same household's pages differ. So whatever differs between two readings is
 * what the household holds.
 */
export async function wallMonths(household: Requests, display = recordedWall) {
  const clock = mock.method(Date, "now", () => monthsReadAt);
  try {
    const months = [];
    for (const month of ["2027-05", "2027-06"]) {
      const reply = await household.send(`/wall/calendar?month=${month}`, display);
      assert.equal(reply.status, 200, `Expected the paired wall display to be served ${month}`);
      months.push(await reply.text());
    }
    return months;
  } finally {
    clock.mock.restore();
  }
}

// Spike #225, throwaway: the administrator's side of the client check, done over HTTP so that the client under test
// is the only browser. Run with NODE_EXTRA_CA_CERTS set to the test certificate authority, so verification stays on.
//   node admin.mjs claim   <origin> <data-dir> <setup-code>   claims, signs in, shows full details, adds one event
//   node admin.mjs approve <origin> <data-dir>                approves the wall display's pending pairing code
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { writeFileSync, readFileSync } from "node:fs";

const [command, origin, dataDir, setupCode] = process.argv.slice(2);
const password = "window garden night lamp";
const sessionFile = join(dataDir, "..", "admin-session");

async function post(path, fields, cookie) {
  const response = await fetch(origin + path, {
    method: "POST", redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: origin, ...(cookie ? { Cookie: cookie } : {}) },
    body: new URLSearchParams(fields),
  });
  if (response.status !== 303) throw new Error(`${path} answered ${response.status}: ${await response.text()}`);
  return response;
}

function waitFor(read, what, seconds = 90) {
  const deadline = Date.now() + seconds * 1000;
  return new Promise((resolve, reject) => {
    const tick = () => {
      let value;
      try {
        value = read();
      } catch (error) {
        // The server may hold the write lock at that moment ("database is locked"): read again on the next tick.
        if (error.code !== "ERR_SQLITE_ERROR") return reject(error);
      }
      if (value) return resolve(value);
      if (Date.now() > deadline) return reject(new Error("Timed out waiting for " + what));
      setTimeout(tick, 500);
    };
    tick();
  });
}

if (command === "claim") {
  await post("/setup", { setupCode, password, timezone: "America/Chicago" });
  const signIn = await post("/sign-in", { password });
  const cookie = signIn.headers.get("set-cookie").split(";")[0];
  writeFileSync(sessionFile, cookie);
  await post("/admin/calendar", { visibility: "public" }, cookie);
  const today = new Date().toISOString().slice(0, 10);
  const database = new DatabaseSync(join(dataDir, "household.sqlite3"));
  try {
    database.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location)
      VALUES ('spike-event', 'timed', ?, ?, 'Planning session', 'Spike 225', 'Kitchen')`)
      .run(`${today}T17:00:00.000Z`, `${today}T18:00:00.000Z`);
  } finally {
    database.close();
  }
  console.log("claimed, signed in, event added for " + today);
} else if (command === "approve") {
  const database = new DatabaseSync(join(dataDir, "household.sqlite3"), { readOnly: true });
  let code;
  try {
    code = await waitFor(() => database.prepare(
      "SELECT pairing_code FROM wall_display WHERE pairing_code IS NOT NULL").get()?.pairing_code, "a pending pairing code");
  } finally {
    database.close();
  }
  await post("/admin/displays", { code }, readFileSync(sessionFile, "utf8"));
  console.log("approved the wall display's pairing code");
} else {
  throw new Error("unknown command " + command);
}

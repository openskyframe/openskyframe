// Resetting a forgotten administrator password with a command on the server (#521): the command run as a function on
// the data directory of a stopped household, and what the server started on it afterwards answers. How a terminal
// treats what is typed is told by the command run as a program at a terminal of its own, which util-linux's script makes.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { runCommand, type CommandOptions } from "../src/command.ts";
import { nodeVersionRefusal } from "../src/node-runtime.ts";
import { operationalLog } from "../src/operational-log.ts";
import { recordedDatabase } from "./database-recording.ts";
import { databaseFile, privateDataDirectory, recordedPasswordCost, withDatabase, writeDatabase } from "./recorded-household.ts";
import { password, seriesHousehold, wrongPassword } from "./series-fixture.ts";
import { destination, destinationFiles, opened, prepare, setUpBackups, stoppedHousehold } from "./update-household.ts";

const command = "reset-administrator-password";
const newPassword = "orchard ladder copper rain";
const browserCookie = "__Host-openskyframe-browser";
const sessionCookie = "__Host-openskyframe-admin";

/** Standard input that holds these bytes, in the pieces given, and says whether anything was read of it. */
function standardInput(...pieces: (string | Buffer)[]) {
  let read = false;
  const left = pieces.map((piece) => Buffer.from(piece as string));
  const input = new Readable({ read() { read = true; this.push(left.shift() ?? null); } });
  return { input, get read() { return read; } };
}

/**
 * A terminal at which each line is typed once the command has asked for it, a key at a time. A function in place of a
 * line is what happens while the command waits for that line, and gives the line typed after it, if any.
 */
function terminal(...lines: (string | (() => string | Promise<string>))[]) {
  const rawModes: boolean[] = [];
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode(raw: boolean) { rawModes.push(raw); } });
  const shown: string[] = [];
  const prompt = new PassThrough();
  prompt.on("data", (bytes: Buffer) => {
    shown.push(String(bytes));
    if (!String(bytes).endsWith(": ")) return;
    const line = lines.shift() ?? "";
    if (typeof line === "string") for (const key of line) input.write(key);
    else void Promise.resolve(line()).then((typed) => { if (typed) input.write(typed); });
  });
  return { input, prompt, rawModes, shown };
}

/** Runs the command on a data directory, and keeps the lines of the operational log without their times. */
async function reset(directory: string, options: Partial<CommandOptions> = {}, args: string[] = []) {
  const lines: string[] = [];
  const result = await runCommand([command, ...args], {
    environment: { OPENSKYFRAME_DATA_DIR: directory }, log: operationalLog((line) => lines.push(line.replace(/^\S+ /, ""))),
    passwordCost: recordedPasswordCost, input: standardInput(newPassword + "\n").input, ...options,
  });
  return { ...result, lines };
}

/** Every file under a directory, with its bytes and permissions, to tell whether anything in it changed. */
function filesIn(directory: string) {
  return Object.fromEntries((readdirSync(directory, { recursive: true }) as string[]).sort().map((name) => {
    const stat = statSync(join(directory, name));
    return [name, stat.isDirectory() ? "directory" : `${(stat.mode & 0o777).toString(8)} ${readFileSync(join(directory, name)).toString("base64")}`];
  }));
}

/** Every row of every table of the household database, with the administrator password's hash and salt apart. */
function stored(directory: string) {
  return withDatabase(directory, (database) => {
    const tables = database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all().map(({ name }) => String(name));
    const rows = Object.fromEntries(tables.map((table) => [table, database.prepare(`SELECT * FROM "${table}"`).all().map((row) => ({ ...row }))]));
    const [household] = rows.household;
    const secret = { hash: String(household.administrator_hash), salt: String(household.administrator_salt) };
    rows.household = [{ ...household, administrator_hash: "", administrator_salt: "" }];
    return { secret, rows };
  });
}

/** Puts a hash in place that no password has, so that only a reset lets anyone sign in. */
const forgetPassword = (directory: string) =>
  withDatabase(directory, (database) => database.exec(`UPDATE household SET administrator_hash = '${"0".repeat(128)}'`));

/** The statuses with which a server started on a data directory answers a sign-in with each password. */
async function signIns(t: TestContext, directory: string, ...passwords: string[]) {
  const household = opened(t, directory);
  const statuses = [];
  for (const typed of passwords) statuses.push((await household.post("/sign-in", { password: typed })).status);
  household.close();
  return statuses;
}

const refusedLine = (reason: string) => [`step=${command} outcome=refused reason=${reason}`];

test("after a reset and a start of the server the next sign-in with the new password succeeds and the next one with the old password is refused as wrong", async (t) => {
  const household = await seriesHousehold(t);

  const result = await household.whileStopped(() => reset(household.directory));

  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /^The administrator password was reset\. Start the server[^\n]*$/);
  assert.equal((await household.post("/sign-in", { password: newPassword })).status, 303);
  const refused = await household.post("/sign-in", { password });
  assert.equal(refused.status, 401);
  assert.match(await refused.text(), /The password is incorrect\./);
});

test("after the start a session cookie from before the reset opens no administration page, and a browser that was in a refusal period signs in with the new password at once", async (t) => {
  const household = await seriesHousehold(t);
  const { post, send, admin } = household;
  assert.equal((await send("/admin", admin)).status, 200);
  for (let count = 1; count <= 5; count++) assert.equal((await post("/sign-in", { password: wrongPassword })).status, 401);
  assert.equal((await post("/sign-in", { password })).status, 429);

  assert.equal((await household.whileStopped(() => reset(household.directory))).status, 0);

  for (const page of ["/admin", "/admin/diagnostics"]) assert.equal((await send(page, admin)).headers.get("location"), "/sign-in", page);
  assert.equal((await post("/sign-in", { password: newPassword })).status, 303);
});

test("a reset leaves everything but the password as it was: the calendar, the wall PIN and the backup setup, a paired wall display, and a recognized browser's own count at sign-in", async (t) => {
  const household = await seriesHousehold(t);
  const { post, send, admin, directory } = household;
  const pinForm = (await household.open("/admin", admin)).page.match(/<form method="post" action="\/admin\/wall-pin">[\s\S]*?<\/form>/)?.[0] ?? "";
  const pinFields = [...pinForm.matchAll(/<input[^>]*name="([^"]+)"/g)].map(([, name]) => [name, "4826"]);
  assert.equal((await post("/admin/wall-pin", Object.fromEntries(pinFields), admin)).status, 303);
  const recoveryKey = await setUpBackups({ ...household, close() {}, signIn: async () => admin });
  const recognized = (await post("/sign-in", { password })).headers.getSetCookie().find((set) => set.startsWith(browserCookie))?.split(";")[0] ?? "";
  assert.ok(recognized);
  const month = await household.monthView();

  const [before, after] = await household.whileStopped(async () => {
    const held = stored(directory);
    assert.equal((await reset(directory)).status, 0);
    return [held, stored(directory)];
  });

  assert.deepEqual(after.rows, before.rows);
  assert.notEqual(after.secret.hash, before.secret.hash);
  assert.notEqual(after.secret.salt, before.secret.salt);
  assert.equal(await household.monthView(), month, "the paired wall display's calendar, with no new pairing");
  // The count every other browser shares is in a refusal period: the recognized one is still asked, and has its own.
  for (let count = 1; count <= 5; count++) assert.equal((await post("/sign-in", { password: wrongPassword })).status, 401);
  assert.equal((await post("/sign-in", { password: newPassword })).status, 429);
  const signedIn = await post("/sign-in", { password: newPassword }, recognized);
  assert.equal(signedIn.status, 303);
  const session = signedIn.headers.getSetCookie().find((set) => set.startsWith(sessionCookie))?.split(";")[0] ?? "";
  const administration = await (await send("/admin", session)).text();
  assert.match(administration, /Remove wall PIN/);
  assert.match(administration, /Backups are set up\. Recovery key fingerprint/);
  // Archives open with the same recovery key as before.
  assert.equal((await post("/admin/backups", {}, session)).status, 303);
  const restore = await runCommand(["restore", join(destination(directory), destinationFiles(directory).find((name) => name.endsWith(".age"))!)], {
    input: Readable.from([recoveryKey]), environment: { OPENSKYFRAME_DATA_DIR: privateDataDirectory(t) },
  });
  assert.equal(restore.status, 0, restore.output);
});

test("while a server uses the data directory the command exits 1 before it asks for a password, says to stop the server, and changes nothing", async (t) => {
  const { directory } = await stoppedHousehold(t);
  const running = opened(t, directory);
  const before = stored(directory);
  const typed = standardInput(newPassword + "\n");
  const at = terminal();

  const result = await reset(directory, { input: typed.input });
  const atTerminal = await reset(directory, at);

  for (const { status, output, lines } of [result, atTerminal]) {
    assert.deepEqual([status, output], [1, "A server is using the data directory. Stop it before resetting the administrator password. Nothing was changed."]);
    assert.deepEqual(lines, refusedLine("server-running"));
  }
  assert.equal(typed.read, false);
  assert.deepEqual([at.shown, at.rawModes], [[], []]);
  assert.deepEqual(stored(directory), before);
  running.close();
});

test("while an update is unfinished or under way the command exits 1 before it asks, says how to finish the update, and changes nothing, also with the server running", async (t) => {
  const unfinished = (await stoppedHousehold(t)).directory;
  assert.equal((await prepare(unfinished)).status, 0);
  const underWay = (await stoppedHousehold(t)).directory;
  assert.equal((await runCommand(["update", "--to", "9.8.7"], { environment: { OPENSKYFRAME_DATA_DIR: underWay } })).status, 0);

  for (const [directory, reason, said] of [
    [unfinished, "update-unfinished", "An update is unfinished. End it with complete-update or roll-back-update before resetting the administrator password."],
    [underWay, "update-in-progress", "An update to version 9.8.7 is under way. Finish it first: run the update command again with --to 9.8.7."],
  ]) {
    for (const running of [false, true]) {
      const server = running ? opened(t, directory) : undefined;
      const before = filesIn(directory);
      const typed = standardInput(newPassword + "\n");

      const result = await reset(directory, { input: typed.input });

      assert.deepEqual([result.status, result.output], [1, `${said} Nothing was changed.`]);
      assert.deepEqual(result.lines, refusedLine(reason));
      assert.equal(typed.read, false);
      assert.deepEqual(filesIn(directory), before);
      server?.close();
    }
  }
});

test("with no household database, or one that is not claimed, the command exits 1, says that there is no password to reset, and creates nothing", async (t) => {
  const empty = privateDataDirectory(t);
  const absent = join(empty, "not", "there");
  const unclaimed = privateDataDirectory(t);
  opened(t, unclaimed).close();

  for (const [directory, reason] of [[absent, "no-household"], [empty, "no-household"], [unclaimed, "household-not-claimed"]]) {
    const before = existsSync(directory) ? filesIn(directory) : undefined;
    const typed = standardInput(newPassword + "\n");

    const result = await reset(directory, { input: typed.input });

    assert.equal(result.status, 1, reason);
    assert.match(result.output, /^There is no administrator password to reset: [^\n]* Nothing was changed\.$/);
    assert.deepEqual(result.lines, refusedLine(reason));
    assert.equal(typed.read, false);
    assert.deepEqual(existsSync(directory) ? filesIn(directory) : undefined, before);
  }
  assert.equal(existsSync(join(empty, "not")), false);
});

test("a password of 14 or 257 characters, two entries that differ, an empty entry, no input, Ctrl+C and Ctrl+D each exit 1 and leave the old password in force", async (t) => {
  const { directory } = await stoppedHousehold(t, { backups: false });
  const before = filesIn(directory);
  const cases: [name: string, options: Partial<CommandOptions> & { rawModes?: boolean[] }, reason: string][] = [];
  const both = (name: string, typed: string, reason: string) => cases.push(
    [`${name} on standard input`, { input: standardInput(typed + "\n").input }, reason],
    [`${name} at a terminal`, terminal(typed + "\r", typed + "\r"), reason]);
  both("14 characters", "a".repeat(14), "password-length");
  both("257 characters", "a".repeat(257), "password-length");
  both("an empty entry", "", "no-password");
  cases.push(
    ["two entries that differ", terminal(newPassword + "\r", newPassword + "s\r"), "passwords-differ"],
    ["two entries that differ in a space at the end", terminal(newPassword + "\r", newPassword + " \r"), "passwords-differ"],
    ["an empty second entry", terminal(newPassword + "\r", "\r"), "passwords-differ"],
    ["no input at all", { input: undefined }, "no-password"],
    ["Ctrl+C at the first prompt", terminal("orchard ladder copper\x03"), "no-password"],
    ["Ctrl+C at the second prompt", terminal(newPassword + "\r", newPassword + "\x03"), "no-password"],
    ["Ctrl+D", terminal("\x04"), "no-password"],
  );

  for (const [name, options, reason] of cases) {
    const result = await reset(directory, options);
    assert.equal(result.status, 1, name);
    assert.match(result.output, /^[^\n]+ Nothing was changed\.$/, name);
    assert.deepEqual(result.lines, refusedLine(reason), name);
    if (options.rawModes) assert.deepEqual(options.rawModes, [true, false], `${name}: the terminal shows what is typed again`);
    assert.deepEqual(filesIn(directory), before, name);
  }
  assert.deepEqual(await signIns(t, directory, password), [303]);
});

test("a password of 15 and one of 256 characters are accepted, on standard input and at a terminal", async (t) => {
  const { directory } = await stoppedHousehold(t, { backups: false });
  for (const typed of ["b".repeat(15), "c".repeat(256)]) {
    for (const options of [{ input: standardInput(typed).input }, terminal(typed + "\r", typed + "\r")]) {
      forgetPassword(directory);
      assert.equal((await reset(directory, options)).status, 0);
      assert.deepEqual(await signIns(t, directory, typed), [303]);
    }
  }
});

test("a password with spaces at its ends and characters outside ASCII signs in on the sign-in page exactly as typed, however standard input ends or is cut into pieces", async (t) => {
  const { directory } = await stoppedHousehold(t, { backups: false });
  const typed = "  Größe 日本 🔑 naïve\u00a0 ";
  const inputs: [name: string, options: Partial<CommandOptions>][] = [
    ["a final line break", { input: standardInput(typed + "\n").input }],
    ["no final line break", { input: standardInput(typed).input }],
    ["a line break as Windows writes it", { input: standardInput(typed + "\r\n").input }],
    ["a second line", { input: standardInput(typed + "\nnot part of it\n").input }],
    ["one byte at a time", { input: standardInput(...Array.from(Buffer.from(typed), (byte) => Buffer.of(byte))).input }],
    ["at a terminal", terminal(typed + "\r", typed + "\r")],
    ["at a terminal, with slips taken back", terminal(typed.replace("🔑", "🔑é🔑\x7f\x7f") + "\r", "x\x7f\x7f" + typed + "\r")],
  ];
  for (const [name, options] of inputs) {
    forgetPassword(directory);
    const result = await reset(directory, options);
    assert.equal(result.status, 0, `${name}: ${result.output}`);
    // The sign-in page's form sends what was typed there.
    assert.deepEqual(await signIns(t, directory, typed, typed.trim()), [303, 401], name);
  }
});

test("two entries that reach the terminal at once are read as the two entries", async (t) => {
  const { directory } = await stoppedHousehold(t, { backups: false });
  const at = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
  at.write(`${newPassword}\r${newPassword}\r`);

  const result = await reset(directory, { input: at, prompt: new PassThrough().resume() });

  assert.equal(result.status, 0, result.output);
  assert.deepEqual(await signIns(t, directory, newPassword), [303]);
});

test("what makes the first entry no password is said after the second, so that a second entry pasted with the first is neither shown nor left to the shell", async (t) => {
  const { directory } = await stoppedHousehold(t, { backups: false });
  for (const [typed, reason] of [["a".repeat(14), "password-length"], ["", "no-password"], [newPassword + "\x1b[D", "password-not-characters"]]) {
    const at = terminal(typed + "\r", typed + "\r");

    assert.deepEqual((await reset(directory, at)).lines, refusedLine(reason));

    assert.equal(at.shown.filter((text) => text.endsWith(": ")).length, 2, reason);
  }
});

test("while the command waits for the password it does not hold the data directory, and looks at everything again before it stores one", async (t) => {
  const others: [what: string, during: (directory: string) => Promise<() => void>, reason: string][] = [
    ["a server started", async (directory) => opened(t, directory).close, "server-running"],
    ["an update was prepared", async (directory) => {
      assert.equal((await prepare(directory)).status, 0);
      return () => {};
    }, "update-unfinished"],
  ];
  for (const [what, during, reason] of others) {
    for (const entry of [1, 2]) {
      const { directory } = await stoppedHousehold(t);
      let before, end = () => {};
      const happens = async () => {
        end = await during(directory);
        before = stored(directory);
        return newPassword + "\r";
      };

      const result = await reset(directory, entry === 1 ? terminal(happens, newPassword + "\r") : terminal(newPassword + "\r", happens));

      assert.deepEqual([result.status, result.lines], [1, refusedLine(reason)], `${what} at entry ${entry}`);
      assert.deepEqual(stored(directory), before);
      end();
    }
  }

  // Another reset, such as one after a terminal was closed at the prompt of this one, is not kept out either.
  const { directory } = await stoppedHousehold(t, { backups: false });
  const second = terminal(async () => {
    assert.equal((await reset(directory, { input: standardInput("harbour kettle violin moss").input })).status, 0);
    return newPassword + "\r";
  }, newPassword + "\r");
  assert.equal((await reset(directory, second)).status, 0);
  assert.deepEqual(await signIns(t, directory, newPassword), [303]);
});

test("a prompt left alone for 15 minutes, at either entry, and standard input that never ends, give up with the terminal as it was and nothing changed", async (t) => {
  const { directory } = await stoppedHousehold(t, { backups: false });
  const before = filesIn(directory);
  const never = new Readable({ read() {} });
  for (const [name, options, prompts] of [
    ["the first entry", terminal(), 1], ["the second entry", terminal(newPassword + "\r"), 2], ["standard input", { input: never }, 0],
  ] as [string, Partial<CommandOptions> & Partial<ReturnType<typeof terminal>>, number][]) {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let ended = false;
    const running = reset(directory, options).finally(() => { ended = true; });
    const settle = async () => { for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve)); };
    for (let turn = 0; turn < 100 && (options.shown?.filter((text) => text.endsWith(": ")).length ?? 0) < prompts; turn++) await settle();
    await settle();

    t.mock.timers.tick(15 * 60_000 - 1);
    await settle();
    assert.equal(ended, false, name);
    t.mock.timers.tick(1);
    const result = await running;
    t.mock.timers.reset();

    assert.deepEqual([result.status, result.output], [1, "No new password was given within 15 minutes. Run the command again. Nothing was changed."], name);
    assert.deepEqual(result.lines, refusedLine("prompt-timed-out"));
    if (options.rawModes) assert.deepEqual(options.rawModes, [true, false], name);
    assert.deepEqual(filesIn(directory), before);
  }
});

test("standard input that has ended already, and a terminal closed between the two entries, give no password", { timeout: 20_000 }, async (t) => {
  const { directory } = await stoppedHousehold(t, { backups: false });
  // One that is closed once it has ended, as most are, and one that is only ended.
  for (const autoDestroy of [true, false]) {
    const ended = Readable.from([], { autoDestroy }).resume();
    await once(ended, "end");
    assert.deepEqual((await reset(directory, { input: ended })).lines, refusedLine("no-password"));
  }

  const at = terminal(newPassword + "\r");
  at.prompt.on("data", (bytes: Buffer) => { if (String(bytes) === "\n") at.input.destroy(); });
  assert.equal((await reset(directory, at)).status, 1);
  assert.deepEqual(await signIns(t, directory, password), [303]);
});

test("an account that may not look into the data directory is told to use the server's, and never that there is no household", { skip: process.getuid?.() === 0 && "root may look everywhere" }, async (t) => {
  const { directory } = await stoppedHousehold(t, { backups: false });
  chmodSync(directory, 0o000);
  const result = await reset(directory).finally(() => chmodSync(directory, 0o700));

  assert.deepEqual([result.status, result.output],
    [1, "The household database could not be opened (EACCES). Run the command as the account the server runs as. Nothing was changed."]);
  assert.deepEqual(result.lines, refusedLine("household-database-not-opened"));
});

test("what cannot be typed on the sign-in page is refused: an arrow key pressed at the prompt, and bytes that are no text", async (t) => {
  const { directory } = await stoppedHousehold(t, { backups: false });
  const before = filesIn(directory);
  const arrow = newPassword + "\x1b[D";
  for (const options of [terminal(arrow + "\r", arrow + "\r"), { input: standardInput(Buffer.from("caf\u00e9 orchard ladder\n", "latin1")).input }]) {
    const result = await reset(directory, options);
    assert.equal(result.status, 1);
    assert.deepEqual(result.lines, refusedLine("password-not-characters"));
    assert.deepEqual(filesIn(directory), before);
  }
});

test("any argument after the command's name is refused with status 2 before anything is read, and the answer does not repeat it", async (t) => {
  const { directory } = await stoppedHousehold(t, { backups: false });
  const before = filesIn(directory);
  for (const args of [[newPassword], ["--password", newPassword], [`--password=${newPassword}`], [""], ["--help"]]) {
    const typed = standardInput(newPassword + "\n");

    const result = await reset(directory, { input: typed.input }, args);

    assert.equal(result.status, 2);
    assert.match(result.output, /^[^\n]*argument[^\n]*at the prompt or on standard input\.[^\n]*$/);
    for (const argument of args.filter(Boolean)) assert.ok(!(result.output + result.lines.join()).includes(argument), argument);
    assert.deepEqual(result.lines, refusedLine("argument-given"));
    assert.equal(typed.read, false);
    assert.deepEqual(filesIn(directory), before);
  }
});

test("neither the password nor its hash or salt appears in the output, at the prompt or in the operational log, which has one line for a reset", async (t) => {
  const { directory } = await stoppedHousehold(t, { backups: false });
  const at = terminal(newPassword + "\r", newPassword + "\r");
  const differing = terminal(newPassword + "\r", wrongPassword + "\r");

  const refused = await reset(directory, differing);
  const done = await reset(directory, at);

  assert.deepEqual(done.lines, [`step=${command} outcome=reset`]);
  assert.deepEqual(refused.lines, refusedLine("passwords-differ"));
  assert.equal(at.shown.join(""), "New administrator password, 15 to 256 characters, not shown as you type: \nNew administrator password again: \n");
  const { secret } = stored(directory);
  const told = [refused.output, done.output, ...refused.lines, ...done.lines, ...at.shown, ...differing.shown].join("\n");
  for (const kept of [secret.hash, secret.salt, "orchard", "harbour"]) assert.ok(!told.includes(kept), kept);
  for (const name of Object.keys(filesIn(directory))) assert.ok(!readFileSync(join(directory, name)).includes(newPassword), name);
});

test("after a restore of an archive whose password is forgotten, a reset lets the administrator sign in to the restored household, before the server has ever started on it", async (t) => {
  const { directory, recoveryKey } = await stoppedHousehold(t);
  const backedUp = await runCommand(["back-up-now"], { environment: { OPENSKYFRAME_DATA_DIR: directory } });
  assert.equal(backedUp.status, 0, backedUp.output);
  const fresh = join(privateDataDirectory(t), "household");
  const restored = await runCommand(["restore", join(destination(directory), destinationFiles(directory).find((name) => name.endsWith(".age"))!)], {
    input: Readable.from([recoveryKey!]), environment: { OPENSKYFRAME_DATA_DIR: fresh },
  });
  assert.equal(restored.status, 0, restored.output);

  const result = await reset(fresh);

  assert.equal(result.status, 0, result.output);
  assert.deepEqual(await signIns(t, fresh, newPassword, password), [303, 401]);
});

test("a household database that cannot be opened, or that a newer version wrote, is refused before a password is asked for", async (t) => {
  const damaged = privateDataDirectory(t);
  writeFileSync(databaseFile(damaged), Buffer.alloc(8192, 7), { mode: 0o600 });
  const newer = (await stoppedHousehold(t, { backups: false })).directory;
  withDatabase(newer, (database) => database.exec("PRAGMA user_version = 999"));
  for (const directory of [damaged, newer]) {
    const typed = standardInput(newPassword + "\n");
    const result = await reset(directory, { input: typed.input });
    assert.equal(result.status, 1);
    assert.match(result.output, /^The household database could not be opened[^\n]* Nothing was changed\.$/);
    assert.deepEqual(result.lines, refusedLine("household-database-not-opened"));
    assert.equal(typed.read, false);
  }
});

test("a new password that the household database fails to store, or stores nothing of, is never called reset, and the old one stays in force", async (t) => {
  for (const failure of ["ABORT, 'secret'", "IGNORE"]) {
    const { directory } = await stoppedHousehold(t, { backups: false });
    withDatabase(directory, (database) => database.exec(`CREATE TRIGGER failing BEFORE UPDATE ON household BEGIN SELECT RAISE(${failure}); END`));

    const result = await reset(directory);

    assert.equal(result.status, 1, failure);
    assert.equal(result.output, "The new administrator password could not be stored. The old one stays in force.");
    assert.deepEqual(result.lines, refusedLine("not-stored"));
    assert.deepEqual(await signIns(t, directory, password), [303]);
  }
});

test("a reset given up at the prompt does not migrate the household database of an earlier version", async (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-1"));
  const version = () => withDatabase(directory, (database) => Number(database.prepare("PRAGMA user_version").get()?.user_version));

  assert.equal((await reset(directory, terminal("\x03"))).status, 1);
  assert.equal(version(), 1);
  assert.equal((await reset(directory)).status, 0);
  assert.deepEqual(await signIns(t, directory, newPassword), [303]);
});

test("the sign-in page says when it is opened that a forgotten password is reset on the server, and names the command", async (t) => {
  const { send, post } = await seriesHousehold(t);
  for (const reply of [await send("/sign-in"), await post("/sign-in", { password: wrongPassword })]) {
    assert.match(await reply.text(), /<p[^>]*>Forgotten the password\? It is reset on the server, with the reset-administrator-password command\.<\/p>/);
  }
});

// Run as a program, the command refuses a Node outside the supported range, as in CI's job on the current release line.
const unsupported = nodeVersionRefusal(process.versions.node);
const program = fileURLToPath(new URL("../src/command.ts", import.meta.url));

test("run as a program with the password on standard input it stores one that the server checks at its own cost, and leaves no other file behind", { skip: unsupported }, async (t) => {
  const { directory } = await stoppedHousehold(t, { backups: false });
  const before = Object.keys(filesIn(directory));

  const ran = spawnSync(process.execPath, [program, command], {
    env: { PATH: process.env.PATH, OPENSKYFRAME_DATA_DIR: directory }, input: ` ${newPassword} \n`, encoding: "utf8", timeout: 30_000,
  });

  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /^\S+ step=reset-administrator-password outcome=reset\nThe administrator password was reset\. [^\n]*\n$/);
  // Node 22 warns there that its SQLite module is experimental; that notice is Node's, not ours.
  const errors = ran.stderr.split("\n").filter((line) => line !== "" && !/^\(node:\d+\) ExperimentalWarning: |^\(Use `node --trace-warnings /.test(line));
  assert.deepEqual(errors, []);
  assert.deepEqual(Object.keys(filesIn(directory)), before);
  const server = opened(t, directory, { passwordCost: undefined });
  assert.equal((await server.post("/sign-in", { password: ` ${newPassword} ` })).status, 303);
});

interface RealTerminal {
  type(keys: string): void;
  shows(text: string): Promise<void>;
  /** The process of the command run at the terminal. */
  process(): number;
}

/**
 * Runs the command as a program at a terminal of its own, does what `act` does there, and asks the terminal for its
 * settings once the command has ended: all it showed, the command's status, and whether it shows what is typed.
 */
async function atRealTerminal(t: TestContext, directory: string, act: (at: RealTerminal) => Promise<void>) {
  const script = join(privateDataDirectory(t), "session.sh");
  // The shell that becomes the command says its process id first, and the shell around it outlives the command.
  writeFileSync(script, `sh -c 'echo "process=$$."; exec "$0" "$@"' '${process.execPath}' '${program}' ${command}\necho "status=$?."\nstty -a\necho "ended."\n`);
  const ran = spawn("script", ["-q", "-f", "-c", `sh '${script}'`, "/dev/null"], {
    env: { PATH: process.env.PATH, OPENSKYFRAME_DATA_DIR: directory, TERM: "dumb" }, stdio: ["pipe", "pipe", "inherit"],
  });
  t.after(() => ran.kill("SIGKILL"));
  let shown = "";
  ran.stdout.setEncoding("utf8").on("data", (text: string) => { shown += text; });
  const shows = async (text: string) => {
    for (const deadline = Date.now() + 30_000; !shown.includes(text);) {
      assert.ok(Date.now() < deadline, `The terminal did not show "${text}": ${shown}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  await act({ type(keys) { ran.stdin.write(keys); }, shows, process: () => Number(/process=(\d+)\./.exec(shown)?.[1]) });
  await shows("ended.");
  ran.stdin.end();
  return { shown, status: Number(/status=(\d+)\./.exec(shown)?.[1]), echoes: /\secho\s/.test(shown) && /\sicanon\s/.test(shown) };
}

const noTerminal = process.env.GITHUB_ACTIONS !== "true" && spawnSync("script", ["--version"]).status !== 0 && "no script program on the PATH";

test("at a real terminal nothing typed is shown, and the terminal shows what is typed again after a reset, after Ctrl+C and after the command is ended from outside", { skip: unsupported || noTerminal }, async (t) => {
  const { directory } = await stoppedHousehold(t, { backups: false });

  const interrupted = await atRealTerminal(t, directory, async ({ type, shows }) => {
    await shows("as you type: ");
    type("orchard ladder\x03");
  });
  assert.deepEqual([interrupted.status, interrupted.echoes], [1, true], interrupted.shown);

  // A signal ends the command itself, which does not leave that to the signal: as the first process of a container it
  // would not be ended by one. Nothing is typed: keys that came after its end would rightly be shown.
  for (const signal of ["SIGTERM", "SIGHUP", "SIGQUIT", "SIGINT"] as const) {
    const ended = await atRealTerminal(t, directory, async (at) => {
      await at.shows("as you type: ");
      process.kill(at.process(), signal);
    });
    assert.deepEqual([ended.status, ended.echoes], [1, true], ended.shown);
    assert.match(ended.shown, /reason=no-password/, signal);
  }
  assert.deepEqual(await signIns(t, directory, password), [303]);

  const done = await atRealTerminal(t, directory, async ({ type, shows }) => {
    await shows("as you type: ");
    type(newPassword + "\r");
    await shows("again: ");
    type(newPassword + "\r");
  });
  assert.deepEqual([done.status, done.echoes], [0, true], done.shown);

  for (const { shown } of [interrupted, done]) assert.ok(!shown.includes("orchard"), shown);
  const server = opened(t, directory, { passwordCost: undefined });
  assert.equal((await server.post("/sign-in", { password: newPassword })).status, 303);
});

// The packaged client's launcher and setup screen, run as functions: the launcher with its arguments, the environment
// that names the client's directories, and a stand-in for Firefox that records what it was asked to open; the setup
// screen through its own loopback address, against a server of this machine whose certificate comes from a private
// authority. The setup screen as Firefox shows it is tested in test/browser/packaged-client/.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { pinnedNodeVersion } from "../packaging/server-package.ts";
import { applicationVersion } from "../src/application-version.ts";
import { clientDirectories, readClientConfiguration, savedIdleMinutes, setupRequestFile } from "../src/client/client-configuration.ts";
import { clientProfilePreferences } from "../src/client/client-profile.ts";
import { readClientArguments, runClient, startFirefox } from "../src/client/launcher.ts";
import { failedAddressTestOutcome, serverOrigin, testServerAddress } from "../src/client/server-address-test.ts";
import { setupScreenFields } from "../src/client/setup-screen.ts";
import { startAdministrationServer } from "../src/server.ts";
import { testCertificates } from "./test-certificates.ts";

// The package runs the launcher on the pinned Node it ships, so the launcher is driven with that version whichever Node
// runs the tests: the newest Node, which the launcher refuses, would otherwise end every launch before Firefox.
const packagedNodeVersion = pinnedNodeVersion();

const scratch = mkdtempSync(join(tmpdir(), "openskyframe-packaged-client-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
let made = 0;

/** A port of this machine that nothing listens on. */
async function freePort() {
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const { port } = listener.address() as { port: number };
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  return port;
}

/** A running server with its own private certificate authority, which nothing here trusts until given it. */
async function householdServer(t: TestContext) {
  const directory = join(scratch, `server-${made += 1}`);
  mkdirSync(directory);
  const certificates = testCertificates(directory);
  const server = await startAdministrationServer({ directory: join(directory, "data"), host: "127.0.0.1", port: 0, ...certificates });
  t.after(() => server.close());
  return { origin: server.origin, caPath: certificates.caPath };
}

/** A server at 127.0.0.1 that answers a health check, with a certificate from its own authority for another address. */
async function serverForAnotherAddress(t: TestContext) {
  const directory = join(scratch, `elsewhere-${made += 1}`);
  mkdirSync(directory);
  const certificates = testCertificates(directory, "127.0.0.2");
  const server = createHttpsServer({ cert: readFileSync(certificates.certPath), key: readFileSync(certificates.keyPath) }, (_, response) => {
    response.end(JSON.stringify({ version: applicationVersion }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { origin: `https://127.0.0.1:${(server.address() as { port: number }).port}`, caPath: certificates.caPath };
}

/**
 * The client of one household member's account: its environment, and a stand-in Firefox. While the stand-in runs,
 * `whileOpen` is given the page the launcher asked it to open; it then exits with status 0.
 */
function clientAccount() {
  const home = join(scratch, `home-${made += 1}`);
  mkdirSync(home);
  const environment: Record<string, string> = { HOME: home, OPENSKYFRAME_CLIENT_PORT: "0" };
  const certificateTool: string[][] = [];
  const opened: string[][] = [];
  return {
    environment, directories: clientDirectories(environment), certificateTool, opened,
    launch(args: string[], whileOpen: (page: string) => Promise<void> = async () => undefined) {
      const reported: string[] = [];
      return runClient(args, {
        environment, nodeVersion: packagedNodeVersion, report: (line) => reported.push(line),
        certificateTool: async (toolArgs) => { certificateTool.push(toolArgs); },
        firefox: async (firefoxArgs) => {
          opened.push(firefoxArgs);
          await whileOpen(firefoxArgs.at(-1) as string);
          return 0;
        },
      }).then((status) => ({ status, reported }));
    },
  };
}

/**
 * The wall page of a saved server, with that server's address handed over in the fragment, so that its connect page
 * connects without the address being entered again (#305).
 */
function handedOver(origin: string) {
  return `${origin}/wall#connect=${encodeURIComponent(origin)}&client=packaged`;
}

/** Where the client's start page sends Firefox. */
async function wallPageOpened(start: string) {
  const reply = await fetch(start, { redirect: "manual" });
  assert.equal(reply.status, 303);
  return reply.headers.get("location");
}

/** Sends the client's page server a request with a path that fetch would refuse to send, and gives the answer's status line. */
async function rawStatusLine(port: string, method: string, path: string, host: string) {
  const socket = connect(Number(port), "127.0.0.1");
  socket.setTimeout(5000, () => socket.destroy(new Error(`no answer to ${method} ${path}`)));
  socket.write(`${method} ${path} HTTP/1.1\r\nHost: ${host}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
  let reply = "";
  for await (const chunk of socket) reply += String(chunk);
  return reply.split("\r\n")[0];
}

/** Submits the setup screen's form, as Firefox sends it from the screen itself. */
async function submitSetup(screen: string, address: string, certificateAuthority?: string, idleMinutes?: string) {
  const form = new FormData();
  form.set(setupScreenFields.serverAddress, address);
  if (idleMinutes !== undefined) form.set(setupScreenFields.idleMinutes, idleMinutes);
  form.set(setupScreenFields.certificateAuthority, certificateAuthority
    ? new File([readFileSync(certificateAuthority)], "ca.pem", { type: "application/x-x509-ca-cert" })
    : new File([], "", { type: "application/octet-stream" }));
  const reply = await fetch(screen, { method: "POST", body: form, headers: { origin: new URL(screen).origin } });
  return { status: reply.status, page: await reply.text() };
}

test("an HTTPS address is taken as the server's origin, and any other address is refused", () => {
  assert.equal(serverOrigin(" https://192.168.1.20:8443/wall "), "https://192.168.1.20:8443");
  assert.equal(serverOrigin("http://192.168.1.20:8443"), undefined);
  assert.equal(serverOrigin("192.168.1.20"), undefined);
});

test("testing an address tells a server that cannot be reached apart from one whose certificate cannot be verified", async (t) => {
  const { origin, caPath } = await householdServer(t);
  const authority = new X509Certificate(readFileSync(caPath));
  assert.equal(await testServerAddress(`https://127.0.0.1:${await freePort()}`, authority), "unreachable");
  assert.equal(await testServerAddress(origin), "unverifiable");
  assert.equal(await testServerAddress(origin, authority), "accepted");
});

test("testing an address tells a certificate issued for another address, and one expired or not yet valid, apart from one whose issuer is not trusted, for which the certificate authority file is asked", async (t) => {
  const { origin, caPath } = await serverForAnotherAddress(t);
  const authority = new X509Certificate(readFileSync(caPath));
  assert.equal(await testServerAddress(origin, authority), "certificate-for-another-address");
  assert.equal(await testServerAddress(origin), "unverifiable");

  assert.equal(failedAddressTestOutcome("ERR_TLS_CERT_ALTNAME_INVALID"), "certificate-for-another-address");
  assert.equal(failedAddressTestOutcome("CERT_HAS_EXPIRED"), "certificate-not-valid-now");
  assert.equal(failedAddressTestOutcome("CERT_NOT_YET_VALID"), "certificate-not-valid-now");
  for (const code of ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"]) {
    assert.equal(failedAddressTestOutcome(code), "unverifiable", code);
  }
  assert.equal(failedAddressTestOutcome("ECONNREFUSED"), "unreachable");
});

test("the setup screen says that a certificate was issued for another address without asking for the certificate authority file, and saves nothing", async (t) => {
  const { origin, caPath } = await serverForAnotherAddress(t);
  const client = clientAccount();
  await client.launch([], async (start) => {
    const refused = await submitSetup(new URL("/setup", start).href, origin, caPath);
    assert.equal(refused.status, 400);
    assert.match(refused.page, new RegExp(`role="alert" id="page-error">The server at ${origin} answered, but its certificate was issued for another address\\.`));
    assert.doesNotMatch(refused.page, /name="certificateAuthority" type="file"[^>]* required/);
  });
  assert.equal(existsSync(join(client.directories.configuration, "client.json")), false);
});

test("the first launch opens the setup screen full-screen in the client's own profile, which is created with password saving off", async () => {
  const client = clientAccount();
  const { status, reported } = await client.launch(["--headless"]);
  assert.equal(status, 0);
  const [args] = client.opened;
  assert.deepEqual(args?.slice(0, 4), ["--kiosk", "--profile", client.directories.profile, "--headless"]);
  assert.match(args?.[4] ?? "", /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.deepEqual(reported, [`OpenSkyframe client ${applicationVersion}: opening the setup screen at ${new URL(args?.[4] ?? "").origin}.`]);
  assert.deepEqual(client.certificateTool, [["-N", "--empty-password", "-d", `sql:${client.directories.profile}`]]);
  const preferences = readFileSync(join(client.directories.profile, "user.js"), "utf8");
  assert.match(preferences, /^user_pref\("signon\.rememberSignons", false\);$/m);
  assert.equal(clientProfilePreferences["security.certerror.hideAddException"], true);
});

test("in the kiosk session, the client's Firefox keeps its --kiosk lockdown inside its window rather than asking the compositor for full screen, which would hide the on-screen keyboard; elsewhere it asks for full screen", async () => {
  const client = clientAccount();
  const preference = () => readFileSync(join(client.directories.profile, "user.js"), "utf8").match(/^user_pref\("full-screen-api\.ignore-widgets", (\w+)\);$/m)?.[1];
  await client.launch(["--headless"]);
  assert.equal(preference(), "false");
  client.environment.OPENSKYFRAME_CLIENT_KIOSK_SESSION = "1";
  await client.launch(["--headless"]);
  assert.equal(preference(), "true");
  assert.deepEqual(client.opened.at(-1)?.slice(0, 1), ["--kiosk"]);
  // Firefox keeps in its own preferences what user.js set, so a profile used in the kiosk session is set back.
  delete client.environment.OPENSKYFRAME_CLIENT_KIOSK_SESSION;
  await client.launch(["--headless"]);
  assert.equal(preference(), "false");
});

test("the client's Firefox lets a page reach the client's own page server without asking the person at the screen, and leaves its check of every other local address on", async () => {
  const client = clientAccount();
  await client.launch(["--headless"]);
  const local = readFileSync(join(client.directories.profile, "user.js"), "utf8").split("\n").filter((line) => line.includes("network.lna"));
  assert.deepEqual(local, ['user_pref("network.lna.skip-domains", "127.0.0.1");']);
});

test("the client's Firefox does not check whether a page suits its Reader View, in a profile from before the client turned that check off too", async () => {
  const client = clientAccount();
  const checks = () => readFileSync(join(client.directories.profile, "user.js"), "utf8").split("\n").filter((line) => line.includes("reader."));
  await client.launch(["--headless"]);
  assert.deepEqual(checks(), ['user_pref("reader.parse-on-load.enabled", false);']);
  // An installation whose client was upgraded: the profile is there, with the preferences an earlier client wrote.
  writeFileSync(join(client.directories.profile, "user.js"), 'user_pref("signon.rememberSignons", false);\n');
  await client.launch(["--headless"]);
  assert.deepEqual(checks(), ['user_pref("reader.parse-on-load.enabled", false);']);
});

test("the setup screen saves nothing for an address that cannot be reached, nor for one whose certificate cannot be verified", async (t) => {
  const { origin } = await householdServer(t);
  const client = clientAccount();
  const unreachable = `https://127.0.0.1:${await freePort()}`;
  await client.launch([], async (start) => {
    const screen = new URL("/setup", start).href;
    const notReached = await submitSetup(screen, unreachable);
    assert.equal(notReached.status, 400);
    assert.match(notReached.page, new RegExp(`role="alert" id="page-error">The server at ${unreachable} could not be reached\\.`));
    const notVerified = await submitSetup(screen, origin);
    assert.match(notVerified.page, /its certificate could not be verified\. Choose the household's certificate authority file/);
    assert.match(notVerified.page, /name="certificateAuthority" type="file"[^>]* required/);
  });
  assert.equal(existsSync(client.directories.configuration), false);
  assert.equal(client.certificateTool.some((args) => args[0] === "-A"), false);
});

test("the setup screen refuses a file that is not a certificate authority's certificate", async (t) => {
  const { origin, caPath } = await householdServer(t);
  const client = clientAccount();
  await client.launch([], async (start) => {
    const refused = await submitSetup(new URL("/setup", start).href, origin, join(caPath, "..", "server.pem"));
    assert.equal(refused.status, 400);
    assert.match(refused.page, /That file is not a certificate authority's certificate\./);
  });
  assert.equal(existsSync(client.directories.configuration), false);
});

test("the setup screen answers only its own address, and takes a change only from its own page", async () => {
  const client = clientAccount();
  await client.launch([], async (screen) => {
    const { port } = new URL(screen);
    assert.equal((await fetch(`http://localhost:${port}/`)).status, 403);
    const form = new FormData();
    form.set(setupScreenFields.serverAddress, "https://192.168.1.20:8443");
    assert.equal((await fetch(new URL("/setup", screen), { method: "POST", body: form, headers: { origin: "https://elsewhere.example" } })).status, 403);
  });
});

test("a request with a path that cannot be read is answered with 400, whatever its method and Host, and the client keeps running", async () => {
  const client = clientAccount();
  await client.launch([], async (screen) => {
    const { host, port } = new URL(screen);
    for (const method of ["GET", "POST"]) {
      for (const named of [host, "elsewhere.example"]) {
        assert.equal(await rawStatusLine(port, method, "//[", named), "HTTP/1.1 400 Bad Request", `${method} with Host ${named}`);
        assert.equal((await fetch(new URL("/setup", screen))).status, 200, `after ${method} with Host ${named}`);
      }
    }
  });
});

test("an address saved on the setup screen is opened on later launches, and the setup screen, opened again with --setup, changes it for the next launch", async (t) => {
  const first = await householdServer(t);
  const second = await householdServer(t);
  const client = clientAccount();
  await client.launch([], async (start) => {
    const saved = await submitSetup(new URL("/setup", start).href, first.origin, first.caPath);
    assert.equal(saved.status, 200);
    assert.match(saved.page, new RegExp(`<meta http-equiv="refresh" content="0; url=${handedOver(first.origin).replace("&", "&amp;")}">`));
  });
  const savedAuthority = join(client.directories.configuration, "certificate-authority.pem");
  assert.ok(client.certificateTool.some((args) => args[0] === "-A" && args.at(-1) === savedAuthority));

  // Later launches open the client's start page, which sends Firefox on to the saved server's wall page.
  const later = await client.launch([], async (start) => assert.equal(await wallPageOpened(start), handedOver(first.origin)));
  assert.equal(later.status, 0);
  assert.deepEqual(later.reported, [`OpenSkyframe client ${applicationVersion}: opening the wall display at ${first.origin}.`]);

  await client.launch(["--setup"], async (screen) => {
    assert.equal(new URL(screen).pathname, "/setup");
    assert.match(await (await fetch(screen)).text(), new RegExp(`name="serverAddress" type="url" required value="${first.origin}"`));
    assert.equal((await submitSetup(screen, second.origin, second.caPath)).status, 200);
  });
  await client.launch([], async (start) => assert.equal(await wallPageOpened(start), handedOver(second.origin)));
});

test("the setup screen offers a way back to the wall display at the saved address that changes nothing, and none before an address is saved", async (t) => {
  const { origin, caPath } = await householdServer(t);
  const client = clientAccount();
  const back = /<p class="actions"><a href="\/">Back to the wall display<\/a><\/p>/;
  await client.launch([], async (start) => {
    assert.doesNotMatch(await (await fetch(new URL("/setup", start))).text(), back);
    assert.equal((await submitSetup(new URL("/setup", start).href, origin, caPath, "25")).status, 200);
  });
  const file = join(client.directories.configuration, "client.json");
  const saved = readFileSync(file, "utf8");

  await client.launch(["--setup"], async (screen) => {
    assert.match(await (await fetch(screen)).text(), back);
    // A refused change offers it too.
    assert.match((await submitSetup(screen, "https://192.0.2.1:8443", undefined, "-1")).page, back);
    assert.equal(await wallPageOpened(new URL("/", screen).href), handedOver(origin));
  });
  assert.equal(readFileSync(file, "utf8"), saved);
});

test("a setup request left in the client's configuration opens the setup screen at the next launch only, and an address changed there is the one the launches after it open", async (t) => {
  const first = await householdServer(t);
  const second = await householdServer(t);
  const client = clientAccount();
  await client.launch([], async (start) => assert.equal((await submitSetup(new URL("/setup", start).href, first.origin, first.caPath)).status, 200));
  const request = join(client.directories.configuration, setupRequestFile);

  // Left without saving, the setup screen opened by the request is not opened again.
  writeFileSync(request, "");
  await client.launch([], async (screen) => assert.equal(new URL(screen).pathname, "/setup"));
  assert.equal(existsSync(request), false);
  await client.launch([], async (start) => assert.equal(await wallPageOpened(start), handedOver(first.origin)));

  // Saved there, a changed address hands over to its own wall page, and later launches open it.
  writeFileSync(request, "");
  const reopened = await client.launch([], async (screen) => {
    assert.equal(new URL(screen).pathname, "/setup");
    const saved = await submitSetup(screen, second.origin, second.caPath);
    assert.equal(saved.status, 200);
    assert.match(saved.page, new RegExp(`<meta http-equiv="refresh" content="0; url=${handedOver(second.origin).replace("&", "&amp;")}">`));
  });
  assert.equal(reopened.status, 0);
  assert.match(reopened.reported[0] ?? "", /opening the setup screen/);
  const later = await client.launch([], async (start) => assert.equal(await wallPageOpened(start), handedOver(second.origin)));
  assert.deepEqual(later.reported, [`OpenSkyframe client ${applicationVersion}: opening the wall display at ${second.origin}.`]);
});

test("a setup request is kept by a launch that finds the client running already, for the launch that opens Firefox", async () => {
  const client = clientAccount();
  mkdirSync(client.directories.configuration, { recursive: true });
  const request = join(client.directories.configuration, setupRequestFile);
  writeFileSync(request, "");
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const { port } = listener.address() as { port: number };
  try {
    const status = await runClient([], {
      environment: { ...client.environment, OPENSKYFRAME_CLIENT_PORT: String(port) }, nodeVersion: packagedNodeVersion, report: () => undefined,
      certificateTool: async () => undefined, firefox: async () => assert.fail("no Firefox is started"),
    });
    assert.equal(status, 1);
  } finally {
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  }
  assert.equal(existsSync(request), true);
  await client.launch([], async (screen) => assert.equal(new URL(screen).pathname, "/setup"));
  assert.equal(existsSync(request), false);
});

test("the setup screen offers to blank the display after 360 idle minutes (6 hours), saves another idle time with the address, takes 0 for never, and refuses one that is not a whole number of minutes up to a day", async (t) => {
  const { origin, caPath } = await householdServer(t);
  const client = clientAccount();
  const idleField = (page: string) => /<input name="idleMinutes" type="number"[^>]*value="(\d+)"/.exec(page)?.[1];
  await client.launch([], async (start) => {
    const screen = new URL("/setup", start).href;
    assert.equal(idleField(await (await fetch(screen)).text()), "360");
    assert.equal((await submitSetup(screen, origin, caPath)).status, 200);
    assert.equal(readClientConfiguration(client.directories.configuration)?.idleMinutes, 360);

    assert.equal((await submitSetup(screen, origin, undefined, "1")).status, 200);
    assert.deepEqual(readClientConfiguration(client.directories.configuration), { serverAddress: origin, idleMinutes: 1 });
    assert.equal(idleField(await (await fetch(screen)).text()), "1");

    for (const refused of ["-1", "2.5", "ten", "1441", ""]) {
      const reply = await submitSetup(screen, origin, undefined, refused);
      assert.equal(reply.status, 400, `idle time "${refused}"`);
      assert.match(reply.page, /role="alert" id="page-error">Enter the idle time as a whole number of minutes from 0 to 1440\./, `idle time "${refused}"`);
      assert.equal(readClientConfiguration(client.directories.configuration)?.idleMinutes, 1, `idle time "${refused}"`);
    }

    assert.equal((await submitSetup(screen, origin, undefined, "0")).status, 200);
    assert.equal(readClientConfiguration(client.directories.configuration)?.idleMinutes, 0);
    assert.equal(idleField(await (await fetch(screen)).text()), "0");
  });
});

test("a display that saved 10 idle minutes, the default before it was 360, is offered 10 on the setup screen and keeps 10 when the address is saved again", async (t) => {
  const { origin, caPath } = await householdServer(t);
  const client = clientAccount();
  mkdirSync(client.directories.configuration, { recursive: true });
  writeFileSync(join(client.directories.configuration, "client.json"), JSON.stringify({ serverAddress: origin, idleMinutes: 10 }));
  assert.equal(readClientConfiguration(client.directories.configuration)?.idleMinutes, 10);
  assert.equal(savedIdleMinutes(client.directories.configuration), 10);
  await client.launch(["--setup"], async (start) => {
    const screen = new URL("/setup", start).href;
    assert.match(await (await fetch(screen)).text(), /<input name="idleMinutes" type="number"[^>]*value="10"/);
    assert.equal((await submitSetup(screen, origin, caPath)).status, 200);
  });
  assert.deepEqual(readClientConfiguration(client.directories.configuration), { serverAddress: origin, idleMinutes: 10 });
});

test("an idle time saved before any server address, as on a machine prepared for the kiosk, is offered on the setup screen and saved with the address, and the first launch still opens the setup screen", async (t) => {
  const { origin, caPath } = await householdServer(t);
  const client = clientAccount();
  mkdirSync(client.directories.configuration, { recursive: true });
  writeFileSync(join(client.directories.configuration, "client.json"), JSON.stringify({ idleMinutes: 0 }));
  assert.equal(readClientConfiguration(client.directories.configuration), undefined);
  assert.equal(savedIdleMinutes(client.directories.configuration), 0);
  await client.launch([], async (start) => {
    const page = await (await fetch(start)).text();
    assert.match(page, /<h1>Set up this wall display<\/h1>/);
    assert.match(page, /<input name="idleMinutes" type="number"[^>]*value="0"/);
    assert.equal((await submitSetup(new URL("/setup", start).href, origin, caPath)).status, 200);
  });
  assert.deepEqual(readClientConfiguration(client.directories.configuration), { serverAddress: origin, idleMinutes: 0 });
});

test("a saved configuration that is not JSON is reported and taken for nothing saved, so that the launch opens the setup screen, where saving an address writes it again", async (t) => {
  const { origin, caPath } = await householdServer(t);
  const client = clientAccount();
  mkdirSync(client.directories.configuration, { recursive: true });
  const file = join(client.directories.configuration, "client.json");
  writeFileSync(file, '{"serverAddress": "https://192.168.1.20:8443", "idleMin');
  const { status, reported } = await client.launch([], async (start) => {
    const page = await fetch(start, { redirect: "manual" });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<h1>Set up this wall display<\/h1>/);
    assert.equal((await submitSetup(new URL("/setup", start).href, origin, caPath)).status, 200);
  });
  assert.equal(status, 0);
  assert.equal(reported.length, 2, reported.join("\n"));
  assert.match(reported[0] ?? "", new RegExp(`^The OpenSkyframe client's configuration ${file} could not be read, so nothing saved is used: `));
  assert.match(reported[1] ?? "", /opening the setup screen at /);
  assert.deepEqual(readClientConfiguration(client.directories.configuration), { serverAddress: origin, idleMinutes: 360 });
});

test("a second launch while the client is running says so and starts no second Firefox", async () => {
  const client = clientAccount();
  await client.launch([], async (start) => {
    const second = clientAccount();
    const reported: string[] = [];
    const status = await runClient([], {
      environment: { ...second.environment, OPENSKYFRAME_CLIENT_PORT: new URL(start).port }, nodeVersion: packagedNodeVersion,
      report: (line) => reported.push(line), certificateTool: async () => undefined, firefox: async () => assert.fail("Firefox was started"),
    });
    assert.equal(status, 1);
    assert.deepEqual(reported, [`The OpenSkyframe client is running already, or another program uses port ${new URL(start).port} of 127.0.0.1.`]);
  });
});

test("the launcher passes Firefox's options through, leaves out a profile it was given, and refuses an unsupported Node", async () => {
  assert.deepEqual(readClientArguments(["--remote-debugging-port=0", "--headless", "--profile", "/tmp/other", "--setup"]),
    { setup: true, help: false, firefox: ["--remote-debugging-port=0", "--headless"] });
  assert.equal(readClientArguments(["https://elsewhere.example"]), undefined);
  for (const nodeVersion of ["20.19.0", "26.13.1"]) {
    const reported: string[] = [];
    assert.equal(await runClient([], { nodeVersion, report: (line) => reported.push(line), firefox: async () => assert.fail("Firefox was started") }), 1);
    assert.match(reported[0] ?? "", new RegExp(`cannot run on Node ${nodeVersion.replaceAll(".", "\\.")}`));
  }
});

/** The client of a kiosk session, its Firefox a stand-in that ends once it is told that it hangs, and a clock of the test's. */
function kioskClient() {
  const client = clientAccount();
  const runtime = join(client.environment.HOME!, "run");
  const lib = join(client.environment.HOME!, "lib");
  mkdirSync(runtime);
  mkdirSync(lib);
  mkdirSync(client.directories.configuration, { recursive: true });
  const server = "https://192.168.1.20:8443";
  writeFileSync(join(client.directories.configuration, "client.json"), JSON.stringify({ serverAddress: server }));
  let now = 60 * 60_000;
  const starts: boolean[] = [];
  return {
    pass(minutes: number) { now += minutes * 60_000; }, starts,
    runtime: join(runtime, "openskyframe-client"),
    /** What kiosk-client leaves once labwc lists the client's window. */
    windowShown() { writeFileSync(join(runtime, "openskyframe-client", "window-shown"), ""); },
    /** Runs the client until its Firefox is ended for hanging or `whileOpen` is over. */
    async run(whileOpen: (firefox: { says(kind: string, page?: string): Promise<number>; opens(page: string): Promise<void>; pass(minutes: number): boolean }) => Promise<void>, environment: Record<string, string> = { OPENSKYFRAME_CLIENT_KIOSK_SESSION: "1" }) {
      const reported: string[] = [];
      let look = () => {};
      let looking = false;
      await runClient([], {
        environment: { ...client.environment, XDG_RUNTIME_DIR: runtime, ...environment }, nodeVersion: packagedNodeVersion, report: (line) => { reported.push(line); },
        certificateTool: async () => undefined,
        clock: { now: () => now, every(_time, does) { look = does; looking = true; return () => { looking = false; }; } },
        displayPower: async (command) => { if (command === "is-off") { starts.push(true); throw new Error("exit status 1"); } },
        firefox: async (args, hangs) => {
          const { origin } = new URL(args.at(-1)!);
          const says = async (kind: string, page = "p1") => (await fetch(`${origin}/idle`, { method: "POST", headers: { origin: server }, body: JSON.stringify({ kind, page }) })).status;
          await whileOpen({
            says,
            /** As Firefox starts: it asks for the client's start page, is sent on, and the wall page is there 2 seconds later. */
            async opens(page) {
              assert.equal((await fetch(args.at(-1)!, { redirect: "manual" })).status, 303);
              now += 2_000;
              look();
              await says("alive", page);
            },
            pass(minutes) {
              for (let time = 0; time < minutes * 12 && !hangs?.aborted; time++) { now += 5_000; look(); }
              return hangs?.aborted ?? false;
            },
          });
          return 0;
        },
      });
      assert.equal(looking, false, "the client goes on looking after its Firefox has ended");
      return reported;
    },
  };
}

test("in the kiosk session, the client has its Firefox ended once the page that said it is alive is silent for 5 minutes, and the clients after it know of it until one has shown its window (#512)", async () => {
  const kiosk = kioskClient();
  const reported = await kiosk.run(async ({ says, pass }) => {
    assert.equal(pass(60), false);
    assert.equal(await says("alive"), 204);
    assert.equal(pass(4), false);
    assert.equal(await says("alive"), 204);
    assert.equal(pass(4), false);
    assert.equal(pass(2), true);
  });
  assert.equal(reported.filter((line) => /Firefox is taken to hang/.test(line)).length, 1);
  // Only a client that starts after a hang asks whether the screen has no power.
  assert.deepEqual(kiosk.starts, []);
  await kiosk.run(async ({ says, pass }) => {
    await says("alive");
    assert.equal(pass(6), false, "ended again without the pause");
  });
  assert.deepEqual(kiosk.starts, [true]);
  // That one showed no window, or ended before it did.
  await kiosk.run(async () => {});
  assert.deepEqual(kiosk.starts, [true, true]);
  kiosk.windowShown();
  await kiosk.run(async () => {});
  assert.deepEqual(kiosk.starts, [true, true]);
});

test("a Firefox that hangs within the first minute of every start is ended each time, with the pauses between, though its one word comes 2 seconds after the client's start page (#512)", async () => {
  const kiosk = kioskClient();
  const between: number[] = [];
  for (let start = 0; start < 6; start++) {
    await kiosk.run(async ({ opens, pass }) => {
      await opens(`page-${start}`);
      let minutes = 0;
      while (!pass(1)) assert.ok((minutes += 1) < 24 * 60, `the Firefox of start ${start} was not ended in a day`);
      between.push(minutes + 1);
    });
    kiosk.windowShown();
  }
  assert.ok(between.every((minutes, start) => Math.abs(minutes - [5, 10, 20, 40, 60, 60][start]!) <= 1), between.join(", "));
});

test("a client starts Firefox, and ends none, with a runtime directory that takes nothing more after a Firefox that hung (#512)", async () => {
  const kiosk = kioskClient();
  await kiosk.run(async ({ opens, pass }) => { await opens("p1"); assert.equal(pass(6), true); });
  chmodSync(kiosk.runtime, 0o500);
  try {
    for (let start = 0; start < 3; start++) {
      let opened = false;
      await kiosk.run(async ({ opens, pass }) => {
        opened = true;
        await opens(`q${start}`);
        assert.equal(pass(3 * 60), false, "ended, though that could not be noted, and so could not be bounded");
      });
      assert.equal(opened, true);
    }
  } finally {
    chmodSync(kiosk.runtime, 0o700);
  }
});

test("what the client says of a Firefox that hangs is among the lines that the README's command shows (#512)", async () => {
  const command = /journalctl _UID=\$\(id -u openskyframe-kiosk\) \| grep (.+?)`/.exec(readFileSync(new URL("../README.md", import.meta.url), "utf8"))?.[1];
  assert.ok(command, "the README has no such command");
  const kiosk = kioskClient();
  const lines: string[] = [];
  for (let start = 0; start < 2; start++) lines.push(...await kiosk.run(async ({ opens, pass }) => { await opens(`p${start}`); pass(20); }));
  const said = lines.filter((line) => /seems to hang|taken to hang/.test(line));
  assert.equal(said.length, 3);
  const shown = spawnSync("sh", ["-c", `grep ${command}`], { input: [...said, "kiosk-client: labwc listed no window for 60 seconds", "openskyframe-client: The wall page went dark, so the display is powered off."].join("\n"), encoding: "utf8" });
  assert.deepEqual(shown.stdout.trim().split("\n"), [...said, "kiosk-client: labwc listed no window for 60 seconds"]);
  for (const line of said) assert.match(line, /^openskyframe-client: The wall page has said nothing for/);
});

test("a client outside the kiosk session, where nothing starts it again, ends no Firefox for its silence (#512)", async () => {
  await kioskClient().run(async ({ says, pass }) => {
    await says("alive");
    assert.equal(pass(24 * 60), false);
  }, {});
});

test("a Firefox that hangs is asked to end, so that it saves its profile, and is killed only when it stays (#512)", async () => {
  const bin = join(scratch, `bin-${made += 1}`);
  mkdirSync(bin);
  const path = process.env.PATH;
  const firefox = (body: string) => { writeFileSync(join(bin, "firefox-esr"), `#!/bin/sh\n${body}`); chmodSync(join(bin, "firefox-esr"), 0o755); };
  process.env.PATH = `${bin}:${path}`;
  try {
    for (const [body, saved] of [
      [`trap 'echo saved >"${bin}/saved"; exit 0' TERM; echo $$ >"${bin}/runs"; while kill -0 ${process.pid}; do sleep 0.05; done`, true],
      [`trap '' TERM; echo $$ >"${bin}/runs"; while kill -0 ${process.pid}; do sleep 0.05; done`, false],
      [`echo $$ >"${bin}/runs"; kill -STOP $$; sleep 60`, false],
    ] as const) {
      for (const file of ["runs", "saved"]) rmSync(join(bin, file), { force: true });
      firefox(body);
      const hangs = new AbortController();
      const ended = startFirefox([], hangs.signal, 1_000);
      while (!existsSync(join(bin, "runs"))) await new Promise((resolve) => setTimeout(resolve, 20));
      await new Promise((resolve) => setTimeout(resolve, 200));
      const asked = performance.now();
      hangs.abort();
      const stays = setTimeout(() => { process.kill(Number(readFileSync(join(bin, "runs"), "utf8")), "SIGKILL"); }, 5_000);
      await ended;
      clearTimeout(stays);
      const took = performance.now() - asked;
      assert.equal(existsSync(join(bin, "saved")), saved);
      assert.ok(saved ? took < 900 : took >= 990 && took < 5_000, `it took ${took} ms`);
    }
  } finally {
    process.env.PATH = path;
  }
});

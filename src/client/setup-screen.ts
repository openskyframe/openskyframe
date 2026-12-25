// The packaged client's setup screen, served by the client itself on the loopback address (spec #90). It takes the
// server's HTTPS address and, when the server's certificate is not already trusted, the household's certificate
// authority file, and the idle time after which the kiosk session blanks the display; tests the address before saving
// it; and hands over to the server's own wall page. It never offers
// to continue past a certificate that cannot be verified.
import { X509Certificate } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { adminPage, errorMessage, escapeHtml } from "../admin-view.ts";
import { wallHandoverUrl } from "../browser/wall-addresses.ts";
import { stylesheet, stylesheetPath } from "../stylesheet.ts";
import {
  defaultIdleMinutes, longestIdleMinutes, readClientConfiguration, readIdleMinutes, saveClientConfiguration, savedCertificateAuthority,
  savedIdleMinutes,
} from "./client-configuration.ts";
import { certutil, trustCertificateAuthority, type CertificateTool } from "./client-profile.ts";
import { serverOrigin, testServerAddress, type AddressTestOutcome } from "./server-address-test.ts";

/**
 * The client's two local addresses. The start page is what the client opens on every launch: it sends Firefox on to
 * the saved server's wall page, or shows the setup screen while no address is saved. The setup screen is opened by
 * itself to change the address.
 */
export const clientPages = { start: "/", setup: "/setup" } as const;

/** The loopback port the client's local pages are served on, unless the environment names another. */
export const clientPort = 47380;

export const setupScreenFields = { serverAddress: "serverAddress", certificateAuthority: "certificateAuthority", idleMinutes: "idleMinutes" } as const;

/**
 * A configuration file that is not JSON is taken for nothing saved here, so that the setup screen is shown; the
 * launcher reports it once, as the client starts.
 */
const damagedReportedByLauncher = { report: () => undefined };

/** The largest form the setup screen reads: an address and one certificate. */
const largestForm = 256 * 1024;

const headers = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
};

interface SetupPageOptions {
  address?: string;
  error?: string;
  needsCertificateAuthority?: boolean;
  idleMinutes?: string;
  /** The address saved already, if any. */
  saved?: string;
}

/**
 * The setup screen. With an address saved already, it offers a way back to the wall display at that address that
 * changes nothing (#307).
 */
function setupPage({ address = "", error = "", needsCertificateAuthority = false, idleMinutes = String(defaultIdleMinutes), saved }: SetupPageOptions = {}) {
  const { serverAddress, certificateAuthority } = setupScreenFields;
  const leave = saved
    ? `
    <p class="actions"><a href="${clientPages.start}">Back to the wall display</a></p>`
    : "";
  return adminPage("Set up this wall display", `
    <p>Enter the HTTPS address that the server's setup printed. The address is tested before it is saved.</p>
    ${errorMessage(error)}
    <form method="post" action="${clientPages.setup}" enctype="multipart/form-data">
      <label>Server address<input name="${serverAddress}" type="url" required value="${escapeHtml(address)}" placeholder="https://192.168.1.20:8443" autocomplete="url" spellcheck="false" inputmode="url"></label>
      <label>Certificate authority file<input name="${certificateAuthority}" type="file" accept=".pem,.crt,.cer"${needsCertificateAuthority ? " required" : ""} aria-describedby="certificate-authority-help"></label>
      <div id="certificate-authority-help" class="help">The household's certificate authority, ca.pem, which the server's setup named. Needed once, when the server's certificate is issued by it.</div>
      <label>Blank the display after this many idle minutes<input name="${setupScreenFields.idleMinutes}" type="number" required min="0" max="${longestIdleMinutes}" step="1" inputmode="numeric" value="${escapeHtml(idleMinutes)}" aria-describedby="idle-minutes-help"></label>
      <div id="idle-minutes-help" class="help">In the kiosk session, the display turns off after this many minutes without a touch, and the next touch turns it on. 360 minutes, 6 hours, unless another is saved; 0 keeps it on. A change takes effect when the kiosk session next starts.</div>
      <button type="submit">Test and save</button>
    </form>${leave}`);
}

function savedPage(origin: string) {
  // The wall page is handed the address the household has just tested and saved here, so that its connect page does
  // not ask for it again (#305).
  const wall = escapeHtml(wallHandoverUrl(origin));
  return adminPage("Server address saved", `
    <p>This wall display now opens ${escapeHtml(origin)}. The wall page shows the pairing code to approve in administration.</p>
    <p class="actions"><a href="${wall}">Open the wall display</a></p>`)
    .replace("</head>", `<meta http-equiv="refresh" content="0; url=${wall}">\n</head>`);
}

function refusal(outcome: Exclude<AddressTestOutcome, "accepted">, origin: string) {
  const at = origin;
  switch (outcome) {
    case "unreachable":
      return `The server at ${at} could not be reached. Check the address, and that the server is running and on this network. Nothing was saved.`;
    case "unverifiable":
      return `The server at ${at} answered, but its certificate could not be verified. Choose the household's certificate authority file and test again. Nothing was saved.`;
    case "certificate-for-another-address":
      return `The server at ${at} answered, but its certificate was issued for another address. Enter the address the server's setup printed, `
        + "or renew the server's certificate for this address, and test again. Nothing was saved.";
    case "certificate-not-valid-now":
      return `The server at ${at} answered, but its certificate has expired or is not valid yet. Check this machine's date and time, `
        + "or renew the server's certificate, and test again. Nothing was saved.";
    case "not-openskyframe":
      return `The server at ${at} answered, but not as an OpenSkyframe server. Check the address. Nothing was saved.`;
  }
}

export interface SetupScreenOptions {
  /** The client's configuration directory. */
  configuration: string;
  /** The client's Firefox profile, into which an accepted certificate authority is imported. */
  profile: string;
  /** The loopback port to listen on; 0 picks a free one. */
  port?: number;
  certificateTool?: CertificateTool;
}

/** Reads a request's body, refusing one larger than the setup screen's largest form. */
async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > largestForm) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Starts the client's local pages on 127.0.0.1. Resolves with their origin and a function that stops them. Rejects
 * with the listener's error when the port is taken, as it is while the client is running already.
 */
export async function startSetupScreen({ configuration, profile, port = 0, certificateTool = certutil }: SetupScreenOptions) {
  let origin = "";

  /** The setup screen, offering the way back to the wall display while an address is saved. */
  function screen(options: Omit<SetupPageOptions, "saved"> = {}) {
    return setupPage({ ...options, saved: readClientConfiguration(configuration, damagedReportedByLauncher)?.serverAddress });
  }

  function send(response: ServerResponse, status: number, body: string, type = headers["Content-Type"]) {
    response.writeHead(status, { ...headers, "Content-Type": type });
    response.end(body);
  }

  async function save(request: IncomingMessage, response: ServerResponse) {
    const body = await readBody(request);
    if (!body) return send(response, 413, screen({ error: "That form is too large: choose the certificate authority file, ca.pem." }));
    let form;
    try {
      form = await new Request(origin, { method: "POST", headers: { "content-type": request.headers["content-type"] ?? "" }, body }).formData();
    } catch {
      return send(response, 400, screen({ error: "Submit the form on this screen." }));
    }
    const typed = String(form.get(setupScreenFields.serverAddress) ?? "");
    const typedIdle = form.get(setupScreenFields.idleMinutes);
    const idleMinutes = typedIdle === null
      ? savedIdleMinutes(configuration, damagedReportedByLauncher)
      : readIdleMinutes(String(typedIdle));
    if (idleMinutes === undefined) {
      return send(response, 400, screen({
        address: typed, idleMinutes: String(typedIdle),
        error: `Enter the idle time as a whole number of minutes from 0 to ${longestIdleMinutes}. 0 keeps the display on. Nothing was saved.`,
      }));
    }
    const address = serverOrigin(typed);
    if (!address) {
      return send(response, 400, screen({ address: typed, idleMinutes: String(idleMinutes), error: "Enter the server's HTTPS address, such as https://192.168.1.20:8443." }));
    }
    const upload = form.get(setupScreenFields.certificateAuthority);
    let given: X509Certificate | undefined;
    if (upload instanceof File && upload.size > 0) {
      try {
        given = new X509Certificate(Buffer.from(await upload.arrayBuffer()));
      } catch {
        given = undefined;
      }
      if (!given?.ca) {
        return send(response, 400, screen({
          address, needsCertificateAuthority: true, idleMinutes: String(idleMinutes),
          error: "That file is not a certificate authority's certificate. Choose the household's certificate authority file, ca.pem. Nothing was saved.",
        }));
      }
    }
    const saved = savedCertificateAuthority(configuration);
    const trusted = given ?? (saved ? new X509Certificate(readFileSync(saved)) : undefined);
    const outcome = await testServerAddress(address, trusted);
    if (outcome !== "accepted") {
      return send(response, 400, screen({
        address, needsCertificateAuthority: outcome === "unverifiable", idleMinutes: String(idleMinutes), error: refusal(outcome, address),
      }));
    }
    const file = saveClientConfiguration(configuration, { serverAddress: address, idleMinutes }, given);
    if (file) await trustCertificateAuthority(profile, file, certificateTool);
    send(response, 200, savedPage(address));
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", origin);
    // Only this screen, opened at its own address, may use it: not a page of another site, and not another name for
    // the loopback address.
    if (request.headers.host !== new URL(origin).host) return send(response, 403, adminPage("Request denied", ""));
    // SPIKE #374, throwaway: the wall page of the saved server tells the session its idle settings.
    if (url.pathname === "/spike-374/idle") {
      const savedOrigin = readClientConfiguration(configuration, damagedReportedByLauncher)?.serverAddress;
      const allowed = savedOrigin ? new URL(savedOrigin).origin : undefined;
      console.error(`spike-374: ${request.method} /spike-374/idle from origin ${request.headers.origin ?? "(none)"}, saved ${allowed ?? "(none)"}`);
      if (!allowed || request.headers.origin !== allowed) return send(response, 403, "refused", "text/plain; charset=utf-8");
      const cors = { "Access-Control-Allow-Origin": allowed, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "content-type", Vary: "Origin" };
      if (request.method === "OPTIONS") { response.writeHead(204, cors); response.end(); return; }
      if (request.method !== "POST") { response.writeHead(405, cors); response.end(); return; }
      const parts: Buffer[] = [];
      request.on("data", (part: Buffer) => parts.push(part));
      request.on("end", () => {
        const body = Buffer.concat(parts).toString("utf8").slice(0, 4096);
        writeFileSync(`${configuration}/spike-374-idle.json`, body);
        console.error(`spike-374: saved ${body}`);
        response.writeHead(200, { ...cors, "Content-Type": "text/plain; charset=utf-8" });
        response.end("saved");
      });
      return;
    }
    if (request.method === "GET" && url.pathname === stylesheetPath) return send(response, 200, stylesheet, "text/css; charset=utf-8");
    const saved = readClientConfiguration(configuration, damagedReportedByLauncher)?.serverAddress;
    if (request.method === "GET" && url.pathname === clientPages.start && saved) {
      response.writeHead(303, { ...headers, Location: wallHandoverUrl(saved) });
      response.end();
      return;
    }
    if (request.method === "GET" && (url.pathname === clientPages.start || url.pathname === clientPages.setup)) {
      return send(response, 200, screen({ address: saved, idleMinutes: String(savedIdleMinutes(configuration, damagedReportedByLauncher)) }));
    }
    if (request.method === "POST" && url.pathname === clientPages.setup) {
      if (request.headers.origin !== origin) return send(response, 403, adminPage("Request denied", ""));
      save(request, response).catch((error: unknown) => {
        send(response, 500, screen({ error: `The address could not be saved: ${String(error)}` }));
      });
      return;
    }
    send(response, 404, adminPage("Page unavailable", ""));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}

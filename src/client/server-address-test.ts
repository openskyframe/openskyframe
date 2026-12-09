// How the packaged client's setup screen tests a server address before saving it: it asks the server's health check
// over HTTPS with certificate verification on, and tells "cannot reach" apart from "cannot verify" (spec #90).
import { X509Certificate } from "node:crypto";
import { get } from "node:https";
import { rootCertificates } from "node:tls";

export type AddressTestOutcome = "accepted" | "unreachable" | "unverifiable" | "not-openskyframe";

/** Codes with which Node reports a certificate that does not verify. */
const certificateErrorCodes = /CERT|SIGNATURE|ISSUER|SELF_SIGNED/;

/** The server's HTTPS origin in the address typed, or nothing when it is not an HTTPS address. */
export function serverOrigin(typed: string) {
  let url;
  try {
    url = new URL(typed.trim());
  } catch {
    return undefined;
  }
  return url.protocol === "https:" && url.hostname !== "" ? url.origin : undefined;
}

/**
 * Asks the health check of the server at `origin`, trusting the publicly trusted authorities and, when one is given,
 * the household's certificate authority. Verification is never turned off.
 */
export function testServerAddress(origin: string, certificateAuthority?: X509Certificate, timeout = 10_000) {
  return new Promise<AddressTestOutcome>((resolve) => {
    const ca = certificateAuthority ? [...rootCertificates, certificateAuthority.toString()] : undefined;
    const asked = get(new URL("/health", origin), { ca, timeout }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => { body += chunk; });
      response.on("error", () => resolve("unreachable"));
      response.on("end", () => {
        try {
          const health = JSON.parse(body) as { version?: unknown };
          resolve(typeof health.version === "string" ? "accepted" : "not-openskyframe");
        } catch {
          resolve("not-openskyframe");
        }
      });
    });
    asked.on("timeout", () => asked.destroy());
    asked.on("error", (error) => {
      const code = "code" in error && typeof error.code === "string" ? error.code : "";
      resolve(certificateErrorCodes.test(code) ? "unverifiable" : "unreachable");
    });
  });
}

// The packaged client's configuration: the server address it opens, the household's certificate authority it was
// given, and the idle time after which the kiosk session blanks the display while no wall page has sent it idle settings. It holds no display pairing credential: that stays in the client's own browser profile (spec #90).
import { X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeWholeSync } from "../part-written-file.ts";

/** Where the client keeps its configuration and its browser profile, by the XDG base directory rules. */
export interface ClientDirectories {
  /** The configuration: the saved server address and certificate authority. */
  configuration: string;
  /** The client's own Firefox profile. */
  profile: string;
}

export function clientDirectories(environment: Readonly<Record<string, string | undefined>> = process.env): ClientDirectories {
  const home = environment.HOME || homedir();
  const configHome = environment.XDG_CONFIG_HOME || join(home, ".config");
  const dataHome = environment.XDG_DATA_HOME || join(home, ".local", "share");
  return { configuration: join(configHome, "openskyframe-client"), profile: join(dataHome, "openskyframe-client", "profile") };
}

const configurationFile = "client.json";
const certificateAuthorityFile = "certificate-authority.pem";
/**
 * A one-time request that the client's next start opens the setup screen instead of the wall display. The kiosk
 * account's request is left by packaging/client/openskyframe-client-kiosk-setup, which spells this name too.
 */
export const setupRequestFile = "setup-requested";

/**
 * The idle time after which the kiosk session blanks the display, unless another is saved: 6 hours. A display that
 * saved another idle time, such as 10 minutes, the default before, keeps it.
 */
export const defaultIdleMinutes = 360;
/** The longest idle time the setup screen takes: a day. */
export const longestIdleMinutes = 24 * 60;

/** An idle time in minutes, as typed, or nothing when it is not a whole number of minutes from 0 (never) to a day. */
export function readIdleMinutes(typed: string) {
  if (!/^\d{1,4}$/.test(typed.trim())) return undefined;
  const minutes = Number(typed.trim());
  return minutes <= longestIdleMinutes ? minutes : undefined;
}

export interface ClientConfiguration {
  /** The server's HTTPS origin, such as https://192.168.1.20:8443. */
  serverAddress: string;
  /** Minutes without a touch after which the kiosk session blanks the display; 0 never blanks it. */
  idleMinutes: number;
}

/** How a configuration file that is not JSON is read: reported and taken for nothing saved, or refused with an error. */
export type DamagedConfiguration = { report: (line: string) => void } | "refused";

/**
 * What the configuration file holds, unchecked, or nothing when there is none. A file that is not JSON is reported
 * and taken for nothing saved, so that the client shows the setup screen, where saving an address writes it again,
 * instead of failing at every start; or, when it is refused, is a SyntaxError.
 */
function savedFile(directory: string, damaged: DamagedConfiguration) {
  const file = join(directory, configurationFile);
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as { serverAddress?: unknown; idleMinutes?: unknown } | null;
  } catch (error) {
    if (!(error instanceof SyntaxError) || damaged === "refused") throw error;
    damaged.report(`The OpenSkyframe client's configuration ${file} could not be read, so nothing saved is used: ${error.message}`);
    return undefined;
  }
}

/** By default a damaged configuration file is reported on standard error, which the kiosk session's journal keeps. */
const reportedOnStandardError: DamagedConfiguration = { report: (line) => console.error(line) };

/**
 * The saved idle time, or the default when none is saved. It is read whether or not an address is saved yet, so that a
 * machine prepared for the kiosk with an idle time in its configuration keeps it from the first session start.
 */
export function savedIdleMinutes(directory: string, damaged: DamagedConfiguration = reportedOnStandardError) {
  return readIdleMinutes(String(savedFile(directory, damaged)?.idleMinutes ?? "")) ?? defaultIdleMinutes;
}

/** The saved configuration, or nothing before the first address was saved or when the file saved is damaged. */
export function readClientConfiguration(directory: string, damaged: DamagedConfiguration = reportedOnStandardError): ClientConfiguration | undefined {
  const saved = savedFile(directory, damaged);
  const serverAddress = saved?.serverAddress;
  if (typeof serverAddress !== "string") return undefined;
  return { serverAddress, idleMinutes: readIdleMinutes(String(saved?.idleMinutes ?? "")) ?? defaultIdleMinutes };
}

/** The saved certificate authority's file, when one was given. */
export function savedCertificateAuthority(directory: string) {
  const file = join(directory, certificateAuthorityFile);
  return existsSync(file) ? file : undefined;
}

/**
 * Saves the server address and, when one was given, the certificate authority it was verified with. Returns the
 * saved certificate authority's file.
 */
export function saveClientConfiguration(directory: string, configuration: ClientConfiguration, certificateAuthority?: X509Certificate) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (certificateAuthority) writeWholeSync(join(directory, certificateAuthorityFile), certificateAuthority.toString());
  writeWholeSync(join(directory, configurationFile), `${JSON.stringify({ serverAddress: configuration.serverAddress, idleMinutes: configuration.idleMinutes }, null, 2)}\n`);
  return savedCertificateAuthority(directory);
}

/**
 * Whether the setup screen was asked for at this start. The request is used up as it is read, so a setup left without
 * saving leaves the next start opening the wall display at the saved address.
 */
export function takeSetupRequest(directory: string) {
  try {
    unlinkSync(join(directory, setupRequestFile));
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

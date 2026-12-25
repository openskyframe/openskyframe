// Blank after idle (spec #90, #237): the idle time the kiosk session blanks the display after, as the kiosk account
// saved it on the client's setup screen. The session's idle watcher (packaging/client/kiosk-idle) reads it once, when
// the session starts.
//
//   node src/client/display-blanking.ts   prints the idle time in seconds; 0 never blanks the display
import { pathToFileURL } from "node:url";
import { clientDirectories, savedIdleMinutes } from "./client-configuration.ts";

/**
 * The idle time, in seconds, after which the kiosk session of the account with the environment given blanks the
 * display. A configuration file that cannot be read, or is not JSON, is an error, which the idle watcher reports.
 */
export function idleSeconds(environment: Readonly<Record<string, string | undefined>> = process.env) {
  const { configuration } = clientDirectories(environment);
  return savedIdleMinutes(configuration, "refused") * 60;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(idleSeconds());
  } catch (error) {
    console.error(`kiosk-idle: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

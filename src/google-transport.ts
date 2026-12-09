// What the server is opened with to reach Google: the function through which every request to Google goes, and the
// timer that starts Google calendar sync cycles. The server brings the built-in HTTP client and the system timer; a
// test brings a fake Google and a timer it drives.

/**
 * Sends one request to Google and answers with Google's reply. It rejects, as the built-in HTTP client does, when
 * Google cannot be reached.
 */
export type GoogleTransport = (request: Request) => Promise<Response>;

/**
 * Runs the next sync cycle once the milliseconds given have passed, unless the function it returns was called first.
 * A test brings its own, and runs the cycle, to its end, when it chooses.
 */
export type GoogleSyncTimer = (cycle: () => Promise<void>, milliseconds: number) => () => void;

/** The built-in HTTP client, through which the server reaches Google. */
export const systemGoogleTransport: GoogleTransport = (request) => fetch(request);

/** Runs sync cycles on the system clock. It does not keep a server that is stopping alive. */
export function systemGoogleSyncTimer(cycle: () => Promise<void>, milliseconds: number) {
  const timer = setTimeout(() => void cycle(), milliseconds);
  timer.unref();
  return () => clearTimeout(timer);
}

/**
 * The transport of an application opened without one: no request reaches Google, and each is answered as the built-in
 * HTTP client answers when Google cannot be reached.
 */
export const noGoogleTransport: GoogleTransport = () => Promise.reject(new TypeError("fetch failed"));

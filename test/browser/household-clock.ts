// The time of a test's household: about noon of one Thursday in America/Chicago, whenever the test runs. By the real time
// an event of the next hour stands on two dates late in the evening, and a date is another one a minute after midnight.
// The server is given `householdNow`, and the browser of the wall display starts at the same time. Date itself is left
// alone, since Playwright, which runs in this process too, keeps a page's clock by it.

/** 12:00 PM on Thursday, June 10, 2027. */
const noon = Date.parse("2027-06-10T17:00:00Z");
const started = performance.now();
let stoppedAt: number | undefined;

/** The household's time, in milliseconds. It runs on from noon since this file was loaded, unless a test stopped it. */
export const householdNow = () => stoppedAt ?? Math.floor(noon + performance.now() - started);

/** Stops the household's time at an instant, for the server alone. */
export function stopHouseholdClock(at: number) {
  stoppedAt = at;
}

/** Has the household's time run again, as it would be had it never stopped. */
export function runHouseholdClock() {
  stoppedAt = undefined;
}

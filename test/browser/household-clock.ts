import type { BrowserContext, Disposable } from "playwright-core";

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

/**
 * 12:00 PM in America/Chicago on Thursday, January 14, 2027: the time a test's household starts at unless the test brings
 * its own, whatever the date is as it runs (#567). It is months before the dates in May to July 2027 that most tests store
 * their events at, and no clock change is near.
 */
const ordinaryNoon = Date.parse("2027-01-14T18:00:00Z");

/** A household's clock of its own, which runs on from that noon until the test sets it, for the server alone. */
export function ordinaryClock() {
  let [time, since] = [ordinaryNoon, performance.now()];
  return {
    now: () => Math.floor(time + performance.now() - since),
    setTime(instant: number) { [time, since] = [instant, performance.now()]; },
  };
}

/**
 * Has every page that `display` opens from here on read the time of `now`, by `Date` alone: timers and `performance` stay
 * the browser's own. The clock that Playwright installs replaces them too, and its `performance.now()` counts from when it
 * was installed, not from when a page opened: a wall page, which works out by it when it was asked for, then seems as old as
 * that clock.
 * A test that moves its display's clock installs Playwright's as before, and it starts at the time of `now`: that one takes
 * the place of this one, as it reckons by the browser's own `Date`.
 */
export async function giveTime(display: BrowserContext, now: () => number) {
  const given: Disposable = await display.addInitScript((ahead) => {
    const Own = Date;
    class HouseholdDate extends Own {
      constructor(...parts: unknown[]) {
        if (parts.length) super(...parts as [number]);
        else super(Own.now() + ahead);
      }
      static now() { return Own.now() + ahead; }
    }
    Object.assign(globalThis, { Date: HouseholdDate, takeTimeBack: () => { globalThis.Date = Own; } });
  }, now() - Date.now());
  const { clock } = display;
  const install = clock.install.bind(clock);
  let isGiven = true;
  clock.install = async ({ time = now() } = {}) => {
    if (isGiven) {
      isGiven = false;
      await given.dispose();
      for (const page of display.pages()) {
        for (const frame of page.frames()) await frame.evaluate(() => (globalThis as { takeTimeBack?: () => void }).takeTimeBack?.());
      }
    }
    await install({ time });
  };
}

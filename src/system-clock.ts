/**
 * The system clock, in milliseconds: the `now` the server is given when nothing brings its own. It reads the clock
 * each time it is called, so a test that sets the clock after opening the server still drives it.
 */
export function systemClock() {
  return Date.now();
}

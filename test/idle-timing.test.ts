import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultIdleSettings, type IdleSettings } from "../src/browser/idle-settings.ts";
import { idleShows } from "../src/browser/idle-timing.ts";

const minute = 60_000;
const noon = Date.UTC(2027, 5, 10, 17);

type Case = { when: string; idle: number; hidden?: boolean; settings?: Partial<IdleSettings>; expected: ReturnType<typeof idleShows> };

const cases: Case[] = [
  { when: "touched just now", idle: 0, expected: { shows: "calendar", lookAgainIn: 10 * minute } },
  { when: "touched four minutes ago", idle: 4 * minute, expected: { shows: "calendar", lookAgainIn: 6 * minute } },
  { when: "one millisecond before ten idle minutes", idle: 10 * minute - 1, expected: { shows: "calendar", lookAgainIn: 1 } },
  { when: "at ten idle minutes, with dark still counted from the last touch", idle: 10 * minute, expected: { shows: "screensaver", lookAgainIn: 350 * minute } },
  { when: "one millisecond before 360 idle minutes", idle: 360 * minute - 1, expected: { shows: "screensaver", lookAgainIn: 1 } },
  { when: "at 360 idle minutes", idle: 360 * minute, expected: { shows: "dark" } },
  { when: "360 minutes after a screensaver started", idle: 370 * minute, expected: { shows: "dark" } },
  { when: "a week after the last touch", idle: 7 * 24 * 60 * minute, expected: { shows: "dark" } },
  { when: "a last touch one millisecond later than the clock", idle: -1, expected: { shows: "calendar", lookAgainIn: 10 * minute } },
  { when: "a last touch seven hours later than the clock, which was set back", idle: -420 * minute, expected: { shows: "calendar", lookAgainIn: 10 * minute } },
  { when: "a hidden page before ten idle minutes", idle: 4 * minute, hidden: true, expected: { shows: "calendar" } },
  { when: "a hidden page after ten idle minutes", idle: 60 * minute, hidden: true, expected: { shows: "calendar" } },
  { when: "a hidden page after 360 idle minutes", idle: 400 * minute, hidden: true, expected: { shows: "calendar" } },
  // Screensaver, then dark, at times of its own.
  { when: "one millisecond before a screensaver after 3 minutes", idle: 3 * minute - 1, settings: { screensaverAfterMinutes: 3, darkAfterMinutes: 5 }, expected: { shows: "calendar", lookAgainIn: 1 } },
  { when: "at a screensaver after 3 minutes", idle: 3 * minute, settings: { screensaverAfterMinutes: 3, darkAfterMinutes: 5 }, expected: { shows: "screensaver", lookAgainIn: 2 * minute } },
  { when: "one millisecond before dark after 5 minutes", idle: 5 * minute - 1, settings: { screensaverAfterMinutes: 3, darkAfterMinutes: 5 }, expected: { shows: "screensaver", lookAgainIn: 1 } },
  { when: "at dark after 5 minutes", idle: 5 * minute, settings: { screensaverAfterMinutes: 3, darkAfterMinutes: 5 }, expected: { shows: "dark" } },
  { when: "the shortest times, at 1 minute", idle: minute, settings: { screensaverAfterMinutes: 1, darkAfterMinutes: 2 }, expected: { shows: "screensaver", lookAgainIn: minute } },
  { when: "the longest times, one millisecond before 1,440 minutes", idle: 1440 * minute - 1, settings: { screensaverAfterMinutes: 1439, darkAfterMinutes: 1440 }, expected: { shows: "screensaver", lookAgainIn: 1 } },
  { when: "the longest times, at 1,440 minutes", idle: 1440 * minute, settings: { screensaverAfterMinutes: 1439, darkAfterMinutes: 1440 }, expected: { shows: "dark" } },
  // Screensaver only.
  { when: "Screensaver only, touched just now", idle: 0, settings: { whenIdle: "screensaver" }, expected: { shows: "calendar", lookAgainIn: 10 * minute } },
  { when: "Screensaver only, one millisecond before its time", idle: 10 * minute - 1, settings: { whenIdle: "screensaver" }, expected: { shows: "calendar", lookAgainIn: 1 } },
  { when: "Screensaver only, at its time, with nothing to look for after it", idle: 10 * minute, settings: { whenIdle: "screensaver" }, expected: { shows: "screensaver" } },
  { when: "Screensaver only, at the time dark would have", idle: 360 * minute, settings: { whenIdle: "screensaver" }, expected: { shows: "screensaver" } },
  { when: "Screensaver only, a year after the last touch", idle: 365 * 24 * 60 * minute, settings: { whenIdle: "screensaver" }, expected: { shows: "screensaver" } },
  { when: "Screensaver only, with a dark time that comes sooner", idle: 10 * minute, settings: { whenIdle: "screensaver", screensaverAfterMinutes: 20, darkAfterMinutes: 5 }, expected: { shows: "calendar", lookAgainIn: 10 * minute } },
  // Dark only.
  { when: "Dark only, touched just now", idle: 0, settings: { whenIdle: "dark" }, expected: { shows: "calendar", lookAgainIn: 360 * minute } },
  { when: "Dark only, at the time a screensaver would have", idle: 10 * minute, settings: { whenIdle: "dark" }, expected: { shows: "calendar", lookAgainIn: 350 * minute } },
  { when: "Dark only, one millisecond before its time", idle: 360 * minute - 1, settings: { whenIdle: "dark" }, expected: { shows: "calendar", lookAgainIn: 1 } },
  { when: "Dark only, at its time", idle: 360 * minute, settings: { whenIdle: "dark" }, expected: { shows: "dark" } },
  { when: "Dark only, with a screensaver time that comes later", idle: 5 * minute, settings: { whenIdle: "dark", screensaverAfterMinutes: 20, darkAfterMinutes: 5 }, expected: { shows: "dark" } },
  // A time that has passed already as it is shortened.
  { when: "a screensaver time shortened to 2 minutes after 4", idle: 4 * minute, settings: { screensaverAfterMinutes: 2 }, expected: { shows: "screensaver", lookAgainIn: 356 * minute } },
  { when: "a dark time shortened to 30 minutes after 40", idle: 40 * minute, settings: { darkAfterMinutes: 30 }, expected: { shows: "dark" } },
  { when: "a hidden page of a display with Dark only, past its time", idle: 400 * minute, hidden: true, settings: { whenIdle: "dark" }, expected: { shows: "calendar" } },
];

for (const { when, idle, hidden = false, settings, expected } of cases) {
  test(`what an idle wall display shows, and when it looks again: ${when}`, () => {
    assert.deepEqual(idleShows({ now: noon, lastTouch: noon - idle, hidden, settings: { ...defaultIdleSettings, ...settings } }), expected);
  });
}

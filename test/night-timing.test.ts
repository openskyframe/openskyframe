// What an idle wall display shows around its night hours (#367): the same function of times as in idle-timing.test.ts.
// Every time here is a fixed one, written as the household's clock in Chicago shows it, so nothing depends on the time of day.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultIdleSettings, type IdleChoice, type IdleSettings } from "../src/browser/idle-settings.ts";
import { idleShows } from "../src/browser/idle-timing.ts";

const second = 1000;
const minute = 60 * second;
const hour = 60 * minute;

const timezone = "America/Chicago";
const tenToSix = { from: "22:00", to: "06:00", timezone };

/** Summer time in June, five hours behind UTC. */
const june = (day: number, time: string) => Date.parse(`2027-06-${String(day).padStart(2, "0")}T${time.length === 5 ? time + ":00" : time}-05:00`);
/** On 14 March 2027 the clocks skip from 2:00 to 3:00. Before that they are six hours behind UTC, and after it five. */
const beforeSkip = (date: string) => Date.parse(`2027-03-${date}:00-06:00`);
const afterSkip = (date: string) => Date.parse(`2027-03-${date}:00-05:00`);
/** On 7 November 2027 the clocks go back from 2:00 to 1:00: 1:30 is shown twice, first in summer time. */
const summer = (date: string) => Date.parse(`2027-11-${date}:00-05:00`);
const winter = (date: string) => Date.parse(`2027-11-${date}:00-06:00`);

type Case = { when: string; now: number; touched: number; settings?: Partial<IdleSettings>; hidden?: boolean; serverAhead?: number; expected: ReturnType<typeof idleShows> };

const everyChoice: IdleChoice[] = ["both", "screensaver", "dark"];

/** What holds whichever choice the display has. Where one of the two times would tell the choices apart, both are the same here. */
const inEveryChoice: Case[] = [
  { when: "inside the night, one millisecond before two idle minutes", now: june(10, "23:02") - 1, touched: june(10, "23:00"), expected: { shows: "calendar", lookAgainIn: 1 } },
  { when: "inside the night, at two idle minutes", now: june(10, "23:02"), touched: june(10, "23:00"), expected: { shows: "dark", lookAgainIn: 6 * hour + 58 * minute } },
  { when: "inside the night, past midnight, at two idle minutes", now: june(11, "03:02"), touched: june(11, "03:00"), expected: { shows: "dark", lookAgainIn: 2 * hour + 58 * minute } },
  { when: "touched one minute before the night, as it begins", now: june(10, "22:00"), touched: june(10, "21:59"), expected: { shows: "calendar", lookAgainIn: minute } },
  { when: "touched one minute before the night, one millisecond before it is a minute old", now: june(10, "22:01") - 1, touched: june(10, "21:59"), expected: { shows: "calendar", lookAgainIn: 1 } },
  { when: "touched one minute before the night, when it is a minute old", now: june(10, "22:01"), touched: june(10, "21:59"), expected: { shows: "dark", lookAgainIn: 7 * hour + 59 * minute } },
  { when: "idle for five minutes as the night begins, with no screensaver yet", now: june(10, "22:00"), touched: june(10, "21:55"), expected: { shows: "dark", lookAgainIn: 8 * hour } },
  { when: "idle for five minutes one millisecond before the night", now: june(10, "22:00") - 1, touched: june(10, "21:55"), expected: { shows: "calendar", lookAgainIn: 1 } },
  { when: "the last minute before the end", now: june(11, "05:59"), touched: june(10, "21:00"), expected: { shows: "dark", lookAgainIn: minute } },
  { when: "the last millisecond before the end", now: june(11, "06:00") - 1, touched: june(10, "21:00"), expected: { shows: "dark", lookAgainIn: 1 } },
  { when: "touched one minute before the end, which comes first", now: june(11, "05:59"), touched: june(11, "05:59"), expected: { shows: "calendar", lookAgainIn: minute } },
  { when: "a last touch later than the clock, inside the night", now: june(10, "23:00"), touched: june(11, "02:00"), expected: { shows: "calendar", lookAgainIn: 2 * minute } },
  { when: "a hidden page inside the night, which has its end to wait for", now: june(11, "01:00"), touched: june(10, "21:00"), hidden: true, expected: { shows: "calendar", lookAgainIn: 5 * hour } },
  { when: "a hidden page in the evening", now: june(10, "21:00"), touched: june(10, "20:00"), hidden: true, expected: { shows: "calendar", lookAgainIn: 9 * hour } },
  { when: "a hidden page as the night ends", now: june(11, "06:00"), touched: june(10, "21:00"), hidden: true, expected: { shows: "calendar", lookAgainIn: 24 * hour } },
  // By the server's clock. The display's own is what `now` and `touched` are read from.
  { when: "a display whose clock is an hour slow, at the household's 22:00", now: june(10, "21:00"), touched: june(10, "20:55"), serverAhead: hour, expected: { shows: "dark", lookAgainIn: 8 * hour } },
  { when: "a display whose clock is an hour slow, a millisecond before the household's 22:00", now: june(10, "21:00") - 1, touched: june(10, "20:55"), serverAhead: hour, expected: { shows: "calendar", lookAgainIn: 1 } },
  { when: "a display whose clock is an hour fast, at its own 22:00", now: june(10, "22:00"), touched: june(10, "21:55"), serverAhead: -hour, settings: { screensaverAfterMinutes: 90 }, expected: { shows: "calendar", lookAgainIn: hour } },
  { when: "a display whose clock is an hour fast, at the household's 6:00", now: june(11, "07:00"), touched: june(10, "22:00"), serverAhead: -hour, settings: { screensaverAfterMinutes: 90, darkAfterMinutes: 90 }, expected: { shows: "calendar", lookAgainIn: 90 * minute } },
  // Hours that do not cross midnight.
  { when: "night hours from 1:00 to 5:00, inside them", now: june(11, "01:30"), touched: june(11, "01:00"), settings: { nightHours: { from: "01:00", to: "05:00", timezone } }, expected: { shows: "dark", lookAgainIn: 3.5 * hour } },
  { when: "night hours from midnight to 5:00, as they begin", now: june(11, "00:00"), touched: june(10, "23:55"), settings: { nightHours: { from: "00:00", to: "05:00", timezone } }, expected: { shows: "dark", lookAgainIn: 5 * hour } },
  { when: "night hours from 22:00 to midnight, as they end", now: june(11, "00:00"), touched: june(10, "21:00"), settings: { screensaverAfterMinutes: 60, darkAfterMinutes: 60, nightHours: { from: "22:00", to: "00:00", timezone } }, expected: { shows: "calendar", lookAgainIn: hour } },
  // A timezone the browser does not know has no night: the display goes on by its two times.
  { when: "a timezone the browser does not know", now: june(10, "23:00"), touched: june(10, "22:55"), settings: { darkAfterMinutes: 10, nightHours: { ...tenToSix, timezone: "Nowhere/Known" } }, expected: { shows: "calendar", lookAgainIn: 5 * minute } },
  // 14 March: 2:00 to 3:00 is skipped.
  { when: "the night the clocks skip an hour, which is an hour shorter", now: beforeSkip("13T22:02"), touched: beforeSkip("13T22:00"), expected: { shows: "dark", lookAgainIn: 6 * hour + 58 * minute } },
  { when: "a start inside the skipped hour, a millisecond before the skip", now: afterSkip("14T03:00") - 1, touched: beforeSkip("14T01:55"), settings: { nightHours: { from: "02:30", to: "06:00", timezone } }, expected: { shows: "calendar", lookAgainIn: 1 } },
  { when: "a start inside the skipped hour, as the clock shows 3:00", now: afterSkip("14T03:00"), touched: beforeSkip("14T01:55"), settings: { nightHours: { from: "02:30", to: "06:00", timezone } }, expected: { shows: "dark", lookAgainIn: 3 * hour } },
  { when: "an end inside the skipped hour, a millisecond before the skip", now: afterSkip("14T03:00") - 1, touched: beforeSkip("13T21:00"), settings: { nightHours: { from: "22:00", to: "02:30", timezone } }, expected: { shows: "dark", lookAgainIn: 1 } },
  { when: "an end inside the skipped hour, as the clock shows 3:00", now: afterSkip("14T03:00"), touched: beforeSkip("13T21:00"), settings: { screensaverAfterMinutes: 60, darkAfterMinutes: 60, nightHours: { from: "22:00", to: "02:30", timezone } }, expected: { shows: "calendar", lookAgainIn: hour } },
  { when: "a start and an end inside the skipped hour: there is no night on that date", now: afterSkip("14T03:00"), touched: beforeSkip("14T01:55"), settings: { darkAfterMinutes: 10, nightHours: { from: "02:15", to: "02:45", timezone } }, expected: { shows: "calendar", lookAgainIn: 5 * minute } },
  // 7 November: 1:00 to 2:00 is shown twice.
  { when: "the night the clocks repeat an hour, which is an hour longer", now: summer("06T22:02"), touched: summer("06T22:00"), expected: { shows: "dark", lookAgainIn: 8 * hour + 58 * minute } },
  { when: "a start inside the repeated hour, as the clock shows it first", now: summer("07T01:30"), touched: summer("07T01:25"), settings: { nightHours: { from: "01:30", to: "06:00", timezone } }, expected: { shows: "dark", lookAgainIn: 5.5 * hour } },
  { when: "a start inside the repeated hour, as the clock is back at 1:00: the night goes on", now: winter("07T01:00"), touched: summer("07T01:25"), settings: { nightHours: { from: "01:30", to: "06:00", timezone } }, expected: { shows: "dark", lookAgainIn: 5 * hour } },
  { when: "an end inside the repeated hour, a millisecond before the clock shows it first", now: summer("07T01:30") - 1, touched: summer("06T21:00"), settings: { nightHours: { from: "22:00", to: "01:30", timezone } }, expected: { shows: "dark", lookAgainIn: 1 } },
  { when: "an end inside the repeated hour, as the clock shows it first", now: summer("07T01:30"), touched: summer("06T21:00"), settings: { screensaverAfterMinutes: 90, darkAfterMinutes: 90, nightHours: { from: "22:00", to: "01:30", timezone } }, expected: { shows: "calendar", lookAgainIn: 90 * minute } },
];

/** What the display's own choice and times have a part in. */
const byChoice: Case[] = [
  // A screensaver that runs as the night begins.
  ...(["both", "screensaver"] as const).flatMap((whenIdle): Case[] => [
    { when: `${whenIdle}: a screensaver runs until the last millisecond before the night`, now: june(10, "22:00") - 1, touched: june(10, "21:30"), settings: { whenIdle }, expected: { shows: "screensaver", lookAgainIn: 1 } },
    { when: `${whenIdle}: a screensaver that runs as the night begins goes dark at that moment`, now: june(10, "22:00"), touched: june(10, "21:30"), settings: { whenIdle }, expected: { shows: "dark", lookAgainIn: 8 * hour } },
    { when: `${whenIdle}: so does one that runs after one idle minute, though the display was touched less than two minutes ago`, now: june(10, "22:00"), touched: june(10, "21:58:30"), settings: { whenIdle, screensaverAfterMinutes: 1 }, expected: { shows: "dark", lookAgainIn: 8 * hour } },
    { when: `${whenIdle}: a screensaver that would be due inside the night is skipped, also after one idle minute`, now: june(10, "23:01"), touched: june(10, "23:00"), settings: { whenIdle, screensaverAfterMinutes: 1 }, expected: { shows: "calendar", lookAgainIn: minute } },
    { when: `${whenIdle}: a screensaver that starts before the night has it to wait for`, now: june(10, "21:40"), touched: june(10, "21:30"), settings: { whenIdle }, expected: { shows: "screensaver", lookAgainIn: 20 * minute } },
    { when: `${whenIdle}: as the night ends the calendar shows for the whole of the screensaver's time`, now: june(11, "06:00"), touched: june(10, "21:00"), settings: { whenIdle }, expected: { shows: "calendar", lookAgainIn: 10 * minute } },
    { when: `${whenIdle}: the screensaver starts that long after the end`, now: june(11, "06:10"), touched: june(10, "21:00"), settings: { whenIdle }, expected: { shows: "screensaver", lookAgainIn: (whenIdle === "both" ? 5 * hour + 50 * minute : 15 * hour + 50 * minute) } },
    { when: `${whenIdle}: a touch a minute before the end counts from the end too`, now: june(11, "06:09"), touched: june(11, "05:59"), settings: { whenIdle }, expected: { shows: "calendar", lookAgainIn: minute } },
    { when: `${whenIdle}: a touch after the end counts from itself`, now: june(11, "06:10"), touched: june(11, "06:05"), settings: { whenIdle }, expected: { shows: "calendar", lookAgainIn: 5 * minute } },
  ]),
  { when: "both: dark comes six hours after the end of the night, not after last evening's touch", now: june(11, "12:00") - 1, touched: june(10, "21:00"), expected: { shows: "screensaver", lookAgainIn: 1 } },
  { when: "both: at six hours after the end it is dark, until the next night ends", now: june(11, "12:00"), touched: june(10, "21:00"), expected: { shows: "dark", lookAgainIn: 18 * hour } },
  { when: "screensaver: it is not dark by day, however long nobody touches it", now: june(18, "21:59"), touched: june(10, "21:00"), settings: { whenIdle: "screensaver" }, expected: { shows: "screensaver", lookAgainIn: minute } },
  { when: "dark: as the night ends the calendar shows for the whole of the dark time", now: june(11, "06:00"), touched: june(10, "21:00"), settings: { whenIdle: "dark" }, expected: { shows: "calendar", lookAgainIn: 6 * hour } },
  { when: "dark: a display that was dark before the night shows the calendar as it ends", now: june(11, "06:00"), touched: june(10, "08:00"), settings: { whenIdle: "dark" }, expected: { shows: "calendar", lookAgainIn: 6 * hour } },
  { when: "dark: a display that goes dark after one idle minute by day does so at night", now: june(10, "23:01"), touched: june(10, "23:00"), settings: { whenIdle: "dark", darkAfterMinutes: 1 }, expected: { shows: "dark", lookAgainIn: 6 * hour + 59 * minute } },
  { when: "dark: a skipped hour is no part of the time after the night", now: afterSkip("14T06:00"), touched: beforeSkip("13T21:00"), settings: { whenIdle: "dark" }, expected: { shows: "calendar", lookAgainIn: 6 * hour } },
  { when: "dark: nor is a repeated one", now: winter("07T06:00"), touched: summer("06T21:00"), settings: { whenIdle: "dark" }, expected: { shows: "calendar", lookAgainIn: 6 * hour } },
  { when: "both: a night left out by the clocks ends nothing: a dark display stays dark", now: afterSkip("14T03:00"), touched: beforeSkip("13T18:00"), settings: { nightHours: { from: "02:15", to: "02:45", timezone } }, expected: { shows: "dark", lookAgainIn: 23 * hour + 45 * minute } },
];

for (const { when, now, touched, settings, hidden = false, serverAhead, expected } of [
  ...inEveryChoice.flatMap(({ when, settings, ...rest }) => everyChoice.map((whenIdle) => ({ ...rest, when: `${whenIdle}: ${when}`, settings: { whenIdle, ...settings } }))),
  ...byChoice,
]) {
  test(`what an idle wall display shows around its night hours, and when it looks again: ${when}`, () => {
    assert.deepEqual(idleShows({ now, lastTouch: touched, hidden, serverAhead, settings: { ...defaultIdleSettings, nightHours: tenToSix, ...settings } }), expected);
  });
}

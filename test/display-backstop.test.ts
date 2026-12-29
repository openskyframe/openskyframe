// When the kiosk session powers the screen off or up by itself (#405): one function of times, with a row for each rule.
// While the wall page is heard it decides first; this is what happens when it does not.
import assert from "node:assert/strict";
import { test } from "node:test";
import { backstopDecides, type BackstopMoment } from "../src/client/display-backstop.ts";

const seconds = 1_000;
const minutes = 60 * seconds;
const hours = 60 * minutes;
/** A time of day in Chicago, five hours behind UTC then, on a date of June 2027. */
const at = (time: string, date = 10) => Date.parse(`2027-06-${date}T${time}:00-05:00`);

const overnight = { from: "22:00", to: "06:30", timezone: "America/Chicago" };
/** A screen that is on, whose page was heard half a minute ago, with the defaults remembered, at noon. */
const usual: BackstopMoment = {
  sinceInput: 0, sinceHeard: 30 * seconds, now: at("12:00"), settings: { darkAfterMinutes: 360, nightHours: null }, savedIdleMinutes: 10, screen: "on", nightSince: false,
};

type Row = [what: string, moment: Partial<BackstopMoment>, decides: ReturnType<typeof backstopDecides>];
/** How long the page says nothing before the backstop takes the night hours over. */
const silentFor = 3 * minutes;
const silent = { sinceHeard: silentFor };
const night = { settings: { darkAfterMinutes: 360, nightHours: overnight }, ...silent };

/** Two minutes after the night hours, with the screen off since they began, by a page that says nothing any more. */
const morning: Partial<BackstopMoment> = { ...night, now: at("06:32"), sinceInput: 9 * hours, screen: "off by the page", nightSince: true };
/** The Monday after Chicago's clocks went forward: 6:30 comes an hour sooner than by the clock of the day before. */
const forward = (instant: string) => ({ ...morning, now: Date.parse(instant) });

const rows: Row[] = [
  ["one heartbeat of a hidden page that Firefox slows down is lost, 86 seconds after the last: that is no silence", { ...morning, sinceHeard: 172 * seconds }, undefined],
  ["the page is heard: not at the remembered dark time, which is the page's to act on", { sinceInput: 360 * minutes }, undefined],
  ["the page is heard: not a second before the margin has passed", { sinceInput: 362 * minutes - seconds }, undefined],
  ["the page is heard and did nothing: once the margin has passed", { sinceInput: 362 * minutes }, "power off"],
  ["the page is silent: not before the remembered dark time plus the margin", { ...silent, sinceInput: 362 * minutes - seconds }, undefined],
  ["the page is silent: at the remembered dark time plus the margin", { ...silent, sinceInput: 362 * minutes }, "power off"],
  ["the page was never heard, as with the server lost before it started: the same", { sinceHeard: undefined, sinceInput: 362 * minutes }, "power off"],
  ["the disconnected calendar page shows and is silent: the screen stays on while its picture is due", { sinceHeard: 6 * hours, sinceInput: 10 * minutes }, undefined],
  ["the same, just before six hours", { sinceHeard: 6 * hours, sinceInput: 360 * minutes - seconds }, undefined],
  ["another remembered dark time", { settings: { darkAfterMinutes: 1, nightHours: null }, sinceInput: 3 * minutes }, "power off"],
  ["Screensaver only: never", { ...silent, settings: { darkAfterMinutes: null, nightHours: null }, sinceInput: 72 * hours }, undefined],

  ["nothing remembered: not before the setup screen's saved time", { settings: undefined, sinceHeard: undefined, sinceInput: 10 * minutes - seconds }, undefined],
  ["nothing remembered: at the setup screen's saved time", { settings: undefined, sinceHeard: undefined, sinceInput: 10 * minutes }, "power off"],
  ["nothing remembered, and 0 saved on the setup screen: never", { settings: undefined, sinceHeard: undefined, savedIdleMinutes: 0, sinceInput: 72 * hours }, undefined],
  ["something remembered: the setup screen's 0 has no say", { savedIdleMinutes: 0, sinceInput: 362 * minutes }, "power off"],

  ["night hours, the page silent: not before 2 idle minutes and the margin", { ...night, now: at("23:00"), sinceInput: 4 * minutes - seconds }, undefined],
  ["night hours, the page silent: at 2 idle minutes and the margin", { ...night, now: at("23:00"), sinceInput: 4 * minutes }, "power off"],
  ["night hours are the page's while it is heard", { ...night, sinceHeard: silentFor - seconds, now: at("23:00"), sinceInput: 60 * minutes }, undefined],
  ["a screen idle for hours goes off as the night hours start", { ...night, now: at("22:00"), sinceInput: 2 * hours }, "power off"],
  ["and not a second before", { ...night, now: at("22:00") - seconds, sinceInput: 2 * hours }, undefined],
  ["input 1 minute before the start: left alone as they start", { ...night, now: at("22:00"), sinceInput: 1 * minutes }, undefined],
  ["the same input, 2 idle minutes after it", { ...night, now: at("22:01"), sinceInput: 2 * minutes }, undefined],
  ["the same input, 2 idle minutes and the margin after it", { ...night, now: at("22:03"), sinceInput: 4 * minutes }, "power off"],
  ["night hours that cross midnight, after it", { ...night, now: at("00:10", 11), sinceInput: 4 * minutes }, "power off"],
  ["night hours that cross midnight, at their last second", { ...night, now: at("06:30") - seconds, sinceInput: 4 * minutes }, "power off"],
  ["night hours that cross midnight, at their end", { ...night, now: at("06:30"), sinceInput: 4 * minutes }, undefined],
  ["hours within one day, inside", { ...night, settings: { darkAfterMinutes: 360, nightHours: { ...overnight, from: "13:00", to: "15:00" } }, now: at("14:00"), sinceInput: 4 * minutes }, "power off"],
  ["hours within one day, after", { ...night, settings: { darkAfterMinutes: 360, nightHours: { ...overnight, from: "13:00", to: "15:00" } }, now: at("22:30"), sinceInput: 4 * minutes }, undefined],
  ["night hours hold in every mode: Screensaver only", { ...night, settings: { darkAfterMinutes: null, nightHours: overnight }, now: at("23:00"), sinceInput: 4 * minutes }, "power off"],

  ["a screen that is off is not powered off again: by the page", { sinceInput: 400 * minutes, screen: "off by the page" }, undefined],
  ["a screen that is off is not powered off again: by the backstop", { ...night, now: at("23:00"), sinceInput: 9 * hours, screen: "off", nightSince: true }, undefined],
  ["the night hours end: a screen the backstop had off in them is powered up", { ...night, now: at("06:30"), sinceInput: 9 * hours, screen: "off", nightSince: true }, "power up"],
  ["the same when that is seen a few seconds late, with the page heard again", { ...night, sinceHeard: 0, now: at("06:30") + 5 * seconds, sinceInput: 9 * hours, screen: "off", nightSince: true }, "power up"],
  ["the same when the machine's clock is set from the night to the day", { ...night, now: at("15:00"), sinceInput: 10 * minutes, screen: "off", nightSince: true }, "power up"],
  ["one the page powered off is the page's to power up while it is heard", { ...morning, sinceHeard: silentFor - seconds }, undefined],
  ["and the backstop's once the page has been silent for long enough: the night hours are over", { ...morning, sinceHeard: silentFor }, "power up"],
  ["dark on its idle time at 21:00, six hours after a touch at 15:00, night hours from 22:00, Firefox hung at 02:00: lit at 06:30", { ...morning, now: at("06:30"), sinceInput: 15.5 * hours, sinceHeard: 4.5 * hours }, "power up"],
  ["the same a second before", { ...morning, now: at("06:30") - seconds, sinceInput: 15.5 * hours, sinceHeard: 4.5 * hours }, undefined],
  ["the same with a page that was never heard since the session started", { ...morning, sinceHeard: undefined }, "power up"],
  ["and not a second before they are over, however long the page is silent", { ...morning, now: at("06:30") - seconds, sinceHeard: 8 * hours }, undefined],
  ["nor in the middle of the night, as the server is lost", { ...morning, now: at("02:00"), sinceHeard: silentFor }, undefined],
  ["one the page powered off on its idle time, with no night hours since, stays off with the page silent: as the server is lost in the afternoon", { ...morning, now: at("16:00"), nightSince: false }, undefined],
  ["the same just after the night hours", { ...morning, nightSince: false }, undefined],
  ["the same with no night hours at all", { ...silent, sinceInput: 9 * hours, screen: "off by the page" }, undefined],
  ["night hours that were taken away since end no dark", { ...silent, sinceInput: 9 * hours, screen: "off by the page", nightSince: true }, undefined],
  ["one powered off in the afternoon stays off that day", { ...night, now: at("16:00"), sinceInput: 7 * hours, screen: "off" }, undefined],
  ["the end of the night is the household's, on the date its clocks go forward: 6:30 there is 11:30 UTC, not before", forward("2027-03-14T11:29:59Z"), undefined],
  ["and at that moment", forward("2027-03-14T11:30:00Z"), "power up"],
  ["the day before it was 12:30 UTC, not before", forward("2027-03-13T12:29:59Z"), undefined],
  ["and at that moment, too", forward("2027-03-13T12:30:00Z"), "power up"],

  ["with no night hours a screen stays off", { ...silent, sinceInput: 30 * hours, screen: "off" }, undefined],
];

for (const [what, moment, decides] of rows) {
  test(`the backstop: ${what}`, () => assert.equal(backstopDecides({ ...usual, ...moment }), decides));
}

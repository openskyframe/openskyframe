// When the kiosk session powers the screen off or up by itself (#405): one function of times, with a row for each rule.
// While the wall page is heard it decides first; this is what happens when it does not.
import assert from "node:assert/strict";
import { test } from "node:test";
import { backstopDecides, type BackstopMoment } from "../src/client/display-backstop.ts";

const seconds = 1_000;
const minutes = 60 * seconds;
const hours = 60 * minutes;
const at = (time: string) => { const [hour, minute] = time.split(":").map(Number) as [number, number]; return hour * hours + minute * minutes; };

const overnight = { from: "22:00", to: "06:30" };
/** A screen that is on, whose page was heard half a minute ago, with the defaults remembered, at noon. */
const usual: BackstopMoment = {
  sinceInput: 0, sinceHeard: 30 * seconds, timeOfDay: at("12:00"), settings: { darkAfterMinutes: 360, nightHours: null }, savedIdleMinutes: 10, screen: "on",
};

type Row = [what: string, moment: Partial<BackstopMoment>, decides: ReturnType<typeof backstopDecides>];
const silent = { sinceHeard: 2 * minutes };
const night = { settings: { darkAfterMinutes: 360, nightHours: overnight }, ...silent };

const rows: Row[] = [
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

  ["night hours, the page silent: not before 2 idle minutes and the margin", { ...night, timeOfDay: at("23:00"), sinceInput: 4 * minutes - seconds }, undefined],
  ["night hours, the page silent: at 2 idle minutes and the margin", { ...night, timeOfDay: at("23:00"), sinceInput: 4 * minutes }, "power off"],
  ["night hours are the page's while it is heard", { ...night, sinceHeard: 2 * minutes - seconds, timeOfDay: at("23:00"), sinceInput: 60 * minutes }, undefined],
  ["a screen idle for hours goes off as the night hours start", { ...night, timeOfDay: at("22:00"), sinceInput: 2 * hours }, "power off"],
  ["and not a second before", { ...night, timeOfDay: at("22:00") - seconds, sinceInput: 2 * hours }, undefined],
  ["input 1 minute before the start: left alone as they start", { ...night, timeOfDay: at("22:00"), sinceInput: 1 * minutes }, undefined],
  ["the same input, 2 idle minutes after it", { ...night, timeOfDay: at("22:01"), sinceInput: 2 * minutes }, undefined],
  ["the same input, 2 idle minutes and the margin after it", { ...night, timeOfDay: at("22:03"), sinceInput: 4 * minutes }, "power off"],
  ["night hours that cross midnight, after it", { ...night, timeOfDay: at("00:10"), sinceInput: 4 * minutes }, "power off"],
  ["night hours that cross midnight, at their last second", { ...night, timeOfDay: at("06:30") - seconds, sinceInput: 4 * minutes }, "power off"],
  ["night hours that cross midnight, at their end", { ...night, timeOfDay: at("06:30"), sinceInput: 4 * minutes }, undefined],
  ["hours within one day, inside", { ...night, settings: { darkAfterMinutes: 360, nightHours: { from: "13:00", to: "15:00" } }, timeOfDay: at("14:00"), sinceInput: 4 * minutes }, "power off"],
  ["hours within one day, after", { ...night, settings: { darkAfterMinutes: 360, nightHours: { from: "13:00", to: "15:00" } }, timeOfDay: at("22:30"), sinceInput: 4 * minutes }, undefined],
  ["night hours hold in every mode: Screensaver only", { ...night, settings: { darkAfterMinutes: null, nightHours: overnight }, timeOfDay: at("23:00"), sinceInput: 4 * minutes }, "power off"],

  ["a screen that is off is not powered off again: by the page", { sinceInput: 400 * minutes, screen: "off by the page" }, undefined],
  ["a screen that is off is not powered off again: by the backstop", { ...night, timeOfDay: at("23:00"), sinceInput: 9 * hours, screen: { offFor: 1 * hours } }, undefined],
  ["the night hours end: a screen the backstop powered off in them is powered up", { ...night, timeOfDay: at("06:30"), sinceInput: 9 * hours, screen: { offFor: 8 * hours } }, "power up"],
  ["the same when that is seen a few seconds late, with the page heard again", { ...night, sinceHeard: 0, timeOfDay: at("06:30") + 5 * seconds, sinceInput: 9 * hours, screen: { offFor: 8 * hours } }, "power up"],
  ["the same for one powered off before they started", { ...night, timeOfDay: at("06:30"), sinceInput: 20 * hours, screen: { offFor: 14 * hours } }, "power up"],
  ["one the page powered off is the page's to power up", { ...night, timeOfDay: at("06:30"), sinceInput: 9 * hours, screen: "off by the page" }, undefined],
  ["one powered off in the afternoon stays off that day", { ...night, timeOfDay: at("16:00"), sinceInput: 7 * hours, screen: { offFor: 1 * hours } }, undefined],
  ["with no night hours a screen stays off", { ...silent, sinceInput: 30 * hours, screen: { offFor: 24 * hours } }, undefined],
];

for (const [what, moment, decides] of rows) {
  test(`the backstop: ${what}`, () => assert.equal(backstopDecides({ ...usual, ...moment }), decides));
}

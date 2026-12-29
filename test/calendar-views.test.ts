// Request-level tests of the calendar views of a wall display (#81): the calendar's address, what it shows, and the
// snapshot reply for the view it names.
import assert from "node:assert/strict";
import { test } from "node:test";
import { headingFormClasses, mostHeadingNeeds, toolbarHeadingHookValues, wallHooks } from "../src/browser/wall-markup.ts";
import { stylesheet } from "../src/stylesheet.ts";
import { headingNeeds } from "../src/browser/calendar-heading.ts";
import { seriesHousehold, withoutReturnAddress } from "./series-fixture.ts";

test("a calendar address with an unknown view value is answered with the month view it is answered with today", async (t) => {
  const { send, wall } = await seriesHousehold(t);
  const page = async (address: string) => {
    const response = await send(address, wall);
    assert.equal(response.status, 200, address);
    return withoutReturnAddress(await response.text());
  };
  // The household date is January 4, 2027.
  const currentMonth = await page("/wall/calendar");
  const june = await page("/wall/calendar?month=2027-06");
  assert.match(currentMonth, /<h1 aria-label="January 2027"/);
  assert.match(june, /<h1 aria-label="June 2027"/);

  for (const view of ["fortnight", "", "Month", "month", "week%00", "%3Cscript%3E"]) {
    assert.equal(await page(`/wall/calendar?view=${view}`), currentMonth, view);
    assert.equal(await page(`/wall/calendar?view=${view}&month=2027-06`), june, view);
    assert.equal(await page(`/wall/calendar?month=2027-06&view=${view}`), june, view);
    assert.equal(await page(`/wall/calendar?view=${view}&month=2027-13`), currentMonth, view);
  }
});

test("a snapshot request with an unknown view value is answered with the reply for the month view it is answered with today", async (t) => {
  const { send, wall } = await seriesHousehold(t);
  const reply = async (address: string) => {
    const response = await send(address, wall);
    assert.equal(response.status, 200, address);
    return response.text();
  };
  const currentMonth = await reply("/wall/snapshot");
  const june = await reply("/wall/snapshot?month=2027-06");
  assert.equal(JSON.parse(currentMonth).month, "2027-01");
  assert.equal(JSON.parse(june).month, "2027-06");

  for (const view of ["fortnight", "", "Month", "month"]) {
    assert.equal(await reply(`/wall/snapshot?view=${view}`), currentMonth, view);
    assert.equal(await reply(`/wall/snapshot?view=${view}&month=2027-06`), june, view);
  }
});

test("each calendar view's heading carries its shorter forms, which name the same dates, and is named by its full form, and the years of a week's and an agenda's figures are marked, for a receipt beside them", async (t) => {
  const { send, wall } = await seriesHousehold(t);
  const headingOf = async (address: string) => (await (await send(address, wall)).text()).match(/<h1 [^>]*>[\s\S]*?<\/h1>/)?.[0];
  const year = (figures: string) => `<span class="heading-year">/${figures}</span>`;
  const forms = (full: string, ...shorter: string[]) => [full, ...shorter].map((form, index) =>
    `<span class="${headingFormClasses[index]}">${form}</span>`).join("");
  const cases = [
    ["/wall/calendar?month=2027-09", "September 2027", ["Sep 2027"]],
    ["/wall/calendar?view=week&date=2027-09-01", "August 29 – September 4, 2027", ["Aug 29 – Sep 4, 2027", `8/29 – 9/4${year("27")}`]],
    ["/wall/calendar?view=week&date=2027-12-31", "December 26, 2027 – January 1, 2028", ["Dec 26, 2027 – Jan 1, 2028", `12/26${year("27")} – 1/1${year("28")}`]],
    ["/wall/calendar?view=day&date=2027-09-29", "Wednesday, September 29, 2027", ["Wed, Sep 29, 2027", "9/29/27"]],
    ["/wall/calendar?view=agenda&date=2027-12-15", "December 15, 2027 – January 11, 2028", ["Dec 15, 2027 – Jan 11, 2028", `12/15${year("27")} – 1/11${year("28")}`]],
  ] as const;
  for (const [address, full, shorter] of cases) {
    const needs = ` ${wallHooks.headingNeeds}="${headingNeeds(full)}"`
      + (shorter.length > 1 ? ` ${wallHooks.shortHeadingNeeds}="${headingNeeds(shorter[0])}"` : "");
    assert.equal(await headingOf(address), `<h1 aria-label="${full}"${needs}>${forms(full, ...shorter)}</h1>`, address);
  }
});

test("a heading form's width is taken in half ems, rounded up, from the widest of the fonts measured, and every width a heading can carry has its rule", () => {
  // "9/29/27": five figures of 0.696 em and two slashes of 0.415 em, 4.31 em in all.
  assert.equal(headingNeeds("9/29/27"), 9);
  assert.equal(headingNeeds("€"), 3);
  assert.equal(headingNeeds("W".repeat(100)), mostHeadingNeeds);
  for (const [name, values] of Object.entries(toolbarHeadingHookValues)) {
    for (const value of values) assert.ok(stylesheet.includes(`[${name}="${value}"]`), `${name}="${value}"`);
  }
});

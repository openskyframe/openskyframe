// Request-level tests of the calendar views of a wall display (#81): the calendar's address, what it shows, and the
// snapshot reply for the view it names.
import assert from "node:assert/strict";
import { test } from "node:test";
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
  assert.match(currentMonth, /<h1>January 2027<\/h1>/);
  assert.match(june, /<h1>June 2027<\/h1>/);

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

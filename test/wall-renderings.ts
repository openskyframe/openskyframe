import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mock } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { disconnectedMonthPage } from "../src/month-view.ts";

const origin = "https://192.168.50.20:8443";
const password = "window garden night lamp";
const dentist = "3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b";
const eventQuery = `event=${dentist}&month=2027-06`;
const lesson = "5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e";
const occurrenceQuery = `event=${lesson}&month=2027-07&occurrence=2027-07-14`;

/** Removes what differs between two runs on purpose: script text, and the two values the server draws at random. */
function comparable(page: string) {
  return page
    .replace(/(<script(?![^>]*\ssrc=)[^>]*>)[\s\S]*?(<\/script>)/g, "$1$2")
    .replace(/(name="requestId" value=")[0-9a-f-]{36}"/, '$1random"')
    .replace(/(<output[^>]*><code>)[A-F0-9-]{14}(<\/code>)/, "$1RANDOM$2");
}

/**
 * Every wall page and every kind of snapshot reply, for one fixed household on one fixed day,
 * each exactly as the server sends it apart from what `comparable` removes.
 */
export async function wallRenderings() {
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 5, 10, 17) });
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  const app = openAdministration({ directory, origin });
  try {
    const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
    const post = (path: string, fields: Record<string, string>, cookie = "") => app.handle(new Request(origin + path, {
      method: "POST",
      headers: { Origin: origin, Cookie: cookie },
      body: new URLSearchParams(fields),
    }));
    const cookie = (response: Response) => response.headers.get("set-cookie")?.split(";")[0] ?? "";
    const pages: Record<string, string> = {};
    const replies: Record<string, string> = {};
    const page = async (name: string, response: Response | Promise<Response>, status = 200) => {
      const sent = await response;
      assert.equal(sent.status, status, name);
      pages[name] = comparable(await sent.text());
    };
    const reply = async (name: string, query: string) => {
      const sent = await send("/wall/snapshot?" + query, wall);
      assert.equal(sent.status, 200, name);
      replies[name] = await sent.text();
    };

    await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
    const admin = cookie(await post("/sign-in", { password }));
    await page("connect", send("/wall"));
    await page("display-access-required", send("/wall/calendar"), 403);
    const wall = cookie(await post("/wall/connect", { serverUrl: origin + "/" }));
    const waiting = await send("/wall", wall);
    const waitingPage = await waiting.clone().text();
    await page("pairing-code", waiting);
    await post("/admin/displays", { code: waitingPage.match(/<code>([A-F0-9-]+)<\/code>/)?.[1] ?? "" }, admin);
    await post("/admin/calendar", { visibility: "public", wallEditing: "on" }, admin);

    const database = new DatabaseSync(join(directory, "household.sqlite3"));
    try {
      database.exec(`
        INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
        VALUES ('${dentist}', 'timed', '2027-06-10T19:00:00.000Z', '2027-06-10T20:00:00.000Z',
                'Dentist & "checkup"', 'Bring <forms>', 'Main Street', 'America/Chicago'),
               ('7a1c9d2e-0b3f-4c5d-8e6f-2a3b4c5d6e7f', 'all-day', '2027-06-21', '2027-06-22', 'School holiday', '', '', NULL);
        -- Two series, both from July 2027 so that June shows single events only: a lesson on Mondays and Wednesdays
        -- from 4:00 PM to 5:00 PM in America/Chicago until July 21, and a birthday every year.
        INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone,
          recurrence_frequency, recurrence_weekdays, recurrence_end_date, recurrence_count)
        VALUES ('${lesson}', 'timed', '2027-07-05T21:00:00.000Z', '2027-07-05T22:00:00.000Z',
                'Piano lesson', 'Bring the blue book', '', 'America/Chicago', 'weekly', 'monday,wednesday', '2027-07-21', NULL),
               ('9c8b7a6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d', 'all-day', '2027-07-10', '2027-07-11', 'Birthday', '', '', NULL,
                'yearly', NULL, NULL, NULL);
      `);
    } finally {
      database.close();
    }

    await page("month-view", send("/wall/calendar?month=2027-06", wall));
    await page("add-form", send("/wall/events/new?month=2027-06", wall));
    await page("edit-form", send("/wall/events/edit?" + eventQuery, wall));
    await page("edit-form-after-stale-save", post("/wall/events/edit?" + eventQuery, {
      month: "2027-06", event: dentist, revision: "out-of-date", kind: "timed", title: "Dentist, moved",
      location: "Main Street", notes: "", timezone: "America/Chicago", startsAt: "2027-06-11T14:00", endsAt: "2027-06-11T15:00",
    }, wall), 409);
    await page("delete-confirmation", send("/wall/events/delete?" + eventQuery, wall));
    await page("delete-confirmation-after-stale-delete", post("/wall/events/delete?" + eventQuery, {
      month: "2027-06", event: dentist, revision: "out-of-date",
    }, wall), 409);
    await page("event-details", send("/wall/events/view?" + eventQuery, wall));
    await page("month-view-with-series", send("/wall/calendar?month=2027-07", wall));
    await page("occurrence-details", send("/wall/events/view?" + occurrenceQuery, wall));
    await page("add-form-after-refused-series", post("/wall/events", {
      month: "2027-07", requestId: "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a", kind: "timed", title: "Rent", location: "", notes: "",
      timezone: "America/Chicago", startsAt: "2027-07-31T09:00", endsAt: "2027-07-31T09:30",
      repeats: "monthly", weekdays: "friday", ends: "after-count", endDate: "", count: "1000",
    }, wall), 400);
    pages["disconnected-calendar"] = comparable(disconnectedMonthPage("the page's script"));

    await reply("no-event", "month=2027-06");
    await reply("event-current", eventQuery + "&revision=initial");
    await reply("event-changed", eventQuery + "&revision=out-of-date");
    await reply("event-missing", "event=00000000-0000-4000-8000-000000000000&month=2027-06&revision=initial");
    await reply("occurrence-current", occurrenceQuery + "&revision=initial");
    await reply("occurrence-changed", occurrenceQuery + "&revision=out-of-date");
    // A series asked about with no occurrence, and on a date on which it has none.
    await reply("occurrence-missing-without-a-date", `event=${lesson}&month=2027-07&revision=initial`);
    await reply("occurrence-missing-on-another-date", `event=${lesson}&month=2027-07&occurrence=2027-07-13&revision=initial`);

    // One occurrence of the lesson: its form and its cancellation, each as opened and as answered to a post that is out of date.
    const occurrenceChange = occurrenceQuery + "&scope=occurrence";
    const stale = { month: "2027-07", event: lesson, revision: "out-of-date", occurrence: "2027-07-14", scope: "occurrence" };
    await page("occurrence-form", send("/wall/events/edit?" + occurrenceChange, wall));
    await page("occurrence-form-after-stale-save", post("/wall/events/edit?" + occurrenceChange, {
      ...stale, title: "Piano lesson, moved", location: "Room 2", notes: "", startsAt: "2027-07-15T16:30", endsAt: "2027-07-15T17:30",
    }, wall), 409);
    await page("occurrence-cancellation", send("/wall/events/delete?" + occurrenceChange, wall));
    await page("occurrence-cancellation-after-stale-cancellation", post("/wall/events/delete?" + occurrenceChange, stale, wall), 409);
    // Two recurrence exceptions, stored after everything above was rendered: the lesson of Wednesday July 7 is held
    // as a recital at 6:30 PM on Thursday July 8, and the lesson of Monday July 19 is cancelled.
    const exceptions = new DatabaseSync(join(directory, "household.sqlite3"));
    try {
      exceptions.exec(`
        INSERT INTO native_calendar_recurrence_exceptions (series_id, original_date, cancelled, starts_at, ends_at, title, notes, location)
        VALUES ('${lesson}', '2027-07-07', 0, '2027-07-08T23:30:00.000Z', '2027-07-09T01:00:00.000Z', 'Recital', '', 'Town hall'),
               ('${lesson}', '2027-07-19', 1, NULL, NULL, NULL, NULL, NULL);
      `);
    } finally {
      exceptions.close();
    }
    await page("month-view-with-recurrence-exceptions", send("/wall/calendar?month=2027-07", wall));
    await page("changed-occurrence-details", send(`/wall/events/view?event=${lesson}&month=2027-07&occurrence=2027-07-07`, wall));
    await reply("occurrence-missing-after-cancellation", `event=${lesson}&month=2027-07&occurrence=2027-07-19&revision=initial`);
    await post("/admin/calendar", { visibility: "busy-only", wallEditing: "on" }, admin);
    await reply("event-restricted", eventQuery + "&revision=initial");
    return { pages, replies };
  } finally {
    app.close();
    rmSync(directory, { recursive: true, force: true });
    mock.timers.reset();
  }
}

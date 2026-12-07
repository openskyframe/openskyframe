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
    pages["disconnected-calendar"] = comparable(disconnectedMonthPage("the page's script"));

    await reply("no-event", "month=2027-06");
    await reply("event-current", eventQuery + "&revision=initial");
    await reply("event-changed", eventQuery + "&revision=out-of-date");
    await reply("event-missing", "event=00000000-0000-4000-8000-000000000000&month=2027-06&revision=initial");
    await post("/admin/calendar", { visibility: "busy-only", wallEditing: "on" }, admin);
    await reply("event-restricted", eventQuery + "&revision=initial");
    return { pages, replies };
  } finally {
    app.close();
    rmSync(directory, { recursive: true, force: true });
    mock.timers.reset();
  }
}

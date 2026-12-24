// PROTOTYPE, throwaway (see serve.ts). Copied from ../liquid-glass-328/household.ts. Invented household, scratch database: no real people or data.
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { openAdministration } from "../../src/administration.ts";

/** Thursday June 10, 2027, 12:20 PM in America/Chicago: the server's clock stands still here. */
export const now = Date.UTC(2027, 5, 10, 17, 20);
const origin = "https://127.0.0.1";
const password = "prototype only, wipe me";

export const profiles = [["maren", "Maren", "teal"], ["otis", "Otis", "rose"], ["juno", "Juno", "violet"], ["wim", "Grandpa Wim", "clay"]];

// [first day, start and end in Chicago time or null for all day, title, who, days]
type Fixture = [day: string, hours: [string, string] | null, title: string, who: string[], days?: number];
export const events: Fixture[] = [
  ["05-31", ["16:00", "17:00"], "Library run", ["juno"]],
  ["06-01", ["15:30", "16:30"], "Clarinet", ["juno"]],
  ["06-02", ["18:00", "19:15"], "Climbing club", ["otis"]],
  ["06-03", null, "Compost pickup", []],
  ["06-04", ["19:00", "21:00"], "Film night", ["maren", "otis"]],
  ["06-05", ["09:00", "11:00"], "Farmers' market", ["maren"]],
  ["06-07", ["08:30", "09:15"], "Boiler service", []],
  ["06-08", ["15:30", "16:30"], "Clarinet", ["juno"]],
  ["06-08", ["18:30", "20:00"], "Parents' evening", ["maren"]],
  ["06-09", null, "Wim visits", ["wim"], 3],
  ["06-10", ["07:00", "07:30"], "Bins out", []],
  ["06-10", ["08:15", "08:45"], "Bike to school", ["juno"]],
  ["06-10", ["12:00", "13:00"], "Lunch on the porch", []],
  ["06-10", ["15:45", "16:30"], "Dentist", []],
  ["06-11", ["10:00", "11:00"], "Vet: Biscuit", []],
  ["06-11", ["18:00", "20:30"], "Pizza on the porch", []],
  ["06-12", null, "Lake day", ["maren", "otis", "juno"]],
  ["06-14", ["17:00", "18:00"], "Football", ["otis"]],
  ["06-15", ["15:30", "16:30"], "Clarinet", ["juno"]],
  ["06-16", ["18:00", "19:15"], "Climbing club", ["otis"]],
  ["06-17", null, "Compost pickup", []],
  ["06-18", null, "Last day of school", ["juno", "otis"]],
  ["06-20", ["11:00", "14:00"], "Brunch at Ida's", ["maren"]],
  ["06-21", null, "Pottery camp", ["juno"], 5],
  ["06-22", ["09:00", "09:30"], "Car inspection", ["maren"]],
  ["06-24", ["14:00", "15:00"], "Eye test", ["wim"]],
  ["06-26", ["16:00", "19:00"], "Otis turns 12", ["otis"]],
  ["06-28", ["17:00", "18:00"], "Football", ["otis"]],
  ["06-30", ["19:30", "21:00"], "Book circle", ["maren"]],
];

const uuid = (kind: number, index: number) => `0000${kind}000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const instant = (day: string, hour: string) => new Date(`2027-${day}T${hour}:00-05:00`).toISOString();

/** The real application on a scratch database in `directory`, with a paired wall display. */
export async function household(directory: string) {
  const app = openAdministration({ directory, origin });
  const post = (path: string, fields: Record<string, string>, cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  const cookieOf = (response: Response) => response.headers.get("set-cookie")?.split(";")[0] ?? "";
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = cookieOf(await post("/sign-in", { password }));
  const wall = cookieOf(await post("/wall/connect", { serverUrl: origin + "/" }));
  const get = (path: string, headers: Record<string, string> = {}) =>
    app.handle(new Request(origin + path, { headers: { ...headers, Cookie: wall } }));
  const code = (await (await get("/wall")).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1] ?? "";
  await post("/admin/displays", { code }, admin);
  await post("/admin/calendar", { visibility: "public", wallEditing: "on" }, admin);

  const database = new DatabaseSync(join(directory, "household.sqlite3"));
  const profileId = (key: string) => uuid(1, profiles.findIndex(([each]) => each === key) + 1);
  for (const [index, [key, name, colour]] of profiles.entries()) {
    database.prepare("INSERT INTO household_profiles (id, name, colour, position) VALUES (?, ?, ?, ?)").run(profileId(key), name, colour, index);
  }
  for (const [index, [day, hours, title, who, days = 1]] of events.entries()) {
    const id = uuid(2, index + 1);
    const after = new Date(Date.parse(`2027-${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    const [starts, ends] = hours ? hours.map((hour) => instant(day, hour)) : [`2027-${day}`, after];
    database.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
      VALUES (?, ?, ?, ?, ?, '', '', ?)`).run(id, hours ? "timed" : "all-day", starts, ends, title, hours ? "America/Chicago" : null);
    for (const key of who) database.prepare("INSERT INTO native_calendar_event_profiles (event_id, profile_id) VALUES (?, ?)").run(id, profileId(key));
  }
  database.close();
  return { get, close: () => app.close() };
}

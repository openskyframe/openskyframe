// PROTOTYPE, THROWAWAY. Not production code: do not import it from src/, and do not merge it into main.
//
// The question (issue #324): what should the one built-in screensaver look like?
//
// Three screensavers over the real wall calendar page, on its own route, switched by `?variant=`:
//   A  Glitch          the picture slips, tears and smears, then settles
//   B  Mirror          mirror lines, still water, turning panels and a kaleidoscope made of the month
//   C  Falling pieces  events and dates come loose, pile up, and are dealt back in date order
// Also `?theme=light|dark`, `?effects=full|reduced`, `?speed=1|4`, `?bar=hidden` and `?at=<seconds into the show>`.
//
// Run from the repo root:  node prototype/screensaver-324/serve.ts
//
// The page is the application's own, rendered by the real application on a scratch database removed on exit. Each
// screensaver is a module that sees a canvas and data, never the page (contract: calendar.js). host.js stands in for
// the wall page's trusted side: it starts and stops them and absorbs the waking input.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { events, household, now, profiles } from "./household.ts";

const port = 4324;
const own = ["host.js", "host.css", "calendar.js", "glitch.js", "mirror.js", "falling.js"];
const kept = ["variant", "theme", "effects", "speed", "bar", "at"];

/** The calendar view on screen as structured data (#321): June 2027, as the month page shows it. */
function calendarData() {
  const clock = (hour: string) => {
    const [h, m] = hour.split(":");
    return `${Number(h) % 12 || 12}:${m} ${Number(h) < 12 ? "AM" : "PM"}`;
  };
  const days = Array.from({ length: 35 }, (_, index) => {
    const day = index - 1; // June 1, 2027 is a Tuesday
    const weekend = index % 7 === 0 || index % 7 === 6;
    if (day < 1 || day > 30) return { date: null, day: null, weekend, today: false, events: [], more: 0 };
    const date = `2027-06-${String(day).padStart(2, "0")}`;
    const all = events
      .map(([first, hours, title, who, length = 1], at) => ({ first, hours, title, who, length, at }))
      .filter(({ first, length }) => {
        const offset = (Date.parse(date) - Date.parse("2027-" + first)) / 86_400_000;
        return offset >= 0 && offset < length;
      })
      .sort((a, b) => (a.hours?.[0] ?? "").localeCompare(b.hours?.[0] ?? ""))
      .map(({ hours, title, who, at }) => ({
        id: `${at}:${date}`, title, allDay: !hours, time: hours ? hours.map(clock).join(" – ") : "All day", profiles: profiles.map(([key]) => key).filter((key) => who.includes(key)),
      }));
    const shown = all.length > 3 ? 2 : all.length;
    return { date, day, weekend, today: day === 10, events: all.slice(0, shown), more: all.length - shown };
  });
  return {
    view: "month", title: "June 2027", weekdays: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], days,
    profiles: profiles.map(([id, name, colour]) => ({ id, name, colour })),
    now: { instant: now, time: "12:20 PM", date: "Thursday, June 10" },
  };
}

mock.timers.enable({ apis: ["Date"], now });
const directory = mkdtempSync(join(tmpdir(), "PROTOTYPE-wipe-me-screensaver-"));
const home = await household(directory);

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
  const send = (status: number, headers: Record<string, string>, body?: string) => {
    response.writeHead(status, { "Cache-Control": "no-store", ...headers });
    response.end(body);
  };
  try {
    // Read-only: a form on the page does nothing.
    if (request.method !== "GET") return send(204, {});
    if (url.pathname === "/") return send(302, { Location: "/wall/calendar" + url.search });
    const file = own.find((name) => url.pathname === "/prototype/" + name);
    if (file) {
      return send(200, { "Content-Type": file.endsWith(".js") ? "text/javascript" : "text/css" }, readFileSync(new URL(file, import.meta.url), "utf8"));
    }
    if (url.pathname !== "/styles.css" && !url.pathname.startsWith("/wall")) return send(404, {});
    const isPage = String(request.headers.accept ?? "").includes("text/html");
    const asked = new URLSearchParams(url.search);
    for (const name of kept) asked.delete(name);
    const answer = await home.get(url.pathname + (asked.size ? "?" + asked : ""), { Accept: String(request.headers.accept ?? "*/*") });
    const headers: Record<string, string> = { "Content-Type": answer.headers.get("content-type") ?? "text/plain" };
    const location = answer.headers.get("location");
    if (location) headers.Location = location;
    let body = await answer.text();
    // Only the month page of June 2027 gets a screensaver: another page of the wall is itself, without one.
    if (isPage && body.includes('data-paired-calendar="2027-06"')) {
      const theme = url.searchParams.get("theme") === "dark" ? "dark" : "light";
      const effects = url.searchParams.get("effects") === "reduced" ? "reduced" : "full";
      const data = JSON.stringify(calendarData()).replaceAll("<", "\\u003c");
      body = body
        .replace(/<html [^>]*>/, `<html lang="en" data-theme="${theme}" data-effects="${effects}">`)
        .replace("</head>", `<link rel="stylesheet" href="/prototype/host.css"><script type="application/json" id="proto-data">${data}</script>`
          + '<script type="module" src="/prototype/host.js"></script></head>');
    }
    send(answer.status, headers, body);
  } catch (error) {
    console.error(error);
    send(500, {}, "The prototype failed: see its terminal.");
  }
});
server.listen(port, "127.0.0.1", () => {
  console.log(`PROTOTYPE screensaver (#324): http://127.0.0.1:${port}/?variant=A   (Ctrl+C stops it)`);
});
function stop() {
  server.close();
  server.closeAllConnections();
  home.close();
  rmSync(directory, { recursive: true, force: true });
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

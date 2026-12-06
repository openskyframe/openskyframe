import { wallScriptPath } from "./wall-view.ts";

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const monthLabel = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "long", timeZone: "UTC" });
const calendarPath = "/wall/calendar";
const monthPattern = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/;

function monthLink(date: Date, label: string) {
  const month = date.toISOString().slice(0, 7);
  return monthPattern.test(month) ? `<a href="${calendarPath}?month=${month}">${label}</a>` : "";
}

function dayCell(date: Date, month: number, today: string) {
  if (date.getUTCMonth() !== month) return '<td class="outside"></td>';
  const isoDate = date.toISOString().slice(0, 10);
  const current = isoDate === today ? ' aria-current="date"' : "";
  return `<td><time${current} datetime="${isoDate}">${date.getUTCDate()}</time></td>`;
}

export function monthPage(timezone: string, requestedMonth: string | null) {
  const today = new Intl.DateTimeFormat("sv-SE", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
  const period = requestedMonth && monthPattern.test(requestedMonth)
    ? requestedMonth : today.slice(0, 7);
  // Dates in the grid are calendar dates. UTC arithmetic keeps days independent of DST and the server's timezone.
  const firstDay = new Date(`${period}-01T00:00:00Z`);
  const year = firstDay.getUTCFullYear();
  const month = firstDay.getUTCMonth();
  const offset = firstDay.getUTCDay();
  const dayCount = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const weeks = Array.from({ length: Math.ceil((offset + dayCount) / 7) }, (_, week) => {
    const days = weekdays.map((_, weekday) => {
      const date = new Date(Date.UTC(year, month, week * 7 + weekday - offset + 1));
      return dayCell(date, month, today);
    });
    return `<tr>${days.join("")}</tr>`;
  });
  const title = monthLabel.format(firstDay);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <script src="${wallScriptPath}" defer></script>
  <title>${title} · OpenSkyframe</title>
  <style>
    :root { color: #142638; background: #e5eff8; font: 16px/1.4 system-ui, sans-serif; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100dvh; padding: clamp(10px, 2.4vw, 36px);
      background: radial-gradient(ellipse at 12% 16%, #bdd2f8, transparent 60%),
        radial-gradient(ellipse at 90% 85%, #c5e9e5, transparent 54%); }
    main { width: min(100%, 1640px); margin: auto; }
    header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px;
      padding: clamp(12px, 2vw, 26px); border: 1px solid #fff; border-radius: 22px;
      background: #f8fbffae; backdrop-filter: blur(20px) saturate(145%);
      box-shadow: inset 0 1px #fff, 0 10px 34px #28466d24; }
    h1 { margin: 0; font-size: clamp(24px, 4vw, 46px); letter-spacing: -.035em; line-height: 1.1; }
    nav { display: flex; flex-wrap: wrap; gap: 6px; }
    nav a { display: inline-flex; align-items: center; min-height: 44px; padding: 0 12px;
      border: 1px solid #7c98b8; border-radius: 100px; background: #fcfdffe6; color: #173e68;
      font-weight: 650; text-decoration: none; box-shadow: inset 0 1px #fff, 0 3px 8px #28466d1a; }
    nav a:hover { background: #ecf5ff; }
    nav a:focus-visible { outline: 3px solid #2973af; outline-offset: 2px; }
    .calendar { overflow: hidden; margin-top: 16px; border: 1px solid #a9bacb; border-radius: 18px; background: #fcfdff; }
    table { width: 100%; table-layout: fixed; border-collapse: collapse; }
    th { padding: 10px 2px; color: #334f69; background: #edf3f9; font-size: .875rem; }
    th:first-child, th:last-child { text-decoration: underline; text-underline-offset: .25em; }
    td { height: clamp(45px, 11vh, 132px); padding: clamp(2px, 1vw, 12px); vertical-align: top; border-top: 1px solid #c3d1df; }
    td + td { border-left: 1px solid #c3d1df; }
    .outside { background: #eef3f8; }
    time { display: grid; place-items: center; width: 1.75em; aspect-ratio: 1; font-variant-numeric: tabular-nums; }
    time[aria-current] { border-radius: 50%; background: #1e4e83; color: #fff; font-weight: 750; }
    .empty { margin: 0; padding: 12px 16px; border-top: 1px solid #c3d1df; color: #405a72; }
    @media (prefers-reduced-transparency: reduce) { header { background: #f8fbff; backdrop-filter: none; } }
  </style>
</head>
<body>
  <main>
    <header>
      <h1>${title}</h1>
      <nav aria-label="Calendar navigation">
        ${monthLink(new Date(Date.UTC(year, month - 1, 1)), "Previous month")}
        <a href="${calendarPath}">Today</a>
        ${monthLink(new Date(Date.UTC(year, month + 1, 1)), "Next month")}
      </nav>
    </header>
    <div class="calendar" data-paired-calendar>
      <table aria-label="${title} calendar">
        <thead><tr>${weekdays.map((day) => `<th scope="col" abbr="${day}">${day.slice(0, 3)}</th>`).join("")}</tr></thead>
        <tbody>${weeks.join("")}</tbody>
      </table>
      <p class="empty">No events this month.</p>
    </div>
  </main>
</body>
</html>`;
}

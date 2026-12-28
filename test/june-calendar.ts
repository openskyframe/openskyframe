// A month as a screensaver is given it, and the display's own colours, for the tests that draw one on a stand-in canvas.
import type { CalendarData, CalendarDay, ScreensaverTheme } from "../src/browser/screensaver.ts";
import { colour, pictureColours, type Theme } from "../src/design-tokens.ts";

export const themeOf = (name: Theme): ScreensaverTheme => ({
  name,
  colours: {
    background: colour("color.background", name), surface: colour("color.surface.calendar", name), text: colour("color.text.primary", name),
    secondary: colour("color.text.secondary", name), border: colour("color.border", name), accent: colour("color.accent", name),
    weekend: colour("fill.weekend", name), fill: colour("fill.accent", name),
    teal: colour("profile.teal", name), rose: colour("profile.rose", name), violet: colour("profile.violet", name),
    ...Object.fromEntries(Object.entries(pictureColours(name)).map(([key, value]) => [key.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase()), value])),
  },
});

/**
 * Entries by day of June 2027: each a title of its own, whom it is for, and the time it starts unless it lasts all day.
 * A week of a wall display's month in five weeks holds one a date (month-layout.ts).
 */
export const entries: Record<number, [title: string, isFor: string[], time?: string][]> = {
  1: [["Clarinet", ["Juno"], "3:30 PM"]], 3: [["Compost", []]], 4: [["Film night", ["Maren", "Otis"], "7:00 PM"]],
  8: [["Swimming", ["Juno"], "3:30 PM"]], 9: [["Wim visits", []]], 10: [["Bins out", [], "7:00 AM"]], 11: [["Dentist", ["Otis"], "3:45 PM"]],
  12: [["Lake day", ["Maren", "Otis", "Juno"]]], 14: [["Football", ["Otis"], "5:00 PM"]], 15: [["Parents", ["Maren"], "6:30 PM"]], 17: [["Recycling", []]],
  18: [["Field day", ["Juno", "Otis"]]], 21: [["Camp", ["Juno"]]], 22: [["Inspection", ["Maren"], "9:00 AM"]],
  24: [["Eye test", [], "2:00 PM"]], 26: [["Birthday", ["Otis"], "4:00 PM"]], 30: [["Book club", ["Maren"], "7:30 PM"]],
};
export const june: CalendarData = {
  view: "month", title: "June 2027", weekdays: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  // June 1, 2027 is a Tuesday.
  days: Array.from({ length: 35 }, (_, index): CalendarDay => {
    const day = index - 1;
    const weekend = index % 7 === 0 || index % 7 === 6;
    if (day < 1 || day > 30) return { date: null, day: null, heading: "", weekend, today: false, events: [], more: 0 };
    const date = `2027-06-${String(day).padStart(2, "0")}`;
    const events = (entries[day] ?? []).map(([title, profiles, time]) =>
      ({ id: `${date} ${title}`, title, time: time ?? "All day", allDay: !time, from: null, to: null, profiles }));
    return { date, day, heading: String(day), weekend, today: day === 10, events, more: day === 10 ? 3 : 0 };
  }),
  profiles: [["Maren", "teal"], ["Otis", "rose"], ["Juno", "violet"]].map(([name, colour]) => ({ id: name, name, colour })),
  empty: "",
  place: { rem: 18, calendar: { x: 24, y: 113, width: 1576, bottom: 967 }, title: { x: 57, y: 33 }, heading: { x: 24, y: 24, width: 632, height: 72 } },
};

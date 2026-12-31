// "Falling pieces" over the week, the day and the agenda view, on a stand-in canvas: it begins as the page and keeps its
// size and its place, what is in sight on the page falls and nothing else, each piece comes back to where it was, and it
// flashes as little as over the month.
import assert from "node:assert/strict";
import { test } from "node:test";
import { dealtFrom, heapFrom, roundLasts, roundParts } from "../src/browser/falling-motion.ts";
import { changeLasts, openingLasts } from "../src/browser/falling-pieces.ts";
import type { CalendarData } from "../src/browser/screensaver.ts";
import { assertFlashesLittle, assertFlashesLittleClosely, assertTimeInSight, heapUp, inDetail, inFinerDetail, inRound, letOthersRun, noon, start, wordsAlone, type Screen } from "./falling-screen.ts";
import type { Words } from "./stand-in-canvas.ts";
import { fullAllDay, fullViews, inWindow, otherViews, viewOf, views, withAllDayScrolling, withMeals, type OtherView } from "./view-calendars.ts";

const { x: left, y: top, bottom } = views.week.place.calendar;
type Expected = { date: string; title: string; x: number; y: number; width: number; height: number; beside: boolean; from: number; to: number };

/** Where the page's heading ends, which a page that is scrolled has over its calendar. */
const headingEnds = 33 + 3.6 * 18;
/** Every entry of a view with the corner of its card on the page, with the hours as they are scrolled, and from where to where down the page it is in sight. */
function entriesOf({ view, days, place: { calendar } }: CalendarData): Expected[] {
  return days.flatMap(({ date, events }, at) => events.map(({ title, from: starts }, index) => {
    const [box, hours] = [calendar.dates![at].events[index], calendar.hours];
    const beside = view !== "agenda" && starts !== null;
    // All-day events stay in place, or scroll away with the hours.
    const scrolls = beside || hours?.allDay !== undefined;
    const y = calendar.y + box.y - (scrolls ? hours!.scrolled : 0);
    const begins = scrolls ? calendar.y + hours!.y - hours!.above : Math.max(calendar.y, headingEnds);
    return { date: date ?? "", title, x: left + box.x, y, width: box.width, height: box.height, beside, from: Math.max(y, begins), to: Math.min(y + box.height, calendar.bottom) };
  }));
}
const isInSight = ({ from, to }: Expected) => to - from >= 1;
/** Whether some words are a title, or as much of it as its card has room for on its first line. */
const isOf = (title: string, text: string) => text === title || text.length > 1 && title.startsWith(text.replace("…", ""));
/** The words of the calendar's grid and pieces: not those of the row above it, which has the date of the clock. */
const underTitle = (screen: Screen, title: string) => (screen.words() as Words[]).filter(({ y }) => y > (screen.placeOf(title)?.y ?? 0) + 30);
/** The words of one title nearest to a place. */
const nearest = (screen: Screen, title: string, x: number, y: number) =>
  (screen.words() as Words[]).filter(({ text }) => isOf(title, text)).sort((one, other) => Math.hypot(one.x - x, one.y - y) - Math.hypot(other.x - x, other.y - y))[0] as Words | undefined;
/** How far below the top of its card the baseline of a title is: in a list under its time, on a bar in its middle, and on a block at its head. */
const [event, secondary] = [1.0625 * 18, 0.9375 * 18];
const titleDown = (view: OtherView, beside: boolean) => {
  const line = (size: number) => 1.25 * size / 2 + 0.355 * size;
  if (beside) return 4 + line(event);
  return view === "week" ? (52 - 1.25 * (event + secondary)) / 2 + line(event) : 7 + 1.25 * secondary + 3.5 + line(event);
};

/** Fails unless each entry whose title the page shows is where the page has it, and no other is there. */
function assertAsOnPage(screen: Screen, data: CalendarData, when: string) {
  const view = data.view as OtherView;
  let shown = 0;
  for (const entry of entriesOf(data)) {
    const [across, down] = [entry.x + 16, entry.y + titleDown(view, entry.beside)];
    const shows = down > entry.from && down < entry.to;
    const place = nearest(screen, entry.title, across, down);
    const isThere = place !== undefined && Math.abs(place.x - across) < 2 && Math.abs(place.y - down) < 2;
    assert.equal(isThere, shows, `${entry.title} is at ${JSON.stringify(place)}, and the page ${shows ? "has it at" : "does not show it at"} ${across}, ${down}, ${when}`);
    shown += Number(shows);
  }
  return shown;
}
/** The calendar whole: as it starts, as the first piece is about to come loose, and at the end of each of the first four rounds, which fall in different ways. */
const whole = {
  "as it starts": 0.9, "in the opening": 6, "as the opening ends": openingLasts - 0.05, "before anything falls": inRound(0, 3.9), "as the second round begins": inRound(1, 1),
  ...Object.fromEntries([0, 1, 2, 3].map((round) => [`at the end of round ${round}`, inRound(round, roundLasts - 0.05)])),
};
const windows = [{ width: 1920, height: 1080 }, { width: 1280, height: 800 }, { width: 1080, height: 1920 }];

for (const view of otherViews) {
  const data = views[view];
  const entries = entriesOf(data);

  for (const window of windows) {
    test(`the ${view} begins as the page and keeps its size and its place in a window of ${window.width} by ${window.height} px: each time that it is whole, every entry in sight, every date, every hour and its name are where the page has them, and nothing else is there`, () => {
      const data = inWindow(views[view], window);
      const { calendar, title } = data.place;
      const screen = start({ ...wordsAlone, size: { ...window, pixelRatio: 1 }, data });
      for (const [when, moment] of Object.entries(whole)) {
        screen.draw(moment);
        assert.ok(assertAsOnPage(screen, data, when) >= 3);
        assert.deepEqual(screen.words().filter(({ y }) => y > calendar.bottom), [], when);
        assert.ok((screen.words() as Words[]).some(({ text, x }) => isOf(data.title, text) && Math.abs(x - title.x) < 1), when);
        for (const [at, { heading }] of data.days.entries()) {
          const box = calendar.dates![at].heading;
          if (top + box.y + box.height > calendar.bottom) continue;
          const first = heading.split(" ")[0];
          assert.ok(screen.words().some(({ text, x, y }) => isOf(first, text.split(" ")[0]) && x > left + box.x - 2 && x < left + box.x + box.width && y > top + box.y && y < top + box.y + box.height), `${heading} ${when}`);
        }
        for (const [at, label] of (data.hours?.labels ?? []).entries()) {
          const line = top + calendar.hours!.y + at * calendar.hours!.height - calendar.hours!.scrolled;
          const words = (screen.words() as Words[]).find(({ text, x }) => text === label && x < left + 100);
          // The words of an hour are on the first line under its own.
          if (line > top + calendar.hours!.y && line + 30 < calendar.bottom) assert.ok(words && words.y > line && words.y < line + 30, `${label} at ${JSON.stringify(words)}, not under ${line}, ${when}`);
          else if (line + 30 < top + calendar.hours!.y || line > calendar.bottom) assert.equal(words, undefined, `${label} is there ${when}`);
        }
      }
    });
  }

  test(`what is in sight of the ${view} on the page comes loose and lies in a heap, whole, also what the page cuts off, and nothing else does`, () => {
    const screen = start({ ...wordsAlone, data });
    const [falls, stays] = [true, false].map((is) => [...new Set(entries.filter((entry) => isInSight(entry) === is).map(({ title }) => title))]);
    assert.ok(falls.length >= 5 && stays.length > 0, JSON.stringify([falls, stays]));
    for (const round of [0, 1, 3]) {
      screen.draw(inRound(round, heapUp));
      for (const title of falls) {
        const lies = screen.placeOf(title);
        assert.ok(lies && lies.y > 480 && lies.y < 1080 && lies.x > -40 && lies.x < 1940, `${title} lies at ${JSON.stringify(lies)} in round ${round}`);
      }
      for (const title of stays) if (!falls.includes(title)) assert.equal(screen.placeOf(title), undefined, `${title} in round ${round}`);
    }
  });

  test(`a piece of the ${view} dangles down from its upper corner before it falls, however long it is on the page, and never jumps`, () => {
    const screen = start({ ...wordsAlone, data });
    screen.draw(inRound(0, 1));
    // One whose title the page has cut off has it only once it is loose.
    const pieces = entries.filter((entry) => entry.y + titleDown(view, entry.beside) > entry.from && entry.y + titleDown(view, entry.beside) < entry.to).map(({ title }) => title);
    const home = new Map(pieces.map((title) => [title, screen.placeOf(title)]));
    const dangled = new Set<string>();
    let before = home;
    for (let time = roundParts.whole; time < roundLasts; time += 1 / 15) {
      screen.draw(inRound(0, time));
      const now = new Map(pieces.map((title) => [title, (screen.words(0) as Words[]).find(({ text }) => text === title)]));
      for (const title of pieces) {
        const [last, place, own] = [before.get(title), now.get(title), home.get(title)];
        assert.ok(place && last && own, `${title} is gone at ${time}`);
        assert.ok(Math.hypot(place.x - last.x, place.y - last.y) < 90, `${title} jumps at ${time}: ${JSON.stringify([last, place])}`);
        if (time < heapFrom && place.y - own.y > 25 && Math.hypot(place.x - own.x, place.y - own.y) < 420) dangled.add(title);
        // Nothing hangs or swings above the corner it hangs by.
        if (time < heapFrom) assert.ok(place.y > own.y - 60, `${title} is over its place at ${time}`);
      }
      before = now;
    }
    assert.deepEqual(pieces.filter((title) => !dangled.has(title)), []);
  });

  // A day has one date.
  if (view !== "day") test(`the dates of the ${view} are dealt out in their order, each before what is on it`, () => {
    const screen = start({ ...wordsAlone, data });
    screen.draw(inRound(1, 1));
    // The clock's own date is one of them.
    const places = () => new Map((screen.words() as Words[]).filter(({ text }) => text !== noon.date).map((words) => [words.text, words]));
    const home = places();
    const headings = data.days.map(({ heading }) => [...home.keys()].find((text) => text.length > 5 && heading.startsWith(text))).filter((text) => text !== undefined);
    const arrived: string[] = [];
    for (let time = dealtFrom; time < roundLasts; time += 0.25) {
      screen.draw(inRound(0, time));
      const now = places();
      for (const heading of headings) {
        const [place, own] = [now.get(heading), home.get(heading)];
        if (!arrived.includes(heading) && place && own && Math.hypot(place.x - own.x, place.y - own.y) < 1) arrived.push(heading);
      }
    }
    assert.equal(arrived.length, headings.length);
    arrived.forEach((heading, at) => assert.ok(Math.abs(headings.indexOf(heading) - at) <= 1, arrived.join(", ")));
  });

  test(`a changed ${view} crosses the picture without a new start: what is removed has no words from the next frame on, wherever it is, and what is added is there after it`, async () => {
    const gone = "Dentist";
    const alphas = (screen: Screen) => screen.canvas.words.filter(({ text }) => text === gone).map(({ alpha }) => alpha);
    const changed: CalendarData = { ...data, days: data.days.map((day) => ({ ...day, events: day.events.map((event) => event.title === gone ? { ...event, id: "new", title: "New event" } : event) })) };
    // In its place, on its way, and in the heap.
    for (const moment of [1, 20, heapUp]) {
      await letOthersRun();
      const screen = start({ ...wordsAlone, data });
      const second = screen.secondAt(inRound(0, moment));
      screen.at(second);
      assert.ok(Math.max(...alphas(screen)) > 0.9, `${gone} cannot be read at ${moment}`);
      screen.running.update(changed);
      screen.at(second + 1 / 30);
      assert.deepEqual(alphas(screen).filter((alpha) => alpha > 0), [], `it can still be read at ${moment}`);
      const begins = screen.changeBegins();
      screen.at(begins);
      assert.deepEqual(alphas(screen).filter((alpha) => alpha > 0), [], `it can be read again as the change begins, at ${moment}`);
      screen.at(begins + changeLasts + 1);
      assert.ok(screen.placeOf("New event"));
      screen.draw(inRound(moment === heapUp ? 1 : 0, roundLasts - 0.05));
      assertAsOnPage(screen, changed, "after the change");
    }
  });

  for (const theme of ["light", "dark"] as const) {
    for (const [name, calendar] of [["", data], ["full ", fullViews[view]]] as const) {
      test(`no part of the screen flashes more than twice in any second as ${name ? "a full" : view === "agenda" ? "an" : "a"} ${view} opens, ${theme}`, async (t) => {
        const screen = start({ ...inFinerDetail, theme, data: calendar });
        const from = screen.secondAt(1);
        await assertFlashesLittle(t, screen, from, screen.secondAt(openingLasts - 0.1) - from);
      });
      // A week, a day and an agenda in each round: as it comes loose and falls, and as it is dealt.
      for (const [part, round, begins, ends] of name ? [["falls", 0, 18, 24], ["is dealt", 0, 66, 71]] as const : [["comes loose and falls", 0, 5, 38], ["is dealt", 3, 55, 80]] as const) {
        test(`no part of the screen flashes more than twice in any second as ${name ? "a full" : view === "agenda" ? "an" : "a"} ${view} ${part}, ${theme}`, async (t) => {
          const screen = start({ ...inDetail, theme, data: calendar });
          const from = screen.secondAt(inRound(round, begins));
          await assertFlashesLittle(t, screen, from, screen.secondAt(inRound(round, ends)) - from);
        });
      }
    }
  }
}

test("the agenda says of a date with nothing on it what its page says, beside the heading", () => {
  const data = views.agenda;
  const screen = start({ ...wordsAlone, data });
  screen.draw(0.9);
  const { row } = data.place.calendar.dates![0];
  const place = screen.placeOf(data.days[0].nothing!);
  assert.ok(place && place.x > left + row.width / 4 && place.y > top + row.y && place.y < top + row.y + row.height, JSON.stringify(place));
  const silent = start({ ...wordsAlone, data: { ...data, days: data.days.map((day, at) => at === 0 ? { ...day, nothing: undefined } : day) } });
  silent.draw(0.9);
  assert.equal(silent.placeOf(data.days[0].nothing!), undefined);
});

for (const view of ["week", "day"] as const) {
  test(`the hours of a ${view} are under what stands above them as far as the page has them scrolled, over the room of its planned meals too, and stay so`, () => {
    // The meals and an hour are scrolled away, and the entry of 11 stands right under the headings.
    const above = 180;
    const plain = views[view];
    const dentist = plain.days.flatMap(({ events }, at) => events.map(({ title }, index) => ({ title, box: plain.place.calendar.dates![at].events[index] }))).find(({ title }) => title === "Dentist")!;
    const data = withMeals(plain, above, dentist.box.y - plain.place.calendar.hours!.y + above - 8);
    const { hours } = data.place.calendar;
    const screen = start({ ...wordsAlone, data });
    for (const [when, moment] of Object.entries(whole)) {
      screen.draw(moment);
      assertAsOnPage(screen, data, when);
    }
    assert.ok(entriesOf(data).some((entry) => entry.beside && isInSight(entry) && entry.from < top + hours!.y), "no entry stands where the meals were");
    // Unscrolled, the first hour is below the room of the meals.
    const unscrolled = start({ ...wordsAlone, data: withMeals(plain, above, 0) });
    for (const moment of [0.9, inRound(1, 1)]) {
      unscrolled.draw(moment);
      const first = (unscrolled.words() as Words[]).find(({ text }) => text === data.hours!.labels[0]);
      assert.ok(first && first.y > top + hours!.y && first.y < top + hours!.y + 30, "the room of the meals is gone");
    }
  });
}

/** The same calendar without one of its entries, and nothing moved up. */
function withoutEntry(data: CalendarData, gone: string): CalendarData {
  const { calendar } = data.place;
  const stays = data.days.map(({ events }) => events.map(({ title }) => title !== gone));
  return {
    ...data, days: data.days.map((day, at) => ({ ...day, events: day.events.filter((_, index) => stays[at][index]) })),
    place: { ...data.place, calendar: { ...calendar, dates: calendar.dates!.map((date, at) => ({ ...date, events: date.events.filter((_, index) => stays[at][index]) })) } },
  };
}

for (const [name, view, scrolled, title] of [["the headings of a week cut", "week", 11 * 64 + 40, "Dentist"], ["the end of a week cuts", "week", 6 * 64 - 20, "Swim"], ["the headings of a day cut", "day", 4 * 64 + 40, "Dentist"], ["the end of an agenda's page cuts", "agenda", 0, "Inspection"]] as const) {
  test(`a card that ${name} off is cut there in its place, in the opening and as a round begins, and shows nowhere else`, () => {
    const { calendar } = views[view].place;
    const data: CalendarData = { ...views[view], place: { ...views[view].place, calendar: { ...calendar, ...calendar.hours && { hours: { ...calendar.hours, scrolled } }, bottom: view === "agenda" ? top + calendar.dates![5].events[0].y + 50 : bottom } } };
    const entry = entriesOf(data).find((each) => each.title === title)!;
    assert.ok(isInSight(entry) && entry.to - entry.from < entry.height - 5, JSON.stringify(entry));
    const size = { width: 1920, height: 1080, pixelRatio: 1 / 2 };
    for (const moment of [1.2, openingLasts - 0.1, inRound(0, 1)]) {
      const [one, other] = [data, withoutEntry(data, title)].map((each) => {
        const screen = start({ size, every: 1, data: each });
        screen.draw(moment);
        return screen.canvas;
      });
      const differ = Array.from(one.whole.keys()).filter((at) => one.whole[at] !== other.whole[at]);
      const [rows, columns] = [differ.map((at) => 2 * Math.floor(at / one.across)), differ.map((at) => 2 * (at % one.across))];
      const box = [rows, columns].flatMap((all) => [all.reduce((least, each) => Math.min(least, each), Infinity), all.reduce((most, each) => Math.max(most, each), 0) + 2]);
      [entry.from, entry.to, entry.x, entry.x + entry.width].forEach((edge, at) => assert.ok(Math.abs(box[at] - edge) <= 3, `${JSON.stringify(box)}, not ${JSON.stringify(entry)}, at ${moment}`));
    }
  });
}

test("an agenda that is scrolled on its page begins there and stays there, and has what is in sight and nothing else", () => {
  // Two dates are above the window, and the last is below the calendar's end.
  const [scrolled, bottom] = [300, 760];
  const data: CalendarData = { ...views.agenda, place: { ...views.agenda.place, calendar: { ...views.agenda.place.calendar, y: top - scrolled, bottom } } };
  const entries = entriesOf(data);
  assert.ok(entries.some((entry) => entry.y < headingEnds) && entries.some((entry) => entry.y > bottom));
  const screen = start({ ...wordsAlone, data });
  for (const [when, moment] of Object.entries(whole)) {
    screen.draw(moment);
    assertAsOnPage(screen, data, when);
    assert.deepEqual(underTitle(screen, data.title).filter(({ y }) => y > bottom), [], when);
  }
  screen.draw(inRound(0, heapUp));
  const falls = new Set(entries.filter(isInSight).map(({ title }) => title));
  for (const { title } of entries) assert.equal(screen.placeOf(title) !== undefined, falls.has(title), title);
});

test("a day with large text has all of its \"All day\", on two lines as on its page", () => {
  const { day } = views;
  const shownWith = (rem: number) => {
    const screen = start({ ...wordsAlone, data: { ...day, place: { ...day.place, rem } } });
    screen.draw(0.9);
    return (screen.words() as Words[]).filter(({ text, x }) => /^(All|day)\b/.test(text) && x < left + 100);
  };
  assert.deepEqual(shownWith(18).map(({ text }) => text), ["All day"]);
  const large = shownWith(27);
  assert.deepEqual(large.map(({ text }) => text), ["All", "day"]);
  assert.ok(large[0].x === large[1].x && large[1].y > large[0].y + 27);
});

test("a title with more lines than a loose card holds ends in \"…\" on it, and is whole in its place", () => {
  const title = "Parent evening at the school with the new class teacher and then the committee about the summer party and the raffle prizes, bring the forms";
  const data = viewOf("agenda", "June 10 – July 7, 2027", [{ date: "2027-06-11", entries: [{ title, isFor: ["Maren"], from: 900, to: 960 }] }]);
  const [place] = data.place.calendar.dates!;
  [place.events[0].height, place.row.height] = [175, 210];
  const screen = start({ ...wordsAlone, data });
  const linesAt = (moment: number) => {
    screen.draw(moment);
    return (screen.words() as Words[]).filter(({ text }) => text.length > 3 && title.includes(text.replace("…", ""))).map(({ text }) => text);
  };
  assert.equal(linesAt(0.9).join(" "), title);
  const loose = linesAt(inRound(0, heapUp));
  assert.ok(loose.length > 1 && loose.at(-1)!.endsWith("…"), JSON.stringify(loose));
  assert.ok(title.startsWith(loose.join(" ").slice(0, -1)));
});

test("a week whose dates the page has on two lines is drawn with them so, each line in letters of its own size, with its hours on two lines at its edge and an entry too narrow for a letter as an ellipsis alone", () => {
  const { place, days } = views.week;
  const dates = place.calendar.dates!.map((date, at) => ({
    ...date, shown: `Dy ${41 + at}`, lines: [{ words: "Dy", size: 14 }, { words: String(41 + at), size: 22 }],
    events: date.events.map((box) => ({ ...box, words: { start: 5, end: 0, indent: 0, title: 0 } })),
  }));
  const data: CalendarData = { ...views.week, place: { ...place, title: { ...place.title, size: 30 }, calendar: { ...place.calendar, dates, hours: { ...place.calendar.hours!, narrow: 12 } } } };
  const screen = start({ ...wordsAlone, data });
  screen.draw(0.9);
  const words = screen.words() as Words[];
  const weekdays = words.filter(({ text }) => text === "Dy");
  assert.equal(weekdays.length, 7);
  dates.forEach(({ heading }, at) => {
    const number = words.find(({ text }) => text === String(41 + at));
    assert.ok(number, String(41 + at));
    const weekday = weekdays.toSorted((one, other) => one.x - other.x)[at];
    // Today's lines have one middle, and the others one beginning.
    assert.ok(Math.abs(weekday.x - number.x) < (days[at].today ? 8 : 0.5), `${weekday.x} and ${number.x}`);
    assert.ok(number.y > weekday.y + 14 && number.y < place.calendar.y + heading.y + heading.height, `${weekday.y} and ${number.y}`);
  });
  assert.ok(words.some(({ text }) => text === "PM") && !words.some(({ text }) => /^\d+ [AP]M$/.test(text)), "The hours are not on two lines");
  const titles = days.flatMap(({ events }) => events.map(({ title }) => title));
  assert.deepEqual(words.filter(({ text }) => titles.includes(text)), []);
  assert.ok(words.some(({ text }) => text === "…"));
});

test("the places that a page has for other dates, or for other entries, are not used", () => {
  const { place, days } = views.week;
  const calendar = place.calendar;
  const other = [
    calendar.dates!.slice(1),
    calendar.dates!.map((date, at) => at === 4 ? { ...date, events: date.events.slice(1) } : date),
    calendar.dates!.map((date, at) => at === 4 ? { ...date, counts: [] } : date),
  ];
  for (const dates of other) {
    const screen = start({ ...wordsAlone, data: { ...views.week, place: { ...place, calendar: { ...calendar, dates } } } });
    screen.draw(inRound(0, 1));
    // As where no page has laid it out: a count for each date with anything on it.
    assert.equal((screen.words() as Words[]).filter(({ text }) => text.endsWith(" more")).length, days.filter(({ events, more }) => events.length + more > 0).length);
    assert.equal(screen.placeOf("Dentist"), undefined);
  }
});

for (const window of windows) {
  for (const view of otherViews) {
    test(`the large time stands in sight over the heap of a full ${view} in a window of ${window.width} by ${window.height} px`, (t) => assertTimeInSight(t, inWindow(fullViews[view], window), window));
  }
}

// The date comes second to the time: where one heap leaves both in sight, that one is taken.
test("the date under the large time stands in sight over the heap of a full day", (t) => assertTimeInSight(t, fullViews.day, { width: 1920, height: 1080 }, "date"));

// The stretches that flash most of ten rounds of each view in five windows, and the two in which a day's long blocks flashed most when they swung before they had folded.
for (const [name, view, round, begins, ends, width, height] of [
  ["day", views.day, 19, 18, 24, 1920, 1080], ["day", views.day, 3, 25, 29, 2560, 1440], ["agenda", views.agenda, 7, 29, 41, 1280, 800],
  ["full week", fullViews.week, 23, 53, 60, 2560, 1440], ["full day", fullViews.day, 3, 59, 66, 1080, 1920], ["full agenda", fullViews.agenda, 11, 68, 77, 1280, 800],
] as const) {
  test(`no part of the screen flashes more than twice in any second in round ${round} of the ${name} in a window of ${width} by ${height} px, from ${begins} to ${ends}`, async (t) => {
    const screen = start({ size: { width, height, pixelRatio: 1 }, every: Math.round(inDetail.every * width / 1920), theme: "dark", data: inWindow(view, { width, height }) });
    const from = screen.secondAt(inRound(round, begins));
    await assertFlashesLittle(t, screen, from, screen.secondAt(inRound(round, ends)) - from);
  });
}

for (const view of ["week", "day"] as const) for (const meals of [0, 180]) {
  test(`all-day events of a ${view} that scroll away with its hours are up with them under its dates as far as the page has them scrolled${meals ? ", with planned meals between" : ""}, stay so, and fall as far as they are in sight`, () => {
    // The first of them is out of sight, one is cut off by the dates and others are whole, and nothing under the dates stays in place.
    const many = viewOf(view, views[view].title, views[view].days.map(({ date }, day) => ({ date: date!, entries: [
      ...Array.from({ length: view === "week" ? 3 : 12 }, (_, at) => ({ title: `Trip ${day} ${at}`, lane: at })),
      { title: `Choir ${day}`, from: 60, to: 120 }, { title: `Dentist ${day}`, from: 660, to: 720 },
    ] })), { first: 0, last: 24 });
    const data = withAllDayScrolling(meals ? withMeals(many, meals) : many, view === "week" ? 80 : 150);
    const trips = entriesOf(data).filter(({ beside }) => !beside);
    assert.ok(trips.some((trip) => !isInSight(trip)) && trips.some((trip) => isInSight(trip) && trip.to - trip.from < trip.height - 5) && trips.some((trip) => trip.to - trip.from === trip.height));
    const screen = start({ ...wordsAlone, data });
    for (const [when, moment] of Object.entries(whole)) {
      screen.draw(moment);
      assertAsOnPage(screen, data, when);
    }
    screen.draw(inRound(0, heapUp));
    for (const entry of entriesOf(data)) assert.equal(screen.placeOf(entry.title) !== undefined, isInSight(entry), `${entry.title} in the heap`);
  });

  test(`a ${view} whose all-day events scroll has a line under its dates and one over its hours${meals ? " and its meals" : ""}, and nothing of its weekends or between its dates over those events`, () => {
    // Nothing is on the week's Sunday, and its other dates are clear of the hours' labels.
    const plain = viewOf(view, views[view].title, views[view].days.map(({ date }, day) => ({ date: date!, entries: view === "day" || day === 3 ? [{ title: "Trip", lane: 0 }] : [] })), { first: 0, last: 24 });
    const kept = meals ? withMeals(plain, meals) : plain;
    const { y: first } = kept.place.calendar.hours!;
    const [under, regionEnds] = [view === "week" ? 91 : 65, first - meals];
    /** The colours down the calendar so far from its left side, each with where it begins under the calendar's top. */
    const down = (data: CalendarData, x: number) => {
      const screen = start({ size: { width: 1920, height: 1080, pixelRatio: 1 }, every: 1, data });
      const pixels = screen.draw(0.9);
      const colours = Array.from({ length: first + 60 }, (_, y) => pixels.slice(((top + y) * 1920 + left + x) * 4, ((top + y) * 1920 + left + x) * 4 + 3).join(" "));
      return colours.flatMap((colour, y) => colour === colours[y - 1] ? [] : [{ y, colour, tall: colours.findIndex((other, at) => at > y && other !== colour) - y }]);
    };
    // Under the dates' words and beside the labels of the hours, whose own lines are 1 px high.
    const lines = (data: CalendarData) => down(data, 106).filter(({ y, tall }) => y > 60 && (tall === 2 || tall === 3)).map(({ y }) => y + 2);
    assert.deepEqual(lines(kept), meals ? [regionEnds, first] : [first]);
    assert.deepEqual(lines(withAllDayScrolling(kept, 0)), view === "day" && meals ? [under, regionEnds, first] : [under, first]);
    if (view === "day") return;
    const sunday = down(withAllDayScrolling(kept, 0), 200);
    const [surface] = down(kept, 106).slice(-1);
    assert.equal(sunday.find(({ y }) => y === under)?.colour, surface.colour, "the all-day events have a weekend's shading");
    assert.equal(sunday.find(({ y }) => y === (meals ? regionEnds : first + 1))?.colour, down(kept, 200).find(({ y }) => y === (meals ? regionEnds : first + 1))?.colour);
    assert.notEqual(sunday.find(({ y }) => y === (meals ? regionEnds : first + 1))?.colour, surface.colour);
  });
}

// The fullest there are, scrolled as pages open: a week and a short day to their first hour, a long day to where the last of them show.
for (const [view, rows, scrolled] of [["week", 3, 168], ["week", 3, 60], ["day", 4, 438], ["day", 16, 1280], ["day", 16, 900]] as const) for (const [part, round, begins, ends] of [["falls", 0, 18, 24], ["is dealt", 0, 66, 71]] as const) {
  test(`no part of the screen flashes more than twice in any second as the fullest ${view} ${part}, with ${rows} rows of all-day events that scroll away with its hours, scrolled by ${scrolled} px`, async (t) => {
    const screen = start({ ...inDetail, theme: scrolled === 60 || scrolled === 900 ? "dark" : "light", data: fullAllDay(view, rows, scrolled) });
    const from = screen.secondAt(inRound(round, begins));
    await assertFlashesLittle(t, screen, from, screen.secondAt(inRound(round, ends)) - from);
  });
}
// As many blocks as the full day has, and 48 all-day events, scrolled about to where such a day opens. Where the page shows
// nearly all of those at once, or six blocks for each hour of 24 as well, the heap covers part of the time on an upright screen (ADR-0025).
for (const window of windows) {
  test(`the large time stands in sight over the heap of a full day whose all-day events scroll away with its hours, in a window of ${window.width} by ${window.height} px`, (t) => {
    const blocks = fullViews.day.days[0].events.flatMap(({ title, from, to }, at) => from === null || to === null ? [] : [{ title, from, to, column: at % 5, columns: 6 }]);
    const trips = Array.from({ length: 48 }, (_, at) => ({ title: `Trip of the neighbourhood ${at}` }));
    const data = withAllDayScrolling(viewOf("day", views.day.title, [{ date: "2027-06-10", entries: [...trips, ...blocks] }], { first: 0, last: 24 }), 900);
    assertTimeInSight(t, inWindow(data, window), window);
  });
}

// The first came to 1.77 when its heap was laid less tightly, which 15 looks a second read as 1.41.
for (const [name, view, round, begins, ends] of [["full agenda", fullViews.agenda, 0, 21, 27], ["full day", fullViews.day, 2, 57, 63]] as const) {
  test(`no part of the screen flashes more than twice in any second in round ${round} of the ${name}, looked at 30 times a second, from ${begins} to ${ends}`, async (t) => {
    const screen = start({ ...inDetail, every: 5, theme: "dark", data: view });
    const from = screen.secondAt(inRound(round, begins));
    await assertFlashesLittleClosely(t, screen, from, screen.secondAt(inRound(round, ends)) - from);
  });
}

test("a view that no page has laid out shows each date with the count of its entries, and one with nothing on it says so", () => {
  for (const view of otherViews) {
    const { dates: _, hours: __, ...calendar } = views[view].place.calendar;
    const screen = start({ ...wordsAlone, data: { ...views[view], place: { ...views[view].place, calendar } } });
    screen.draw(inRound(0, 1));
    const counts = views[view].days.map(({ events, more }) => events.length + more).filter((count) => count > 0).map((count) => `${count} more`);
    assert.deepEqual((screen.words() as Words[]).map(({ text }) => text).filter((text) => text.endsWith(" more")).sort(), counts.sort(), view);
    const empty = start({ ...wordsAlone, data: { ...viewOf(view, "Nothing", view === "agenda" ? [] : [{ date: "2027-06-07", entries: [] }]), empty: "No events." } });
    // Where the page has the hours of a week or a day scroll, it has this under them, at the foot of the calendar.
    for (const moment of [0.9, inRound(1, 0.5)]) {
      empty.draw(moment);
      const says = empty.placeOf("No events.");
      assert.ok(says && (view === "agenda" || says.y > bottom - 40 && says.y < bottom), `${view}: ${JSON.stringify(says)}`);
      assert.deepEqual((empty.words() as Words[]).filter(({ y }) => y > (says.y - 24) && y !== says.y), [], view);
    }
    if (view !== "week") continue;
    // It stands on the calendar's own surface, also under a Sunday, whose hours are on another.
    const drawn = start({ size: { width: 1920, height: 1080, pixelRatio: 1 }, every: 1, data: { ...views.week, days: views.week.days.map((day) => ({ ...day, events: [], more: 0, counts: [] })), empty: "No events.", place: { ...views.week.place, calendar: { ...views.week.place.calendar, dates: views.week.place.calendar.dates!.map((date) => ({ ...date, events: [], counts: [] })) } } } });
    drawn.draw(inRound(0, 1));
    const [sunday, monday] = views.week.place.calendar.dates!.map(({ row }) => (y: number) => drawn.canvas.whole[y * drawn.canvas.across + Math.round(left + row.x + row.width - 20)]);
    assert.notEqual(sunday(bottom - 100), monday(bottom - 100));
    assert.equal(sunday(bottom - 12), monday(bottom - 12));
  }
});

test("a narrow week shows the short form of its dates and of its name, as its page does", () => {
  const { week } = views;
  const dates = week.place.calendar.dates!.map((date, at) => ({ ...date, shown: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][at] + ` ${6 + at}` }));
  const screen = start({ ...wordsAlone, data: { ...week, place: { ...week.place, title: { ...week.place.title, shown: "6/6 – 6/12/27" }, calendar: { ...week.place.calendar, dates } } } });
  screen.draw(1.2);
  for (const words of ["Mon 7", "Sat 12", "6/6 – 6/12/27"]) assert.ok(screen.placeOf(words), words);
  assert.equal(screen.placeOf(week.title), undefined);
});

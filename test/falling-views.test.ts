// "Falling pieces" over the week, the day and the agenda view, on a stand-in canvas: it begins as the page, its pieces
// are that view's own, each comes back under its own date and at its own hour, and it flashes as little as over the month.
import assert from "node:assert/strict";
import { test } from "node:test";
import { dealtFrom, heapFrom, roundLasts, roundParts } from "../src/browser/falling-motion.ts";
import { changeLasts, openingLasts } from "../src/browser/falling-pieces.ts";
import type { CalendarData } from "../src/browser/screensaver.ts";
import { assertFlashesLittle, heapUp, inDetail, inFinerDetail, inRound, letOthersRun, noon, start, wordsAlone, type Screen } from "./falling-screen.ts";
import type { Words } from "./stand-in-canvas.ts";
import { fullAllDay, fullViews, inWindow, otherViews, viewOf, views, withAllDayScrolling, withMeals, type OtherView } from "./view-calendars.ts";

const { x: left, y: top, bottom } = views.week.place.calendar;
type Expected = { date: string; title: string; x: number; y: number; from: number | null; beside: boolean };

/** Every entry of a view with the corner of its card on the page, as `place` has it, with the hours as they are scrolled. */
function entriesOf({ days, place: { calendar } }: CalendarData): Expected[] {
  return days.flatMap(({ date, events }, at) => events.map(({ title, from }, index) => {
    const box = calendar.dates![at].events[index];
    return { date: date ?? "", title, x: left + box.x, y: top + box.y, from, beside: from !== null };
  }));
}
/** The words of the calendar's grid and pieces: not those of the row above it, which has the date of the clock. */
const underTitle = (screen: Screen, title: string) => (screen.words() as Words[]).filter(({ y }) => y > (screen.placeOf(title)?.y ?? 0) + 30);
/** The words of one title nearest to a place. */
const nearest = (screen: Screen, title: string, x: number, y: number) =>
  (screen.words() as Words[]).filter(({ text }) => text === title).sort((one, other) => Math.hypot(one.x - x, one.y - y) - Math.hypot(other.x - x, other.y - y))[0] as Words | undefined;
/** How far below the top of its card the baseline of a title is: in a list under its time, on a bar in its middle, and on a block at its head. */
const [event, secondary] = [1.0625 * 18, 0.9375 * 18];
const titleDown = (view: OtherView, beside: boolean) => {
  const line = (size: number) => 1.25 * size / 2 + 0.355 * size;
  if (beside) return 4 + line(event);
  return view === "week" ? (52 - 1.25 * (event + secondary)) / 2 + line(event) : 7 + 1.25 * secondary + 3.5 + line(event);
};

for (const view of otherViews) {
  const data = views[view];
  const scrolled = data.place.calendar.hours?.scrolled ?? 0;
  const entries = entriesOf(data);
  /** What stands under the headings on the page: the rest is scrolled out of sight. */
  const inSight = ({ y, beside }: Expected) => beside ? y - scrolled >= top + data.place.calendar.hours!.y && y - scrolled + titleDown(view, true) < bottom : y + titleDown(view, false) < bottom;

  test(`the ${view} begins as the page: every entry in sight on it is within 2 px of where the page has it, and so is every date`, () => {
    const screen = start({ ...wordsAlone, data });
    screen.draw(0.9);
    const seen = entries.filter(inSight);
    assert.ok(seen.length >= 5, `${seen.length}`);
    for (const { title, x, y, beside } of seen) {
      const [across, down] = [x + 16, y - (beside ? scrolled : 0) + titleDown(view, beside)];
      const place = nearest(screen, title, across, down);
      assert.ok(place && Math.abs(place.x - across) < 2 && Math.abs(place.y - down) < 2, `${title} at ${JSON.stringify(place)}, not ${across}, ${down}`);
    }
    // Under the headings nothing of the hours that are scrolled away shows, and nothing below the calendar's end.
    assert.deepEqual(screen.words().filter(({ y }) => y > bottom), []);
    if (scrolled) assert.equal(screen.placeOf(data.hours!.labels[0]), undefined);
    for (const [at, { heading }] of data.days.entries()) {
      const box = data.place.calendar.dates![at].heading;
      if (top + box.y + box.height > bottom) continue;
      const first = heading.split(" ")[0];
      assert.ok(screen.words().some(({ text, x, y }) => text.startsWith(first) && x > left + box.x - 2 && x < left + box.x + box.width && y > top + box.y && y < top + box.y + box.height), heading);
    }
  });

  test(`the pieces of the ${view} come loose, lie in a heap, and at the end of a round each is back under its own date${view === "agenda" ? "" : " and at its own hour"}`, () => {
    const screen = start({ ...wordsAlone, data });
    const { place: { calendar } } = data;
    for (const round of [0, 1, 3]) {
      screen.draw(inRound(round, heapUp));
      const pieces = entries.filter((entry) => view !== "agenda" || inSight(entry));
      for (const { title } of pieces) {
        const lies = screen.placeOf(title);
        assert.ok(lies && lies.y > 480 && lies.y < 1080 && lies.x > -40 && lies.x < 1940, `${title} lies at ${JSON.stringify(lies)} in round ${round}`);
      }
      screen.draw(inRound(round, roundLasts - 0.05));
      // Where the painting stands and how large it is, from two of its own grid's words that are far apart: the title and the last heading or hour.
      const title = screen.placeOf(data.title);
      assert.ok(title);
      const headings = data.days.map(({ heading }, at) => ({ at, words: underTitle(screen, data.title).find(({ text }) => text.length > 3 && heading.startsWith(text)) })).filter(({ words }) => words);
      if (view === "agenda") {
        // Each entry stands in the row of its date: under that heading and over the next.
        for (const { date, title } of pieces) {
          const at = data.days.findIndex((day) => day.date === date);
          const own = headings.find((heading) => heading.at === at)?.words;
          const next = headings.find((heading) => heading.at === at + 1)?.words;
          const words = nearest(screen, title, 960, own?.y ?? 0);
          assert.ok(own && words && words.x > own.x + 100 && words.y > own.y - 20 && (!next || words.y < next.y), `${title} of ${date} in round ${round}`);
        }
        continue;
      }
      const hours = data.hours!;
      const label = (at: number) => (screen.words() as Words[]).find(({ text, x }) => text === hours.labels[at] && x < title.x + 200);
      const [early, late] = [label(0), label(hours.labels.length - 1)];
      assert.ok(early && late);
      const scale = (late.y - early.y) / ((hours.labels.length - 1) * calendar.hours!.height);
      for (const { date, title, from, x } of pieces) {
        const at = data.days.findIndex((day) => day.date === date);
        const own = headings.find((heading) => heading.at === at)?.words;
        assert.ok(own, `${date} in round ${round}`);
        const across = early.x + (x - left - 33) * scale + 16 * scale;
        if (from === null) {
          const words = nearest(screen, title, across, own.y);
          assert.ok(words && Math.abs(words.x - across) < 2 && words.y > own.y && words.y < early.y, `${title} of ${date} in round ${round}`);
          continue;
        }
        // Its title is on its first line, and an hour's name on the first of that hour.
        const down = early.y + (from / 60 - hours.first) * calendar.hours!.height * scale;
        const words = nearest(screen, title, across, down);
        assert.ok(words && Math.abs(words.x - across) < 2 && Math.abs(words.y - down) < 8 * scale + 2, `${title} at ${from} of ${date} in round ${round}: ${JSON.stringify(words)}, not ${across}, ${down}`);
        if (view === "week") {
          const next = headings.find((heading) => heading.at === at + 1)?.words;
          assert.ok(words.x > own.x - 10 && (!next || words.x < next.x), `${title} is not under ${date}`);
        }
      }
    }
  });

  test(`a piece of the ${view} dangles down from its upper corner before it falls, however long it is on the page, and never jumps`, () => {
    const screen = start({ ...wordsAlone, data });
    screen.draw(inRound(0, 1));
    const pieces = entries.filter((entry) => view !== "agenda" || inSight(entry)).map(({ title }) => title).filter((title, at, all) => all.indexOf(title) === at && title !== "Night shift");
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
    }
  });

  for (const theme of ["light", "dark"] as const) {
    for (const [name, calendar] of [["", data], ["full ", fullViews[view]]] as const) {
      test(`no part of the screen flashes more than twice in any second as ${name ? "a full" : view === "agenda" ? "an" : "a"} ${view} opens, ${theme}`, async (t) => {
        const screen = start({ ...inFinerDetail, theme, data: calendar });
        const from = screen.secondAt(name ? 7 : 1);
        await assertFlashesLittle(t, screen, from, screen.secondAt(name ? 10 : openingLasts - 0.1) - from);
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
  test(`the hours of a ${view} go up under what stands above them as far as the page has them scrolled, over the room of its planned meals too, and come down with that room`, () => {
    // The meals and an hour are scrolled away, and the entry of 11 stands right under the headings.
    const above = 180;
    const plain = views[view];
    const { y: first } = plain.place.calendar.hours!;
    const dentist = entriesOf(plain).find(({ title }) => title === "Dentist")!;
    const data = withMeals(plain, above, dentist.y - top - first + above - 8);
    const { hours } = data.place.calendar;
    const screen = start({ ...wordsAlone, data });
    screen.draw(0.9);
    let near = 0;
    for (const { title, x, y, beside } of entriesOf(data)) {
      const down = y - (beside ? hours!.scrolled : 0) + titleDown(view, beside);
      const isIn = beside ? down > top + first && down < bottom : true;
      const place = nearest(screen, title, x + 16, down);
      const isThere = place !== undefined && Math.abs(place.x - x - 16) < 2 && Math.abs(place.y - down) < 2;
      assert.equal(isThere, isIn, `${title} at ${JSON.stringify(place)}, ${isIn ? "" : "not "}${x + 16}, ${down}`);
      if (isIn && beside && down < top + first + above) near++;
    }
    assert.ok(near > 0, "no entry stands where the meals were");
    // Once it has settled every hour is there, the first of them below the room of the meals.
    screen.draw(inRound(0, 1));
    const label = (at: number) => (screen.words() as Words[]).find(({ text }) => text === data.hours!.labels[at]) ?? assert.fail(data.hours!.labels[at]);
    const hour = label(1).y - label(0).y;
    const heading = underTitle(screen, data.title).find(({ text }) => text.length > 3 && data.days[0].heading.startsWith(text))!;
    assert.ok(label(0).y - heading.y > above / hours!.height * hour, "the room of the meals is gone");
  });
}

test("an agenda that is scrolled on its page begins there, and has the dates that are in sight and no others", () => {
  // Two dates are above the window, and the last is below the calendar's end.
  const [scrolled, bottom] = [300, 760];
  const data: CalendarData = { ...views.agenda, place: { ...views.agenda.place, calendar: { ...views.agenda.place.calendar, y: top - scrolled, bottom } } };
  const rows = data.place.calendar.dates!.map(({ row }) => ({ from: top - scrolled + row.y, to: top - scrolled + row.y + row.height }));
  const screen = start({ ...wordsAlone, data });
  screen.draw(0.9);
  const shown = data.days.map((day, at) => ({ ...day, places: data.place.calendar.dates![at].events, inSight: rows[at].to > 98 && rows[at].from < bottom }));
  assert.deepEqual(shown.map(({ inSight }) => inSight), [false, false, true, true, true, true, true, false]);
  for (const { events, places, inSight } of shown) for (const [at, { title }] of events.entries()) {
    const [across, down] = [left + places[at].x + 16, top - scrolled + places[at].y + titleDown("agenda", false)];
    if (!inSight || down < 150 || down > bottom) continue;
    const place = nearest(screen, title, across, down);
    assert.ok(place && Math.abs(place.x - across) < 2 && Math.abs(place.y - down) < 2, `${title} at ${JSON.stringify(place)}, not ${across}, ${down}`);
  }
  screen.draw(inRound(0, 1));
  for (const { heading, events, inSight } of shown) {
    // The clock's own date, in the row above, is one of them.
    assert.equal(underTitle(screen, data.title).some(({ text }) => text === heading), inSight, heading);
    for (const { title } of events) if (inSight || !shown.some((other) => other.inSight && other.events.some((event) => event.title === title))) assert.equal(screen.placeOf(title) !== undefined, inSight, title);
  }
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
  test(`all-day events of a ${view} that scroll away with its hours go up with them under its dates as far as the page has them scrolled${meals ? ", with planned meals between" : ""}, and are all there above the hours once it has settled`, () => {
    // The first of them is out of sight and others are not, and nothing under the dates stays in place.
    const many = viewOf(view, views[view].title, views[view].days.map(({ date }, day) => ({ date: date!, entries: [
      ...Array.from({ length: view === "week" ? 3 : 12 }, (_, at) => ({ title: `Trip ${day} ${at}`, lane: at })),
      { title: `Choir ${day}`, from: 60, to: 120 }, { title: `Dentist ${day}`, from: 660, to: 720 },
    ] })), { first: 0, last: 24 });
    const scrolled = 100;
    const data = withAllDayScrolling(meals ? withMeals(many, meals) : many, scrolled);
    const hours = data.place.calendar.hours!;
    const from = top + hours.y - hours.above;
    const screen = start({ ...wordsAlone, data });
    screen.draw(0.9);
    const seen = { in: 0, out: 0 };
    for (const { title, x, y, beside } of entriesOf(data)) {
      const down = y - scrolled + titleDown(view, beside);
      const isIn = down > from && down < bottom;
      const place = nearest(screen, title, x + 16, down);
      const isThere = place !== undefined && Math.abs(place.x - x - 16) < 2 && Math.abs(place.y - down) < 2;
      assert.equal(isThere, isIn, `${title} at ${JSON.stringify(place)}, ${isIn ? "" : "not "}${x + 16}, ${down}`);
      if (!beside) seen[isIn ? "in" : "out"]++;
    }
    assert.ok(seen.in > 0 && seen.out > 0, JSON.stringify(seen));
    screen.draw(inRound(0, 1));
    const first = (screen.words() as Words[]).find(({ text }) => text === data.hours!.labels[0]) ?? assert.fail("no first hour");
    for (const { title, beside } of entriesOf(data)) {
      const place = screen.placeOf(title) ?? assert.fail(title);
      if (!beside) assert.ok(place.y < first.y, `${title} is not above the hours`);
    }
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

// The fullest there are, scrolled to where they flash most: a week and a short day to their first hour, a long day to where it opens.
for (const [view, rows, scrolled] of [["week", 3, 168], ["day", 4, 438], ["day", 16, 1280]] as const) for (const theme of rows === 16 ? ["light"] as const : ["light", "dark"] as const) {
  test(`no part of the screen flashes more than twice in any second as the fullest ${view} opens with ${rows} rows of all-day events that scroll away with its hours, scrolled by ${scrolled} px, ${theme}`, async (t) => {
    const screen = start({ ...inFinerDetail, theme, data: fullAllDay(view, rows, scrolled) });
    const from = screen.secondAt(1);
    await assertFlashesLittle(t, screen, from, screen.secondAt(openingLasts - 0.1) - from);
  });
}

test("no part of the screen flashes more than twice in any second as a day opens whose page has scrolled past an empty morning to a full evening", async (t) => {
  // The flashes are where the hours show, under the headings, and not where they would be unscrolled.
  const evening = viewOf("day", views.day.title, [{ date: "2027-06-10", entries: Array.from({ length: 60 }, (_, at) => ({
    title: `Neighbourhood committee ${at}`, isFor: [["Maren"], ["Otis"], ["Juno"], [], ["Juno", "Otis"]][at % 5], from: (14 + Math.floor(at / 6)) * 60, to: (14 + Math.floor(at / 6)) * 60 + 54, column: at % 6, columns: 6,
  })) }], { first: 0, last: 24, scrolled: 800 });
  const screen = start({ ...inFinerDetail, data: evening });
  const from = screen.secondAt(1);
  await assertFlashesLittle(t, screen, from, screen.secondAt(3.5) - from);
});

test("a view that no page has laid out shows each date with the count of its entries, and one with nothing on it says so", () => {
  for (const view of otherViews) {
    const { dates: _, hours: __, ...calendar } = views[view].place.calendar;
    const screen = start({ ...wordsAlone, data: { ...views[view], place: { ...views[view].place, calendar } } });
    screen.draw(inRound(0, 1));
    const counts = views[view].days.map(({ events, more }) => events.length + more).filter((count) => count > 0).map((count) => `${count} more`);
    assert.deepEqual((screen.words() as Words[]).map(({ text }) => text).filter((text) => text.endsWith(" more")).sort(), counts.sort(), view);
    const empty = start({ ...wordsAlone, data: { ...viewOf(view, "Nothing", view === "agenda" ? [] : [{ date: "2027-06-07", entries: [] }]), empty: "No events." } });
    empty.draw(inRound(1, heapUp - 14));
    empty.draw(inRound(1, 0.5));
    assert.ok(empty.placeOf("No events."), view);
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

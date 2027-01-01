// The idle module: what a wall display does when nobody touches it. After the time its idle settings say (idle-timing.ts) it draws a
// picture over the page: a screensaver, or with reduced effects a still calendar (still-calendar.ts), in which no
// screensaver has a say. The screensaver is the built-in one, or a plugin that runs in a frame of its own and answers
// each call when it is done with it: one that fails or hangs is ended, and the still calendar takes its place. Later,
// or instead, it goes dark: the picture ends and the page is covered in plain black. One touch ends
// either and does nothing else. The end of the display's night hours ends either with no touch. A page that is opened
// counts as a touch, and one that comes in place of another by itself does not (last-touch.ts). It is told what happens
// through adapters (clock, storage, input, page, the layer it draws on, and what has power over the screen) and touches
// nothing else, so that Node tests can say what happens with the in-memory ones (idle-display-memory.ts) and read what
// the household would see. Browser source (ADR-0013). The browser adapters are in idle-display-browser.ts.
import { idleShows, isNight, nightEnded } from "./idle-timing.ts";
import { cameByItself, keptDarkSaid, keptLastTouch } from "./last-touch.ts";
import { stillPlace } from "./still-calendar.ts";
import type { IdleSettings } from "./idle-settings.ts";
import type { IdleShows } from "./idle-timing.ts";
import type { PluginCall, PluginStatus, PluginTakes } from "./screensaver-plugin.ts";
import type { CalendarData, CalendarPlace, PaintedCanvas, Screensaver, ScreensaverNow, ScreensaverTheme, ScreenSize } from "./screensaver.ts";
import type { StillCalendar, StillPlace } from "./still-calendar.ts";
import type { CalendarSnapshot } from "./calendar-snapshot.ts";
import type { WallClock, WallIdleness, WallStorage } from "./wall-connection.ts";

/** Something a person did at the wall display, as the input adapter tells it. */
export type IdleInput =
  /** A finger, a pen or a mouse button goes down. */
  | { kind: "press"; pointer: number }
  /** It is lifted, or the browser gives it up. */
  | { kind: "lift"; pointer: number }
  | { kind: "key down"; key: string; repeats: boolean }
  | { kind: "key up"; key: string }
  /** What the browser tells of a key that types something, between it going down and up. */
  | { kind: "key press" }
  /**
   * `move`: a pointer moves. `click`: what a lift is followed by, or a control pressed with no pointer. `input`: a
   * field's value changes. `echo`: anything else the browser tells of a pointer: what a long press opens, a drag, and the
   * touch and mouse events beside its presses, moves and lifts.
   */
  | { kind: "move" | "wheel" | "click" | "input" | "echo" };

/** Input adapter: everything done at the display, before the page is told. */
export type IdleInputs = {
  /** The page is not told of what the listener says to swallow, and the browser does nothing for it. */
  listen(listener: (input: IdleInput) => "swallow" | undefined): void;
};

/** Page adapter: the wall page under the picture, which the module never changes. */
export type IdlePage = {
  hidden(): boolean;
  /** Whether the page is one of a paired wall display. The pages that pair one are there to be read, and nothing covers them. */
  paired(): boolean;
  /** The display's idle settings as the page states them, and the default ones on a page that states none. */
  idleSettings(): IdleSettings;
  /** The calendar on screen. Undefined on a page that shows none a screensaver can draw, and until it is shown. */
  calendar(): CalendarData | undefined;
  /**
   * The calendar of a snapshot reply as the page would show it at its size of now, with the entries that it would draw
   * and no other; without a reply, the page's own. Without a place where the page could not lay the reply out: every
   * date then counts its entries and draws none. Undefined for one a screensaver cannot draw, and without a reply on a
   * page that is hidden.
   */
  laidOut(snapshot?: CalendarSnapshot): Omit<CalendarData, "place"> & { place?: CalendarPlace } | undefined;
  /** The household's time by the server's clock, and how long until the next minute begins. */
  time(): { now: ScreensaverNow; untilNextMinute: number };
  /** The display's theme, with a colour for each profile of the calendar given. */
  theme(calendar: Pick<CalendarData, "profiles">): ScreensaverTheme;
  /** Whether the display is set to reduced effects, or its browser asks for less motion. */
  wantsLessMotion(): boolean;
  /** Takes focus off a field, so that an on-screen keyboard goes away. Returns what gives it back, with its caret. */
  releaseField(): () => void;
  /** `left`: another window has the keyboard now, and the page is not told of the keys released there. */
  listen(listener: (happened: "hidden" | "shown" | "left" | "resized" | "appearance changed" | "calendar shown") => void): void;
};

/** What the layer tells of a plugin's run. `unavailable`: the server did not send the plugin, which has not failed by that. */
export type PluginSays = PluginStatus | { status: "unavailable" };

/** One run of a screensaver plugin. It is told each call, and says so when it is done with each, one after another. */
export type PluginRun = {
  tell(call: PluginCall): void;
  /** Its first frame is drawn: what it takes the place of goes. */
  covers(): void;
  /**
   * Ends it without waiting for it, whatever it is doing. It hears a `stop` told just before only where another run takes
   * its place, since its frame stays until that has drawn.
   */
  end(): void;
};

/** Layer adapter: what lies over the whole page, a canvas, a plugin's frame or plain black. */
export type IdleLayer = {
  /** Puts the canvas over the page. */
  cover(): { canvas: PaintedCanvas; size: ScreenSize };
  /**
   * Puts a frame over the page in which the display's screensaver plugin runs. Whatever was on screen stays there until
   * the run covers it. Nothing is said before this has returned. Absent where the display has no plugin.
   */
  coverWithPlugin?(says: (said: PluginSays) => void): PluginRun;
  /** Draws a still calendar over the page, in place of the canvas if that is there. One that is there already is drawn again, at once and whole. */
  drawStillCalendar(still: StillCalendar): void;
  /** Puts plain black over the page, in place of the canvas if that is there. Nothing of the page shows meanwhile. */
  coverInBlack(): void;
  size(): ScreenSize;
  /** Calls `draw` as the screen is about to be drawn, with the time of that in milliseconds. Returns what stops it. */
  eachFrame(draw: (time: number) => void): () => void;
  /** Shows the page and lies over it, so that what is done to the display lands on the layer. */
  turnClear(): void;
  remove(): void;
  /** Says something over a picture, at the bottom right and this far from its middle place there. Undefined: says nothing. */
  label(said: IdleLabel | undefined): void;
};

export type IdleLabel = { words: string; place: StillPlace };

/**
 * Screen adapter: what has power over the screen behind the page, as the packaged client's kiosk session has
 * (kiosk-link.ts). It is told, and never waited for.
 *
 * Powering the screen off hides the page, and a page that is hidden is not dark any more, so that it is awake when it is
 * shown again. `awake` is not called for that, nor for being shown: in the kiosk, a touch gives the screen its power back,
 * and calling it as the page is hidden would do so at once. So whatever ends dark without a touch must call `awake` from a
 * page that is hidden and by then no longer dark here: `endNight` does as the night hours end (#367), and
 * `endDarkBehindHidden` for idle settings that the administrator changed (#366), by what is kept of `dark` being the last
 * word (last-touch.ts).
 */
export type IdleScreen = {
  /** The page goes dark. In the night hours it is told again while the page stays on screen, which it does not on one that is off. */
  dark(): void;
  /** The page has left dark, by a touch, by the end of the night hours, by other idle settings or for good. */
  awake(): void;
  /** The pairing was revoked: the display has no idle settings any more, and the page is about to be left. */
  revoked(): void;
};

export type IdleDisplay = {
  clock: Pick<WallClock, "now" | "wait">;
  storage: Pick<WallStorage, "getItem" | "setItem">;
  /** What the browser keeps for this window alone: the page before this one says there whether it came by itself. */
  session: Pick<WallStorage, "getItem" | "setItem" | "removeItem">;
  inputs: IdleInputs;
  page: IdlePage;
  layer: IdleLayer;
  screensaver: Screensaver;
  /** Left out where nothing has power over the screen, as in an ordinary browser: dark is a black page there. */
  screen?: IdleScreen;
};

/**
 * How long after the waking touch is lifted the clear layer stays. A click, and the mouse events a browser makes of
 * a touch, come after the lift, and may not come at all, as after a long press or a drag.
 */
const touchSettles = 300;

/**
 * How long the clear layer stays for something that is still down. A panel can go on holding a contact nobody makes,
 * and the page is not covered for ever by one. The lift of a touch that is held for longer, and its click, are still
 * taken.
 */
const longestTouch = 30_000;

/**
 * About 30 frames a second, with room for a screen whose frames come a little early. The room lets a few more through on
 * a screen whose frames do not divide so: 33 a second at 100 Hz or 165 Hz.
 */
const leastFrameTime = 1000 / 30 - 4;

/** The most a screensaver's time moves on in one frame, so that a pause does not make it jump. */
const mostFrameTime = 100;

/**
 * The least time between two changes of whether a picture says that the connection is lost. A network that comes and goes
 * many times a second would have the label flash.
 */
const leastBetweenLabels = 2000;

/** How long a plugin has from its start until its first frame is drawn, and how long for any call after that. */
const longestToFirstFrame = 5000;
const longestCall = 2000;

/**
 * The longest a display with night hours goes without looking what is due. It would look at the right moment by itself, but
 * for a clock that is set right meanwhile, or a computer that slept: neither moves what it waits for, and nobody is there
 * to touch a display that is still dark in the morning.
 */
const longestBetweenLooks = 60_000;

/** What a picture shows. */
type Shown = { data: CalendarData; now: ScreensaverNow; theme: ScreensaverTheme };
/** What is new for a picture. `place`: the window has another size, and the calendar this place on the page. */
type News = Partial<Shown> & { place?: CalendarPlace };
/**
 * What draws a picture. A still calendar has no frames. `busy`: it is not done with what it was told last, and is asked
 * for no frame. `covers`: it has drawn, so that the page does not show; one that says nothing of either has, and is done.
 */
type Drawing = { tell(news: News): void; frame?(time: number): void; busy?(): boolean; covers?(): boolean; stop(): void };

/** The picture while it runs, and what it was last told, so that a check that brings nothing new repaints nothing. */
type Picture = Pick<Shown, "data" | "theme"> & {
  /** The reply whose calendar it shows. Until one comes it shows the page's own. */
  snapshot?: CalendarSnapshot;
  /** Whether the page could lay it out. */
  measured?: boolean;
  still: boolean;
  covers(): boolean;
  tell(news: News): void;
  attempt(action: () => void): void;
  end(): void;
};

/** Starts the idle module on a page. What it returns is the connection module's side of it. */
export function startIdleDisplay({ clock, storage, session, inputs, page, layer, screensaver, screen }: IdleDisplay): WallIdleness {
  const lastTouch = keptLastTouch({ clock, storage });
  const darkSaid = keptDarkSaid(session);
  /** The display's idle settings as they were followed last. */
  let settings = page.idleSettings();
  /** How far the server's clock is ahead of the display's own by its latest answer. Until one comes the page says so. Only night hours go by it. */
  let serverAhead: number | undefined;
  const aheadNow = () => settings.nightHours ? serverAhead ?? page.time().now.instant - clock.now() : 0;
  /** When the display last looked what is due, by the server's clock: a night that ended since then has ended now. */
  let lookedAt = clock.now() + aheadNow();
  let stopWaiting: (() => void) | undefined;
  /** What the times said at the last look. The page can be on screen all the same, as one without a calendar is. */
  let due: IdleShows = "calendar";
  /** The picture over the page, while there is one. */
  let picture: Picture | undefined;
  /** The page is covered in black. There is no picture then. */
  let dark = false;
  /** Gives a field the focus it lost as the page was covered. */
  let giveFocusBack = () => {};
  /** No picture starts before the next touch or the end of a night: the last one failed, or what it showed may not be shown any more. */
  let awaitsTouch = false;
  /**
   * The display's plugin failed on this page. It stays off until the display opens another page, and the still calendar takes
   * its place at every idle time. So nothing sets this back: no touch, and nothing else that counts as one or has another
   * picture start, such as the end of the night hours (#367).
   */
  let pluginFailed = false;
  /** The server did not send the plugin. It has not failed by that: the built-in screensaver takes its place until the next touch. */
  let pluginNotSent = false;
  let serverLost = false;
  /** Whether the picture says so, since when it does or does not, and the wait until it may change that. */
  const label: { shown: boolean; changedAt: number; stopWaiting?: () => void } = { shown: false, changedAt: -Infinity };
  /** While the clear layer waits for the waking touch to be over: what is still down, since when, and the wait. */
  let waking: { down: Set<number>; changedAt: number; stopWaiting?: () => void } | undefined;
  /** What was still down when the clear layer went, and when the last of it was lifted: its click is the waking touch's. */
  const outlasting = { down: new Set<number>(), liftedAt: -Infinity };
  /** The waking key, and what is pressed while it is down, each until it is released. */
  const wakingKeys = new Set<string>();
  /** The page is not replaced before a waking key is released, or this ends the wait for that. */
  let stopWaitingForKey: (() => void) | undefined;
  /** The page is to be replaced: nothing that is done to the display reaches it any more. */
  let toBeReplaced = false;
  /** A page that came in place of another by itself may be told first of a key that is held since the page before it. */
  let keyFromBefore = false;
  /** The page is on its way to pairing: nothing covers it any more, and a touch reaches it only if nothing did. */
  let over: { taken: boolean } | undefined;
  const releaseListeners: (() => void)[] = [];
  const uncoverListeners: (() => void)[] = [];

  /** Tells what has power over the screen, if anything has. Whatever it makes of that, the page goes on. */
  function tellScreen(happened: keyof IdleScreen) {
    try { screen?.[happened](); } catch { /* The page goes dark and wakes without it. */ }
  }

  /**
   * The disconnected calendar page has no word with what powers the screen. Hidden, it leaves what is kept of dark to the
   * live page that comes after it, which says then what this one could not: that a night has ended, for one.
   */
  function sayAwake() {
    tellScreen("awake");
    if (screen || !page.hidden()) darkSaid.over();
  }

  function sayDark() {
    tellScreen("dark");
    const [now, touchedLast] = [clock.now(), lastTouch.read()];
    darkSaid.said({ at: now + aheadNow(), lastTouch: touchedLast, idleFor: now - touchedLast, settings: JSON.stringify(settings), ...!screen && { untold: true } });
  }

  /**
   * Has the screen's power back if dark took it, which hid the page, and is over by now: only this says so, since a hidden
   * page is dark no more. The page is awake once it is shown, and its times start then. By the settings it was said by,
   * dark lasts until a night ends, or until the end of a later night that it was kept into. By others it is judged anew,
   * and the display has then been idle for at least as long as it had by then, however far its clock was set back since:
   * without that, dark would seem not due yet.
   */
  function endDarkBehindHidden() {
    const said = darkSaid.read();
    if (!screen || !said || !page.hidden()) return;
    const [now, ahead] = [clock.now(), aheadNow()];
    const over = said.settings === JSON.stringify(settings) ? nightEnded(settings, said.at, now + ahead) && !isNight(settings, now + ahead)
      : idleShows({ now, lastTouch: Math.min(said.lastTouch, now - said.idleFor), hidden: false, settings, serverAhead: ahead }).shows !== "dark";
    if (over) sayAwake();
  }

  /**
   * Tells the screen of a night's dark that it does not follow: once behind a page that is hidden, which goes dark no more,
   * and again each minute behind one that is dark and still on screen, as when nothing watched for the waking touch or the
   * word was lost. The disconnected calendar page tells nobody, and keeps it for the live page.
   */
  function keepNightDark() {
    const now = clock.now() + aheadNow();
    if (!isNight(settings, now)) return;
    const said = darkSaid.read();
    if (page.hidden()) {
      if ((!said || said.untold) && idleShows({ now: clock.now(), lastTouch: lastTouch.read(), hidden: false, settings, serverAhead: aheadNow() }).shows === "dark") sayDark();
    } else if (dark && said && Math.abs(now - said.at) >= longestBetweenLooks) sayDark();
  }

  /** Whether the page is covered, by a picture or in black. */
  function covered() {
    return picture !== undefined || dark;
  }

  function holdsPage() {
    return covered() || waking !== undefined || stopWaitingForKey !== undefined;
  }

  /** Takes away what lies over the page, or leaves a clear layer over one that is to be replaced. */
  function clearAway() {
    if (toBeReplaced) layer.turnClear();
    else layer.remove();
  }

  /** Lets the page go, once it is not covered and the touch that ended that is over. */
  function release() {
    if (!holdsPage()) for (const listener of releaseListeners) listener();
  }

  /** The display is touched, or its night ends, which counts as that: the times start again, and a built-in screensaver that failed may start again. */
  function startAnew() {
    awaitsTouch = false;
    pluginNotSent = false;
    lastTouch.touched();
  }

  function touched() {
    startAnew();
    // A look that waits for the calendar's end finds the later touch and waits again. One that waits for dark is too late.
    if (!stopWaiting || due !== "calendar") look();
  }

  /** What is due now by the display's idle settings. */
  const showsNow = () => idleShows({ now: clock.now(), lastTouch: lastTouch.read(), hidden: page.hidden(), settings, serverAhead: aheadNow() });

  /** Decides what the display shows now, and waits until that can change. */
  function look() {
    stopWaiting?.();
    stopWaiting = undefined;
    if (over || !page.paired()) return;
    const uncovered = endNight();
    // Only a touch ends dark, the page being hidden, other idle settings, or the end of the night: whatever else happens needs no look.
    if (dark && !settings.nightHours) return;
    const { shows, lookAgainIn } = showsNow();
    if (lookAgainIn !== undefined) stopWaiting = clock.wait(settings.nightHours ? Math.min(lookAgainIn, longestBetweenLooks) : lookAgainIn, look);
    keepNightDark();
    if (dark) return;
    due = shows;
    if (shows === "dark") goDark();
    // The page says when any of this changes. A picture that runs goes on.
    else if (shows === "screensaver" && !picture && !awaitsTouch) {
      const data = page.calendar();
      if (data) start(data);
    }
    if (uncovered) release();
  }

  /**
   * Has the calendar back as the night hours end, with nobody touching the display. The times count from now, as from a
   * touch: the next answer of the server can put its clock a moment back again, into the night. Returns whether that
   * uncovered the page. One that is hidden is not covered, and is awake as it is shown: its screen is told, whatever took
   * the power from it.
   */
  function endNight() {
    const [before, now] = [lookedAt, clock.now() + aheadNow()];
    lookedAt = now;
    if (!nightEnded(settings, before, now)) return false;
    startAnew();
    if (dark || page.hidden()) sayAwake();
    if (!covered()) return false;
    uncover();
    clearAway();
    return true;
  }

  /** Follows the idle settings that the page states now, if they are others than before. Nobody has touched the display. */
  function followSettings() {
    const next = page.idleSettings();
    if (JSON.stringify(next) === JSON.stringify(settings)) return;
    settings = next;
    // No night of theirs has ended here.
    lookedAt = clock.now() + aheadNow();
    const { shows } = showsNow();
    const stays = shows === "dark" || shows === "screensaver" && picture;
    if (!over) endDarkBehindHidden();
    if (over || !covered() || stays) return look();
    if (dark) sayAwake();
    // What covers the page is not due any more. Another picture can take the place of dark, and the page is not let go between the two.
    uncover();
    look();
    if (covered()) return;
    clearAway();
    release();
  }

  function goDark() {
    // Before anything that can fail or take its time.
    sayDark();
    letGoOfTouch();
    // A picture has taken the focus already.
    if (picture) picture.end();
    else giveFocusBack = page.releaseField();
    dark = true;
    layer.coverInBlack();
  }

  /** Ends what covers the page. The layer is for the caller to take away. */
  function uncover() {
    // The browser draws nothing before all of this is done.
    for (const listener of uncoverListeners) listener();
    picture?.end();
    dark = false;
    giveFocusBack();
    giveFocusBack = () => {};
  }

  /** Has a picture that runs say that the connection is lost while the server is, a few px from where it was each minute. */
  function labelPicture() {
    label.stopWaiting?.();
    label.stopWaiting = undefined;
    if (label.shown !== serverLost) {
      const wait = leastBetweenLabels - Math.abs(clock.now() - label.changedAt);
      if (wait > 0) label.stopWaiting = clock.wait(wait, () => picture?.attempt(labelPicture));
      else Object.assign(label, { shown: serverLost, changedAt: clock.now() });
    }
    layer.label(label.shown ? { words: "Connection lost", place: stillPlace(minuteOf(page.time().now.instant)) } : undefined);
  }

  function takeLabelAway() {
    label.stopWaiting?.();
    Object.assign(label, { shown: false, changedAt: -Infinity, stopWaiting: undefined });
    layer.label(undefined);
  }

  function setServerLost(lost: boolean) {
    serverLost = lost;
    picture?.attempt(labelPicture);
  }

  /** Ends the picture and shows the page, with nobody touching the display. No other starts before the next touch. */
  function giveUpPicture(end: () => void) {
    awaitsTouch = true;
    end();
    uncover();
    clearAway();
    release();
  }

  /** Has the screensaver draw on a canvas over the page. */
  function startScreensaver({ data, now, theme }: Shown, replaces: boolean): Drawing {
    const running = screensaver.start({ ...layer.cover(), data, now, theme, notice: { shown: false }, replaces, moved() {} });
    return {
      tell({ data, now, theme, place }) {
        // Whoever is new in a calendar has a colour before it is drawn.
        if (theme) running.theme?.(theme);
        if (data) running.update?.(data);
        if (now) running.clock?.(now);
        if (place) running.resize?.(layer.size(), place);
      },
      frame: (time) => running.frame(time),
      stop: () => running.stop?.(),
    };
  }

  /** Runs the display's plugin over the page. A picture that takes its place has the calendar that it had. */
  function startPlugin(cover: NonNullable<IdleLayer["coverWithPlugin"]>, { data, now, theme }: Shown, replaces: boolean): Drawing {
    let takes: PluginTakes | undefined;
    let drawn = false;
    let unanswered = 0;
    let over = false;
    /** What was new before the first frame, which is told after it. */
    let early: News = {};
    let shown = data;
    const run = cover((said) => {
      if (!over) hear(said);
    });
    const fail = () => {
      pluginFailed = true;
      changePicture();
    };
    const waitFor = (time: number) => clock.wait(time, fail);
    let stopWaiting = waitFor(longestToFirstFrame);

    function hear(said: PluginSays) {
      if (said.status === "failed") return fail();
      if (said.status === "unavailable") {
        pluginNotSent = true;
        return changePicture();
      }
      if (said.status === "moved" || unanswered === 0) return;
      unanswered--;
      if (said.status === "started") {
        takes = said.takes;
        return;
      }
      stopWaiting();
      if (unanswered > 0) stopWaiting = waitFor(longestCall + 1);
      if (drawn) return;
      // Nothing but the start and one frame is asked for before this.
      drawn = true;
      run.covers();
      tell(early);
    }

    function call(asked: PluginCall) {
      if (drawn && unanswered === 0) stopWaiting = waitFor(longestCall + 1);
      unanswered++;
      run.tell(asked);
    }

    function tell(news: News) {
      if (!drawn || !takes) {
        early = { ...early, ...news };
        return;
      }
      const { data, now, theme, place } = news;
      const { place: _, ...before } = shown;
      if (data) shown = data;
      const { place: __, ...after } = shown;
      // One that takes a new size, and no new calendar, is told of its place on the page with that.
      const changed = data !== undefined && !(place && takes.resize && JSON.stringify(before) === JSON.stringify(after));
      if (theme && !takes.theme || changed && !takes.update || place && !takes.resize) return changePicture();
      if (theme) call({ call: "theme", theme });
      if (data && takes.update) call({ call: "update", data });
      if (now && takes.clock) call({ call: "clock", now });
      if (place) call({ call: "resize", size: layer.size(), place });
    }

    call({ call: "start", options: { size: layer.size(), data, now, theme, notice: { shown: false }, replaces } });
    return {
      tell,
      frame: (time) => call({ call: "frame", time }),
      busy: () => unanswered > 0,
      covers: () => drawn || replaces,
      stop() {
        over = true;
        stopWaiting();
        run.tell({ call: "stop" });
        run.end();
      },
    };
  }

  /** Draws the still calendar over the page: once, and again for whatever it is told, in another place for each new minute. */
  function startStillCalendar(shown: Shown): Drawing {
    let minute = minuteOf(shown.now.instant);
    const draw = () => layer.drawStillCalendar({ ...shown, place: stillPlace(minute) });
    draw();
    return {
      tell({ place, ...news }) {
        if (news.now) minute++;
        shown = { ...shown, ...news };
        if (place) shown.data = { ...shown.data, place };
        draw();
      },
      stop() {},
    };
  }

  /** Whether a picture that starts now is a still one: less motion is asked for, or the plugin has failed on this page. */
  const showsStill = () => page.wantsLessMotion() || pluginFailed;

  /** Puts another picture in the place of the one that is there, with what that one had. The page under it may be hidden by now. */
  function changePicture() {
    if (!picture) return;
    const { data, snapshot, measured } = picture;
    start(data);
    if (picture) Object.assign(picture, { snapshot, measured });
  }

  /**
   * Starts a picture of the calendar in place of the one that is there: a still one, the display's plugin, or the built-in
   * screensaver, which a display without a plugin has, and which needs nothing of a server that is lost.
   */
  function start(data: CalendarData) {
    letGoOfTouch();
    const replaces = picture?.covers() ?? false;
    // A picture has taken the focus already.
    if (picture) picture.end();
    else giveFocusBack = page.releaseField();
    const still = showsStill();
    let drawing: Drawing | undefined;
    let stopFrames = () => {};
    let stopClock = () => {};
    const end = () => {
      stopFrames();
      stopClock();
      takeLabelAway();
      picture = undefined;
      try { drawing?.stop(); } catch { /* It is over whatever it says. */ }
    };
    // The household gets its calendar back whatever goes wrong with a picture of it.
    const attempt = (action: () => void) => {
      try {
        action();
      } catch {
        giveUpPicture(end);
      }
    };
    attempt(() => {
      const { now } = page.time();
      const theme = page.theme(data);
      const { coverWithPlugin } = layer;
      const started = still ? startStillCalendar({ data, now, theme })
        : coverWithPlugin && !serverLost && !pluginNotSent ? startPlugin(coverWithPlugin, { data, now, theme }, replaces)
        : startScreensaver({ data, now, theme }, replaces);
      drawing = started;
      picture = { still, data, theme, covers: started.covers ?? (() => true), tell: started.tell, attempt, end };
      labelPicture();
      if (started.frame) {
        started.frame(0);
        let shownFor = 0;
        let last: number | undefined;
        stopFrames = layer.eachFrame((time) => {
          last ??= time;
          if (started.busy?.()) return;
          if (time - last < leastFrameTime) return;
          shownFor += Math.min(mostFrameTime, time - last);
          last = time;
          attempt(() => started.frame?.(shownFor));
        });
      }
      let told = minuteOf(now.instant);
      const tellEachMinute = () => {
        stopClock = clock.wait(page.time().untilNextMinute, () => attempt(() => {
          const { now } = page.time();
          // A wait can end a moment before the minute does.
          if (minuteOf(now.instant) !== told) {
            started.tell({ now });
            labelPicture();
          }
          told = minuteOf(now.instant);
          tellEachMinute();
        }));
      };
      tellEachMinute();
    });
  }

  /** A calendar that the page could not lay out stays where the picture has the one before it. */
  function withPlace(data: NonNullable<ReturnType<IdlePage["laidOut"]>>, told: Picture): CalendarData {
    return { ...data, place: data.place ?? told.data.place };
  }

  /** The display's theme, unless a running picture has all of it that this calendar needs. */
  function newTheme(told: Picture, data: CalendarData): Pick<News, "theme"> {
    const theme = page.theme(data);
    if (theme.name === told.theme.name && theme.plain === told.theme.plain && Object.entries(theme.colours).every(([name, colour]) => told.theme.colours[name] === colour)) return {};
    told.theme = theme;
    return { theme };
  }

  /** Shows the calendar at once, `clear` taking away what lies over it. The layer stays, clear, for a touch that is not over. */
  function wake(clear: () => void) {
    // Before anything that can fail or take its time.
    if (dark) sayAwake();
    clear();
    uncover();
    touched();
  }

  /** The waking touch is over, or the page is covered again. */
  function letGoOfTouch() {
    if (!waking) return;
    waking.stopWaiting?.();
    for (const pointer of waking.down) outlasting.down.add(pointer);
    waking = undefined;
    clearAway();
    release();
  }

  /** Follows the waking touch while the clear layer takes all of it: it is over a moment after its last lift. */
  function followWakingTouch(input: IdleInput) {
    const now = clock.now();
    waking ??= { down: new Set(), changedAt: now };
    if (input.kind === "press") {
      // A press on its own is a touch of its own. What an earlier one left down is a contact that a panel goes on
      // holding, or whose lift the browser never told of: it does not keep this touch from being the last one taken.
      if (Math.abs(now - waking.changedAt) >= touchSettles) {
        for (const pointer of waking.down) outlasting.down.add(pointer);
        waking.down.clear();
      }
      waking.down.add(input.pointer);
    } else if (input.kind === "lift") waking.down.delete(input.pointer);
    // Nothing else begins the wait again, such as a mouse that moves on after its click.
    else if (waking.stopWaiting && input.kind !== "wheel") return;
    waking.changedAt = now;
    waking.stopWaiting?.();
    waking.stopWaiting = clock.wait(waking.down.size === 0 ? touchSettles : longestTouch, letGoOfTouch);
  }

  inputs.listen((input) => {
    if (over) return over.taken ? "swallow" : undefined;
    if (input.kind === "key down" || input.kind === "key press" || input.kind === "key up") return takeKey(input);
    if (covered()) {
      if (input.kind === "press" || input.kind === "wheel" || input.kind === "click") {
        wake(() => layer.turnClear());
        followWakingTouch(input);
      } else if (input.kind === "input") {
        wake(clearAway);
        release();
      }
      return "swallow";
    }
    if (input.kind !== "echo" && input.kind !== "lift") touched();
    if (waking && input.kind !== "input") {
      followWakingTouch(input);
      return "swallow";
    }
    return endsWakingTouch(input) || toBeReplaced ? "swallow" : undefined;
  });

  /** Whether this is the end of a waking touch that the clear layer did not wait for. */
  function endsWakingTouch(input: IdleInput) {
    if (input.kind === "press") {
      outlasting.down.delete(input.pointer);
      outlasting.liftedAt = -Infinity;
    } else if (input.kind === "lift" && outlasting.down.delete(input.pointer)) {
      outlasting.liftedAt = clock.now();
      return true;
    }
    return input.kind === "click" && Math.abs(clock.now() - outlasting.liftedAt) < touchSettles;
  }

  function takeKey(input: Extract<IdleInput, { kind: "key down" | "key press" | "key up" }>) {
    if (covered()) {
      if (input.kind === "key down") {
        wakingKeys.add(input.key);
        wake(clearAway);
        stopWaitingForKey = clock.wait(longestTouch, letGoOfKey);
      }
      return "swallow";
    }
    touched();
    if (input.kind === "key down") {
      if (!input.repeats) keyFromBefore = false;
      else if (keyFromBefore) wakingKeys.add(input.key);
    }
    // Pressed anew: the browser never told of its release.
    if (input.kind === "key down" && !input.repeats && wakingKeys.has(input.key)) wakingKeys.clear();
    const taken = wakingKeys.size > 0;
    if (taken && input.kind === "key down") wakingKeys.add(input.key);
    else if (input.kind === "key up") wakingKeys.delete(input.key);
    if (wakingKeys.size === 0) letGoOfKey();
    return taken || toBeReplaced ? "swallow" : undefined;
  }

  /** The waking key is released, or is not waited for any longer. */
  function letGoOfKey() {
    if (!stopWaitingForKey) return;
    stopWaitingForKey();
    stopWaitingForKey = undefined;
    release();
  }

  page.listen((happened) => {
    if (over) return;
    if (happened === "left" || happened === "hidden") {
      wakingKeys.clear();
      letGoOfKey();
    }
    // Shown again, the page is awake. In the kiosk that is how the screen's power comes back.
    if (happened === "hidden") {
      if (covered()) {
        uncover();
        clearAway();
        release();
      }
      letGoOfTouch();
      look();
    } else if (happened === "shown") {
      darkSaid.over();
      touched();
    } else if (!picture) {
      // Every reply states the appearance again, also while a waking touch is down: a look leaves that touch alone.
      if (happened !== "left") look();
    } else if (happened === "appearance changed" && picture.still !== showsStill()) {
      changePicture();
    } else {
      const told = picture;
      told.attempt(() => {
        if (happened === "appearance changed") {
          const { theme } = newTheme(told, told.data);
          if (theme) told.tell({ theme });
        } else if (happened === "resized" || happened === "calendar shown") {
          // The page fits its month to the window after it says that it was resized, and may then have the calendar in another place.
          // One that is hidden has none to measure: the picture keeps what it had.
          const data = withPlace(page.laidOut(told.snapshot) ?? told.data, told);
          if (happened === "calendar shown" && JSON.stringify(data) === JSON.stringify(told.data)) return;
          told.data = data;
          told.tell({ data, place: data.place });
        }
      });
    }
  });
  // Whoever opens a page, or starts the display, sees it: that is a touch.
  if (cameByItself({ clock, session })) keyFromBefore = true;
  else lastTouch.touched();
  // A page that is not paired has no settings to go by.
  if (page.hidden() && page.paired()) endDarkBehindHidden();
  else darkSaid.over();
  look();

  const idleness: WallIdleness = {
    holdsPage,
    onRelease(listener) { releaseListeners.push(listener); },
    onUncover(listener) { uncoverListeners.push(listener); },
    showCalendar(snapshot) {
      serverAhead = snapshot.refreshedAt - clock.now();
      setServerLost(false);
      const told = picture;
      told?.attempt(() => {
        // Most checks bring what the last did. The page then has nothing to lay out, unless it could not do so before.
        if (told.measured && told.snapshot && told.snapshot.title === snapshot.title && told.snapshot.month === snapshot.month && told.snapshot.calendarHtml === snapshot.calendarHtml) return;
        const laidOut = page.laidOut(snapshot);
        if (!laidOut) return;
        told.snapshot = snapshot;
        told.measured = laidOut.place !== undefined;
        const data = withPlace(laidOut, told);
        if (JSON.stringify(data) === JSON.stringify(told.data)) return;
        told.data = data;
        told.tell({ data, ...newTheme(told, data) });
      });
    },
    loseServer: () => setServerLost(true),
    idleSettingsChanged(snapshot) {
      const before = picture;
      followSettings();
      // A picture that begins by this has the page's calendar, which can be older.
      if (snapshot && picture !== before) idleness.showCalendar(snapshot);
    },
    endPicture() {
      if (picture) giveUpPicture(picture.end);
    },
    keepTouchesFromPage() {
      toBeReplaced = true;
      // A waking key has no layer over the page.
      if (!covered()) layer.turnClear();
    },
    giveTouchesToPage() {
      if (!toBeReplaced) return;
      toBeReplaced = false;
      if (!holdsPage()) layer.remove();
    },
    end() {
      over = { taken: holdsPage() || toBeReplaced };
      stopWaiting?.();
      waking?.stopWaiting?.();
      stopWaitingForKey?.();
      waking = stopWaiting = stopWaitingForKey = undefined;
      if (dark) sayAwake();
      tellScreen("revoked");
      darkSaid.over();
      uncover();
      // The layer stays until the page is gone, and takes a touch that comes meanwhile.
      if (over.taken) layer.turnClear();
    },
  };
  return idleness;
}

function minuteOf(instant: number) {
  return Math.floor(instant / 60_000);
}

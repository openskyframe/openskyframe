// What every live wall page runs: each small page behaviour is handed its part of the page, and then the
// connection module is started on it. The disconnected calendar page runs the connection module, which starts the
// widgets' behaviours (widget-behaviours.ts) on the regions it draws.
// Browser source (ADR-0013). With the browser adapters (wall-connection-browser.ts) this is the only place a wall
// page's script touches the browser itself. The Firefox suite is what proves it.
import { keepAllDayLength } from "./all-day-length.ts";
import { eventDrafts } from "./event-drafts.ts";
import { openEventPanel } from "./event-panel-browser.ts";
import { keepEventLength } from "./event-time.ts";
import { showEventTimeControls } from "./event-time-control.ts";
import { showEventTypeFields } from "./event-type-fields.ts";
import { fallingPieces } from "./falling-pieces.ts";
import { workerOrPage } from "./falling-reckoner.ts";
import { slicedReckoner, workerReckoner } from "./falling-reckoner-browser.ts";
import { defaultIdleSettings } from "./idle-settings.ts";
import { statedIdleSettings } from "./stated-idle-settings.ts";
import { keepFocusedFieldInView } from "./focused-field.ts";
import { startBrowserIdleDisplay } from "./idle-display-browser.ts";
import { kioskLink, openedByClient } from "./kiosk-link.ts";
import { giveBrowserSignsOfLife } from "./signs-of-life-browser.ts";
import { postToClient } from "./kiosk-link-browser.ts";
import { awaitPairingApproval, warnBeforeCodeExpires } from "./pairing-approval.ts";
import { showRecurrenceFields } from "./recurrence-fields.ts";
import { startWidgetBehaviours } from "./widget-behaviours.ts";
import { connectHandedOverAddress, rememberServerAddress } from "./server-address.ts";
import { wallScreensaverPluginPath } from "./wall-addresses.ts";
import { serverAnswerTimeout } from "./wall-connection-timing.ts";
import { keepBarClear, keepEndRegionsInRoom, markRowEnds } from "./text-size-fit.ts";
import {
  browserClock, browserSession, browserStorage, connectBrowserWallDisplay, filterChoices, fitAllDay, fitDateHeadings, fitMonth, installDisconnectedCalendarPage,
  keepFocusClear,
  resizeWatcher,
} from "./wall-connection-browser.ts";
import {
  endRegionProperty, endRegionsAttribute, frameLengthProperties, hookDataKey, hookSelector, navigationBarHeightProperty, toolbarHeightProperty, wallFormFields, wallHooks,
} from "./wall-markup.ts";
import type { EventTimePage, TimeField } from "./event-time-control.ts";
import type { BrowserWindow, PageElement } from "./wall-connection-browser.ts";
import type { PanelWindow } from "./event-panel-browser.ts";
import type { FocusedElement } from "./focused-field.ts";
import type { ReckoningWindow } from "./falling-reckoner-browser.ts";
import type { IdleWindow } from "./idle-display-browser.ts";

type Field = PageElement & { value: string; disabled: boolean };
type Checkbox = Field & { checked: boolean };
type Change = "change" | "input";
type ChangingField = Field & { defaultValue: string; addEventListener(type: Change, listener: () => void): void };

/** The parts of a browser window a live wall page uses. A page passes its own global object. */
export type WallPageWindow = BrowserWindow & {
  location: { origin: string; pathname: string; hash: string };
  sessionStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };
  fetch(path: string): Promise<{ status: number }>;
  ResizeObserver: NonNullable<BrowserWindow["ResizeObserver"]>;
  document: { activeElement: unknown; createElement(tag: string): unknown };
  Event: new (type: string, options: { bubbles: true }) => unknown;
  innerHeight: number;
  getComputedStyle(element: unknown): { fontSize: string; getPropertyValue(name: string): string };
};

type SizedElement = PageElement & {
  getBoundingClientRect(): { height: number };
  style: { setProperty(name: string, value: string): void };
};

type FilterRow = PageElement & Parameters<typeof markRowEnds>[0]["row"] & { addEventListener(type: "scroll", listener: () => void): void };

/** Starts the page's script. The page passes its own global object, and the address of the worker that is of the same version as the script. */
export function startWallPage(browser: WallPageWindow, fallingWorkerAddress: string) {
  const find = (selector: string) => browser.document.querySelector(selector);
  // The display's clock when the script began, which is taken for its clock at the page's refresh.
  const displayTimeAtRefresh = browser.Date.now();

  // Calls an action whenever one of the elements changes size, as when the text size or the font changes.
  const whenResized = resizeWatcher(browser);

  // The widgets follow the server's clock from the time the page was rendered at.
  const refreshed = find(hookSelector(wallHooks.refreshedAt));
  if (refreshed) {
    startWidgetBehaviours({
      find,
      findAll: (selector) => find("body")?.querySelectorAll(selector) ?? [],
      serverTime: Number(refreshed.dataset[hookDataKey(wallHooks.refreshedAt)]),
      displayTimeAtRefresh,
      displayTime: () => browser.Date.now(),
      later: (action, delay) => { browser.setTimeout(action, delay); },
      whenResized,
    });
  }

  // The on-screen keyboard shrinks the page to the space above it, which may hide the field it types into.
  keepFocusedFieldInView({
    focused: () => browser.document.activeElement as FocusedElement | null,
    whenResized: (action) => browser.addEventListener("resize", action),
  });

  // The header, a calendar view's toolbar among them, and the navigation bar float over what the page scrolls, at
  // whatever height the text size gives them.
  const page = browser.document.documentElement as unknown as SizedElement;
  for (const [selector, property] of [
    [".wall-calendar main > header", toolbarHeightProperty], [".navigation-bar", navigationBarHeightProperty],
  ] as const) {
    const bar = find(selector) as SizedElement | null;
    if (bar) keepBarClear({ bar, page, property, whenResized: whenResized([bar]) });
  }
  // The top and bottom regions, where a navigation bar that wraps onto more rows than the one the stylesheet counts would
  // leave the calendar less than its least height.
  const frame = find(".wall-calendar");
  const navigation = find(".wall-calendar > .navigation-bar") as SizedElement | null;
  const endRegions = () => Array.from(find("body")?.querySelectorAll(`.wall-calendar > :is([${wallHooks.region}="top"], [${wallHooks.region}="bottom"])`) ?? []);
  let fitRegions: (() => void) | undefined;
  if (frame && navigation) {
    const watch = whenResized([navigation]);
    fitRegions = keepEndRegionsInRoom({
      frame, bar: navigation, viewport: () => browser.innerHeight, attribute: endRegionsAttribute,
      room: () => {
        const ends = endRegions();
        if (ends.length === 0) return undefined;
        const computed = browser.getComputedStyle(page);
        // A length in rem, which design-tokens.ts rounds to four places, is taken to the hundredth of a px: 100 px at
        // the default text size, not 100.0008.
        const length = (property: string) => {
          const value = computed.getPropertyValue(property).trim();
          return Math.round(parseFloat(value) * (value.endsWith("rem") ? parseFloat(computed.fontSize) : 1) * 100) / 100;
        };
        const gap = length(frameLengthProperties.gap);
        return 2 * length(frameLengthProperties.margin) + length(frameLengthProperties.calendarHeight) + gap
          + ends.reduce((total, end) => total + length(endRegionProperty(end.getAttribute(wallHooks.regionSize) ?? "")) + gap, 0);
      },
      whenResized: (action) => { watch(action); browser.addEventListener("resize", action); },
    });
  }
  // A week view's row of date headings grows when a heading needs a third line, the all-day events of a week and of a day
  // leave the hours half of the height, a month view's weeks fit its calendar,
  // and what takes focus is brought clear of the headings and of the bars.
  const centre = find(".wall-calendar main") ?? find("main");
  if (centre) {
    fitDateHeadings(browser, centre);
    fitAllDay(browser, centre);
    fitMonth(browser, centre);
    keepFocusClear(centre);
    const row = centre.querySelector(filterChoices) as FilterRow | null;
    if (row) {
      markRowEnds({
        row, whenScrolled: (action) => row.addEventListener("scroll", action),
        whenResized: whenResized([row, ...Array.from(row.querySelectorAll("button"))]),
      });
    }
  }

  const addressField = find('input[name="' + wallFormFields.serverUrl + '"]') as (Field & { form: { requestSubmit(): void } | null }) | null;
  rememberServerAddress({
    origin: browser.location.origin,
    showsMonthView: find(hookSelector(wallHooks.pairedCalendar)) !== null,
    addressField,
    // Reading `localStorage` itself can throw, so it is read where the behaviour expects that.
    storage: () => browser.localStorage,
  });
  const newCodeForm = find(hookSelector(wallHooks.pairingCodeExpired)) as { requestSubmit(): void } | null;
  connectHandedOverAddress({
    origin: browser.location.origin,
    path: browser.location.pathname,
    fragment: browser.location.hash,
    addressField,
    codeExpired: newCodeForm !== null,
    submit: () => (addressField?.form ?? newCodeForm)?.requestSubmit(),
    // Reading `sessionStorage` itself can throw, so it is read where the behaviour expects that.
    session: () => browser.sessionStorage,
  });

  if (find(hookSelector(wallHooks.pairingCode))) {
    // The disconnected calendar page is installed while the display waits, so that it is there once the display is paired.
    installDisconnectedCalendarPage(browser)?.catch(() => {
      // Pairing does not depend on it.
    });
    awaitPairingApproval({
      request: (path) => browser.fetch(path),
      open: (address) => browser.location.replace(address),
      later: (action, delay) => { browser.setTimeout(action, delay); },
      session: () => browser.sessionStorage,
      // Its one form asks for a new code.
      whenSubmitted: (action) => browser.addEventListener("submit", action),
      whenRestored: (action) => browser.addEventListener("pageshow", (event) => { if (event.persisted) action(); }),
    });
    const warning = find(hookSelector(wallHooks.pairingCodeWarning));
    if (warning) {
      warnBeforeCodeExpires({
        left: Number(warning.dataset[hookDataKey(wallHooks.pairingCodeWarning)]),
        clock: browserClock(browser),
        say: (text) => { warning.textContent = text; },
      });
    }
  }

  // The draft of an event form is put back before the fields' own behaviours start, which then show what belongs to it.
  const drafts = eventDrafts({ clock: browserClock(browser), session: browserSession(browser) });
  if (find(hookSelector(wallHooks.clearCalendarSnapshot))) drafts.forgetAll();
  if (find(hookSelector(wallHooks.pairedCalendar)) && find(".receipt")) drafts.forgetSent();
  const panel = openEventPanel(browser as unknown as PanelWindow, drafts);

  const eventEditor = find(hookSelector(wallHooks.eventEditor));
  const eventType = eventEditor?.querySelector('select[name="' + wallFormFields.kind + '"]') as Field | null | undefined;
  if (eventEditor && eventType) {
    showEventTypeFields({
      eventType,
      timingFields: eventEditor.querySelectorAll(hookSelector(wallHooks.eventKind)) as Iterable<Field>,
      whenPageShown: (listener) => browser.addEventListener("pageshow", listener),
    });
  }

  const fieldNamed = (name: string) => eventEditor?.querySelector('[name="' + name + '"]') as ChangingField | null | undefined;

  // Every event editor whose all-day fields have a last day beside the first day.
  const firstDay = fieldNamed(wallFormFields.date);
  const lastDay = fieldNamed(wallFormFields.lastDate);
  if (firstDay && lastDay) {
    keepAllDayLength({ firstDay, lastDay, whenPageShown: (listener) => browser.addEventListener("pageshow", listener) });
  }

  // An event that holds both kinds of time starts by the one its event type shows.
  const startDate = () => (firstDay && (!startsAt || eventType?.value === "all-day") ? firstDay.value : startsAt?.value.slice(0, 10)) ?? "";

  const startsAt = fieldNamed(wallFormFields.startsAt);
  const endsAt = fieldNamed(wallFormFields.endsAt);
  if (startsAt && endsAt) {
    keepEventLength({ startsAt, endsAt, whenPageShown: (listener) => browser.addEventListener("pageshow", listener) });
  }

  // Only the add form and the series form have recurrence controls.
  const repeats = fieldNamed(wallFormFields.repeats);
  const ends = fieldNamed(wallFormFields.ends);
  const weekdays = eventEditor?.querySelector(hookSelector(wallHooks.recurrenceWeekdays));
  const end = eventEditor?.querySelector(hookSelector(wallHooks.recurrenceEnd));
  const message = eventEditor?.querySelector(hookSelector(wallHooks.monthsWithoutOccurrence));
  if (eventEditor && eventType && repeats && ends && weekdays && end && message) {
    const controlsOf = (group: PageElement) => group.querySelectorAll("input, select") as Iterable<Checkbox>;
    const grouped = (group: PageElement) => Object.assign(group, { controls: controlsOf(group) });
    showRecurrenceFields({
      repeats, ends, message,
      weekdays: grouped(weekdays),
      end: grouped(end),
      endFields: Array.from(end.querySelectorAll(hookSelector(wallHooks.recurrenceEnd)), grouped),
      startDate,
      whenStartChanges(listener) {
        for (const field of [eventType as ChangingField, startsAt, firstDay]) {
          for (const change of ["change", "input"] as const) field?.addEventListener(change, listener);
        }
      },
      whenPageShown: (listener) => browser.addEventListener("pageshow", listener),
    });
  }

  // After the behaviours above, so that the control shows what they made of a change.
  if (eventEditor) {
    const timeField = (field: ChangingField | null | undefined) => field as unknown as TimeField | null | undefined;
    showEventTimeControls({
      createElement: (tag) => browser.document.createElement(tag),
      changeEvent: (type) => new browser.Event(type, { bubbles: true }),
      form: eventEditor as unknown as EventTimePage["form"],
      startsAt: timeField(startsAt), endsAt: timeField(endsAt),
      dates: [firstDay, lastDay, fieldNamed(wallFormFields.endDate)].map(timeField),
      startDate,
      later: (action, delay) => browser.setTimeout(action, delay),
      cancel: (waiting) => browser.clearTimeout(waiting),
      whenPageShown: (listener) => browser.addEventListener("pageshow", listener),
    });
  }

  const paired = find(hookSelector(wallHooks.clearCalendarSnapshot)) === null;
  if (paired && openedByClient({ fragment: browser.location.hash, storage: browserStorage(browser) })) giveBrowserSignsOfLife(browser);

  // The screensaver of a wall display that nobody touches. Every live page counts touches, and one with the
  // month view starts it. The disconnected calendar page, which this does not run on, has its own (disconnected-page.ts).
  const reckoning = browser as unknown as ReckoningWindow;
  const idleness = startBrowserIdleDisplay(browser as unknown as IdleWindow, {
    clock: browserClock(browser),
    storage: browserStorage(browser),
    session: browserSession(browser),
    // In the packaged client's kiosk, the screen behind a dark page is powered off.
    screen: kioskLink({
      fragment: browser.location.hash,
      storage: browserStorage(browser),
      session: browserSession(browser),
      clock: browserClock(browser),
      paired,
      idleSettings: () => statedIdleSettings(page) ?? defaultIdleSettings,
      post: (message) => postToClient(browser as unknown as Parameters<typeof postToClient>[0], message),
    }),
    displayTimeAtRefresh,
    whenResized: (elements) => whenResized(elements as PageElement[]),
    // Its text is asked for each time it runs, so that none of it is kept on the display.
    ...page.dataset[hookDataKey(wallHooks.screensaverPlugin)] !== undefined && {
      pluginText: () => browser.fetch(wallScreensaverPluginPath, { cache: "no-store", signal: browser.AbortSignal.timeout(serverAnswerTimeout) })
        .then((reply) => reply.status === 200 ? reply.text() : undefined).catch(() => undefined),
    },
  }, fallingPieces(workerOrPage(workerReckoner(reckoning, fallingWorkerAddress), slicedReckoner(reckoning), browserClock(browser))));

  connectBrowserWallDisplay(browser, drafts, idleness, fitRegions, panel?.start());
}

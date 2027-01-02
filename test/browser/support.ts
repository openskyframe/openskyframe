import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Server } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { firefox, type BrowserContext, type BrowserContextOptions, type LaunchOptions, type Locator, type Page } from "playwright-core";
import type { Appearance } from "../../src/browser/appearance.ts";
import type { IdleSettings } from "../../src/browser/idle-settings.ts";
import { startAdministrationServer } from "../../src/server.ts";

import { testCertificates } from "../test-certificates.ts";
import { giveTime, ordinaryClock } from "./household-clock.ts";

export { testCertificates };

/**
 * What a browser is set up to ask a page for, such as its viewport and its colour-scheme preference, whether it
 * runs scripts and service workers, its own timezone, and whether it has a touch screen. `firefoxSettings` are settings of Firefox itself, by name. `textSize` is the size of text, in percent, that a person sets in Firefox's settings, which enlarges
 * text alone and not the page.
 */
export type BrowserPreferences =
  Pick<BrowserContextOptions, "viewport" | "colorScheme" | "reducedMotion" | "forcedColors" | "javaScriptEnabled" | "hasTouch" | "timezoneId" | "recordVideo" | "serviceWorkers"> & {
    textSize?: number;
    /** How many frames a second Firefox draws, for a test of what happens between one frame and the next. */
    frameRate?: number;
    firefoxSettings?: Record<string, string | number | boolean>;
  };

/** Whether Playwright closes the browser, and at SIGINT ends the process, when the process is sent a signal, as it does unless told not to. */
export type SignalHandling = Pick<LaunchOptions, "handleSIGINT" | "handleSIGTERM" | "handleSIGHUP">;

export function launchTrustedFirefox(profile: string, caPath: string, { textSize, frameRate, firefoxSettings, ...preferences }: BrowserPreferences & SignalHandling = {}) {
  mkdirSync(profile, { recursive: true });
  const trustStore = `sql:${profile}`;
  // A profile started before, as a wall display's restarted by the soak test, already has its trust store.
  if (!existsSync(join(profile, "cert9.db"))) execFileSync("certutil", ["-N", "--empty-password", "-d", trustStore], { stdio: "ignore" });
  execFileSync("certutil", ["-A", "-d", trustStore, "-n", "OpenSkyframe Browser Test CA", "-t", "C,,", "-i", caPath], { stdio: "ignore" });
  // The system text size, applied to text only, as Firefox's "Zoom text only" does.
  const firefoxUserPrefs = {
    ...textSize !== undefined && { "ui.textScaleFactor": textSize, "browser.display.os-zoom-behavior": 2 },
    ...frameRate !== undefined && { "layout.frame_rate": frameRate },
    ...firefoxSettings,
  };
  // Firefox lays a label over the bottom left corner while a page loads, and a recording shows it. In kiosk mode, as on a
  // household's display, it does not.
  const unlabelled = preferences.recordVideo && { args: ["--kiosk"] };
  return firefox.launchPersistentContext(profile, { ignoreHTTPSErrors: false, firefoxUserPrefs, ...preferences, ...unlabelled });
}

/**
 * Fails when the wall page is replaced within half a second of a snapshot reply it had no reason to act on.
 * A page that misread what it shows would reload on every reply, and each load asks again at once.
 */
export async function assertPageStays(page: Page) {
  await page.evaluate(() => { document.documentElement.dataset.stayed = "yes"; });
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.stayed), "yes", "The page was replaced");
}

/**
 * Holds `name` on the element at `value`, or off it when that is null, whatever the page's own script does to it, and
 * returns what lets go of it and puts back what the page last gave it. A live wall page checks with the server every 15
 * seconds and puts what the reply says back over what a test has set: the appearance on the root element, whether a form
 * can be sent, and its message. A plain setting is therefore gone when a reply lands before it is read (#353). What the
 * page sets is overruled before anything else can look, as a mutation observer runs at the end of the script that set it.
 */
export async function holdAttribute(held: Locator, name: string, value: string | null) {
  const hold = await held.evaluateHandle((element, { name, value }) => {
    const put = (to: string | null) => to === null ? element.removeAttribute(name) : element.setAttribute(name, to);
    let pagesOwn = element.getAttribute(name);
    const observer = new MutationObserver(() => {
      const now = element.getAttribute(name);
      if (now === value) return;
      pagesOwn = now;
      put(value);
    });
    put(value);
    observer.observe(element, { attributeFilter: [name] });
    return { release() { observer.disconnect(); put(pagesOwn); } };
  }, { name, value });
  return async () => {
    // Fails when the page was replaced meanwhile: what was read then was not held.
    await hold.evaluate((hold) => hold.release());
    await hold.dispose();
  };
}

/**
 * Closes the page given and returns a new page of the same wall display, opened at `url`, for a test that would
 * otherwise send a live wall page somewhere itself with `goto` or `reload`. Firefox cancels a page's requests when a
 * navigation starts. A live wall page whose snapshot request is cancelled counts the connection as lost and replaces
 * itself with the disconnected calendar page, and that navigation aborts the test's own: `goto` fails with
 * NS_BINDING_ABORTED (#55). A new page has no request to cancel, and the closed one can no longer navigate.
 * Without `url` the new page is returned blank, for a test that watches the navigation it then starts itself.
 * Locators, the viewport size and init scripts of the closed page do not carry over.
 */
export async function replaceWithNewPage(page: Page, url?: string) {
  const opened = await page.context().newPage();
  await page.close();
  if (url !== undefined) await opened.goto(url);
  return opened;
}

/**
 * Presses Tab until `control` has focus, as a person with a keyboard does, from wherever focus is. Fails when Tab
 * goes round the whole page without reaching it.
 */
export async function tabTo(page: Page, control: Locator) {
  await control.waitFor();
  for (let step = 0; step < 120; step++) {
    if (await control.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  assert.fail(`Tab did not reach ${control}`);
}

export const testAdministratorPassword = "window garden night lamp";

export async function signInTestAdministrator(admin: Page) {
  await admin.getByRole("heading", { name: "Administrator sign-in" }).waitFor();
  await admin.getByLabel("Administrator password").fill(testAdministratorPassword);
  await admin.getByRole("button", { name: "Sign in" }).click();
  await admin.getByRole("heading", { name: "Household administration" }).waitFor();
}

type Point = readonly [x: number, y: number];

/**
 * Fingers on the page's touch screen, for a browser that has one: each call names every finger there is, at its place
 * in the window. Playwright itself offers only a tap (`touchscreen.tap`), which it makes of the same two messages to
 * Firefox: this sends them, and the two others there are, through the Playwright version package.json pins. A panel's own
 * gestures, such as the long press that opens something or a swipe that pans, are made below this and do not come of it.
 *
 * The first finger has the pointer id 0 here, which is the mouse's. A touch screen's fingers never have it: Firefox
 * counts them from 1. It matters to a page that listens for a pointer that leaves: see `holdButton`.
 */
export function fingersOn(page: Page) {
  type Session = { send(message: "Page.dispatchTouchEvent", touch: { type: string; modifiers: number; touchPoints: { x: number; y: number }[] }): Promise<unknown> };
  const { _connection } = page as unknown as { _connection: { toImpl(page: Page): { delegate: { _session: Session } } } };
  const session = _connection.toImpl(page).delegate._session;
  const tells = (type: string) => (...fingers: Point[]) =>
    session.send("Page.dispatchTouchEvent", { type, modifiers: 0, touchPoints: fingers.map(([x, y]) => ({ x, y })) });
  return { press: tells("touchStart"), move: tells("touchMove"), lift: tells("touchEnd"), cancel: tells("touchCancel") };
}

/**
 * A finger for a button that does something while it is held: `press` puts it on the button's middle, and `reaches` waits
 * for what the page makes of that, which fails with what was under the finger and the last the page heard of any pointer.
 *
 * The mouse is put there first. Firefox goes on telling the page where the mouse is, at the place of the last tap, whenever
 * the page has been drawn anew under it. With the finger's own id (`fingersOn`) that says the finger has left the button.
 */
export async function holdButton(page: Page, button: Locator) {
  // All that a tap waits for, without the tap: the button stands still, in view, with nothing over it.
  await button.tap({ trial: true });
  const box = await button.boundingBox();
  assert.ok(box);
  const at: Point = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(...at);
  await page.evaluate(() => {
    const heard: string[] = [];
    Object.assign(globalThis, { pointersHeard: heard });
    for (const type of ["pointerdown", "pointerup", "pointercancel", "pointerout"]) addEventListener(type, (event) => {
      const { pointerId, pointerType, clientX, clientY, target } = event as PointerEvent;
      const on = target instanceof Element ? target.getAttribute("aria-label") ?? target.className : "the page";
      heard.push(`${type} of ${pointerType} ${pointerId} at ${clientX},${clientY} on "${on}"`);
    }, true);
  });
  const fingers = fingersOn(page);
  return {
    at,
    press: () => fingers.press(at),
    move: (to: Point) => fingers.move(to),
    lift: (from: Point = at) => fingers.lift(from),
    async reaches(what: string, isReached: () => Promise<unknown>) {
      try {
        await isReached();
      } catch (error) {
        const told = await page.evaluate(([x, y]) => {
          const under = document.elementFromPoint(x, y);
          return `under the finger: "${under?.getAttribute("aria-label") ?? under?.className}"; pointers heard: ${(globalThis as unknown as { pointersHeard?: string[] }).pointersHeard?.slice(-4).join("; ") || "none"}`;
        }, [...at]);
        throw new Error(`Held at ${at}, the button did not reach ${what}; ${told}`, { cause: error });
      }
    },
  };
}

/** Claims the installation with the setup code and signs the administrator in, pairing no wall display. */
export async function claimHousehold(admin: Page, origin: string, setupCode: string) {
  await admin.goto(origin);
  await admin.getByLabel("Setup code").fill(setupCode);
  await admin.getByLabel("Administrator password").fill(testAdministratorPassword);
  await admin.getByLabel("Household timezone").selectOption("America/Chicago");
  await admin.getByRole("button", { name: "Create administrator" }).click();
  await signInTestAdministrator(admin);
}

export async function claimAndPairWall(admin: Page, wall: Page, origin: string, setupCode: string) {
  await claimHousehold(admin, origin, setupCode);
  await pairWall(admin, wall, origin);
}

export async function pairWall(admin: Page, wall: Page, origin: string) {
  await wall.goto(origin + "/wall");
  await connectAndApproveWall(admin, wall, origin);
}

/** From the wall's connect page, already open on the wall display: connects it and approves its display pairing. */
export async function connectAndApproveWall(admin: Page, wall: Page, origin: string) {
  await wall.getByLabel("Server URL").fill(origin);
  await wall.getByRole("button", { name: "Connect display" }).click();
  await approveShownPairingCode(admin, wall);
}

/**
 * Asks for pairing codes as other wall displays at the browser's address would, until one is refused, so that as many
 * wait from that address as may. `page` is open on a page of the server, and keeps the cookies it had.
 */
export async function takeEveryWaitingPlace(page: Page, origin: string) {
  const answers = await page.evaluate(async (serverUrl) => {
    const statuses: number[] = [];
    while (statuses.length < 20 && statuses.at(-1) !== 429) {
      // A code is given with a redirect, which is not followed and tells no status: 0.
      const reply = await fetch("/wall/connect", { method: "POST", credentials: "omit", redirect: "manual", body: new URLSearchParams({ serverUrl }) });
      statuses.push(reply.status);
    }
    return statuses;
  }, origin);
  assert.deepEqual(answers.filter((status) => status !== 0), [429], "Expected codes until every place was taken, and then a refusal");
}

/** Has the pairing codes that wait for approval last so much longer from the household's time `now`, as the server of this data directory keeps them. */
export function pairingCodesLast(dataDirectory: string, milliseconds: number, now: number) {
  const database = new DatabaseSync(join(dataDirectory, "household.sqlite3"));
  try {
    database.prepare("UPDATE wall_display SET pairing_expires_at = ? WHERE pairing_code IS NOT NULL").run(now + milliseconds);
  } finally {
    database.close();
  }
}

/**
 * Once the wall display shows its pairing code, or is about to, with no address entered on the wall page: approves
 * the code in administration and waits for the calendar.
 */
export async function approveShownPairingCode(admin: Page, wall: Page, { timeout }: { timeout?: number } = {}) {
  await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor({ timeout });
  const code = (await wall.locator("code").innerText()).trim();
  await admin.getByLabel("Pairing code").fill(code);
  await admin.getByRole("button", { name: "Approve display" }).click();
  await admin.getByRole("status").filter({ hasText: /Wall display \d+ approved\./ }).waitFor();
  await wall.locator("[data-paired-calendar]").waitFor();
}

/**
 * As approveShownPairingCode, for a wall display whose browser may have kept a display pairing with this server, as the
 * packaged client's profile does when only its saved address is taken away: it then shows the calendar and no code.
 * Resolves with whether a code was approved or the pairing had been kept.
 */
export async function approvePairingUnlessKept(admin: Page, wall: Page, { timeout }: { timeout?: number } = {}): Promise<"approved" | "kept"> {
  const calendar = wall.locator("[data-paired-calendar]");
  await wall.getByRole("heading", { name: "Pair this wall display" }).or(calendar).first().waitFor({ timeout });
  if (await calendar.count() > 0) return "kept";
  await approveShownPairingCode(admin, wall, { timeout });
  return "approved";
}

/**
 * What a test's household is set up with: the browsers' preferences, if it brings them, the checks asked before a
 * household profile is deleted, the text of the screensaver plugin the wall displays run, the clock that the server has and
 * that Playwright's, installed in the wall displays' browsers, starts at, how far the wall displays' own are `slow` against it, and `prepareWallProfile`, which is given the wall display's Firefox profile directory
 * before Firefox first starts on it.
 */
export type HouseholdOptions = BrowserPreferences & Pick<Parameters<typeof startAdministrationServer>[0], "profileDeletionChecks" | "screensaverPlugin" | "now">
  & { slow?: number; prepareWallProfile?: (profile: string) => Promise<void> };

/**
 * A server whose installation is not claimed yet, with an administrator's browser and a wall display's browser, each
 * set up with the preferences of `options`. Everything is closed and removed after the test.
 * Unless `options` brings a clock, it is about noon on January 14, 2027 for the server and for the browsers (household-clock.ts).
 */
export async function unclaimedHousehold(t: TestContext, { profileDeletionChecks, screensaverPlugin, now, slow = 0, prepareWallProfile, ...preferences }: HouseholdOptions = {}) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-editing-browser-"));
  const host = process.env.OPENSKYFRAME_TEST_LAN_HOST ?? "127.0.0.1";
  const certificates = testCertificates(directory, host);
  const ordinary = ordinaryClock();
  const time = now ?? ordinary.now;
  const showTime = (context: BrowserContext) => now ? context.clock.install({ time: now() - slow }) : giveTime(context, time);
  const configuration = { directory: join(directory, "data"), host, port: 0, ...certificates, profileDeletionChecks, screensaverPlugin, now: time };
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  const contexts: BrowserContext[] = [];
  t.after(async () => {
    for (const context of contexts.reverse()) await context.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  server = await startAdministrationServer(configuration);
  const { origin, setupCode } = server;
  assert.ok(setupCode);
  for (const role of ["admin", "wall"]) {
    if (role === "wall") await prepareWallProfile?.(join(directory, role));
    contexts.push(await launchTrustedFirefox(join(directory, role), certificates.caPath, preferences));
  }
  // Before any page of it opens: a wall page keeps when it was last touched.
  await showTime(contexts[1]);
  if (!now) await showTime(contexts[0]);
  const admin = await contexts[0].newPage();
  const wall = await contexts[1].newPage();
  return {
    admin, wall, origin, setupCode, certificates, display: contexts[1], wallProfile: join(directory, "wall"),
    /** The running server's data directory, for a test that stores something directly in the household database. */
    dataDirectory: configuration.directory,
    /** The household's time, as the server has it. */
    now: time,
    /** Sets the time of a household that was given no clock, for the server alone. It runs on from there. */
    setTime: ordinary.setTime,
    /** Pairs a second wall display, in a browser of its own, and returns its page on the month view. */
    async pairAnotherWall() {
      const context = await launchTrustedFirefox(join(directory, `wall-${contexts.length}`), certificates.caPath, preferences);
      contexts.push(context);
      await showTime(context);
      const other = await context.newPage();
      await pairWall(admin, other, origin);
      return other;
    },
    /** Signs the administrator in again, in a browser of its own that runs no script. */
    async adminWithoutJavaScript() {
      const context = await launchTrustedFirefox(join(directory, `admin-${contexts.length}`), certificates.caPath, { javaScriptEnabled: false });
      contexts.push(context);
      const page = await context.newPage();
      await page.goto(origin + "/sign-in");
      await signInTestAdministrator(page);
      return page;
    },
    /** Stops the server, which then answers nothing, as a wall display that lost it sees. */
    async stopServer() {
      await server?.close();
      server = undefined;
    },
    /** Closes the wall display's browser and starts it again on the same profile, and returns a new page of it. */
    async restartWallBrowser() {
      await contexts[1].close();
      contexts[1] = await firefox.launchPersistentContext(join(directory, "wall"), { ignoreHTTPSErrors: false });
      await showTime(contexts[1]);
      return contexts[1].newPage();
    },
    async restartServer() {
      await server?.close();
      server = undefined;
      server = await startAdministrationServer({ ...configuration, port: Number(new URL(origin).port) });
    },
  };
}

/** Lets the paired wall displays edit the native calendar, from Household administration, where the administrator is signed in. */
export async function allowWallEditing(admin: Page) {
  await admin.getByRole("checkbox", { name: "Allow wall editing" }).check();
  await admin.getByRole("button", { name: "Save calendar settings" }).click();
  await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
}

/**
 * Saves the appearance of a paired wall display, by its number, in Household administration, where the administrator
 * is signed in: what `appearance` leaves out stays as it is.
 */
export async function setWallAppearance(admin: Page, display: number, appearance: Partial<Appearance>) {
  const which = `wall display ${display}`;
  if (appearance.theme) await admin.getByRole("combobox", { name: `Theme of ${which}`, exact: true }).selectOption(appearance.theme);
  if (appearance.effects) await admin.getByRole("combobox", { name: `Effects of ${which}`, exact: true }).selectOption(appearance.effects);
  await admin.getByRole("button", { name: `Save appearance of ${which}`, exact: true }).click();
  // The page it was saved from may show the status message of an earlier save, so the message is waited for by what it says.
  const chosen = Object.entries(appearance).map(([part, value]) => `${value} ${part}`).join(", ");
  await admin.getByRole("status").filter({ hasText: new RegExp(`Appearance of ${which} saved:.*${chosen}`) }).waitFor();
}

/** The idle controls of a paired wall display in Household administration, by its number. */
export function idleControls(admin: Page, display: number) {
  const which = `of wall display ${display}`;
  return {
    whenIdle: admin.getByRole("combobox", { name: `When idle ${which}`, exact: true }),
    screensaverAfter: admin.getByRole("spinbutton", { name: `Screensaver after (minutes) ${which}`, exact: true }),
    darkAfter: admin.getByRole("spinbutton", { name: `Dark after (minutes) ${which}`, exact: true }),
    nightStarts: admin.getByLabel(`Night starts ${which}`, { exact: true }),
    nightEnds: admin.getByLabel(`Night ends ${which}`, { exact: true }),
    save: admin.getByRole("button", { name: `Save idle settings ${which}`, exact: true }),
  };
}

/** Saves the idle settings of a paired wall display as an administrator does who is signed in: what `settings` leaves out stays as it is. */
export async function setWallIdleSettings(admin: Page, display: number, settings: Partial<Omit<IdleSettings, "nightHours">> & { nightHours?: { from: string; to: string } }) {
  const { whenIdle, screensaverAfter, darkAfter, nightStarts, nightEnds, save } = idleControls(admin, display);
  if (settings.whenIdle) await whenIdle.selectOption(settings.whenIdle);
  if (settings.screensaverAfterMinutes) await screensaverAfter.fill(String(settings.screensaverAfterMinutes));
  if (settings.darkAfterMinutes) await darkAfter.fill(String(settings.darkAfterMinutes));
  if (settings.nightHours) {
    await nightStarts.fill(settings.nightHours.from);
    await nightEnds.fill(settings.nightHours.to);
  }
  // The page it is saved from may show the status message of an earlier save, which may say the same.
  const answered = admin.waitForResponse((reply) => new URL(reply.url()).pathname === "/admin" && reply.status() === 200);
  await save.click();
  await (await answered).finished();
  await admin.getByRole("status").filter({ hasText: `Idle settings of wall display ${display} saved: ` }).waitFor();
}

// A server with a claimed household and one approved wall display that is allowed to edit the native calendar, in
// browsers set up with the preferences of `options`. A wall display is drawn in its appearance, light unless the administrator
// chooses dark, whatever its browser prefers: in browsers that prefer dark, its appearance is set to dark, so that its
// pages are drawn in the theme the browsers ask for.
export async function pairedEditingWall(t: TestContext, options: HouseholdOptions = {}) {
  const household = await unclaimedHousehold(t, options);
  const { admin, wall, origin, setupCode } = household;
  await claimAndPairWall(admin, wall, origin, setupCode);
  await allowWallEditing(admin);
  if (options.colorScheme === "dark") await setWallAppearance(admin, 1, { theme: "dark" });
  return household;
}

/**
 * A server that takes a press and falls silent. Once `fallSilentAtPress` is called, the next post to `path` is handled
 * whole, so that what it changes is stored, and neither it nor any later request is answered, on connections that stay
 * open, until `answerAgain`. `posts` holds the path of every post the server received from the press on.
 */
export function serverSilentAfterPress(t: TestContext, path: string) {
  let is: "answering" | "awaiting the press" | "silent" = "answering";
  const posts: string[] = [];
  let taken = (_status: number): void => undefined;
  const { emit } = Server.prototype;
  t.mock.method(Server.prototype, "emit", function (this: Server, event: string, ...given: unknown[]) {
    if (event !== "request" || is === "answering" && posts.length === 0) return Reflect.apply(emit, this, [event, ...given]);
    const [request, response] = given as [IncomingMessage, ServerResponse];
    const { pathname } = new URL(request.url ?? "", "https://wall.invalid");
    const isPress = is === "awaiting the press" && request.method === "POST" && pathname === path;
    if (request.method === "POST") posts.push(pathname);
    if (isPress) {
      is = "silent";
      // The handler has done its work by the time it sends its reply, which goes nowhere.
      response.writeHead = ((status: number) => { taken(status); return response; }) as typeof response.writeHead;
      response.write = () => true;
      response.end = () => response;
    } else if (is === "silent") {
      return true;
    }
    return Reflect.apply(emit, this, [event, ...given]);
  });
  return {
    posts,
    /** Resolves to the status of the answer that was withheld, once the press is handled. */
    fallSilentAtPress() {
      is = "awaiting the press";
      return new Promise<number>((resolve) => { taken = resolve; });
    },
    answerAgain() { is = "answering"; },
  };
}

/** Everything the wall display's browser keeps for its pages, and the address and the history state of the page. */
export function keptBy(wall: Page) {
  return wall.evaluate(async () => {
    const cached: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) cached.push(request.url, await (await cache.match(request))?.text() ?? "");
    }
    return JSON.stringify([{ ...localStorage }, { ...sessionStorage }, cached, location.href, history.state]);
  });
}

/** Fails when the browser has left the page for its own error page, naming that page. */
export async function assertNoErrorPage(wall: Page, after: string) {
  // The press has had the time that the browser needs to open its error page.
  await wall.waitForTimeout(1_500);
  assert.doesNotMatch(await wall.title(), /Problem loading page/, `after ${after}`);
}

/** Every post the wall display's browser sends from now on, by its path. */
export function postsOf(wall: Page) {
  const posts: string[] = [];
  wall.context().on("request", (request) => { if (request.method() === "POST") posts.push(new URL(request.url()).pathname); });
  return posts;
}

/** The first answer the wall display's page gets when it asks the server whether anything changed. */
export const firstCheck = (wall: Page) => wall.waitForResponse((response) => new URL(response.url()).pathname === "/wall/snapshot");

/** What a screen reader calls the control with the focus. */
export const focusedName = (wall: Page) => wall.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent);

/**
 * Presses a button in the page itself, by its name: Playwright holds its own presses back while the page is being left, as
 * a finger is not.
 */
export function pressInPage(page: Page, name: string) {
  return page.evaluate((sought) => {
    const button = [...document.querySelectorAll("button")].find((each) => (each.getAttribute("aria-label") ?? each.textContent?.trim()) === sought);
    if (!button) throw new Error("No button " + sought);
    setTimeout(() => button.click());
  }, name);
}

/**
 * What the page shows while a post is on its way, once its status line says the given words, with the buttons that are not
 * behind a panel. Those that set an event's day and time are left out: they are fields of the form, which a post does not hold. Read in the page itself: Playwright's locators can wait for the navigation to end.
 */
export async function whileWaiting(page: Page, words: string) {
  const limit = Date.now() + 6_000;
  for (;;) {
    const seen = await page.evaluate(() => {
      const isShown = (element: Element) => element.getClientRects().length > 0;
      return {
        status: [...document.querySelectorAll('[role="status"]')].filter(isShown).map((element) => element.textContent?.trim()).join(" "),
        buttons: [...document.querySelectorAll<HTMLButtonElement>("main button")].filter((button) => isShown(button) && !button.closest("[inert], .event-time-control")).map((button) => ({
          name: button.getAttribute("aria-label") ?? button.textContent?.trim(),
          told: button.getAttribute("aria-disabled"),
          border: getComputedStyle(button).borderTopStyle,
        })),
        focused: document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent?.trim(),
      };
    });
    if (seen.status.includes(words)) return seen;
    if (Date.now() > limit) throw new Error(`The status line never said "${words}": ${JSON.stringify(seen)}`);
    await page.waitForTimeout(100);
  }
}

/**
 * Has the server hold back its whole answer to each post to this path for so long, once started. The post is handled at once.
 * `posts` are those it received since.
 */
export function serverSlowToAnswer(t: TestContext, path: string, milliseconds: number) {
  let isSlow = false;
  const posts: string[] = [];
  const { emit } = Server.prototype;
  t.mock.method(Server.prototype, "emit", function (this: Server, event: string, ...given: unknown[]) {
    const [request, response] = given as [IncomingMessage, ServerResponse];
    if (isSlow && event === "request" && request.method === "POST" && new URL(request.url ?? "", "https://wall.invalid").pathname === path) {
      posts.push(path);
      const held = response as unknown as Record<string, (...args: unknown[]) => unknown>;
      for (const name of ["writeHead", "write", "end"]) {
        const own = held[name].bind(response);
        held[name] = (...args) => { setTimeout(() => own(...args), milliseconds); return name === "write" ? true : response; };
      }
    }
    return Reflect.apply(emit, this, [event, ...given]);
  });
  return { posts, start() { isSlow = true; } };
}

import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  adminPage, appearanceFields, appearanceSavedParameter, approvalFields, approvedParameter, displayAppearancePath, displayIdlePath, errorMessage,
  escapeHtml, householdPage, idleFields, idleSavedParameter, passwordChangedNotice, passwordChangeFields, passwordChangePath, setupPage, signInPage, wallPasswordRefusalPeriodMessage, type FieldInError, type PageError,
  type RefusedIdleSettings,
} from "./admin-view.ts";
import { aboutPage, aboutPath, readNotices } from "./about-view.ts";
import { isAppearanceEffects, isAppearanceTheme } from "./browser/appearance.ts";
import { goesDarkInOrder, idleMinutes, isIdleChoice, isIdleTime, isNightTime, type IdleSettings } from "./browser/idle-settings.ts";
import { administratorPasswordCost, isStoredAdministratorPassword, newAdministratorPassword, slowHash } from "./administrator-password.ts";
import { applicationVersion } from "./application-version.ts";
import { calendarDateFormat, calendarMonth } from "./calendar-date.ts";
import { snapshotLifetime } from "./browser/calendar-snapshot.ts";
import { kioskLinkOrigin } from "./browser/kiosk-link.ts";
import { changeReplyStatus, type ChangeReply } from "./browser/change-reply.ts";
import type { SnapshotEventState, SnapshotReply } from "./browser/snapshot-reply.ts";
import {
  calendarViewUrl, changeScopes, newWallEventPath, occurrenceParameter, returnViewNamed, scopeParameter, wallCalendarPath, wallConnectPath,
  wallEventDeletePath, wallEventDetailsPath, wallEventEditPath, wallEventsPath, wallNewPairingCodePath, wallPairingPath, wallPairingStatusPath, wallRootPath,
  wallCalendarOnlyPath, wallCalendarReturnAddress, wallLayoutEditorPath, wallScreensaverFramePath, wallScreensaverPluginPath, wallScriptPath,
  wallFallingWorkerPath, wallSnapshotPath, wallSnapshotWorkerPath,
  listParameter, wallListItemsPath, wallListPath, wallListsPath, wallListUrl,
  wallListItemCheckPath, wallListItemUncheckPath, wallListRenamePath, wallListItemEditPath, itemParameter, wallListItemMoveUpPath,
  wallListItemMoveDownPath, wallListItemRemovePath, wallListRemoveCheckedPath, wallListDeletePath, wallListsReplyPath, contentParameter,
  mealDateParameter, mealSlotOpenedFromCalendar, mealSlotParameter, wallMealOverlayPath, wallMealPlanReplyPath, wallMealSlotPath,
  draftPosts, onePressPosts, wallProfileFilterPath, wallMealsPath, weekParameter, wallChoreCompletionPath, wallChoresPath, choreProfileParameter, choresAddress,
  carriedCalendarView, carriedCalendarUrl, carryingCalendarView, type CalendarViewAddress, type CarriedCalendarView,
} from "./browser/wall-addresses.ts";
import { listNoLongerAvailable, type ListsReply } from "./browser/lists-reply.ts";
import { passwordWaitLimit } from "./browser/wall-connection-timing.ts";
import type { MealPlanReply } from "./browser/meal-plan-reply.ts";
import { choreFormFields, listFormFields, mealFormFields, seriesFormFields, wallFormFields, wallHooks } from "./browser/wall-markup.ts";
import {
  currentEventPanel, currentOccurrencePanel, deletionPanel, editEventPage, editOccurrencePage, editSeriesPage, isRequestId, newEventPage,
  occurrenceFields, readEventFields, readRepeatingEventFields, removedProfileRefusal, savedEventFields, seriesDeletionPage, seriesReviewPage,
  staleDeletionMessage, validateEvent, wallEventDeletionPage, wallEventDetailsPage,
  type EventView, type OccurrenceView, type SeriesView,
} from "./event-editor.ts";
import {
  backupFailureNotice, backupNoticePath, backupPaths, backupsSection, readBackupNotice, type BackupNotice, recoveryKeyCheckPage, recoveryKeyNotConfirmedPage,
  recoveryKeyPage,
} from "./backup-view.ts";
import { backupPublicKey, generateRecoveryKey, MalformedKey } from "./backup-archive.ts";
import { backupDestinationOf, confirmDestination, destinationAvailability } from "./backup-destination.ts";
import { startBackupScheduler, type BackupScheduleTimer } from "./backup-schedule.ts";
import {
  backUp, keyFingerprint, removeArchivesBeyondKept, removeTemporaryCopies, runRecordsKeptFor, type BackupKind,
} from "./backups.ts";
import type { TableDeclaration } from "./credential-registry.ts";
import { DataDirectoryInUse, lockDataDirectory } from "./directory-lock.ts";
import { noOperationalLog, type OperationalLog } from "./operational-log.ts";
import { diagnosticsPaths } from "./diagnostics-fields.ts";
import { diagnosticsReport, readDiagnostics, type DiagnosticsSectionSource } from "./diagnostics.ts";
import { diagnosticsPage } from "./diagnostics-view.ts";
import { eventTimingFields, isCalendarDate, occurrenceOn, unmatchedExceptions } from "./event-timing.ts";
import { healthPath, healthReplyStatus, type HealthReply } from "./health.ts";
import { administratorPasswordLength, householdTimezones, validAdministratorPasswordLength } from "./household.ts";
import type { Migration } from "./household-migrations.ts";
import { credentialRegistry, openHouseholdStore } from "./household-store.ts";
import {
  addFormDate, calendarBehindPanel, calendarViewPage, calendarViewPeriod, calendarViewSnapshot, disconnectedCalendarPage, requestedCalendarView,
  type DrawnCalendarView, type EventReceiptKind, type ShownReceipt,
} from "./calendar-view.ts";
import { isCalendarVisibility, sameProfiles, storesTheSame } from "./native-calendar.ts";
import { withCalendarBehind } from "./event-panel.ts";
import { pageStyleSources, statingAppearance, statingIdleSettings, stylesheetFirst } from "./page-shell.ts";
import { profilesShown, readProfileFilterChange, showsEveryone } from "./profile-filter.ts";
import { screensaverFrame } from "./screensaver-frame.ts";
import { stylesheet, stylesheetHash, stylesheetPath } from "./stylesheet.ts";
import { calendarFallbackScript, connectDisplayPage, fallingWorkerScript, fallingWorkerVersion, formFallbackScript, pairingCodeExpiredPage, waitingForDisplayApprovalPage, wallScript } from "./wall-view.ts";
import { wallSnapshotWorker } from "./wall-snapshot-worker.ts";
import { wrongPasswordLimit } from "./wrong-password-limit.ts";
import { newRecognizedBrowserToken, readRecognizedBrowserToken, recognitionDays } from "./recognized-browsers.ts";
import { checkRecoveryKey } from "./recovery-key-check.ts";
import { readUpdateHold, writePauseMessage } from "./updates.ts";
import { updatesSection } from "./update-view.ts";
import { restoredPaths, restoredSection } from "./restore-view.ts";
import { firstUnusedPaletteKey, isProfileMove, profilesPaths, type ProfileDeletionCheck } from "./household-profiles.ts";
import {
  missingProfilePage, profileDeletionPage, profileEditPage, profileRefusalMessage, profilesPage, type ProfileDraft,
} from "./profiles-view.ts";
import { systemClock } from "./system-clock.ts";
import { deleteSetupCode, keepSetupCode } from "./setup-code.ts";
import { calendarDestination, navigationBar, type NavigationDestination } from "./navigation-bar.ts";
import {
  calendarPageRevision, disconnectedRegions, periodKey, sameArrangement, wallLayoutPaths, wallRegions, widgetPeriods,
  type LayoutArrangement, type LayoutSave, type WidgetPage,
} from "./wall-layout.ts";
import {
  isWallPinShape, wallLayoutWithoutPinPage, wallPinField, wallPinPaths, wallPinRefusal, wallPinRefusalPeriodMessage, wallPinRefusals,
  wallPinSection, type StoredWallPin, type WallPinNotice,
} from "./wall-pin.ts";
import { applyStep, layoutEditorPage, layoutEditorScript, readPostedDraft, refusedDraftPage, wallLayoutSection, type EditorNotice } from "./layout-editor.ts";
import { choresWidget } from "./chores-widget.ts";
import { listsWidget } from "./lists-widget.ts";
import { mealsWidget } from "./meals-widget.ts";
import { registeredWidgetTypes, type WidgetType } from "./wall-widgets.ts";
import {
  currentItemContent, currentNameContent, editItemPage, invalidListRequestMessage, itemConflictMessage, listConflictMessage, listContent, listPage,
  listRefusalMessage, listsDestination, listsIndexContent, listsIndexPage, listsIndexRevision, listsPageRevision, missingItemPage, missingListPage, removeCheckedPage, deleteListPage, listDeletionRefusalMessage, staleListDeletionMessage,
  renameListPage, staleItemMessage, staleItemMessageAfterLostAnswer, staleRenameMessage, staleRenameMessageAfterLostAnswer,
  type ListDraft, type ListEditDraft, type ListsBarState,
} from "./lists-view.ts";
import { isMealOverlayState, isMealSlot, type MealSlotName, type MealSlotState } from "./meal-plan.ts";
import {
  changedSlotMessage, changedSlotMessageAfterLostAnswer, clearedSlotMessage, clearedSlotMessageAfterLostAnswer,
  currentMealContent, entryRefusalMessage, mealPlanPage, mealPlanPageRevision, mealSlotPage, mealsDestination,
  mealSlotReturnUrl, missingMealSlotPage,
} from "./meals-view.ts";
import { choresPaths, draftOf, householdAssigneeValue, isCompletionState, type ChoreDraft } from "./chores.ts";
import {
  alreadyArchivedMessage, archivedChoreMessage, changedChoreMessage, choreArchiveField, choreArchivePage, choreDefinitionFields,
  choreDefinitionsPage, choreEditPage, choreHistoryAddress, choreHistoryPage, choreNotArchivablePage, choreRefusalMessage, choreRevisionField,
  choreSkipFields, choresDestination, choresPage, missingOccurrenceMessage, notOverdueMessage, notSkippedMessage, overdueChoresPage,
  skippedOccurrenceMessage,
} from "./chores-view.ts";
import type { SharedList } from "./shared-lists.ts";
import type { WallFrame } from "./wall-frame.ts";

/**
 * What a request to an address of the lists pages is, by its method and its address: the index, and the list it
 * creates; a list's page, and the item it adds; the lists reply; a check-off or an uncheck; the forms that rename a
 * list and edit an item; a move or a removal of an item, and the confirmation that removes the checked items; and
 * the confirmation that deletes a list. The request handling and the service worker take the list addresses from here.
 */
type ListRoute = "index" | "list" | "reply" | "mark" | "edit" | "move or remove" | "delete";
const listRoutes: Record<"GET" | "POST", ReadonlyMap<string, ListRoute>> = {
  GET: new Map([
    [wallListsPath, "index"], [wallListPath, "list"], [wallListsReplyPath, "reply"], [wallListRenamePath, "edit"],
    [wallListItemEditPath, "edit"], [wallListRemoveCheckedPath, "move or remove"], [wallListDeletePath, "delete"],
  ]),
  POST: new Map([
    [wallListsPath, "index"], [wallListItemsPath, "list"], [wallListItemCheckPath, "mark"], [wallListItemUncheckPath, "mark"],
    [wallListRenamePath, "edit"], [wallListItemEditPath, "edit"], [wallListItemMoveUpPath, "move or remove"],
    [wallListItemMoveDownPath, "move or remove"], [wallListItemRemovePath, "move or remove"], [wallListRemoveCheckedPath, "move or remove"],
    [wallListDeletePath, "delete"],
  ]),
};

/** What a request to the lists pages is, or undefined for a request to any other address, or with any other method. */
function listRouteOf(request: Request, path: string) {
  return request.method === "GET" || request.method === "POST" ? listRoutes[request.method].get(path) : undefined;
}

/** Whether a request to the lists pages is a rename or item form the wall display's script sends, or its request for the list or item as it is now. */
function listSentByScript(request: Request, route: ListRoute | undefined) {
  return route === "edit" && request.headers.get("accept") === "application/json";
}

/** The addresses of the lists pages that are opened by the routes given, in the table's order. */
function listPagesOpenedBy(routes: readonly ListRoute[]) {
  return Array.from(listRoutes.GET).filter(([, route]) => routes.includes(route)).map(([path]) => path);
}

const snapshotWorker = wallSnapshotWorker(disconnectedCalendarPage, [
  "/", wallPairingPath, wallCalendarPath, newWallEventPath, wallEventDetailsPath, wallEventEditPath, wallEventDeletePath, wallLayoutEditorPath,
  aboutPath,
  // Every lists page a wall display opens. The lists reply is asked for by its script, never opened.
  ...listPagesOpenedBy(["index", "list", "edit", "move or remove", "delete"]),
  wallMealsPath, wallMealSlotPath, wallChoresPath,
], Object.keys(onePressPosts), draftPosts);

const headers = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": `default-src 'none'; style-src ${pageStyleSources}; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
};

function html(body: string, status = 200, pageHeaders: Record<string, string> = {}) {
  return new Response(body, { status, headers: { ...headers, "Content-Type": "text/html; charset=utf-8", ...pageHeaders } });
}

const wallScriptHashes = [wallScript, stylesheetFirst, formFallbackScript, calendarFallbackScript].map((script) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`).join(" ");

/** A page of the wall display. Beside this server it may reach the packaged client's page server (#405), and nothing else. */
function wallHtml(body: string, status = 200, pageHeaders: Record<string, string> = {}) {
  return html(body, status, {
    "Content-Security-Policy": headers["Content-Security-Policy"] + `; script-src 'self' ${wallScriptHashes}; connect-src 'self' ${kioskLinkOrigin}; worker-src 'self'; frame-src 'self'`,
    ...pageHeaders,
  });
}

const pluginFrame = screensaverFrame();

// The stylesheet's address never changes and carries no household data. A browser keeps it and asks each time
// whether it is still current, so a new server version is seen at once and no page names a version of it.
const stylesheetValidator = `"${stylesheetHash}"`;

function serveStylesheet(request: Request) {
  const styleHeaders = {
    "Cache-Control": "no-cache",
    "Content-Security-Policy": "default-src 'none'",
    "Referrer-Policy": headers["Referrer-Policy"],
    "X-Content-Type-Options": headers["X-Content-Type-Options"],
    ETag: stylesheetValidator,
  };
  const known = (request.headers.get("if-none-match") ?? "").split(",").map((validator) => validator.trim().replace(/^W\//, ""));
  if (known.includes(stylesheetValidator) || known.includes("*")) return new Response(null, { status: 304, headers: styleHeaders });
  return new Response(stylesheet, { headers: { ...styleHeaders, "Content-Type": "text/css; charset=utf-8" } });
}

/** The reply to a change the wall display's script sent, with the status of its outcome. */
function changeReply(reply: ChangeReply) {
  return Response.json(reply, { status: changeReplyStatus[reply.outcome], headers });
}

/** The header that tells a wait in whole seconds, for a reply that says to try again. */
function retryAfter(seconds: number) {
  return { "Retry-After": String(seconds) };
}

/**
 * How a reply refused in a refusal period tells the time left: in whole minutes, worded for the page, and in whole
 * seconds in the Retry-After header.
 */
function refusalWait(remaining: number) {
  const minutes = Math.ceil(remaining / 60_000);
  return { wait: `${minutes} ${minutes === 1 ? "minute" : "minutes"}`, headers: retryAfter(Math.ceil(remaining / 1000)) };
}

/** The status a change refused during a write pause is answered with, and the wait it is told, in seconds. */
const writePauseStatus = 503;
const writePauseHeaders = retryAfter(60);

function redirect(path: string, ...cookies: string[]) {
  const responseHeaders = new Headers({ ...headers, Location: path });
  for (const each of cookies) responseHeaders.append("Set-Cookie", each);
  return new Response(null, { status: 303, headers: responseHeaders });
}

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

/** The value of a cookie a request carries under a name. */
function cookieValue(request: Request, name: string) {
  return request.headers.get("cookie")?.split(";")
    .map((part) => part.trim()).find((part) => part.startsWith(name + "="))?.slice(name.length + 1);
}

function credentialHash(request: Request, name: string) {
  const token = cookieValue(request, name);
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? digest(token).toString("hex") : undefined;
}

function cookie(name: string, token: string, maxAge: number) {
  return `${name}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;
}

/**
 * Whether the browser says that a page of another origin sent a request. SameSite=Strict does not tell: another port of
 * this host and a sibling subdomain are the same site. "none" is a typed address or a bookmark. A request without the
 * header, as from a browser that does not send it, is not taken for one from another origin.
 */
function sentByAnotherOrigin(request: Request) {
  const from = request.headers.get("sec-fetch-site");
  return from !== null && from !== "same-origin" && from !== "none";
}

function matchesServerAddress(value: string, origin: string) {
  try {
    const url = new URL(value);
    return url.origin === origin && url.protocol === "https:" && !url.username && !url.password
      && !url.search && !url.hash && (url.pathname === "/" || url.pathname === wallPairingPath);
  } catch {
    return false;
  }
}

/**
 * How many checks may wait their turn: those of wall displays, and changes of the administrator password. Each has places
 * of its own, so that neither can take the other's, and a waiting post holds no more than its small form.
 */
const waitingChecksAllowed = { wallDisplay: 4, passwordChange: 2 } as const;
// How long a check waits at most. At most nine hashes come before the last to wait: three for the other wall displays,
// and six for three changes, one running and two waiting, each of which takes two when its current password is correct
// but its session signs out during the check, so that it stores nothing. A change that is made ends the sessions of the
// others, which then take none. Above about 1.1 seconds for each hash the last to wait can run out of time: it is told
// to try again, with nothing checked and nothing counted. The limit is `passwordWaitLimit`, which the wall display waits for too.
// The wait that whoever is told to try again is told, in seconds: about what the checks ahead of it take on a slow server.
const busyRetrySeconds = 5;

/** Runs a wait limit on the system clock. It does not keep a server that is stopping alive. */
function systemWaitTimer(elapsed: () => void, milliseconds: number) {
  const timer = setTimeout(elapsed, milliseconds);
  timer.unref();
  return () => clearTimeout(timer);
}

/**
 * Whose turn it is to have a password checked. One password is checked at a time across every route, because a
 * check takes memory and time on purpose. A sign-in and a setup claim take the turn only when it is free. A wall
 * display's check and a change of the administrator password may wait for it instead: the checks that wait take the turn in the order they came, each straight
 * from the check that ends, so that nothing that arrives meanwhile is checked ahead of them.
 */
function passwordCheckTurns(startWaitLimit: NonNullable<AdministrationOptions["passwordWaitTimer"]>) {
  // Held from when a check takes the turn until the last check that waited for it has ended.
  let taken = false;
  const waiting: { places: keyof typeof waitingChecksAllowed; waiter: string; begin(): void }[] = [];
  return {
    /** Takes the turn if no password is being checked, which also means that none waits. */
    takeIfFree() {
      if (taken) return false;
      taken = true;
      return true;
    },
    /**
     * Takes the turn for a check that may wait, at once when it is free and otherwise once the checks ahead of it have
     * ended. `waiter` is the wall display or the administrator session it is for. It is not taken, and the check does
     * not wait or no longer waits, when that waiter already has a check waiting, when as many wait in those places as
     * may, and when the wait limit passes first.
     */
    takeOrWait(places: keyof typeof waitingChecksAllowed, waiter: string) {
      if (!taken) {
        taken = true;
        return Promise.resolve(true);
      }
      const alike = waiting.filter((check) => check.places === places);
      if (alike.length >= waitingChecksAllowed[places] || alike.some((check) => check.waiter === waiter)) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        const check = {
          places, waiter,
          begin() {
            stopWaitLimit();
            resolve(true);
          },
        };
        const stopWaitLimit = startWaitLimit(() => {
          const position = waiting.indexOf(check);
          if (position < 0) return;
          waiting.splice(position, 1);
          resolve(false);
        }, passwordWaitLimit);
        waiting.push(check);
      });
    },
    /** Ends a check: the turn passes to the check that has waited longest, and is free when none waits. */
    pass() {
      const next = waiting.shift();
      if (next) next.begin();
      else taken = false;
    },
  };
}

interface AdministrationOptions {
  directory: string;
  origin: string;
  /**
   * The clock, in milliseconds, that the limit on wrong passwords at sign-in and at a wall display and the backup
   * scheduler run on, and that backup runs, the backup public key, recovery key checks, backup destination
   * confirmations, the dismissal of the restored notice and the issue of each recognized browser's token are recorded
   * by, and that sessions, receipts, pairing codes, the expiry of recognized browsers' tokens and the calendar's today
   * are decided by. A test drives it.
   */
  now?: () => number;
  /**
   * Runs the backup scheduler's checks. The server brings the system timer; a test that drives the scheduler brings
   * its own, and runs each check when it chooses. Without one no scheduled backup runs, so a test that opens a
   * household with backups set up has no backup written behind its back.
   */
  backupScheduleTimer?: BackupScheduleTimer;
  /**
   * The work scrypt does for the administrator password. A hash is only ever checked at the cost it was made
   * with, so this is for a test's own household, which then spends its time on what it tests.
   */
  passwordCost?: number;
  /**
   * Runs the wait limit of a password check that waits its turn, a wall display's or a change of the password: it calls `elapsed` once the limit
   * has passed, unless the function it returns was called first. A test brings its own, and does not wait.
   */
  passwordWaitTimer?: (elapsed: () => void, milliseconds: number) => () => void;
  /**
   * The migrations this build of the server holds. A test brings its own to stand in for a later build, or for one
   * whose migration fails.
   */
  migrations?: readonly Migration[];
  /**
   * How long, in milliseconds, the household database waits for another connection that holds it, 5 seconds unless
   * given. A test that holds the database past the wait brings a short one.
   */
  databaseWait?: number;
  /** The version this build reports. A test brings its own to stand in for another build. */
  version?: string;
  /** The commit this build was made from, when the deployment supplied it. */
  buildIdentity?: string;
  /**
   * Tables declared to the credential registry beside the household store's own. A test brings its own, with the
   * migration that adds them, to stand in for a component that stores a credential.
   */
  credentials?: readonly TableDeclaration[];
  /**
   * The backup destination the deployment configured, a directory on a mounted drive or share. Without one, backups
   * go to the default destination inside the data directory.
   */
  backupDestination?: string;
  /**
   * The operational log: a line for the start and the stop, each migration, backup run, recovery key check and
   * confirmation of the backup destination. The server brings standard output; without one nothing is logged.
   */
  log?: OperationalLog;
  /** Diagnostics sections registered beside the components' own. A test brings its own to stand in for a component's. */
  diagnosticsSections?: readonly DiagnosticsSectionSource[];
  /**
   * The navigation destinations registered beside the calendar's own, one for each other component's main screen. A
   * test brings its own to stand in for the components'.
   */
  navigationDestinations?: readonly NavigationDestination[];
  /**
   * The widget types the regions are rendered with: the registered ones, the lists widget, which reads the household's
   * lists, and the meals widget, which reads the household's meal plan. A test brings its own to stand in for a
   * component's.
   */
  widgetTypes?: readonly WidgetType[];
  /**
   * The checks asked before a household profile is deleted, each of which may refuse with a reason the administrator
   * is shown. A test brings its own to stand in for a component that refuses, such as chores.
   */
  profileDeletionChecks?: readonly ProfileDeletionCheck[];
  /**
   * The text of the screensaver plugin that every wall display runs in place of Falling pieces. None can be installed
   * yet: a test brings its own.
   */
  screensaverPlugin?: string;
}

/** The notice about the wall PIN that administration's address asks for, if it asks for one. */
function wallPinNoticeOf(asked: string | null): WallPinNotice | undefined {
  return asked === "set" || asked === "removed" ? asked : undefined;
}

export function openAdministration({
  directory, origin, now = systemClock, passwordCost = administratorPasswordCost, passwordWaitTimer = systemWaitTimer, migrations,
  version = applicationVersion, buildIdentity, credentials = [], backupScheduleTimer, backupDestination: configuredDestination,
  log = noOperationalLog, diagnosticsSections = [], navigationDestinations = [listsDestination, mealsDestination, choresDestination], widgetTypes: givenWidgetTypes,
  profileDeletionChecks, screensaverPlugin, databaseWait,
}: AdministrationOptions) {
  // The server holds its data directory from start to stop: a second one is refused before it touches the database.
  let releaseDataDirectory: () => void;
  try {
    releaseDataDirectory = lockDataDirectory(directory);
  } catch (error) {
    const inUse = error instanceof DataDirectoryInUse;
    log({ step: "start", outcome: "failed", reason: inUse ? "another-server-running" : "household-database-not-opened" });
    throw error;
  }
  let store: ReturnType<typeof openHouseholdStore>;
  try {
    store = openHouseholdStore(directory, { migrations, log, credentials: [...credentialRegistry, ...credentials], now, profileDeletionChecks, databaseWait });
  } catch (error) {
    releaseDataDirectory();
    log({ step: "start", outcome: "failed", reason: "household-database-not-opened" });
    throw error;
  }
  let setupCode = store.household() ? undefined : randomBytes(18).toString("base64url");
  try {
    // A backup still recorded as running was cut short when an earlier server stopped, and may have left its
    // temporary copy, which can still hold live credentials.
    store.backups.recordInterruptedRuns();
    removeTemporaryCopies(directory);
    // The setup code is kept in its owner-only file in the data directory, where the setup-code command shows it, and
    // nowhere the server prints, for as long as this server runs. A claimed household has none, and a file left by a
    // server that ended without stopping is deleted.
    if (setupCode) keepSetupCode(directory, setupCode);
    else deleteSetupCode(directory);
    log({ step: "start", outcome: "started", version, schemaVersion: store.checkedSchemaVersion() });
  } catch (error) {
    store.close();
    releaseDataDirectory();
    log({ step: "start", outcome: "failed", reason: "household-database-not-opened" });
    throw error;
  }
  // The lists, meals and chores widgets read the household's lists, meal plan and chores through the store, so they are
  // built here, beside the registered types.
  const widgetTypes = givenWidgetTypes ?? [
    ...registeredWidgetTypes, listsWidget(store.sharedLists), mealsWidget(store.plannedMeals), choresWidget(store.choresShown),
  ];
  const startedAt = now();
  // The notices file of the application tree this server runs from, read once: it does not change while it runs.
  const notices = readNotices();
  const passwordTurn = passwordCheckTurns(passwordWaitTimer);
  // Wrong passwords at each wall display are counted for the display, under the hash of its token. Those at sign-in
  // are counted for the recognized browser whose valid token the request presents, under the lineage that token
  // shares with every token issued to that browser before and after it, and otherwise in the one count all other
  // browsers share: both under names no wall display's hash can have. Held in memory, as sessions are: a restart
  // clears the counts.
  const wrongPasswords = wrongPasswordLimit(now);
  const sharedSignInCount = "sign-in:shared";
  const recognizedSignInCount = (lineage: string) => `sign-in:${lineage}`;
  /**
   * When each administrator session ends unless a request extends it, and its cap, which no request moves, under the
   * hash of its token.
   */
  const sessions = new Map<string, { ends: number; cap: number }>();
  /** The administrator session that a request extended, whose cookie the reply extends with it. */
  const extendedBy = new WeakMap<Request, string>();
  // A receipt of a save also holds the profiles of what was saved, so that the month view can say when the wall
  // display's profile filter hides it.
  const eventReceipts = new Map<string, { display: string; expires: number; kind: EventReceiptKind; profiles?: readonly string[] }>();
  const sessionCookie = "__Host-openskyframe-admin";
  const displayCookie = "__Host-openskyframe-wall";
  const recognizedBrowserCookie = "__Host-openskyframe-browser";
  /** How long an administrator session lasts without a request, in seconds (ADR-0018). */
  const sessionIdleLimit = 24 * 60 * 60;
  /** How long after its sign-in an administrator session ends whatever its activity, in seconds (ADR-0018). */
  const sessionCap = 7 * 24 * 60 * 60;
  const displayCookieDuration = 365 * 24 * 60 * 60;
  const recognizedBrowserCookieDuration = recognitionDays * 24 * 60 * 60;

  /**
   * The administrator session a request carries, when it is one that has not ended. The request extends it, unless the
   * browser says that a page of another origin sent it. Only what needs the session asks for it, so a wall display's
   * own requests in the same browser do not keep a session open.
   */
  function sessionOf(request: Request) {
    const id = credentialHash(request, sessionCookie);
    const session = id === undefined ? undefined : sessions.get(id);
    if (id === undefined || session === undefined || session.ends <= now()) return undefined;
    if (!sentByAnotherOrigin(request)) {
      session.ends = Math.min(now() + sessionIdleLimit * 1000, session.cap);
      extendedBy.set(request, id);
    }
    return id;
  }

  function activeSession(request: Request) {
    return sessionOf(request) !== undefined;
  }

  /**
   * Answers requests, and sends the session cookie again with the lifetime its session now has when the request
   * extended one. A session that ended while its request was answered, by a sign-out or another sign-in, is sent
   * nothing: the browser may hold the cookie of a newer session by then.
   */
  function extendingSession(answer: (request: Request, address: string | null) => Promise<Response>) {
    return async (request: Request, address: string | null = "no connection") => {
      const reply = await answer(request, address);
      const id = extendedBy.get(request);
      const session = id === undefined ? undefined : sessions.get(id);
      const token = cookieValue(request, sessionCookie);
      if (session !== undefined && token !== undefined) {
        reply.headers.append("Set-Cookie", cookie(sessionCookie, token, Math.ceil((session.ends - now()) / 1000)));
      }
      return reply;
    };
  }

  /**
   * The valid token of a recognized browser that a request presents, if it presents one. A token issued in place of
   * another proves, once presented, that the browser holds it, so the token it replaced is withdrawn then, unless
   * nothing may be written.
   */
  function presentedRecognizedBrowser(request: Request) {
    const token = readRecognizedBrowserToken(cookieValue(request, recognizedBrowserCookie));
    if (token === undefined || !store.recognizesBrowser(token.hash)) return undefined;
    if (token.replaces !== undefined && !store.writesPaused()) {
      try {
        store.withdrawReplacedBrowserToken(token.replaces);
      } catch {
        log({ step: "recognized-browser", outcome: "replaced-token-not-withdrawn" });
      }
    }
    return token;
  }

  // Backups, retention, the archive listing and the recovery key check all use this one backup destination.
  const backupDestination = backupDestinationOf(directory, configuredDestination);
  const backupCredentials = [...credentialRegistry, ...credentials];
  /**
   * The backup public key of the recovery key last shown to each administrator session, until it is typed back.
   * The recovery key itself is held only for the request that shows it.
   */
  const shownRecoveryKeys = new Map<string, string>();
  let backupRunning = false;
  let closed = false;

  /** Runs one backup of the kind given, unless a backup is being written now. */
  async function runBackup(kind: BackupKind) {
    if (backupRunning) return undefined;
    backupRunning = true;
    try {
      return await backUp({ source: store, directory, destination: backupDestination, kind, credentials: backupCredentials, now, log });
    } finally {
      backupRunning = false;
    }
  }

  /**
   * Runs a scheduled backup. Retention follows a successful one and only that; the records of runs older than ninety
   * days are pruned after either outcome.
   */
  async function runScheduledBackup() {
    const run = await runBackup("scheduled");
    if (!run || closed) return;
    if (run.outcome === "succeeded") await removeArchivesBeyondKept(store.backups, backupDestination.path);
    store.backups.pruneRuns(now() - runRecordsKeptFor);
  }

  const scheduler = backupScheduleTimer && startBackupScheduler({ source: store, now, timer: backupScheduleTimer, runScheduledBackup, log });

  function backupsState() {
    // The archives listed are those of successful runs still in the destination: retention removes the others.
    const recorded = store.backups.archives();
    return {
      keyFingerprint: store.backups.publicKey()?.fingerprint,
      archives: recorded.filter((archive) => existsSync(join(backupDestination.path, archive.name))),
      lastSucceededAt: recorded[0]?.madeAt,
      latestRun: store.backups.latestRun(),
      lastCheck: store.recoveryKeyChecks.latest(),
      destination: { ...backupDestination, availability: destinationAvailability(store.backupDestinations, backupDestination) },
    };
  }

  function administrationPage(
    household: { timezone: string },
    { backupNotice, wallPinNotice, ...options }: {
      error?: PageError<FieldInError>; approved?: number; calendarSaved?: boolean; appearanceSaved?: number; idleSaved?: number;
      refusedIdleSettings?: RefusedIdleSettings; passwordChanged?: boolean; backupNotice?: BackupNotice; wallPinNotice?: WallPinNotice;
    } = {},
    status = 200,
    extraHeaders: Record<string, string> = {},
  ) {
    const backups = backupsState();
    return html(householdPage(household.timezone, store.displays.list(), store.nativeCalendar.settings(), {
      ...options,
      waiting: store.displays.waiting(),
      version,
      backups: backupsSection(backups, household.timezone, backupNotice),
      backupFailure: backupFailureNotice(backups.latestRun, household.timezone),
      updates: updatesSection(readUpdateHold(directory), store.updates.latest(), household.timezone),
      restored: restoredSection(store.restored.latest(), household.timezone),
      wallLayout: wallLayoutSection(store.wallLayout.read().calendarOnly)
        + wallPinSection(store.wallPin.read() !== undefined, { notice: wallPinNotice, error: options.error }),
    }), status, extraHeaders);
  }

  /**
   * The write-pause guard, which every request that would change stored data passes just before it writes: while
   * writes are paused it gives the refusal, with the write pause's message and status, and the request writes
   * nothing; otherwise it gives nothing, and the request goes on. The refusal is the page the change was asked from:
   * the administration page, or a page given the message to show; to the wall display's script, the paused change reply.
   */
  function refusedWhilePaused(
    refusal: { administration: { timezone: string } } | { page: (error: string) => string; wall?: boolean; sentByScript?: boolean },
  ) {
    if (!store.writesPaused()) return undefined;
    if ("administration" in refusal) return administrationPage(refusal.administration, { error: { message: writePauseMessage } }, writePauseStatus);
    if (refusal.sentByScript) return changeReply({ outcome: "paused", message: writePauseMessage });
    return (refusal.wall ? wallHtml : html)(refusal.page(writePauseMessage), writePauseStatus, writePauseHeaders);
  }

  /** Dismisses the notice that this household was restored. The restored record itself stays, for other components. */
  function dismissRestored(request: Request) {
    const household = store.household();
    if (!household || !activeSession(request)) return html(adminPage("Administrator access required", ""), 403);
    const paused = refusedWhilePaused({ administration: household });
    if (paused) return paused;
    store.restored.dismiss(now());
    return redirect("/admin");
  }

  /** Shows a new recovery key, once, and remembers for the session only the backup public key it belongs to. */
  function showRecoveryKey(session: string) {
    const recoveryKey = generateRecoveryKey();
    const publicKey = backupPublicKey(recoveryKey);
    shownRecoveryKeys.set(session, publicKey);
    return html(recoveryKeyPage(recoveryKey, keyFingerprint(publicKey)));
  }

  /**
   * Keeps the backup public key of the recovery key typed back when it is the one shown to this session, in place of
   * any earlier one. Anything else stores nothing.
   */
  async function confirmRecoveryKey(request: Request, session: string) {
    const typed = new URLSearchParams(await request.text()).get("recoveryKey") ?? "";
    const shown = shownRecoveryKeys.get(session);
    if (!shown) {
      return html(recoveryKeyNotConfirmedPage({ message: "No recovery key is waiting to be confirmed. Nothing was stored. Return to administration and set up backups." }), 409);
    }
    let publicKey: string | undefined;
    try {
      publicKey = backupPublicKey(typed);
    } catch {
      publicKey = undefined;
    }
    if (publicKey !== shown) {
      return html(recoveryKeyNotConfirmedPage({ message: "That is not the recovery key that was shown. Nothing was stored. Type it again from where you saved it.", field: "recoveryKey" }), 400);
    }
    store.backups.savePublicKey(publicKey, now());
    shownRecoveryKeys.delete(session);
    return redirect(backupNoticePath("set-up"));
  }

  /** Writes a backup archive now, on the administrator's request, and shows the Backups section with the outcome. */
  async function backUpNow(household: { timezone: string }) {
    const run = await runBackup("on-demand");
    if (!run) return administrationPage(household, { error: { message: "A backup is being written now. Try again when it has finished." } }, 409);
    if (run.outcome === "succeeded") return redirect(backupNoticePath("made"));
    return administrationPage(household, {}, run.reason === "not-set-up" ? 409 : 500);
  }

  /**
   * Checks the recovery key typed in against the backup archives held, and records the check's time and outcome and
   * nothing else. The key is held only for this request: it is in no reply, no error and no stored row.
   */
  async function checkTypedRecoveryKey(request: Request, household: { timezone: string }) {
    let check;
    try {
      check = await checkRecoveryKey({
        recoveryKey: new URLSearchParams(await request.text()).get("recoveryKey") ?? "",
        archives: store.backups.archives(), destination: backupDestination.path, directory,
      });
    } catch (error) {
      if (!(error instanceof MalformedKey)) throw error;
      log({ step: "recovery-key-check", outcome: "not-a-recovery-key" });
      return html(recoveryKeyCheckPage(household.timezone, {
        error: { message: "That is not a recovery key. A recovery key begins with AGE-SECRET-KEY-1. Nothing was checked.", field: "recoveryKey" },
      }), 400);
    }
    store.recoveryKeyChecks.record(now(), check.outcome);
    log({ step: "recovery-key-check", outcome: check.outcome });
    return html(recoveryKeyCheckPage(household.timezone, { check }));
  }

  /**
   * Confirms the configured backup destination, as "Use this destination" does: writes its marker there while it is
   * mounted, so that backups to it run from now on and wait while it is not.
   */
  function useThisDestination(household: { timezone: string }) {
    const confirmed = confirmDestination(store.backupDestinations, backupDestination, now());
    if (confirmed === "confirmed") {
      log({ step: "destination-confirmation", outcome: "confirmed" });
      return redirect(backupNoticePath("destination-confirmed"));
    }
    log({
      step: "destination-confirmation", outcome: "not-confirmed",
      reason: ({ default: "default-destination", missing: "destination-missing", "not-writable": "destination-not-writable" } as const)[confirmed],
    });
    const error = {
      default: "The default backup destination needs no confirmation.",
      missing: "The backup destination does not exist. Mount the drive or share, then use this destination again. Nothing was written.",
      "not-writable": "The backup destination cannot be written to. Nothing was confirmed.",
    }[confirmed];
    return administrationPage(household, { error: { message: error } }, 409);
  }

  async function manageBackups(request: Request, path: string) {
    const household = store.household();
    const session = sessionOf(request);
    if (!household || !session) return html(adminPage("Administrator access required", ""), 403);
    const paused = refusedWhilePaused({ administration: household });
    if (paused) return paused;
    if (path === backupPaths.recoveryKey) return showRecoveryKey(session);
    if (path === backupPaths.confirmRecoveryKey) return confirmRecoveryKey(request, session);
    if (path === backupPaths.checkRecoveryKey) return checkTypedRecoveryKey(request, household);
    if (path === backupPaths.useDestination) return useThisDestination(household);
    return backUpNow(household);
  }

  async function claim(request: Request) {
    if (store.household()) {
      return html(adminPage("Installation already claimed", '<p><a href="/sign-in">Sign in</a></p>'), 409);
    }
    const { setupCode: submittedCode = "", password = "", timezone = "" } = Object.fromEntries(new URLSearchParams(await request.text()));
    const paused = refusedWhilePaused({ page: (message) => setupPage({ message }) });
    if (paused) return paused;
    if (!setupCode || !timingSafeEqual(digest(setupCode), digest(submittedCode))) {
      return html(setupPage({ message: "Enter the one-time setup code that the setup-code command shows on the server.", field: "setupCode" }), 400);
    }
    if (!validAdministratorPasswordLength(password) || !householdTimezones.includes(timezone)) {
      const { min, max } = administratorPasswordLength;
      return html(setupPage({ message: `Use a password of ${min} to ${max} characters and choose a household timezone.`, field: "password" }), 400);
    }
    if (!passwordTurn.takeIfFree()) return html(setupPage({ message: "Another setup request is in progress. Try again." }), 429);

    try {
      const claimed = store.claim({ administrator: await newAdministratorPassword(password, passwordCost), timezone });
      if (!claimed) {
        return html(adminPage("Installation already claimed", '<p><a href="/sign-in">Sign in</a></p>'), 409);
      }
      setupCode = undefined;
      deleteSetupCode(directory);
      return redirect("/sign-in");
    } finally {
      passwordTurn.pass();
    }
  }

  /**
   * Whether a password is the administrator's. One password is checked at a time across every route, so the caller
   * has the turn (`passwordCheckTurns`) and passes it on when it has dealt with the answer. The stored password is read
   * here, once the caller has the turn, and never before a wait for it: a check that waited while the password was
   * changed is made against the new one. A password of a length no administrator password has is wrong without a check,
   * which the callers ask first, so that it costs no turn.
   */
  async function isAdministratorPassword(password: string) {
    const administrator = store.household()?.administrator;
    return administrator !== undefined && isStoredAdministratorPassword(password, administrator, passwordCost);
  }

  /**
   * The count that a browser's wrong administrator passwords add to outside a wall display, at sign-in and in a change
   * of the password: for a recognized browser, one that presents the valid token an earlier sign-in gave it, a count of
   * its own, and for all other browsers one count they share.
   */
  function browserCount(request: Request) {
    const recognized = presentedRecognizedBrowser(request);
    return { recognized, count: recognized === undefined ? sharedSignInCount : recognizedSignInCount(recognized.lineage) };
  }

  /** Opens an administrator session, whose lifetime starts now, and gives the cookie that carries it. */
  function openSession() {
    const openedAt = now();
    for (const [id, session] of sessions) {
      if (session.ends <= openedAt) sessions.delete(id);
    }
    const token = randomBytes(32).toString("base64url");
    sessions.set(digest(token).toString("hex"), { ends: openedAt + sessionIdleLimit * 1000, cap: openedAt + sessionCap * 1000 });
    return cookie(sessionCookie, token, sessionIdleLimit);
  }

  /**
   * Signs the administrator in. Its password is checked only when no other is being checked and none waits to be:
   * otherwise the sign-in is told at once to try again, and nothing was checked, so nothing is counted.
   *
   * Wrong passwords at sign-in are counted apart from every wall display's, in the browser's count (`browserCount`). A
   * token that is made up, withdrawn or expired is treated as none. The fifth consecutive one
   * starts a refusal period, and each one after it the next, longer period. During a period a sign-in is refused
   * before its password or the turn is looked at, and neither counts nor extends the period: it is told how long is
   * left. An empty password and one of a length no administrator password has count as wrong without a check. A
   * correct one clears the count. Nothing about the connection is read, the client's address and any
   * forwarded-address header included.
   *
   * A successful sign-in makes the browser recognized, with a new token in the lineage of the one it presented, which
   * stays valid until the new one is first presented. That is stored, so during a write pause, or when the write
   * fails, the sign-in succeeds without it, and a recognized browser keeps the token it has.
   */
  async function signIn(request: Request) {
    if (!store.household()) return redirect("/setup");
    const password = new URLSearchParams(await request.text()).get("password") ?? "";
    // Asked after the form is read and with nothing awaited before the turn is taken, so that a period that began
    // while the form was read refuses this sign-in.
    const { recognized, count } = browserCount(request);
    const remaining = wrongPasswords.refusalPeriodLeft(count);
    if (remaining > 0) {
      const { wait, headers: waitHeaders } = refusalWait(remaining);
      const refusal = recognized === undefined
        ? `Too many wrong passwords were entered. Sign-in is refused for ${wait} in browsers the administrator has not signed in from before. A browser the administrator has signed in from is not affected.`
        : `Too many wrong passwords were entered in this browser. Try again in ${wait}.`;
      return html(signInPage({ message: refusal }), 429, waitHeaders);
    }
    // A wrong password found by the check is counted when the check ends. Wrong passwords of a length no
    // administrator password has are counted without waiting for the turn, so during the check some may have been
    // counted for the same count and started a refusal period. This one still counts, and lengthens the next period,
    // as at a wall display: it was checked before the period began, so the period did not refuse it.
    const wrongPassword = () => {
      wrongPasswords.countWrongPassword(count);
      return html(signInPage({ message: "The password is incorrect.", field: "password" }), 401);
    };
    if (!validAdministratorPasswordLength(password)) return wrongPassword();
    if (!passwordTurn.takeIfFree()) return html(signInPage({ message: "Another request is in progress. Try again." }), 429);
    let correct;
    try {
      correct = await isAdministratorPassword(password);
    } finally {
      passwordTurn.pass();
    }
    if (!correct) return wrongPassword();
    wrongPasswords.clear(count);
    const cookies: string[] = [];
    if (!store.writesPaused()) {
      const recognizedBrowserToken = newRecognizedBrowserToken(recognized);
      // Recognition is never worth refusing a correct password for: when the token cannot be stored, the browser is
      // sent none and keeps the one it has.
      try {
        store.recognizeBrowser(recognizedBrowserToken.hash);
        cookies.push(cookie(recognizedBrowserCookie, recognizedBrowserToken.value, recognizedBrowserCookieDuration));
      } catch {
        log({ step: "recognized-browser", outcome: "not-recognized" });
      }
    }
    const previousSession = credentialHash(request, sessionCookie);
    if (previousSession) sessions.delete(previousSession);
    return redirect("/admin", openSession(), ...cookies);
  }

  /**
   * Changes the administrator password, for a signed-in administrator who types the current one, so that a browser left
   * signed in is not enough to take the household over, and the new one twice, since it is not shown.
   *
   * Wrong current passwords are counted with the browser's wrong passwords at sign-in (`browserCount`), under the same
   * rule: during a refusal period a change is refused before anything typed is looked at. The current password is
   * checked, and counted, only on a post that would store a new one.
   *
   * The change waits its turn when another password is being checked, as a wall display's check does, so that sign-ins
   * posted without pause cannot keep it from being made: for at most ten seconds, one change for each session and two in
   * all. One that cannot wait, or waits out the limit, is told to try again: nothing was checked, so nothing is counted.
   * Whatever may refuse it is asked again when its turn comes, before the password is looked at.
   *
   * The change holds the turn from the check until the new password is stored, so no other change and no check of the
   * old password comes between. It then ends every session, this browser's included, with nothing awaited after the
   * storing: a copied cookie opens nothing from then on, and this browser goes on with a new session. A server that
   * ends between the two has ended every session too, as they are held in memory. Recognized browsers stay recognized.
   *
   * A second press of the same form is a change like any other. Nothing compares it with the first: whatever told a
   * repeat apart before its turn would tell a guess at the new password apart, uncounted, to whoever knows the old one.
   * Once the change is made it finds its session ended, and is told what everyone without a session is told: to sign in,
   * with the new password if they have just changed it. No cookie is cleared, as the browser may have been given the
   * first answer's meanwhile. A press sent with that cookie comes in the new session, where the old password is a wrong
   * current one, and is counted.
   */
  async function changeAdministratorPassword(request: Request) {
    const form = new URLSearchParams(await request.text());
    const household = store.household();
    const session = sessionOf(request);
    const signedOut = () =>
      html(signInPage({ message: "Sign in to change the administrator password. If you have just changed it, sign in with the new password." }), 403);
    if (!household || !session) return signedOut();
    const paused = refusedWhilePaused({ administration: household });
    if (paused) return paused;
    const [current, next, again] = [passwordChangeFields.current, passwordChangeFields.next, passwordChangeFields.again].map((field) => form.get(field) ?? "");
    const refused = (field: FieldInError, message: string, status: number, waitHeaders = {}) =>
      administrationPage(household, { error: { message, field } }, status, waitHeaders);

    const { recognized, count } = browserCount(request);
    const refusedInPeriod = () => {
      const remaining = wrongPasswords.refusalPeriodLeft(count);
      if (remaining <= 0) return undefined;
      const { wait, headers: waitHeaders } = refusalWait(remaining);
      const where = recognized === undefined ? "in browsers the administrator has not signed in from before, which this one counts with" : "in this browser";
      return refused(passwordChangeFields.current, `Too many wrong passwords were entered ${where}. The password was not changed. Try again in ${wait}.`, 429, waitHeaders);
    };
    // Asked after each wait: the session may have ended, by signing out or by another change, and an update may have begun.
    const refusedSince = () => (sessions.get(session)?.ends ?? 0) <= now() ? signedOut() : refusedWhilePaused({ administration: household });
    const refusedBefore = refusedInPeriod();
    if (refusedBefore) return refusedBefore;
    if (!validAdministratorPasswordLength(next)) {
      const { min, max } = administratorPasswordLength;
      return refused(passwordChangeFields.next, `Use a new password of ${min} to ${max} characters. The password was not changed.`, 400);
    }
    if (next !== again) return refused(passwordChangeFields.again, "The two new passwords are not the same. The password was not changed.", 400);
    const wrongPassword = () => {
      wrongPasswords.countWrongPassword(count);
      return refused(passwordChangeFields.current, "The current password is incorrect. The password was not changed.", 401);
    };
    if (!validAdministratorPasswordLength(current)) return wrongPassword();
    // Nothing was checked, so nothing is counted.
    if (!await passwordTurn.takeOrWait("passwordChange", session)) {
      return refused(passwordChangeFields.current, "Another password is being checked. This attempt changed nothing. If you pressed the button more than once, first try to sign in with the new password. Otherwise try again.", 429, retryAfter(busyRetrySeconds));
    }
    try {
      const refusedAtItsTurn = refusedSince() ?? refusedInPeriod();
      if (refusedAtItsTurn) return refusedAtItsTurn;
      if (!await isAdministratorPassword(current)) return wrongPassword();
      wrongPasswords.clear(count);
      const stored = await newAdministratorPassword(next, passwordCost);
      const refusedMeanwhile = refusedSince();
      if (refusedMeanwhile) return refusedMeanwhile;
      if (!store.changeAdministratorPassword(stored)) {
        return administrationPage(household, { error: { message: "The password could not be stored. It was not changed." } }, 500);
      }
      sessions.clear();
      return redirect(`/admin?${passwordChangedNotice.parameter}=${passwordChangedNotice.value}#${passwordChangedNotice.section}`, openSession());
    } finally {
      passwordTurn.pass();
    }
  }

  /**
   * Whether the administrator password posted with an action at a wall display that needs it authorizes that one
   * action: a series edit, a series deletion or a list deletion. When it does not, it says why, and the caller says
   * what the display is told and with what status. Nothing is kept of an authorization: no session is created, and
   * the next action needs the password again.
   *
   * Wrong passwords are counted for each wall display, one count for every such action there, so that switching
   * action does not sidestep the limit, and failures at a wall display never reach the sign-in page. The fifth
   * consecutive one starts a refusal period, and each one after it the next, longer period. During a period the
   * password is not checked at all, and a refused post neither counts nor extends the period: it is told how much
   * of the period is left. An empty password and one of a length no administrator password has count as wrong. A
   * correct one clears the count.
   *
   * The check waits its turn when another password is being checked: for at most ten seconds, one check for each
   * wall display and four in all. A wall display in its refusal period is refused before that, so it never waits and
   * never costs a check, and one whose period began while its check waited is refused when its turn comes. A check
   * that cannot wait, or waits out the limit, is told to try again shortly: nothing was checked, so nothing is counted.
   */
  async function authorizeAtWallDisplay(display: string, password: string) {
    const refusedInPeriod = () => {
      const remaining = wrongPasswords.refusalPeriodLeft(display);
      return remaining > 0 ? { reason: "refusal-period", remaining } as const : undefined;
    };
    // The count is read when the password has been found wrong, after its check and whatever wait came before it:
    // another wrong password at this wall display may have been counted meanwhile, and both count.
    const countWrongPassword = () => {
      wrongPasswords.countWrongPassword(display);
      return { reason: "wrong" } as const;
    };
    const refused = refusedInPeriod();
    if (refused) return refused;
    if (!validAdministratorPasswordLength(password)) return countWrongPassword();
    // Nothing was checked, so nothing is counted.
    if (!await passwordTurn.takeOrWait("wallDisplay", display)) return { reason: "busy" } as const;
    try {
      const refusedSince = refusedInPeriod();
      if (refusedSince) return refusedSince;
      // What the check found is counted before the turn passes on, so that the check that waited for this one
      // meets the refusal period this one may start.
      if (!await isAdministratorPassword(password)) return countWrongPassword();
      wrongPasswords.clear(display);
      return "authorized" as const;
    } finally {
      passwordTurn.pass();
    }
  }

  /** The status, and the wait in whole seconds, that a password refused at a wall display is answered with. */
  function wallPasswordRefusal(refused: Exclude<Awaited<ReturnType<typeof authorizeAtWallDisplay>>, "authorized">) {
    switch (refused.reason) {
      case "wrong": return { status: 401, headers: {} } as const;
      case "refusal-period": return { status: 429, headers: refusalWait(refused.remaining).headers } as const;
      case "busy": return { status: 503, headers: retryAfter(busyRetrySeconds) } as const;
    }
  }

  /** Whether the administrator password posted with a series edit or a series deletion authorizes it, and if not, what the display is told. */
  async function authorizeSeriesChange(display: string, password: string) {
    const authorized = await authorizeAtWallDisplay(display, password);
    if (authorized === "authorized") return authorized;
    const { status, headers } = wallPasswordRefusal(authorized);
    switch (authorized.reason) {
      case "wrong": return { refusal: "The administrator password is incorrect. Nothing was changed.", status, headers };
      case "refusal-period":
        return { refusal: wallPasswordRefusalPeriodMessage(Math.ceil(authorized.remaining / 60_000), "changed"), status, headers };
      case "busy": return { refusal: "Another password is being checked. Nothing was changed. Try again.", status, headers };
    }
  }

  /**
   * Whether the wall PIN posted with a Save at the wall layout editor is the stored one, which authorizes that one
   * save at this wall display; when it is not, what the editor says and the status it is answered with. Nothing is
   * kept of an authorization: no session is created, and the next Save needs the PIN again.
   *
   * Wrong PINs are counted for each wall display by the one limit on wrong passwords, under a count of their own
   * beside that display's count of wrong series passwords, so neither counts towards the other. The schedule is the
   * limit's: the fifth consecutive wrong PIN starts a refusal period, during which a Save is refused before its PIN
   * is checked and counts nothing. An empty PIN and one that is not 4 to 8 digits count as wrong without a check. A
   * correct PIN clears the count. The check takes its turn as a wall display's password check does.
   */
  async function authorizeWallPin(display: string, pin: string, stored: StoredWallPin) {
    const countedFor = `wall PIN at ${display}`;
    const refusedInPeriod = () => {
      const remaining = wrongPasswords.refusalPeriodLeft(countedFor);
      if (remaining <= 0) return undefined;
      return {
        refusal: wallPinRefusalPeriodMessage(Math.ceil(remaining / 60_000)), status: 429, headers: retryAfter(Math.ceil(remaining / 1000)),
      } as const;
    };
    const countWrongPin = () => {
      wrongPasswords.countWrongPassword(countedFor);
      return { refusal: wallPinRefusals.wrong.message, status: wallPinRefusals.wrong.status, headers: {} } as const;
    };
    const refused = refusedInPeriod();
    if (refused) return refused;
    if (!isWallPinShape(pin)) return countWrongPin();
    if (!await passwordTurn.takeOrWait("wallDisplay", display)) {
      // Nothing was checked, so nothing is counted.
      return { refusal: wallPinRefusals.busy.message, status: wallPinRefusals.busy.status, headers: retryAfter(busyRetrySeconds) } as const;
    }
    try {
      const refusedSince = refusedInPeriod();
      if (refusedSince) return refusedSince;
      // The hashes are compared in constant time. The PIN goes nowhere but into the hash.
      const hash = await slowHash(pin, Buffer.from(stored.salt, "hex"), passwordCost);
      if (!timingSafeEqual(hash, Buffer.from(stored.hash, "hex"))) return countWrongPin();
      wrongPasswords.clear(countedFor);
      return "authorized" as const;
    } finally {
      passwordTurn.pass();
    }
  }

  function unavailableEvent(title: string, status: number, returnView: CalendarViewAddress) {
    return wallHtml(adminPage(title, `<a href="${escapeHtml(calendarViewUrl(returnView))}">Return to calendar</a>`, wallScriptPath), status);
  }

  function restrictedEvent(returnView: CalendarViewAddress, sentByScript: boolean) {
    return sentByScript ? changeReply({ outcome: "not-permitted" }) : unavailableEvent("Event details are unavailable", 403, returnView);
  }

  /**
   * The answer to a request about what is not there. It names what was asked about: the entire series, one
   * occurrence, which a request names by its date, or an event.
   */
  function missingEvent(
    returnView: CalendarViewAddress, asked: Pick<SavedEventRequest, "occurrenceDate" | "scope" | "sentByScript">,
  ) {
    if (asked.sentByScript) return changeReply({ outcome: "missing" });
    const subject = asked.scope === changeScopes.series ? "Series" : asked.occurrenceDate !== null ? "Occurrence" : "Event";
    return unavailableEvent(`${subject} no longer available`, 404, returnView);
  }

  function readOnlyCalendar(returnView: CalendarViewAddress, sentByScript: boolean) {
    if (sentByScript) return changeReply({ outcome: "not-permitted" });
    return html(adminPage("Calendar is read-only", `<p><a href="${escapeHtml(calendarViewUrl(returnView))}">Return to calendar</a></p>`), 403);
  }

  /**
   * The calendar view a change lands on with its receipt: the return view, unless that is the month view, in which
   * case it is the month view of the month the change was saved in, when it saved an event there.
   */
  function landingView(returnView: CalendarViewAddress, savedMonth: string | undefined): CalendarViewAddress {
    return returnView.kind === "month" && savedMonth !== undefined ? { kind: "month", date: savedMonth + "-01" } : returnView;
  }

  /**
   * The return view that an event page's `month`, `view` and `date` name: an invalid `month` is the month of `today`,
   * the household's current date, and an unknown `view` or an invalid `date` is the month view of `month`.
   */
  function returnViewIn({ month, view, date }: { month: string | null; view: string | null; date: string | null }, today: string) {
    return returnViewNamed(calendarMonth(month, today), { view, date });
  }

  /** The return view an event page's address names in its query. */
  function returnViewInAddress(url: URL, today: string) {
    return returnViewIn({ month: url.searchParams.get("month"), view: url.searchParams.get("view"), date: url.searchParams.get("date") }, today);
  }

  // Returns the calendar address that shows the display its receipt once.
  function issueEventReceipt(display: string, view: CalendarViewAddress, kind: EventReceiptKind, saved?: { profiles?: readonly string[] }) {
    const issuedAt = now();
    for (const [token, receipt] of eventReceipts) {
      if (receipt.expires <= issuedAt) eventReceipts.delete(token);
    }
    const token = randomUUID();
    eventReceipts.set(token, { display, expires: issuedAt + 60_000, kind, ...(saved ? { profiles: saved.profiles ?? [] } : {}) });
    return `${calendarViewUrl(view)}&saved=${token}`;
  }

  async function createWallEvent(request: Request, url: URL, display: string, timezone: string) {
    const today = calendarDateFormat(timezone).format(now());
    const form = request.method === "POST" ? new URLSearchParams(await request.text()) : undefined;
    // The add form names its return view as an event page's address does, and posts it in its hidden fields.
    const returnView = form
      ? returnViewIn({ month: form.get(wallFormFields.month), view: form.get(wallFormFields.view), date: form.get(wallFormFields.viewDate) }, today)
      : returnViewInAddress(url, today);
    if (!store.displays.paired(display) || !store.nativeCalendar.wallCanEdit()) return readOnlyCalendar(returnView, false);

    if (!form) {
      const date = addFormDate(returnView, today);
      const fields = readEventFields(new URLSearchParams({
        requestId: randomUUID(), kind: "timed", date,
        startsAt: date + "T09:00", endsAt: date + "T10:00",
      }), timezone);
      return wallHtml(newEventPage(fields, returnView, store.profiles.list()));
    }

    const fields = readRepeatingEventFields(form, timezone);
    const profiles = store.profiles.list();
    const validated = validateEvent(fields, timezone, { form: "add" }, profiles);
    if ("error" in validated) {
      if (!isRequestId(fields.requestId)) fields.requestId = randomUUID();
      return wallHtml(newEventPage(fields, returnView, profiles, validated), 400);
    }

    const paused = refusedWhilePaused({ wall: true, page: (message) => newEventPage(fields, returnView, profiles, { error: { message } }) });
    if (paused) return paused;
    const { event, calendarDate } = validated;
    const result = store.createWallEvent(display, event);
    if (result === "denied") return readOnlyCalendar(returnView, false);
    if (result === "conflict") {
      fields.requestId = randomUUID();
      return wallHtml(newEventPage(fields, returnView, profiles,
        { error: { message: "This form already saved a different event. Review the details before saving again." } }), 409);
    }
    return redirect(issueEventReceipt(display, landingView(returnView, calendarDate.slice(0, 7)), "saved", event));
  }

  type WallEventAccess = ReturnType<typeof store.readWallEvent>;
  type StoredWallEvent = Exclude<WallEventAccess, { status: "unpaired" | "restricted" }>;

  /**
   * What was asked about, given the occurrence date the request named. A series is asked about one occurrence at
   * a time, so without the date of one of its occurrences there is nothing to show: it is answered as missing.
   * A single event is its own occurrence, and whatever date the request names is ignored.
   */
  function withOccurrence<Access extends WallEventAccess>(access: Access, date: string | null) {
    if (access.status !== "visible" || !access.event.recurrence) return access;
    const occurrence = occurrenceOn(access.event, date ?? "");
    return occurrence
      ? { ...access, occurrence: { date: date ?? "", ...occurrence } }
      : { status: "missing", canEdit: access.canEdit } as const;
  }

  /**
   * Whether a request about an entire series reaches the series. Its page was reached from an occurrence, whose
   * date its address carries, and the series does not depend on that occurrence: it may have been cancelled or
   * moved since, or an edit of the series may have left its date without one. So any calendar date reaches the
   * series, and what is not one names no page there is. Neither does an address without a date, with one exception:
   * the form that makes a single event repeat has none, and when the event has become a series since that form was
   * opened, the form is out of date, not without its event.
   */
  function reachesSeries(occurrenceDate: string | null, outOfDateRepeatForm: boolean) {
    return occurrenceDate === null ? outOfDateRepeatForm : isCalendarDate(occurrenceDate);
  }

  /**
   * The occurrence a page about an entire series was reached from, as it is when the page is rendered: its date,
   * and whether the series has an occurrence on that date now. It has none once the occurrence was cancelled, or
   * once its date is no longer part of the series. A changed occurrence still occurs, wherever it was moved to.
   */
  function reachedFrom(event: EventView["event"], date: string) {
    const exception = store.nativeCalendar.findException(event.id, date);
    return { date, occurs: occurrenceOn({ ...event, exceptions: exception ? [exception] : [] }, date) !== undefined };
  }

  /** A view of an entire series with the occurrence it was reached from as that occurrence is now. */
  function withOccurrenceNow(view: SeriesView): SeriesView {
    return view.occurrence ? { ...view, occurrence: reachedFrom(view.event, view.occurrence.date) } : view;
  }

  /** The date that identifies a series' first occurrence: its start date in the event timezone. */
  function firstOccurrenceDate(event: EventView["event"], householdTimezone: string) {
    return eventTimingFields(event, event.timezone ?? householdTimezone).date;
  }

  /** What a request names exactly once, and nothing when it names it more than once or not at all. */
  function namedOnce(values: string[]) {
    return values.length === 1 ? values[0] : null;
  }

  type WallEventChange = ReturnType<typeof store.updateWallEvent>;

  /**
   * Whether a request asks for its reply as JSON and does not say that it reaches an entire series, as each request
   * the wall display's script sends about a saved event does. The pages about an entire series are sent by the
   * browser, and a request that names that scope is answered with a page whatever it asks for.
   */
  function asksForJsonOutsideSeries(request: Request, scopes: string[]) {
    return request.headers.get("accept") === "application/json" && namedOnce(scopes) !== changeScopes.series;
  }

  /**
   * Whether a request is a change the wall display's script sends: a single event's edit or deletion, the
   * occurrence form or the occurrence cancellation, posted asking for JSON.
   */
  function sendsChangeFromScript(request: Request, form: URLSearchParams | undefined) {
    return form !== undefined && asksForJsonOutsideSeries(request, form.getAll(wallFormFields.scope));
  }

  /**
   * Whether a request is the wall display's script asking for the current event: a GET that asks for JSON to the
   * address of one of the four forms its script sends. It sends no change, and is answered with a change reply.
   */
  function asksForCurrentEvent(request: Request, url: URL) {
    return request.method === "GET" && (url.pathname === wallEventEditPath || url.pathname === wallEventDeletePath)
      && asksForJsonOutsideSeries(request, url.searchParams.getAll(scopeParameter));
  }

  /**
   * What a page about a change at another revision shows of the event as it is now: its message, the content of
   * its current-event panel and the revision now.
   */
  interface CurrentEventShown {
    message: string;
    /** The same without saying who made the change, for a form that never heard what became of its own save (#456). */
    messageAfterLostAnswer?: string;
    panel: string;
    revision: string;
  }

  /** What the wall display's script is told of the event as it is now: what a change at another revision is answered with. */
  function currentEventReply({ message, messageAfterLostAnswer, panel, revision }: CurrentEventShown) {
    return changeReply({ outcome: "stale", message, ...(messageAfterLostAnswer ? { messageAfterLostAnswer } : {}), currentEventHtml: panel.trim(), revision });
  }

  /** The answer to a request that sends no change: the page, or to the wall display's script the event as it is now. */
  function showForm(opened: SavedEventRequest, shown: CurrentEventShown, page: () => string) {
    return opened.sentByScript ? currentEventReply(shown) : wallHtml(page());
  }

  /** The answer to a change to what is at another revision now: the stale page, or to the wall display's script what that page shows. */
  function staleChange(opened: SavedEventRequest, shown: CurrentEventShown, page: string) {
    return opened.sentByScript ? currentEventReply(shown) : wallHtml(page, 409);
  }

  /**
   * The write-pause guard for a change to a saved event: to the wall display's script the paused change reply, and
   * otherwise the page the form was posted from, holding the draft as it was posted.
   */
  function refusedChangeWhilePaused(opened: Pick<SavedEventRequest, "sentByScript">, page: (error: string) => string) {
    return refusedWhilePaused({ wall: true, sentByScript: opened.sentByScript, page });
  }

  interface SavedEventRequest {
    display: string;
    timezone: string;
    returnView: CalendarViewAddress;
    id: string;
    /** The date the request named an occurrence by, if it named one. */
    occurrenceDate: string | null;
    /**
     * What the request says its change reaches: the form's `scope` field when a form was posted, or the address's.
     * Nothing when it is not named exactly once.
     */
    scope: string | null;
    form?: URLSearchParams;
    /**
     * Whether the wall display's script sent this request: a change, which is a post that asks for JSON and does
     * not say that it reaches an entire series, or a request for the current event, which is a GET that asks for
     * JSON to the same address and has no form. Whatever becomes of it, it is answered with a change reply. Every
     * other request is answered with a page or a redirect, as the browser's own request is.
     */
    sentByScript: boolean;
    /**
     * Issues the receipt for an applied change and sends the display to the calendar view that shows it: the return
     * view, or for the month view the month the change saved an event in (`savedMonth`) when it saved one. A save
     * names what it saved, an event or an occurrence's replacement, for the profiles it is for.
     */
    respondWithReceipt(kind: EventReceiptKind, savedMonth?: string, saved?: { profiles?: readonly string[] }): Response;
  }

  async function openSavedWallEvent(
    request: Request, url: URL, display: string, timezone: string,
    respond: (opened: SavedEventRequest, access: StoredWallEvent) => Response | Promise<Response>,
  ) {
    const returnView = returnViewInAddress(url, calendarDateFormat(timezone).format(now()));
    const id = url.searchParams.get("event") ?? "";
    const form = request.method === "POST" ? new URLSearchParams(await request.text()) : undefined;
    const sentByScript = sendsChangeFromScript(request, form) || asksForCurrentEvent(request, url);
    const occurrenceDate = url.searchParams.get(occurrenceParameter);
    const scope = namedOnce(form ? form.getAll(wallFormFields.scope) : url.searchParams.getAll(scopeParameter));
    const access = store.readWallEvent(display, id, occurrenceDate);
    if (access.status === "unpaired") return form || sentByScript ? restrictedEvent(returnView, sentByScript) : redirect(wallPairingPath);
    if (access.status === "restricted") return restrictedEvent(returnView, sentByScript);
    return respond({
      display, timezone, returnView, id, occurrenceDate, scope, form, sentByScript,
      respondWithReceipt(kind, savedMonth, saved) {
        const location = issueEventReceipt(display, landingView(returnView, savedMonth), kind, saved);
        return sentByScript ? changeReply({ outcome: "applied", location }) : redirect(location);
      },
    }, access);
  }

  function showWallEvent(opened: SavedEventRequest, access: StoredWallEvent) {
    const { timezone, returnView } = opened;
    if (access.status === "visible") {
      // A series is shown one occurrence at a time. A single event is its own occurrence, and no date identifies it.
      const date = opened.occurrenceDate ?? "";
      const occurrence = occurrenceOn(access.event, date);
      if (!access.event.recurrence || occurrence) {
        return wallHtml(wallEventDetailsPage({
          event: access.event, householdTimezone: timezone, returnView, profiles: access.profiles, occurrence: occurrence && { date, ...occurrence },
        }, access.canEdit));
      }
    }
    return missingEvent(returnView, { ...opened, scope: null });
  }

  type Responder<View> = (opened: SavedEventRequest, current: View) => Response | Promise<Response>;

  /**
   * A route that changes a single event, one occurrence of a series, or an entire series. The scope of a change to
   * a series is chosen before its form opens, so a request about an occurrence says which it is: exactly
   * `occurrence` reaches the occurrence's own page, and exactly `series` the page about the entire series, which
   * asks for the administrator password. A request about an occurrence that names neither asks about nothing there
   * is, and is answered as missing.
   *
   * The occurrence's own page is there while the series has that occurrence. The page about the entire series is
   * there while the series is, whatever has become of the occurrence it was reached from: a change to that
   * occurrence makes its form out of date like a change to any other, and the form keeps its draft.
   *
   * A single event is its own occurrence. Whatever scope a request about one names is ignored, except where the
   * route can make a single event a series: there exactly `series` reaches the same page a series' does.
   */
  function changingWallEvent(
    respond: Responder<EventView>, respondForOccurrence: Responder<OccurrenceView>, respondForSeries: Responder<SeriesView>,
    { makesSeries = false } = {},
  ) {
    return (opened: SavedEventRequest, access: StoredWallEvent) => {
      const { timezone, returnView, occurrenceDate, scope, form, sentByScript } = opened;
      if (!access.canEdit) return readOnlyCalendar(returnView, sentByScript);
      if (access.status === "missing") return missingEvent(returnView, opened);
      const { event, profiles } = access;
      const current = { event, householdTimezone: timezone, returnView, profiles };
      if (!event.recurrence) {
        return makesSeries && scope === changeScopes.series ? respondForSeries(opened, current) : respond(opened, current);
      }
      if (scope === changeScopes.occurrence) {
        const date = occurrenceDate ?? "";
        const occurrence = occurrenceOn(event, date);
        if (occurrence) return respondForOccurrence(opened, { ...current, occurrence: { date, ...occurrence } });
      }
      if (scope === changeScopes.series) {
        const outOfDateRepeatForm = makesSeries && form !== undefined && form.get(wallFormFields.revision) !== event.revision;
        if (reachesSeries(occurrenceDate, outOfDateRepeatForm)) {
          return respondForSeries(opened, occurrenceDate === null ? current : { ...current, occurrence: reachedFrom(event, occurrenceDate) });
        }
      }
      return missingEvent(returnView, opened);
    };
  }

  // The response to a change the store did not apply, given how this route shows an event that changed since it was read.
  function refusedChange<View extends Pick<EventView, "event" | "returnView">>(
    result: WallEventChange, current: View, staleRevision: (current: View) => Response, sentByScript: boolean,
  ) {
    if (result.status === "denied") return readOnlyCalendar(current.returnView, sentByScript);
    if (result.status === "missing") {
      return missingEvent(current.returnView, { occurrenceDate: null, scope: current.event.recurrence ? changeScopes.series : null, sentByScript });
    }
    if (result.status === "stale") return staleRevision({ ...current, event: result.event });
    return undefined;
  }

  /**
   * The response to a change to an occurrence that the store did not apply. A series that changed since it was read
   * is read again, with the occurrence as it is now: it may have been changed, or cancelled, since.
   */
  function refusedOccurrenceChange(
    result: WallEventChange, opened: SavedEventRequest, staleRevision: (current: OccurrenceView) => Response,
  ) {
    const { display, timezone, returnView, id, occurrenceDate, sentByScript } = opened;
    if (result.status === "denied") return readOnlyCalendar(returnView, sentByScript);
    if (result.status === "missing") return missingEvent(returnView, opened);
    if (result.status !== "stale") return undefined;
    const access = store.readWallEvent(display, id, occurrenceDate);
    if (access.status === "unpaired" || access.status === "restricted") return restrictedEvent(returnView, sentByScript);
    if (!access.canEdit) return readOnlyCalendar(returnView, sentByScript);
    const date = occurrenceDate ?? "";
    const occurrence = access.status === "visible" ? occurrenceOn(access.event, date) : undefined;
    if (access.status === "missing" || !occurrence) return missingEvent(returnView, opened);
    return staleRevision({ event: access.event, householdTimezone: timezone, returnView, profiles: access.profiles, occurrence: { date, ...occurrence } });
  }

  /** What a deletion or a cancellation shows of its event, or its occurrence's series, as it is now. */
  function deletionShown(current: EventView): CurrentEventShown {
    return { message: staleDeletionMessage(current), panel: deletionPanel(current), revision: current.event.revision };
  }

  /** The answer to a deletion or a cancellation whose event, or whose occurrence's series, is at another revision now. */
  function staleDeletion(opened: SavedEventRequest, changed: EventView) {
    return staleChange(opened, deletionShown(changed), wallEventDeletionPage(changed, { stale: true }));
  }

  /** The answer to a request that posts no deletion: the confirmation, or to the wall display's script the event as it is now. */
  function showDeletion(opened: SavedEventRequest, current: EventView) {
    return showForm(opened, deletionShown(current), () => wallEventDeletionPage(current));
  }

  /** Cancels one occurrence: the series is otherwise untouched, and no password is asked for. */
  const cancelWallOccurrence = (opened: SavedEventRequest, current: OccurrenceView) => {
    const { display, id, form, respondWithReceipt } = opened;
    if (!form) return showDeletion(opened, current);
    const revision = form.get(wallFormFields.revision) ?? "";
    const staleRevision = (changed: OccurrenceView) => staleDeletion(opened, changed);
    if (revision !== current.event.revision) return staleRevision(current);
    const paused = refusedChangeWhilePaused(opened, (error) => wallEventDeletionPage(current, { error }));
    if (paused) return paused;
    const result = store.changeWallOccurrence(display, id, revision, { occurrenceDate: current.occurrence.date });
    return refusedOccurrenceChange(result, opened, staleRevision) ?? respondWithReceipt("occurrence cancelled");
  };

  /** Changes one occurrence to a complete replacement. Its event type and its event timezone stay the series'. */
  const editWallOccurrence = (opened: SavedEventRequest, current: OccurrenceView) => {
    const { display, timezone, id, form, respondWithReceipt } = opened;
    const { event, occurrence } = current;
    const message = "Another wall display changed this series. Review the current occurrence before saving your changes.";
    const messageAfterLostAnswer = "This series has changed since you opened this form. Review the current occurrence before saving your changes.";
    const occurrenceShown = (view: OccurrenceView) => ({ message, messageAfterLostAnswer, panel: currentOccurrencePanel(view), revision: view.event.revision });
    if (!form) return showForm(opened, occurrenceShown(current), () => editOccurrencePage(occurrenceFields(current), current));

    const fields = { ...readEventFields(form, timezone), kind: event.kind, timezone: event.timezone ?? timezone };
    const revision = form.get(wallFormFields.revision) ?? "";
    const staleRevision = (changed: OccurrenceView) => staleChange(opened, occurrenceShown(changed),
      editOccurrencePage(fields, changed, { error: { message }, showCurrent: true }));
    if (revision !== event.revision) return staleRevision(current);
    // The form was filled from the occurrence as it is now, at the revision just checked, and is read with it.
    const validated = validateEvent(fields, timezone, { form: "occurrence", saved: event, filledFrom: occurrence }, current.profiles);
    if ("error" in validated) {
      return opened.sentByScript ? changeReply({ outcome: "invalid", message: validated.error.message })
        : wallHtml(editOccurrencePage(fields, current, validated), 400);
    }
    const { startsAt, endsAt, title, notes, location, profiles } = validated.event;
    const receiptMonth = validated.calendarDate.slice(0, 7);
    // Saving an unchanged occurrence stores nothing: the occurrence keeps following the series, or stays the
    // replacement it already is, and the series' revision is what it was. Who it is for is part of what it is.
    const shown = occurrence.replacement ?? event;
    const unchanged = startsAt === occurrence.startsAt && endsAt === occurrence.endsAt
      && title === shown.title && notes === shown.notes && location === shown.location && sameProfiles(profiles, shown.profiles);
    if (unchanged) return respondWithReceipt("occurrence saved", receiptMonth, { profiles });
    const paused = refusedChangeWhilePaused(opened, (message) => editOccurrencePage(fields, current, { error: { message } }));
    if (paused) return paused;
    const result = store.changeWallOccurrence(display, id, revision, {
      occurrenceDate: occurrence.date, replacement: { startsAt, endsAt, title, notes, location, ...(profiles ? { profiles } : {}) },
    });
    return refusedOccurrenceChange(result, opened, staleRevision) ?? respondWithReceipt("occurrence saved", receiptMonth, { profiles });
  };

  /**
   * Deletes an entire series with all its recurrence exceptions, which needs the administrator password. The
   * password is checked last, on a confirmation that is not out of date.
   */
  const deleteWallSeries = async (opened: SavedEventRequest, current: SeriesView) => {
    const { display, id, form, respondWithReceipt } = opened;
    if (!form) return wallHtml(seriesDeletionPage(current));
    const revision = form.get(wallFormFields.revision) ?? "";
    // The series changed, and the occurrence this confirmation was reached from may have changed with it.
    const staleRevision = (changed: SeriesView) => wallHtml(seriesDeletionPage(withOccurrenceNow(changed), {
      error: { message: "Another wall display changed this series. Review the current series before confirming deletion." },
    }), 409);
    if (revision !== current.event.revision) return staleRevision(current);
    // Nothing would be stored, so the password is neither checked nor counted.
    const paused = refusedChangeWhilePaused(opened, (message) => seriesDeletionPage(current, { error: { message } }));
    if (paused) return paused;
    const authorized = await authorizeSeriesChange(display, form.get(seriesFormFields.password) ?? "");
    if (authorized !== "authorized") {
      return wallHtml(seriesDeletionPage(current, { error: { message: authorized.refusal, field: seriesFormFields.password } }), authorized.status, authorized.headers);
    }
    const result = store.deleteWallEvent(display, id, revision);
    return refusedChange(result, current, staleRevision, false) ?? respondWithReceipt("series deleted");
  };

  /**
   * A series edit, which needs the administrator password: it changes an entire series, makes a single event a
   * series, or changes or removes a series' recurrence rule. The post is answered in this order, and only the last
   * step checks the password: a form that is out of date, an invalid edit, a form that changes nothing, an edit that
   * leaves recurrence exceptions unmatched and has not been reviewed, and then the post that would save. So a
   * password posted with anything but the saving post is neither checked nor counted, and is dropped with the request.
   * A post from the review's Cancel saves nothing either: once it is found not out of date, it is answered with the
   * series form again.
   */
  const editWallSeries = async (opened: SavedEventRequest, current: SeriesView) => {
    const { display, timezone, form, respondWithReceipt } = opened;
    const { event } = current;
    if (!form) return wallHtml(editSeriesPage(savedEventFields(event, timezone), current));

    const fields = readRepeatingEventFields(form, timezone);
    const revision = form.get(wallFormFields.revision) ?? "";
    // The change may be this form's own, when it never heard what became of an earlier save.
    const answerLost = form.has(seriesFormFields.answerLost);
    const staleRevision = (changed: SeriesView) => {
      const subject = changed.event.recurrence ? "series" : "event";
      // The form that makes a single event repeat names no occurrence. When the event has become a series, what is
      // shown is its series form, reached from the series' first occurrence. The series changed, and the occurrence
      // a form was reached from may have changed with it.
      const reached = changed.event.recurrence && !changed.occurrence
        ? { ...changed, occurrence: reachedFrom(changed.event, firstOccurrenceDate(changed.event, timezone)) } : withOccurrenceNow(changed);
      return wallHtml(editSeriesPage(fields, reached, {
        error: {
          message: `${answerLost ? `This ${subject} has changed since you opened this form` : `Another wall display changed this ${subject}`
          }. Review the current ${subject} before saving your changes.`,
        },
        showCurrent: true,
      }), 409);
    };
    if (revision !== event.revision) return staleRevision(current);
    // Cancel on the series review asks for the series form again: it is shown holding the draft the review carried,
    // which that review was shown for. Nothing is saved, so no password is looked at.
    if (form.has(seriesFormFields.back)) return wallHtml(editSeriesPage(fields, current, { draftOpen: true }));
    // The form was filled from the event as it is now, at the revision just checked, and is read with its start and
    // end. Those of an all-day event are dates, and say nothing about a clock time.
    const validated = validateEvent(fields, timezone, { form: "series", saved: event, filledFrom: event.kind === "timed" ? event : undefined }, current.profiles);
    if ("error" in validated) return wallHtml(editSeriesPage(fields, current, validated), 400);
    const receipt = () => respondWithReceipt(validated.event.recurrence ? "series saved" : "saved", validated.calendarDate.slice(0, 7), validated.event);
    // A form that would store what is stored already changes nothing, so there is nothing for the password to
    // authorize: nothing is stored, the event keeps its revision, and the wall display goes where a save takes it.
    // What is compared is what would be stored, not what was typed: a title with spaces around it is the same title.
    // An old timed event has no stored event timezone, and its form holds the household timezone in its place.
    const stored = event.kind === "timed" && event.timezone === null ? { ...event, timezone } : event;
    if (storesTheSame(validated.event, stored)) return receipt();

    // The recurrence exceptions the edit leaves unmatched are listed for review before anything is saved, and the
    // review page says which it listed when it is posted.
    const unmatched = unmatchedExceptions(event, validated.event, store.nativeCalendar.findExceptions(event.id));
    const unmatchedDates = unmatched.map(({ occurrenceDate }) => occurrenceDate);
    const review = (error?: PageError<typeof seriesFormFields.password>) => seriesReviewPage(fields, current, unmatched, { error });
    if (unmatched.length > 0 && form.get(seriesFormFields.reviewed) !== unmatchedDates.join(",")) return wallHtml(review(), 428);
    // Nothing would be stored, so the password is neither checked nor counted.
    const paused = refusedChangeWhilePaused(opened, (message) => unmatched.length > 0 ? review({ message }) : editSeriesPage(fields, current, { error: { message } }));
    if (paused) return paused;

    const authorized = await authorizeSeriesChange(display, form.get(seriesFormFields.password) ?? "");
    if (authorized !== "authorized") {
      const error = { message: authorized.refusal, field: seriesFormFields.password };
      return wallHtml(unmatched.length > 0 ? review(error) : editSeriesPage(fields, current, { error }), authorized.status, authorized.headers);
    }
    const result = store.editWallSeries(display, validated.event, revision, unmatchedDates);
    // A profile the edit assigns was deleted while the password was checked: the form is refused as one posted with
    // that profile is, with the profiles there are now.
    if (result.status === "removed profile") {
      return wallHtml(editSeriesPage(fields, { ...current, profiles: result.profiles }, removedProfileRefusal(result.profiles)), 400);
    }
    return refusedChange(result, current, staleRevision, false) ?? receipt();
  };

  const deleteWallEvent = changingWallEvent((opened, current) => {
    const { display, id, form, sentByScript, respondWithReceipt } = opened;
    if (!form) return showDeletion(opened, current);
    const paused = refusedChangeWhilePaused(opened, (error) => wallEventDeletionPage(current, { error }));
    if (paused) return paused;
    const result = store.deleteWallEvent(display, id, form.get(wallFormFields.revision) ?? "");
    return refusedChange(result, current, (changed) => staleDeletion(opened, changed), sentByScript) ?? respondWithReceipt("deleted");
  }, cancelWallOccurrence, deleteWallSeries);

  const editWallEvent = changingWallEvent((opened, current) => {
    const { display, timezone, form, sentByScript, respondWithReceipt } = opened;
    const message = "Another wall display changed this event. Review the current event before saving your changes.";
    const messageAfterLostAnswer = "This event has changed since you opened this form. Review the current event before saving your changes.";
    const eventShown = (view: EventView) => ({ message, messageAfterLostAnswer, panel: currentEventPanel(view), revision: view.event.revision });
    if (!form) return showForm(opened, eventShown(current), () => editEventPage(savedEventFields(current.event, timezone), current));

    const fields = readEventFields(form, timezone);
    const revision = form.get(wallFormFields.revision) ?? "";
    const staleRevision = (changed: EventView) => staleChange(opened, eventShown(changed),
      editEventPage(fields, changed, { error: { message }, showCurrent: true }));
    if (revision !== current.event.revision) return staleRevision(current);
    // The form was filled from the event as it is now, at the revision just checked, and is read with its start and
    // end. Those of an all-day event are dates, and say nothing about a clock time.
    const { event } = current;
    const validated = validateEvent(fields, timezone, { form: "edit", saved: event, filledFrom: event.kind === "timed" ? event : undefined }, current.profiles);
    if ("error" in validated) {
      return sentByScript ? changeReply({ outcome: "invalid", message: validated.error.message })
        : wallHtml(editEventPage(fields, current, validated), 400);
    }
    const paused = refusedChangeWhilePaused(opened, (message) => editEventPage(fields, current, { error: { message } }));
    if (paused) return paused;
    const result = store.updateWallEvent(display, validated.event, revision);
    return refusedChange(result, current, staleRevision, sentByScript) ?? respondWithReceipt("saved", validated.calendarDate.slice(0, 7), validated.event);
  }, editWallOccurrence, editWallSeries, { makesSeries: true });

  function displayAccessRequired() {
    return wallHtml(adminPage("Display access required",
      `<p ${wallHooks.clearCalendarSnapshot}><a href="${wallPairingPath}">Connect a wall display</a></p>`, wallScriptPath), 403);
  }

  /**
   * The lists pages and their changes, for a household that is claimed and a wall display that was paired when the
   * request arrived. Each reads or changes the lists in a transaction that finds the display paired first.
   */
  async function manageLists(request: Request, url: URL, display: string) {
    const path = url.pathname;
    const form = request.method === "POST" ? new URLSearchParams(await request.text()) : undefined;
    const route = listRouteOf(request, path);
    // The lists reply, about a list's page when it names a list and about the index otherwise.
    const replying = route === "reply";
    const marking = route === "mark";
    const renaming = path === wallListRenamePath;
    const editing = route === "edit";
    const movingOrRemoving = route === "move or remove";
    const deleting = route === "delete";
    const aboutOneList = route !== "index" && (!replying || url.searchParams.has(listParameter));
    const listId = !aboutOneList ? undefined : (form ? form.get(listFormFields.list) : url.searchParams.get(listParameter)) ?? "";
    const sentByScript = listSentByScript(request, route);
    // The calendar view the wall last showed, which every lists address carries and every lists page leads back to.
    const carried = carriedCalendarView(url.search);
    const view = store.readWallLists(display, listId);
    if (!view) return sentByScript ? changeReply({ outcome: "not-permitted" }) : form || replying ? displayAccessRequired() : redirect(wallPairingPath);
    // The lists' main screen offers "Edit layout" while a wall PIN is set, as every main screen does, and says
    // whether the display may edit the calendar, as every main screen's bar does. The calendar-only switch stays on
    // the calendar page alone.
    const bar = { canEdit: store.nativeCalendar.wallCanEdit(), editLayout: store.wallPin.read() !== undefined };
    const navigation = navigationBar(navigationDestinations, listsDestination.name, view.layout.navigation, undefined, { ...bar, view: carried });
    const { lists, list } = view;
    if (replying) {
      if (aboutOneList && !list) return new Response(null, { status: 404, headers });
      const withContent = url.searchParams.has(contentParameter);
      const reply: ListsReply = list
        ? { revision: listsPageRevision(list.revision, bar), ...(withContent ? { content: listContent(list, carried) } : {}) }
        : { revision: listsPageRevision(listsIndexRevision(lists), bar), ...(withContent ? { content: listsIndexContent(lists, carried) } : {}) };
      return Response.json(reply, { headers });
    }
    if (aboutOneList && !list) return sentByScript ? listGoneReply() : wallHtml(missingListPage(carried), 404);
    if (editing && list) return editListOrItem(form, url, display, list, renaming, sentByScript, carried);
    if (movingOrRemoving && list) return moveOrRemove(form, path, display, list, navigation, carried, bar);
    if (deleting && list) return deleteList(form, display, list, carried);
    const page = (draft: ListDraft, error?: string, draftRefused = false) => list
      ? listPage(list, navigation, { draft, error, draftRefused, view: carried, bar })
      : listsIndexPage(lists, navigation, { draft, error, draftRefused, view: carried, bar });
    if (!form) return wallHtml(page({ requestId: randomUUID(), typed: "" }));
    if (marking && list) {
      // Checking and unchecking say what is wanted and carry no revision: they apply to the list as it is now. An
      // item the list does not have is answered as missing before writes paused, as a move or a removal is.
      const item = form.get(listFormFields.item) ?? "";
      if (![...list.unchecked, ...list.checked].some(({ id }) => id === item)) return wallHtml(missingItemPage(list.id, carried), 404);
      const paused = refusedWhilePaused({ wall: true, page: (error) => page({ requestId: randomUUID(), typed: "" }, error) });
      if (paused) return paused;
      const result = store.forPairedDisplay(display, (lists) => lists.mark(list.id, item, path === wallListItemCheckPath ? now() : undefined));
      switch (result.status) {
        case "unpaired": return displayAccessRequired();
        case "missing": return wallHtml(missingListPage(carried), 404);
        case "item-missing": return wallHtml(missingItemPage(list.id, carried), 404);
        // From the lists widget, the check returns to the calendar address the widget is on, with the view it shows.
        case "marked": case "unchanged": {
          const returnTo = form.get(wallFormFields.returnTo);
          return redirect(returnTo === null ? wallListUrl(list.id, carried) : wallCalendarReturnAddress(returnTo));
        }
      }
    }

    const typed = form.get(list ? listFormFields.text : listFormFields.name) ?? "";
    const requestId = form.get(listFormFields.requestId) ?? "";
    // A refused draft is shown again as typed, with its field in error. Its request identifier is kept, as nothing was
    // stored under it, unless it is not one or something else was stored under it.
    const refused = (error: string, status: number, sameRequest = true) =>
      wallHtml(page({ requestId: sameRequest && isRequestId(requestId) ? requestId : randomUUID(), typed }, error, true), status);
    if (!isRequestId(requestId)) return refused(invalidListRequestMessage, 400);
    const paused = refusedWhilePaused({ wall: true, page: (error) => page({ requestId, typed }, error) });
    if (paused) return paused;
    const result = store.forPairedDisplay(display, (lists) => list ? lists.addItem(list.id, requestId, typed) : lists.create(requestId, typed));
    switch (result.status) {
      case "unpaired": return displayAccessRequired();
      case "missing": return wallHtml(missingListPage(carried), 404);
      case "refused": return refused(listRefusalMessage(result.refusal), 400);
      case "conflict": return refused(list ? itemConflictMessage : listConflictMessage, 409, false);
      case "created": return redirect(wallListUrl(requestId, carried));
      case "added": return redirect(wallListUrl(list?.id ?? "", carried));
    }
  }

  /**
   * The meals pages and the saving of a meal slot, for a household that is claimed and a wall display that was paired
   * when the request arrived. The clock is read once, for the household date that decides the current week. A save
   * is answered in this order: the display is not paired, the address names no meal slot (404), writes are paused
   * (503), the form's revision is not the slot's (409), the entry cannot be stored (400).
   *
   * The wall display's script sends the save asking for JSON, and is answered with a change reply in place of each
   * page. A GET of the slot's form it sends asking for JSON asks for the slot as it is now, and is answered as a save
   * refused because the slot changed is, without the page. An open plan page asks the meal plan reply whether its
   * week has changed.
   */
  async function manageMeals(request: Request, url: URL, display: string, timezone: string) {
    if (url.pathname === wallMealOverlayPath) return showMealOverlay(new URLSearchParams(await request.text()), display);
    // The calendar view the address carries, as a lists address does: every meals address on the page carries it on,
    // Calendar, Cancel and every save lead back to it, and a lost connection drops to its disconnected page. The meal
    // plan reply carries none, as it holds no address.
    const carried = carriedCalendarView(url.search);
    const replying = url.pathname === wallMealPlanReplyPath;
    if (url.pathname === wallMealsPath || replying) {
      const today = calendarDateFormat(timezone).format(now());
      const asked = url.searchParams.get(weekParameter) ?? "";
      const view = store.readWallMealWeek(display, isCalendarDate(asked) ? asked : today);
      // The reply is read by the wall display's script, which a redirect would not tell.
      if (!view) return replying ? displayAccessRequired() : redirect(wallPairingPath);
      const canEdit = store.nativeCalendar.wallCanEdit();
      if (replying) return Response.json({ revision: mealPlanPageRevision(view.week, canEdit) } satisfies MealPlanReply, { headers });
      // The meal plan's main screen offers "Edit layout" while a wall PIN is set, as every main screen does, and says
      // whether the display may edit the calendar, as every main screen's bar does. The calendar-only switch stays on
      // the calendar page alone.
      const navigation = navigationBar(navigationDestinations, mealsDestination.name, view.layout.navigation, undefined, {
        editLayout: store.wallPin.read() !== undefined, view: carried, canEdit,
      });
      return wallHtml(mealPlanPage(view.week, today, navigation, canEdit, carried));
    }
    const form = request.method === "POST" ? new URLSearchParams(await request.text()) : undefined;
    const sentByScript = request.headers.get("accept") === "application/json";
    const date = url.searchParams.get(mealDateParameter) ?? "";
    const slot = url.searchParams.get(mealSlotParameter) ?? "";
    // A form opened from a calendar view's meal overlay returns to the view it carries, which is only ever one of the
    // calendar's; any other returns to the slot's week, carrying the view.
    const fromCalendar = mealSlotOpenedFromCalendar(url.search);
    const shape = { view: carried, fromCalendar };
    const missing = () => sentByScript ? changeReply({ outcome: "missing" }) : wallHtml(missingMealSlotPage(carried), 404);
    const notPermitted = () => sentByScript ? changeReply({ outcome: "not-permitted" }) : displayAccessRequired();
    // The slot as it is now beside the draft, with its revision, so that the same form posted again saves.
    const stale = (name: MealSlotName, typed: string, current: MealSlotState) => {
      const cleared = current.entry === undefined;
      const message = cleared ? clearedSlotMessage : changedSlotMessage;
      const messageAfterLostAnswer = cleared ? clearedSlotMessageAfterLostAnswer : changedSlotMessageAfterLostAnswer;
      if (sentByScript) {
        return changeReply({ outcome: "stale", message, messageAfterLostAnswer, currentEventHtml: currentMealContent(current).trim(), revision: current.revision });
      }
      return wallHtml(mealSlotPage(date, name, { typed, revision: current.revision }, { error: message, current, ...shape, draftRefused: true }), 409);
    };
    if (!form) {
      const current = isMealSlot(date, slot) ? store.readWallMealSlot(display, date, slot as MealSlotName) : undefined;
      if (!current) {
        if (!isMealSlot(date, slot)) return missing();
        return sentByScript ? changeReply({ outcome: "not-permitted" }) : redirect(wallPairingPath);
      }
      if (sentByScript) return stale(slot as MealSlotName, "", current);
      return wallHtml(mealSlotPage(date, slot as MealSlotName, { typed: current.entry ?? "", revision: current.revision }, shape));
    }
    if (!isMealSlot(date, slot)) return store.displays.paired(display) ? missing() : notPermitted();
    const name = slot as MealSlotName;
    const draft = { typed: form.get(mealFormFields.entry) ?? "", revision: form.get(wallFormFields.revision) ?? "" };
    const paused = refusedWhilePaused({ wall: true, sentByScript, page: (error) => mealSlotPage(date, name, draft, { error, ...shape }) });
    if (paused) return paused;
    const result = store.saveWallMealSlot(display, date, name, draft.revision, draft.typed);
    switch (result.status) {
      case "unpaired": return notPermitted();
      case "stale": return stale(name, draft.typed, result.current);
      case "refused": {
        const message = entryRefusalMessage(result.refusal);
        if (sentByScript) return changeReply({ outcome: "invalid", message });
        return wallHtml(mealSlotPage(date, name, draft, { error: message, ...shape, draftRefused: true }), 400);
      }
      case "saved":
      case "unchanged": {
        const location = mealSlotReturnUrl(date, carried, fromCalendar);
        return sentByScript ? changeReply({ outcome: "applied", location }) : redirect(location);
      }
    }
  }

  /**
   * The chores page and the completion and undo of a chore occurrence, for a household that is claimed and a wall
   * display that was paired when the request arrived. The clock is read once, for the household date and the
   * completion time. A post is answered in this order: writes are paused (503), the display is not paired, the
   * occurrence is not one the page shows (404, with the page as it stands), it is skipped (409, with the page as it
   * stands); otherwise it redirects to the page, or to the calendar address a post from the chores widget names.
   */
  async function manageChores(request: Request, url: URL, display: string, timezone: string) {
    // The calendar view the address carries, as a lists address does: the navigation bar and every completion carry
    // it on, and lead back to it.
    const view = carriedCalendarView(url.search);
    // The profile filter the address carries: a profile the household does not have filters nothing.
    const filter = url.searchParams.get(choreProfileParameter) ?? undefined;
    const instant = now();
    const householdDate = calendarDateFormat(timezone);
    const household = { today: householdDate.format(instant), dateAt: (at: number) => householdDate.format(at) };
    const { today } = household;
    const page = (status: number, error?: string) => {
      const shown = store.readWallChores(display, household);
      if (!shown) return status === 200 ? redirect(wallPairingPath) : displayAccessRequired();
      // The chores' main screen offers "Edit layout" while a wall PIN is set, and says whether the display may edit
      // the calendar, as every main screen's bar does. The calendar-only switch stays on the calendar page alone.
      const navigation = navigationBar(navigationDestinations, choresDestination.name, shown.layout.navigation, undefined, {
        editLayout: store.wallPin.read() !== undefined, view, canEdit: store.nativeCalendar.wallCanEdit(),
      });
      const shownProfile = shown.profiles.find(({ id }) => id === filter);
      return wallHtml(choresPage(shown.occurrences, today, timezone, navigation, { error, view, profiles: shown.profiles, shownProfile }), status,
        status === writePauseStatus ? writePauseHeaders : {});
    };
    if (url.pathname === wallChoresPath) return page(200);
    const form = new URLSearchParams(await request.text());
    if (store.writesPaused()) return page(writePauseStatus, writePauseMessage);
    const state = form.get(choreFormFields.state);
    const result = isCompletionState(state)
      ? store.setWallChoreCompletion(display, form.get(choreFormFields.definition) ?? "", form.get(choreFormFields.date) ?? "", state, household, instant)
      : { status: "not-shown" } as const;
    switch (result.status) {
      case "unpaired": return displayAccessRequired();
      case "not-shown": return page(404, missingOccurrenceMessage);
      case "skipped": return page(409, skippedOccurrenceMessage);
      // From the chores widget, the completion returns to the calendar address the widget is on.
      case "changed":
      case "unchanged": {
        const returnTo = form.get(wallFormFields.returnTo);
        return redirect(returnTo === null ? choresAddress(wallChoresPath, filter, view) : wallCalendarReturnAddress(returnTo));
      }
    }
  }

  function showChoreDefinitions(today: string, options: Parameters<typeof choreDefinitionsPage>[2] = {}, status = 200) {
    return html(choreDefinitionsPage(store.chores.definitions(today), today, { profiles: store.profiles.list(), ...options }), status);
  }

  /** The chore definition typed into a form that adds or edits one. */
  function choreDraftFrom(form: URLSearchParams): ChoreDraft {
    return {
      title: form.get(choreDefinitionFields.title) ?? "", notes: form.get(choreDefinitionFields.notes) ?? "",
      schedule: form.get(choreDefinitionFields.schedule) ?? "", date: form.get(choreDefinitionFields.date) ?? "",
      weekdays: form.getAll(choreDefinitionFields.weekdays),
      // A form from before chores could be assigned, which posts no assignment, adds a shared chore.
      assignee: form.get(choreDefinitionFields.assignee) ?? householdAssigneeValue,
    };
  }

  /**
   * The edit form of a chore definition and the post that saves it. A chore the household does not have is answered
   * with status 404 and an archived one with status 409, and neither changes anything. A post is answered in this
   * order: writes are paused (503), the chore is missing (404) or archived (409), the form is out of date (409, with
   * the draft posted and the revision stored now), the draft is refused (400, with the draft); otherwise it redirects
   * to the chores page of administration.
   */
  async function editChore(request: Request, url: URL, today: string) {
    const form = request.method === "GET" ? url.searchParams : new URLSearchParams(await request.text());
    const id = form.get(choreArchiveField) ?? "";
    const archived = (title: string) => html(choreNotArchivablePage({ heading: "Chore archived", error: archivedChoreMessage(title) }), 409);
    const definition = store.chores.definitions(today).find((stored) => stored.id === id);
    if (!definition) return html(choreNotArchivablePage(), 404);
    if (definition.archivedOn !== undefined) return archived(definition.title);
    const profiles = store.profiles.list();
    if (request.method === "GET") return html(choreEditPage(definition, { draft: draftOf(definition), revision: definition.revision, profiles }));
    const draft = choreDraftFrom(form);
    const revision = form.get(choreRevisionField) ?? "";
    const paused = refusedWhilePaused({ page: (message) => choreEditPage(definition, { draft, revision, error: { message }, profiles }) });
    if (paused) return paused;
    const edited = store.chores.edit(id, revision, draft, today);
    switch (edited.status) {
      case "missing": return html(choreNotArchivablePage(), 404);
      case "archived": return archived(edited.title);
      case "stale": return html(choreEditPage(edited.current, { draft, revision: edited.current.revision, error: { message: changedChoreMessage }, profiles }), 409);
      case "refused": return html(choreEditPage(definition, {
        draft, revision, error: { message: choreRefusalMessage(edited.refusal, true), field: edited.refusal }, profiles: store.profiles.list(),
      }), 400);
      case "saved":
      case "unchanged": return redirect(choresPaths.page);
    }
  }

  /**
   * Shows or hides the meal overlay for the household as the calendar's control posted asks, and returns to the
   * calendar address it was pressed on. Anyone at a paired wall display may, with no permission: it changes what the
   * calendar shows and stores no meal. A post that asks for neither state is refused, and so is any while writes are
   * paused; asking for the state the household has already stores nothing and is answered as a change is.
   */
  function showMealOverlay(form: URLSearchParams, display: string) {
    const returnTo = wallCalendarReturnAddress(form.get(wallFormFields.returnTo));
    const page = (error: string) => adminPage("Meals not shown or hidden", `${errorMessage(error)}
      <p class="actions"><a href="${escapeHtml(returnTo)}">Return to calendar</a></p>`);
    const asked = form.getAll(mealFormFields.overlay);
    if (asked.length !== 1 || !isMealOverlayState(asked[0])) {
      return wallHtml(page("Choose whether to show meals on the calendar or hide them. Nothing was changed."), 400);
    }
    const paused = refusedWhilePaused({ wall: true, page });
    if (paused) return paused;
    const shown = store.showWallMealOverlay(display, asked[0]);
    return shown.status === "unpaired" ? displayAccessRequired() : redirect(returnTo);
  }

  /**
   * The answer to a change refused because the list changed after it was read for the request: the list is read
   * again, and `shown` as it is now. A wall display no longer paired, or a list that is gone by then, is answered as
   * such: with a change reply when the wall display's script sent the change.
   */
  function listReadAgain(
    display: string, listId: string, shown: (current: SharedList) => Response, sentByScript = false, carried?: CarriedCalendarView,
  ) {
    const current = store.readWallLists(display, listId);
    if (!current) return sentByScript ? changeReply({ outcome: "not-permitted" }) : displayAccessRequired();
    if (current.list) return shown(current.list);
    return sentByScript ? listGoneReply() : wallHtml(missingListPage(carried), 404);
  }

  /**
   * The change reply to the rename or item form sent about a list that is gone. It says so, as the form, which says
   * only what it changes, cannot tell a list that is gone from an item that is.
   */
  function listGoneReply() {
    return changeReply({ outcome: "missing", message: listNoLongerAvailable });
  }

  /**
   * The form that renames a list or edits one of its items, and the post that saves it. The answers come in the
   * order: an item that is missing, a revision that is not the list's, writes paused, a draft that is refused, and
   * the save. A save refused because the list changed shows the draft with the list or the item as it is now and
   * the list's revision now, so that the same form posted again saves. A refused draft and a stale one mark the
   * field in error; one refused while writes are paused does not.
   *
   * The wall display's script sends the save asking for JSON, and is answered with a change reply in place of each
   * page. A GET it sends asking for JSON asks for the list or the item as it is now, and is answered as a save
   * refused because the list changed is, without the page.
   */
  function editListOrItem(
    form: URLSearchParams | undefined, url: URL, display: string, list: SharedList, renaming: boolean, sentByScript: boolean,
    carried: CarriedCalendarView,
  ) {
    const itemId = (form ? form.get(listFormFields.item) : url.searchParams.get(itemParameter)) ?? "";
    const itemOf = (shown: SharedList) => [...shown.unchecked, ...shown.checked].find(({ id }) => id === itemId);
    const item = renaming ? undefined : itemOf(list);
    const missingItem = () => sentByScript ? changeReply({ outcome: "missing" }) : wallHtml(missingItemPage(list.id, carried), 404);
    if (!renaming && !item) return missingItem();
    const page = (shown: SharedList, draft: ListEditDraft, options: { error?: string; draftRefused?: boolean; stale?: boolean }, status?: number) => {
      if (renaming) return wallHtml(renameListPage(shown, { draft, ...options, view: carried }), status);
      const shownItem = itemOf(shown);
      return shownItem ? wallHtml(editItemPage(shown.id, shownItem, { draft, ...options, view: carried }), status)
        : wallHtml(missingItemPage(shown.id, carried), 404);
    };
    const typed = form?.get(renaming ? listFormFields.name : listFormFields.text) ?? "";
    const stale = (current: SharedList) => {
      const message = renaming ? staleRenameMessage : staleItemMessage;
      const messageAfterLostAnswer = renaming ? staleRenameMessageAfterLostAnswer : staleItemMessageAfterLostAnswer;
      if (!sentByScript) return page(current, { revision: current.revision, typed }, { error: message, draftRefused: true, stale: true }, 409);
      const currentItem = itemOf(current);
      if (!renaming && !currentItem) return changeReply({ outcome: "missing" });
      const panel = currentItem ? currentItemContent(currentItem) : currentNameContent(current);
      return changeReply({ outcome: "stale", message, messageAfterLostAnswer, currentEventHtml: panel.trim(), revision: current.revision });
    };
    if (!form) return sentByScript ? stale(list) : page(list, { revision: list.revision, typed: item?.text ?? list.name }, {});

    const revision = form.get(listFormFields.revision) ?? "";
    if (revision !== list.revision) return stale(list);
    const paused = refusedWhilePaused({
      wall: true, sentByScript, page: (error) => renaming ? renameListPage(list, { draft: { revision, typed }, error, view: carried })
        : item ? editItemPage(list.id, item, { draft: { revision, typed }, error, view: carried }) : missingItemPage(list.id, carried),
    });
    if (paused) return paused;
    const result = store.forPairedDisplay(display, (lists) => renaming ? lists.rename(list.id, revision, typed)
      : lists.editItem(list.id, itemId, revision, typed));
    switch (result.status) {
      case "unpaired": return sentByScript ? changeReply({ outcome: "not-permitted" }) : displayAccessRequired();
      case "missing": return sentByScript ? listGoneReply() : wallHtml(missingListPage(carried), 404);
      case "item-missing": return missingItem();
      case "stale": return listReadAgain(display, list.id, stale, sentByScript, carried);
      case "refused": {
        const message = listRefusalMessage(result.refusal);
        return sentByScript ? changeReply({ outcome: "invalid", message }) : page(list, { revision, typed }, { error: message, draftRefused: true }, 400);
      }
      case "unchanged": case "renamed": case "edited": {
        const location = wallListUrl(list.id, carried);
        return sentByScript ? changeReply({ outcome: "applied", location }) : redirect(location);
      }
    }
  }

  /**
   * A move or a removal of an item, the confirmation that removes the checked items and its post. The answers come
   * in the order: an item that is missing, a revision that is not the list's, writes paused, and the change. One
   * refused because the list changed is answered with the list page as it is now, saying that nothing was moved or
   * removed: there is no draft to keep.
   */
  function moveOrRemove(
    form: URLSearchParams | undefined, path: string, display: string, list: SharedList, navigation: WallFrame["navigation"],
    carried: CarriedCalendarView, bar: ListsBarState,
  ) {
    const removingChecked = path === wallListRemoveCheckedPath;
    if (!form) return removingChecked && list.checked.length ? wallHtml(removeCheckedPage(list, carried)) : redirect(wallListUrl(list.id, carried));
    const itemId = form.get(listFormFields.item) ?? "";
    const revision = form.get(listFormFields.revision) ?? "";
    const shown = (current: SharedList, options: { error?: string; changed?: boolean }) =>
      listPage(current, navigation, { draft: { requestId: randomUUID(), typed: "" }, ...options, view: carried, bar });
    if (!removingChecked && ![...list.unchecked, ...list.checked].some(({ id }) => id === itemId)) {
      return wallHtml(missingItemPage(list.id, carried), 404);
    }
    if (revision !== list.revision) return wallHtml(shown(list, { changed: true }), 409);
    const paused = refusedWhilePaused({ wall: true, page: (error) => shown(list, { error }) });
    if (paused) return paused;
    const result = store.forPairedDisplay(display, (lists) => removingChecked ? lists.removeChecked(list.id, revision)
      : path === wallListItemRemovePath ? lists.remove(list.id, itemId, revision)
      : lists.move(list.id, itemId, revision, path === wallListItemMoveUpPath ? "up" : "down"));
    switch (result.status) {
      case "unpaired": return displayAccessRequired();
      case "missing": return wallHtml(missingListPage(carried), 404);
      case "item-missing": return wallHtml(missingItemPage(list.id, carried), 404);
      case "stale": return listReadAgain(display, list.id, (current) => wallHtml(shown(current, { changed: true }), 409), false, carried);
      case "moved": case "unmoved": case "removed": return redirect(wallListUrl(list.id, carried));
    }
  }

  /**
   * The archive confirmation of a chore definition and the post that confirms it. A chore the household does not have
   * is answered with status 404, and one already archived with status 409, and neither changes anything.
   */
  async function archiveChore(request: Request, url: URL, today: string) {
    const id = request.method === "GET"
      ? url.searchParams.get(choreArchiveField) ?? ""
      : new URLSearchParams(await request.text()).get(choreArchiveField) ?? "";
    const definition = store.chores.definitions(today).find((stored) => stored.id === id);
    if (!definition) return html(choreNotArchivablePage(), 404);
    if (definition.archivedOn !== undefined) return html(choreNotArchivablePage({ error: alreadyArchivedMessage(definition.title) }), 409);
    if (request.method === "GET") return html(choreArchivePage(definition));
    const paused = refusedWhilePaused({ page: (error) => choreArchivePage(definition, { error }) });
    if (paused) return paused;
    const archived = store.chores.archive(id, today);
    switch (archived.status) {
      case "missing": return html(choreNotArchivablePage(), 404);
      case "already-archived": return html(choreNotArchivablePage({ error: alreadyArchivedMessage(archived.title) }), 409);
      case "archived": return redirect(choresPaths.page);
    }
  }

  /**
   * The overdue occurrences, and the posts that skip one, skip all of one chore's, and undo a skip. A post is answered
   * in this order: writes are paused (503, with the page it came from), the occurrence or chore cannot be skipped or
   * unskipped (404, with that page as it stands and a message); otherwise it redirects to the page it came from, which
   * for an undo is history for the occurrence's month, narrowed as it was. A skip records the instant of the request.
   */
  async function skipChores(request: Request, url: URL, today: string, timezone: string) {
    const overduePage = (status: number, error?: string) => html(overdueChoresPage(store.chores.overdue(today), { error }), status);
    if (url.pathname === choresPaths.overdue) return request.method === "GET" ? overduePage(200) : html(adminPage("Not found", ""), 404);
    if (request.method !== "POST") return redirect(choresPaths.overdue);
    const form = new URLSearchParams(await request.text());
    const chore = form.get(choreSkipFields.chore) ?? "";
    const date = form.get(choreSkipFields.date) ?? "";
    if (url.pathname === choresPaths.unskip) {
      const narrowedTo = form.get(choreSkipFields.narrowedTo) || undefined;
      const month = isCalendarDate(date) ? date.slice(0, 7) : today.slice(0, 7);
      const historyPage = (error: string) => choreHistoryPage(
        store.chores.history(month, { definition: narrowedTo }, today), store.chores.definitions(today), { month, narrowedTo, today, timezone, error },
      );
      const paused = refusedWhilePaused({ page: historyPage });
      if (paused) return paused;
      if (store.chores.unskip(chore, date, today).status === "not-skipped") return html(historyPage(notSkippedMessage), 404);
      return redirect(choreHistoryAddress(month, narrowedTo));
    }
    const paused = refusedWhilePaused({ page: (error) => overdueChoresPage(store.chores.overdue(today), { error }) });
    if (paused) return paused;
    const instant = now();
    if (url.pathname === choresPaths.skipAll) {
      if (store.chores.skipAll(chore, today, instant).status === "missing") return html(choreNotArchivablePage(), 404);
      return redirect(choresPaths.overdue);
    }
    if (store.chores.skip(chore, date, today, instant).status === "not-overdue") return overduePage(404, notOverdueMessage);
    return redirect(choresPaths.overdue);
  }

  /**
   * Chore history for the month asked for, or the current one when none or no month is asked for, narrowed to the
   * chore asked for when one is.
   */
  function showChoreHistory(url: URL, today: string, timezone: string) {
    const month = calendarMonth(url.searchParams.get(choreSkipFields.month), today);
    const narrowedTo = url.searchParams.get(choreSkipFields.chore) || undefined;
    const occurrences = store.chores.history(month, { definition: narrowedTo }, today);
    return html(choreHistoryPage(occurrences, store.chores.definitions(today), { month, narrowedTo, today, timezone }));
  }

  /**
   * The chores page of administration, the post that adds a chore definition, the form that edits one, the
   * confirmation that archives one, the overdue occurrences with skipping, and chore history.
   * Every request needs the administrator session and is refused without one as the profiles pages are.
   */
  async function manageChoreDefinitions(request: Request, url: URL) {
    const household = store.household();
    if (!household || !activeSession(request)) return html(adminPage("Administrator access required", ""), 403);
    const today = calendarDateFormat(household.timezone).format(now());
    if (url.pathname === choresPaths.archive) return archiveChore(request, url, today);
    if (url.pathname === choresPaths.edit) return editChore(request, url, today);
    if (url.pathname === choresPaths.history) {
      return request.method === "GET" ? showChoreHistory(url, today, household.timezone) : html(adminPage("Not found", ""), 404);
    }
    if (([choresPaths.overdue, choresPaths.skip, choresPaths.skipAll, choresPaths.unskip] as string[]).includes(url.pathname)) {
      return skipChores(request, url, today, household.timezone);
    }
    if (request.method === "GET") return showChoreDefinitions(today);
    const form = new URLSearchParams(await request.text());
    const draft = choreDraftFrom(form);
    const paused = refusedWhilePaused({ page: (message) => choreDefinitionsPage(store.chores.definitions(today), today, { draft, error: { message }, profiles: store.profiles.list() }) });
    if (paused) return paused;
    const created = store.chores.create(draft, today);
    if (created.status === "refused") return showChoreDefinitions(today, { draft, error: { message: choreRefusalMessage(created.refusal), field: created.refusal } }, 400);
    return redirect(choresPaths.page);
  }

  /**
   * The confirmation that deletes an entire list, and its post. The answers come in the order: a revision that is not
   * the list's, writes paused, the administrator password, and the deletion, so that a password is checked and
   * counted only on a post that would delete. A refused post is answered with the confirmation, the password field
   * empty; one refused because the list changed shows the list as it is now.
   */
  async function deleteList(form: URLSearchParams | undefined, display: string, list: SharedList, carried: CarriedCalendarView) {
    if (!form) return wallHtml(deleteListPage(list, { view: carried }));
    const revision = form.get(listFormFields.revision) ?? "";
    const stale = (current: SharedList) => wallHtml(deleteListPage(current, { error: { message: staleListDeletionMessage }, view: carried }), 409);
    if (revision !== list.revision) return stale(list);
    // Nothing would be stored, so the password is neither checked nor counted.
    const paused = refusedWhilePaused({ wall: true, page: (message) => deleteListPage(list, { error: { message }, view: carried }) });
    if (paused) return paused;
    const authorized = await authorizeAtWallDisplay(display, form.get(listFormFields.password) ?? "");
    if (authorized !== "authorized") {
      const { status, headers } = wallPasswordRefusal(authorized);
      const refusal = authorized.reason === "refusal-period"
        ? { reason: authorized.reason, minutes: Math.ceil(authorized.remaining / 60_000) }
        : authorized;
      return wallHtml(deleteListPage(list, { error: { message: listDeletionRefusalMessage(refusal), field: listFormFields.password }, view: carried }), status, headers);
    }
    const result = store.forPairedDisplay(display, (lists) => lists.delete(list.id, revision));
    switch (result.status) {
      case "unpaired": return displayAccessRequired();
      case "missing": return wallHtml(missingListPage(carried), 404);
      // The list changed while the password was checked.
      case "stale": return listReadAgain(display, list.id, stale, false, carried);
      case "deleted": return redirect(carryingCalendarView(wallListsPath, carried));
    }
  }

  /**
   * One change to a paired wall display's profile filter, posted by a button of the filter bar, answered with the
   * calendar view it was pressed in, which the bar names as a form names its return view. A post that names no
   * change, or a profile the household does not have, or any post while the household has no profiles, stores
   * nothing and is answered the same way. Neither wall editing permission nor a password is asked for.
   */
  async function changeProfileFilter(request: Request, display: string, timezone: string) {
    const form = new URLSearchParams(await request.text());
    const today = calendarDateFormat(timezone).format(now());
    const shownView = returnViewIn({ month: form.get(wallFormFields.month), view: form.get(wallFormFields.view), date: form.get(wallFormFields.viewDate) }, today);
    const change = readProfileFilterChange(form);
    if (change) {
      const paused = refusedWhilePaused({ wall: true, page: (error) => adminPage("Profile filter unchanged", `${errorMessage(error)}
    <p><a href="${escapeHtml(calendarViewUrl(shownView))}">Return to calendar</a></p>`) });
      if (paused) return paused;
      if (store.changeWallProfileFilter(display, change).status === "unpaired") return redirect(wallPairingPath);
    }
    return redirect(calendarViewUrl(shownView));
  }

  /**
   * The answer to a paired wall display that asks for a calendar view, its snapshot, the add form, a saved event, a
   * change to its profile filter, the calendar-only switch or the layout editor at the wall.
   */
  async function answerPairedWall(
    request: Request, url: URL, display: string, timezone: string,
    { creatingEvent, changingFilter, refreshingSnapshot, savedEventHandler, switchingCalendarOnly, editingLayout }: {
      creatingEvent: boolean; changingFilter: boolean; refreshingSnapshot: boolean; switchingCalendarOnly: boolean; editingLayout: boolean;
      savedEventHandler?: (opened: SavedEventRequest, access: StoredWallEvent) => Response | Promise<Response>;
    },
  ) {
    if (creatingEvent) return overCalendar(display, timezone, await createWallEvent(request, url, display, timezone));
    if (changingFilter) return changeProfileFilter(request, display, timezone);
    if (switchingCalendarOnly) {
      // Anyone at a paired wall display may switch it, with no PIN and no session: it loses nothing, and one press
      // reverses it. The answer returns to the calendar address the switch was pressed on.
      const form = new URLSearchParams(await request.text());
      const switched = switchCalendarOnly(form, true);
      return switched ?? redirect(wallCalendarReturnAddress(form.get(wallFormFields.returnTo)));
    }
    if (savedEventHandler) return overCalendar(display, timezone, await openSavedWallEvent(request, url, display, timezone, savedEventHandler));
    if (editingLayout) return editLayoutAtWall(request, url, display, timezone);
    const refreshedAt = now();
    const today = calendarDateFormat(timezone).format(refreshedAt);
    const occurrenceDate = url.searchParams.get(occurrenceParameter);
    // The view this page's address names, which its navigation bar and widgets carry: at its date when the address
    // names one, and otherwise only its kind, the calendar's default view of today, so that the wall follows today.
    const read = readCalendarView(display, timezone, refreshedAt, requestedCalendarView(url.search, today), carriedCalendarView(url.search),
      refreshingSnapshot ? { event: url.searchParams.get("event"), occurrenceDate } : undefined);
    if (!read) return refreshingSnapshot ? new Response(null, { status: 403, headers }) : redirect(wallPairingPath);
    const { calendarView, period, view, appearance, idleSettings, widgetPage, regions, offersEditLayout } = read;
    const { calendar, layout } = view;
    if (refreshingSnapshot) {
      // A page about an entire series says so, and is told about the series: the occurrence it was reached from
      // may be gone. Every other page about a series is told about its occurrence.
      const heldRevision = url.searchParams.get("revision");
      const asked = view.event;
      const aboutSeries = asked?.status === "visible" && asked.event.recurrence !== undefined
        && namedOnce(url.searchParams.getAll(scopeParameter)) === changeScopes.series;
      const event = !aboutSeries ? asked && withOccurrence(asked, occurrenceDate)
        : reachesSeries(occurrenceDate, heldRevision !== asked.event.revision) ? asked
        : { status: "missing", canEdit: asked.canEdit } as const;
      const eventState: SnapshotEventState | undefined = event?.status === "visible"
        ? event.event.revision === heldRevision ? "current" : "changed"
        : event?.status;
      const { title, parameters, calendarHtml, calendarRevision } = calendarViewSnapshot(calendarView, period, today, calendar, view.meals);
      const reply: SnapshotReply = {
        version: 1, title, ...parameters, calendarHtml, refreshedAt, expiresAt: refreshedAt + snapshotLifetime, householdTimezone: timezone,
        canEdit: event?.status === "visible" || event?.status === "missing" ? event.canEdit : calendar.canEdit,
        revision: calendarPageRevision(calendarRevision, layout, regions, offersEditLayout), appearance, idleSettings, eventState,
        perimeterHtml: disconnectedRegions(layout, widgetTypes, widgetPage, log),
      };
      return Response.json(reply, { headers });
    }
    const token = url.searchParams.get("saved") ?? "";
    const receipt = eventReceipts.get(token);
    const matches = receipt?.display === display;
    if (matches) eventReceipts.delete(token);
    const shownReceipt = calendar.canEdit && matches && now() < receipt.expires ? {
      kind: receipt.kind,
      savedIsHidden: receipt.profiles !== undefined && !profilesShown(receipt.profiles, calendar.filter ?? showsEveryone),
    } : undefined;
    // The calendar-only switch and the meal overlay's control return to this address, without the receipt of a change
    // it may carry.
    const here = new URL(url);
    here.searchParams.delete("saved");
    return wallHtml(calendarViewPage(...drawnCalendarView(read, shownReceipt, here.pathname + here.search)));
  }

  /**
   * Reads a calendar view for a display, with the regions around it, as its page, its snapshot reply and the calendar
   * behind an event panel show it. `addressed` is the view as the page's address names it. The clock is read once for
   * the request: the view period, the date it marks as today and the revision of what it shows must not come from
   * either side of a household midnight. Undefined when the display is not paired any more.
   */
  function readCalendarView(
    display: string, timezone: string, refreshedAt: number, calendarView: CalendarViewAddress, addressed: CarriedCalendarView,
    asked?: { event: string | null; occurrenceDate: string | null },
  ) {
    const period = calendarViewPeriod(calendarView, timezone);
    const clockReading = { householdTimezone: timezone, now: refreshedAt };
    const view = store.readWallCalendar(display, period, asked?.event ?? null, asked?.occurrenceDate ?? null,
      (layout) => widgetPeriods(layout, widgetTypes, clockReading));
    const appearance = store.displays.appearance(display);
    const idleSettings = store.displays.idleSettings(display);
    if (!view || !appearance || !idleSettings) return undefined;
    const { calendar, layout, widgetCalendars } = view;
    // The regions are rendered for the snapshot reply as for the page, so that the two carry the same revision.
    const widgetPage: WidgetPage = {
      ...clockReading, canEdit: calendar.canEdit, returnTo: carriedCalendarUrl(addressed),
      calendarOf: (asked) => widgetCalendars.find(({ period: read }) => periodKey(read) === periodKey(asked))?.calendar,
    };
    const regions = wallRegions(layout, widgetTypes, widgetPage, log);
    // While a wall PIN is set, the navigation bar offers "Edit layout", and the page's revision says so.
    const offersEditLayout = store.wallPin.read() !== undefined;
    return { calendarView, addressed, period, clockReading, view, appearance, idleSettings, widgetPage, regions, offersEditLayout };
  }

  /** What a calendar view that was read is drawn from. Its controls return to `here`, the calendar's address. */
  function drawnCalendarView(
    { calendarView, addressed, period, clockReading, view, regions, offersEditLayout }: NonNullable<ReturnType<typeof readCalendarView>>,
    receipt: ShownReceipt | undefined, here: string,
  ): DrawnCalendarView {
    const { calendar, layout, meals } = view;
    const today = calendarDateFormat(clockReading.householdTimezone).format(clockReading.now);
    return [calendarView, period, today, calendar, clockReading, receipt, {
      layout, regions, offersEditLayout, meals, returnTo: here,
      navigation: navigationBar(navigationDestinations, calendarDestination.name, layout.navigation, {
        calendarOnly: layout.calendarOnly, returnTo: here,
      // The other destinations carry the view this page's address names, as its widgets do: the wall returns to it.
      }, { editLayout: offersEditLayout, view: addressed, canEdit: calendar.canEdit }),
    }];
  }

  /**
   * The answer to a request about an event, with the calendar view that its page leads back to drawn behind the event
   * panel, whatever that page says. Any other answer is sent as it is. A display whose pairing was revoked since the
   * page was made has nothing drawn, and learns of it from its next request.
   */
  async function overCalendar(display: string, timezone: string, response: Response) {
    if (!response.headers.get("content-type")?.startsWith("text/html")) return response;
    const page = withCalendarBehind(await response.text(), (view) => {
      const read = readCalendarView(display, timezone, now(), view, view);
      return read ? calendarBehindPanel(...drawnCalendarView(read, undefined, calendarViewUrl(view))) : "";
    });
    return new Response(page, { status: response.status, headers: response.headers });
  }

  /**
   * A page answered to a paired wall display, with its root element stating the display's appearance and its idle
   * settings, which are read as the page is sent. Any other answer, and an answer to a display that is no longer paired, is sent as it is.
   */
  async function inDisplayAppearance(display: string, response: Response) {
    const appearance = store.displays.appearance(display);
    const idleSettings = store.displays.idleSettings(display);
    if (!appearance || !idleSettings || !response.headers.get("content-type")?.startsWith("text/html")) return response;
    const page = statingAppearance(await response.text(), appearance, screensaverPlugin !== undefined);
    return new Response(statingIdleSettings(page, idleSettings, now()), { status: response.status, headers: response.headers });
  }

  /** The frame of a screensaver plugin, the same for every display, or the plugin's text, of a type that no browser runs. */
  function serveScreensaver(path: string) {
    if (path === wallScreensaverFramePath) return html(pluginFrame.page, 200, { "Content-Security-Policy": pluginFrame.policy });
    if (screensaverPlugin === undefined) return new Response(null, { status: 404, headers });
    return new Response(screensaverPlugin, { headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } });
  }

  const tooManyWaiting = { message: "Too many wall displays are waiting to pair. Try again in a few minutes." };

  /** The page of a wall display that is not paired: its code, that its code expired, or the connect page when it has none. */
  function pairingPage(display: string | undefined, error?: PageError) {
    const shown = display === undefined ? undefined : store.displays.unpairedCode(display);
    if (!shown) return connectDisplayPage(error);
    return shown.left > 0 ? waitingForDisplayApprovalPage(shown, error) : pairingCodeExpiredPage(error);
  }

  /** The cookie that a display with a new code already has, for its full time again: it may be long since it first asked. */
  function renewedDisplayCookie(request: Request) {
    return cookie(displayCookie, cookieValue(request, displayCookie) ?? "", displayCookieDuration);
  }

  async function handleWall(request: Request, url: URL, address: string | null) {
    const path = url.pathname;
    if (request.method === "GET" && path === wallScriptPath) {
      return new Response(wallScript, { headers: { ...headers, "Content-Type": "text/javascript; charset=utf-8" } });
    }
    if (request.method === "GET" && path === wallFallingWorkerPath) {
      if (url.searchParams.get("version") !== fallingWorkerVersion) return new Response(null, { status: 404, headers });
      return new Response(fallingWorkerScript, { headers: { ...headers, "Content-Type": "text/javascript; charset=utf-8", "Content-Security-Policy": "default-src 'none'" } });
    }
    if (request.method === "GET" && path === wallSnapshotWorkerPath) {
      return new Response(snapshotWorker, {
        headers: {
          ...headers,
          "Content-Type": "text/javascript; charset=utf-8",
          "Content-Security-Policy": "default-src 'none'; connect-src 'self'",
          "Service-Worker-Allowed": "/",
        },
      });
    }
    const household = store.household();
    const display = credentialHash(request, displayCookie);
    const paired = display !== undefined && store.displays.paired(display);
    if (request.method === "GET" && path === wallPairingStatusPath) {
      const status = paired ? 200 : display && store.displays.pendingCode(display) ? 204 : 410;
      return new Response(null, { status, headers });
    }
    const openingCalendar = request.method === "GET" && path === wallCalendarPath;
    const refreshingSnapshot = request.method === "GET" && path === wallSnapshotPath;
    const readingOrSubmitting = request.method === "GET" || request.method === "POST";
    const savedEventHandler = request.method === "GET" && path === wallEventDetailsPath ? showWallEvent
      : readingOrSubmitting && path === wallEventEditPath ? editWallEvent
      : readingOrSubmitting && path === wallEventDeletePath ? deleteWallEvent
      : undefined;
    const creatingEvent = (request.method === "GET" && path === newWallEventPath)
      || (request.method === "POST" && path === wallEventsPath);
    const changingFilter = request.method === "POST" && path === wallProfileFilterPath;
    const switchingCalendarOnly = request.method === "POST" && path === wallCalendarOnlyPath;
    const editingLayout = readingOrSubmitting && path === wallLayoutEditorPath;
    const servingScreensaver = request.method === "GET" && (path === wallScreensaverFramePath || path === wallScreensaverPluginPath);
    const listRoute = listRouteOf(request, path);
    const aboutLists = listRoute !== undefined;
    const aboutMeals = (request.method === "GET" && (path === wallMealsPath || path === wallMealSlotPath || path === wallMealPlanReplyPath))
      || (request.method === "POST" && (path === wallMealSlotPath || path === wallMealOverlayPath));
    const aboutChores = (request.method === "GET" && path === wallChoresPath) || (request.method === "POST" && path === wallChoreCompletionPath);
    if (openingCalendar || refreshingSnapshot || creatingEvent || savedEventHandler || changingFilter || aboutLists || aboutMeals || aboutChores
      || switchingCalendarOnly || editingLayout || servingScreensaver) {
      if (!household || !paired) {
        // A change the wall display's script sent, or its request for the current event, is told so in the reply it reads.
        if (savedEventHandler && (asksForCurrentEvent(request, url)
          || (request.method === "POST" && sendsChangeFromScript(request, new URLSearchParams(await request.text()))))) {
          return changeReply({ outcome: "not-permitted" });
        }
        if (listSentByScript(request, listRoute) || (path === wallMealSlotPath && request.headers.get("accept") === "application/json")) {
          return changeReply({ outcome: "not-permitted" });
        }
        // The snapshot reply, the lists reply, the meal plan reply and a screensaver plugin are read by the wall display's
        // script, which a redirect would not tell, and the plugin's frame is no page of its own.
        if (household && display && !store.displays.pendingCode(display) && request.method === "GET" && !refreshingSnapshot && !servingScreensaver
          && listRoute !== "reply" && path !== wallMealPlanReplyPath) return redirect(wallPairingPath);
        return displayAccessRequired();
      }
      if (servingScreensaver) return serveScreensaver(path);
      if (aboutLists) return inDisplayAppearance(display, await manageLists(request, url, display));
      // The meal plan reply is JSON, which is sent as it is.
      if (aboutMeals) return inDisplayAppearance(display, await manageMeals(request, url, display, household.timezone));
      if (aboutChores) return inDisplayAppearance(display, await manageChores(request, url, display, household.timezone));
      return inDisplayAppearance(display, await answerPairedWall(request, url, display, household.timezone, {
        creatingEvent, changingFilter, refreshingSnapshot, savedEventHandler, switchingCalendarOnly, editingLayout,
      }));
    }
    if (!household) {
      return html(adminPage("Administrator setup required", "<p>Set up the household administrator before connecting a wall display.</p>"), 409);
    }
    if (request.method === "GET" && path === wallPairingPath) {
      if (paired) return redirect(wallCalendarPath);
      return wallHtml(pairingPage(display));
    }
    if (request.method === "POST" && path === wallNewPairingCodePath) {
      // Approved just before, or with nothing to replace: the start of pairing shows what is so now.
      if (paired || !display || !store.displays.unpairedCode(display)) return redirect(wallPairingPath);
      const paused = refusedWhilePaused({ wall: true, page: (message) => pairingPage(display, { message }) });
      if (paused) return paused;
      if (store.displays.replaceCode(display, address) === "refused") return wallHtml(pairingPage(display, tooManyWaiting), 429);
      return redirect(wallPairingPath, renewedDisplayCookie(request));
    }
    if (request.method === "POST" && path === wallConnectPath) {
      const form = new URLSearchParams(await request.text());
      if (!matchesServerAddress(form.get(wallFormFields.serverUrl) ?? "", origin)) {
        return wallHtml(connectDisplayPage({ message: "Enter the HTTPS address of the OpenSkyframe server you opened in this browser.", field: wallFormFields.serverUrl }), 400);
      }
      if (paired || (display && store.displays.pendingCode(display))) return redirect(wallPairingPath);
      const paused = refusedWhilePaused({ wall: true, page: (message) => connectDisplayPage({ message }) });
      if (paused) return paused;
      // A display whose code expired gets the new one on the credential it has, as by Show a new code, so that the two
      // pressed at once leave it with one.
      const replaced = display ? store.displays.replaceCode(display, address) : "nothing";
      if (replaced === "replaced") return redirect(wallPairingPath, renewedDisplayCookie(request));
      const token = randomBytes(32).toString("base64url");
      if (replaced === "refused" || !store.displays.request(digest(token).toString("hex"), address)) {
        return wallHtml(connectDisplayPage(tooManyWaiting, origin), 429);
      }
      return redirect(wallPairingPath, cookie(displayCookie, token, displayCookieDuration));
    }
    return html(adminPage("Page unavailable", ""), 404);
  }

  async function manageDisplay(request: Request, path: string) {
    const household = store.household();
    if (!household || !activeSession(request)) return html(adminPage("Administrator access required", ""), 403);
    const form = new URLSearchParams(await request.text());
    const paused = refusedWhilePaused({ administration: household });
    if (paused) return paused;
    if (path === "/admin/displays") {
      const chosen = form.get(approvalFields.chosen);
      if (chosen !== null) {
        const namesOne = form.getAll(approvalFields.chosen).length === 1 && !form.has(approvalFields.typed);
        const approved = namesOne ? store.displays.approve(chosen) : undefined;
        if (approved === undefined) {
          return administrationPage(household, {
            error: { message: "This request approved nothing. That wall display may already be approved, or its code expired or was replaced by a new one." },
          }, 400);
        }
        return redirect(`/admin?${approvedParameter}=${approved}`);
      }
      const approved = store.displays.approve(form.get(approvalFields.typed) ?? "");
      if (approved === undefined) {
        return administrationPage(household, { error: { message: "That pairing code is invalid, expired, or already used.", field: "code" } }, 400);
      }
      return redirect(`/admin?${approvedParameter}=${approved}`);
    }
    const id = Number(form.get("displayId"));
    if (!Number.isSafeInteger(id) || id < 1) return html(adminPage("Invalid wall display", `
      <p class="actions"><a href="/admin">Return to administration</a></p>`), 400);
    if (path === displayAppearancePath) {
      const theme = form.get(appearanceFields.theme);
      const effects = form.get(appearanceFields.effects);
      if (!isAppearanceTheme(theme) || !isAppearanceEffects(effects)) {
        return administrationPage(household, {
          error: {
            message: "Choose the light or dark theme and full or reduced effects.",
            field: { display: id, field: isAppearanceTheme(theme) ? "effects" : "theme" },
          },
        }, 400);
      }
      if (!store.displays.setAppearance(id, { theme, effects })) {
        return administrationPage(household, { error: { message: "That wall display is not paired. Nothing was saved." } }, 404);
      }
      return redirect(`/admin?${appearanceSavedParameter}=${id}`);
    }
    if (path === displayIdlePath) return saveIdleSettings(household, id, form);
    store.displays.revoke(id);
    return redirect("/admin");
  }

  /** Stores a wall display's idle settings as the administrator posted them, or shows them again with what is wrong. */
  function saveIdleSettings(household: { timezone: string }, id: number, form: URLSearchParams) {
    const notPaired = () => administrationPage(household, { error: { message: "That wall display is not paired. Nothing was saved." } }, 404);
    // Its form is not on the page, and so an error about a field of it would be about nothing.
    if (!store.displays.list().some((display) => display.id === id)) return notPaired();
    const [whenIdle, screensaverAfter, darkAfter, nightFrom, nightTo] = [
      idleFields.whenIdle, idleFields.screensaverAfter, idleFields.darkAfter, idleFields.nightFrom, idleFields.nightTo,
    ].map((field) => form.get(field) ?? "");
    const refused = (field: keyof typeof idleFields, message: string) => administrationPage(household, {
      error: { message, field: { display: id, field } }, refusedIdleSettings: { display: id, whenIdle, screensaverAfter, darkAfter, nightFrom, nightTo },
    }, 400);
    const { min, max } = idleMinutes;
    // Digits alone: Number would take "1e2" and "0x10" too, which no one means as minutes.
    const minutesIn = (typed: string) => /^\d{1,4}$/.test(typed) ? Number(typed) : undefined;
    const [screensaverAfterMinutes, darkAfterMinutes] = [minutesIn(screensaverAfter), minutesIn(darkAfter)];
    if (!isIdleChoice(whenIdle)) return refused("whenIdle", "Choose what the wall display does when idle.");
    if (!isIdleTime(screensaverAfterMinutes)) return refused("screensaverAfter", `Enter the minutes until the screensaver as a whole number from ${min} to ${max}.`);
    if (!isIdleTime(darkAfterMinutes)) return refused("darkAfter", `Enter the minutes until dark as a whole number from ${min} to ${max}.`);
    const settings: IdleSettings = { whenIdle, screensaverAfterMinutes, darkAfterMinutes };
    if (!goesDarkInOrder(settings)) return refused("darkAfter", "The display must go dark later than its screensaver starts.");
    if (nightFrom !== "" || nightTo !== "") {
      const orNone = ", or leave both empty for no night hours.";
      if (!isNightTime(nightFrom)) return refused("nightFrom", "Enter the time the night starts" + orNone);
      if (!isNightTime(nightTo)) return refused("nightTo", "Enter the time the night ends" + orNone);
      if (nightFrom === nightTo) return refused("nightTo", "The night must end at another time than it starts.");
      settings.nightHours = { from: nightFrom, to: nightTo, timezone: household.timezone };
    }
    if (!store.displays.setIdleSettings(id, settings)) return notPaired();
    return redirect(`/admin?${idleSavedParameter}=${id}`);
  }

  /** The profiles page with the household's profiles as they are now, read once. */
  function profilesPageNow(options: { draft?: ProfileDraft; error?: string } = {}) {
    const profiles = store.profiles.list();
    return profilesPage(profiles, { offered: firstUnusedPaletteKey(profiles), ...options });
  }

  function showProfiles(options: { draft?: ProfileDraft; error?: string } = {}, status = 200) {
    return html(profilesPageNow(options), status);
  }

  /**
   * The profiles page, the edit form of one profile, the deletion confirmation, and the posts that add, change, move
   * and delete a profile. Every request needs the administrator session and is refused without one as calendar
   * settings are. A request about a profile the household does not have is answered as missing.
   */
  async function manageProfiles(request: Request, url: URL) {
    const household = store.household();
    if (!household || !activeSession(request)) return html(adminPage("Administrator access required", ""), 403);
    const missing = () => html(missingProfilePage(), 404);
    if (request.method === "GET") {
      if (url.pathname === profilesPaths.page) return showProfiles();
      const id = url.searchParams.get("profile") ?? "";
      if (url.pathname === profilesPaths.edit) {
        const profile = store.profiles.find(id);
        return profile ? html(profileEditPage(profile)) : missing();
      }
      if (url.pathname === profilesPaths.delete) {
        const deletion = store.readProfileDeletion(id);
        return deletion ? html(profileDeletionPage(deletion)) : missing();
      }
      return html(adminPage("Page unavailable", ""), 404);
    }
    const form = new URLSearchParams(await request.text());
    const draft = { name: form.get("name") ?? "", colour: form.get("colour") ?? "" };
    if (url.pathname === profilesPaths.page) {
      const paused = refusedWhilePaused({ page: (error) => profilesPageNow({ draft, error }) });
      if (paused) return paused;
      const added = store.profiles.add(draft.name, draft.colour);
      if (added.status === "refused") return showProfiles({ draft, error: profileRefusalMessage(added.refusal) }, 400);
      return redirect(profilesPaths.page);
    }
    const id = form.get("profile") ?? "";
    if (url.pathname === profilesPaths.move) {
      const direction = form.get("direction");
      if (!isProfileMove(direction)) return html(adminPage("Invalid move", `<p>Move a profile earlier or later.</p>
        <p class="actions"><a href="${profilesPaths.page}">Return to household profiles</a></p>`), 400);
      if (!store.profiles.find(id)) return missing();
      const paused = refusedWhilePaused({ page: (error) => profilesPageNow({ error }) });
      if (paused) return paused;
      return store.profiles.move(id, direction).status === "missing" ? missing() : redirect(profilesPaths.page);
    }
    if (url.pathname === profilesPaths.delete) {
      const shown = store.readProfileDeletion(id);
      if (!shown) return missing();
      const paused = refusedWhilePaused({ page: (error) => profileDeletionPage(shown, { error }) });
      if (paused) return paused;
      // The checks are asked again in the transaction that deletes: a reason that arose since the confirmation was
      // shown refuses the deletion too.
      const deleted = store.deleteProfile(id);
      if (deleted.status === "missing") return missing();
      if (deleted.status === "refused") {
        const refused = store.readProfileDeletion(id) ?? shown;
        return html(profileDeletionPage({ ...refused, refusals: deleted.refusals }, { error: `${deleted.profile.name} was not deleted.` }), 409);
      }
      return redirect(profilesPaths.page);
    }
    const profile = store.profiles.find(id);
    if (!profile) return missing();
    const paused = refusedWhilePaused({ page: (error) => profileEditPage(profile, { draft, error }) });
    if (paused) return paused;
    const changed = store.profiles.change(id, draft.name, draft.colour);
    if (changed.status === "missing") return missing();
    if (changed.status === "refused") return html(profileEditPage(profile, { draft, error: profileRefusalMessage(changed.refusal) }), 400);
    return redirect(profilesPaths.page);
  }

  async function updateCalendarSettings(request: Request) {
    const form = new URLSearchParams(await request.text());
    const household = store.household();
    if (!household || !activeSession(request)) return html(adminPage("Administrator access required", ""), 403);
    const visibility = form.get("visibility");
    const wallEditing = form.get("wallEditing");
    if (!isCalendarVisibility(visibility) || (wallEditing !== null && wallEditing !== "on")) {
      return administrationPage(household, { error: { message: "Choose a valid calendar visibility and wall editing setting.", field: "visibility" } }, 400);
    }
    const paused = refusedWhilePaused({ administration: household });
    if (paused) return paused;
    store.nativeCalendar.saveSettings({ visibility, wallEditing: wallEditing === "on" });
    return redirect("/admin?calendar=saved");
  }

  /**
   * Turns calendar-only mode on or off as the switch posted asks, at a wall display or in administration. A post that
   * asks for neither is refused, and so is any while writes are paused; nothing is stored then, and the refusal is
   * given. Otherwise nothing is given, and the caller answers.
   */
  function switchCalendarOnly(form: URLSearchParams, wall: boolean) {
    const asked = form.getAll(wallFormFields.calendarOnly);
    const page = (error: string) => adminPage("Calendar-only mode not changed", `${errorMessage(error)}
      <p class="actions"><a href="${wall ? wallCalendarPath : "/admin"}">${wall ? "Return to calendar" : "Return to administration"}</a></p>`);
    if (asked.length !== 1 || (asked[0] !== "on" && asked[0] !== "off")) {
      return (wall ? wallHtml : html)(page("Choose whether to hide the widgets or show them. Nothing was changed."), 400);
    }
    const paused = refusedWhilePaused({ wall, page });
    if (paused) return paused;
    store.switchCalendarOnly(asked[0] === "on");
    return undefined;
  }

  /** The calendar-only switch in administration, which needs the administrator session, and returns to administration. */
  async function switchCalendarOnlyInAdministration(request: Request) {
    const household = store.household();
    if (!household || !activeSession(request)) return html(adminPage("Administrator access required", ""), 403);
    return switchCalendarOnly(new URLSearchParams(await request.text()), false) ?? redirect("/admin");
  }

  /**
   * The layout editor: opened with the stored layout, and answered with the new draft for every post but Save, which
   * stores a draft that fits and was held at the stored revision. Every request needs the administrator session.
   */
  async function editLayout(request: Request, url: URL) {
    const household = store.household();
    if (!household || !activeSession(request)) return html(adminPage("Administrator access required", ""), 403);
    // The editor's page runs its own script, from its address, which adds the drag handles.
    const editorPolicy = headers["Content-Security-Policy"] + "; script-src 'self'";
    const editorHtml = (body: string, status = 200) => html(body, status, { "Content-Security-Policy": editorPolicy });
    if (request.method === "GET") {
      const stored = store.wallLayout.read();
      const shown = url.searchParams.get("layout");
      const notice: EditorNotice | undefined = shown === "saved" || shown === "unchanged" ? shown : undefined;
      return editorHtml(layoutEditorPage(stored, stored.revision, widgetTypes, { notice }));
    }
    const stored = store.wallLayout.read();
    const posted = readPostedDraft(new URLSearchParams(await request.text()), widgetTypes, stored);
    if (posted.status === "refused") return html(refusedDraftPage(posted.sentence), 400);
    const { layout, revision, step, adding } = posted;
    if (step.kind !== "save") {
      const next = applyStep(layout, step, adding, widgetTypes);
      return editorHtml(layoutEditorPage(next.layout, revision, widgetTypes, { error: next.error ? { message: next.error } : undefined }), next.error ? 400 : 200);
    }
    const paused = refusedWhilePaused({ page: (message) => layoutEditorPage(layout, revision, widgetTypes, { error: { message } }) });
    if (paused) {
      paused.headers.set("Content-Security-Policy", editorPolicy);
      return paused;
    }
    const saved = store.saveWallLayout(layout, revision, widgetTypes);
    switch (saved.outcome) {
      case "saved": case "unchanged": return redirect(`${wallLayoutPaths.editor}?layout=${saved.outcome}`);
      case "stale": return editorHtml(layoutEditorPage(layout, saved.stored.revision, widgetTypes, { notice: "stale" }), 409);
      case "refused": return editorHtml(layoutEditorPage(layout, revision, widgetTypes), 400);
    }
  }

  /**
   * The layout editor at a paired wall display, the caller having found it paired. While no wall PIN is set, every
   * request is answered with the page that says the layout is changed in household administration, and nothing is
   * stored. With one set, the editor works as it does in administration, and Save stores the draft only with the
   * wall PIN, which authorizes that one save and creates no session: a correct PIN is answered with the calendar, and
   * any refusal with the editor holding the draft and an empty PIN field. A Save that would store nothing (a draft
   * that does not fit, one equal to the stored layout, one held at a revision no longer stored) is answered as in
   * administration, before any PIN is checked or counted. The PIN is never written into a page.
   */
  async function editLayoutAtWall(request: Request, url: URL, display: string, timezone: string) {
    const pin = store.wallPin.read();
    if (!pin) return wallHtml(wallLayoutWithoutPinPage(), request.method === "GET" ? 200 : 403);
    const month = calendarDateFormat(timezone).format(now()).slice(0, 7);
    const stored = store.wallLayout.read();
    const editor = (layout: LayoutArrangement, revision: string, options: { notice?: EditorNotice; error?: PageError<typeof wallPinField>; saveUnanswered?: boolean } = {}) =>
      layoutEditorPage(layout, revision, widgetTypes, {
        notice: options.notice, error: options.error, wall: { month, draftChanged: !sameArrangement(stored, layout, widgetTypes), saveUnanswered: options.saveUnanswered },
      });
    if (request.method === "GET") {
      const notice: EditorNotice | undefined = url.searchParams.get("layout") === "unchanged" ? "unchanged" : undefined;
      return wallHtml(editor(stored, stored.revision, { notice }));
    }
    const form = new URLSearchParams(await request.text());
    // The PIN is read once, and taken out of the draft, which has no such field.
    const typed = form.getAll(wallPinField);
    form.delete(wallPinField);
    const posted = typed.length > 1
      ? { status: "refused", sentence: `The draft holds the field “${wallPinField}” more than once.` } as const
      : readPostedDraft(form, widgetTypes, stored);
    if (posted.status === "refused") return wallHtml(refusedDraftPage(posted.sentence, wallLayoutEditorPath), 400);
    const { layout, revision, step, adding, saveUnanswered } = posted;
    if (step.kind !== "save") {
      const next = applyStep(layout, step, adding, widgetTypes);
      return wallHtml(editor(next.layout, revision, { error: next.error ? { message: next.error } : undefined, saveUnanswered }), next.error ? 400 : 200);
    }
    const paused = refusedWhilePaused({ wall: true, page: (message) => editor(layout, revision, { error: { message }, saveUnanswered }) });
    if (paused) return paused;
    /** The answer to a Save that stores nothing whatever its PIN: the draft is unchanged, stale or does not fit. */
    const answer = (saved: Exclude<LayoutSave, { outcome: "saved" }>) => {
      if (saved.outcome === "unchanged") return redirect(`${wallLayoutEditorPath}?layout=unchanged`);
      if (saved.outcome === "stale") {
        return wallHtml(layoutEditorPage(layout, saved.stored.revision, widgetTypes, {
          notice: saveUnanswered ? "stale after an unanswered save" : "stale", wall: { month, draftChanged: !sameArrangement(saved.stored, layout, widgetTypes) },
        }), 409);
      }
      return wallHtml(editor(layout, revision, { saveUnanswered }), 400);
    };
    const foreseen = store.wallLayout.saveOutcome(layout, revision, widgetTypes);
    if (foreseen.outcome !== "saved") return answer(foreseen);
    const authorized = await authorizeWallPin(display, typed[0] ?? "", pin);
    if (authorized !== "authorized") {
      return wallHtml(editor(layout, revision, { error: { message: authorized.refusal, field: wallPinField }, saveUnanswered }), authorized.status, authorized.headers);
    }
    const saved = store.saveWallLayoutAtWall(display, pin, layout, revision, widgetTypes);
    switch (saved.outcome) {
      case "saved": return redirect(wallCalendarPath);
      case "unpaired": return redirect(wallPairingPath);
      case "pin-changed": return store.wallPin.read()
        ? wallHtml(editor(layout, revision, { error: { message: wallPinRefusals.changed.message, field: wallPinField }, saveUnanswered }), wallPinRefusals.changed.status)
        : wallHtml(wallLayoutWithoutPinPage(), 403);
      default: return answer(saved);
    }
  }

  /**
   * Sets or changes the wall PIN, or removes it, in household administration. Each needs the administrator session.
   * A PIN that is not 4 to 8 digits is refused, and nothing changes. A PIN is stored only as its hash, made as the
   * administrator password's is, and is never written into a page or an address.
   */
  async function manageWallPin(request: Request, path: string) {
    const household = store.household();
    if (!household || !activeSession(request)) return html(adminPage("Administrator access required", ""), 403);
    const form = new URLSearchParams(await request.text());
    const paused = refusedWhilePaused({ administration: household });
    if (paused) return paused;
    if (path === wallPinPaths.remove) {
      store.wallPin.remove();
      return redirect("/admin?wallPin=removed");
    }
    const pins = form.getAll(wallPinField);
    if (pins.length !== 1 || !isWallPinShape(pins[0])) {
      return administrationPage(household, { error: { message: wallPinRefusal, field: wallPinField } }, 400);
    }
    if (!passwordTurn.takeIfFree()) {
      return administrationPage(household, { error: { message: "Another request is in progress. The wall PIN was not changed. Try again.", field: wallPinField } }, 429);
    }
    try {
      const salt = randomBytes(16);
      const hash = await slowHash(pins[0], salt, passwordCost);
      store.wallPin.set({ hash: hash.toString("hex"), salt: salt.toString("hex") });
    } finally {
      passwordTurn.pass();
    }
    return redirect("/admin?wallPin=set");
  }

  /**
   * The About page, served only to a paired wall display and to a signed-in administrator; every other request is
   * refused, from the private LAN or through the hosted preview's tunnel alike (as ruled on 2026-12-25). A
   * paired wall display is sent it as a wall page, in its appearance; an administrator, as a page of administration.
   */
  async function about(request: Request, url: URL) {
    const household = store.household();
    if (!household) return redirect("/setup");
    const display = credentialHash(request, displayCookie);
    if (display !== undefined && store.displays.paired(display)) {
      return inDisplayAppearance(display, wallHtml(aboutPage({ version, buildIdentity, notices, wall: { view: carriedCalendarView(url.search) } })));
    }
    if (activeSession(request)) return html(aboutPage({ version, buildIdentity, notices }));
    // A wall display that is not paired is answered as its other wall pages are.
    if (display !== undefined) return store.displays.pendingCode(display) ? displayAccessRequired() : redirect(wallPairingPath);
    return redirect("/sign-in");
  }

  /**
   * Answers the health request, which needs no session and is answered before the household is claimed. The reply
   * holds no household data, no path and no count, and it does not say why the database could not be read.
   */
  function health() {
    const reply: HealthReply = { status: "failing", version, buildIdentity, writes: "accepted", backups: "not-set-up" };
    try {
      reply.writes = store.writesPaused() ? "paused" : "accepted";
      reply.backups = !store.backups.publicKey() ? "not-set-up" : store.backups.latestRun()?.outcome === "failed" ? "failing" : "working";
      reply.schemaVersion = store.checkedSchemaVersion();
      reply.status = "working";
    } catch {
      // The reply says failing.
    }
    return Response.json(reply, { status: healthReplyStatus[reply.status], headers });
  }

  return {
    get setupCode() { return setupCode; },
    /**
     * Answers a request. `address` is the one its connection comes from, by which waiting wall displays are counted. No
     * forwarded-address header is read (ADR-0019). A connection that tells none is null, and gets no pairing code. Only a
     * test, which has no connection, leaves it out: its requests count as from one address.
     */
    handle: extendingSession(async (request, address) => {
      const url = new URL(request.url);
      if (url.origin !== origin || (request.method === "POST" && request.headers.get("origin") !== origin)) {
        return html(adminPage("Request denied", ""), 403);
      }
      if (request.method === "POST" && url.pathname !== "/sign-out"
        && request.headers.get("content-type")?.split(";")[0].trim() !== "application/x-www-form-urlencoded") {
        return html(adminPage("Form unavailable", "<p>Submit the form from OpenSkyframe.</p>"), 415);
      }
      if (request.method === "GET" && url.pathname === healthPath) return health();
      if (request.method === "GET" && url.pathname === stylesheetPath) return serveStylesheet(request);
      if (request.method === "GET" && url.pathname === aboutPath) return about(request, url);
      if (url.pathname === wallRootPath || url.pathname.startsWith(wallRootPath + "/")) return handleWall(request, url, address);
      if (request.method === "POST" && url.pathname === passwordChangePath) return changeAdministratorPassword(request);
      if (request.method === "POST" && url.pathname === "/admin/calendar") return updateCalendarSettings(request);
      if ((request.method === "GET" || request.method === "POST") && url.pathname === wallLayoutPaths.editor) return editLayout(request, url);
      if (request.method === "POST" && url.pathname === wallLayoutPaths.calendarOnly) return switchCalendarOnlyInAdministration(request);
      if (request.method === "POST" && (url.pathname === wallPinPaths.set || url.pathname === wallPinPaths.remove)) return manageWallPin(request, url.pathname);
      if (request.method === "GET" && url.pathname === wallLayoutPaths.editorScript) {
        return new Response(layoutEditorScript, { headers: { ...headers, "Content-Type": "text/javascript; charset=utf-8" } });
      }
      if ((request.method === "GET" || request.method === "POST") && (Object.values(choresPaths) as string[]).includes(url.pathname)) {
        return manageChoreDefinitions(request, url);
      }
      if ((request.method === "GET" || request.method === "POST") && (Object.values(profilesPaths) as string[]).includes(url.pathname)) {
        return manageProfiles(request, url);
      }
      if (request.method === "POST" && (url.pathname === "/admin/displays" || url.pathname === "/admin/displays/revoke" || url.pathname === displayAppearancePath || url.pathname === displayIdlePath)) {
        return manageDisplay(request, url.pathname);
      }
      if (request.method === "POST" && (Object.values(backupPaths) as string[]).includes(url.pathname)) {
        return manageBackups(request, url.pathname);
      }
      if (request.method === "POST" && url.pathname === restoredPaths.dismiss) return dismissRestored(request);
      if (request.method === "GET" && url.pathname === "/") {
        if (!store.household()) return redirect("/setup");
        if (activeSession(request)) return redirect("/admin");
        const display = credentialHash(request, displayCookie);
        if (!display) return redirect("/sign-in");
        return redirect(store.displays.paired(display) ? wallCalendarPath : wallPairingPath);
      }
      if (request.method === "GET" && url.pathname === "/setup") {
        return store.household() ? redirect("/sign-in") : html(setupPage());
      }
      if (request.method === "POST" && url.pathname === "/setup") return claim(request);
      if (request.method === "GET" && url.pathname === "/sign-in") {
        return store.household() ? html(signInPage()) : redirect("/setup");
      }
      if (request.method === "POST" && url.pathname === "/sign-in") return signIn(request);
      if (request.method === "GET" && (url.pathname === diagnosticsPaths.page || url.pathname === diagnosticsPaths.report)) {
        if (!store.household()) return redirect("/setup");
        if (!activeSession(request)) return redirect("/sign-in");
        const diagnostics = readDiagnostics({
          directory, migrations, version, backupDestination: configuredDestination, buildIdentity, runningFor: now() - startedAt, sections: diagnosticsSections,
        });
        if (url.pathname === diagnosticsPaths.page) return html(diagnosticsPage(diagnostics));
        return new Response(diagnosticsReport(diagnostics), {
          headers: {
            ...headers, "Content-Type": "text/plain; charset=utf-8",
            "Content-Disposition": 'attachment; filename="openskyframe-diagnostics.txt"',
          },
        });
      }
      if (request.method === "GET" && url.pathname === "/admin") {
        const household = store.household();
        if (!household) return redirect("/setup");
        // Every successful sign-in leads here, so this is where a browser first presents the token it was given.
        presentedRecognizedBrowser(request);
        const backupNotice = readBackupNotice(url.searchParams);
        return activeSession(request)
          ? administrationPage(household, {
            approved: Number(url.searchParams.get(approvedParameter)) || undefined,
            calendarSaved: url.searchParams.get("calendar") === "saved",
            appearanceSaved: Number(url.searchParams.get(appearanceSavedParameter)) || undefined,
            idleSaved: Number(url.searchParams.get(idleSavedParameter)) || undefined,
            passwordChanged: url.searchParams.get(passwordChangedNotice.parameter) === passwordChangedNotice.value,
            backupNotice,
            wallPinNotice: wallPinNoticeOf(url.searchParams.get("wallPin")),
          })
          : redirect("/sign-in");
      }
      if (request.method === "POST" && url.pathname === "/sign-out") {
        const id = credentialHash(request, sessionCookie);
        if (id) {
          sessions.delete(id);
          shownRecoveryKeys.delete(id);
        }
        return redirect("/sign-in", cookie(sessionCookie, "", 0));
      }
      return html(adminPage("Page unavailable", ""), 404);
    }),
    close() {
      closed = true;
      scheduler?.stop();
      // The setup code is used by this server or by none: the next start issues another.
      if (setupCode) deleteSetupCode(directory);
      store.close();
      releaseDataDirectory();
      log({ step: "stop", outcome: "stopped" });
    },
  };
}

import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { adminPage, errorMessage, householdPage, setupPage, signInPage } from "./admin-view.ts";
import { applicationVersion } from "./application-version.ts";
import { calendarDateFormat, calendarMonth } from "./calendar-date.ts";
import { snapshotLifetime } from "./browser/calendar-snapshot.ts";
import { changeReplyStatus, type ChangeReply } from "./browser/change-reply.ts";
import type { SnapshotEventState, SnapshotReply } from "./browser/snapshot-reply.ts";
import {
  changeScopes, newWallEventPath, occurrenceParameter, scopeParameter, wallCalendarPath, wallCalendarUrl, wallConnectPath,
  wallEventDeletePath, wallEventDetailsPath, wallEventEditPath, wallEventsPath, wallPairingPath, wallPairingStatusPath, wallRootPath,
  wallCalendarOnlyPath, wallCalendarReturnAddress, wallLayoutEditorPath, wallScriptPath, wallSnapshotPath, wallSnapshotWorkerPath,
  listParameter, wallListItemsPath, wallListPath, wallListsPath, wallListUrl,
  wallListItemCheckPath, wallListItemUncheckPath, wallListRenamePath, wallListItemEditPath, itemParameter, wallListItemMoveUpPath,
  wallListItemMoveDownPath, wallListItemRemovePath, wallListRemoveCheckedPath, wallListDeletePath, wallListsReplyPath, contentParameter,
  mealDateParameter, mealSlotParameter, wallMealPlanUrl, wallMealSlotPath, wallMealsPath, weekParameter,
  wallChoreCompletionPath, wallChoresPath,
} from "./browser/wall-addresses.ts";
import type { ListsReply } from "./browser/lists-reply.ts";
import { choreFormFields, listFormFields, mealFormFields, seriesFormFields, wallFormFields, wallHooks } from "./browser/wall-markup.ts";
import {
  currentEventPanel, currentOccurrencePanel, deletionPanel, editEventPage, editOccurrencePage, editSeriesPage, isEventRequestId, newEventPage,
  occurrenceFields, readEventFields, readRepeatingEventFields, savedEventFields, seriesDeletionPage, seriesReviewPage, staleDeletionMessage,
  validateEvent, wallEventDeletionPage, wallEventDetailsPage,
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
import { diagnosticsPaths, diagnosticsReport, readDiagnostics, type DiagnosticsSectionSource } from "./diagnostics.ts";
import { diagnosticsPage } from "./diagnostics-view.ts";
import { eventTimingFields, isCalendarDate, occurrenceOn, unmatchedExceptions } from "./event-timing.ts";
import { healthPath, healthReplyStatus, type HealthReply } from "./health.ts";
import { administratorPasswordLength, householdTimezones, validAdministratorPasswordLength } from "./household.ts";
import type { Migration } from "./household-migrations.ts";
import { credentialRegistry, openHouseholdStore } from "./household-store.ts";
import { disconnectedMonthPage, monthPage, monthPeriod, wallMonth, type EventReceiptKind } from "./month-view.ts";
import { isCalendarVisibility, storesTheSame } from "./native-calendar.ts";
import { pageStyleSources } from "./page-shell.ts";
import { stylesheet, stylesheetHash, stylesheetPath } from "./stylesheet.ts";
import { connectDisplayPage, waitingForDisplayApprovalPage, wallScript } from "./wall-view.ts";
import { wallSnapshotWorker } from "./wall-snapshot-worker.ts";
import { wrongPasswordLimit } from "./wrong-password-limit.ts";
import { checkRecoveryKey } from "./recovery-key-check.ts";
import { readUpdateHold, writePauseMessage } from "./updates.ts";
import { updatesSection } from "./update-view.ts";
import { restoredPaths, restoredSection } from "./restore-view.ts";
import { firstUnusedPaletteKey, profilesPaths } from "./household-profiles.ts";
import { missingProfilePage, profileEditPage, profileRefusalMessage, profilesPage, type ProfileDraft } from "./profiles-view.ts";
import { systemClock } from "./system-clock.ts";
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
import { registeredWidgetTypes, type WidgetType } from "./wall-widgets.ts";
import {
  currentItemContent, currentNameContent, editItemPage, invalidListRequestMessage, itemConflictMessage, listConflictMessage, listContent, listPage,
  listRefusalMessage, listsDestination, listsIndexContent, listsIndexPage, listsIndexRevision, missingItemPage, missingListPage, removeCheckedPage, deleteListPage, listDeletionRefusalMessage, staleListDeletionMessage,
  renameListPage, staleItemMessage, staleRenameMessage, type ListDraft, type ListEditDraft,
} from "./lists-view.ts";
import { isMealSlot, weekOf, type MealSlotName } from "./meal-plan.ts";
import {
  changedSlotMessage, clearedSlotMessage, entryRefusalMessage, mealPlanPage, mealSlotPage, mealsDestination, missingMealSlotPage,
} from "./meals-view.ts";
import { choresPaths, draftOf, isCompletionState, type ChoreDraft } from "./chores.ts";
import {
  alreadyArchivedMessage, archivedChoreMessage, changedChoreMessage, choreArchiveField, choreArchivePage, choreDefinitionFields,
  choreDefinitionsPage, choreEditPage, choreHistoryAddress, choreHistoryPage, choreNotArchivablePage, choreRefusalMessage, choreRevisionField,
  choreSkipFields, choresDestination, choresPage, missingOccurrenceMessage, notOverdueMessage, notSkippedMessage, overdueChoresPage,
  skippedOccurrenceMessage,
} from "./chores-view.ts";
import type { SharedList } from "./shared-lists.ts";
import type { WallFrame } from "./wall-frame.ts";

const snapshotWorker = wallSnapshotWorker(disconnectedMonthPage, [
  "/", wallPairingPath, wallCalendarPath, newWallEventPath, wallEventDetailsPath, wallEventEditPath, wallEventDeletePath, wallLayoutEditorPath,
  wallListsPath, wallListPath, wallListRenamePath, wallListItemEditPath, wallListRemoveCheckedPath, wallListDeletePath,
  wallMealsPath, wallMealSlotPath, wallChoresPath,
], [
  // The one-press controls of a list's page and the confirmation that removes the checked items: pressed as the
  // server is lost, each lands on the disconnected calendar, and nothing is queued or sent again.
  wallListItemCheckPath, wallListItemUncheckPath, wallListItemMoveUpPath, wallListItemMoveDownPath, wallListItemRemovePath,
  wallListRemoveCheckedPath,
]);

const headers = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": `default-src 'none'; style-src ${pageStyleSources}; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
};

function html(body: string, status = 200, pageHeaders: Record<string, string> = {}) {
  return new Response(body, { status, headers: { ...headers, "Content-Type": "text/html; charset=utf-8", ...pageHeaders } });
}

const wallScriptHash = createHash("sha256").update(wallScript).digest("base64");

function wallHtml(body: string, status = 200, pageHeaders: Record<string, string> = {}) {
  return html(body, status, {
    "Content-Security-Policy": headers["Content-Security-Policy"] + `; script-src 'self' 'sha256-${wallScriptHash}'; connect-src 'self'; worker-src 'self'`,
    ...pageHeaders,
  });
}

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

/** The status a change refused during a write pause is answered with, and the wait it is told, in seconds. */
const writePauseStatus = 503;
const writePauseHeaders = retryAfter(60);

function redirect(path: string, cookie?: string) {
  const responseHeaders = new Headers({ ...headers, Location: path });
  if (cookie) responseHeaders.set("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers: responseHeaders });
}

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

function credentialHash(request: Request, name: string) {
  const value = request.headers.get("cookie")?.split(";")
    .map((part) => part.trim()).find((part) => part.startsWith(name + "="));
  const token = value?.slice(name.length + 1);
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? digest(token).toString("hex") : undefined;
}

function cookie(name: string, token: string, maxAge: number) {
  return `${name}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;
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

/** The work scrypt does for the administrator password: its cost parameter N. */
const administratorPasswordCost = 131072;

function passwordHash(password: string, salt: Buffer, cost: number) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: cost, r: 8, p: 1, maxmem: 160 * 1024 * 1024 }, (error, hash) => {
      if (error) reject(error);
      else resolve(hash);
    });
  });
}

// How many checks of a wall display's administrator password may wait their turn, how long one waits at most, and
// the wait that a wall display which is told to try again is told, in seconds: about what the checks ahead of it
// take, one running and four waiting, on a slow server.
const waitingChecksAllowed = 4;
const passwordWaitLimit = 10_000;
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
 * display's check may wait for it instead: the checks that wait take the turn in the order they came, each straight
 * from the check that ends, so that nothing that arrives meanwhile is checked ahead of them.
 */
function passwordCheckTurns(startWaitLimit: NonNullable<AdministrationOptions["passwordWaitTimer"]>) {
  // Held from when a check takes the turn until the last check that waited for it has ended.
  let taken = false;
  const waiting: { display: string; begin(): void }[] = [];
  return {
    /** Takes the turn if no password is being checked, which also means that none waits. */
    takeIfFree() {
      if (taken) return false;
      taken = true;
      return true;
    },
    /**
     * Takes the turn for a wall display's check, at once when it is free and otherwise once the checks ahead of it
     * have ended. It is not taken, and the check does not wait or no longer waits, when that wall display already
     * has a check waiting, when as many wait as may, and when the wait limit passes first.
     */
    takeOrWait(display: string) {
      if (!taken) {
        taken = true;
        return Promise.resolve(true);
      }
      if (waiting.length >= waitingChecksAllowed || waiting.some((check) => check.display === display)) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        const check = {
          display,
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
   * The clock, in milliseconds, that the limit on wrong passwords at a wall display and the backup scheduler run on,
   * and that backup runs, the backup public key, recovery key checks, backup destination confirmations and the
   * dismissal of the restored notice are recorded by, and that sessions, receipts, pairing codes and the calendar's
   * today are decided by. A test drives it.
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
   * Runs the wait limit of a wall display's password check that waits its turn: it calls `elapsed` once the limit
   * has passed, unless the function it returns was called first. A test brings its own, and does not wait.
   */
  passwordWaitTimer?: (elapsed: () => void, milliseconds: number) => () => void;
  /**
   * The migrations this build of the server holds. A test brings its own to stand in for a later build, or for one
   * whose migration fails.
   */
  migrations?: readonly Migration[];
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
  /** The widget types the regions are rendered with: the registered ones. A test brings its own to stand in for a component's. */
  widgetTypes?: readonly WidgetType[];
}

/** The notice about the wall PIN that administration's address asks for, if it asks for one. */
function wallPinNoticeOf(asked: string | null): WallPinNotice | undefined {
  return asked === "set" || asked === "removed" ? asked : undefined;
}

export function openAdministration({
  directory, origin, now = systemClock, passwordCost = administratorPasswordCost, passwordWaitTimer = systemWaitTimer, migrations,
  version = applicationVersion, buildIdentity, credentials = [], backupScheduleTimer, backupDestination: configuredDestination,
  log = noOperationalLog, diagnosticsSections = [], navigationDestinations = [listsDestination, mealsDestination, choresDestination], widgetTypes = registeredWidgetTypes,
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
    store = openHouseholdStore(directory, { migrations, log, credentials: [...credentialRegistry, ...credentials], now });
  } catch (error) {
    releaseDataDirectory();
    log({ step: "start", outcome: "failed", reason: "household-database-not-opened" });
    throw error;
  }
  try {
    // A backup still recorded as running was cut short when an earlier server stopped, and may have left its
    // temporary copy, which can still hold live credentials.
    store.backups.recordInterruptedRuns();
    removeTemporaryCopies(directory);
    log({ step: "start", outcome: "started", version, schemaVersion: store.checkedSchemaVersion() });
  } catch (error) {
    store.close();
    releaseDataDirectory();
    log({ step: "start", outcome: "failed", reason: "household-database-not-opened" });
    throw error;
  }
  const startedAt = now();
  let setupCode = store.household() ? undefined : randomBytes(18).toString("base64url");
  const passwordTurn = passwordCheckTurns(passwordWaitTimer);
  // Wrong passwords at each wall display are counted for the display. Held in memory, as sessions are: a restart
  // clears the counts.
  const wrongPasswords = wrongPasswordLimit(now);
  const sessions = new Map<string, number>();
  const eventReceipts = new Map<string, { display: string; expires: number; kind: EventReceiptKind }>();
  const sessionCookie = "__Host-openskyframe-admin";
  const displayCookie = "__Host-openskyframe-wall";
  const sessionDuration = 8 * 60 * 60;
  const displayCookieDuration = 365 * 24 * 60 * 60;

  /** The administrator session a request carries, when it is one that has not expired. */
  function sessionOf(request: Request) {
    const id = credentialHash(request, sessionCookie);
    return id !== undefined && (sessions.get(id) ?? 0) > now() ? id : undefined;
  }

  function activeSession(request: Request) {
    return sessionOf(request) !== undefined;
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
    { backupNotice, wallPinNotice, wallPinRefused, ...options }: {
      error?: string; inError?: "visibility" | "code"; approved?: boolean; calendarSaved?: boolean; backupNotice?: BackupNotice;
      wallPinNotice?: WallPinNotice; wallPinRefused?: boolean;
    } = {},
    status = 200,
  ) {
    const backups = backupsState();
    return html(householdPage(household.timezone, store.displays.list(), store.nativeCalendar.settings(), {
      ...options,
      version,
      backups: backupsSection(backups, household.timezone, backupNotice),
      backupFailure: backupFailureNotice(backups.latestRun, household.timezone),
      updates: updatesSection(readUpdateHold(directory), store.updates.latest(), household.timezone),
      restored: restoredSection(store.restored.latest(), household.timezone),
      wallLayout: wallLayoutSection(store.wallLayout.read().calendarOnly)
        + wallPinSection(store.wallPin.read() !== undefined, { notice: wallPinNotice, refused: wallPinRefused }),
    }), status);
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
    if ("administration" in refusal) return administrationPage(refusal.administration, { error: writePauseMessage }, writePauseStatus);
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
      return html(recoveryKeyNotConfirmedPage("No recovery key is waiting to be confirmed. Nothing was stored. Return to administration and set up backups."), 409);
    }
    let publicKey: string | undefined;
    try {
      publicKey = backupPublicKey(typed);
    } catch {
      publicKey = undefined;
    }
    if (publicKey !== shown) {
      return html(recoveryKeyNotConfirmedPage("That is not the recovery key that was shown. Nothing was stored. Type it again from where you saved it."), 400);
    }
    store.backups.savePublicKey(publicKey, now());
    shownRecoveryKeys.delete(session);
    return redirect(backupNoticePath("set-up"));
  }

  /** Writes a backup archive now, on the administrator's request, and shows the Backups section with the outcome. */
  async function backUpNow(household: { timezone: string }) {
    const run = await runBackup("on-demand");
    if (!run) return administrationPage(household, { error: "A backup is being written now. Try again when it has finished." }, 409);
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
        error: "That is not a recovery key. A recovery key begins with AGE-SECRET-KEY-1. Nothing was checked.",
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
    return administrationPage(household, { error }, 409);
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
    const paused = refusedWhilePaused({ page: setupPage });
    if (paused) return paused;
    if (!setupCode || !timingSafeEqual(digest(setupCode), digest(submittedCode))) {
      return html(setupPage("Enter the one-time setup code shown on the server console.", "setupCode"), 400);
    }
    if (!validAdministratorPasswordLength(password) || !householdTimezones.includes(timezone)) {
      const { min, max } = administratorPasswordLength;
      return html(setupPage(`Use a password of ${min} to ${max} characters and choose a household timezone.`, "password"), 400);
    }
    if (!passwordTurn.takeIfFree()) return html(setupPage("Another setup request is in progress. Try again."), 429);

    try {
      const salt = randomBytes(16);
      const hash = await passwordHash(password, salt, passwordCost);
      const claimed = store.claim({ administrator: { passwordHash: hash.toString("hex"), salt: salt.toString("hex") }, timezone });
      if (!claimed) {
        return html(adminPage("Installation already claimed", '<p><a href="/sign-in">Sign in</a></p>'), 409);
      }
      setupCode = undefined;
      return redirect("/sign-in");
    } finally {
      passwordTurn.pass();
    }
  }

  /**
   * The administrator whose password a password could be: none when no check is needed to say that it is wrong,
   * because it has a length no administrator password has.
   */
  function checkableAgainst(password: string) {
    const administrator = store.household()?.administrator;
    return administrator && validAdministratorPasswordLength(password) ? administrator : undefined;
  }

  /**
   * Whether a password is the administrator's. One password is checked at a time across every route, so the caller
   * has the turn (`passwordCheckTurns`) and passes it on when it has dealt with the answer. The hashes are compared
   * in constant time. The password goes nowhere but into the hash.
   */
  async function isAdministratorPassword(password: string, administrator: NonNullable<ReturnType<typeof checkableAgainst>>) {
    const hash = await passwordHash(password, Buffer.from(administrator.salt, "hex"), passwordCost);
    return timingSafeEqual(hash, Buffer.from(administrator.passwordHash, "hex"));
  }

  /**
   * Signs the administrator in. Its password is checked only when no other is being checked and none waits to be:
   * otherwise the sign-in is told at once to try again, and nothing was checked.
   */
  async function signIn(request: Request) {
    if (!store.household()) return redirect("/setup");
    const password = new URLSearchParams(await request.text()).get("password") ?? "";
    const administrator = checkableAgainst(password);
    if (!administrator) return html(signInPage("The password is incorrect.", true), 401);
    if (!passwordTurn.takeIfFree()) return html(signInPage("Another request is in progress. Try again."), 429);
    let correct;
    try {
      correct = await isAdministratorPassword(password, administrator);
    } finally {
      passwordTurn.pass();
    }
    if (!correct) return html(signInPage("The password is incorrect.", true), 401);
    const signedInAt = now();
    for (const [id, expiry] of sessions) {
      if (expiry <= signedInAt) sessions.delete(id);
    }
    const previousSession = credentialHash(request, sessionCookie);
    if (previousSession) sessions.delete(previousSession);
    const token = randomBytes(32).toString("base64url");
    sessions.set(digest(token).toString("hex"), signedInAt + sessionDuration * 1000);
    return redirect("/admin", cookie(sessionCookie, token, sessionDuration));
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
    const administrator = checkableAgainst(password);
    if (!administrator) return countWrongPassword();
    // Nothing was checked, so nothing is counted.
    if (!await passwordTurn.takeOrWait(display)) return { reason: "busy" } as const;
    try {
      const refusedSince = refusedInPeriod();
      if (refusedSince) return refusedSince;
      // What the check found is counted before the turn passes on, so that the check that waited for this one
      // meets the refusal period this one may start.
      if (!await isAdministratorPassword(password, administrator)) return countWrongPassword();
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
      case "refusal-period": return { status: 429, headers: retryAfter(Math.ceil(refused.remaining / 1000)) } as const;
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
      case "refusal-period": {
        const minutes = Math.ceil(authorized.remaining / 60_000);
        return {
          refusal: `Too many wrong passwords were entered at this wall display. Nothing was changed. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
          status, headers,
        };
      }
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
    if (!await passwordTurn.takeOrWait(display)) {
      // Nothing was checked, so nothing is counted.
      return { refusal: wallPinRefusals.busy.message, status: wallPinRefusals.busy.status, headers: retryAfter(busyRetrySeconds) } as const;
    }
    try {
      const refusedSince = refusedInPeriod();
      if (refusedSince) return refusedSince;
      // The hashes are compared in constant time. The PIN goes nowhere but into the hash.
      const hash = await passwordHash(pin, Buffer.from(stored.salt, "hex"), passwordCost);
      if (!timingSafeEqual(hash, Buffer.from(stored.hash, "hex"))) return countWrongPin();
      wrongPasswords.clear(countedFor);
      return "authorized" as const;
    } finally {
      passwordTurn.pass();
    }
  }

  function unavailableEvent(title: string, status: number, month: string) {
    return wallHtml(adminPage(title, `<a href="${wallCalendarUrl(month)}">Return to calendar</a>`, wallScriptPath), status);
  }

  function restrictedEvent(month: string, sentByScript: boolean) {
    return sentByScript ? changeReply({ outcome: "not-permitted" }) : unavailableEvent("Event details are unavailable", 403, month);
  }

  /**
   * The answer to a request about what is not there. It names what was asked about: the entire series, one
   * occurrence, which a request names by its date, or an event.
   */
  function missingEvent(
    month: string, asked: Pick<SavedEventRequest, "occurrenceDate" | "scope" | "sentByScript">,
  ) {
    if (asked.sentByScript) return changeReply({ outcome: "missing" });
    const subject = asked.scope === changeScopes.series ? "Series" : asked.occurrenceDate !== null ? "Occurrence" : "Event";
    return unavailableEvent(`${subject} no longer available`, 404, month);
  }

  function readOnlyCalendar(month: string, sentByScript: boolean) {
    if (sentByScript) return changeReply({ outcome: "not-permitted" });
    return html(adminPage("Calendar is read-only", `<p><a href="${wallCalendarUrl(month)}">Return to calendar</a></p>`), 403);
  }

  // Returns the calendar address that shows the display its receipt once.
  function issueEventReceipt(display: string, month: string, kind: EventReceiptKind) {
    const issuedAt = now();
    for (const [token, receipt] of eventReceipts) {
      if (receipt.expires <= issuedAt) eventReceipts.delete(token);
    }
    const token = randomUUID();
    eventReceipts.set(token, { display, expires: issuedAt + 60_000, kind });
    return `${wallCalendarUrl(month)}&saved=${token}`;
  }

  async function createWallEvent(request: Request, url: URL, display: string, timezone: string) {
    const today = calendarDateFormat(timezone).format(now());
    const form = request.method === "POST" ? new URLSearchParams(await request.text()) : undefined;
    const month = calendarMonth(form ? form.get(wallFormFields.month) : url.searchParams.get("month"), today);
    if (!store.displays.paired(display) || !store.nativeCalendar.wallCanEdit()) return readOnlyCalendar(month, false);

    if (!form) {
      const date = today.startsWith(month) ? today : month + "-01";
      const fields = readEventFields(new URLSearchParams({
        requestId: randomUUID(), kind: "timed", date,
        startsAt: date + "T09:00", endsAt: date + "T10:00",
      }), timezone);
      return wallHtml(newEventPage(fields, month));
    }

    const fields = readRepeatingEventFields(form, timezone);
    const validated = validateEvent(fields, timezone, { form: "add" });
    if ("error" in validated) {
      if (!isEventRequestId(fields.requestId)) fields.requestId = randomUUID();
      return wallHtml(newEventPage(fields, month, validated.error), 400);
    }

    const paused = refusedWhilePaused({ wall: true, page: (error) => newEventPage(fields, month, error) });
    if (paused) return paused;
    const { event, calendarDate } = validated;
    const result = store.createWallEvent(display, event);
    if (result === "denied") return readOnlyCalendar(month, false);
    if (result === "conflict") {
      fields.requestId = randomUUID();
      return wallHtml(newEventPage(fields, month,
        "This form already saved a different event. Review the details before saving again."), 409);
    }
    return redirect(issueEventReceipt(display, calendarDate.slice(0, 7), "saved"));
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
    panel: string;
    revision: string;
  }

  /** What the wall display's script is told of the event as it is now: what a change at another revision is answered with. */
  function currentEventReply({ message, panel, revision }: CurrentEventShown) {
    return changeReply({ outcome: "stale", message, currentEventHtml: panel.trim(), revision });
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
    month: string;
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
    // Issues the receipt for an applied change and sends the display to the calendar that shows it.
    respondWithReceipt(month: string, kind: EventReceiptKind): Response;
  }

  async function openSavedWallEvent(
    request: Request, url: URL, display: string, timezone: string,
    respond: (opened: SavedEventRequest, access: StoredWallEvent) => Response | Promise<Response>,
  ) {
    const month = calendarMonth(url.searchParams.get("month"), calendarDateFormat(timezone).format(now()));
    const id = url.searchParams.get("event") ?? "";
    const form = request.method === "POST" ? new URLSearchParams(await request.text()) : undefined;
    const sentByScript = sendsChangeFromScript(request, form) || asksForCurrentEvent(request, url);
    const occurrenceDate = url.searchParams.get(occurrenceParameter);
    const scope = namedOnce(form ? form.getAll(wallFormFields.scope) : url.searchParams.getAll(scopeParameter));
    const access = store.readWallEvent(display, id, occurrenceDate);
    if (access.status === "unpaired") return form || sentByScript ? restrictedEvent(month, sentByScript) : redirect(wallPairingPath);
    if (access.status === "restricted") return restrictedEvent(month, sentByScript);
    return respond({
      display, timezone, month, id, occurrenceDate, scope, form, sentByScript,
      respondWithReceipt(receiptMonth, kind) {
        const location = issueEventReceipt(display, receiptMonth, kind);
        return sentByScript ? changeReply({ outcome: "applied", location }) : redirect(location);
      },
    }, access);
  }

  function showWallEvent(opened: SavedEventRequest, access: StoredWallEvent) {
    const { timezone, month } = opened;
    if (access.status === "visible") {
      // A series is shown one occurrence at a time. A single event is its own occurrence, and no date identifies it.
      const date = opened.occurrenceDate ?? "";
      const occurrence = occurrenceOn(access.event, date);
      if (!access.event.recurrence || occurrence) {
        return wallHtml(wallEventDetailsPage({
          event: access.event, householdTimezone: timezone, month, occurrence: occurrence && { date, ...occurrence },
        }, access.canEdit));
      }
    }
    return missingEvent(month, { ...opened, scope: null });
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
      const { timezone, month, occurrenceDate, scope, form, sentByScript } = opened;
      if (!access.canEdit) return readOnlyCalendar(month, sentByScript);
      if (access.status === "missing") return missingEvent(month, opened);
      const { event } = access;
      const current = { event, householdTimezone: timezone, month };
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
      return missingEvent(month, opened);
    };
  }

  // The response to a change the store did not apply, given how this route shows an event that changed since it was read.
  function refusedChange<View extends Pick<EventView, "event" | "month">>(
    result: WallEventChange, current: View, staleRevision: (current: View) => Response, sentByScript: boolean,
  ) {
    if (result.status === "denied") return readOnlyCalendar(current.month, sentByScript);
    if (result.status === "missing") {
      return missingEvent(current.month, { occurrenceDate: null, scope: current.event.recurrence ? changeScopes.series : null, sentByScript });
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
    const { display, timezone, month, id, occurrenceDate, sentByScript } = opened;
    if (result.status === "denied") return readOnlyCalendar(month, sentByScript);
    if (result.status === "missing") return missingEvent(month, opened);
    if (result.status !== "stale") return undefined;
    const access = store.readWallEvent(display, id, occurrenceDate);
    if (access.status === "unpaired" || access.status === "restricted") return restrictedEvent(month, sentByScript);
    if (!access.canEdit) return readOnlyCalendar(month, sentByScript);
    const date = occurrenceDate ?? "";
    const occurrence = access.status === "visible" ? occurrenceOn(access.event, date) : undefined;
    if (access.status === "missing" || !occurrence) return missingEvent(month, opened);
    return staleRevision({ event: access.event, householdTimezone: timezone, month, occurrence: { date, ...occurrence } });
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
    const { display, id, month, form, respondWithReceipt } = opened;
    if (!form) return showDeletion(opened, current);
    const revision = form.get(wallFormFields.revision) ?? "";
    const staleRevision = (changed: OccurrenceView) => staleDeletion(opened, changed);
    if (revision !== current.event.revision) return staleRevision(current);
    const paused = refusedChangeWhilePaused(opened, (error) => wallEventDeletionPage(current, { error }));
    if (paused) return paused;
    const result = store.changeWallOccurrence(display, id, revision, { occurrenceDate: current.occurrence.date });
    return refusedOccurrenceChange(result, opened, staleRevision) ?? respondWithReceipt(month, "occurrence cancelled");
  };

  /** Changes one occurrence to a complete replacement. Its event type and its event timezone stay the series'. */
  const editWallOccurrence = (opened: SavedEventRequest, current: OccurrenceView) => {
    const { display, timezone, id, form, respondWithReceipt } = opened;
    const { event, occurrence } = current;
    const message = "Another wall display changed this series. Review the current occurrence before saving your changes.";
    const occurrenceShown = (view: OccurrenceView) => ({ message, panel: currentOccurrencePanel(view), revision: view.event.revision });
    if (!form) return showForm(opened, occurrenceShown(current), () => editOccurrencePage(occurrenceFields(current), current));

    const fields = { ...readEventFields(form, timezone), kind: event.kind, timezone: event.timezone ?? timezone };
    const revision = form.get(wallFormFields.revision) ?? "";
    const staleRevision = (changed: OccurrenceView) => staleChange(opened, occurrenceShown(changed),
      editOccurrencePage(fields, changed, { error: message, showCurrent: true }));
    if (revision !== event.revision) return staleRevision(current);
    // The form was filled from the occurrence as it is now, at the revision just checked, and is read with it.
    const validated = validateEvent(fields, timezone, { form: "occurrence", saved: event, filledFrom: occurrence });
    if ("error" in validated) {
      return opened.sentByScript ? changeReply({ outcome: "invalid", message: validated.error })
        : wallHtml(editOccurrencePage(fields, current, { error: validated.error }), 400);
    }
    const { startsAt, endsAt, title, notes, location } = validated.event;
    const receiptMonth = validated.calendarDate.slice(0, 7);
    // Saving an unchanged occurrence stores nothing: the occurrence keeps following the series, or stays the
    // replacement it already is, and the series' revision is what it was.
    const shown = occurrence.replacement ?? event;
    const unchanged = startsAt === occurrence.startsAt && endsAt === occurrence.endsAt
      && title === shown.title && notes === shown.notes && location === shown.location;
    if (unchanged) return respondWithReceipt(receiptMonth, "occurrence saved");
    const paused = refusedChangeWhilePaused(opened, (error) => editOccurrencePage(fields, current, { error }));
    if (paused) return paused;
    const result = store.changeWallOccurrence(display, id, revision, {
      occurrenceDate: occurrence.date, replacement: { startsAt, endsAt, title, notes, location },
    });
    return refusedOccurrenceChange(result, opened, staleRevision) ?? respondWithReceipt(receiptMonth, "occurrence saved");
  };

  /**
   * Deletes an entire series with all its recurrence exceptions, which needs the administrator password. The
   * password is checked last, on a confirmation that is not out of date.
   */
  const deleteWallSeries = async (opened: SavedEventRequest, current: SeriesView) => {
    const { display, id, month, form, respondWithReceipt } = opened;
    if (!form) return wallHtml(seriesDeletionPage(current));
    const revision = form.get(wallFormFields.revision) ?? "";
    // The series changed, and the occurrence this confirmation was reached from may have changed with it.
    const staleRevision = (changed: SeriesView) => wallHtml(seriesDeletionPage(withOccurrenceNow(changed), {
      error: "Another wall display changed this series. Review the current series before confirming deletion.",
    }), 409);
    if (revision !== current.event.revision) return staleRevision(current);
    // Nothing would be stored, so the password is neither checked nor counted.
    const paused = refusedChangeWhilePaused(opened, (error) => seriesDeletionPage(current, { error }));
    if (paused) return paused;
    const authorized = await authorizeSeriesChange(display, form.get(seriesFormFields.password) ?? "");
    if (authorized !== "authorized") {
      return wallHtml(seriesDeletionPage(current, { error: authorized.refusal, passwordRefused: true }), authorized.status, authorized.headers);
    }
    const result = store.deleteWallEvent(display, id, revision);
    return refusedChange(result, current, staleRevision, false) ?? respondWithReceipt(month, "series deleted");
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
    const { display, timezone, month, form, respondWithReceipt } = opened;
    const { event } = current;
    if (!form) return wallHtml(editSeriesPage(savedEventFields(event, timezone), current));

    const fields = readRepeatingEventFields(form, timezone);
    const revision = form.get(wallFormFields.revision) ?? "";
    const staleRevision = (changed: SeriesView) => {
      const subject = changed.event.recurrence ? "series" : "event";
      // The form that makes a single event repeat names no occurrence. When the event has become a series, what is
      // shown is its series form, reached from the series' first occurrence. The series changed, and the occurrence
      // a form was reached from may have changed with it.
      const reached = changed.event.recurrence && !changed.occurrence
        ? { ...changed, occurrence: reachedFrom(changed.event, firstOccurrenceDate(changed.event, timezone)) } : withOccurrenceNow(changed);
      return wallHtml(editSeriesPage(fields, reached, {
        error: `Another wall display changed this ${subject}. Review the current ${subject} before saving your changes.`,
        showCurrent: true,
      }), 409);
    };
    if (revision !== event.revision) return staleRevision(current);
    // Cancel on the series review asks for the series form again: it is shown holding the draft the review carried,
    // which that review was shown for. Nothing is saved, so no password is looked at.
    if (form.has(seriesFormFields.back)) return wallHtml(editSeriesPage(fields, current));
    // The form was filled from the event as it is now, at the revision just checked, and is read with its start and
    // end. Those of an all-day event are dates, and say nothing about a clock time.
    const validated = validateEvent(fields, timezone, { form: "series", saved: event, filledFrom: event.kind === "timed" ? event : undefined });
    if ("error" in validated) return wallHtml(editSeriesPage(fields, current, { error: validated.error }), 400);
    const receipt = () => respondWithReceipt(validated.calendarDate.slice(0, 7), validated.event.recurrence ? "series saved" : "saved");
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
    const review = (error?: string, passwordRefused = false) => seriesReviewPage(fields, current, unmatched, { error, passwordRefused });
    if (unmatched.length > 0 && form.get(seriesFormFields.reviewed) !== unmatchedDates.join(",")) return wallHtml(review(), 428);
    // Nothing would be stored, so the password is neither checked nor counted.
    const paused = refusedChangeWhilePaused(opened, (error) => unmatched.length > 0 ? review(error) : editSeriesPage(fields, current, { error }));
    if (paused) return paused;

    const authorized = await authorizeSeriesChange(display, form.get(seriesFormFields.password) ?? "");
    if (authorized !== "authorized") {
      const { refusal, status } = authorized;
      return wallHtml(
        unmatched.length > 0 ? review(refusal, true) : editSeriesPage(fields, current, { error: refusal, passwordRefused: true }), status, authorized.headers,
      );
    }
    const result = store.editWallSeries(display, validated.event, revision, unmatchedDates);
    return refusedChange(result, current, staleRevision, false) ?? receipt();
  };

  const deleteWallEvent = changingWallEvent((opened, current) => {
    const { display, id, month, form, sentByScript, respondWithReceipt } = opened;
    if (!form) return showDeletion(opened, current);
    const paused = refusedChangeWhilePaused(opened, (error) => wallEventDeletionPage(current, { error }));
    if (paused) return paused;
    const result = store.deleteWallEvent(display, id, form.get(wallFormFields.revision) ?? "");
    return refusedChange(result, current, (changed) => staleDeletion(opened, changed), sentByScript) ?? respondWithReceipt(month, "deleted");
  }, cancelWallOccurrence, deleteWallSeries);

  const editWallEvent = changingWallEvent((opened, current) => {
    const { display, timezone, month, form, sentByScript, respondWithReceipt } = opened;
    const message = "Another wall display changed this event. Review the current event before saving your changes.";
    const eventShown = (view: EventView) => ({ message, panel: currentEventPanel(view), revision: view.event.revision });
    if (!form) return showForm(opened, eventShown(current), () => editEventPage(savedEventFields(current.event, timezone), current));

    const fields = readEventFields(form, timezone);
    const revision = form.get(wallFormFields.revision) ?? "";
    const staleRevision = (changed: EventView) => staleChange(opened, eventShown(changed),
      editEventPage(fields, changed, { error: message, showCurrent: true }));
    if (revision !== current.event.revision) return staleRevision(current);
    // The form was filled from the event as it is now, at the revision just checked, and is read with its start and
    // end. Those of an all-day event are dates, and say nothing about a clock time.
    const { event } = current;
    const validated = validateEvent(fields, timezone, { form: "edit", saved: event, filledFrom: event.kind === "timed" ? event : undefined });
    if ("error" in validated) {
      return sentByScript ? changeReply({ outcome: "invalid", message: validated.error })
        : wallHtml(editEventPage(fields, current, { error: validated.error }), 400);
    }
    const paused = refusedChangeWhilePaused(opened, (error) => editEventPage(fields, current, { error }));
    if (paused) return paused;
    const result = store.updateWallEvent(display, validated.event, revision);
    return refusedChange(result, current, staleRevision, sentByScript) ?? respondWithReceipt(validated.calendarDate.slice(0, 7), "saved");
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
    // The lists reply, about a list's page when it names a list and about the index otherwise.
    const replying = path === wallListsReplyPath;
    const marking = path === wallListItemCheckPath || path === wallListItemUncheckPath;
    const renaming = path === wallListRenamePath;
    const editing = renaming || path === wallListItemEditPath;
    const movingOrRemoving = path === wallListItemMoveUpPath || path === wallListItemMoveDownPath || path === wallListItemRemovePath
      || path === wallListRemoveCheckedPath;
    const deleting = path === wallListDeletePath;
    const aboutOneList = path === wallListPath || path === wallListItemsPath || marking || editing || movingOrRemoving || deleting
      || (replying && url.searchParams.has(listParameter));
    const listId = !aboutOneList ? undefined : (form ? form.get(listFormFields.list) : url.searchParams.get(listParameter)) ?? "";
    // A rename or item form the wall display's script sends, or its request for the list or item as it is now.
    const sentByScript = editing && request.headers.get("accept") === "application/json";
    const view = store.readWallLists(display, listId);
    if (!view) return sentByScript ? changeReply({ outcome: "not-permitted" }) : form || replying ? displayAccessRequired() : redirect(wallPairingPath);
    // The lists' main screen offers "Edit layout" while a wall PIN is set, as every main screen does. The
    // calendar-only switch stays on the calendar page alone.
    const navigation = navigationBar(navigationDestinations, listsDestination.name, view.layout.navigation, undefined, {
      editLayout: store.wallPin.read() !== undefined,
    });
    const { lists, list } = view;
    if (replying) {
      if (aboutOneList && !list) return new Response(null, { status: 404, headers });
      const withContent = url.searchParams.has(contentParameter);
      const reply: ListsReply = list
        ? { revision: list.revision, ...(withContent ? { content: listContent(list) } : {}) }
        : { revision: listsIndexRevision(lists), ...(withContent ? { content: listsIndexContent(lists) } : {}) };
      return Response.json(reply, { headers });
    }
    if (aboutOneList && !list) return sentByScript ? changeReply({ outcome: "missing" }) : wallHtml(missingListPage(), 404);
    if (editing && list) return editListOrItem(form, url, display, list, renaming, sentByScript);
    if (movingOrRemoving && list) return moveOrRemove(form, path, display, list, navigation);
    if (deleting && list) return deleteList(form, display, list);
    const page = (draft: ListDraft, error?: string) =>
      list ? listPage(list, navigation, { draft, error }) : listsIndexPage(lists, navigation, { draft, error });
    if (!form) return wallHtml(page({ requestId: randomUUID(), typed: "" }));
    if (marking && list) {
      // Checking and unchecking say what is wanted and carry no revision: they apply to the list as it is now.
      const paused = refusedWhilePaused({ wall: true, page: (error) => page({ requestId: randomUUID(), typed: "" }, error) });
      if (paused) return paused;
      const item = form.get(listFormFields.item) ?? "";
      const result = store.markWallListItem(display, list.id, item, path === wallListItemCheckPath ? now() : undefined);
      switch (result.status) {
        case "unpaired": return displayAccessRequired();
        case "missing": return wallHtml(missingListPage(), 404);
        case "item-missing": return wallHtml(missingItemPage(list.id), 404);
        case "marked": case "unchanged": return redirect(wallListUrl(list.id));
      }
    }

    const typed = form.get(list ? listFormFields.text : listFormFields.name) ?? "";
    const requestId = form.get(listFormFields.requestId) ?? "";
    // A refused draft is shown again as typed. Its request identifier is kept, as nothing was stored under it,
    // unless it is not one or something else was stored under it.
    const refused = (error: string, status: number, sameRequest = true) =>
      wallHtml(page({ requestId: sameRequest && isEventRequestId(requestId) ? requestId : randomUUID(), typed }, error), status);
    if (!isEventRequestId(requestId)) return refused(invalidListRequestMessage, 400);
    const paused = refusedWhilePaused({ wall: true, page: (error) => page({ requestId, typed }, error) });
    if (paused) return paused;
    const result = list ? store.addWallListItem(display, list.id, requestId, typed) : store.createWallList(display, requestId, typed);
    switch (result.status) {
      case "unpaired": return displayAccessRequired();
      case "missing": return wallHtml(missingListPage(), 404);
      case "refused": return refused(listRefusalMessage(result.refusal), 400);
      case "conflict": return refused(list ? itemConflictMessage : listConflictMessage, 409, false);
      case "created": return redirect(wallListUrl(requestId));
      case "added": return redirect(wallListUrl(list?.id ?? ""));
    }
  }

  /**
   * The meals pages and the saving of a meal slot, for a household that is claimed and a wall display that was paired
   * when the request arrived. The clock is read once, for the household date that decides the current week. A save
   * is answered in this order: the display is not paired, the address names no meal slot (404), writes are paused
   * (503), the form's revision is not the slot's (409), the entry cannot be stored (400).
   */
  async function manageMeals(request: Request, url: URL, display: string, timezone: string) {
    if (url.pathname === wallMealsPath) {
      const today = calendarDateFormat(timezone).format(now());
      const asked = url.searchParams.get(weekParameter) ?? "";
      const view = store.readWallMealWeek(display, isCalendarDate(asked) ? asked : today);
      if (!view) return redirect(wallPairingPath);
      // The meal plan's main screen offers "Edit layout" while a wall PIN is set, as every main screen does. The
      // calendar-only switch stays on the calendar page alone.
      const navigation = navigationBar(navigationDestinations, mealsDestination.name, view.layout.navigation, undefined, {
        editLayout: store.wallPin.read() !== undefined,
      });
      return wallHtml(mealPlanPage(view.week, today, navigation));
    }
    const form = request.method === "POST" ? new URLSearchParams(await request.text()) : undefined;
    const date = url.searchParams.get(mealDateParameter) ?? "";
    const slot = url.searchParams.get(mealSlotParameter) ?? "";
    if (!form) {
      const current = isMealSlot(date, slot) ? store.readWallMealSlot(display, date, slot as MealSlotName) : undefined;
      if (!current) return isMealSlot(date, slot) ? redirect(wallPairingPath) : wallHtml(missingMealSlotPage(), 404);
      return wallHtml(mealSlotPage(date, slot as MealSlotName, { typed: current.entry ?? "", revision: current.revision }));
    }
    if (!isMealSlot(date, slot)) return store.displays.paired(display) ? wallHtml(missingMealSlotPage(), 404) : displayAccessRequired();
    const name = slot as MealSlotName;
    const draft = { typed: form.get(mealFormFields.entry) ?? "", revision: form.get(wallFormFields.revision) ?? "" };
    const paused = refusedWhilePaused({ wall: true, page: (error) => mealSlotPage(date, name, draft, { error }) });
    if (paused) return paused;
    const result = store.saveWallMealSlot(display, date, name, draft.revision, draft.typed);
    switch (result.status) {
      case "unpaired": return displayAccessRequired();
      case "stale": return wallHtml(mealSlotPage(date, name, { typed: draft.typed, revision: result.current.revision }, {
        error: result.current.entry === undefined ? clearedSlotMessage : changedSlotMessage, current: result.current,
      }), 409);
      case "refused": return wallHtml(mealSlotPage(date, name, draft, { error: entryRefusalMessage(result.refusal) }), 400);
      case "saved":
      case "unchanged": return redirect(wallMealPlanUrl(weekOf(date)[0]));
    }
  }

  /**
   * The chores page and the completion and undo of a chore occurrence, for a household that is claimed and a wall
   * display that was paired when the request arrived. The clock is read once, for the household date and the
   * completion time. A post is answered in this order: writes are paused (503), the display is not paired, the
   * occurrence is not one the page shows (404, with the page as it stands), it is skipped (409, with the page as it
   * stands); otherwise it redirects to the page.
   */
  async function manageChores(request: Request, url: URL, display: string, timezone: string) {
    const instant = now();
    const householdDate = calendarDateFormat(timezone);
    const household = { today: householdDate.format(instant), dateAt: (at: number) => householdDate.format(at) };
    const { today } = household;
    const page = (status: number, error?: string) => {
      const view = store.readWallChores(display, household);
      if (!view) return status === 200 ? redirect(wallPairingPath) : displayAccessRequired();
      // The chores' main screen offers "Edit layout" while a wall PIN is set, as every main screen does. The
      // calendar-only switch stays on the calendar page alone.
      const navigation = navigationBar(navigationDestinations, choresDestination.name, view.layout.navigation, undefined, {
        editLayout: store.wallPin.read() !== undefined,
      });
      return wallHtml(choresPage(view.occurrences, today, timezone, navigation, { error }), status, status === writePauseStatus ? writePauseHeaders : {});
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
      case "changed":
      case "unchanged": return redirect(wallChoresPath);
    }
  }

  function showChoreDefinitions(today: string, options: Parameters<typeof choreDefinitionsPage>[2] = {}, status = 200) {
    return html(choreDefinitionsPage(store.chores.definitions(today), today, options), status);
  }

  /** The chore definition typed into a form that adds or edits one. */
  function choreDraftFrom(form: URLSearchParams): ChoreDraft {
    return {
      title: form.get(choreDefinitionFields.title) ?? "", notes: form.get(choreDefinitionFields.notes) ?? "",
      schedule: form.get(choreDefinitionFields.schedule) ?? "", date: form.get(choreDefinitionFields.date) ?? "",
      weekdays: form.getAll(choreDefinitionFields.weekdays),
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
    if (request.method === "GET") return html(choreEditPage(definition, { draft: draftOf(definition), revision: definition.revision }));
    const draft = choreDraftFrom(form);
    const revision = form.get(choreRevisionField) ?? "";
    const paused = refusedWhilePaused({ page: (error) => choreEditPage(definition, { draft, revision, error }) });
    if (paused) return paused;
    const edited = store.chores.edit(id, revision, draft, today);
    switch (edited.status) {
      case "missing": return html(choreNotArchivablePage(), 404);
      case "archived": return archived(edited.title);
      case "stale": return html(choreEditPage(edited.current, { draft, revision: edited.current.revision, error: changedChoreMessage }), 409);
      case "refused": return html(choreEditPage(definition, {
        draft, revision, error: choreRefusalMessage(edited.refusal, true), inError: edited.refusal,
      }), 400);
      case "saved":
      case "unchanged": return redirect(choresPaths.page);
    }
  }

  /**
   * The form that renames a list or edits one of its items, and the post that saves it. The answers come in the
   * order: an item that is missing, a revision that is not the list's, writes paused, a draft that is refused, and
   * the save. A save refused because the list changed shows the draft with the list or the item as it is now and
   * the list's revision now, so that the same form posted again saves.
   *
   * The wall display's script sends the save asking for JSON, and is answered with a change reply in place of each
   * page. A GET it sends asking for JSON asks for the list or the item as it is now, and is answered as a save
   * refused because the list changed is, without the page.
   */
  function editListOrItem(
    form: URLSearchParams | undefined, url: URL, display: string, list: SharedList, renaming: boolean, sentByScript: boolean,
  ) {
    const itemId = (form ? form.get(listFormFields.item) : url.searchParams.get(itemParameter)) ?? "";
    const itemOf = (shown: SharedList) => [...shown.unchecked, ...shown.checked].find(({ id }) => id === itemId);
    const item = renaming ? undefined : itemOf(list);
    const missingItem = () => sentByScript ? changeReply({ outcome: "missing" }) : wallHtml(missingItemPage(list.id), 404);
    if (!renaming && !item) return missingItem();
    const page = (shown: SharedList, draft: ListEditDraft, options: { error?: string; stale?: boolean }, status?: number) => {
      if (renaming) return wallHtml(renameListPage(shown, { draft, ...options }), status);
      const shownItem = itemOf(shown);
      return shownItem ? wallHtml(editItemPage(shown.id, shownItem, { draft, ...options }), status) : wallHtml(missingItemPage(shown.id), 404);
    };
    const typed = form?.get(renaming ? listFormFields.name : listFormFields.text) ?? "";
    const stale = (current: SharedList) => {
      const message = renaming ? staleRenameMessage : staleItemMessage;
      if (!sentByScript) return page(current, { revision: current.revision, typed }, { error: message, stale: true }, 409);
      const currentItem = itemOf(current);
      if (!renaming && !currentItem) return changeReply({ outcome: "missing" });
      const panel = currentItem ? currentItemContent(currentItem) : currentNameContent(current);
      return changeReply({ outcome: "stale", message, currentEventHtml: panel.trim(), revision: current.revision });
    };
    if (!form) return sentByScript ? stale(list) : page(list, { revision: list.revision, typed: item?.text ?? list.name }, {});

    const revision = form.get(listFormFields.revision) ?? "";
    if (revision !== list.revision) return stale(list);
    const paused = refusedWhilePaused({
      wall: true, sentByScript, page: (error) => renaming ? renameListPage(list, { draft: { revision, typed }, error })
        : item ? editItemPage(list.id, item, { draft: { revision, typed }, error }) : missingItemPage(list.id),
    });
    if (paused) return paused;
    const result = renaming ? store.renameWallList(display, list.id, revision, typed)
      : store.editWallListItem(display, list.id, itemId, revision, typed);
    switch (result.status) {
      case "unpaired": return sentByScript ? changeReply({ outcome: "not-permitted" }) : displayAccessRequired();
      case "missing": return sentByScript ? changeReply({ outcome: "missing" }) : wallHtml(missingListPage(), 404);
      case "item-missing": return missingItem();
      case "stale": {
        // The list changed after it was read for this request: it is read again to be shown as it is now.
        const current = store.readWallLists(display, list.id);
        if (!current) return sentByScript ? changeReply({ outcome: "not-permitted" }) : displayAccessRequired();
        if (current.list) return stale(current.list);
        return sentByScript ? changeReply({ outcome: "missing" }) : wallHtml(missingListPage(), 404);
      }
      case "refused": {
        const message = listRefusalMessage(result.refusal);
        return sentByScript ? changeReply({ outcome: "invalid", message }) : page(list, { revision, typed }, { error: message }, 400);
      }
      case "unchanged": case "renamed": case "edited": {
        const location = wallListUrl(list.id);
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
  function moveOrRemove(form: URLSearchParams | undefined, path: string, display: string, list: SharedList, navigation: WallFrame["navigation"]) {
    const removingChecked = path === wallListRemoveCheckedPath;
    if (!form) return removingChecked && list.checked.length ? wallHtml(removeCheckedPage(list)) : redirect(wallListUrl(list.id));
    const itemId = form.get(listFormFields.item) ?? "";
    const revision = form.get(listFormFields.revision) ?? "";
    const shown = (current: SharedList, options: { error?: string; changed?: boolean }) =>
      listPage(current, navigation, { draft: { requestId: randomUUID(), typed: "" }, ...options });
    if (!removingChecked && ![...list.unchecked, ...list.checked].some(({ id }) => id === itemId)) return wallHtml(missingItemPage(list.id), 404);
    if (revision !== list.revision) return wallHtml(shown(list, { changed: true }), 409);
    const paused = refusedWhilePaused({ wall: true, page: (error) => shown(list, { error }) });
    if (paused) return paused;
    const result = removingChecked ? store.removeCheckedWallListItems(display, list.id, revision)
      : path === wallListItemRemovePath ? store.removeWallListItem(display, list.id, itemId, revision)
      : store.moveWallListItem(display, list.id, itemId, revision, path === wallListItemMoveUpPath ? "up" : "down");
    switch (result.status) {
      case "unpaired": return displayAccessRequired();
      case "missing": return wallHtml(missingListPage(), 404);
      case "item-missing": return wallHtml(missingItemPage(list.id), 404);
      case "stale": {
        // The list changed after it was read for this request: it is read again to be shown as it is now.
        const current = store.readWallLists(display, list.id);
        if (!current) return displayAccessRequired();
        return current.list ? wallHtml(shown(current.list, { changed: true }), 409) : wallHtml(missingListPage(), 404);
      }
      case "moved": case "unmoved": case "removed": return redirect(wallListUrl(list.id));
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
    const paused = refusedWhilePaused({ page: (error) => choreDefinitionsPage(store.chores.definitions(today), today, { draft, error }) });
    if (paused) return paused;
    const created = store.chores.create(draft, today);
    if (created.status === "refused") return showChoreDefinitions(today, { draft, error: choreRefusalMessage(created.refusal), inError: created.refusal }, 400);
    return redirect(choresPaths.page);
  }

  /**
   * The confirmation that deletes an entire list, and its post. The answers come in the order: a revision that is not
   * the list's, writes paused, the administrator password, and the deletion, so that a password is checked and
   * counted only on a post that would delete. A refused post is answered with the confirmation, the password field
   * empty; one refused because the list changed shows the list as it is now.
   */
  async function deleteList(form: URLSearchParams | undefined, display: string, list: SharedList) {
    if (!form) return wallHtml(deleteListPage(list));
    const revision = form.get(listFormFields.revision) ?? "";
    const stale = (current: SharedList) => wallHtml(deleteListPage(current, { error: staleListDeletionMessage }), 409);
    if (revision !== list.revision) return stale(list);
    // Nothing would be stored, so the password is neither checked nor counted.
    const paused = refusedWhilePaused({ wall: true, page: (error) => deleteListPage(list, { error }) });
    if (paused) return paused;
    const authorized = await authorizeAtWallDisplay(display, form.get(listFormFields.password) ?? "");
    if (authorized !== "authorized") {
      const { status, headers } = wallPasswordRefusal(authorized);
      const refusal = authorized.reason === "refusal-period"
        ? { reason: authorized.reason, minutes: Math.ceil(authorized.remaining / 60_000) }
        : authorized;
      return wallHtml(deleteListPage(list, { error: listDeletionRefusalMessage(refusal), passwordRefused: true }), status, headers);
    }
    const result = store.deleteWallList(display, list.id, revision);
    switch (result.status) {
      case "unpaired": return displayAccessRequired();
      case "missing": return wallHtml(missingListPage(), 404);
      case "stale": {
        // The list changed while the password was checked: it is read again to be shown as it is now.
        const current = store.readWallLists(display, list.id);
        if (!current) return displayAccessRequired();
        return current.list ? stale(current.list) : wallHtml(missingListPage(), 404);
      }
      case "deleted": return redirect(wallListsPath);
    }
  }

  async function handleWall(request: Request, url: URL) {
    const path = url.pathname;
    if (request.method === "GET" && path === wallScriptPath) {
      return new Response(wallScript, { headers: { ...headers, "Content-Type": "text/javascript; charset=utf-8" } });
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
    const switchingCalendarOnly = request.method === "POST" && path === wallCalendarOnlyPath;
    const editingLayout = readingOrSubmitting && path === wallLayoutEditorPath;
    const aboutLists = (request.method === "GET" && (path === wallListsPath || path === wallListPath || path === wallListsReplyPath
        || path === wallListRenamePath || path === wallListItemEditPath || path === wallListRemoveCheckedPath || path === wallListDeletePath))
      || (request.method === "POST" && (path === wallListsPath || path === wallListItemsPath
        || path === wallListItemCheckPath || path === wallListItemUncheckPath || path === wallListRenamePath || path === wallListItemEditPath
        || path === wallListItemMoveUpPath || path === wallListItemMoveDownPath || path === wallListItemRemovePath || path === wallListRemoveCheckedPath
        || path === wallListDeletePath));
    const aboutMeals = (request.method === "GET" && (path === wallMealsPath || path === wallMealSlotPath))
      || (request.method === "POST" && path === wallMealSlotPath);
    const aboutChores = (request.method === "GET" && path === wallChoresPath) || (request.method === "POST" && path === wallChoreCompletionPath);
    if (openingCalendar || refreshingSnapshot || creatingEvent || savedEventHandler || aboutLists || aboutMeals || aboutChores
      || switchingCalendarOnly || editingLayout) {
      if (!household || !paired) {
        // A change the wall display's script sent, or its request for the current event, is told so in the reply it reads.
        if (savedEventHandler && (asksForCurrentEvent(request, url)
          || (request.method === "POST" && sendsChangeFromScript(request, new URLSearchParams(await request.text()))))) {
          return changeReply({ outcome: "not-permitted" });
        }
        if ((path === wallListRenamePath || path === wallListItemEditPath) && request.headers.get("accept") === "application/json") {
          return changeReply({ outcome: "not-permitted" });
        }
        // The snapshot reply and the lists reply are read by the wall display's script, which a redirect would not tell.
        if (household && display && !store.displays.pendingCode(display)
          && request.method === "GET" && !refreshingSnapshot && path !== wallListsReplyPath) return redirect(wallPairingPath);
        return displayAccessRequired();
      }
      if (aboutLists) return manageLists(request, url, display);
      if (aboutMeals) return manageMeals(request, url, display, household.timezone);
      if (aboutChores) return manageChores(request, url, display, household.timezone);
      if (creatingEvent) return createWallEvent(request, url, display, household.timezone);
      if (switchingCalendarOnly) {
        // Anyone at a paired wall display may switch it, with no PIN and no session: it loses nothing, and one press
        // reverses it. The answer returns to the calendar address the switch was pressed on.
        const form = new URLSearchParams(await request.text());
        const switched = switchCalendarOnly(form, true);
        return switched ?? redirect(wallCalendarReturnAddress(form.get(wallFormFields.returnTo)));
      }
      if (savedEventHandler) return openSavedWallEvent(request, url, display, household.timezone, savedEventHandler);
      if (editingLayout) return editLayoutAtWall(request, url, display, household.timezone);
      // The clock is read once for the request: the month it shows, the date it marks as today and the revision
      // of what it shows must not come from either side of a household midnight.
      const refreshedAt = now();
      const today = calendarDateFormat(household.timezone).format(refreshedAt);
      const period = monthPeriod(calendarMonth(url.searchParams.get("month"), today), household.timezone);
      const occurrenceDate = url.searchParams.get(occurrenceParameter);
      const clockReading = { householdTimezone: household.timezone, now: refreshedAt };
      const view = store.readWallCalendar(display, period, refreshingSnapshot ? url.searchParams.get("event") : null, occurrenceDate,
        (layout) => widgetPeriods(layout, widgetTypes, clockReading));
      if (!view) {
        return refreshingSnapshot ? new Response(null, { status: 403, headers }) : redirect(wallPairingPath);
      }
      const { calendar, layout, widgetCalendars } = view;
      // The regions are rendered for the snapshot reply as for the page, so that the two carry the same revision.
      const widgetPage: WidgetPage = {
        ...clockReading, canEdit: calendar.canEdit, returnTo: wallCalendarUrl(period.firstDate.slice(0, 7)),
        calendarOf: (asked) => widgetCalendars.find(({ period: read }) => periodKey(read) === periodKey(asked))?.calendar,
      };
      const regions = wallRegions(layout, widgetTypes, widgetPage, log);
      // While a wall PIN is set, the navigation bar offers "Edit layout", and the page's revision says so.
      const offersEditLayout = store.wallPin.read() !== undefined;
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
        const { title, shownMonth, calendarHtml, calendarRevision } = wallMonth(period, today, calendar);
        const reply: SnapshotReply = {
          version: 1, title, month: shownMonth, calendarHtml, refreshedAt, expiresAt: refreshedAt + snapshotLifetime,
          canEdit: event?.status === "visible" || event?.status === "missing" ? event.canEdit : calendar.canEdit,
          revision: calendarPageRevision(calendarRevision, layout, regions, offersEditLayout), eventState,
          perimeterHtml: disconnectedRegions(layout, widgetTypes, widgetPage, log),
        };
        return Response.json(reply, { headers });
      }
      const token = url.searchParams.get("saved") ?? "";
      const receipt = eventReceipts.get(token);
      const matches = receipt?.display === display;
      if (matches) eventReceipts.delete(token);
      const shownReceipt = calendar.canEdit && matches && now() < receipt.expires ? receipt.kind : undefined;
      // The calendar-only switch returns to this address, without the receipt of a change it may carry.
      const here = new URL(url);
      here.searchParams.delete("saved");
      return wallHtml(monthPage(period, today, calendar, refreshedAt, shownReceipt, {
        layout, regions, offersEditLayout, navigation: navigationBar(navigationDestinations, calendarDestination.name, layout.navigation, {
          calendarOnly: layout.calendarOnly, returnTo: here.pathname + here.search,
        }, { editLayout: offersEditLayout }),
      }));
    }
    if (!household) {
      return html(adminPage("Administrator setup required", "<p>Set up the household administrator before connecting a wall display.</p>"), 409);
    }
    if (request.method === "GET" && path === wallPairingPath) {
      if (paired) return redirect(wallCalendarPath);
      const code = display && store.displays.pendingCode(display);
      return wallHtml(code ? waitingForDisplayApprovalPage(code) : connectDisplayPage());
    }
    if (request.method === "POST" && path === wallConnectPath) {
      const form = new URLSearchParams(await request.text());
      if (!matchesServerAddress(form.get(wallFormFields.serverUrl) ?? "", origin)) {
        return wallHtml(connectDisplayPage("Enter the HTTPS address of the OpenSkyframe server you opened in this browser.", true), 400);
      }
      if (paired || (display && store.displays.pendingCode(display))) return redirect(wallPairingPath);
      const paused = refusedWhilePaused({ wall: true, page: connectDisplayPage });
      if (paused) return paused;
      const token = randomBytes(32).toString("base64url");
      store.displays.request(digest(token).toString("hex"));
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
      if (!store.displays.approve(form.get("code") ?? "")) {
        return administrationPage(household, { error: "That pairing code is invalid, expired, or already used.", inError: "code" }, 400);
      }
      return redirect("/admin?display=approved");
    }
    const id = Number(form.get("displayId"));
    if (!Number.isSafeInteger(id) || id < 1) return html(adminPage("Invalid wall display", ""), 400);
    store.displays.revoke(id);
    return redirect("/admin");
  }

  function showProfiles(options: { draft?: ProfileDraft; error?: string } = {}, status = 200) {
    const profiles = store.profiles.list();
    return html(profilesPage(profiles, { offered: firstUnusedPaletteKey(profiles), ...options }), status);
  }

  /**
   * The profiles page, the edit form of one profile, and the posts that add a profile and change one. Every request
   * needs the administrator session and is refused without one as calendar settings are.
   */
  async function manageProfiles(request: Request, url: URL) {
    const household = store.household();
    if (!household || !activeSession(request)) return html(adminPage("Administrator access required", ""), 403);
    if (request.method === "GET" && url.pathname === profilesPaths.page) return showProfiles();
    if (request.method === "GET") {
      const profile = store.profiles.find(url.searchParams.get("profile") ?? "");
      return profile ? html(profileEditPage(profile)) : html(missingProfilePage(), 404);
    }
    const form = new URLSearchParams(await request.text());
    const draft = { name: form.get("name") ?? "", colour: form.get("colour") ?? "" };
    if (url.pathname === profilesPaths.page) {
      const paused = refusedWhilePaused({ page: (error) => profilesPage(store.profiles.list(), { offered: firstUnusedPaletteKey(store.profiles.list()), draft, error }) });
      if (paused) return paused;
      const added = store.profiles.add(draft.name, draft.colour);
      if (added.status === "refused") return showProfiles({ draft, error: profileRefusalMessage(added.refusal) }, 400);
      return redirect(profilesPaths.page);
    }
    const id = form.get("profile") ?? "";
    const profile = store.profiles.find(id);
    if (!profile) return html(missingProfilePage(), 404);
    const paused = refusedWhilePaused({ page: (error) => profileEditPage(profile, { draft, error }) });
    if (paused) return paused;
    const changed = store.profiles.change(id, draft.name, draft.colour);
    if (changed.status === "missing") return html(missingProfilePage(), 404);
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
      return administrationPage(household, { error: "Choose a valid calendar visibility and wall editing setting.", inError: "visibility" }, 400);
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
    const keptTypes = new Set(Object.values(stored.regions).flatMap(({ placements }) => placements.map(({ type }) => type)));
    const posted = readPostedDraft(new URLSearchParams(await request.text()), widgetTypes, keptTypes);
    if (posted.status === "refused") return html(refusedDraftPage(posted.sentence), 400);
    const { layout, revision, step, adding } = posted;
    if (step.kind !== "save") {
      const next = applyStep(layout, step, adding, widgetTypes);
      return editorHtml(layoutEditorPage(next.layout, revision, widgetTypes, { error: next.error }), next.error ? 400 : 200);
    }
    const paused = refusedWhilePaused({ page: (error) => layoutEditorPage(layout, revision, widgetTypes, { error }) });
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
    const editor = (layout: LayoutArrangement, revision: string, options: { notice?: EditorNotice; error?: string; pinRefused?: boolean } = {}) =>
      layoutEditorPage(layout, revision, widgetTypes, {
        notice: options.notice, error: options.error,
        wall: { month, draftChanged: !sameArrangement(stored, layout, widgetTypes), pinRefused: options.pinRefused },
      });
    if (request.method === "GET") {
      const notice: EditorNotice | undefined = url.searchParams.get("layout") === "unchanged" ? "unchanged" : undefined;
      return wallHtml(editor(stored, stored.revision, { notice }));
    }
    const form = new URLSearchParams(await request.text());
    // The PIN is read once, and taken out of the draft, which has no such field.
    const typed = form.getAll(wallPinField);
    form.delete(wallPinField);
    const keptTypes = new Set(Object.values(stored.regions).flatMap(({ placements }) => placements.map(({ type }) => type)));
    const posted = typed.length > 1
      ? { status: "refused", sentence: `The draft holds the field “${wallPinField}” more than once.` } as const
      : readPostedDraft(form, widgetTypes, keptTypes);
    if (posted.status === "refused") return wallHtml(refusedDraftPage(posted.sentence, wallLayoutEditorPath), 400);
    const { layout, revision, step, adding } = posted;
    if (step.kind !== "save") {
      const next = applyStep(layout, step, adding, widgetTypes);
      return wallHtml(editor(next.layout, revision, { error: next.error }), next.error ? 400 : 200);
    }
    const paused = refusedWhilePaused({ wall: true, page: (error) => editor(layout, revision, { error }) });
    if (paused) return paused;
    /** The answer to a Save that stores nothing whatever its PIN: the draft is unchanged, stale or does not fit. */
    const answer = (saved: Exclude<LayoutSave, { outcome: "saved" }>) => {
      if (saved.outcome === "unchanged") return redirect(`${wallLayoutEditorPath}?layout=unchanged`);
      if (saved.outcome === "stale") {
        return wallHtml(layoutEditorPage(layout, saved.stored.revision, widgetTypes, {
          notice: "stale", wall: { month, draftChanged: !sameArrangement(saved.stored, layout, widgetTypes) },
        }), 409);
      }
      return wallHtml(editor(layout, revision), 400);
    };
    const foreseen = store.wallLayout.saveOutcome(layout, revision, widgetTypes);
    if (foreseen.outcome !== "saved") return answer(foreseen);
    const authorized = await authorizeWallPin(display, typed[0] ?? "", pin);
    if (authorized !== "authorized") {
      return wallHtml(editor(layout, revision, { error: authorized.refusal, pinRefused: true }), authorized.status, authorized.headers);
    }
    const saved = store.saveWallLayoutAtWall(display, pin, layout, revision, widgetTypes);
    switch (saved.outcome) {
      case "saved": return redirect(wallCalendarPath);
      case "unpaired": return redirect(wallPairingPath);
      case "pin-changed": return store.wallPin.read()
        ? wallHtml(editor(layout, revision, { error: wallPinRefusals.changed.message, pinRefused: true }), wallPinRefusals.changed.status)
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
      return administrationPage(household, { error: wallPinRefusal, wallPinRefused: true }, 400);
    }
    if (!passwordTurn.takeIfFree()) {
      return administrationPage(household, { error: "Another request is in progress. The wall PIN was not changed. Try again.", wallPinRefused: true }, 429);
    }
    try {
      const salt = randomBytes(16);
      const hash = await passwordHash(pins[0], salt, passwordCost);
      store.wallPin.set({ hash: hash.toString("hex"), salt: salt.toString("hex") });
    } finally {
      passwordTurn.pass();
    }
    return redirect("/admin?wallPin=set");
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
    async handle(request: Request) {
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
      if (url.pathname === wallRootPath || url.pathname.startsWith(wallRootPath + "/")) return handleWall(request, url);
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
      if (request.method === "POST" && (url.pathname === "/admin/displays" || url.pathname === "/admin/displays/revoke")) {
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
        const backupNotice = readBackupNotice(url.searchParams);
        return activeSession(request)
          ? administrationPage(household, {
            approved: url.searchParams.get("display") === "approved",
            calendarSaved: url.searchParams.get("calendar") === "saved",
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
    },
    close() {
      closed = true;
      scheduler?.stop();
      store.close();
      releaseDataDirectory();
      log({ step: "stop", outcome: "stopped" });
    },
  };
}

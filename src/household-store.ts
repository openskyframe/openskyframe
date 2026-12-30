import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import * as sqlite from "node:sqlite";
import type { StoredAdministratorPassword } from "./administrator-password.ts";
import { backupDestinationTables, prepareBackupDestinations } from "./backup-destination.ts";
import { backupTables, prepareBackups } from "./backups.ts";
import type { TableDeclaration } from "./credential-registry.ts";
import { holdsTable, type DiagnosticsSectionSource } from "./diagnostics-fields.ts";
import { displayPairingTables, pairedDisplayCount, prepareDisplayPairing } from "./display-pairing.ts";
import { householdDatabaseFile, passesIntegrityCheck, schemaVersionOf, transaction as inTransaction } from "./household-database.ts";
import { householdMigrations, migrateHouseholdDatabase, type Migration } from "./household-migrations.ts";
import { householdProfileTables, prepareHouseholdProfiles, type ProfileDeletionCheck } from "./household-profiles.ts";
import { integrationSecretTables, prepareIntegrationSecretStore } from "./integration-secret-store.ts";
import { supportedNodeRange } from "./node-runtime.ts";
import { prepareProfileFilters, profileFilterTables, profileNamedBy, type ProfileFilterChange } from "./profile-filter.ts";
import type { Period } from "./event-timing.ts";
import type { OperationalLog } from "./operational-log.ts";
import {
  nativeCalendarCounts, nativeCalendarTables, prepareNativeCalendar, type NativeEvent, type NativeRecurrenceException, type SavedNativeEvent, type WallCalendar,
} from "./native-calendar.ts";
import { prepareRecognizedBrowsers, recognizedBrowserTables } from "./recognized-browsers.ts";
import { prepareRecoveryKeyChecks, recoveryKeyCheckTables } from "./recovery-key-check.ts";
import { prepareRestoredRecord, restoredHouseholdTables } from "./restore.ts";
import { prepareUpdateRecords, updateHeld, updateTables } from "./updates.ts";
import { prepareSharedLists, sharedListTables } from "./shared-lists.ts";
import { mealPlanTables, prepareMealPlan, type MealOverlayState, type MealSlotName } from "./meal-plan.ts";
import { assignedChoresReason, choreTables, prepareChores, type ChoreDraft, type CompletionState, type HouseholdToday } from "./chores.ts";
import { prepareWallLayout, wallLayoutTables, type LayoutArrangement, type WallLayout } from "./wall-layout.ts";
import { prepareWallPin, wallPinTables, type StoredWallPin } from "./wall-pin.ts";
import type { WidgetType } from "./wall-widgets.ts";

/** The household's section of diagnostics: its timezone, how many events and series it holds, and its paired wall displays. */
export const householdDiagnostics: DiagnosticsSectionSource = {
  title: "Household",
  read(database) {
    const timezone = holdsTable(database, "household") ? database.prepare("SELECT timezone FROM household WHERE singleton = 1").get()?.timezone : undefined;
    const { events, series } = nativeCalendarCounts(database);
    return [
      { name: "Household timezone", value: typeof timezone === "string" ? timezone : "not claimed" },
      { name: "Events", value: events },
      { name: "Series", value: series },
      { name: "Paired wall displays", value: pairedDisplayCount(database) },
    ];
  },
};

interface Household {
  administrator: StoredAdministratorPassword;
  timezone: string;
}

/**
 * The credential registry: every table of the household database, as the component that owns it declares it. The
 * administrator password hash is a setting to keep, so a restored household signs in with the password it had.
 */
export const credentialRegistry: readonly TableDeclaration[] = [
  {
    table: "household", holds: "secrets", onRestore: "kept", columns: {
      singleton: { kind: "not-a-secret" },
      administrator_hash: { kind: "setting-to-keep" },
      administrator_salt: { kind: "not-a-secret" },
      timezone: { kind: "not-a-secret" },
    },
  },
  ...displayPairingTables,
  ...nativeCalendarTables,
  ...backupTables,
  ...updateTables,
  ...recoveryKeyCheckTables,
  ...backupDestinationTables,
  ...restoredHouseholdTables,
  ...householdProfileTables,
  ...profileFilterTables,
  ...integrationSecretTables,
  ...wallLayoutTables,
  ...sharedListTables,
  ...mealPlanTables,
  ...choreTables,
  ...wallPinTables,
  ...recognizedBrowserTables,
];

/**
 * Fails, in plain words, on a runtime whose database module lacks the online backup function, which copies the
 * household database while the server uses it.
 */
export function requireOnlineBackup(runtime: { backup?: unknown } = sqlite) {
  if (typeof runtime.backup !== "function") {
    throw new Error(`Node.js ${process.versions.node} does not offer SQLite's online backup function, which OpenSkyframe needs. `
      + `Use a Node.js version in ${supportedNodeRange}.`);
  }
}

/**
 * Opens the household database of a data directory: checks the runtime and the file, brings the database to the
 * current schema version with the migrations it lacks, and only then prepares the statements of the modules built
 * on it, which create and alter nothing themselves. At the first start after a restore, the settings to keep that
 * the archive carried are put back into the store that keeps them, as `credentials` declares them. A test stands in
 * for a later build of the server by bringing that build's migrations, and for a component by bringing its tables.
 */
export function openHouseholdStore(
  directory: string,
  { migrations = householdMigrations, log, credentials = credentialRegistry, now = Date.now, profileDeletionChecks = [], databaseWait = 5_000 }: {
    migrations?: readonly Migration[]; log?: OperationalLog; credentials?: readonly TableDeclaration[];
    /** The checks asked before a household profile is deleted, each of which may refuse with a reason. */
    profileDeletionChecks?: readonly ProfileDeletionCheck[];
    /** The clock that pairing codes and recognized browsers expire by and a restore's settings are recorded as put back at. */
    now?: () => number;
    /** How long, in milliseconds, a statement waits while another connection holds the database before it fails. */
    databaseWait?: number;
  } = {},
) {
  requireOnlineBackup();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const dataDirectory = lstatSync(directory);
  if (!dataDirectory.isDirectory() || (dataDirectory.mode & 0o077) !== 0) {
    throw new Error("Use a private data directory with permissions 0700.");
  }

  const path = join(directory, householdDatabaseFile);
  const handle = openSync(path, constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try {
    const file = fstatSync(handle);
    if (!file.isFile() || (file.mode & 0o077) !== 0) {
      throw new Error("Use a regular household database file with permissions 0600.");
    }
  } finally {
    closeSync(handle);
  }

  // Foreign keys are enforced, and said to be: deleting a series removes its recurrence exceptions by the cascade
  // the native calendar declares on them, which a database that does not enforce foreign keys would leave behind.
  const database = new sqlite.DatabaseSync(path, { enableForeignKeyConstraints: true });
  try {
    database.exec(`PRAGMA busy_timeout = ${databaseWait}`);
    migrateHouseholdDatabase(database, migrations, log);
    const read = database.prepare("SELECT administrator_hash, administrator_salt, timezone FROM household WHERE singleton = 1");
    const claim = database.prepare(`
      INSERT INTO household (singleton, administrator_hash, administrator_salt, timezone)
      VALUES (1, ?, ?, ?)
      ON CONFLICT (singleton) DO NOTHING
    `);
    const changePassword = database.prepare("UPDATE household SET administrator_hash = ?, administrator_salt = ? WHERE singleton = 1");
    const quickCheck = database.prepare("PRAGMA quick_check(1)");

    const displays = prepareDisplayPairing(database, now);
    const recognizedBrowsers = prepareRecognizedBrowsers(database, now);
    const nativeCalendar = prepareNativeCalendar(database);
    const backups = prepareBackups(database);
    const updates = prepareUpdateRecords(database);
    const recoveryKeyChecks = prepareRecoveryKeyChecks(database);
    const backupDestinations = prepareBackupDestinations(database);
    const restored = prepareRestoredRecord(database);
    // Chores refuse the deletion of a profile while a chore that is not archived is assigned to it, and keep its name
    // as text on what is left of its chores when it is deleted: both in the transaction that deletes.
    const chores = prepareChores(database);
    const choresInTheWay: ProfileDeletionCheck = (profile) => {
      const assigned = chores.assignedTo(profile.id);
      return assigned.length ? assignedChoresReason(profile.name, assigned.map(({ title }) => title)) : undefined;
    };
    const profiles = prepareHouseholdProfiles(database, [choresInTheWay, ...profileDeletionChecks], [chores.keepNameOf]);
    const profileFilters = prepareProfileFilters(database);
    const integrationSecrets = prepareIntegrationSecretStore(database, directory);
    const wallLayout = prepareWallLayout(database);
    const sharedLists = prepareSharedLists(database);
    const mealPlan = prepareMealPlan(database);
    const wallPin = prepareWallPin(database);
    restored.putSettingsBack(credentials, directory, now());

    const transaction = <Result>(mode: "DEFERRED" | "IMMEDIATE", operation: () => Result) => inTransaction(database, mode, operation);

    /**
     * The event as a paired wall display may see it. The caller has found the display paired, in the same
     * transaction. A series is read with the recurrence exception of the occurrence asked about, when it has one:
     * the date is the one that identifies the occurrence.
     */
    function readEventForPairedDisplay(id: string, occurrenceDate?: string | null) {
      const policy = nativeCalendar.settings();
      if (policy.visibility !== "public") return { status: "restricted" } as const;
      const canEdit = nativeCalendar.wallCanEdit(policy);
      const stored = nativeCalendar.findEvent(id);
      if (!stored) return { status: "missing", canEdit } as const;
      const exception = stored.recurrence && occurrenceDate ? nativeCalendar.findException(id, occurrenceDate) : undefined;
      const event: SavedNativeEvent = exception ? { ...stored, exceptions: [exception] } : stored;
      return { status: "visible", event, canEdit, profiles: profiles.list() } as const;
    }

    function readWallEvent(display: string, id: string, occurrenceDate?: string | null) {
      return displays.paired(display) ? readEventForPairedDisplay(id, occurrenceDate) : { status: "unpaired" } as const;
    }

    function changeWallEvent(display: string, id: string, applyChange: () => boolean, assigns: readonly string[] = []) {
      // Pairing, permissions, the revision check and the profiles the change assigns stay in the same transaction as
      // the change.
      return transaction("IMMEDIATE", () => {
        const access = readWallEvent(display, id);
        if (access.status === "unpaired" || access.status === "restricted" || !access.canEdit) {
          return { status: "denied" } as const;
        }
        if (access.status === "missing") return access;
        if (!assigns.every((profile) => access.profiles.some((stored) => stored.id === profile))) {
          return { status: "removed profile", profiles: access.profiles } as const;
        }
        return applyChange() ? { status: "applied" } as const : { status: "stale", event: access.event } as const;
      });
    }

    return {
      displays,
      nativeCalendar,
      backups,
      updates,
      recoveryKeyChecks,
      backupDestinations,
      /** The household profiles, which administration keeps. */
      profiles,
      /**
       * The integration secret store, for server code alone: it refuses, in plain words, when its key file is there
       * and any account but the server's may read it. Nothing else of the household store depends on it.
       */
      integrationSecrets() {
        return integrationSecrets.open();
      },
      /** The household's layout of the wall display, which administration changes. */
      wallLayout,
      /**
       * Saves a layout from the layout editor, held at the revision given: the comparison with the stored layout,
       * the check that it fits and the write are one transaction.
       */
      saveWallLayout(layout: LayoutArrangement, heldRevision: string, registry: readonly WidgetType[]) {
        return transaction("IMMEDIATE", () => wallLayout.save(layout, heldRevision, registry));
      },
      /** The wall PIN's record, which administration sets, changes and removes. */
      wallPin,
      /**
       * Saves a layout from the layout editor at a wall display, whose wall PIN was found to be the one given: the
       * pairing check, the check that the wall PIN is still that one, the comparison with the stored layout, the
       * check that it fits and the write are one transaction. A wall display no longer paired, or a wall PIN removed
       * or changed meanwhile, stores nothing.
       */
      saveWallLayoutAtWall(display: string, checkedPin: StoredWallPin, layout: LayoutArrangement, heldRevision: string, registry: readonly WidgetType[]) {
        return transaction("IMMEDIATE", () => {
          if (!displays.paired(display)) return { outcome: "unpaired" } as const;
          const current = wallPin.read();
          if (current?.hash !== checkedPin.hash || current.salt !== checkedPin.salt) return { outcome: "pin-changed" } as const;
          return wallLayout.save(layout, heldRevision, registry);
        });
      },
      /** Turns calendar-only mode on or off: the comparison with the stored state and the write are one transaction. */
      switchCalendarOnly(on: boolean) {
        return transaction("IMMEDIATE", () => wallLayout.switchCalendarOnly(on));
      },
      /** That this household was restored from a backup archive, which other components read. */
      restored,
      /**
       * Whether writes are paused: true while the update hold of an update under way is in the data directory.
       * Every request that would change stored data asks it, and so does background work before it writes. It is
       * asked each time, so the hold's removal is seen on the next write without a restart.
       */
      writesPaused() {
        return updateHeld(directory);
      },
      /** Whether the household database passes its full integrity check. */
      passesIntegrityCheck() {
        return passesIntegrityCheck(database);
      },
      /**
       * Copies the household database to a file with the online backup facility, through this connection: household
       * writes go on while it runs, and the copy holds what was committed when it ends.
       */
      copyDatabase(to: string) {
        return sqlite.backup(database, to);
      },
      /**
       * The calendar of a period as a paired wall display sees it, the layout, the authorized view of each period the
       * layout's widgets ask for, and the event asked about, all read in one transaction, so that the widgets show
       * nothing the calendar beside them does not. Only a calendar that shows full details is handed the household's
       * profiles, and with them the display's profile filter, which a household without profiles has no bar to change:
       * no other calendar shows any profile or obeys the filter. The widgets' views are handed them as the calendar is.
       * With them, whether the meal overlay is shown, and when it is, the filled meal slots of the period, which no
       * calendar visibility, profile filter or wall editing permission governs.
       */
      readWallCalendar(
        display: string, period: Period, eventId: string | null, occurrenceDate: string | null,
        widgetPeriods: (layout: WallLayout) => readonly Period[] = () => [],
      ) {
        return transaction("DEFERRED", () => {
          const id = displays.pairedId(display);
          if (id === undefined) return undefined;
          const calendar = nativeCalendar.wallView(period);
          const showsDetails = nativeCalendar.settings().visibility === "public";
          const listed = showsDetails ? profiles.list() : [];
          const filter = listed.length ? profileFilters.read(id) : undefined;
          // The widgets' calendars are handed the same profiles and filter, so that they show what the calendar does.
          const withProfiles = (read: WallCalendar): WallCalendar => filter ? { ...read, profiles: listed, filter } : read;
          const layout = wallLayout.read();
          const mealOverlayShown = mealPlan.overlayShown();
          return {
            calendar: withProfiles(calendar),
            meals: mealOverlayShown ? mealPlan.filledSlots(period.firstDate, period.lastDate) : undefined,
            layout,
            widgetCalendars: widgetPeriods(layout).map((asked) => ({ period: asked, calendar: withProfiles(nativeCalendar.wallView(asked)) })),
            event: eventId === null ? undefined : readEventForPairedDisplay(eventId, occurrenceDate),
          };
        });
      },
      /**
       * The household's shared lists as the lists widget reads them, beside the calendar a paired wall display was
       * found to see: every list with its count of unchecked items, and one list with its items.
       */
      sharedLists: { lists: () => sharedLists.lists(), find: (id: string) => sharedLists.find(id) },
      /**
       * The household's shared lists and the layout their pages are drawn in, as a paired wall display may see them,
       * or nothing when the display is not paired. With a list's identity, that list too, which is absent when there
       * is no such list.
       */
      readWallLists(display: string, listId?: string) {
        return transaction("DEFERRED", () => {
          if (!displays.paired(display)) return undefined;
          return { lists: sharedLists.lists(), layout: wallLayout.read(), list: listId === undefined ? undefined : sharedLists.find(listId) };
        });
      },
      /**
       * The week of the meal plan that contains a date and the layout its page is drawn in, as a paired wall display
       * may see them, or nothing when the display is not paired.
       */
      readWallMealWeek(display: string, date: string) {
        return transaction("DEFERRED", () => displays.paired(display) ? { week: mealPlan.week(date), layout: wallLayout.read() } : undefined);
      },
      /** The household's meal plan as the meals widget reads it, beside the calendar a paired wall display was found to see. */
      plannedMeals: { filledSlots: (first: string, last: string) => mealPlan.filledSlots(first, last) },
      /** One meal slot as it is stored now, as a paired wall display may see it, or nothing when the display is not paired. */
      readWallMealSlot(display: string, date: string, slot: MealSlotName) {
        return transaction("DEFERRED", () => displays.paired(display) ? mealPlan.slot(date, slot) : undefined);
      },
      /** Saves a meal slot for a paired wall display: the pairing check, the revision check and the change are one transaction. */
      saveWallMealSlot(display: string, date: string, slot: MealSlotName, revision: string, typed: string) {
        return transaction("IMMEDIATE", () => displays.paired(display) ? mealPlan.save(date, slot, revision, typed) : { status: "unpaired" } as const);
      },
      /**
       * The household's chore definitions, which administration keeps, after catching up to the household date given:
       * reading them, adding one, editing one, archiving one, reading the overdue occurrences, skipping and undoing a
       * skip, and reading history are each one transaction with the catching up.
       */
      chores: {
        definitions(today: string) {
          return transaction("IMMEDIATE", () => chores.definitions(today, updateHeld(directory)));
        },
        create(draft: ChoreDraft, today: string) {
          return transaction("IMMEDIATE", () => chores.create(draft, today, profiles.list().map(({ id }) => id)));
        },
        archive(id: string, today: string) {
          return transaction("IMMEDIATE", () => chores.archive(id, today));
        },
        edit(id: string, revision: string, draft: ChoreDraft, today: string) {
          return transaction("IMMEDIATE", () => chores.edit(id, revision, draft, today, profiles.list().map(({ id: profile }) => profile)));
        },
        overdue(today: string) {
          return transaction("IMMEDIATE", () => chores.overdue(today, updateHeld(directory)));
        },
        skip(definition: string, date: string, today: string, instant: number) {
          return transaction("IMMEDIATE", () => chores.skip(definition, date, today, instant));
        },
        skipAll(definition: string, today: string, instant: number) {
          return transaction("IMMEDIATE", () => chores.skipAll(definition, today, instant));
        },
        unskip(definition: string, date: string, today: string) {
          return transaction("IMMEDIATE", () => chores.unskip(definition, date, today));
        },
        history(month: string, narrowing: { definition?: string }, today: string) {
          return transaction("IMMEDIATE", () => chores.history(month, narrowing, today, updateHeld(directory)));
        },
      },
      /**
       * The chore occurrences a paired wall display shows on the household's current date, after catching up to it
       * unless writes are paused, the household profiles they are grouped and filtered by, and the layout its page is
       * drawn in, or nothing when the display is not paired.
       */
      readWallChores(display: string, household: HouseholdToday) {
        return transaction("IMMEDIATE", () => displays.paired(display)
          ? { occurrences: chores.shown(household, updateHeld(directory)), profiles: profiles.list(), layout: wallLayout.read() } : undefined);
      },
      /**
       * The household's chores as the chores widget reads them, beside the calendar a paired wall display was found to
       * see: the household profiles, and the occurrences shown on the household's current date, after catching up to it
       * unless writes are paused.
       */
      choresShown: {
        profiles: () => profiles.list(),
        shown: (household: HouseholdToday) => transaction("IMMEDIATE", () => chores.shown(household, updateHeld(directory))),
      },
      /**
       * Gives a chore occurrence a completion state for a paired wall display: the pairing check, the catching up and
       * the change are one transaction.
       */
      setWallChoreCompletion(display: string, definition: string, date: string, state: CompletionState, household: HouseholdToday, instant: number) {
        return transaction("IMMEDIATE", () => displays.paired(display)
          ? chores.setCompletion(definition, date, state, household, instant) : { status: "unpaired" } as const);
      },
      /**
       * Shows or hides the meal overlay for the household, for a paired wall display: the pairing check, the comparison
       * with the stored state and the change are one transaction.
       */
      showWallMealOverlay(display: string, state: MealOverlayState) {
        return transaction("IMMEDIATE", () => displays.paired(display) ? mealPlan.showOverlay(state) : { status: "unpaired" } as const);
      },
      /**
       * Makes a change to the shared lists for a paired wall display: creating a list, adding, checking, unchecking,
       * editing, moving or removing items, renaming or deleting a list. The pairing check and the change are one
       * transaction, so a display whose pairing was revoked changes nothing, and is answered `unpaired`. A change
       * from a form or a page that held a revision of the list checks it in the same transaction.
       */
      forPairedDisplay<Result>(display: string, change: (lists: typeof sharedLists) => Result) {
        return transaction("IMMEDIATE", () => displays.paired(display) ? change(sharedLists) : { status: "unpaired" } as const);
      },
      /**
       * Changes a paired wall display's profile filter. A change that names a profile the household does not have, or
       * any change while the household has no profiles, stores nothing. Neither wall editing permission nor the calendar's visibility is asked: the filter is what one
       * display shows, not the calendar.
       */
      changeWallProfileFilter(display: string, change: ProfileFilterChange) {
        return transaction("IMMEDIATE", () => {
          const id = displays.pairedId(display);
          if (id === undefined) return { status: "unpaired" } as const;
          // A household with no profiles has no filter bar, so nothing it could store would be seen or undone.
          const stored = profiles.list();
          const named = profileNamedBy(change);
          if (!stored.length || (named !== undefined && !stored.some(({ id: profile }) => profile === named))) {
            return { status: "refused" } as const;
          }
          profileFilters.change(id, change);
          return { status: "changed" } as const;
        });
      },
      readWallEvent(display: string, id: string, occurrenceDate: string | null) {
        return transaction("DEFERRED", () => readWallEvent(display, id, occurrenceDate));
      },
      createWallEvent(display: string, event: NativeEvent) {
        // Keep permission checks and insertion together if another server uses this datastore.
        return transaction("IMMEDIATE", () =>
          !displays.paired(display) || !nativeCalendar.wallCanEdit()
            ? "denied"
            : nativeCalendar.createEvent(event) ? "saved" : "conflict",
        );
      },
      updateWallEvent(display: string, event: NativeEvent, revision: string) {
        return changeWallEvent(display, event.id, () => nativeCalendar.updateEvent(event, revision));
      },
      deleteWallEvent(display: string, id: string, revision: string) {
        return changeWallEvent(display, id, () => nativeCalendar.deleteEvent(id, revision));
      },
      /**
       * Changes or cancels one occurrence of a series that is at the revision given. The caller found the
       * occurrence in the series at that revision, and a series has one revision for itself and every occurrence,
       * so the occurrence is still there when the revision is.
       */
      changeWallOccurrence(display: string, seriesId: string, revision: string, exception: NativeRecurrenceException) {
        return changeWallEvent(display, seriesId, () => nativeCalendar.saveException(seriesId, revision, exception));
      },
      /**
       * Stores a series edit of an event that is at the revision given, and removes the recurrence exceptions on
       * the dates the edit left unmatched. The caller found them at that revision, and a series has one revision
       * for itself and every occurrence, so they are still what the edit leaves unmatched when the revision is. The
       * caller found the profiles the edit assigns too, but waited for the administrator password since, so they
       * are looked for again here: a profile deleted meanwhile is answered with the profiles there are now.
       */
      editWallSeries(display: string, event: NativeEvent, revision: string, unmatchedDates: readonly string[]) {
        return changeWallEvent(display, event.id, () => nativeCalendar.saveSeriesEdit(event, revision, unmatchedDates), event.profiles);
      },
      /**
       * Deletes a profile unless a check refuses, in one transaction. When it was the last profile, every wall
       * display's hidden "No profile" goes with it: with no profiles there is no filter bar to show those events
       * again, and a profile added later would bring the bar back with them still hidden.
       */
      deleteProfile(id: string) {
        return transaction("IMMEDIATE", () => {
          const deleted = profiles.delete(id);
          if (deleted.status === "deleted" && !profiles.list().length) profileFilters.showNoProfileEverywhere();
          return deleted;
        });
      },
      /**
       * A profile as its deletion confirmation shows it: how many single events, series and changed occurrences it
       * is assigned to, and the reasons the checks give for not deleting it now. Nothing when it is not there.
       */
      readProfileDeletion(id: string) {
        return transaction("DEFERRED", () => {
          const profile = profiles.find(id);
          return profile && { profile, assigned: nativeCalendar.profileAssignments(id), refusals: profiles.deletionRefusals(profile) };
        });
      },
      /**
       * The schema version, read from the database file now and given only when the database passes its quick
       * check. It throws when the file cannot be read or the check finds a fault, which is what makes the
       * server's health failing.
       */
      checkedSchemaVersion() {
        const schemaVersion = schemaVersionOf(database);
        const { quick_check: found } = quickCheck.get() ?? {};
        if (!Number.isInteger(schemaVersion) || found !== "ok") throw new Error("The household database failed its quick check.");
        return schemaVersion;
      },
      household(): Household | undefined {
        const row = read.get();
        if (!row) return undefined;
        const { administrator_hash: passwordHash, administrator_salt: salt, timezone } = row;
        if (typeof passwordHash !== "string" || typeof salt !== "string" || typeof timezone !== "string") {
          throw new Error("The household administrator record is invalid.");
        }
        return { administrator: { passwordHash, salt }, timezone };
      },
      /** Whether a hash is that of the valid token of a recognized browser. */
      recognizesBrowser(tokenHash: string) {
        return recognizedBrowsers.recognizes(tokenHash);
      },
      /**
       * Makes a browser recognized by the hash of a token issued now. A token it was issued in place of stays valid
       * until this one is presented.
       */
      recognizeBrowser(tokenHash: string) {
        transaction("IMMEDIATE", () => recognizedBrowsers.store(tokenHash));
      },
      /** Withdraws a recognized browser's token, once the token issued in its place has been presented. */
      withdrawReplacedBrowserToken(tokenHash: string) {
        recognizedBrowsers.remove(tokenHash);
      },
      claim({ administrator, timezone }: Household) {
        return claim.run(administrator.passwordHash, administrator.salt, timezone).changes === 1;
      },
      /**
       * Stores a new administrator password in place of the old one, its hash and salt in one step, and leaves the rest
       * of the household as it is. It gives false, and stores nothing, when the household is not claimed. Whoever
       * changes it also sees to what the old password opened: a running server's administrator sessions.
       */
      changeAdministratorPassword({ passwordHash, salt }: StoredAdministratorPassword) {
        return changePassword.run(passwordHash, salt).changes === 1;
      },
      close() { database.close(); },
    };
  } catch (error) {
    database.close();
    throw error;
  }
}

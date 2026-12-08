import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { adminPage, householdPage, setupPage, signInPage } from "./admin-view.ts";
import { calendarDateFormat, calendarMonth } from "./calendar-date.ts";
import { snapshotLifetime } from "./browser/calendar-snapshot.ts";
import type { SnapshotEventState, SnapshotReply } from "./browser/snapshot-reply.ts";
import {
  changeScopes, newWallEventPath, occurrenceParameter, scopeParameter, wallCalendarPath, wallCalendarUrl, wallConnectPath,
  wallEventDeletePath, wallEventDetailsPath, wallEventEditPath, wallEventsPath, wallPairingPath, wallPairingStatusPath, wallRootPath,
  wallScriptPath, wallSnapshotPath, wallSnapshotWorkerPath,
} from "./browser/wall-addresses.ts";
import { wallFormFields, wallHooks } from "./browser/wall-markup.ts";
import {
  editEventPage, editOccurrencePage, isEventRequestId, newEventPage, occurrenceFields, readEventFields, savedEventFields,
  validateEvent, wallEventDeletionPage, wallEventDetailsPage, type EventView, type OccurrenceView,
} from "./event-editor.ts";
import { occurrenceOn, supportsEventEditing } from "./event-timing.ts";
import { administratorPasswordLength, householdTimezones, validAdministratorPasswordLength } from "./household.ts";
import { openHouseholdStore } from "./household-store.ts";
import { disconnectedMonthPage, monthPage, monthPeriod, wallMonth, type EventReceiptKind } from "./month-view.ts";
import { isCalendarVisibility } from "./native-calendar.ts";
import { connectDisplayPage, waitingForDisplayApprovalPage, wallScript } from "./wall-view.ts";
import { wallSnapshotWorker } from "./wall-snapshot-worker.ts";

const snapshotWorker = wallSnapshotWorker(disconnectedMonthPage, [
  "/", wallPairingPath, wallCalendarPath, newWallEventPath, wallEventDetailsPath, wallEventEditPath, wallEventDeletePath,
]);

const headers = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
};

function html(body: string, status = 200, pageHeaders: Record<string, string> = {}) {
  return new Response(body, { status, headers: { ...headers, "Content-Type": "text/html; charset=utf-8", ...pageHeaders } });
}

const wallScriptHash = createHash("sha256").update(wallScript).digest("base64");

function wallHtml(body: string, status = 200) {
  return html(body, status, {
    "Content-Security-Policy": headers["Content-Security-Policy"] + `; script-src 'self' 'sha256-${wallScriptHash}'; connect-src 'self'; worker-src 'self'`,
  });
}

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

function passwordHash(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 }, (error, hash) => {
      if (error) reject(error);
      else resolve(hash);
    });
  });
}

export function openAdministration({ directory, origin }: { directory: string; origin: string }) {
  const store = openHouseholdStore(directory);
  let setupCode = store.household() ? undefined : randomBytes(18).toString("base64url");
  let checkingPassword = false;
  const sessions = new Map<string, number>();
  const eventReceipts = new Map<string, { display: string; expires: number; kind: EventReceiptKind }>();
  const sessionCookie = "__Host-openskyframe-admin";
  const displayCookie = "__Host-openskyframe-wall";
  const sessionDuration = 8 * 60 * 60;
  const displayCookieDuration = 365 * 24 * 60 * 60;

  function activeSession(request: Request) {
    const id = credentialHash(request, sessionCookie);
    return id !== undefined && (sessions.get(id) ?? 0) > Date.now();
  }

  async function claim(request: Request) {
    if (store.household()) {
      return html(adminPage("Installation already claimed", '<p><a href="/sign-in">Sign in</a></p>'), 409);
    }
    const { setupCode: submittedCode = "", password = "", timezone = "" } = Object.fromEntries(new URLSearchParams(await request.text()));
    if (!setupCode || !timingSafeEqual(digest(setupCode), digest(submittedCode))) {
      return html(setupPage("Enter the one-time setup code shown on the server console."), 400);
    }
    if (!validAdministratorPasswordLength(password) || !householdTimezones.includes(timezone)) {
      const { min, max } = administratorPasswordLength;
      return html(setupPage(`Use a password of ${min} to ${max} characters and choose a household timezone.`), 400);
    }
    if (checkingPassword) return html(setupPage("Another setup request is in progress. Try again."), 429);

    checkingPassword = true;
    try {
      const salt = randomBytes(16);
      const hash = await passwordHash(password, salt);
      const claimed = store.claim({ administrator: { passwordHash: hash.toString("hex"), salt: salt.toString("hex") }, timezone });
      if (!claimed) {
        return html(adminPage("Installation already claimed", '<p><a href="/sign-in">Sign in</a></p>'), 409);
      }
      setupCode = undefined;
      return redirect("/sign-in");
    } finally {
      checkingPassword = false;
    }
  }

  async function signIn(request: Request) {
    const administrator = store.household()?.administrator;
    if (!administrator) return redirect("/setup");
    const password = new URLSearchParams(await request.text()).get("password") ?? "";
    if (!validAdministratorPasswordLength(password)) return html(signInPage("The password is incorrect."), 401);
    if (checkingPassword) return html(signInPage("Another request is in progress. Try again."), 429);

    checkingPassword = true;
    try {
      const hash = await passwordHash(password, Buffer.from(administrator.salt, "hex"));
      if (!timingSafeEqual(hash, Buffer.from(administrator.passwordHash, "hex"))) {
        return html(signInPage("The password is incorrect."), 401);
      }
      const now = Date.now();
      for (const [id, expiry] of sessions) {
        if (expiry <= now) sessions.delete(id);
      }
      const previousSession = credentialHash(request, sessionCookie);
      if (previousSession) sessions.delete(previousSession);
      const token = randomBytes(32).toString("base64url");
      sessions.set(digest(token).toString("hex"), now + sessionDuration * 1000);
      return redirect("/admin", cookie(sessionCookie, token, sessionDuration));
    } finally {
      checkingPassword = false;
    }
  }

  function unavailableEvent(title: string, status: number, month: string) {
    return wallHtml(adminPage(title, `<a href="${wallCalendarUrl(month)}">Return to calendar</a>`, wallScriptPath), status);
  }

  function restrictedEvent(month: string) {
    return unavailableEvent("Event details are unavailable", 403, month);
  }

  function missingEvent(month: string) {
    return unavailableEvent("Event no longer available", 404, month);
  }

  function readOnlyCalendar(month: string) {
    return html(adminPage("Calendar is read-only", `<p><a href="${wallCalendarUrl(month)}">Return to calendar</a></p>`), 403);
  }

  // Returns the calendar address that shows the display its receipt once.
  function issueEventReceipt(display: string, month: string, kind: EventReceiptKind) {
    const now = Date.now();
    for (const [token, receipt] of eventReceipts) {
      if (receipt.expires <= now) eventReceipts.delete(token);
    }
    const token = randomUUID();
    eventReceipts.set(token, { display, expires: now + 60_000, kind });
    return `${wallCalendarUrl(month)}&saved=${token}`;
  }

  async function createWallEvent(request: Request, url: URL, display: string, timezone: string) {
    const today = calendarDateFormat(timezone).format(new Date());
    const form = request.method === "POST" ? new URLSearchParams(await request.text()) : undefined;
    const month = calendarMonth(form ? form.get(wallFormFields.month) : url.searchParams.get("month"), today);
    if (!store.displays.paired(display) || !store.nativeCalendar.wallCanEdit()) return readOnlyCalendar(month);

    if (!form) {
      const date = today.startsWith(month) ? today : month + "-01";
      const fields = readEventFields(new URLSearchParams({
        requestId: randomUUID(), kind: "timed", date,
        startsAt: date + "T09:00", endsAt: date + "T10:00",
      }), timezone);
      return wallHtml(newEventPage(fields, month));
    }

    const fields = readEventFields(form, timezone);
    const validated = validateEvent(fields, timezone);
    if ("error" in validated) {
      if (!isEventRequestId(fields.requestId)) fields.requestId = randomUUID();
      return wallHtml(newEventPage(fields, month, validated.error), 400);
    }

    const { event, calendarDate } = validated;
    const result = store.createWallEvent(display, event);
    if (result === "denied") return readOnlyCalendar(month);
    if (result === "conflict") {
      fields.requestId = randomUUID();
      return wallHtml(newEventPage(fields, month,
        "This form already saved a different event. Review the details before saving again."), 409);
    }
    return redirect(issueEventReceipt(display, calendarDate.slice(0, 7), "saved"));
  }

  type WallEventAccess = ReturnType<typeof store.readWallEvent>;
  type StoredWallEvent = Exclude<WallEventAccess, { status: "unpaired" | "restricted" }>;
  /** A visible series is read with the occurrence that was asked about. A single event has none. */
  type ReadableWallEvent = StoredWallEvent & { occurrence?: EventView["occurrence"] };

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
  type WallEventChange = ReturnType<typeof store.updateWallEvent>;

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
    // Issues the receipt for an applied change and sends the display to the calendar that shows it.
    respondWithReceipt(month: string, kind: EventReceiptKind): Response;
  }

  async function openSavedWallEvent(
    request: Request, url: URL, display: string, timezone: string,
    respond: (opened: SavedEventRequest, access: ReadableWallEvent) => Response,
  ) {
    const month = calendarMonth(url.searchParams.get("month"), calendarDateFormat(timezone).format(new Date()));
    const id = url.searchParams.get("event") ?? "";
    const form = request.method === "POST" ? new URLSearchParams(await request.text()) : undefined;
    const acceptsJson = request.headers.get("accept") === "application/json";
    const occurrenceDate = url.searchParams.get(occurrenceParameter);
    const scopes = form ? form.getAll(wallFormFields.scope) : url.searchParams.getAll(scopeParameter);
    const scope = scopes.length === 1 ? scopes[0] : null;
    const access = withOccurrence(store.readWallEvent(display, id, occurrenceDate), occurrenceDate);
    if (access.status === "unpaired") return form ? restrictedEvent(month) : redirect(wallPairingPath);
    if (access.status === "restricted") return restrictedEvent(month);
    return respond({
      display, timezone, month, id, occurrenceDate, scope, form,
      respondWithReceipt(receiptMonth, kind) {
        const location = issueEventReceipt(display, receiptMonth, kind);
        return acceptsJson ? Response.json({ location }, { headers }) : redirect(location);
      },
    }, access);
  }

  function showWallEvent({ timezone, month }: SavedEventRequest, access: ReadableWallEvent) {
    return access.status === "visible"
      ? wallHtml(wallEventDetailsPage({ event: access.event, householdTimezone: timezone, month, occurrence: access.occurrence }, access.canEdit))
      : missingEvent(month);
  }

  /**
   * A route that changes a single event, or one occurrence of a series. The scope of a change to a series is
   * chosen before its form opens, so a request about an occurrence says which it is: exactly `occurrence` reaches
   * the occurrence's own form, and exactly `series` the entire series, which is not changed or deleted here yet.
   * A request about an occurrence that names neither asks about nothing there is, and is answered as missing.
   * A single event is its own occurrence, and whatever scope the request names is ignored.
   */
  function changingWallEvent(
    respond: (opened: SavedEventRequest, current: EventView) => Response,
    respondForOccurrence: (opened: SavedEventRequest, current: OccurrenceView) => Response,
  ) {
    return (opened: SavedEventRequest, access: ReadableWallEvent) => {
      const { timezone, month } = opened;
      if (!access.canEdit) return readOnlyCalendar(month);
      if (access.status === "missing") return missingEvent(month);
      const current = { event: access.event, householdTimezone: timezone, month };
      if (!access.occurrence) return respond(opened, current);
      if (opened.scope === changeScopes.occurrence) return respondForOccurrence(opened, { ...current, occurrence: access.occurrence });
      if (opened.scope !== changeScopes.series) return missingEvent(month);
      return wallHtml(adminPage("Changes to an entire series are unavailable", `
        <p>An entire series cannot be changed or deleted here yet.</p>
        <a href="${wallCalendarUrl(month)}">Return to calendar</a>`, wallScriptPath), 409);
    };
  }

  // The response to a change the store did not apply, given how this route shows an event that changed since it was read.
  function refusedChange(result: WallEventChange, current: EventView, staleRevision: (current: EventView) => Response) {
    if (result.status === "denied") return readOnlyCalendar(current.month);
    if (result.status === "missing") return missingEvent(current.month);
    if (result.status === "stale") return staleRevision({ ...current, event: result.event });
    return undefined;
  }

  /**
   * The response to a change to an occurrence that the store did not apply. A series that changed since it was read
   * is read again, with the occurrence as it is now: it may have been changed, or cancelled, since.
   */
  function refusedOccurrenceChange(
    result: WallEventChange, { display, timezone, month, id, occurrenceDate }: SavedEventRequest,
    staleRevision: (current: OccurrenceView) => Response,
  ) {
    if (result.status === "denied") return readOnlyCalendar(month);
    if (result.status === "missing") return missingEvent(month);
    if (result.status !== "stale") return undefined;
    const access = store.readWallEvent(display, id, occurrenceDate);
    if (access.status === "unpaired" || access.status === "restricted") return restrictedEvent(month);
    if (!access.canEdit) return readOnlyCalendar(month);
    const date = occurrenceDate ?? "";
    const occurrence = access.status === "visible" ? occurrenceOn(access.event, date) : undefined;
    if (access.status === "missing" || !occurrence) return missingEvent(month);
    return staleRevision({ event: access.event, householdTimezone: timezone, month, occurrence: { date, ...occurrence } });
  }

  /** Cancels one occurrence: the series is otherwise untouched, and no password is asked for. */
  const cancelWallOccurrence = (opened: SavedEventRequest, current: OccurrenceView) => {
    const { display, id, month, form, respondWithReceipt } = opened;
    if (!form) return wallHtml(wallEventDeletionPage(current));
    const revision = form.get(wallFormFields.revision) ?? "";
    const staleRevision = (changed: OccurrenceView) => wallHtml(wallEventDeletionPage(changed, { stale: true }), 409);
    if (revision !== current.event.revision) return staleRevision(current);
    const result = store.changeWallOccurrence(display, id, revision, { occurrenceDate: current.occurrence.date });
    return refusedOccurrenceChange(result, opened, staleRevision) ?? respondWithReceipt(month, "occurrence cancelled");
  };

  /** Changes one occurrence to a complete replacement. Its event type and its event timezone stay the series'. */
  const editWallOccurrence = (opened: SavedEventRequest, current: OccurrenceView) => {
    const { display, timezone, id, form, respondWithReceipt } = opened;
    const { event, occurrence } = current;
    if (!form) return wallHtml(editOccurrencePage(occurrenceFields(current), current));

    const fields = { ...readEventFields(form, timezone), kind: event.kind, timezone: event.timezone ?? timezone };
    const revision = form.get(wallFormFields.revision) ?? "";
    const staleRevision = (changed: OccurrenceView) => wallHtml(editOccurrencePage(fields, changed, {
      error: "Another wall display changed this series. Review the current occurrence before saving your changes.",
      showCurrent: true,
    }), 409);
    if (revision !== event.revision) return staleRevision(current);
    // The form was filled from the occurrence as it is now, at the revision just checked, and is read with it.
    const validated = validateEvent(fields, timezone, event, occurrence);
    if ("error" in validated) return wallHtml(editOccurrencePage(fields, current, { error: validated.error }), 400);
    const { startsAt, endsAt, title, notes, location } = validated.event;
    const receiptMonth = validated.calendarDate.slice(0, 7);
    // Saving an unchanged occurrence stores nothing: the occurrence keeps following the series, or stays the
    // replacement it already is, and the series' revision is what it was.
    const shown = occurrence.replacement ?? event;
    const unchanged = startsAt === occurrence.startsAt && endsAt === occurrence.endsAt
      && title === shown.title && notes === shown.notes && location === shown.location;
    if (unchanged) return respondWithReceipt(receiptMonth, "occurrence saved");
    const result = store.changeWallOccurrence(display, id, revision, {
      occurrenceDate: occurrence.date, replacement: { startsAt, endsAt, title, notes, location },
    });
    return refusedOccurrenceChange(result, opened, staleRevision) ?? respondWithReceipt(receiptMonth, "occurrence saved");
  };

  const deleteWallEvent = changingWallEvent(({ display, id, month, form, respondWithReceipt }, current) => {
    if (!form) return wallHtml(wallEventDeletionPage(current));
    const result = store.deleteWallEvent(display, id, form.get(wallFormFields.revision) ?? "");
    return refusedChange(result, current, (changed) => wallHtml(wallEventDeletionPage(changed, { stale: true }), 409))
      ?? respondWithReceipt(month, "deleted");
  }, cancelWallOccurrence);

  const editWallEvent = changingWallEvent(({ display, timezone, month, form, respondWithReceipt }, current) => {
    if (!supportsEventEditing(current.event)) {
      return wallHtml(adminPage("Editing unavailable", `
        <p>This all-day event spans several days.</p>
        <a href="${wallCalendarUrl(month)}">Return to calendar</a>`, wallScriptPath), 409);
    }
    if (!form) return wallHtml(editEventPage(savedEventFields(current.event, timezone), current));

    const fields = readEventFields(form, timezone);
    const revision = form.get(wallFormFields.revision) ?? "";
    const staleRevision = (changed: EventView) => wallHtml(editEventPage(fields, changed, {
      error: "Another wall display changed this event. Review the current event before saving your changes.",
      showCurrent: true,
    }), 409);
    if (revision !== current.event.revision) return staleRevision(current);
    const validated = validateEvent(fields, timezone, current.event);
    if ("error" in validated) return wallHtml(editEventPage(fields, current, { error: validated.error }), 400);
    const result = store.updateWallEvent(display, validated.event, revision);
    return refusedChange(result, current, staleRevision) ?? respondWithReceipt(validated.calendarDate.slice(0, 7), "saved");
  }, editWallOccurrence);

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
    if (openingCalendar || refreshingSnapshot || creatingEvent || savedEventHandler) {
      if (!household || !paired) {
        if (household && display && !store.displays.pendingCode(display)
          && request.method === "GET" && !refreshingSnapshot) return redirect(wallPairingPath);
        return wallHtml(adminPage("Display access required",
          `<p ${wallHooks.clearCalendarSnapshot}><a href="${wallPairingPath}">Connect a wall display</a></p>`, wallScriptPath), 403);
      }
      if (creatingEvent) return createWallEvent(request, url, display, household.timezone);
      if (savedEventHandler) return openSavedWallEvent(request, url, display, household.timezone, savedEventHandler);
      // The clock is read once for the request: the month it shows, the date it marks as today and the revision
      // of what it shows must not come from either side of a household midnight.
      const refreshedAt = Date.now();
      const today = calendarDateFormat(household.timezone).format(refreshedAt);
      const period = monthPeriod(calendarMonth(url.searchParams.get("month"), today), household.timezone);
      const occurrenceDate = url.searchParams.get(occurrenceParameter);
      const view = store.readWallCalendar(display, period, refreshingSnapshot ? url.searchParams.get("event") : null, occurrenceDate);
      if (!view) {
        return refreshingSnapshot ? new Response(null, { status: 403, headers }) : redirect(wallPairingPath);
      }
      const { calendar } = view;
      if (refreshingSnapshot) {
        const event = view.event && withOccurrence(view.event, occurrenceDate);
        const eventState: SnapshotEventState | undefined = event?.status === "visible"
          ? event.event.revision === url.searchParams.get("revision") ? "current" : "changed"
          : event?.status;
        const { title, shownMonth, calendarHtml, calendarRevision } = wallMonth(period, today, calendar);
        const reply: SnapshotReply = {
          version: 1, title, month: shownMonth, calendarHtml, refreshedAt, expiresAt: refreshedAt + snapshotLifetime,
          canEdit: event?.status === "visible" || event?.status === "missing" ? event.canEdit : calendar.canEdit,
          revision: calendarRevision, eventState,
        };
        return Response.json(reply, { headers });
      }
      const token = url.searchParams.get("saved") ?? "";
      const receipt = eventReceipts.get(token);
      const matches = receipt?.display === display;
      if (matches) eventReceipts.delete(token);
      const shownReceipt = calendar.canEdit && matches && Date.now() < receipt.expires ? receipt.kind : undefined;
      return wallHtml(monthPage(period, today, calendar, refreshedAt, shownReceipt));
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
        return wallHtml(connectDisplayPage("Enter the HTTPS address of the OpenSkyframe server you opened in this browser."), 400);
      }
      if (paired || (display && store.displays.pendingCode(display))) return redirect(wallPairingPath);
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
    if (path === "/admin/displays") {
      if (!store.displays.approve(form.get("code") ?? "")) {
        return html(householdPage(household.timezone, store.displays.list(), store.nativeCalendar.settings(), {
          error: "That pairing code is invalid, expired, or already used.",
        }), 400);
      }
      return redirect("/admin?display=approved");
    }
    const id = Number(form.get("displayId"));
    if (!Number.isSafeInteger(id) || id < 1) return html(adminPage("Invalid wall display", ""), 400);
    store.displays.revoke(id);
    return redirect("/admin");
  }

  async function updateCalendarSettings(request: Request) {
    const form = new URLSearchParams(await request.text());
    const household = store.household();
    if (!household || !activeSession(request)) return html(adminPage("Administrator access required", ""), 403);
    const visibility = form.get("visibility");
    const wallEditing = form.get("wallEditing");
    if (!isCalendarVisibility(visibility) || (wallEditing !== null && wallEditing !== "on")) {
      return html(householdPage(household.timezone, store.displays.list(), store.nativeCalendar.settings(), {
        error: "Choose a valid calendar visibility and wall editing setting.",
      }), 400);
    }
    store.nativeCalendar.saveSettings({ visibility, wallEditing: wallEditing === "on" });
    return redirect("/admin?calendar=saved");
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
      if (url.pathname === wallRootPath || url.pathname.startsWith(wallRootPath + "/")) return handleWall(request, url);
      if (request.method === "POST" && url.pathname === "/admin/calendar") return updateCalendarSettings(request);
      if (request.method === "POST" && (url.pathname === "/admin/displays" || url.pathname === "/admin/displays/revoke")) {
        return manageDisplay(request, url.pathname);
      }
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
      if (request.method === "GET" && url.pathname === "/admin") {
        const household = store.household();
        if (!household) return redirect("/setup");
        return activeSession(request)
          ? html(householdPage(household.timezone, store.displays.list(), store.nativeCalendar.settings(), {
            approved: url.searchParams.get("display") === "approved",
            calendarSaved: url.searchParams.get("calendar") === "saved",
          }))
          : redirect("/sign-in");
      }
      if (request.method === "POST" && url.pathname === "/sign-out") {
        const id = credentialHash(request, sessionCookie);
        if (id) sessions.delete(id);
        return redirect("/sign-in", cookie(sessionCookie, "", 0));
      }
      return html(adminPage("Page unavailable", ""), 404);
    },
    close: store.close,
  };
}

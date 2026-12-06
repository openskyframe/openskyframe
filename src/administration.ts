import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { adminPage, householdPage, setupPage, signInPage } from "./admin-view.ts";
import { calendarDateFormat, calendarMonth } from "./calendar-date.ts";
import { eventEditorPage, isEventRequestId, readEventFields, validateEvent } from "./event-editor.ts";
import { administratorPasswordLength, householdTimezones, validAdministratorPasswordLength } from "./household.ts";
import { openHouseholdStore } from "./household-store.ts";
import { disconnectedMonthPage, monthPage, wallMonth } from "./month-view.ts";
import { isCalendarVisibility } from "./native-calendar.ts";
import {
  connectDisplayPage, newWallEventPath, waitingForDisplayApprovalPage, wallCalendarPath, wallEventsPath, wallScript, wallScriptPath,
} from "./wall-view.ts";

import {
  snapshotLifetime, wallSnapshotPath, wallSnapshotWorker, wallSnapshotWorkerPath,
} from "./wall-snapshot.ts";

const snapshotWorker = wallSnapshotWorker(disconnectedMonthPage, [
  "/", "/wall", wallCalendarPath, newWallEventPath,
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
      && !url.search && !url.hash && (url.pathname === "/" || url.pathname === "/wall");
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
  const saveReceipts = new Map<string, { display: string; expires: number }>();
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

  async function editWallEvent(request: Request, url: URL, display: string, timezone: string) {
    const today = calendarDateFormat(timezone).format(new Date());
    const form = request.method === "POST" ? new URLSearchParams(await request.text()) : undefined;
    const month = calendarMonth(form ? form.get("month") : url.searchParams.get("month"), today);
    const back = `${wallCalendarPath}?month=${month}`;
    const denyEditing = () => html(adminPage("Calendar is read-only", `<p><a href="${back}">Return to calendar</a></p>`), 403);
    if (!store.displays.paired(display) || !store.nativeCalendar.wallCanEdit()) return denyEditing();

    if (!form) {
      const date = today.startsWith(month) ? today : month + "-01";
      const fields = readEventFields(new URLSearchParams({
        requestId: randomUUID(), kind: "timed", date,
        startsAt: date + "T09:00", endsAt: date + "T10:00",
      }), timezone);
      return wallHtml(eventEditorPage(fields, month));
    }

    const fields = readEventFields(form, timezone);
    const validated = validateEvent(fields, timezone);
    if ("error" in validated) {
      if (!isEventRequestId(fields.requestId)) fields.requestId = randomUUID();
      return wallHtml(eventEditorPage(fields, month, validated.error), 400);
    }

    const { event, calendarDate } = validated;
    const result = store.createWallEvent(display, event);
    if (result === "denied") return denyEditing();
    if (result === "conflict") {
      fields.requestId = randomUUID();
      return wallHtml(eventEditorPage(fields, month, "This form already saved a different event. Review the details before saving again."), 409);
    }
    const now = Date.now();
    for (const [token, receipt] of saveReceipts) {
      if (receipt.expires <= now) saveReceipts.delete(token);
    }
    const token = randomUUID();
    saveReceipts.set(token, { display, expires: now + 60_000 });
    return redirect(`${wallCalendarPath}?month=${calendarDate.slice(0, 7)}&saved=${token}`);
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
    if (request.method === "GET" && path === "/wall/pairing-status") {
      const status = paired ? 200 : display && store.displays.pendingCode(display) ? 204 : 410;
      return new Response(null, { status, headers });
    }
    const openingCalendar = request.method === "GET" && path === wallCalendarPath;
    const refreshingSnapshot = request.method === "GET" && path === wallSnapshotPath;
    const editingEvent = (request.method === "GET" && path === newWallEventPath)
      || (request.method === "POST" && path === wallEventsPath);
    if (openingCalendar || refreshingSnapshot || editingEvent) {
      if (!household || !paired) {
        if (household && display && !store.displays.pendingCode(display)
          && request.method === "GET" && !refreshingSnapshot) return redirect("/wall");
        return wallHtml(adminPage("Display access required",
          '<p data-clear-calendar-snapshot><a href="/wall">Connect a wall display</a></p>', wallScriptPath), 403);
      }
      if (editingEvent) return editWallEvent(request, url, display, household.timezone);
      const refreshedAt = Date.now();
      const calendar = store.nativeCalendar.wallView();
      if (refreshingSnapshot) {
        const { title, period, calendarHtml, revision } = wallMonth(household.timezone, url.searchParams.get("month"), calendar);
        return Response.json({
          version: 1, title, month: period, calendarHtml, refreshedAt, expiresAt: refreshedAt + snapshotLifetime,
          canEdit: calendar.canEdit, revision,
        }, { headers });
      }
      const token = url.searchParams.get("saved") ?? "";
      const receipt = saveReceipts.get(token);
      const matches = receipt?.display === display;
      if (matches) saveReceipts.delete(token);
      const saved = calendar.canEdit && matches && Date.now() < receipt.expires;
      return wallHtml(monthPage(household.timezone, url.searchParams.get("month"), calendar, refreshedAt, saved));
    }
    if (!household) {
      return html(adminPage("Administrator setup required", "<p>Set up the household administrator before connecting a wall display.</p>"), 409);
    }
    if (request.method === "GET" && path === "/wall") {
      if (paired) return redirect(wallCalendarPath);
      const code = display && store.displays.pendingCode(display);
      return wallHtml(code ? waitingForDisplayApprovalPage(code) : connectDisplayPage());
    }
    if (request.method === "POST" && path === "/wall/connect") {
      const form = new URLSearchParams(await request.text());
      if (!matchesServerAddress(form.get("serverUrl") ?? "", origin)) {
        return wallHtml(connectDisplayPage("Enter the HTTPS address of the OpenSkyframe server you opened in this browser."), 400);
      }
      if (paired || (display && store.displays.pendingCode(display))) return redirect("/wall");
      const token = randomBytes(32).toString("base64url");
      store.displays.request(digest(token).toString("hex"));
      return redirect("/wall", cookie(displayCookie, token, displayCookieDuration));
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
      if (url.pathname === "/wall" || url.pathname.startsWith("/wall/")) return handleWall(request, url);
      if (request.method === "POST" && url.pathname === "/admin/calendar") return updateCalendarSettings(request);
      if (request.method === "POST" && (url.pathname === "/admin/displays" || url.pathname === "/admin/displays/revoke")) {
        return manageDisplay(request, url.pathname);
      }
      if (request.method === "GET" && url.pathname === "/") {
        if (!store.household()) return redirect("/setup");
        if (activeSession(request)) return redirect("/admin");
        const display = credentialHash(request, displayCookie);
        if (!display) return redirect("/sign-in");
        return redirect(store.displays.paired(display) ? wallCalendarPath : "/wall");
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

import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { adminPage, householdPage, setupPage, signInPage } from "./admin-view.ts";
import { administratorPasswordLength, householdTimezones, validAdministratorPasswordLength } from "./household.ts";
import { openHouseholdStore } from "./household-store.ts";

const headers = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
};

function html(body: string, status = 200) {
  return new Response(body, { status, headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
}

function redirect(path: string, cookie?: string) {
  const responseHeaders = new Headers({ ...headers, Location: path });
  if (cookie) responseHeaders.set("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers: responseHeaders });
}

function digest(value: string) {
  return createHash("sha256").update(value).digest();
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
  const sessionCookie = "__Host-openskyframe-admin";
  const sessionDuration = 8 * 60 * 60;

  function sessionId(request: Request) {
    const value = request.headers.get("cookie")?.split(";")
      .map((part) => part.trim()).find((part) => part.startsWith(sessionCookie + "="));
    const token = value?.slice(sessionCookie.length + 1);
    return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? digest(token).toString("hex") : undefined;
  }

  function activeSession(request: Request) {
    const id = sessionId(request);
    return id !== undefined && (sessions.get(id) ?? 0) > Date.now();
  }

  function cookie(token: string, maxAge: number) {
    return `${sessionCookie}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;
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
      const previousSession = sessionId(request);
      if (previousSession) sessions.delete(previousSession);
      const token = randomBytes(32).toString("base64url");
      sessions.set(digest(token).toString("hex"), now + sessionDuration * 1000);
      return redirect("/admin", cookie(token, sessionDuration));
    } finally {
      checkingPassword = false;
    }
  }

  return {
    get setupCode() { return setupCode; },
    async handle(request: Request) {
      const url = new URL(request.url);
      if (url.origin !== origin || (request.method === "POST" && request.headers.get("origin") !== origin)) {
        return html(adminPage("Request denied", ""), 403);
      }
      if (request.method === "POST" && (url.pathname === "/setup" || url.pathname === "/sign-in")
        && request.headers.get("content-type")?.split(";")[0].trim() !== "application/x-www-form-urlencoded") {
        return html(adminPage("Form unavailable", "<p>Submit the form from OpenSkyframe.</p>"), 415);
      }
      if (request.method === "GET" && url.pathname === "/") {
        if (!store.household()) return redirect("/setup");
        return redirect(activeSession(request) ? "/admin" : "/sign-in");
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
        return activeSession(request) ? html(householdPage(household.timezone)) : redirect("/sign-in");
      }
      if (request.method === "POST" && url.pathname === "/sign-out") {
        const id = sessionId(request);
        if (id) sessions.delete(id);
        return redirect("/sign-in", cookie("", 0));
      }
      return html(adminPage("Page unavailable", ""), 404);
    },
    close: store.close,
  };
}

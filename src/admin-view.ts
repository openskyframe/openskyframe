import { administratorPasswordLength, householdTimezones } from "./household.ts";

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function adminPage(title: string, content: string, refresh = false) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${refresh ? '<meta http-equiv="refresh" content="3">' : ""}
  <title>${title} · OpenSkyframe</title>
  <style>
    :root { color: #142638; background: #e5eff8; font: 17px/1.5 system-ui, sans-serif; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px;
      background: radial-gradient(ellipse at 16% 24%, #bdd2f8, transparent 58%),
        radial-gradient(ellipse at 90% 83%, #c5e9e5, transparent 54%); }
    main { width: min(100%, 480px); }
    .brand { width: fit-content; margin: 0 0 14px; padding: 5px 14px; font-weight: 700; border-radius: 100px;
      border: 1px solid #fff; background: #ffffff91; box-shadow: inset 0 1px 0 #fff, 0 3px 12px #28466d24;
      backdrop-filter: blur(16px) saturate(145%); }
    section { background: #f9fcff; padding: clamp(20px, 5vw, 32px); border: 1px solid #fff;
      border-radius: 26px; box-shadow: 0 16px 45px #28466d29; }
    h1 { margin: 0 0 12px; font-size: clamp(24px, 6vw, 33px); line-height: 1.1; letter-spacing: -.035em; }
    p { margin: 0 0 16px; }
    form, label { display: grid; gap: 7px; }
    form { gap: 15px; }
    label { font-weight: 650; }
    input, select, button { padding: 8px 12px; min-height: 44px; border-radius: 10px; font: inherit; }
    input, select { width: 100%; border: 1px solid #869db2; color: inherit; background: white; }
    button { color: white; border: 1px solid #214f81; border-radius: 100px;
      background: linear-gradient(155deg, #366ca0, #1c4e81); box-shadow: inset 0 1px 0 #b4d8ff80;
      font-weight: 650; cursor: pointer; }
    :focus-visible { outline: 3px solid #2973af; outline-offset: 3px; }
    .help { color: #445d73; font-size: .9rem; }
    .error { padding: 8px 12px; border-radius: 8px; background: #fceaea; color: #7d242a; }
    .actions { margin-top: 24px; }
    .displays { list-style: none; padding: 0; }
    .displays li { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .displays li + li { margin-top: 8px; }
    output { display: block; margin-bottom: 16px; font-size: 1.5rem; font-weight: 700; }
    @media (prefers-reduced-transparency: reduce) { .brand { background: #f4f8fc; backdrop-filter: none; } }
  </style>
</head>
<body><main><p class="brand">OpenSkyframe</p><section><h1>${title}</h1>${content}</section></main></body>
</html>`;
}

function errorMessage(error?: string) {
  return error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : "";
}

export function setupPage(error?: string) {
  const { min, max } = administratorPasswordLength;
  return adminPage("Claim this installation", `
    <p>Use the one-time setup code shown on the server console.</p>
    ${errorMessage(error)}
    <form method="post" action="/setup">
      <label>Setup code<input name="setupCode" required autocomplete="off" autocapitalize="none" spellcheck="false"></label>
      <label>Administrator password<input name="password" type="password" required minlength="${min}" maxlength="${max}" autocomplete="new-password" aria-describedby="password-help"></label>
      <div id="password-help" class="help">Use at least ${min} characters.</div>
      <label>Household timezone<select name="timezone" required>
        ${householdTimezones.map((timezone) => `<option>${escapeHtml(timezone)}</option>`).join("")}
      </select></label>
      <button type="submit">Create administrator</button>
    </form>`);
}

export function signInPage(error?: string) {
  return adminPage("Administrator sign-in", `
    ${errorMessage(error)}
    <form method="post" action="/sign-in">
      <label>Administrator password<input name="password" type="password" required maxlength="${administratorPasswordLength.max}" autocomplete="current-password"></label>
      <button type="submit">Sign in</button>
    </form>
    <p class="actions"><a href="/wall">Set up a wall display</a></p>`);
}

export function householdPage(timezone: string, displays: number[], error?: string, approved = false) {
  return adminPage("Household administration", `
    <p>Household timezone: <strong>${escapeHtml(timezone)}</strong></p>
    <h2>Wall displays</h2>
    <p>Open <a href="/wall">the wall display page</a> on the display browser and enter the code it shows below.</p>
    ${errorMessage(error)}
    ${approved ? '<p role="status">Wall display approved.</p>' : ""}
    <form method="post" action="/admin/displays">
      <label>Pairing code<input name="code" required maxlength="24" autocomplete="off" autocapitalize="characters" spellcheck="false"></label>
      <button type="submit">Approve display</button>
    </form>
    ${displays.length ? `<ul class="displays">${displays.map((id) => `
      <li>Wall display ${id}
        <form method="post" action="/admin/displays/revoke">
          <input type="hidden" name="displayId" value="${id}">
          <button type="submit" aria-label="Revoke wall display ${id}">Revoke</button>
        </form>
      </li>`).join("")}</ul>` : ""}
    <form class="actions" method="post" action="/sign-out"><button type="submit">Sign out</button></form>`);
}

export function connectDisplayPage(error?: string) {
  return adminPage("Connect this wall display", `
    <p>Enter the HTTPS server address for this installation.</p>
    ${errorMessage(error)}
    <form method="post" action="/wall/connect">
      <label>Server URL<input name="serverUrl" type="url" required autocomplete="url" spellcheck="false" inputmode="url"></label>
      <button type="submit">Connect display</button>
    </form>`);
}

export function waitingForDisplayApprovalPage(code: string) {
  const formatted = `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`;
  return adminPage("Pair this wall display", `
    <p>Enter this code in Household administration within 5 minutes.</p>
    <output><code>${escapeHtml(formatted)}</code></output>
    <p>This page opens the calendar when the administrator approves the display.</p>
    <a href="/wall">Check approval</a>`, true);
}

import { administratorPasswordLength, householdTimezones } from "./household.ts";

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function adminPage(title: string, content: string) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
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
    </form>`);
}

export function householdPage(timezone: string) {
  return adminPage("Household administration", `
    <p>Household timezone: <strong>${escapeHtml(timezone)}</strong></p>
    <form method="post" action="/sign-out"><button type="submit">Sign out</button></form>`);
}

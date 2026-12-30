import { applicationVersion } from "./application-version.ts";
import type { Appearance, AppearanceEffects, AppearanceTheme } from "./browser/appearance.ts";
import { idleMinutes, type IdleChoice, type IdleSettings } from "./browser/idle-settings.ts";
import { aboutPath, wallPairingPath } from "./browser/wall-addresses.ts";
import { diagnosticsPaths } from "./diagnostics-fields.ts";
import { shownPairingCode, type WaitingDisplays } from "./display-pairing.ts";
import { administratorPasswordLength, householdTimezones } from "./household.ts";
import { profilesPaths } from "./household-profiles.ts";
import { choresPaths } from "./chores.ts";
import { escapeHtml, pageDocument } from "./page-shell.ts";
import { calendarVisibilityLabels, type CalendarSettings } from "./native-calendar.ts";
import type { wallPinField } from "./wall-pin.ts";

export { escapeHtml };

/** A moment as administration shows it, in the household timezone. */
export function time(at: number, timezone: string) {
  const shown = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(at);
  return `<time datetime="${new Date(at).toISOString()}">${escapeHtml(shown)}</time>`;
}

export function adminPage(title: string, content: string, scriptPath?: string | readonly string[]) {
  const scripts = scriptPath === undefined ? [] : typeof scriptPath === "string" ? [scriptPath] : scriptPath;
  return pageDocument({
    title, layout: "sheet",
    head: scripts.map((path) => `<script src="${escapeHtml(path)}" defer></script>`).join(""),
    body: `<main><p class="brand">OpenSkyframe</p><section><h1>${title}</h1>${content}</section></main>`,
  });
}

/** The id of a page's error, by which the field the error is about is described. */
export const pageErrorId = "page-error";

/**
 * A page's error, and the field it is about: `field` names the field, which the page then marks with
 * `fieldErrorAttributes`. An error about no field leaves `field` out.
 */
export interface PageError<Field = never> {
  message: string;
  field?: Field;
}

export function errorMessage(error?: string) {
  return error ? `<p class="error" role="alert" id="${pageErrorId}">${escapeHtml(error)}</p>` : "";
}

/**
 * The attributes a field takes from the page's error. The field the error is about is marked invalid, is described
 * by the error before its own help, and has focus when the page opens, so that the error is announced with it and
 * the field is where typing goes next. `help` is the id of the field's own help, if it has one.
 */
export function fieldErrorAttributes(inError: boolean, help?: string) {
  const describedBy = [inError ? pageErrorId : "", help ?? ""].filter(Boolean).join(" ");
  return `${describedBy ? ` aria-describedby="${describedBy}"` : ""}${inError ? ' aria-invalid="true" autofocus' : ""}`;
}

/**
 * The account a password manager keeps the administrator password under. The household has one administrator, who
 * has no name of their own, so the account is named for the role. The field is not shown, and it has no name, so
 * the server is never sent it.
 */
const administratorAccount = '<input type="text" autocomplete="username" value="Administrator" hidden>';

/**
 * What a wall display is told when it posts the administrator password during its refusal period, with so many
 * minutes of the period left: that nothing was changed, or deleted, by what it asked for.
 */
export function wallPasswordRefusalPeriodMessage(minutes: number, nothingWas: "changed" | "deleted") {
  return `Too many wrong passwords were entered at this wall display. Nothing was ${nothingWas}. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
}

/**
 * The administrator password field of a page at the wall display that asks for it, with a line saying what it
 * authorizes. Nothing fills it in: a page answering a refused post shows it empty. `refused` marks the field as the
 * one the page's error is about.
 */
export function administratorPasswordField(name: string, authorizes: string, refused = false) {
  return `<label>Administrator password<input type="password" name="${name}" required maxlength="${administratorPasswordLength.max}" autocomplete="new-password" autocapitalize="none" spellcheck="false"${fieldErrorAttributes(refused, "password-help")}></label>
      <div id="password-help" class="help">The password authorizes ${authorizes} only. It does not sign this wall display in.</div>`;
}

export function setupPage(error?: PageError<"setupCode" | "password">) {
  const { min, max } = administratorPasswordLength;
  return adminPage("Claim this installation", `
    <p>Use the one-time setup code that the setup-code command shows on the server.</p>
    ${errorMessage(error?.message)}
    <form method="post" action="/setup">
      ${administratorAccount}
      <label>Setup code<input name="setupCode" required autocomplete="off" autocapitalize="none" spellcheck="false"${fieldErrorAttributes(error?.field === "setupCode")}></label>
      <label>Administrator password<input name="password" type="password" required minlength="${min}" maxlength="${max}" autocomplete="new-password"${fieldErrorAttributes(error?.field === "password", "password-help")}></label>
      <div id="password-help" class="help">Use at least ${min} characters.</div>
      <label>Household timezone<select name="timezone" required>
        ${householdTimezones.map((timezone) => `<option>${escapeHtml(timezone)}</option>`).join("")}
      </select></label>
      <button type="submit">Create administrator</button>
    </form>`);
}

export function signInPage(error?: PageError<"password">) {
  return adminPage("Administrator sign-in", `
    ${errorMessage(error?.message)}
    <form method="post" action="/sign-in">
      ${administratorAccount}
      <label>Administrator password<input name="password" type="password" required maxlength="${administratorPasswordLength.max}" autocomplete="current-password"${fieldErrorAttributes(error?.field === "password")}></label>
      <button type="submit">Sign in</button>
    </form>
    <p class="help">Forgotten the password? It is reset on the server, with the reset-administrator-password command.</p>
    <p class="actions"><a href="${wallPairingPath}">Set up a wall display</a></p>`);
}

/** Where the administrator posts a paired wall display's appearance. */
export const displayAppearancePath = "/admin/displays/appearance";

/** The fields of a wall display's appearance form, beside its `displayId`. */
export const appearanceFields = { theme: "theme", effects: "effects" } as const;

/** The query parameter of Household administration that says whose appearance was just saved: the display's id. */
export const appearanceSavedParameter = "appearance";

const themeLabels: Record<AppearanceTheme, string> = { light: "Light", dark: "Dark" };
const effectsLabels: Record<AppearanceEffects, string> = { full: "Full", reduced: "Reduced" };

/** The query parameter of Household administration that says which wall display was just approved: the display's id. */
export const approvedParameter = "display";

/**
 * The fields that name the wall display to approve, by its pairing code: typed by the administrator, or carried by the
 * button of the waiting display they chose. An approval names one display, in one of the two.
 */
export const approvalFields = { typed: "code", chosen: "chosenCode" } as const;

/**
 * The wall displays waiting to pair, each with its code as the wall shows it, the time it asked and a button of its
 * own. Anyone who can reach the server can put a display here, so the page says to compare the code with the wall's, and
 * when more are waiting than are listed it says how many, as the household's own display may be one of them.
 */
function waitingDisplays({ listed, more }: WaitingDisplays, timezone: string) {
  const checkAgain = '<p><a href="/admin">Check for waiting displays</a></p>';
  if (!listed.length) return `<p>No wall display is waiting to pair.</p>${checkAgain}`;
  return `<p>Approve a wall display only when the wall shows the same code.</p>
    ${more ? `<p>${more} more wall ${more === 1 ? "display is" : "displays are"} waiting to pair. If the wall shows a code that is not listed, type it under Pairing code.</p>` : ""}
    <ul class="displays waiting">${listed.map(({ code, askedAt }) => `
      <li><code>${shownPairingCode(code)}</code>
        <span>Asked ${time(askedAt, timezone)}</span>
        <form method="post" action="/admin/displays">
          <input type="hidden" name="${approvalFields.chosen}" value="${shownPairingCode(code)}">
          <button type="submit" aria-label="Approve the wall display showing ${shownPairingCode(code)}">Approve</button>
        </form>
      </li>`).join("")}</ul>${checkAgain}`;
}

/** Where the administrator posts a paired wall display's idle settings. */
export const displayIdlePath = "/admin/displays/idle";

/**
 * The fields of a wall display's idle settings form, beside its `displayId`. The two times are in minutes. The start and
 * the end of its night hours are clock times such as 22:00, or both empty for none.
 */
export const idleFields = {
  whenIdle: "whenIdle", screensaverAfter: "screensaverAfter", darkAfter: "darkAfter", nightFrom: "nightFrom", nightTo: "nightTo",
} as const;

/** The query parameter of Household administration that says whose idle settings were just saved: the display's id. */
export const idleSavedParameter = "idle";

const idleChoiceLabels: Record<IdleChoice, string> = { both: "Screensaver, then dark", screensaver: "Screensaver only", dark: "Dark only" };

/** What writes a clock time such as 22:00 as the wall display's pages do. It is of no date, and so of no timezone. */
const clockTime = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit" });

/** The idle settings as the status message says them. */
function idleSettingsInWords({ whenIdle, screensaverAfterMinutes, darkAfterMinutes, nightHours }: IdleSettings) {
  const after = (minutes: number) => `after ${minutes} minute${minutes === 1 ? "" : "s"}`;
  const inWords = (time: string) => clockTime.format(Date.parse(`1970-01-01T${time}Z`));
  const night = nightHours ? `; night hours from ${inWords(nightHours.from)} to ${inWords(nightHours.to)}` : "";
  return {
    both: `screensaver ${after(screensaverAfterMinutes)}, then dark ${after(darkAfterMinutes)}`,
    screensaver: `screensaver only, ${after(screensaverAfterMinutes)}`,
    dark: `dark only, ${after(darkAfterMinutes)}`,
  }[whenIdle] + night;
}

/** The idle settings that were posted for a wall display and refused, as they were typed. */
export type RefusedIdleSettings = { display: number } & Record<keyof typeof idleFields, string>;

/** Where the administrator posts a change of the administrator password. */
export const passwordChangePath = "/admin/password";

/** The fields of the form that changes the administrator password: the current one, and the new one typed twice. */
export const passwordChangeFields = { current: "currentPassword", next: "newPassword", again: "repeatedPassword" } as const;

type PasswordChangeField = typeof passwordChangeFields[keyof typeof passwordChangeFields];

function isPasswordChangeField(field: FieldInError | undefined): field is PasswordChangeField {
  return (Object.values(passwordChangeFields) as unknown[]).includes(field);
}

/**
 * The query parameter of Household administration that says, with this value, that the administrator password was just
 * changed, and the id of the section that then says so, which the page opens at: its top can be far from there.
 */
export const passwordChangedNotice = { parameter: "password", value: "changed", section: "administrator-password" } as const;

/**
 * The administrator password's section of Household administration: the form that changes it, whose fields are always
 * empty as the server sends them. A refused change says why directly above the field it is about, as idle settings do:
 * the top of the page can be far from there.
 */
function administratorPasswordSection(changed: boolean, error?: PageError<FieldInError>) {
  const { min, max } = administratorPasswordLength;
  const field = (name: PasswordChangeField, label: string, attributes: string, help?: string) => {
    const inError = error?.field === name;
    return `${inError ? errorMessage(error?.message) : ""}
      <label>${label}<input name="${name}" type="password" required ${attributes}${fieldErrorAttributes(inError, help)}></label>`;
  };
  const newPassword = `minlength="${min}" maxlength="${max}" autocomplete="new-password"`;
  return `
    <h2 id="${passwordChangedNotice.section}">Administrator password</h2>
    ${changed ? '<p role="status">Administrator password changed. Every other browser was signed out.</p>' : ""}
    <p>Changing the password signs out every other browser. A backup archive made before the change brings the old password back when it is restored.</p>
    <form method="post" action="${passwordChangePath}" class="password-change">
      ${administratorAccount}${field(passwordChangeFields.current, "Current password", `maxlength="${max}" autocomplete="current-password"`)}${field(passwordChangeFields.next, "New password", newPassword, "new-password-help")}
      <div id="new-password-help" class="help">Use ${min} to ${max} characters.</div>${field(passwordChangeFields.again, "New password again", newPassword)}
      <button type="submit">Change password</button>
    </form>`;
}

/** The field of Household administration that the page's error is about. */
export type FieldInError = "visibility" | "code" | typeof wallPinField | PasswordChangeField | { display: number; field: keyof typeof appearanceFields | keyof typeof idleFields };

type PairedDisplay = { id: number; appearance: Appearance; idleSettings: IdleSettings };

function options<Value extends string>(labels: Record<Value, string>, chosen: Value) {
  return (Object.entries(labels) as [Value, string][]).map(([value, label]) =>
    `<option value="${value}"${value === chosen ? " selected" : ""}>${label}</option>`).join("");
}

/**
 * A paired wall display in Household administration: its appearance and its idle settings, which the administrator
 * changes and saves, and the way to revoke it. Each control's name says which wall display it belongs to. After idle
 * settings that were refused, their form holds what was typed and says why, directly above the control it is about: the top of the
 * page can be far from there.
 */
function pairedDisplay({ id, appearance, idleSettings }: PairedDisplay, error?: PageError<FieldInError>, refused?: RefusedIdleSettings) {
  const inError = error?.field;
  const which = `wall display ${id}`;
  const errorOn = (field: keyof typeof appearanceFields | keyof typeof idleFields, help?: string) =>
    fieldErrorAttributes(typeof inError === "object" && inError.display === id && inError.field === field, help);
  const typed = refused?.display === id ? refused : undefined;
  const chosen = typed && Object.hasOwn(idleChoiceLabels, typed.whenIdle) ? typed.whenIdle as IdleChoice : idleSettings.whenIdle;
  const whyBefore = (field: keyof typeof idleFields) => typed && error && typeof inError === "object" && inError.field === field ? `
          ${errorMessage(error.message)}` : "";
  const minutes = (field: "screensaverAfter" | "darkAfter", label: string, stored: number) => `${whyBefore(field)}
          <label>${label} (minutes)<span class="visually-hidden"> of ${which}</span><input name="${idleFields[field]}" type="number" required min="${idleMinutes.min}" max="${idleMinutes.max}" step="1" inputmode="numeric" value="${escapeHtml(typed?.[field] ?? String(stored))}"${errorOn(field)}></label>`;
  const nightHelp = `night-help-${id}`;
  const nightTime = (field: "nightFrom" | "nightTo", label: string, stored = "") => `${whyBefore(field)}
          <label>${label}<span class="visually-hidden"> of ${which}</span><input name="${idleFields[field]}" type="time" value="${escapeHtml(typed?.[field] ?? stored)}"${errorOn(field, nightHelp)}></label>`;
  const idleHelp = `idle-help-${id}`;
  return `
      <li><span class="display-name">Wall display ${id}</span>
        <form class="appearance" method="post" action="${displayAppearancePath}">
          <input type="hidden" name="displayId" value="${id}">
          <label>Theme<span class="visually-hidden"> of ${which}</span><select name="${appearanceFields.theme}"${errorOn("theme")}>${options(themeLabels, appearance.theme)}</select></label>
          <label>Effects<span class="visually-hidden"> of ${which}</span><select name="${appearanceFields.effects}"${errorOn("effects")}>${options(effectsLabels, appearance.effects)}</select></label>
          <button type="submit" aria-label="Save appearance of ${which}">Save appearance</button>
        </form>
        <form class="idle" method="post" action="${displayIdlePath}">
          <input type="hidden" name="displayId" value="${id}">${whyBefore("whenIdle")}
          <label>When idle<span class="visually-hidden"> of ${which}</span><select name="${idleFields.whenIdle}"${errorOn("whenIdle", idleHelp)}>${options(idleChoiceLabels, chosen)}</select></label>
          <div id="${idleHelp}" class="help">In an ordinary browser, dark is a black page and the screen stays powered.</div>${minutes("screensaverAfter", "Screensaver after", idleSettings.screensaverAfterMinutes)}${minutes("darkAfter", "Dark after", idleSettings.darkAfterMinutes)}
          <div id="${nightHelp}" class="help">In its night hours the display shows no screensaver and goes dark after 2 minutes without a touch. The calendar comes back when they end. Leave both empty for no night hours.</div>${nightTime("nightFrom", "Night starts", idleSettings.nightHours?.from)}${nightTime("nightTo", "Night ends", idleSettings.nightHours?.to)}
          <button type="submit" aria-label="Save idle settings of ${which}">Save idle settings</button>
        </form>
        <form method="post" action="/admin/displays/revoke">
          <input type="hidden" name="displayId" value="${id}">
          <button type="submit" aria-label="Revoke ${which}">Revoke</button>
        </form>
      </li>`;
}

export function householdPage(
  timezone: string,
  displays: PairedDisplay[],
  calendar: CalendarSettings,
  {
    error, waiting = { listed: [], more: 0 }, approved, calendarSaved, appearanceSaved, idleSaved, refusedIdleSettings, backups = "", backupFailure = "", updates = "", restored = "",
    wallLayout = "", passwordChanged = false, version = applicationVersion,
  }: {
    error?: PageError<FieldInError>; waiting?: WaitingDisplays; approved?: number; calendarSaved?: boolean; appearanceSaved?: number; idleSaved?: number;
    refusedIdleSettings?: RefusedIdleSettings; backups?: string;
    backupFailure?: string; updates?: string; restored?: string; wallLayout?: string; passwordChanged?: boolean; version?: string;
  } = {},
) {
  const saved = displays.find(({ id }) => id === appearanceSaved);
  const nowPaired = displays.find(({ id }) => id === approved);
  const savedIdle = displays.find(({ id }) => id === idleSaved);
  const fieldInError = error?.field;
  return adminPage("Household administration", `
    <p>Household timezone: <strong>${escapeHtml(timezone)}</strong></p>
    ${refusedIdleSettings || isPasswordChangeField(fieldInError) ? "" : errorMessage(error?.message)}
    ${restored}
    ${updates}
    ${backupFailure}
    <h2>Native calendar</h2>
    ${calendarSaved ? '<p role="status">Calendar settings saved.</p>' : ""}
    <form method="post" action="/admin/calendar">
      <label>Calendar visibility<select name="visibility"${fieldErrorAttributes(fieldInError === "visibility")}>
        ${Object.entries(calendarVisibilityLabels).map(([value, label]) =>
          `<option value="${value}"${value === calendar.visibility ? " selected" : ""}>${label}</option>`).join("")}
      </select></label>
      <label class="checkbox"><input type="checkbox" name="wallEditing"${calendar.wallEditing ? " checked" : ""}>Allow wall editing</label>
      <div class="help">Wall editing requires full details and this permission.</div>
      <button type="submit">Save calendar settings</button>
    </form>
    <h2>Wall displays</h2>
    <p>Open <a href="${wallPairingPath}">the wall display page</a> on the display browser. When it shows its pairing code, choose it under Waiting to pair, or type the code the wall shows.</p>
    ${nowPaired ? `<p role="status">Wall display ${nowPaired.id} approved.</p>` : ""}
    ${saved ? `<p role="status">Appearance of wall display ${saved.id} saved: ${themeLabels[saved.appearance.theme].toLowerCase()} theme, ${effectsLabels[saved.appearance.effects].toLowerCase()} effects.</p>` : ""}
    ${savedIdle ? `<p role="status">Idle settings of wall display ${savedIdle.id} saved: ${idleSettingsInWords(savedIdle.idleSettings)}.</p>` : ""}
    <form method="post" action="/admin/displays">
      <label>Pairing code<input name="${approvalFields.typed}" required maxlength="24" autocomplete="off" autocapitalize="characters" spellcheck="false"${fieldErrorAttributes(fieldInError === "code")}></label>
      <button type="submit">Approve display</button>
    </form>
    <h3>Waiting to pair</h3>
    ${waitingDisplays(waiting, timezone)}
    ${displays.length ? `<h3>Paired wall displays</h3>
    <ul class="displays">${displays.map((display) => pairedDisplay(display, error, refusedIdleSettings)).join("")}</ul>` : ""}
    ${wallLayout}
    ${administratorPasswordSection(passwordChanged, error)}
    ${backups}
    <p>OpenSkyframe version: <strong>${escapeHtml(version)}</strong></p>
    <p><a href="${profilesPaths.page}">Household profiles</a></p>
    <p><a href="${choresPaths.page}">Chores</a></p>
    <p><a href="${diagnosticsPaths.page}">Diagnostics</a></p>
    <p><a href="${aboutPath}">About OpenSkyframe</a></p>
    <form class="actions" method="post" action="/sign-out"><button type="submit">Sign out</button></form>`);
}

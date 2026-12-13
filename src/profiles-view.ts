// The profiles page of administration, the form that changes one profile, and the profile label every page shows a
// household profile with.
import { adminPage, errorMessage, escapeHtml } from "./admin-view.ts";
import { paletteKeys, profilePalette, type PaletteKey } from "./design-tokens.ts";
import {
  largestProfileCount, profileNameLength, profilesPaths, type HouseholdProfile, type ProfileRefusal,
} from "./household-profiles.ts";

/**
 * A profile label: the profile's name as text, in its colour, beside a swatch of that colour. It is not a control. The
 * colour comes from the stylesheet's rule for the palette key, so the label has no style of its own.
 */
export function profileLabel({ name, colour }: Pick<HouseholdProfile, "name" | "colour">) {
  return `<span class="profile-label profile-${colour}">${escapeHtml(name)}</span>`;
}

/** The list of the profiles something is for, each as its label, and nothing when it is for none. A screen reader reads "For" and the names. */
export function profileLabels(profiles: readonly HouseholdProfile[]) {
  return profiles.length
    ? `<ul class="profile-labels" aria-label="For">${profiles.map((profile) => `<li class="profile-labels-item">${profileLabel(profile)}</li>`).join("")}</ul>`
    : "";
}

/** What the administrator typed into the add form or the edit form. */
export interface ProfileDraft {
  name: string;
  colour: string;
}

/** The words a refusal is shown with. */
export function profileRefusalMessage(refusal: ProfileRefusal) {
  switch (refusal.reason) {
    case "name-length": return `Enter a name of ${profileNameLength.min} to ${profileNameLength.max} characters.`;
    case "name-taken": return `Another profile is already named ${refusal.taken}. Choose a name no other profile has.`;
    case "colour": return "Choose one of the eight colours.";
    case "largest-count": return largestCountMessage;
  }
}

const largestCountMessage = `The household has the largest number of profiles, ${largestProfileCount}, so no other profile can be added.`;

/** The name field and the palette, each colour offered by its name in words, with the colour given checked. */
function profileFields(draft: ProfileDraft, checked: PaletteKey) {
  return `
      <label>Name<input name="name" required autocomplete="off" spellcheck="false" aria-describedby="profile-name-help" value="${escapeHtml(draft.name)}"></label>
      <div id="profile-name-help" class="help">Up to ${profileNameLength.max} characters. Each profile has its own name.</div>
      <fieldset class="palette">
        <legend>Colour</legend>
        ${paletteKeys.map((key) => `<label class="palette-option"><input type="radio" name="colour" value="${key}"${key === checked ? " checked" : ""}><span class="profile-swatch profile-${key}" aria-hidden="true"></span>${profilePalette[key].name}</label>`).join("\n        ")}
      </fieldset>`;
}

function checkedIn(draft: ProfileDraft | undefined, fallback: PaletteKey): PaletteKey {
  return paletteKeys.find((key) => key === draft?.colour) ?? fallback;
}

/**
 * One profile on the profiles page: its label, its colour's name, and its controls. Each control's name begins with
 * the words it shows and ends with the profile's name. The first profile has no Move earlier and the last no Move
 * later. Both moves are one form, posted as a browser posts it.
 */
function profileItem(profile: HouseholdProfile, index: number, count: number) {
  const name = escapeHtml(profile.name);
  const about = `profile=${encodeURIComponent(profile.id)}`;
  const moves = [
    index > 0 ? `<button type="submit" name="direction" value="earlier" aria-label="Move earlier: ${name}">Move earlier</button>` : "",
    index < count - 1 ? `<button type="submit" name="direction" value="later" aria-label="Move later: ${name}">Move later</button>` : "",
  ].join("");
  return `
      <li>${profileLabel(profile)} <span class="profile-colour">${profilePalette[profile.colour].name}</span>
        <span class="profile-actions"><a href="${profilesPaths.edit}?${about}" aria-label="Edit ${name}">Edit</a>${moves ? `<form method="post" action="${profilesPaths.move}"><input type="hidden" name="profile" value="${escapeHtml(profile.id)}">${moves}</form>` : ""}<a class="delete-profile" href="${profilesPaths.delete}?${about}" aria-label="Delete ${name}">Delete</a></span></li>`;
}

/**
 * The profiles page: every profile in the household's order, each shown as its label with its colour's name and its
 * Edit, Move earlier, Move later and Delete controls, and the add form, with the draft given when it was refused.
 * With the most profiles a household has, the page says so in place of the add form.
 */
export function profilesPage(
  profiles: readonly HouseholdProfile[],
  { offered, draft, error }: { offered: PaletteKey; draft?: ProfileDraft; error?: string },
) {
  const list = profiles.length
    ? `<ul class="profiles">${profiles.map((profile, index) => profileItem(profile, index, profiles.length)).join("")}
    </ul>` : "<p>The household has no profiles yet.</p>";
  const full = profiles.length >= largestProfileCount;
  return adminPage("Household profiles", `
    <p>A profile is someone in the household that events can be for. It is a name and a colour, and it grants no access.</p>
    ${list}
    <h2>Add a profile</h2>
    ${errorMessage(error)}
    ${full ? (error === largestCountMessage ? "" : `<p role="status">${largestCountMessage}</p>`) : `<form method="post" action="${profilesPaths.page}">${profileFields(draft ?? { name: "", colour: offered }, checkedIn(draft, offered))}
      <button type="submit">Add profile</button>
    </form>`}
    <p class="actions"><a href="/admin">Return to administration</a></p>`);
}

/** The form that changes one profile's name and colour, filled with the profile as it is or with the draft refused. */
export function profileEditPage(profile: HouseholdProfile, { draft, error }: { draft?: ProfileDraft; error?: string } = {}) {
  const name = escapeHtml(profile.name);
  return adminPage(`Edit ${name}`, `
    ${errorMessage(error)}
    <form method="post" action="${profilesPaths.edit}">
      <input type="hidden" name="profile" value="${escapeHtml(profile.id)}">${profileFields(draft ?? profile, checkedIn(draft, profile.colour))}
      <button type="submit">Save ${name}</button>
      <a class="cancel" href="${profilesPaths.page}">Cancel</a>
    </form>`);
}

/** The answer about a profile the household does not have: it was never there, or it is gone. */
export function missingProfilePage() {
  return adminPage("Profile not found", `
    <p>That profile is no longer in the household.</p>
    <p class="actions"><a href="${profilesPaths.page}">Return to household profiles</a></p>`);
}

/** A count of things a profile is assigned to, in words: "1 series", "2 single events". */
function counted(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

/** What the deletion confirmation shows of a profile: what it is assigned to, and why it may not be deleted now. */
export interface ProfileDeletion {
  profile: HouseholdProfile;
  assigned: { events: number; series: number; occurrences: number };
  refusals: readonly string[];
}

/**
 * The confirmation that names the profile to delete and says how many single events, series and changed occurrences
 * it is assigned to. When a check refuses the deletion, each reason is shown and nothing confirms it.
 */
export function profileDeletionPage({ profile, assigned, refusals }: ProfileDeletion, { error }: { error?: string } = {}) {
  const name = escapeHtml(profile.name);
  const counts = `${counted(assigned.events, "single event", "single events")}, ${counted(assigned.series, "series", "series")} and `
    + counted(assigned.occurrences, "changed occurrence", "changed occurrences");
  return adminPage(`Delete ${name}`, `
    ${errorMessage(error)}
    <p>${profileLabel(profile)}</p>
    <p>${name} is assigned to ${counts}.</p>
    ${refusals.length ? `
    <p id="profile-deletion-refusals">${name} cannot be deleted now:</p>
    <ul class="refusals" aria-labelledby="profile-deletion-refusals">${refusals.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("")}</ul>
    <p class="actions"><a href="${profilesPaths.page}">Return to household profiles</a></p>` : `
    <p>Deleting ${name} removes it from them and from every wall display's profile filter. The events, series and changed occurrences stay.</p>
    <form method="post" action="${profilesPaths.delete}">
      <input type="hidden" name="profile" value="${escapeHtml(profile.id)}">
      <button class="delete-profile" type="submit">Delete ${name}</button>
      <a class="cancel" href="${profilesPaths.page}">Cancel</a>
    </form>`}`);
}

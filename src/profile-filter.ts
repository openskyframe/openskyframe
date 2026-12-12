// The profile filter: one wall display's choice of which household profiles' events its calendar hides. It holds the
// one rule that says whether an occurrence is shown under a filter, which every calendar view applies to occurrences
// after recurrence expansion and before rendering, and the store of each paired wall display's filter.
import type { DatabaseSync } from "node:sqlite";
import { wallRootPath } from "./browser/wall-addresses.ts";
import type { TableDeclaration } from "./credential-registry.ts";
import type { Occurrence } from "./event-timing.ts";
import type { HouseholdProfile } from "./household-profiles.ts";
import type { WallCalendarEvent } from "./native-calendar.ts";

/**
 * What one wall display hides: the identities of the profiles whose events it hides, and whether it hides events with
 * no profile. Storing what is hidden, and not what is shown, makes a profile added later shown.
 */
export interface ProfileFilter {
  hiddenProfiles: readonly string[];
  hidesNoProfile: boolean;
}

/** The filter of a wall display that hides nothing, which is every wall display's until it is changed. */
export const showsEveryone: ProfileFilter = { hiddenProfiles: [], hidesNoProfile: false };

export function hidesAnything({ hiddenProfiles, hidesNoProfile }: ProfileFilter) {
  return hidesNoProfile || hiddenProfiles.length > 0;
}

/**
 * Whether something for the profiles given is shown under a filter: when one of them is not hidden, or when it is for
 * no profile and events with no profile are not hidden.
 */
export function profilesShown(profiles: readonly string[] = [], { hiddenProfiles, hidesNoProfile }: ProfileFilter) {
  return profiles.length === 0 ? !hidesNoProfile : profiles.some((profile) => !hiddenProfiles.includes(profile));
}

/**
 * Whether an occurrence is shown under a filter. A changed occurrence is judged by its own profiles and any other by
 * its event's. A busy-only occurrence is always shown, so that the filter never tells who a busy time belongs to.
 */
export function shownUnderFilter(
  { event, replacement }: Pick<Occurrence<WallCalendarEvent>, "event" | "replacement">, filter: ProfileFilter,
) {
  if (event.visibility === "busy-only") return true;
  const shown = replacement && "title" in replacement ? replacement : event;
  return profilesShown(shown.profiles, filter);
}

/** The hidden profiles as they are listed: in the household's order, with a profile the household no longer has left out. */
export function hiddenProfilesOf(profiles: readonly HouseholdProfile[], { hiddenProfiles }: ProfileFilter) {
  return profiles.filter(({ id }) => hiddenProfiles.includes(id));
}

/**
 * Where a button of the filter bar posts one change to the wall display's profile filter. Only the server reads it:
 * the filter bar is an ordinary form, which no wall script handles, so the address is not in browser source.
 */
export const wallProfileFilterPath = wallRootPath + "/profile-filter";

/**
 * The fields a button of the filter bar posts besides the month, one of them, and the values that name no profile:
 * events with no profile, for either, and for `show` everything hidden. Any other value is a profile's identity.
 */
export const profileFilterFields = { hide: "hide", show: "show" } as const;
export const profileFilterValues = { noProfile: "none", everyone: "all" } as const;

/** The change a filter post asks for, read from its fields, or nothing when it does not name exactly one. */
export function readProfileFilterChange(form: URLSearchParams): ProfileFilterChange | undefined {
  const hides = form.getAll(profileFilterFields.hide);
  const shows = form.getAll(profileFilterFields.show);
  if (hides.length + shows.length !== 1) return undefined;
  const [value] = [...hides, ...shows];
  if (!value) return undefined;
  const named = value === profileFilterValues.noProfile ? "no profile" as const : { profile: value };
  if (hides.length) return value === profileFilterValues.everyone ? undefined : { hide: named };
  return { show: value === profileFilterValues.everyone ? "everyone" : named };
}

/** A change to one wall display's filter, as one button of the filter bar posts it. */
export type ProfileFilterChange =
  | { hide: { profile: string } | "no profile" }
  | { show: { profile: string } | "no profile" | "everyone" };

/**
 * A wall display's filter holds no secret. It belongs to the display's pairing, which a restore does not bring back,
 * and goes with it.
 */
export const profileFilterTables: readonly TableDeclaration[] = [
  { table: "wall_display_hidden_profiles", holds: "no-secret", onRestore: "kept" },
];

export function prepareProfileFilters(database: DatabaseSync) {
  const read = database.prepare("SELECT profile_id FROM wall_display_hidden_profiles WHERE display_id = ?");
  const hide = database.prepare("INSERT OR IGNORE INTO wall_display_hidden_profiles (display_id, profile_id) VALUES (?, ?)");
  const showProfile = database.prepare("DELETE FROM wall_display_hidden_profiles WHERE display_id = ? AND profile_id = ?");
  const showNoProfile = database.prepare("DELETE FROM wall_display_hidden_profiles WHERE display_id = ? AND profile_id IS NULL");
  const showEveryone = database.prepare("DELETE FROM wall_display_hidden_profiles WHERE display_id = ?");
  const showNoProfileEverywhere = database.prepare("DELETE FROM wall_display_hidden_profiles WHERE profile_id IS NULL");

  return {
    /** The filter of a paired wall display, by the display's identity. */
    read(display: number): ProfileFilter {
      const rows = read.all(display).map(({ profile_id: profile }) => profile);
      return {
        hiddenProfiles: rows.filter((profile): profile is string => typeof profile === "string"),
        hidesNoProfile: rows.includes(null),
      };
    },
    /** Shows events with no profile again on every wall display, for a household left with no profiles. */
    showNoProfileEverywhere() {
      showNoProfileEverywhere.run();
    },
    /**
     * Applies one change to a paired wall display's filter. The caller has found the display paired and any profile
     * named in the household, in the same transaction.
     */
    change(display: number, change: ProfileFilterChange) {
      if ("hide" in change) {
        hide.run(display, change.hide === "no profile" ? null : change.hide.profile);
      } else if (change.show === "everyone") {
        showEveryone.run(display);
      } else if (change.show === "no profile") {
        showNoProfile.run(display);
      } else {
        showProfile.run(display, change.show.profile);
      }
    },
  };
}

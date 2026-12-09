// The household's layout of the wall display: one arrangement that every paired wall display shows. So far it holds
// the navigation bar's position; the regions, their widgets and calendar-only mode join it later. It is stored as one
// record beside the household record, and a household with none stored is shown the default.
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { escapeHtml } from "./admin-view.ts";
import type { TableDeclaration } from "./credential-registry.ts";

/** Where the navigation bar sits: stable wire names, stored and posted as they are written here. */
export const navigationPositions = ["top", "bottom"] as const;
export type NavigationPosition = typeof navigationPositions[number];

export interface WallLayout {
  navigation: NavigationPosition;
  /** Drawn anew by every stored change, so that a wall display can tell the layout changed. */
  revision: string;
}

/** The layout of a household that has stored none: the navigation bar at the bottom. */
export const defaultLayout: WallLayout = { navigation: "bottom", revision: "default" };

/** Where administration changes the layout, and the field the navigation bar's position is posted in. */
export const wallLayoutPaths = { navigation: "/admin/layout/navigation" } as const;
export const navigationPositionField = "position";

/** The layout holds no secret. A restored household keeps it. */
export const wallLayoutTables: readonly TableDeclaration[] = [
  { table: "wall_layout", holds: "no-secret", onRestore: "kept" },
];

export function isNavigationPosition(value: unknown): value is NavigationPosition {
  return typeof value === "string" && (navigationPositions as readonly string[]).includes(value);
}

export function prepareWallLayout(database: DatabaseSync) {
  const read = database.prepare("SELECT navigation_position, revision FROM wall_layout WHERE singleton = 1");
  const write = database.prepare(`
    INSERT INTO wall_layout (singleton, navigation_position, revision) VALUES (1, ?, ?)
    ON CONFLICT (singleton) DO UPDATE SET navigation_position = excluded.navigation_position, revision = excluded.revision
  `);

  function stored(): WallLayout {
    const row = read.get();
    if (!row) return defaultLayout;
    const { navigation_position: navigation, revision } = row;
    if (!isNavigationPosition(navigation) || typeof revision !== "string") throw new Error("The stored wall layout is invalid.");
    return { navigation, revision };
  }

  return {
    /** The layout every paired wall display shows: the stored one, or the default. */
    read: stored,
    /** Stores the navigation bar's position under a new revision, unless it is the position the layout has. */
    moveNavigationBar(navigation: NavigationPosition) {
      if (stored().navigation === navigation) return;
      write.run(navigation, randomUUID());
    },
  };
}

/**
 * The revision the calendar page carries and the snapshot reply gives: it covers the calendar the page shows and the
 * layout it is arranged in, so a wall display reloads when either changes.
 */
export function calendarPageRevision(calendarRevision: string, layout: WallLayout) {
  return createHash("sha256").update(JSON.stringify({ calendar: calendarRevision, layout: layout.revision })).digest("hex");
}

const positionLabels: Record<NavigationPosition, string> = { top: "Top", bottom: "Bottom" };

/** The wall layout's section of the household administration page. */
export function wallLayoutSection(layout: WallLayout, saved: boolean) {
  return `
    <h2>Wall layout</h2>
    ${saved ? '<p role="status">Wall layout saved.</p>' : ""}
    <form method="post" action="${wallLayoutPaths.navigation}">
      <label>Navigation bar position<select name="${navigationPositionField}">
        ${navigationPositions.map((position) =>
          `<option value="${position}"${position === layout.navigation ? " selected" : ""}>${escapeHtml(positionLabels[position])}</option>`).join("")}
      </select></label>
      <button type="submit">Save wall layout</button>
    </form>`;
}

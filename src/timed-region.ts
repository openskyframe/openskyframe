// Where the blocks of a household date's timed occurrences are drawn in the timed region: each part's drawn extent in
// steps of a quarter of an hour, the columns of blocks that overlap, the hours the region shows, and the markup hooks that
// carry a block's place. Pure: it reads no clock and no store, and knows nothing of what a block says.
import { timedRegion, wallHooks } from "./browser/wall-markup.ts";
import type { ClockPart } from "./event-timing.ts";

const { stepMinutes, steps, leastSteps, usualHours } = timedRegion;
const stepsInAnHour = 60 / stepMinutes;

/** A block's place on the grid of steps: from the step it starts on to the step it ends on. */
export interface Extent {
  start: number;
  end: number;
}

/**
 * The extent at which a part is drawn: from the step at or before its start to the step at or after its end, and
 * at least one hour tall. A part too near midnight for that ends at midnight and starts one hour before it.
 */
export function drawnExtent({ start, end }: Pick<ClockPart, "start" | "end">): Extent {
  const first = Math.floor(start / stepMinutes);
  const last = Math.max(Math.ceil(end / stepMinutes), first + leastSteps);
  return last > steps ? { start: steps - leastSteps, end: steps } : { start: first, end: last };
}

/** A block as it is arranged: the part it draws (its index among those given), its extent, its column and its group's column count. */
export interface ArrangedBlock extends Extent {
  part: number;
  column: number;
  columns: number;
}

/** The entry that takes a group's last column when the group needs more than may be drawn: how many blocks it stands for. */
export interface MoreEntry extends Extent {
  more: number;
  column: number;
  columns: number;
}

/**
 * The arrangement of a date's parts in the timed region, from their drawn extents. Parts are taken in order of
 * start, then the longer first, then the order given. Blocks whose drawn extents chain together form a group; each
 * takes the first column of its group that is free at its start, and every block of a group has the group's column
 * count. A group that needs more columns than `mostColumns` keeps its columns but the last, which holds one "N more"
 * entry for the group's whole extent in place of the blocks that would be drawn from it on.
 *
 * The entries are answered in the order the parts are taken, each group's "N more" entry after its blocks.
 */
export function arrangedBlocks(parts: readonly Pick<ClockPart, "start" | "end">[], mostColumns: number): (ArrangedBlock | MoreEntry)[] {
  const taken = parts.map((part, index) => ({ part: index, clock: part, ...drawnExtent(part) }))
    .sort((one, other) => one.clock.start - other.clock.start || other.clock.end - one.clock.end || one.part - other.part);
  const entries: (ArrangedBlock | MoreEntry)[] = [];
  let group: { part: number; start: number; end: number; column: number }[] = [];
  const close = () => {
    if (!group.length) return;
    const needed = Math.max(...group.map(({ column }) => column)) + 1;
    const columns = Math.min(needed, mostColumns);
    const drawn = needed > mostColumns ? group.filter(({ column }) => column < mostColumns - 1) : group;
    entries.push(...drawn.map(({ part, start, end, column }) => ({ part, start, end, column, columns })));
    if (drawn.length < group.length) {
      entries.push({
        more: group.length - drawn.length, column: mostColumns - 1, columns,
        start: Math.min(...group.map(({ start }) => start)), end: Math.max(...group.map(({ end }) => end)),
      });
    }
    group = [];
  };
  let groupEnd = -1;
  // The step each column of the open group is free from.
  let freeFrom: number[] = [];
  for (const { part, start, end } of taken) {
    if (start >= groupEnd) {
      close();
      freeFrom = [];
    }
    let column = freeFrom.findIndex((free) => free <= start);
    if (column === -1) column = freeFrom.length;
    freeFrom[column] = end;
    group.push({ part, start, end, column });
    groupEnd = Math.max(groupEnd, end);
  }
  close();
  return entries;
}

/**
 * The clock hours the timed region shows, from the first to the last (24 for the next midnight): 7:00 to 21:00,
 * widened in whole hours to hold every extent given.
 */
export function hoursShown(extents: readonly Extent[]) {
  return {
    first: Math.min(usualHours.first, ...extents.map(({ start }) => Math.floor(start / stepsInAnHour))),
    last: Math.max(usualHours.last, ...extents.map(({ end }) => Math.ceil(end / stepsInAnHour))),
  };
}

/** The markup hooks that place a block, or a "N more" entry, on the timed region's grid. */
export function placed({ start, end }: Extent, column: number, columns: number) {
  return ` ${wallHooks.startStep}="${start}" ${wallHooks.endStep}="${end}" ${wallHooks.column}="${column}" ${wallHooks.columns}="${columns}"`;
}

const clockTime = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });

/**
 * The clock time a step starts at, as the household reads its clock: "9:15 AM". A "N more" entry is named by the
 * step its group is drawn from, so that two groups on one date, which never start on the same step, differ.
 */
export function stepTime(step: number) {
  return clockTime.format(step * stepMinutes * 60_000);
}

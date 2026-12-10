/** The part of a range formatter that `rangeText` reads: a real `Intl.DateTimeFormat`, or one a test stands in. */
export type RangeFormat = Pick<Intl.DateTimeFormat, "format" | "formatRangeToParts">;

// The whitespace around the dash between a range's two ends, and between a time and its AM or PM. Node 22 and 24
// write a range with these; Node 26 writes a plain space before AM or PM.
const aroundTheDash = " ";
const beforeDayPeriod = " ";

/**
 * A range of dates or times written by the formatter given, with the same whitespace on every Node version: the
 * runtime's range formatter changes its whitespace between versions, and a page that shows a range is recorded byte
 * for byte. Every range of dates or times the server writes is written here, never with `formatRange` itself.
 *
 * The dash between the two ends has a thin space on each side, a time has a narrow no-break space before its AM or
 * PM, and every other space is a plain one, as Node 22 and 24 write a range. A range whose two ends are written the
 * same is that one date or time, written as the formatter writes it alone.
 */
export function rangeText(format: RangeFormat, start: Date | number, end: Date | number) {
  const parts = format.formatRangeToParts(start, end);
  if (!parts.some(({ source }) => source === "startRange")) return format.format(start);
  return parts.map(({ type, value, source }, index) => {
    if (type !== "literal") return value;
    const before = parts[index - 1];
    const after = parts[index + 1];
    if (source === "shared" && before?.source === "startRange" && after?.source === "endRange") return value.replace(/\s/g, aroundTheDash);
    if (after?.type === "dayPeriod") return value.replace(/\s/g, beforeDayPeriod);
    return value.replace(/\s/g, " ");
  }).join("");
}

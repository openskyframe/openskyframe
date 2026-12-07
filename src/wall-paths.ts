// The wall display addresses that both the pages and the generated wall scripts build.
export const wallCalendarPath = "/wall/calendar";
export const wallEventsPath = "/wall/events";
export const newWallEventPath = wallEventsPath + "/new";
export const wallEventDetailsPath = wallEventsPath + "/view";
export const wallEventEditPath = wallEventsPath + "/edit";
export const wallEventDeletePath = wallEventsPath + "/delete";

export function wallCalendarUrl(month: string) {
  return `${wallCalendarPath}?month=${month}`;
}

export function wallEventUrl(path: string, id: string, month: string) {
  return `${path}?${new URLSearchParams({ event: id, month })}`;
}

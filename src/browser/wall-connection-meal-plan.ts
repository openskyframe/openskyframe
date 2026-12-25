// The meal plan's part in the connection behaviour at the wall display: it asks the server as every live wall page
// does, and after each snapshot reply asks the meal plan reply whether a meal slot of its week has changed, which
// replaces the page with the week as it is now. The plan holds no draft, so when the connection is lost it leaves for
// the disconnected page of the calendar view its address carries, and nothing of it is kept; once it has left, the
// disconnected calendar returns to that view, and never to the plan.
// Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import { carriedSnapshotParameters, disconnectedCalendarViewUrl, wallMealPlanReplyUrl } from "./wall-addresses.ts";
import { keepLivePageCurrent } from "./wall-connection-live-page.ts";
import type { SnapshotStore } from "./calendar-snapshot.ts";
import type { MealPlanView, WallDisplayAdapters } from "./wall-connection.ts";

export function connectMealPlanView(adapters: WallDisplayAdapters, snapshots: SnapshotStore, view: MealPlanView) {
  keepLivePageCurrent(adapters, snapshots, {
    // The plan is not about the calendar: the snapshot reply is about the calendar view its address carries, the view
    // the wall last showed, and is kept as the disconnected calendar snapshot as it is from a lists page.
    snapshotQuery: () => carriedSnapshotParameters(view.returnView),
    // Asked about the week the page's address names, so that a page of the current week, whose address names none,
    // is replaced by the next week once the household date has moved into it.
    mealPlanReplyUrl: () => wallMealPlanReplyUrl(view.week),
    afterReply: (_reply, _lists, plan) => plan !== undefined && plan.revision !== view.revision ? "reload" : "stay",
    afterConnectionLoss: () => ({ goTo: disconnectedCalendarViewUrl(view.returnView) }),
  });
}

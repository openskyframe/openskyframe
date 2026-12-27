// The meal plan reply: a small reply of the wall display, beside the snapshot reply, which an open plan page asks for
// to learn whether a meal slot of its week has changed. The snapshot reply stays about the calendar alone.
// Browser source (ADR-0013); the server builds the reply to this type, and the connection module reads it.

/**
 * The revision of what a plan page shows, drawn from its week's seven dates and the revision of each of their meal
 * slots, and from whether the display may edit the calendar, which the page's navigation bar says: a page rendered at
 * another revision is out of date. It says nothing else about the plan.
 */
export type MealPlanReply = { revision: string };

/** Reads the body of a meal plan reply. Undefined when it is not the declared shape. */
export function readMealPlanReply(body: string): MealPlanReply | undefined {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof reply !== "object" || reply === null) return undefined;
  const { revision } = reply as Record<string, unknown>;
  return typeof revision === "string" ? { revision } : undefined;
}

/** An event form's page without the calendar behind its panel, which comes after it: what the page itself says. */
export function withoutCalendarBehind(page: string) {
  const [panel, behind] = page.split('<div class="wall-calendar" data-calendar-behind=');
  if (behind === undefined) throw new Error("The page has a calendar behind its panel.");
  return panel;
}

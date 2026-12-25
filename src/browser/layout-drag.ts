// What a drag in the layout editor asks of the draft: a widget dropped at a place in a region is the editor's draft
// step `drop`, which leaves the draft as the "Move earlier", "Move later" and "Move to" buttons would, pressed in turn.
// Browser source (ADR-0013). The server takes the step's action value and the sentence of a refused drop from here
// too, so the two sides cannot drift apart.

/** A widget of the draft as the layout editor lists it: its region, its place there from 0, its name, and the other regions it can be moved to. */
export type ListedWidget = { region: string; index: number; name: string; movesTo: readonly string[] };

/** What a drop asks: the action value the editor's form posts, or why the drop changes nothing. */
export type DropOutcome = { action: string } | { refusal: string };

/**
 * The action value of the step that moves the widget at place `index` (from 0) of one region to place `position`
 * (from 0) of a region, which may be the same one, counting the places of that region as they are after the move.
 */
export function dropAction(region: string, index: number, to: string, position: number) {
  return "drop:" + region + ":" + (index + 1) + ":" + to + ":" + (position + 1);
}

/** What the editor says when a widget cannot be placed in a region, whether a button or a drag asked for it. */
export function cannotBePlacedSentence(name: string, region: string) {
  return name.charAt(0).toUpperCase() + name.slice(1) + " cannot be placed in the " + region + " region.";
}

/**
 * What dropping the widget given asks of the draft, when it is dropped in the region named with `before` of that
 * region's widgets, as they are listed while it is dragged, before the drop. Nothing when it is dropped where it is.
 */
export function dropOutcome(widget: ListedWidget, region: string, before: number): DropOutcome | undefined {
  if (region !== widget.region) {
    if (!widget.movesTo.includes(region)) return { refusal: cannotBePlacedSentence(widget.name, region) };
    return { action: dropAction(widget.region, widget.index, region, before) };
  }
  // The widget itself is among those listed before a place below it.
  const position = before > widget.index ? before - 1 : before;
  return position === widget.index ? undefined : { action: dropAction(widget.region, widget.index, region, position) };
}

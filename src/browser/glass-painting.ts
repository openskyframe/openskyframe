// The glass look of the wall display's pages (#352) on a canvas: the wash behind everything, and a capsule of glass with
// its lens edge. A canvas cannot blur what lies under it without slowing the display down, and need not: what the page
// blurs under its glass is the wash, which is as smooth as it gets. So the glass here is opaque, in the colours that the
// page's glass has over the wash (design-tokens.ts), and is painted once, not with each frame.
// Browser source (ADR-0013). It draws on the brush it is given and knows no page.
import type { Brush, ScreensaverTheme } from "./screensaver.ts";

type Box = { x: number; y: number; width: number; height: number };

/** The same colour, "#RRGGBB" with or without its opacity, with none of it left: what it fades to. */
const clearOf = (colour: string) => colour.slice(0, 7) + "00";

/** The line of a CSS gradient at an angle over a box: long enough that its corners have the first and the last colour. */
function lineAt(angle: number, { x, y, width, height }: Box) {
  const [across, down] = [Math.sin(angle * Math.PI / 180), -Math.cos(angle * Math.PI / 180)];
  const half = (Math.abs(width * across) + Math.abs(height * down)) / 2;
  const [middleX, middleY] = [x + width / 2, y + height / 2];
  return [middleX - across * half, middleY - down * half, middleX + across * half, middleY + down * half] as const;
}

/** Paints the ground of a whole screen: the page's wash, or its plain background where the page has none. */
export function paintWash(brush: Brush, { width, height }: { width: number; height: number }, { colours, plain }: ScreensaverTheme) {
  if (plain) {
    brush.fillStyle = colours.background;
    brush.fillRect(0, 0, width, height);
    return;
  }
  const base = brush.createLinearGradient(...lineAt(115, { x: 0, y: 0, width, height }));
  for (const [at, colour] of [[0, colours.washStart], [0.46, colours.washMiddle], [1, colours.washEnd]] as const) base.addColorStop(at, colour);
  brush.fillStyle = base;
  brush.fillRect(0, 0, width, height);
  // Each field of colour is as wide, as high and as far across and down as a share of the screen, whole up to one share of itself and gone at another.
  for (const [colour, wide, high, across, down, whole, gone] of [
    [colours.washLowerLeft, 0.64, 0.58, -0.04, 1.04, 0.46, 0.76], [colours.washRight, 0.58, 0.6, 1.04, 0.46, 0.4, 0.78], [colours.washLowerRight, 0.7, 0.62, 0.88, 1.12, 0.58, 0.74],
  ] as const) {
    const field = brush.createRadialGradient(0, 0, 0, 0, 0, 1);
    for (const [at, of] of [[0, colour], [whole, colour], [gone, clearOf(colour)]] as const) field.addColorStop(at, of);
    brush.save();
    brush.translate(across * width, down * height);
    brush.scale(wide * width, high * height);
    brush.fillStyle = field;
    brush.fillRect(-across / wide, -down / high, 1 / wide, 1 / high);
    brush.restore();
  }
}

/**
 * Paints a capsule of glass, or one of another fill with the same lens edge. The first of its corners' colours is that
 * of the upper left. Of what `moves`, the light inside is softer and the hairline round it is left to its shadow, since each
 * line that passes a place counts as a flash (falling-pace.ts) and slows the picture down. A wide capsule that lies at the left of the page has only the first of the wash beneath it.
 */
export function paintGlass(brush: Brush, box: Box, radius: number, { colours, plain }: ScreensaverTheme, { fill, atLeft = false, moves = false }: { fill?: unknown; atLeft?: boolean; moves?: boolean } = {}) {
  const { x, y, width, height } = box;
  const outline = (inset: number) => {
    brush.beginPath();
    brush.roundRect(x + inset, y + inset, width - 2 * inset, height - 2 * inset, Math.max(0, Math.min(radius, width / 2, height / 2) - inset));
  };
  const body = brush.createLinearGradient(...lineAt(115, atLeft ? { ...box, width: width * 1.75 } : box));
  for (const [at, colour] of (atLeft ? [[0, colours.glassStart], [1, colours.glassMiddle]] : [[0, colours.glassStart], [0.46, colours.glassMiddle], [1, colours.glassEnd]]) as [number, string][]) body.addColorStop(at, colour);
  const { globalAlpha } = brush;
  if (!moves && !plain) {
    // The shadow it casts, in as many layers as it takes to look soft.
    brush.save();
    brush.translate(0, 7);
    brush.globalAlpha = globalAlpha / 7;
    brush.fillStyle = colours.shadow;
    for (let wider = -4; wider < 10; wider += 2) {
      outline(-wider);
      brush.fill();
    }
    brush.restore();
  }
  outline(0);
  brush.fillStyle = fill ?? (plain ? colours.surface : body);
  brush.fill();
  if (plain) {
    outline(1);
    brush.strokeStyle = colours.secondary;
    brush.lineWidth = 2;
    brush.stroke();
    return;
  }

  brush.save();
  outline(0);
  brush.clip();
  // The light inside its top, and the shade inside its foot.
  for (const [colour, from, reach] of [[colours.highlight, y, 6], [colours.shading, y + height, -Math.min(14, height / 3)]] as const) {
    const fades = brush.createLinearGradient(0, from, 0, from + reach);
    fades.addColorStop(0, colour);
    fades.addColorStop(1, clearOf(colour));
    brush.globalAlpha = globalAlpha * (moves && colour === colours.highlight ? 0.4 : colour === colours.shading ? 0.55 : 1);
    brush.fillStyle = fades;
    brush.fillRect(x, Math.min(from, from + reach), width, Math.abs(reach));
  }
  brush.restore();
  const edge = brush.createLinearGradient(...lineAt(150, box));
  for (const [at, colour] of [[0, colours.rimStart], [0.33, colours.rimUpper], [0.63, colours.rimLower], [1, colours.rimEnd]] as const) edge.addColorStop(at, colour);
  outline(1);
  brush.strokeStyle = edge;
  brush.lineWidth = 2;
  brush.stroke();
  if (moves) return;
  outline(-0.5);
  brush.strokeStyle = colours.hairline;
  brush.lineWidth = 1;
  brush.stroke();
}

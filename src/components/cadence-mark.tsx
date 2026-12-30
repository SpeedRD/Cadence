/**
 * The Cadence logo: a disc that is half solid (the part of the pay period
 * behind you) and half day bars (today, then the days left). This file owns
 * the geometry; the app icons (app-icon-mark.tsx) and the sidebar draw the
 * same shapes with their own colours.
 *
 * `src/app/favicon.ico` is a static export of the same shapes on the dark
 * tile, so a change here means exporting it again.
 */
export const MARK_VIEWBOX = "0 0 1024 1024";

/** The solid half: a half disc of radius 296 whose flat edge is at x=516. */
export const MARK_HALF = "M516 216 A296 296 0 0 0 516 808 Z";

/** Bars 66 wide with round ends, each as tall as the disc is at its centre. */
export const MARK_BARS = [
  { part: "today", x: 547, y: 223, height: 578 },
  { part: "left", x: 643, y: 263, height: 498 },
  { part: "left", x: 735, y: 357, height: 310 },
] as const;

export const MARK_BAR_WIDTH = 66;

/** Crops the empty margin the icon needs, so the mark fills its box in the UI. */
const TIGHT_VIEWBOX = "212 212 600 600";

/** The logo in the UI, in the theme's own foreground and primary. */
export function CadenceMark({ className }: { className?: string }) {
  return (
    <svg viewBox={TIGHT_VIEWBOX} className={className} aria-hidden="true">
      <path d={MARK_HALF} className="fill-foreground" />
      {MARK_BARS.map((bar) => (
        <rect
          key={bar.x}
          x={bar.x}
          y={bar.y}
          width={MARK_BAR_WIDTH}
          height={bar.height}
          rx={MARK_BAR_WIDTH / 2}
          className={bar.part === "today" ? "fill-primary" : "fill-foreground/45"}
        />
      ))}
    </svg>
  );
}

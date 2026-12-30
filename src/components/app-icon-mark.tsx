import {
  MARK_BARS,
  MARK_BAR_WIDTH,
  MARK_HALF,
  MARK_VIEWBOX,
} from "@/components/cadence-mark";

/**
 * The app icons: the Cadence logo (cadence-mark.tsx) as ImageResponse
 * (Satori) draws it for icon.tsx and apple-icon.tsx, so it is plain
 * attributes and hex: Satori reads neither Tailwind classes nor oklch.
 *
 * Unless noted, a colour is a globals.css token resolved to sRGB (CSS Color 4
 * math).
 */
export const ICON_COLORS = {
  /** `.dark --background: oklch(0.163 0.0095 248)` */
  background: "#0b0e12",
  /** `:root --background: oklch(0.985 0.002 240)` */
  lightBackground: "#f9fafb",
  /** `.dark --foreground: oklch(0.955 0.004 250)` */
  foreground: "#eef0f3",
  /** `.dark --primary: oklch(0.808 0.098 197)` */
  primary: "#6ad4d6",
  /** Icon only: the days left, a grey between the two above. */
  daysLeft: "#7a828d",
  /**
   * Icon only: one teal, between the light and dark themes' primaries, that
   * reads on a white tile (3.7:1) and on a near-black one (5:1).
   */
  adaptive: "#17929a",
} as const;

/**
 * @param variant  "tile" is the full-colour logo on the opaque dark ground.
 *                 "adaptive" is one teal on a transparent ground, for iOS to
 *                 put its own tile behind (see apple-icon.tsx).
 *
 * The mark stays inside the centre 60%, which is within the 80% circle a
 * maskable (Android adaptive) icon guarantees to show.
 */
export function AppIconMark({
  size,
  variant = "tile",
}: {
  size: number;
  variant?: "tile" | "adaptive";
}) {
  const adaptive = variant === "adaptive";
  const colors = adaptive
    ? { half: ICON_COLORS.adaptive, today: ICON_COLORS.adaptive, left: ICON_COLORS.adaptive }
    : { half: ICON_COLORS.foreground, today: ICON_COLORS.primary, left: ICON_COLORS.daysLeft };

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        ...(adaptive ? {} : { background: ICON_COLORS.background }),
      }}
    >
      <svg width={size} height={size} viewBox={MARK_VIEWBOX}>
        <path d={MARK_HALF} fill={colors.half} />
        {MARK_BARS.map((bar) => (
          <rect
            key={bar.x}
            x={bar.x}
            y={bar.y}
            width={MARK_BAR_WIDTH}
            height={bar.height}
            rx={MARK_BAR_WIDTH / 2}
            fill={colors[bar.part]}
            fillOpacity={adaptive && bar.part === "left" ? 0.55 : 1}
          />
        ))}
      </svg>
    </div>
  );
}

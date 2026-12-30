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
  /** Icon only: the iPhone tile, a deeper step of the same teal. */
  tealGround: "#0f7a82",
  /** Icon only: the days left on that tile, white at about 60%. */
  tealDaysLeft: "#9fcacd",
} as const;

/**
 * @param variant  "tile" is the full-colour logo on the dark ground; "teal" is
 *                 the white logo on a teal ground, for iOS (see apple-icon.tsx).
 *                 Both grounds are opaque and one flat colour.
 *
 * The mark stays inside the centre 60%, which is within the 80% circle a
 * maskable (Android adaptive) icon guarantees to show.
 */
export function AppIconMark({
  size,
  variant = "tile",
}: {
  size: number;
  variant?: "tile" | "teal";
}) {
  const colors =
    variant === "teal"
      ? {
          ground: ICON_COLORS.tealGround,
          half: "#ffffff",
          today: "#ffffff",
          left: ICON_COLORS.tealDaysLeft,
        }
      : {
          ground: ICON_COLORS.background,
          half: ICON_COLORS.foreground,
          today: ICON_COLORS.primary,
          left: ICON_COLORS.daysLeft,
        };

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        background: colors.ground,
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
          />
        ))}
      </svg>
    </div>
  );
}

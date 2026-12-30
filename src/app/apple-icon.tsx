import { ImageResponse } from "next/og";

import { AppIconMark } from "@/components/app-icon-mark";

/**
 * `<link rel="apple-touch-icon">`: what "Add to Home Screen" on an iPhone
 * uses instead of the manifest's icons. Same logo as icon.tsx, but with a
 * transparent ground, on purpose: recent iOS (seen on 27.2) then puts its own
 * tile behind it and changes that tile with the Home Screen's Default, Dark,
 * Clear and Tinted styles. An opaque icon looks the same in all four. Apple
 * does not document this; older iOS shows a black tile, which the single teal
 * also reads on. An installed icon never updates: remove it and add it again.
 */
export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(<AppIconMark size={size.width} variant="adaptive" />, size);
}

import { ImageResponse } from "next/og";

import { AppIconMark } from "@/components/app-icon-mark";

/**
 * `<link rel="apple-touch-icon">`: what "Add to Home Screen" on an iPhone
 * uses instead of the manifest's icons. Same logo as icon.tsx, but white on
 * one flat teal: on iOS 27.3 another home-screen icon with a flat colour
 * ground was seen turning dark in the Dark style, while a transparent ground
 * got a black tile in Default. Apple documents neither. An installed icon
 * never updates: remove it and add it again.
 */
export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(<AppIconMark size={size.width} variant="teal" />, size);
}

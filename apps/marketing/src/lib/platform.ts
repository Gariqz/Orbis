import type { ReleaseAssetKind } from "./releases";

export type Platform = "mac" | "win" | "linux" | "ios" | "android";
export type Arch = "arm64" | "x64";

export function detectPlatform(userAgent: string, maxTouchPoints = 0): Platform | null {
  // Mobile checks come first: Android user agents contain "Linux" and iOS
  // user agents contain "Mac OS X".
  if (/Android/i.test(userAgent)) return "android";
  if (/iPhone|iPad|iPod/i.test(userAgent)) return "ios";
  if (/Win/i.test(userAgent)) return "win";
  // iPadOS Safari sends a Mac user agent by default; only the touch screen
  // tells it apart from a Mac.
  if (/Mac/i.test(userAgent)) return maxTouchPoints > 1 ? "ios" : "mac";
  if (/Linux/i.test(userAgent)) return "linux";
  return null;
}

export function detectArch(userAgent: string): Arch {
  if (/arm64|aarch64|Apple Silicon/i.test(userAgent)) return "arm64";
  if (/Win64|WOW64|x86_64|amd64|x64/i.test(userAgent)) return "x64";
  // Modern macOS browsers freeze the UA to "Intel Mac OS X", and Orbis ships arm64 macOS builds.
  if (/Mac/i.test(userAgent)) return "arm64";
  return "x64";
}

export function getPreferredAssetKind(
  platform: Platform | null,
  arch: Arch = "x64",
): ReleaseAssetKind | null {
  switch (platform) {
    case "mac":
      return "mac-arm64";
    case "win":
      return arch === "arm64" ? "win-arm64" : "win-x64";
    case "linux":
      return "linux-appimage";
    case "android":
      return "android-apk";
    case "ios":
    case null:
      return null;
  }
}

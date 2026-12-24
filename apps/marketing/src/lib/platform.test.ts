import { describe, expect, it } from "vite-plus/test";

import { detectArch, detectPlatform, getPreferredAssetKind } from "./platform";

describe("detectPlatform and getPreferredAssetKind", () => {
  it.each([
    {
      // Android user agents also contain "Linux".
      name: "Android",
      userAgent:
        "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36",
      maxTouchPoints: 5,
      platform: "android",
      arch: "x64",
      assetKind: "android-apk",
    },
    {
      name: "iPhone",
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 Version/18.6 Mobile/15E148 Safari/604.1",
      maxTouchPoints: 5,
      platform: "ios",
      arch: "arm64",
      assetKind: null,
    },
    {
      // iPad Safari sends a desktop Mac user agent by default.
      name: "iPad with a desktop user agent",
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.6 Safari/605.1.15",
      maxTouchPoints: 5,
      platform: "ios",
      arch: "arm64",
      assetKind: null,
    },
    {
      name: "macOS",
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.6 Safari/605.1.15",
      maxTouchPoints: 0,
      platform: "mac",
      arch: "arm64",
      assetKind: "mac-arm64",
    },
    {
      name: "Windows x64",
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36",
      maxTouchPoints: 0,
      platform: "win",
      arch: "x64",
      assetKind: "win-x64",
    },
    {
      name: "Windows ARM64",
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; ARM64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36",
      maxTouchPoints: 0,
      platform: "win",
      arch: "arm64",
      assetKind: "win-arm64",
    },
    {
      name: "Linux x86_64",
      userAgent:
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36",
      maxTouchPoints: 0,
      platform: "linux",
      arch: "x64",
      assetKind: "linux-appimage",
    },
    {
      name: "Unknown user agent",
      userAgent: "curl/8.7.1",
      maxTouchPoints: 0,
      platform: null,
      arch: "x64",
      assetKind: null,
    },
  ] as const)(
    "$name resolves to $platform ($arch) -> $assetKind",
    ({ userAgent, maxTouchPoints, platform, arch, assetKind }) => {
      const detectedPlatform = detectPlatform(userAgent, maxTouchPoints);
      const detectedArch = detectArch(userAgent);
      expect(detectedPlatform).toBe(platform);
      expect(detectedArch).toBe(arch);
      expect(getPreferredAssetKind(detectedPlatform, detectedArch)).toBe(assetKind);
    },
  );
});

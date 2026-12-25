import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  fetchLatestRelease,
  findReleaseAsset,
  formatBytes,
  RELEASES_URL,
  type ReleaseAsset,
} from "./releases";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("releases repository config", () => {
  it("points releases URL to Gariqz/Orbis", () => {
    expect(RELEASES_URL).toBe("https://github.com/Gariqz/Orbis/releases");
  });
});

describe("fetchLatestRelease", () => {
  it("requests the Gariqz/Orbis latest release endpoint and caches under orbis-*", async () => {
    const release = {
      tag_name: "v0.5.1",
      html_url: "https://github.com/Gariqz/Orbis/releases/tag/v0.5.1",
      published_at: "2026-12-01T00:00:00Z",
      assets: [
        {
          name: "Orbis-Rust-0.5.1-arm64.dmg",
          browser_download_url:
            "https://github.com/Gariqz/Orbis/releases/download/v0.5.1/Orbis-Rust-0.5.1-arm64.dmg",
          size: 178_677_350,
        },
      ],
    };
    const setItem = vi.fn();
    const fetchMock = vi.fn(async () => Response.json(release));

    vi.stubGlobal("sessionStorage", { getItem: () => null, setItem });
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchLatestRelease("stable")).resolves.toEqual(release);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.github.com/repos/Gariqz/Orbis/releases/latest",
    );
    expect(setItem).toHaveBeenCalledWith("orbis-stable-release", JSON.stringify(release));
  });

  it("rejects a GitHub API error response instead of returning it as a release", async () => {
    vi.stubGlobal("sessionStorage", { getItem: () => null });
    vi.stubGlobal("fetch", async () =>
      Response.json({ message: "API rate limit exceeded" }, { status: 403 }),
    );

    await expect(fetchLatestRelease("stable")).rejects.toThrow("403");
  });

  it("fetches release data when session storage access fails", async () => {
    const release = {
      tag_name: "v0.5.1",
      html_url: "https://github.com/Gariqz/Orbis/releases/tag/v0.5.1",
      published_at: "2026-12-01T00:00:00Z",
      assets: [],
    };
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("Storage access denied");
      },
      setItem: () => {
        throw new Error("Storage access denied");
      },
    });
    vi.stubGlobal("fetch", async () => Response.json(release));

    await expect(fetchLatestRelease("stable")).resolves.toEqual(release);
  });
});

describe("findReleaseAsset", () => {
  const assets: ReleaseAsset[] = [
    { name: "Orbis-Rust-0.5.1-arm64.dmg.sig", browser_download_url: "https://example.com/dmg.sig" },
    {
      name: "Orbis-legacy-0.4.0-arm64.dmg",
      browser_download_url: "https://example.com/legacy.dmg",
    },
    { name: "Orbis-Rust-0.5.1-arm64.dmg", browser_download_url: "https://example.com/mac.dmg" },
    {
      name: "Orbis-Rust-0.4.2-x64-setup.exe",
      browser_download_url: "https://example.com/win-x64.exe",
    },
    {
      name: "Orbis-Rust-0.4.2-arm64-setup.exe",
      browser_download_url: "https://example.com/win-arm64.exe",
    },
    {
      name: "Orbis-0.5.1-amd64.AppImage",
      browser_download_url: "https://example.com/linux.AppImage",
    },
    { name: "Orbis-0.5.1-amd64.deb", browser_download_url: "https://example.com/linux.deb" },
    { name: "orbis-0.5.1-arm64.apk", browser_download_url: "https://example.com/android.apk" },
    { name: "SHA256SUMS.txt", browser_download_url: "https://example.com/SHA256SUMS.txt" },
  ];

  it("prefers Orbis-Rust-* assets over generic fallbacks and skips signatures", () => {
    expect(findReleaseAsset(assets, "mac-arm64")?.name).toBe("Orbis-Rust-0.5.1-arm64.dmg");
    expect(findReleaseAsset(assets, "win-x64")?.name).toBe("Orbis-Rust-0.4.2-x64-setup.exe");
    expect(findReleaseAsset(assets, "win-arm64")?.name).toBe("Orbis-Rust-0.4.2-arm64-setup.exe");
    expect(findReleaseAsset(assets, "linux-appimage")?.name).toBe("Orbis-0.5.1-amd64.AppImage");
    expect(findReleaseAsset(assets, "linux-deb")?.name).toBe("Orbis-0.5.1-amd64.deb");
    expect(findReleaseAsset(assets, "android-apk")?.name).toBe("orbis-0.5.1-arm64.apk");
    expect(findReleaseAsset(assets, "checksums")?.name).toBe("SHA256SUMS.txt");
  });

  it("falls back to generic *-arm64.dmg / *-x64*.exe / *-arm64*.exe names", () => {
    const fallbackAssets: ReleaseAsset[] = [
      { name: "orbis-desktop-0.5.1-arm64.dmg", browser_download_url: "https://example.com/f1" },
      { name: "orbis-desktop-0.4.2-x64.exe", browser_download_url: "https://example.com/f2" },
      { name: "orbis-desktop-0.4.2-arm64.exe", browser_download_url: "https://example.com/f3" },
    ];
    expect(findReleaseAsset(fallbackAssets, "mac-arm64")?.name).toBe(
      "orbis-desktop-0.5.1-arm64.dmg",
    );
    expect(findReleaseAsset(fallbackAssets, "win-x64")?.name).toBe("orbis-desktop-0.4.2-x64.exe");
    expect(findReleaseAsset(fallbackAssets, "win-arm64")?.name).toBe(
      "orbis-desktop-0.4.2-arm64.exe",
    );
  });

  it("matches v0.6.0 release assets across desktop, Linux, Android, and SHA256SUMS", () => {
    const v060Assets: ReleaseAsset[] = [
      {
        name: "Orbis-Rust-0.6.0-arm64.dmg.sig",
        browser_download_url: "https://example.com/0.6.0.dmg.sig",
      },
      {
        name: "Orbis-Rust-0.6.0-arm64.dmg",
        browser_download_url: "https://example.com/0.6.0.dmg",
      },
      {
        name: "Orbis-Rust-0.6.0-x64-setup.exe",
        browser_download_url: "https://example.com/0.6.0-x64.exe",
      },
      {
        name: "Orbis-Rust-0.6.0-arm64-setup.exe",
        browser_download_url: "https://example.com/0.6.0-arm64.exe",
      },
      {
        name: "Orbis-0.6.0-amd64.AppImage",
        browser_download_url: "https://example.com/0.6.0.AppImage",
      },
      {
        name: "Orbis-0.6.0-amd64.deb",
        browser_download_url: "https://example.com/0.6.0.deb",
      },
      {
        name: "orbis-0.6.0-arm64.apk",
        browser_download_url: "https://example.com/0.6.0.apk",
      },
      {
        name: "SHA256SUMS.txt",
        browser_download_url: "https://example.com/SHA256SUMS.txt",
      },
    ];
    expect(findReleaseAsset(v060Assets, "mac-arm64")?.name).toBe("Orbis-Rust-0.6.0-arm64.dmg");
    expect(findReleaseAsset(v060Assets, "win-x64")?.name).toBe("Orbis-Rust-0.6.0-x64-setup.exe");
    expect(findReleaseAsset(v060Assets, "win-arm64")?.name).toBe(
      "Orbis-Rust-0.6.0-arm64-setup.exe",
    );
    expect(findReleaseAsset(v060Assets, "linux-appimage")?.name).toBe("Orbis-0.6.0-amd64.AppImage");
    expect(findReleaseAsset(v060Assets, "linux-deb")?.name).toBe("Orbis-0.6.0-amd64.deb");
    expect(findReleaseAsset(v060Assets, "android-apk")?.name).toBe("orbis-0.6.0-arm64.apk");
    expect(findReleaseAsset(v060Assets, "checksums")?.name).toBe("SHA256SUMS.txt");
  });
});

describe("formatBytes", () => {
  it("formats missing or invalid sizes as null", () => {
    expect(formatBytes(undefined)).toBeNull();
    expect(formatBytes(Number.NaN)).toBeNull();
    expect(formatBytes(-1)).toBeNull();
  });

  it("formats binary byte units cleanly", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KiB");
    expect(formatBytes(Math.round(170.4 * 1024 * 1024))).toBe("170.4 MiB");
    expect(formatBytes(2 * 1024 * 1024 * 1024)).toBe("2.00 GiB");
  });
});

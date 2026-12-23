import type { DesktopUpdateState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  formatUpdateBytes,
  resolveDownloadPercent,
  shouldShowFloatingUpdateBanner,
} from "./DesktopUpdateModal";

const baseState: DesktopUpdateState = {
  enabled: true,
  status: "idle",
  channel: "latest",
  currentVersion: "0.2.0",
  hostArch: "arm64",
  appArch: "arm64",
  runningUnderArm64Translation: false,
  availableVersion: null,
  downloadedVersion: null,
  releaseNotes: [],
  releaseNotesMarkdown: null,
  omittedReleaseCount: 0,
  downloadPercent: null,
  assetSizeBytes: null,
  downloadedBytes: null,
  checksumStatus: null,
  skippedVersion: null,
  snoozedUntil: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};

const NOW_MS = Date.parse("2026-12-23T12:00:00.000Z");

describe("shouldShowFloatingUpdateBanner", () => {
  it("returns false when state is null or status is not available/downloading/downloaded", () => {
    expect(shouldShowFloatingUpdateBanner(null, NOW_MS)).toBe(false);
    for (const status of ["disabled", "idle", "checking", "up-to-date", "error"] as const) {
      expect(
        shouldShowFloatingUpdateBanner({ ...baseState, status, availableVersion: "0.3.0" }, NOW_MS),
      ).toBe(false);
    }
  });

  it("returns false when availableVersion is missing or blank", () => {
    expect(
      shouldShowFloatingUpdateBanner(
        { ...baseState, status: "available", availableVersion: null },
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      shouldShowFloatingUpdateBanner(
        { ...baseState, status: "available", availableVersion: "   " },
        NOW_MS,
      ),
    ).toBe(false);
  });

  it("returns true for available, downloading, and downloaded when not skipped or snoozed", () => {
    for (const status of ["available", "downloading", "downloaded"] as const) {
      expect(
        shouldShowFloatingUpdateBanner({ ...baseState, status, availableVersion: "0.3.0" }, NOW_MS),
      ).toBe(true);
    }
  });

  it("returns false when skippedVersion matches availableVersion", () => {
    expect(
      shouldShowFloatingUpdateBanner(
        {
          ...baseState,
          status: "available",
          availableVersion: "0.3.0",
          skippedVersion: "0.3.0",
        },
        NOW_MS,
      ),
    ).toBe(false);

    expect(
      shouldShowFloatingUpdateBanner(
        {
          ...baseState,
          status: "available",
          availableVersion: "0.3.1",
          skippedVersion: "0.3.0",
        },
        NOW_MS,
      ),
    ).toBe(true);
  });

  it("respects snoozedUntil in the future vs past or equal to nowMs", () => {
    expect(
      shouldShowFloatingUpdateBanner(
        {
          ...baseState,
          status: "available",
          availableVersion: "0.3.0",
          snoozedUntil: "2026-12-24T12:00:00.000Z",
        },
        NOW_MS,
      ),
    ).toBe(false);

    expect(
      shouldShowFloatingUpdateBanner(
        {
          ...baseState,
          status: "available",
          availableVersion: "0.3.0",
          snoozedUntil: "2026-12-23T12:00:00.000Z",
        },
        NOW_MS,
      ),
    ).toBe(true);

    expect(
      shouldShowFloatingUpdateBanner(
        {
          ...baseState,
          status: "available",
          availableVersion: "0.3.0",
          snoozedUntil: "2026-12-23T11:59:59.000Z",
        },
        NOW_MS,
      ),
    ).toBe(true);
  });
});

describe("formatUpdateBytes", () => {
  it("formats null, invalid, and valid byte counts cleanly", () => {
    expect(formatUpdateBytes(null)).toBe("0 B");
    expect(formatUpdateBytes(undefined)).toBe("0 B");
    expect(formatUpdateBytes(-10)).toBe("0 B");
    expect(formatUpdateBytes(Number.NaN)).toBe("0 B");
    expect(formatUpdateBytes(0)).toBe("0 B");
    expect(formatUpdateBytes(512)).toBe("512 B");
    expect(formatUpdateBytes(1024 * 1024)).toBe("1.00 MB");
    expect(formatUpdateBytes(45 * 1024 * 1024)).toBe("45.0 MB");
    expect(formatUpdateBytes(128 * 1024 * 1024)).toBe("128 MB");
  });
});

describe("resolveDownloadPercent", () => {
  it("clamps explicit downloadPercent to 0..100", () => {
    expect(resolveDownloadPercent(null)).toBe(0);
    expect(resolveDownloadPercent({ ...baseState, downloadPercent: -12 })).toBe(0);
    expect(resolveDownloadPercent({ ...baseState, downloadPercent: 42.5 })).toBe(42.5);
    expect(resolveDownloadPercent({ ...baseState, downloadPercent: 140 })).toBe(100);
  });

  it("derives clamped percentage from downloadedBytes / assetSizeBytes when downloadPercent is null", () => {
    expect(
      resolveDownloadPercent({
        ...baseState,
        status: "downloading",
        downloadPercent: null,
        downloadedBytes: 50,
        assetSizeBytes: 200,
      }),
    ).toBe(25);
    expect(
      resolveDownloadPercent({
        ...baseState,
        status: "downloading",
        downloadPercent: null,
        downloadedBytes: 300,
        assetSizeBytes: 200,
      }),
    ).toBe(100);
    expect(
      resolveDownloadPercent({
        ...baseState,
        status: "downloading",
        downloadPercent: null,
        downloadedBytes: 100,
        assetSizeBytes: 0,
      }),
    ).toBe(0);
    expect(
      resolveDownloadPercent({
        ...baseState,
        status: "downloaded",
        downloadPercent: null,
        downloadedBytes: null,
        assetSizeBytes: null,
      }),
    ).toBe(100);
  });
});

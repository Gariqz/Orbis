import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { resolveAppVersion } from "./branding";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("resolveAppVersion", () => {
  it("prefers non-empty trimmed Tauri init appVersion over env version", () => {
    expect(resolveAppVersion({ __T3_TAURI_INIT__: { appVersion: " 0.5.1 " } }, "0.4.0")).toBe(
      "0.5.1",
    );
  });

  it("falls back to env version or 0.0.0 when Tauri init appVersion is missing or blank", () => {
    expect(resolveAppVersion({ __T3_TAURI_INIT__: { appVersion: "   " } }, "0.4.0")).toBe("0.4.0");
    expect(resolveAppVersion({ __T3_TAURI_INIT__: {} }, "0.4.0")).toBe("0.4.0");
    expect(resolveAppVersion(undefined, "0.4.0")).toBe("0.4.0");
    expect(resolveAppVersion(undefined, "")).toBe("0.0.0");
    expect(resolveAppVersion(undefined, "   ")).toBe("0.0.0");
  });

  it("sets APP_VERSION from window.__T3_TAURI_INIT__ on module load", async () => {
    vi.resetModules();
    vi.stubGlobal("window", {
      __T3_TAURI_INIT__: { appVersion: "0.5.1" },
    });
    const { APP_VERSION } = await import("./branding");
    expect(APP_VERSION).toBe("0.5.1");
  });
});

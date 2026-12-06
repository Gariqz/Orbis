import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  countPreviewDiagnostics,
  formatPreviewErrorFixPrompt,
  mergePreviewDiagnostics,
  readTauriPreviewDiagnostics,
  type TauriPreviewDiagnosticsBridge,
} from "./capturePreviewErrors.logic";

describe("countPreviewDiagnostics", () => {
  it("counts unique non-empty console errors and failed requests", () => {
    expect(countPreviewDiagnostics([], [])).toBe(0);
    expect(countPreviewDiagnostics(["  ", "\n"], [""])).toBe(0);
    expect(
      countPreviewDiagnostics(
        ["TypeError: boom", "TypeError: boom", "ReferenceError: x"],
        ["GET /api/data -> 500", "GET /api/data -> 500"],
      ),
    ).toBe(3);
  });
});

describe("formatPreviewErrorFixPrompt", () => {
  it("returns an actionable fallback prompt when no diagnostics were captured", () => {
    const prompt = formatPreviewErrorFixPrompt({
      url: null,
      title: "  ",
      consoleErrors: ["   "],
      failedRequests: [],
    });

    expect(prompt).toContain("URL: (unknown URL)");
    expect(prompt).not.toContain("Page title:");
    expect(prompt).toContain("No console errors or failed network requests were captured.");
  });

  it("includes URL, title, and deduplicated console errors and failed requests", () => {
    const prompt = formatPreviewErrorFixPrompt({
      url: "http://localhost:5733/dashboard",
      title: "Dashboard",
      consoleErrors: [
        "TypeError: Cannot read properties of undefined",
        "  TypeError: Cannot read properties of undefined  ",
        "Uncaught Error: Network failure",
      ],
      failedRequests: [
        "GET http://localhost:5733/api/user -> 500",
        "GET http://localhost:5733/api/user -> 500",
      ],
    });

    expect(prompt).toContain("URL: http://localhost:5733/dashboard");
    expect(prompt).toContain("Page title: Dashboard");
    expect(prompt).toContain("Console errors (2):");
    expect(prompt).toContain("- TypeError: Cannot read properties of undefined");
    expect(prompt).toContain("- Uncaught Error: Network failure");
    expect(prompt).toContain("Failed requests (1):");
    expect(prompt).toContain("- GET http://localhost:5733/api/user -> 500");
  });

  it("bounds lines, item chars, item count, and total prompt length", () => {
    const multilineError = [
      "Error: stack overflow",
      "at a (app.tsx:1:1)",
      "at b (app.tsx:2:2)",
      "at c (app.tsx:3:3)",
      "at d (app.tsx:4:4)",
      "at e (app.tsx:5:5)",
    ].join("\n");
    const manyErrors = Array.from(
      { length: 15 },
      (_, index) => `Error #${index + 1}: ${"x".repeat(400)}`,
    );

    const prompt = formatPreviewErrorFixPrompt({
      url: "http://localhost:3000",
      consoleErrors: [multilineError, ...manyErrors],
      failedRequests: Array.from(
        { length: 12 },
        (_, index) => `POST /api/item/${index} -> 502 ${"y".repeat(350)}`,
      ),
    });

    expect(prompt).not.toContain("at e (app.tsx:5:5)");
    expect(prompt).not.toContain("x".repeat(250));
    expect(prompt).toContain("Console errors (16):");
    expect(prompt).toContain("- … and 8 more");
    expect(prompt).toContain("Failed requests (12):");
    expect(prompt).toContain("- … and 4 more");
    expect(prompt.length).toBeLessThanOrEqual(4_000);
  });
});

describe("mergePreviewDiagnostics", () => {
  it("returns empty arrays for empty, null, or whitespace-only inputs", () => {
    expect(mergePreviewDiagnostics({})).toEqual({
      consoleErrors: [],
      failedRequests: [],
    });
    expect(
      mergePreviewDiagnostics({
        loadFailure: "   \n ",
        liveDiagnostics: null,
      }),
    ).toEqual({
      consoleErrors: [],
      failedRequests: [],
    });
  });

  it("handles loadFailure only", () => {
    expect(
      mergePreviewDiagnostics({
        loadFailure: "  http://localhost:5733 failed (-102): ERR_CONNECTION_REFUSED  ",
      }),
    ).toEqual({
      consoleErrors: ["http://localhost:5733 failed (-102): ERR_CONNECTION_REFUSED"],
      failedRequests: [],
    });
  });

  it("handles liveDiagnostics only and normalizes duplicates", () => {
    expect(
      mergePreviewDiagnostics({
        liveDiagnostics: {
          consoleErrors: ["  TypeError: x  ", "TypeError: x", ""],
          failedRequests: ["GET /api/a -> 500", "  GET /api/a -> 500  ", "POST /api/b -> 502"],
        },
      }),
    ).toEqual({
      consoleErrors: ["TypeError: x"],
      failedRequests: ["GET /api/a -> 500", "POST /api/b -> 502"],
    });
  });

  it("places loadFailure first and deduplicates against liveDiagnostics", () => {
    expect(
      mergePreviewDiagnostics({
        loadFailure: "ERR_CONNECTION_REFUSED",
        liveDiagnostics: {
          consoleErrors: [
            "  ERR_CONNECTION_REFUSED  ",
            "Uncaught TypeError: Cannot read properties of null",
          ],
          failedRequests: ["GET /health -> 503"],
        },
      }),
    ).toEqual({
      consoleErrors: [
        "ERR_CONNECTION_REFUSED",
        "Uncaught TypeError: Cannot read properties of null",
      ],
      failedRequests: ["GET /health -> 503"],
    });
  });
});

describe("readTauriPreviewDiagnostics", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns null when global bridge, method, or tabId is missing", async () => {
    expect(await readTauriPreviewDiagnostics("tab-1")).toBeNull();

    const emptyBridge: TauriPreviewDiagnosticsBridge = {};
    vi.stubGlobal("__ORBIS_TAURI_PREVIEW__", emptyBridge);
    expect(await readTauriPreviewDiagnostics("tab-1")).toBeNull();
    expect(await readTauriPreviewDiagnostics("   ")).toBeNull();
  });

  it("returns null when bridge rejects or returns non-object", async () => {
    const rejectingBridge: TauriPreviewDiagnosticsBridge = {
      getDiagnostics: vi.fn(async () => {
        throw new Error("IPC error");
      }),
    };
    vi.stubGlobal("__ORBIS_TAURI_PREVIEW__", rejectingBridge);
    expect(await readTauriPreviewDiagnostics("tab-1")).toBeNull();

    const invalidPayloadBridge: TauriPreviewDiagnosticsBridge = {
      getDiagnostics: vi.fn(async () => null),
    };
    vi.stubGlobal("__ORBIS_TAURI_PREVIEW__", invalidPayloadBridge);
    expect(await readTauriPreviewDiagnostics("tab-1")).toBeNull();
  });

  it("reads and normalizes consoleErrors and failedRequests arrays", async () => {
    const getDiagnostics = vi.fn(async () => ({
      consoleErrors: ["  TypeError: x  ", "TypeError: x", 42, "", "  "],
      failedRequests: ["GET /api -> 500", null, "GET /api -> 500", "POST /api -> 502"],
    }));
    const bridge: TauriPreviewDiagnosticsBridge = { getDiagnostics };
    vi.stubGlobal("__ORBIS_TAURI_PREVIEW__", bridge);

    await expect(readTauriPreviewDiagnostics("  tab-1  ")).resolves.toEqual({
      consoleErrors: ["TypeError: x"],
      failedRequests: ["GET /api -> 500", "POST /api -> 502"],
    });
    expect(getDiagnostics).toHaveBeenCalledWith("tab-1");
  });
});

import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_PREVIEW_DIAGNOSTICS_MAX_ENTRIES,
  MAX_PREVIEW_DIAGNOSTIC_CHARS,
  createPreviewDiagnosticsBuffer,
} from "./PreviewDiagnosticsBuffer.ts";

describe("createPreviewDiagnosticsBuffer", () => {
  it("returns empty arrays for unknown webContentsId", () => {
    const buffer = createPreviewDiagnosticsBuffer();

    expect(buffer.snapshot(404)).toEqual({
      consoleErrors: [],
      failedRequests: [],
    });
  });

  it("trims entries, ignores empty values, and truncates long messages with an ellipsis", () => {
    const buffer = createPreviewDiagnosticsBuffer();

    expect(buffer.recordConsoleError(1, "   \n\t  ")).toBe(false);
    expect(buffer.recordFailedRequest(1, "")).toBe(false);
    expect(buffer.recordConsoleError(1, "  TypeError: boom  ")).toBe(true);

    const longMessage = `Error: ${"x".repeat(MAX_PREVIEW_DIAGNOSTIC_CHARS + 50)}`;
    expect(buffer.recordFailedRequest(1, longMessage)).toBe(true);

    const snap = buffer.snapshot(1);
    expect(snap.consoleErrors).toEqual(["TypeError: boom"]);
    expect(snap.failedRequests).toHaveLength(1);
    expect(snap.failedRequests[0]?.length).toBeLessThanOrEqual(MAX_PREVIEW_DIAGNOSTIC_CHARS);
    expect(snap.failedRequests[0]?.endsWith("…")).toBe(true);
  });

  it("suppresses consecutive and already-present duplicates", () => {
    const buffer = createPreviewDiagnosticsBuffer();

    expect(buffer.recordConsoleError(1, "Error A")).toBe(true);
    expect(buffer.recordConsoleError(1, "  Error A  ")).toBe(false);
    expect(buffer.recordConsoleError(1, "Error B")).toBe(true);
    expect(buffer.recordConsoleError(1, "Error A")).toBe(false);

    expect(buffer.recordFailedRequest(1, "GET /api -> 500")).toBe(true);
    expect(buffer.recordFailedRequest(1, "GET /api -> 500")).toBe(false);

    expect(buffer.snapshot(1)).toEqual({
      consoleErrors: ["Error A", "Error B"],
      failedRequests: ["GET /api -> 500"],
    });
  });

  it("caps console errors and failed requests in FIFO order", () => {
    const defaultBuffer = createPreviewDiagnosticsBuffer();
    for (let i = 0; i < DEFAULT_PREVIEW_DIAGNOSTICS_MAX_ENTRIES + 5; i += 1) {
      expect(defaultBuffer.recordConsoleError(1, `err-${i}`)).toBe(true);
    }
    const defaultSnapshot = defaultBuffer.snapshot(1);
    expect(defaultSnapshot.consoleErrors).toHaveLength(DEFAULT_PREVIEW_DIAGNOSTICS_MAX_ENTRIES);
    expect(defaultSnapshot.consoleErrors[0]).toBe("err-5");
    expect(defaultSnapshot.consoleErrors.at(-1)).toBe(
      `err-${DEFAULT_PREVIEW_DIAGNOSTICS_MAX_ENTRIES + 4}`,
    );

    const smallBuffer = createPreviewDiagnosticsBuffer(2);
    expect(smallBuffer.recordFailedRequest(2, "req-1")).toBe(true);
    expect(smallBuffer.recordFailedRequest(2, "req-2")).toBe(true);
    expect(smallBuffer.recordFailedRequest(2, "req-3")).toBe(true);
    expect(smallBuffer.snapshot(2).failedRequests).toEqual(["req-2", "req-3"]);
    expect(smallBuffer.recordFailedRequest(2, "req-1")).toBe(true);
    expect(smallBuffer.snapshot(2).failedRequests).toEqual(["req-3", "req-1"]);
  });

  it("isolates diagnostics per webContentsId and supports clear and delete", () => {
    const buffer = createPreviewDiagnosticsBuffer();

    expect(buffer.clear(1)).toBe(false);
    buffer.recordConsoleError(1, "tab1 error");
    buffer.recordFailedRequest(2, "tab2 failed request");

    expect(buffer.snapshot(1)).toEqual({
      consoleErrors: ["tab1 error"],
      failedRequests: [],
    });
    expect(buffer.snapshot(2)).toEqual({
      consoleErrors: [],
      failedRequests: ["tab2 failed request"],
    });

    expect(buffer.clear(1)).toBe(true);
    expect(buffer.clear(1)).toBe(false);
    expect(buffer.snapshot(1)).toEqual({
      consoleErrors: [],
      failedRequests: [],
    });
    expect(buffer.snapshot(2)).toEqual({
      consoleErrors: [],
      failedRequests: ["tab2 failed request"],
    });

    buffer.delete(2);
    expect(buffer.snapshot(2)).toEqual({
      consoleErrors: [],
      failedRequests: [],
    });
  });

  it("returns fresh snapshots that cannot mutate internal buffer state", () => {
    const buffer = createPreviewDiagnosticsBuffer();
    buffer.recordConsoleError(1, "Initial error");
    buffer.recordFailedRequest(1, "GET /fail -> 502");

    const firstSnapshot = buffer.snapshot(1);
    (firstSnapshot.consoleErrors as string[]).push("Mutated");
    (firstSnapshot.failedRequests as string[]).pop();

    const secondSnapshot = buffer.snapshot(1);
    expect(secondSnapshot).toEqual({
      consoleErrors: ["Initial error"],
      failedRequests: ["GET /fail -> 502"],
    });
    expect(secondSnapshot).not.toBe(firstSnapshot);
    expect(secondSnapshot.consoleErrors).not.toBe(firstSnapshot.consoleErrors);
    expect(secondSnapshot.failedRequests).not.toBe(firstSnapshot.failedRequests);
  });
});
